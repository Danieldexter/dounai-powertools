//! 任意会话导出干净 Markdown：带统计头 + 可选折叠工具输出 + 截断保护（UTF-8，无乱码）。

use crate::types::MdExportOptions;
use crate::util::{est_tokens, preview, value_text};
use serde_json::Value;
use std::collections::HashMap;
use std::path::Path;

#[derive(Clone, Debug, Default)]
pub struct MdHeader {
    pub session_id: String,
    pub agent: String,
    pub title: String,
    pub model: String,
    pub multiplier: f64,
    pub turns: i64,
    pub in_tokens: i64,
    pub out_tokens: i64,
    pub cost_cny: f64,
    pub saved_cny: f64,
    pub context_pct: Option<f64>,
    pub compacts: i64,
    pub exported_at: String,
}

const MAX_TOOL_CONTENT_CHARS: usize = 6000;

fn truncate(s: &str, n: usize) -> (String, bool) {
    if s.chars().count() <= n {
        (s.to_string(), false)
    } else {
        (s.chars().take(n).collect(), true)
    }
}

pub fn render_header(h: &MdHeader) -> String {
    let mut out = String::new();
    let title = if h.title.trim().is_empty() { format!("会话 {}", h.session_id) } else { h.title.trim().to_string() };
    out.push_str(&format!("# {}\n\n", escape_md_heading(&title)));
    out.push_str(&format!("> - 会话 ID：`{}`（Agent：`{}`）\n", h.session_id, h.agent));
    out.push_str(&format!("> - 模型：{}（{}x 倍率）\n", if h.model.is_empty() { "未知" } else { &h.model }, trim_num(h.multiplier)));
    out.push_str(&format!(
        "> - 轮次：{} · 估算输入 {} tok · 模型输出 {} tok\n",
        h.turns, h.in_tokens, h.out_tokens
    ));
    out.push_str(&format!(
        "> - 估算费用：¥{:.4}（缓存省费 ¥{:.4}，估算值，非官方账单）\n",
        h.cost_cny, h.saved_cny
    ));
    if let Some(p) = h.context_pct {
        out.push_str(&format!("> - 上下文占用：{:.1}%\n", p));
    }
    if h.compacts > 0 {
        out.push_str(&format!("> - 上下文压缩：{} 次\n", h.compacts));
    }
    out.push_str(&format!("> - 导出时间：{} · 由 Doubao Powertools v2 导出\n\n---\n\n", h.exported_at));
    out
}

fn escape_md_heading(s: &str) -> String {
    s.replace(['\n', '\r'], " ").trim().to_string()
}

fn trim_num(v: f64) -> String {
    let s = format!("{:.4}", v);
    s.trim_end_matches('0').trim_end_matches('.').to_string()
}

/// 解析 trajectory.jsonl 并渲染正文
pub fn render_body(traj_text: &str, opts: &MdExportOptions) -> String {
    let mut out = String::new();
    let mut tool_names: HashMap<String, String> = HashMap::new();
    let mut turn_seq: i64 = 0;

    for line in traj_text.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let Ok(msg) = serde_json::from_str::<Value>(line) else { continue };
        let role = msg.get("role").and_then(|x| x.as_str()).unwrap_or("?");
        let content_val = msg.get("content").unwrap_or(&Value::Null);
        let text = value_text(content_val);
        let tcalls: Vec<&Value> = msg
            .get("tool_calls")
            .and_then(|x| x.as_array())
            .map(|a| a.iter().collect())
            .unwrap_or_default();

        match role {
            "user" => {
                if text.trim().is_empty() {
                    continue;
                }
                out.push_str("### 🙋 用户\n\n");
                out.push_str(text.trim());
                out.push_str("\n\n");
            }
            "assistant" => {
                turn_seq += 1;
                out.push_str(&format!("### 🤖 助手 · 第 {} 轮\n\n", turn_seq));
                if !text.trim().is_empty() {
                    out.push_str(text.trim());
                    out.push_str("\n\n");
                }
                for tc in &tcalls {
                    let fn_obj = tc.get("function");
                    let name = fn_obj.and_then(|f| f.get("name")).and_then(|x| x.as_str()).unwrap_or("?");
                    if let Some(id) = tc.get("id").and_then(|x| x.as_str()) {
                        tool_names.insert(id.to_string(), name.to_string());
                    }
                    if opts.include_tools {
                        let args = fn_obj.and_then(|f| f.get("arguments")).cloned().unwrap_or(Value::Null);
                        let args_txt = match &args {
                            Value::String(s) => s.clone(),
                            other => other.to_string(),
                        };
                        out.push_str(&format!("- 🔧 调用工具 `{}`：`{}`\n", name, preview(&args_txt, 160).replace('`', "'")));
                    }
                }
                if !tcalls.is_empty() && opts.include_tools {
                    out.push('\n');
                }
            }
            "tool" => {
                if !opts.include_tools {
                    continue;
                }
                let tcid = msg.get("tool_call_id").and_then(|x| x.as_str()).unwrap_or("");
                let name = tool_names.get(tcid).cloned().unwrap_or_else(|| "tool".into());
                let (body, cut) = truncate(&text, MAX_TOOL_CONTENT_CHARS);
                let tok = est_tokens(&text);
                let fence = if body.contains("```") { "~~~~" } else { "```" };
                if opts.fold_tool_output {
                    out.push_str(&format!(
                        "<details>\n<summary>🛠 工具结果 · {} · ~{} tok{}</summary>\n\n{}text\n{}\n{}text\n\n</details>\n\n",
                        name,
                        tok,
                        if cut { " · 已截断" } else { "" },
                        fence,
                        body.trim_end(),
                        fence
                    ));
                } else {
                    out.push_str(&format!(
                        "**🛠 工具结果 · {} · ~{} tok{}**\n\n{}text\n{}\n{}text\n\n",
                        name,
                        tok,
                        if cut { " · 已截断" } else { "" },
                        fence,
                        body.trim_end(),
                        fence
                    ));
                }
            }
            _ => {}
        }
    }
    out
}

