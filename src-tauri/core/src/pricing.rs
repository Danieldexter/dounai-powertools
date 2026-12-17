//! `pricing.json` 读写（基准价 + cache_input + peak_multiplier + 币种 / 汇率）与未定价模型占位。

use crate::types::{PricingConfig, PricingModel};
use std::collections::BTreeMap;
use std::path::Path;

pub const DEFAULT_NOTE: &str = "基准为 DeepSeek V4.1 Flash 官方 API 挂牌价（2026-12-14 起价格不变）：闲时输入 1.0 元/百万 tokens（缓存命中 0.02）、输出 4.0 元；高峰时段（北京时间 09:00–12:00、14:00–18:00 工作日）翻倍。豆包工作实际按点数 × 模型倍率计费：切换到其它模型时自动匹配豆包客户端模型目录里的倍率（如豆包 2.1 Pro 0.65x），未单独配置单价的模型按此基准价 × 倍率估算；本表仅用于估算，非官方账单。";

pub fn default_pricing() -> PricingConfig {
    let mut models = BTreeMap::new();
    models.insert(
        "DeepSeek V4.1 Flash".to_string(),
        PricingModel { input: 1.0, cache_input: 0.02, output: 4.0, peak_multiplier: 2.0, estimated_base: false },
    );
    PricingConfig { currency: "CNY".into(), fx_rate: 7.2, note: DEFAULT_NOTE.into(), models }
}

/// 读取价目表；不存在或损坏时写入默认价目表
pub fn load_pricing(path: &Path) -> PricingConfig {
    if let Ok(raw) = std::fs::read_to_string(path) {
        if let Ok(mut p) = serde_json::from_str::<PricingConfig>(&raw) {
            normalize(&mut p);
            return p;
        }
    }
    let p = default_pricing();
    let _ = save_pricing(path, &p);
    p
}

pub fn save_pricing(path: &Path, p: &PricingConfig) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let raw = serde_json::to_string_pretty(p).map_err(|e| e.to_string())?;
    std::fs::write(path, raw).map_err(|e| e.to_string())
}

fn normalize(p: &mut PricingConfig) {
    if p.currency.is_empty() {
        p.currency = "CNY".into();
    }
    if p.fx_rate <= 0.0 {
        p.fx_rate = 7.2;
    }
    if p.note.is_empty() && p.models.keys().any(|k| k == "DeepSeek V4.1 Flash") {
        p.note = DEFAULT_NOTE.into();
    }
    for m in p.models.values_mut() {
        if m.peak_multiplier <= 0.0 {
            m.peak_multiplier = 2.0;
        }
    }
}

/// 自动识别到的新模型如果还没进价目表：复制基准条目作为可编辑占位行（`estimated_base = true`）
pub fn ensure_model_placeholder(p: &mut PricingConfig, model: &str) -> bool {
    if model.is_empty() || p.models.contains_key(model) {
        return false;
    }
    let mut base = p
        .models
        .iter()
        .find(|(k, v)| {
            k.as_str() != "*" && !v.estimated_base && (v.input > 0.0 || v.output > 0.0)
        })
        .map(|(_, v)| v.clone())
        .unwrap_or(PricingModel { input: 1.0, cache_input: 0.02, output: 4.0, peak_multiplier: 2.0, estimated_base: false });
    base.estimated_base = true;
    p.models.insert(model.to_string(), base);
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn load_or_create_default_pricing() {
        let dir = std::env::temp_dir().join(format!("dounai_pricing_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("pricing.json");
        let p = load_pricing(&path);
        assert_eq!(p.currency, "CNY");
        assert!(p.models.contains_key("DeepSeek V4.1 Flash"));
        let e = &p.models["DeepSeek V4.1 Flash"];
        assert_eq!(e.input, 1.0);
        assert_eq!(e.cache_input, 0.02);
        assert_eq!(e.output, 4.0);
        assert_eq!(e.peak_multiplier, 2.0);
        assert!(path.exists(), "missing pricing.json should be created");

        let mut p2 = p.clone();
        assert!(ensure_model_placeholder(&mut p2, "豆包 2.1 Pro"));
        assert!(!ensure_model_placeholder(&mut p2, "豆包 2.1 Pro"));
        let ph = &p2.models["豆包 2.1 Pro"];
        assert!(ph.estimated_base);
        assert_eq!(ph.input, 1.0);
        assert_eq!(ph.peak_multiplier, 2.0);
        let _ = std::fs::remove_dir_all(&dir);
    }
}