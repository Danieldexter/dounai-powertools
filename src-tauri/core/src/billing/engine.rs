//! 后端唯一计费真源（彻底接通 `cache_input` 缓存省费 + 豆包倍率 + 高峰/自定义/免费模式）。
//!
//! `TurnCost = (T_uncached * P_in + T_cache_read * P_cache + T_out * P_out) / 1e6 * M_billing`
//! 其中 `T_cache_read` 优先取 trajectory 显式字段；无显式字段且开启「参考缓存命中率估算」时
//! 按 `in_tok * cache_hit_rate` 估算，并标记 `estimated_cache = true`（估算值）。

use crate::storage::history::AggRow;
use crate::types::*;

pub struct BillingCtx<'a> {
    pub pricing: &'a PricingConfig,
    pub settings: &'a UserSettings,
    pub catalog: &'a [CatalogItem],
    pub model: Option<&'a str>,
}

#[derive(Clone, Debug, Default)]
pub struct TurnBilling {
    pub uncached_in: f64,
    pub cache_in: f64,
    pub out: f64,
    pub input_price: f64,
    pub cache_price: f64,
    pub output_price: f64,
    pub multiplier: f64,
    pub cost_cny: f64,
    pub saved_cny: f64,
    pub estimated_cache: bool,
    pub priced: bool,
    pub cache_hit_pct: Option<f64>,
}

impl<'a> BillingCtx<'a> {
    /// 价目条目：精确模型名 → `*` 通配 → 首个非通配条目
    pub fn price_entry(&self) -> Option<&'a PricingModel> {
        if let Some(m) = self.model {
            if let Some(e) = self.pricing.models.get(m) {
                return Some(e);
            }
        }
        if let Some(e) = self.pricing.models.get("*") {
            return Some(e);
        }
        self.pricing.models.iter().find(|(k, _)| *k != "*").map(|(_, v)| v)
    }

    pub fn catalog_item(&self) -> Option<&'a CatalogItem> {
        let name = self.model?;
        crate::collector::idb::match_model_catalog(Some(name), self.catalog)
            .and_then(move |m| self.catalog.iter().find(|c| c.key == m.key))
    }

    /// 自动模式：取豆包目录匹配倍率（"自动 / 小额免费" 取 0）；目录无匹配时按 1.0
    pub fn auto_multiplier(&self) -> f64 {
        match self.catalog_item() {
            Some(item) => match item.multiplier {
                Some(m) => m.max(0.0),
                None => {
                    if item.name.contains("自动") || item.note.contains("免费") || item.tags.iter().any(|t| t.contains("免费")) {
                        0.0
                    } else {
                        1.0
                    }
                }
            },
            None => 1.0,
        }
    }

    /// 生效倍率 M_billing
    pub fn multiplier(&self) -> f64 {
        match self.settings.billing_mode.as_str() {
            "free" => 0.0,
            "custom" => self.settings.billing_multiplier.max(0.0),
            "peak" => self.price_entry().map(|e| e.peak_multiplier).unwrap_or(2.0),
            _ => self.auto_multiplier(),
        }
    }

    /// 当前模型是否已在价目表中单独定价（占位行 `estimated_base` 不算）
    pub fn is_priced(&self) -> bool {
        match self.price_entry() {
            Some(e) => !e.estimated_base && (e.input > 0.0 || e.output > 0.0),
            None => false,
        }
    }

    pub fn cache_rate(&self) -> f64 {
        if self.settings.estimate_cache_hit {
            self.settings.cache_hit_rate.clamp(0.0, 0.99)
        } else {
            0.0
        }
    }
}

/// 单轮计费
pub fn bill_turn(ctx: &BillingCtx, in_tok: i64, out_tok: i64, cache_explicit: Option<i64>) -> Option<TurnBilling> {
    let entry = ctx.price_entry()?;
    let mult = ctx.multiplier();
    let p_in = entry.input.max(0.0);
    let p_cache = entry.cache_input.max(0.0);
    let p_out = entry.output.max(0.0);
    let rate = ctx.cache_rate();
    let cache_in: i64 = match cache_explicit {
        Some(c) => c.max(0).min(in_tok.max(0)),
        None => ((in_tok.max(0) as f64) * rate).round() as i64,
    };
    let uncached = (in_tok.max(0) - cache_in) as f64;
    let cache_f = cache_in as f64;
    let out_f = out_tok.max(0) as f64;
    let cost_cny = (uncached * p_in + cache_f * p_cache + out_f * p_out) / 1e6 * mult;
    let saved_cny = cache_f * (p_in - p_cache).max(0.0) / 1e6 * mult;
    let cache_hit_pct = if in_tok > 0 { Some((cache_f * 100.0 / in_tok as f64 * 10.0).round() / 10.0) } else { None };
    Some(TurnBilling {
        uncached_in: uncached,
        cache_in: cache_f,
        out: out_f,
        input_price: p_in,
        cache_price: p_cache,
        output_price: p_out,
        multiplier: mult,
        cost_cny,
        saved_cny,
        estimated_cache: cache_explicit.is_none(),
        priced: !entry.estimated_base,
        cache_hit_pct,
    })
}