pub fn render_markdown(traj_text: &str, header: &MdHeader, opts: &MdExportOptions) -> String {
    let mut out = String::new();
    if opts.include_stats {
        out.push_str(&render_header(header));
    }
    out.push_str(&render_body(traj_text, opts));
    out
}

pub fn read_traj_text(path: &Path) -> String {
    std::fs::read(path).map(|b| String::from_utf8_lossy(&b).into_owned()).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_traj() -> String {
        [
            r#"{"role":"user","content":"请检查标定逻辑"}"#,
            r#"{"role":"assistant","content":"我先读取文件","tool_calls":[{"id":"t1","type":"function","function":{"name":"read_file","arguments":{"path":"a.cpp"}}}]}"#,
            r#"{"role":"tool","tool_call_id":"t1","content":"int main() { return 0; }"}"#,
            r#"{"role":"assistant","content":"结论：offset 计算有误"}"#,
        ]
        .join("\n")
    }

    #[test]
    fn renders_clean_markdown_with_header_and_folded_tools() {
        let header = MdHeader {
            session_id: "s1".into(),
            agent: "a1".into(),
            title: "标定检查".into(),
            model: "DeepSeek V4.1 Flash".into(),
            multiplier: 0.01,
            turns: 2,
            in_tokens: 1234,
            out_tokens: 56,
            cost_cny: 0.0012,
            saved_cny: 0.0004,
            context_pct: Some(20.2),
            compacts: 1,
            exported_at: "2026-12-17 15:30:00".into(),
        };
        let opts = MdExportOptions { include_tools: true, fold_tool_output: true, include_stats: true, agent: None };
        let md = render_markdown(&sample_traj(), &header, &opts);
        assert!(md.starts_with("# 标定检查\n"));
        assert!(md.contains("会话 ID：`s1`"));
        assert!(md.contains("DeepSeek V4.1 Flash（0.01x 倍率）"));
        assert!(md.contains("估算费用：¥0.0012"));
        assert!(md.contains("上下文压缩：1 次"));
        assert!(md.contains("### 🙋 用户"));
        assert!(md.contains("### 🤖 助手 · 第 1 轮"));
        assert!(md.contains("调用工具 `read_file`"));
        assert!(md.contains("<details>"));
        assert!(md.contains("<summary>🛠 工具结果 · read_file"));
        assert!(md.contains("int main() { return 0; }"));
        assert!(md.contains("结论：offset 计算有误"));

        let opts2 = MdExportOptions { include_tools: true, fold_tool_output: false, include_stats: false, agent: None };
        let md2 = render_markdown(&sample_traj(), &header, &opts2);
        assert!(!md2.starts_with("# 标定检查"));
        assert!(!md2.contains("<details>"));
        assert!(md2.contains("**🛠 工具结果 · read_file"));

        let opts3 = MdExportOptions { include_tools: false, fold_tool_output: true, include_stats: true, agent: None };
        let md3 = render_markdown(&sample_traj(), &header, &opts3);
        assert!(!md3.contains("工具结果"));
        assert!(!md3.contains("调用工具"));
        assert!(md3.contains("结论：offset 计算有误"));
    }

    #[test]
    fn truncates_giant_tool_output() {
        let big = "x".repeat(10_000);
        let traj = format!(
            "{}\n{}\n{}\n",
            r#"{"role":"assistant","content":"","tool_calls":[{"id":"t1","function":{"name":"run_terminal","arguments":"ls"}}]}"#,
            serde_json::json!({"role":"tool","tool_call_id":"t1","content": big}).to_string(),
            r#"{"role":"assistant","content":"done"}"#
        );
        let opts = MdExportOptions { include_tools: true, fold_tool_output: true, include_stats: false, agent: None };
        let md = render_markdown(&traj, &MdHeader::default(), &opts);
        assert!(md.contains("已截断"));
        assert!(md.chars().count() < 8000);
    }
}