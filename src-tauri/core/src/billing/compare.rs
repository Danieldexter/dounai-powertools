//! 20 模型倍率横向比价模拟：按当前周期真实输入 / 输出 / 缓存量一键试算各模型估算费用。

use crate::billing::engine::BillingCtx;
use crate::types::*;

/// 用当前模型价目基准价 × 各模型目录倍率试算
pub fn simulate_model_costs(ctx: &BillingCtx, in_tok: i64, out_tok: i64) -> Vec<ModelCostComparison> {
    let Some(entry) = ctx.price_entry() else { return Vec::new() };
    let p_in = entry.input.max(0.0);
    let p_cache = entry.cache_input.max(0.0);
    let p_out = entry.output.max(0.0);
    let r = ctx.cache_rate();
    let base_cost = (in_tok.max(0) as f64 * ((1.0 - r) * p_in + r * p_cache) + out_tok.max(0) as f64 * p_out) / 1e6;
    let current_key = ctx.catalog_item().map(|c| c.key.clone());
    let current_name = ctx.model.unwrap_or("").to_string();

    let mult_of = |item: &CatalogItem| -> f64 {
        match item.multiplier {
            Some(m) => m.max(0.0),
            None => {
                if item.name.contains("自动") || item.note.contains("免费") || item.tags.iter().any(|t| t.contains("免费")) {
                    0.0
                } else {
                    1.0
                }
            }
        }
    };

    let current_cost = ctx
        .catalog_item()
        .map(|c| base_cost * mult_of(c))
        .unwrap_or_else(|| base_cost * ctx.multiplier());

    let mut out: Vec<ModelCostComparison> = ctx
        .catalog
        .iter()
        .map(|c| {
            let m = mult_of(c);
            let cost = base_cost * m;
            let is_current = current_key.as_deref() == Some(c.key.as_str()) || c.name == current_name;
            ModelCostComparison {
                key: c.key.clone(),
                name: c.name.clone(),
                multiplier: c.multiplier,
                cost_cny: round4(cost),
                delta_cny: round4(cost - current_cost),
                is_current,
                note: c.note.clone(),
            }
        })
        .collect();
    out.sort_by(|a, b| a.cost_cny.partial_cmp(&b.cost_cny).unwrap_or(std::cmp::Ordering::Equal).then_with(|| a.name.cmp(&b.name)));
    out
}

fn round4(v: f64) -> f64 {
    (v * 10000.0).round() / 10000.0
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::billing::engine::tests::{test_catalog, test_pricing};

    #[test]
    fn simulate_orders_by_cost_and_marks_current() {
        let pricing = test_pricing();
        let s = UserSettings::default();
        let catalog = test_catalog();
        let ctx = BillingCtx { pricing: &pricing, settings: &s, catalog: &catalog, model: Some("DeepSeek V4.1 Flash") };
        let res = simulate_model_costs(&ctx, 1_000_000, 1_000_000);
        assert_eq!(res.len(), 3);
        // 自动（0x）最便宜
        assert_eq!(res[0].name, "自动");
        assert_eq!(res[0].cost_cny, 0.0);
        // DeepSeek 0.01x：base_cost = 0.32*1 + 0.68*0.02 + 4.0 = 4.3336 → 0.043336 → 0.0433
        let ds = res.iter().find(|x| x.name == "DeepSeek V4.1 Flash").unwrap();
        assert!(ds.is_current);
        assert!((ds.cost_cny - 0.0433).abs() < 1e-4, "ds cost={}", ds.cost_cny);
        assert_eq!(ds.delta_cny, 0.0);
        // 豆包 2.1 Pro 0.65x 更贵
        let pro = res.iter().find(|x| x.name == "豆包 2.1 Pro").unwrap();
        assert!(pro.cost_cny > ds.cost_cny);
        assert!(pro.delta_cny > 0.0);
    }
}