/// 聚合计费（SQL 聚合后的 in/out + 显式缓存部分 + 其余按估算命中率）
pub fn agg_cost_cny(ctx: &BillingCtx, agg: &AggRow) -> f64 {
    let Some(entry) = ctx.price_entry() else { return 0.0 };
    let mult = ctx.multiplier();
    let p_in = entry.input.max(0.0);
    let p_cache = entry.cache_input.max(0.0);
    let p_out = entry.output.max(0.0);
    let r = ctx.cache_rate();
    let explicit_uncached = (agg.explicit_in - agg.explicit_cache).max(0) as f64;
    let explicit_cost = explicit_uncached * p_in + agg.explicit_cache.max(0) as f64 * p_cache;
    let est_cost = agg.est_in_base.max(0) as f64 * ((1.0 - r) * p_in + r * p_cache);
    let out_cost = agg.out_tok.max(0) as f64 * p_out;
    (explicit_cost + est_cost + out_cost) / 1e6 * mult
}

/// 聚合缓存省费
pub fn agg_saved_cny(ctx: &BillingCtx, agg: &AggRow) -> f64 {
    let Some(entry) = ctx.price_entry() else { return 0.0 };
    let mult = ctx.multiplier();
    let delta = (entry.input - entry.cache_input).max(0.0);
    let r = ctx.cache_rate();
    let cache_total = agg.explicit_cache.max(0) as f64 + agg.est_in_base.max(0) as f64 * r;
    cache_total * delta / 1e6 * mult
}

