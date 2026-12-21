//! `settings.json` 读写 + 补丁式更新（带白名单校验）。

use crate::types::UserSettings;
use serde_json::Value;
use std::path::Path;

pub fn load_settings(path: &Path) -> UserSettings {
    if let Ok(raw) = std::fs::read_to_string(path) {
        if let Ok(s) = serde_json::from_str::<UserSettings>(&raw) {
            return sanitize(s);
        }
    }
    UserSettings::default()
}

pub fn save_settings(path: &Path, s: &UserSettings) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let raw = serde_json::to_string_pretty(s).map_err(|e| e.to_string())?;
    crate::util::atomic_write_str(path, &raw).map_err(|e| e.to_string())
}

pub fn sanitize(mut s: UserSettings) -> UserSettings {
    if !matches!(s.theme.as_str(), "warm" | "porcelain" | "obsidian") {
        s.theme = "warm".into();
    }
    if !matches!(s.collapsed_form.as_str(), "pet" | "pill" | "dock") {
        s.collapsed_form = "pet".into();
    }
    if !matches!(s.billing_mode.as_str(), "auto" | "peak" | "custom" | "free") {
        s.billing_mode = "auto".into();
    }
    if !matches!(s.density.as_str(), "comfortable" | "compact") {
        s.density = "comfortable".into();
    }
    if !matches!(s.dock_edge.as_str(), "left" | "right") {
        s.dock_edge = "right".into();
    }
    if !matches!(s.pet_window_mode.as_str(), "stage" | "corner") {
        s.pet_window_mode = "stage".into();
    }
    if !matches!(s.pet_stage_mode.as_str(), "free" | "perch" | "quiet") {
        s.pet_stage_mode = "free".into();
    }
    if !s.pet_scale.is_finite() || s.pet_scale <= 0.0 {
        s.pet_scale = 1.0;
    }
    // 放大不设上限（只保留 0.4 倍下限）
    s.pet_scale = (s.pet_scale.max(0.4) * 100.0).round() / 100.0;
    let sc = s.ui_scale.round();
    if !matches!(sc as i64, 90 | 100 | 115 | 130) {
        s.ui_scale = 115.0;
    } else {
        s.ui_scale = sc;
    }
    for v in [&mut s.daily_budget, &mut s.monthly_budget, &mut s.quota_h5_budget, &mut s.quota_week_budget, &mut s.plan_quota_points, &mut s.billing_multiplier] {
        if !v.is_finite() || *v < 0.0 {
            *v = 0.0;
        }
    }
    if !s.points_per_cny.is_finite() || s.points_per_cny <= 0.0 {
        s.points_per_cny = 100.0;
    }
    s.points_per_cny = s.points_per_cny.clamp(1.0, 100_000.0);
    if s.daily_budget == 0.0 && s.theme.is_empty() {
        s.daily_budget = 20.0;
    }
    s.cache_hit_rate = s.cache_hit_rate.clamp(0.0, 0.99);
    if s.context_limit < 1000 {
        s.context_limit = 300000;
    }
    if s.hotkey_panel.trim().is_empty() {
        s.hotkey_panel = "Alt+Shift+P".into();
    }
    if s.hotkey_pet_click_through.trim().is_empty() {
        s.hotkey_pet_click_through = "Alt+Shift+W".into();
    }
    s.history_retention_days = s.history_retention_days.clamp(0, 3650);
    s.sample_interval_secs = s.sample_interval_secs.clamp(15, 3600);
    s.fts_content_chars = s.fts_content_chars.clamp(200, 8000);
    s.fts_tool_content_chars = s.fts_tool_content_chars.clamp(100, 8000);
    s
}

