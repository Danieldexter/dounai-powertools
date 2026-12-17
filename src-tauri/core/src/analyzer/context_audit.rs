//! 上下文体检：大文件 / 大消息占用 Top 归因与瘦身建议。

use crate::types::*;
use crate::util::fmt_num;

/// 生成上下文体检报告
pub fn build_context_audit(
    agent: &AgentInfo,
    context_used: i64,
    context_pct: Option<f64>,
    loops: i64,
    errors: i64,
    compacts: i64,
) -> ContextAuditReport {
    let mut suspects: Vec<AuditSuspect> = Vec::new();

    for f in &agent.tool_result_files {
        suspects.push(AuditSuspect {
            kind: "tool_result".into(),
            label: f.name.clone(),
            tokens: f.est_tokens,
            pct: 0.0,
            detail: format!("{:.1} KB · system/tool-results/{}", f.bytes as f64 / 1024.0, f.name),
        });
    }
    for f in &agent.sys_files {
        let is_memory = f.name.to_uppercase().contains("MEMORY") || f.name.ends_with("board.md");
        suspects.push(AuditSuspect {
            kind: if is_memory { "memory".into() } else { "sysfile".into() },
            label: f.name.clone(),
            tokens: f.est_tokens,
            pct: 0.0,
            detail: format!("{:.1} KB · 会话系统文件", f.bytes as f64 / 1024.0),
        });
    }
    for it in agent.top_items.iter().take(6) {
        suspects.push(AuditSuspect {
            kind: "message".into(),
            label: it.label.clone(),
            tokens: it.tokens,
            pct: 0.0,
            detail: it.preview.clone(),
        });
    }
    suspects.sort_by(|a, b| b.tokens.cmp(&a.tokens));
    suspects.truncate(12);
    // 分母取「上下文占用」与「可疑项合计」中的较大值，避免文件类占地超过 100% 的失真显示
    let tokens_sum: i64 = suspects.iter().map(|s| s.tokens).sum();
    let total = context_used.max(tokens_sum).max(1) as f64;
    for s in suspects.iter_mut() {
        s.pct = round1(s.tokens as f64 * 100.0 / total);
    }

    let mut suggestions: Vec<String> = Vec::new();
    if let Some(p) = context_pct {
        if p >= 75.0 {
            suggestions.push(format!(
                "上下文已占用 {}%，建议尽快开新会话，或先总结要点后执行 /compact",
                fmt_num(p, 1)
            ));
        }
    }
    if let Some(top) = suspects.first() {
        match top.kind.as_str() {
            "tool_result" => suggestions.push(format!(
                "最大占用来自工具结果文件 {}（约 {} tok，占 {}%）：改用 read_file 分页/offset 定点读取，并及时清理不再需要的 tool-results",
                top.label, top.tokens, fmt_num(top.pct, 1)
            )),
            "memory" => suggestions.push(format!(
                "{} 占用约 {} tok（占 {}%）：建议精简记忆 / 看板文件，只保留长期有效结论",
                top.label, top.tokens, fmt_num(top.pct, 1)
            )),
            "message" => {
                if top.tokens as f64 / total > 0.3 {
                    suggestions.push(format!(
                        "最大单条消息 {} 约 {} tok（占 {}%）：避免整文件读入或粘贴超长日志，改用分段读取",
                        top.label, top.tokens, fmt_num(top.pct, 1)
                    ));
                }
            }
            _ => {}
        }
    }
    if loops > 0 {
        suggestions.push(format!("检测到 {} 次疑似工具死循环，建议检查最近轮次的重复调用，避免持续烧 Token", loops));
    }
    if compacts > 0 {
        suggestions.push(format!("已触发 {} 次上下文压缩，说明会话较长，建议阶段性总结后开新会话", compacts));
    }
    if errors > 0 {
        suggestions.push(format!("存在 {} 条工具报错，可在明细页「异常与报错」筛选中逐条查看", errors));
    }
    if suggestions.is_empty() {
        suggestions.push("上下文占用健康，未发现明显瘦身项".into());
    }

    ContextAuditReport {
        session_id: agent.session.clone(),
        agent_id: agent.agent.clone(),
        total_tokens: context_used,
        context_pct,
        suspects,
        suggestions,
        loops,
        errors,
        compacts,
    }
}

fn round1(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_suspects_and_suggestions() {
        let agent = AgentInfo {
            session: "s1".into(),
            agent: "a1".into(),
            tool_result_files: vec![SysFile { name: "diff_041.txt".into(), bytes: 40_000, est_tokens: 4000 }],
            sys_files: vec![SysFile { name: "memory/MEMORY.md".into(), bytes: 6000, est_tokens: 1500 }],
            top_items: vec![TopItem { label: "#3 assistant".into(), role: "assistant".into(), tokens: 500, preview: "…".into(), index: 3 }],
            ..Default::default()
        };
        let rep = build_context_audit(&agent, 10_000, Some(82.0), 1, 2, 1);
        assert_eq!(rep.suspects[0].kind, "tool_result");
        assert_eq!(rep.suspects[0].tokens, 4000);
        assert!((rep.suspects[0].pct - 40.0).abs() < 1e-6);
        assert!(rep.suggestions.iter().any(|s| s.contains("75") || s.contains("新会话")));
        assert!(rep.suggestions.iter().any(|s| s.contains("tool-results")));
        assert!(rep.suggestions.iter().any(|s| s.contains("死循环")));
        assert_eq!(rep.loops, 1);
        assert_eq!(rep.errors, 2);
        assert_eq!(rep.compacts, 1);
        // 健康状态
        let healthy = build_context_audit(&AgentInfo::default(), 1000, Some(5.0), 0, 0, 0);
        assert!(healthy.suggestions[0].contains("健康"));
    }
}