//! CSV（UTF-8 BOM，Excel 打开零乱码）/ JSON 报表导出 + 全量配置与价目备份 / 恢复。

use crate::billing::engine::{agg_cost_cny, BillingCtx};
use crate::settings::sanitize;
use crate::storage::history::HistoryStore;
use crate::types::*;
use crate::util::{fmt_local_short, now_ts};
use std::path::Path;

fn csv_escape(s: &str) -> String {
    let needs = s.contains(',') || s.contains('"') || s.contains('\n') || s.contains('\r');
    let escaped = s.replace('"', "\"\"");
    if needs {
        format!("\"{}\"", escaped)
    } else {
        escaped
    }
}

fn ts_label(now: f64) -> String {
    fmt_local_short(now).replace([' ', ':', '-'], "").replace('.', "")
}

/// 导出指定时间范围的逐轮明细 CSV（UTF-8 BOM）
pub fn export_turns_csv(
    store: &HistoryStore,
    since: f64,
    range_key: &str,
    ctx: &BillingCtx,
    exports_dir: &Path,
    now: f64,
) -> ExportResult {
    let rows = store.turns_since(since);
    let mut csv = String::from("\u{feff}session_id,agent,seq,time,in_tok,out_tok,cache_in_tok,cache_explicit,tools,tool_list,model,multiplier,cost_cny,saved_cny,flags,errored,summary\r\n");
    let mut cost_total = 0.0f64;
    for r in &rows {
        let cache_arg = if r.cache_explicit { Some(r.cache_in_tok) } else { None };
        let bill = crate::billing::engine::bill_turn(ctx, r.in_tok, r.out_tok, cache_arg);
        let (cost, saved, mult) = match &bill {
            Some(b) => (b.cost_cny, b.saved_cny, b.multiplier),
            None => (0.0, 0.0, 0.0),
        };
        cost_total += cost;
        let tool_list = r.tool_list.iter().map(|(n, c)| format!("{}×{}", n, c)).collect::<Vec<_>>().join(" ");
        csv.push_str(&format!(
            "{},{},{},{},{},{},{},{},{},{},{},{:.4},{:.6},{:.6},{},{},{}\r\n",
            csv_escape(&r.session_id),
            csv_escape(&r.agent),
            r.seq,
            csv_escape(&fmt_local_short(r.ts)),
            r.in_tok,
            r.out_tok,
            r.cache_in_tok,
            if r.cache_explicit { 1 } else { 0 },
            r.tools,
            csv_escape(&tool_list),
            csv_escape(r.model.as_deref().unwrap_or("")),
            mult,
            cost,
            saved,
            csv_escape(&r.flags.join("|")),
            if r.errored { 1 } else { 0 },
            csv_escape(&r.summary),
        ));
    }
    let _ = std::fs::create_dir_all(exports_dir);
    let path = exports_dir.join(format!("dounai_turns_{}_{}.csv", range_key, ts_label(now)));
    match std::fs::write(&path, csv.as_bytes()) {
        Ok(_) => ExportResult {
            ok: true,
            path: path.to_string_lossy().to_string(),
            bytes: csv.len(),
            summary: format!("已导出 {} 轮明细（估算费用合计 ¥{:.4}）", rows.len(), cost_total),
            content: None,
        },
        Err(e) => ExportResult { ok: false, summary: format!("导出 CSV 失败: {e}"), ..Default::default() },
    }
}

/// 导出指定范围的 JSON 报表（趋势 + 会话摘要 + 逐轮明细）
pub fn export_report_json(
    snapshot: &SnapshotPayload,
    store: &HistoryStore,
    since: f64,
    range_key: &str,
    ctx: &BillingCtx,
    exports_dir: &Path,
    now: f64,
) -> ExportResult {
    let agg = store.agg_since(since);
    let turns: Vec<serde_json::Value> = store
        .turns_since(since)
        .into_iter()
        .map(|t| {
            let cache_arg = if t.cache_explicit { Some(t.cache_in_tok) } else { None };
            let bill = crate::billing::engine::bill_turn(ctx, t.in_tok, t.out_tok, cache_arg);
            serde_json::json!({
                "session_id": t.session_id, "agent": t.agent, "seq": t.seq, "ts": t.ts,
                "in_tok": t.in_tok, "out_tok": t.out_tok, "cache_in_tok": t.cache_in_tok,
                "tools": t.tools, "model": t.model, "flags": t.flags, "summary": t.summary,
                "cost_cny": bill.as_ref().map(|b| b.cost_cny).unwrap_or(0.0),
                "saved_cny": bill.as_ref().map(|b| b.saved_cny).unwrap_or(0.0),
            })
        })
        .collect();
    let payload = serde_json::json!({
        "generated_at": snapshot.generated_at,
        "range": range_key,
        "model": snapshot.model,
        "multiplier": snapshot.multiplier,
        "totals": snapshot.totals,
        "range_summary": {
            "turns": agg.turns, "in_tok": agg.in_tok, "out_tok": agg.out_tok,
            "cost_cny": agg_cost_cny(ctx, &agg),
        },
        "sessions": snapshot.sessions,
        "trend": snapshot.trend,
        "turns": turns,
        "note": "本地估算值，非官方账单",
    });
    let body = serde_json::to_string_pretty(&payload).unwrap_or_else(|_| "{}".into());
    let _ = std::fs::create_dir_all(exports_dir);
    let path = exports_dir.join(format!("dounai_report_{}_{}.json", range_key, ts_label(now)));
    match std::fs::write(&path, body.as_bytes()) {
        Ok(_) => ExportResult {
            ok: true,
            path: path.to_string_lossy().to_string(),
            bytes: body.len(),
            summary: format!("已导出 JSON 报表（{} 轮）", agg.turns),
            content: None,
        },
        Err(e) => ExportResult { ok: false, summary: format!("导出 JSON 失败: {e}"), ..Default::default() },
    }
}

