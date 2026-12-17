//! 异常事件辅助：模型未定价提示（其余检测在增量解析阶段完成并落库）。

use crate::billing::engine::BillingCtx;
use crate::types::AnomalyEvent;
use crate::util::now_ts;

/// 若当前模型未在价目表单独定价（占位行 `estimated_base`），返回一条 `model_unpriced` 提示事件
pub fn model_unpriced_event(ctx: &BillingCtx, session_id: &str, agent_id: &str) -> Option<AnomalyEvent> {
    let model = ctx.model?;
    if ctx.multiplier() == 0.0 {
        return None; // 免费 / 自动(0x) 不需要提示
    }
    if ctx.is_priced() {
        return None;
    }
    Some(AnomalyEvent {
        id: 0,
        session_id: session_id.to_string(),
        agent_id: agent_id.to_string(),
        turn_seq: 0,
        ts: now_ts(),
        kind: "model_unpriced".into(),
        severity: "warn".into(),
        summary: format!("模型「{}」未单独定价，当前按基准价 × 倍率估算；可在设置页一键补录", model),
    })
}