/// 应用设置补丁（只接受已知字段并校验类型）；返回被更新的字段名列表
pub fn apply_patch(s: &mut UserSettings, patch: &Value) -> Result<Vec<String>, String> {
    let obj = patch.as_object().ok_or_else(|| "settings patch 必须是 JSON 对象".to_string())?;
    let mut applied: Vec<String> = Vec::new();

    let f64_of = |v: &Value| -> Option<f64> { v.as_f64().or_else(|| v.as_i64().map(|i| i as f64)) };
    let bool_of = |v: &Value| -> Option<bool> { v.as_bool() };

    for (k, v) in obj {
        match k.as_str() {
            "theme" => {
                if let Some(x) = v.as_str() {
                    if matches!(x, "warm" | "porcelain" | "obsidian") {
                        s.theme = x.into();
                        applied.push(k.clone());
                    }
                }
            }
            "collapsed_form" => {
                if let Some(x) = v.as_str() {
                    if matches!(x, "pet" | "pill" | "dock") {
                        s.collapsed_form = x.into();
                        applied.push(k.clone());
                    }
                }
            }
            "billing_mode" => {
                if let Some(x) = v.as_str() {
                    if matches!(x, "auto" | "peak" | "custom" | "free") {
                        s.billing_mode = x.into();
                        applied.push(k.clone());
                    }
                }
            }
            "density" => {
                if let Some(x) = v.as_str() {
                    if matches!(x, "comfortable" | "compact") {
                        s.density = x.into();
                        applied.push(k.clone());
                    }
                }
            }
            "dock_edge" => {
                if let Some(x) = v.as_str() {
                    if matches!(x, "left" | "right") {
                        s.dock_edge = x.into();
                        applied.push(k.clone());
                    }
                }
            }
            "pet_window_mode" => {
                if let Some(x) = v.as_str() {
                    if matches!(x, "stage" | "corner") {
                        s.pet_window_mode = x.into();
                        applied.push(k.clone());
                    }
                }
            }
            "pet_stage_mode" => {
                if let Some(x) = v.as_str() {
                    if matches!(x, "free" | "perch" | "quiet") {
                        s.pet_stage_mode = x.into();
                        applied.push(k.clone());
                    }
                }
            }
            "pet_scale" => {
                if let Some(x) = f64_of(v) {
                    // 放大不设上限（只保留 0.4 倍下限）
                    if x.is_finite() && x > 0.0 {
                        s.pet_scale = (x.max(0.4) * 100.0).round() / 100.0;
                        applied.push(k.clone());
                    }
                }
            }
            "ui_scale" => {
                if let Some(x) = f64_of(v) {
                    let r = x.round();
                    if (r - x).abs() < 0.01 && matches!(r as i64, 90 | 100 | 115 | 130) {
                        s.ui_scale = r;
                        applied.push(k.clone());
                    }
                }
            }
            "daily_budget" | "monthly_budget" | "quota_h5_budget" | "quota_week_budget" | "plan_quota_points" | "billing_multiplier" => {
                if let Some(x) = f64_of(v) {
                    let x = x.max(0.0);
                    match k.as_str() {
                        "daily_budget" => s.daily_budget = x,
                        "monthly_budget" => s.monthly_budget = x,
                        "quota_h5_budget" => s.quota_h5_budget = x,
                        "quota_week_budget" => s.quota_week_budget = x,
                        "plan_quota_points" => s.plan_quota_points = x,
                        _ => s.billing_multiplier = x,
                    }
                    applied.push(k.clone());
                }
            }
            "points_per_cny" => {
                if let Some(x) = f64_of(v) {
                    if x > 0.0 {
                        s.points_per_cny = x.clamp(1.0, 100_000.0);
                        applied.push(k.clone());
                    }
                }
            }
            "cache_hit_rate" => {
                if let Some(x) = f64_of(v) {
                    s.cache_hit_rate = x.clamp(0.0, 0.99);
                    applied.push(k.clone());
                }
            }
            "context_limit" => {
                if let Some(x) = f64_of(v) {
                    if x >= 1000.0 {
                        s.context_limit = x as i64;
                        applied.push(k.clone());
                    }
                }
            }
            "history_retention_days" => {
                if let Some(x) = f64_of(v) {
                    if x.is_finite() && x >= 0.0 && x <= 3650.0 {
                        s.history_retention_days = x.round() as i64;
                        applied.push(k.clone());
                    }
                }
            }
            "sample_interval_secs" => {
                if let Some(x) = f64_of(v) {
                    if x.is_finite() && (15.0..=3600.0).contains(&x) {
                        s.sample_interval_secs = x.round() as i64;
                        applied.push(k.clone());
                    }
                }
            }
            "fts_content_chars" => {
                if let Some(x) = f64_of(v) {
                    if x.is_finite() && (200.0..=8000.0).contains(&x) {
                        s.fts_content_chars = x.round() as i64;
                        applied.push(k.clone());
                    }
                }
            }
            "fts_tool_content_chars" => {
                if let Some(x) = f64_of(v) {
                    if x.is_finite() && (100.0..=8000.0).contains(&x) {
                        s.fts_tool_content_chars = x.round() as i64;
                        applied.push(k.clone());
                    }
                }
            }
            "budget_notify" | "follow_doubao" | "follow_doubao_start" | "follow_doubao_exit" | "acrylic" | "estimate_cache_hit" | "pet_roam"
            | "pet_click_through" | "pet_click_open" | "pet_muted" | "pet_intent_enabled" | "always_on_top" | "auto_start" => {
                if let Some(x) = bool_of(v) {
                    match k.as_str() {
                        "budget_notify" => s.budget_notify = x,
                        "follow_doubao" => s.follow_doubao = x,
                        "follow_doubao_start" => s.follow_doubao_start = x,
                        "follow_doubao_exit" => s.follow_doubao_exit = x,
                        "acrylic" => s.acrylic = x,
                        "estimate_cache_hit" => s.estimate_cache_hit = x,
                        "pet_roam" => s.pet_roam = x,
                        "pet_click_through" => s.pet_click_through = x,
                        "pet_click_open" => s.pet_click_open = x,
                        "pet_muted" => s.pet_muted = x,
                        "pet_intent_enabled" => s.pet_intent_enabled = x,
                        "always_on_top" => s.always_on_top = x,
                        "auto_start" => s.auto_start = x,
                        _ => {}
                    }
                    applied.push(k.clone());
                }
            }
            "pinned_session" | "model_override" => {
                let val: Option<String> = match v {
                    Value::Null => None,
                    Value::String(x) if x.trim().is_empty() => None,
                    Value::String(x) => Some(x.trim().to_string()),
                    _ => continue,
                };
                if k == "pinned_session" {
                    s.pinned_session = val;
                } else {
                    s.model_override = val;
                }
                applied.push(k.clone());
            }
            "hotkey_panel" | "hotkey_pet_click_through" | "display" => {
                if let Some(x) = v.as_str() {
                    if !x.trim().is_empty() {
                        match k.as_str() {
                            "hotkey_panel" => s.hotkey_panel = x.trim().to_string(),
                            "hotkey_pet_click_through" => s.hotkey_pet_click_through = x.trim().to_string(),
                            _ => s.display = x.trim().to_string(),
                        }
                        applied.push(k.clone());
                    }
                }
            }
            _ => {}
        }
    }
    Ok(applied)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn apply_patch_validates_types() {
        let mut s = UserSettings::default();
        let applied = apply_patch(
            &mut s,
            &json!({
                "theme": "obsidian",
                "daily_budget": 50,
                "plan_quota_points": 24000,
                "points_per_cny": 100,
                "billing_mode": "custom",
                "billing_multiplier": 0.3,
                "unknown_key": 1,
                "theme_bad": "x",
                "pinned_session": "38461026501741058",
                "estimate_cache_hit": false,
                "cache_hit_rate": 2.0
            }),
        )
        .unwrap();
        assert!(applied.contains(&"theme".to_string()));
        assert!(!applied.contains(&"unknown_key".to_string()));
        assert_eq!(s.theme, "obsidian");
        assert_eq!(s.daily_budget, 50.0);
        assert_eq!(s.plan_quota_points, 24000.0);
        assert_eq!(s.points_per_cny, 100.0);
        assert_eq!(s.billing_mode, "custom");
        assert_eq!(s.pinned_session.as_deref(), Some("38461026501741058"));
        assert!(!s.estimate_cache_hit);
        assert_eq!(s.cache_hit_rate, 0.99);
        // 非法枚举值被忽略
        let mut s2 = UserSettings::default();
        apply_patch(&mut s2, &json!({"theme": "neon", "collapsed_form": "hologram"})).unwrap();
        assert_eq!(s2.theme, "warm");
        assert_eq!(s2.collapsed_form, "pet");
        // 解除固定
        apply_patch(&mut s, &json!({"pinned_session": null})).unwrap();
        assert!(s.pinned_session.is_none());
        // 套餐额度最低 0；非法点数换算被忽略保持默认 100
        apply_patch(&mut s, &json!({"plan_quota_points": -5, "points_per_cny": 0})).unwrap();
        assert_eq!(s.plan_quota_points, 0.0);
        assert_eq!(s.points_per_cny, 100.0);
        // UI 缩放只接受 90/100/115/130 的整数百分比，小数/非法值不改动
        apply_patch(&mut s, &json!({"ui_scale": 130.999})).unwrap();
        assert_eq!(s.ui_scale, 115.0);
        apply_patch(&mut s, &json!({"ui_scale": 130})).unwrap();
        assert_eq!(s.ui_scale, 130.0);
        // 随豆包工作启动 / 退出联动开关：默认关闭（兼容旧 settings.json），可正常写入与读回
        let s3 = UserSettings::default();
        assert!(!s3.follow_doubao_start);
        assert!(!s3.follow_doubao_exit);
        let applied = apply_patch(&mut s, &json!({"follow_doubao_start": true, "follow_doubao_exit": true})).unwrap();
        assert!(applied.contains(&"follow_doubao_start".to_string()));
        assert!(applied.contains(&"follow_doubao_exit".to_string()));
        assert!(s.follow_doubao_start && s.follow_doubao_exit);
        // 旧版 JSON 缺少这两个字段时按默认 false 反序列化
        let mut legacy: serde_json::Value = serde_json::to_value(UserSettings::default()).unwrap();
        legacy.as_object_mut().unwrap().remove("follow_doubao_start");
        legacy.as_object_mut().unwrap().remove("follow_doubao_exit");
        let parsed: UserSettings = serde_json::from_value(legacy).unwrap();
        assert!(!parsed.follow_doubao_start && !parsed.follow_doubao_exit);
        // 桌宠窗口形态：默认全屏舞台；非法值忽略；旧 JSON 缺字段回退默认
        assert_eq!(s3.pet_window_mode, "stage");
        let applied = apply_patch(&mut s, &json!({"pet_window_mode": "corner"})).unwrap();
        assert!(applied.contains(&"pet_window_mode".to_string()));
        assert_eq!(s.pet_window_mode, "corner");
        apply_patch(&mut s, &json!({"pet_window_mode": "floating"})).unwrap();
        assert_eq!(s.pet_window_mode, "corner");
        let mut legacy_win: serde_json::Value = serde_json::to_value(UserSettings::default()).unwrap();
        legacy_win.as_object_mut().unwrap().remove("pet_window_mode");
        let parsed_win: UserSettings = serde_json::from_value(legacy_win).unwrap();
        assert_eq!(parsed_win.pet_window_mode, "stage");
    }

    #[test]
    fn load_save_roundtrip() {
        let dir = tempfile::Builder::new().prefix("dounai_settings_test_").tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let mut s = load_settings(&path);
        assert_eq!(s.theme, "warm");
        assert_eq!(s.history_retention_days, 90);
        assert_eq!(s.sample_interval_secs, 45);
        assert_eq!(s.fts_content_chars, 2000);
        assert_eq!(s.fts_tool_content_chars, 800);
        s.theme = "porcelain".into();
        s.daily_budget = 30.0;
        save_settings(&path, &s).unwrap();
        let s2 = load_settings(&path);
        assert_eq!(s2.theme, "porcelain");
        assert_eq!(s2.daily_budget, 30.0);
        // 新配置项持久化
        let mut s3 = s2.clone();
        let applied = apply_patch(
            &mut s3,
            &json!({"history_retention_days": 30, "sample_interval_secs": 60, "fts_content_chars": 3000, "fts_tool_content_chars": 600}),
        )
        .unwrap();
        assert_eq!(applied.len(), 4);
        save_settings(&path, &s3).unwrap();
        let s4 = load_settings(&path);
        assert_eq!(s4.history_retention_days, 30);
        assert_eq!(s4.sample_interval_secs, 60);
        assert_eq!(s4.fts_content_chars, 3000);
        assert_eq!(s4.fts_tool_content_chars, 600);
        // 非法值被忽略 / clamp
        let mut s5 = UserSettings::default();
        let applied = apply_patch(&mut s5, &json!({"sample_interval_secs": 5, "fts_content_chars": 50, "history_retention_days": -1})).unwrap();
        assert!(applied.is_empty());
        assert_eq!(s5.sample_interval_secs, 45);
        // 旧版 JSON 缺少新字段时按默认值反序列化
        let mut legacy = serde_json::to_value(UserSettings::default()).unwrap();
        for k in ["history_retention_days", "sample_interval_secs", "fts_content_chars", "fts_tool_content_chars"] {
            legacy.as_object_mut().unwrap().remove(k);
        }
        let parsed: UserSettings = serde_json::from_value(legacy).unwrap();
        assert_eq!(parsed.history_retention_days, 90);
        assert_eq!(parsed.sample_interval_secs, 45);
        assert_eq!(parsed.fts_content_chars, 2000);
        assert_eq!(parsed.fts_tool_content_chars, 800);
    }
}