/// 全量配置 + 价目一键备份 JSON
pub fn export_config_bundle(settings: &UserSettings, pricing: &PricingConfig, exports_dir: &Path) -> ExportResult {
    let bundle = serde_json::json!({
        "kind": "dounai-config-bundle",
        "version": 2,
        "exported_at": crate::util::fmt_local(now_ts()),
        "settings": settings,
        "pricing": pricing,
    });
    let body = serde_json::to_string_pretty(&bundle).unwrap_or_else(|_| "{}".into());
    let _ = std::fs::create_dir_all(exports_dir);
    let path = exports_dir.join(format!("dounai_config_bundle_{}.json", ts_label(now_ts())));
    match std::fs::write(&path, body.as_bytes()) {
        Ok(_) => ExportResult {
            ok: true,
            path: path.to_string_lossy().to_string(),
            bytes: body.len(),
            summary: format!("已备份设置与价目到 {}", path.display()),
            content: Some(body),
        },
        Err(e) => ExportResult { ok: false, summary: format!("备份失败: {e}"), ..Default::default() },
    }
}

/// 解析并校验配置备份；返回 (settings, pricing, 摘要)
pub fn parse_config_bundle(raw: &str) -> Result<(UserSettings, PricingConfig, String), String> {
    let v: serde_json::Value = serde_json::from_str(raw).map_err(|e| format!("不是合法 JSON: {e}"))?;
    if v.get("kind").and_then(|x| x.as_str()) != Some("dounai-config-bundle") {
        return Err("不是 dounai 配置备份文件（缺少 kind=dounai-config-bundle）".into());
    }
    let settings: UserSettings = v
        .get("settings")
        .cloned()
        .map(serde_json::from_value)
        .transpose()
        .map_err(|e| format!("settings 字段无效: {e}"))?
        .unwrap_or_default();
    let pricing: PricingConfig = v
        .get("pricing")
        .cloned()
        .map(serde_json::from_value)
        .transpose()
        .map_err(|e| format!("pricing 字段无效: {e}"))?
        .unwrap_or_else(crate::pricing::default_pricing);
    let settings = sanitize(settings);
    let summary = format!("将恢复设置（主题 {}）与 {} 条模型价目", settings.theme, pricing.models.len());
    Ok((settings, pricing, summary))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::billing::engine::tests::{test_catalog, test_pricing};

    #[test]
    fn config_bundle_roundtrip_and_validation() {
        let dir = std::env::temp_dir().join(format!("dounai_bundle_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let mut s = UserSettings::default();
        s.theme = "obsidian".into();
        s.daily_budget = 66.0;
        let p = test_pricing();
        let res = export_config_bundle(&s, &p, &dir);
        assert!(res.ok, "{}", res.summary);
        let raw = res.content.unwrap();
        let (s2, p2, _) = parse_config_bundle(&raw).unwrap();
        assert_eq!(s2.theme, "obsidian");
        assert_eq!(s2.daily_budget, 66.0);
        assert!(p2.models.contains_key("DeepSeek V4.1 Flash"));
        assert!(parse_config_bundle("{}").is_err());
        assert!(parse_config_bundle("not json").is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn csv_export_has_bom_and_rows() {
        let dir = std::env::temp_dir().join(format!("dounai_csv_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let store = HistoryStore::open_in_memory().unwrap();
        // 直接写入 turns_v2
        store
            .conn
            .execute(
                "INSERT INTO turns_v2(session_id, agent, seq, ts, in_tok, out_tok, cache_in_tok, cache_explicit, tools, tool_list, summary, flags, model, errored) \
                 VALUES ('s1','a1',1,?1,1000,200,0,0,1,'[[\"read_file\",1]]','摘要, 带逗号','[\"compress\"]','m',0)",
                [now_ts()],
            )
            .unwrap();
        let pricing = test_pricing();
        let s = UserSettings::default();
        let catalog = test_catalog();
        let ctx = BillingCtx { pricing: &pricing, settings: &s, catalog: &catalog, model: Some("DeepSeek V4.1 Flash") };
        let res = export_turns_csv(&store, 0.0, "today", &ctx, &dir, now_ts());
        assert!(res.ok, "{}", res.summary);
        let bytes = std::fs::read(&res.path).unwrap();
        assert_eq!(&bytes[..3], &[0xEF, 0xBB, 0xBF]);
        let text = String::from_utf8_lossy(&bytes[3..]).to_string();
        assert!(text.contains("\"摘要, 带逗号\""));
        assert!(text.contains("read_file×1"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}