/// 估算「输入的缓存命中率」用于展示
pub fn agg_cache_hit_pct(ctx: &BillingCtx, agg: &AggRow) -> Option<f64> {
    if agg.in_tok <= 0 {
        return None;
    }
    let r = ctx.cache_rate();
    let cache_total = agg.explicit_cache.max(0) as f64 + agg.est_in_base.max(0) as f64 * r;
    Some((cache_total * 100.0 / agg.in_tok as f64 * 10.0).round() / 10.0)
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use std::collections::BTreeMap;

    pub fn test_catalog() -> Vec<CatalogItem> {
        vec![
            CatalogItem { key: "9".into(), name: "自动".into(), multiplier: None, tags: vec!["小额免费".into()], note: "小额免费".into(), ..Default::default() },
            CatalogItem { key: "ds".into(), name: "DeepSeek V4.1 Flash".into(), multiplier: Some(0.01), tags: vec![], note: "".into(), default: true, ..Default::default() },
            CatalogItem { key: "pro".into(), name: "豆包 2.1 Pro".into(), multiplier: Some(0.65), tags: vec![], note: "".into(), ..Default::default() },
        ]
    }

    pub fn test_pricing() -> PricingConfig {
        let mut models = BTreeMap::new();
        models.insert(
            "DeepSeek V4.1 Flash".to_string(),
            PricingModel { input: 1.0, cache_input: 0.02, output: 4.0, peak_multiplier: 2.0, estimated_base: false },
        );
        PricingConfig { currency: "CNY".into(), fx_rate: 7.2, note: "".into(), models }
    }

    #[test]
    fn multipliers_by_mode() {
        let pricing = test_pricing();
        let catalog = test_catalog();
        let mut s = UserSettings::default();
        s.model_override = Some("".into());
        let mk = |model: &'static str, s: &'static UserSettings| -> f64 {
            let ctx = BillingCtx { pricing: &pricing, settings: s, catalog: &catalog, model: Some(model) };
            ctx.multiplier()
        };
        let auto = Box::leak(Box::new(UserSettings::default()));
        assert_eq!(mk("DeepSeek V4.1 Flash", auto), 0.01);
        assert_eq!(mk("豆包 2.1 Pro", auto), 0.65);
        assert_eq!(mk("自动", auto), 0.0);
        assert_eq!(mk("unknown-model", auto), 1.0);
        let free = Box::leak(Box::new(UserSettings { billing_mode: "free".into(), ..Default::default() }));
        assert_eq!(mk("豆包 2.1 Pro", free), 0.0);
        let custom = Box::leak(Box::new(UserSettings { billing_mode: "custom".into(), billing_multiplier: 0.3, ..Default::default() }));
        assert_eq!(mk("豆包 2.1 Pro", custom), 0.3);
        let peak = Box::leak(Box::new(UserSettings { billing_mode: "peak".into(), ..Default::default() }));
        assert_eq!(mk("DeepSeek V4.1 Flash", peak), 2.0);
        s.theme = "warm".into();
    }

    #[test]
    fn bill_turn_with_explicit_cache() {
        let pricing = test_pricing();
        let mut s = UserSettings::default();
        s.billing_mode = "custom".into();
        s.billing_multiplier = 1.0;
        let catalog = test_catalog();
        let ctx = BillingCtx { pricing: &pricing, settings: &s, catalog: &catalog, model: Some("DeepSeek V4.1 Flash") };
        let b = bill_turn(&ctx, 1_000_000, 1_000_000, Some(1_000_000)).unwrap();
        assert!((b.cost_cny - 4.02).abs() < 1e-9, "cost={}", b.cost_cny);
        assert!((b.saved_cny - 0.98).abs() < 1e-9, "saved={}", b.saved_cny);
        assert!(!b.estimated_cache);
        assert_eq!(b.cache_hit_pct, Some(100.0));
    }

    #[test]
    fn bill_turn_with_estimated_cache_and_multiplier() {
        let pricing = test_pricing();
        let s = UserSettings::default(); // auto, estimate 68%
        let catalog = test_catalog();
        // DeepSeek 0.01x 倍率
        let ctx = BillingCtx { pricing: &pricing, settings: &s, catalog: &catalog, model: Some("DeepSeek V4.1 Flash") };
        let b = bill_turn(&ctx, 1_000_000, 1_000_000, None).unwrap();
        let expected = (0.32 * 1.0 + 0.68 * 0.02 + 4.0) * 0.01;
        assert!((b.cost_cny - expected).abs() < 1e-12, "cost={} expected={}", b.cost_cny, expected);
        assert!((b.saved_cny - 0.68 * 0.98 * 0.01).abs() < 1e-12);
        assert!(b.estimated_cache);
        assert_eq!(b.cache_hit_pct, Some(68.0));
        // 关闭估算 → 全部按未缓存输入计费
        let s2 = UserSettings { estimate_cache_hit: false, ..Default::default() };
        let ctx2 = BillingCtx { pricing: &pricing, settings: &s2, catalog: &catalog, model: Some("DeepSeek V4.1 Flash") };
        let b2 = bill_turn(&ctx2, 1_000_000, 1_000_000, None).unwrap();
        assert!((b2.cost_cny - (1.0 + 4.0) * 0.01).abs() < 1e-12);
        assert_eq!(b2.cache_in, 0.0);
    }

    #[test]
    fn agg_cost_matches_sum_of_turns() {
        let pricing = test_pricing();
        let s = UserSettings::default();
        let catalog = test_catalog();
        let ctx = BillingCtx { pricing: &pricing, settings: &s, catalog: &catalog, model: Some("豆包 2.1 Pro") };
        let (a, b) = (123_456i64, 7_890i64);
        let t1 = bill_turn(&ctx, a, b, None).unwrap();
        let t2 = bill_turn(&ctx, 500_000, 20_000, None).unwrap();
        let agg = AggRow { in_tok: a + 500_000, out_tok: b + 20_000, explicit_in: 0, explicit_cache: 0, est_in_base: a + 500_000, turns: 2, ..Default::default() };
        let agg_cost = agg_cost_cny(&ctx, &agg);
        // 逐轮计费对缓存 token 取整，聚合为连续比例：允许 1e-5 级取整误差
        assert!((agg_cost - (t1.cost_cny + t2.cost_cny)).abs() < 1e-5, "{} vs {}", agg_cost, t1.cost_cny + t2.cost_cny);
        let agg_saved = agg_saved_cny(&ctx, &agg);
        assert!((agg_saved - (t1.saved_cny + t2.saved_cny)).abs() < 1e-5, "{} vs {}", agg_saved, t1.saved_cny + t2.saved_cny);
    }

    #[test]
    fn unpriced_detection() {
        let mut pricing = test_pricing();
        pricing.models.insert(
            "豆包 2.1 Pro".into(),
            PricingModel { input: 1.0, cache_input: 0.02, output: 4.0, peak_multiplier: 2.0, estimated_base: true },
        );
        let catalog = test_catalog();
        let s = UserSettings::default();
        let ctx = BillingCtx { pricing: &pricing, settings: &s, catalog: &catalog, model: Some("豆包 2.1 Pro") };
        assert!(!ctx.is_priced());
        let ctx2 = BillingCtx { pricing: &pricing, settings: &s, catalog: &catalog, model: Some("DeepSeek V4.1 Flash") };
        assert!(ctx2.is_priced());
    }
}