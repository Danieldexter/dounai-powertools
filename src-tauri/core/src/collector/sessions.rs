//! 多 Agent 增量解析：按字节偏移量解析 `trajectory.jsonl`，缓存解析状态（`AgentState`），
//! 只在文件变化时解析新增的完整行；文件被截断/重写（/compact）时自动重置并记录压缩事件。
//! 同时提供 CJK Token 估算、工具调用统计、异常检测（工具报错 / 空回复 / 死循环嫌疑 / 压缩）。

use crate::types::*;
use crate::util::{est_tokens, fmt_local, preview, value_text};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

// ---------------------------------------------------------------------------
// 可持久化的增量解析状态
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct AgentState {
    pub offset: u64,
    pub cum: i64,
    pub seq: i64,
    pub line_index: i64,
    pub assistant_turns: i64,
    pub user_messages: i64,
    pub tool_result_messages: i64,
    pub tool_calls: i64,
    pub images: i64,
    pub model_out_tokens: i64,
    pub billed_input_tokens: i64,
    #[serde(default)]
    pub cache_read_tokens: i64,
    pub tool_stats: BTreeMap<String, ToolStat>,
    pub tool_id_names: HashMap<String, String>,
    pub cum_curve: Vec<i64>,
    pub steps: Vec<StepPoint>,
    pub top_items: Vec<TopItem>,
    pub timeline: Vec<TimelineEntry>,
    pub last_call_sig: String,
    pub last_call_streak: i64,
    pub loop_flagged_turn: i64,
    pub prev_turn_in_tok: i64,
    pub errored_turns: Vec<i64>,
    pub anomalies: Vec<AnomalyEvent>,
    /// 疑似 Skill 调用/读取的参数指纹（key: 工具名|小写参数截断）
    #[serde(default)]
    pub skill_hits: BTreeMap<String, i64>,
    /// 按项目/工作区聚合的工具调用、报错与工具分布
    #[serde(default)]
    pub project_stats: BTreeMap<String, ProjectAccum>,
    /// 最近一条 assistant 消息发起工具调用所涉及的项目（供随后 tool 报错归因）
    #[serde(default)]
    pub last_turn_projects: Vec<String>,
    /// P3 新增字段（skill_hits / project_stats / tool errors / cache_read）的扫描版本；
    /// 低于当前版本会触发一次全量重扫回填。
    #[serde(default)]
    pub p3_scan_v: i32,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct ProjectAccum {
    pub calls: i64,
    pub errors: i64,
    pub tools: BTreeMap<String, i64>,
}

/// 一次增量扫描的产物
pub struct AgentScan {
    pub info: AgentInfo,
    pub state: AgentState,
    pub new_turns: Vec<NewTurn>,
    pub cleared_turns: bool,
    pub new_messages: Vec<FtsMessage>,
    pub anomalies: Vec<AnomalyEvent>,
    pub compact: Option<CompactEvent>,
    pub rewritten: bool,
    pub state_changed: bool,
    /// 本次增量扫描中新到达的用户消息命中的桌宠互动意图（回填历史时不产生）
    pub intents: Vec<PetIntentEvent>,
}

const MAX_TIMELINE: usize = 40;
const MAX_TOP_ITEMS: usize = 40;
const MAX_STEPS: usize = 420;
const MAX_CUM_CURVE: usize = 4000;
const MAX_ANOMALIES: usize = 120;
const MAX_ERRORED_TURNS: usize = 300;

fn is_tool_error(text: &str) -> bool {
    static EXIT_RE: OnceLock<Regex> = OnceLock::new();
    let t = text.trim_start();
    if t.is_empty() {
        return false;
    }
    // 按字符边界截取前 400 个字符（CJK 多字节字符不能按字节切片，否则会 panic）
    let head: String = t.chars().take(400).collect();
    let head = head.as_str();
    if head.starts_with("Error")
        || head.starts_with("error:")
        || head.starts_with("Traceback (most recent call last)")
        || head.starts_with("Command failed")
        || head.starts_with("fatal:")
        || head.starts_with("panic:")
    {
        return true;
    }
    let lower = head.to_lowercase();
    if lower.contains("\"iserror\":true")
        || lower.contains("\"iserror\": true")
        || lower.contains("tool_disabled_in_env")
        || lower.contains("panicked at")
    {
        return true;
    }
    let re = EXIT_RE.get_or_init(|| {
        Regex::new(r"(?i)(?:exit code|exited with code|exit status)\s*[:=]?\s*([1-9]\d*)").expect("exit code regex")
    });
    re.is_match(head)
}

fn extract_cache_tokens(msg: &Value) -> Option<i64> {
    const KEYS: [&str; 4] = ["cache_read_input_tokens", "cache_read_tokens", "cached_tokens", "cache_input_tokens"];
    for container in [Some(msg), msg.get("usage")].into_iter().flatten() {
        for k in KEYS {
            if let Some(v) = container.get(k).and_then(|x| x.as_i64()) {
                if v >= 0 {
                    return Some(v);
                }
            }
        }
    }
    None
}

fn truncate_chars(s: &str, max_chars: usize) -> String {
    // 单趟扫描找到第 max_chars 个字符的字节边界，避免 chars().count() + take 两趟遍历长文本
    match s.char_indices().nth(max_chars) {
        Some((idx, _)) => s[..idx].to_string(),
        None => s.to_string(),
    }
}

fn bump_counter(counter: &mut Vec<(String, i64)>, name: &str) {
    if let Some(e) = counter.iter_mut().find(|(n, _)| n == name) {
        e.1 += 1;
    } else {
        counter.push((name.to_string(), 1));
    }
}

fn read_text_lossy(path: &Path) -> String {
    std::fs::read(path).map(|b| String::from_utf8_lossy(&b).into_owned()).unwrap_or_default()
}

fn collect_files_recursive(dir: &Path, base: &Path, out: &mut Vec<SysFile>, skip_components: &[&str]) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    let mut entries: Vec<PathBuf> = rd.filter_map(|e| e.ok()).map(|e| e.path()).collect();
    entries.sort();
    for p in entries {
        let name = p.file_name().and_then(|s| s.to_str()).unwrap_or("");
        if skip_components.contains(&name) {
            continue;
        }
        if p.is_dir() {
            collect_files_recursive(&p, base, out, skip_components);
        } else if p.is_file() {
            let Ok(meta) = p.metadata() else { continue };
            if meta.len() == 0 {
                continue;
            }
            let rel = p.strip_prefix(base).unwrap_or(&p).to_string_lossy().replace('\\', "/");
            let text = read_text_lossy(&p);
            out.push(SysFile { name: rel, bytes: meta.len() as i64, est_tokens: est_tokens(&text) });
        }
    }
}

fn collect_tool_result_files(sys_dir: &Path) -> Vec<SysFile> {
    let mut out = Vec::new();
    let tr_dir = sys_dir.join("tool-results");
    let Ok(rd) = std::fs::read_dir(&tr_dir) else { return out };
    let mut paths: Vec<PathBuf> = rd.filter_map(|e| e.ok()).map(|e| e.path()).filter(|p| p.is_file()).collect();
    paths.sort();
    for p in paths {
        let Ok(meta) = p.metadata() else { continue };
        let text = read_text_lossy(&p);
        out.push(SysFile {
            name: p.file_name().and_then(|s| s.to_str()).unwrap_or("").to_string(),
            bytes: meta.len() as i64,
            est_tokens: est_tokens(&text),
        });
    }
    out
}

fn project_of_path(raw: &str) -> Option<String> {
    let raw_norm = raw.trim().trim_matches(|c| c == '"' || c == '\'').replace('/', "\\");
    // 工具参数是 JSON 文本，Windows 路径常带转义双反斜杠；统一折叠成单反斜杠
    let norm = raw_norm.split('\\').filter(|s| !s.is_empty()).collect::<Vec<_>>().join("\\");
    let low = norm.to_lowercase();
    if norm.len() < 5 {
        return None;
    }
    // 系统 / 缓存目录精准黑名单（不再一刀切排除整个 C:\Users\，用户目录下的 Desktop / Documents / source\repos 等项目可正常归户）
    if low.contains("\\appdata\\")
        || low.contains("\\temp\\")
        || low.contains("\\downloads\\")
        || low.contains("\\.cache\\")
        || low.contains("\\.cargo\\")
        || low.contains("\\.npm\\")
        || low.contains("\\.rustup\\")
        || low.contains("\\.vscode\\")
        || low.contains("\\.gemini\\")
        || low.contains("\\.cursor\\")
        || low.contains("\\.doubao")
        || low.contains("\\ntuser")
        || low.contains("\\node_modules\\")
        || low.contains("\\.sessions\\")
        || low.contains("tool-results")
        || low.starts_with("c:\\windows")
        || low.starts_with("c:\\program")
    {
        return None;
    }
    let parts: Vec<&str> = norm.split('\\').filter(|s| !s.is_empty()).collect();
    if parts.len() < 3 || !parts[0].ends_with(':') || parts[0].len() != 2 {
        return None;
    }
    // 过滤代码片段 / 转义换行造成的伪路径：目录段不得含空白、控制字符或常见代码符号
    for seg in &parts[1..] {
        if seg.is_empty()
            || seg.len() > 90
            || seg.chars().any(|c| {
                c.is_control()
                    || c.is_whitespace()
                    || matches!(c, '{' | '}' | '(' | ')' | '[' | ']' | ';' | '=' | '<' | '>' | '|' | '*' | '?' | '"' | '\'' | '`' | '#')
            })
        {
            return None;
        }
    }
    let first_dir = parts[1].to_lowercase();
    if matches!(
        first_dir.as_str(),
        "wxwork" | "wechat" | "weixin" | "downloads" | "temp" | "windows" | "program files" | "program files (x86)" | "appdata"
    ) {
        return None;
    }
    // C:\Users\<user>\<容器>\<项目>：只接受常见项目容器目录，并截断到具体项目文件夹层级
    if first_dir == "users" {
        if parts.len() < 5 {
            return None;
        }
        let container = parts[3].to_lowercase();
        let grouping = |s: &str| matches!(s, "github" | "repos" | "projects" | "source" | "code" | "workspace");
        let end = match container.as_str() {
            "source" => {
                if parts.get(4).map(|s| s.eq_ignore_ascii_case("repos")).unwrap_or(false) {
                    6
                } else {
                    5
                }
            }
            "documents" | "onedrive" => {
                if parts.get(4).map(|s| grouping(&s.to_lowercase())).unwrap_or(false) {
                    6
                } else {
                    5
                }
            }
            "desktop" | "projects" | "ideaprojects" | "repos" | "code" | "dev" | "workspace" => 5,
            _ => return None,
        };
        if parts.len() < end {
            return None;
        }
        if parts.len() == end && parts[end - 1].contains('.') {
            return None; // 容器根目录下的散落文件，不是项目文件夹
        }
        return Some(parts[..end].join("\\"));
    }
    let markers = ["src", "src-tauri", "docs", "tests", "scripts", "assets", "public", "packages", "crates", "lib", "backend", "frontend", "app"];
    let mut cut = None;
    for (i, p) in parts.iter().enumerate().skip(1) {
        if markers.contains(&p.to_lowercase().as_str()) {
            cut = Some(i);
            break;
        }
    }
    let fallback = if parts.len() >= 4 {
        3
    } else if parts.len() == 3 && parts[2].contains('.') {
        2
    } else {
        parts.len()
    };
    let end = cut.map(|i| i.min(3).max(2)).unwrap_or(fallback);
    if end < 2 {
        return None;
    }
    Some(parts[..end].join("\\"))
}

/// 从工具参数中提取绝对路径所属的项目/工作区顶层目录
pub fn extract_projects(args: &str) -> Vec<String> {
    static PATH_RE: OnceLock<Regex> = OnceLock::new();
    let re = PATH_RE.get_or_init(|| Regex::new(r#"[A-Za-z]:[\\/][^"'\r\n\t,;)\]}]+"#).unwrap());
    let mut out: Vec<String> = Vec::new();
    for m in re.find_iter(args) {
        let raw = m.as_str().trim_end_matches(|c: char| matches!(c, '.' | ',' | ';' | ':' | ')' | ']' | '}' | '"' | '\''));
        // 过滤 URL（如 http:// / https:// / 伪协议 p://）与紧贴在字母后的伪盘符（如 "http:" 里的 p:）
        if raw.contains("://") {
            continue;
        }
        let start_idx = m.start();
        if start_idx > 0 {
            let prev = args[..start_idx].chars().next_back().unwrap_or(' ');
            if prev.is_ascii_alphanumeric() || prev == '_' {
                continue;
            }
        }
        if let Some(p) = project_of_path(raw) {
            if !out.contains(&p) {
                out.push(p);
            }
        }
    }
    out.sort();
    out
}

fn is_skill_related(name: &str, args_low: &str) -> bool {
    let n = name.to_lowercase();
    n == "skill"
        || n.contains("skill")
        || args_low.contains("skill.md")
        || args_low.contains("\"skill\"")
        || args_low.contains("skill_id")
        || args_low.contains("\\skills\\")
        || args_low.contains("/skills/")
}

fn role_hint_of(cands: &[std::path::PathBuf]) -> String {
    for p in cands {
        let Ok(bytes) = std::fs::read(p) else { continue };
        let text = String::from_utf8_lossy(&bytes);
        for line in text.lines() {
            let l = line.trim().trim_start_matches('#').trim();
            if !l.is_empty() {
                return truncate_chars(l, 80);
            }
        }
    }
    String::new()
}

// ---------------------------------------------------------------------------
// 主入口
// ---------------------------------------------------------------------------

pub fn scan_agent(
    sessions_dir: &Path,
    session_id: &str,
    agent_id: &str,
    context_limit: i64,
    prev: Option<&AgentState>,
    now: f64,
    default_model: Option<&str>,
) -> Option<AgentScan> {
    scan_agent_with_limits(
        sessions_dir,
        session_id,
        agent_id,
        context_limit,
        prev,
        now,
        default_model,
        FtsLimits::default(),
    )
}

#[allow(clippy::too_many_arguments)]
pub fn scan_agent_with_limits(
    sessions_dir: &Path,
    session_id: &str,
    agent_id: &str,
    context_limit: i64,
    prev: Option<&AgentState>,
    now: f64,
    default_model: Option<&str>,
    fts_limits: FtsLimits,
) -> Option<AgentScan> {
    let agent_dir = sessions_dir.join(session_id).join("agents").join(agent_id);
    let sys_dir = agent_dir.join("system");
    let traj = sys_dir.join("trajectory.jsonl");
    if !traj.is_file() {
        return None;
    }
    let meta = std::fs::metadata(&traj).ok()?;
    let size = meta.len();
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs_f64())
        .unwrap_or(now);
    let sess_dir = sessions_dir.join(session_id);

    let had_prev = prev.is_some();
    let mut state = prev.cloned().unwrap_or_default();
    let prev_cum = state.cum;
    let mut rewritten = false;
    let mut compact_before: Option<(i64, Vec<CompactDiffItem>, Vec<CompactDiffItem>)> = None;
    if had_prev && size < state.offset {
        // trajectory 被客户端截断/重写：可能发生了上下文压缩（/compact 或自动摘要）
        // 先记录压缩前的大上下文条目与 tool-results 文件，供压缩后 Diff 复盘
        let dropped_items: Vec<CompactDiffItem> = state
            .top_items
            .iter()
            .take(8)
            .map(|t| CompactDiffItem {
                label: t.label.clone(),
                tokens: t.tokens,
                preview: truncate_chars(&t.preview, 140),
            })
            .collect();
        let dropped_tool_files: Vec<CompactDiffItem> = collect_tool_result_files(&sys_dir)
            .into_iter()
            .take(5)
            .map(|f| CompactDiffItem {
                label: f.name.clone(),
                tokens: f.est_tokens,
                preview: format!("{} · {} KB", f.name, (f.bytes / 1024).max(1)),
            })
            .collect();
        compact_before = Some((state.assistant_turns, dropped_items, dropped_tool_files));
        rewritten = true;
        let keep_anomalies = std::mem::take(&mut state.anomalies);
        state = AgentState::default();
        state.anomalies = keep_anomalies;
    }
    // 旧版本缓存没有 P3 的 project_stats / skill_hits / tool errors：一次性全量重扫回填
    const P3_SCAN_VERSION: i32 = 2;
    if had_prev && state.p3_scan_v < P3_SCAN_VERSION {
        let keep_anomalies = std::mem::take(&mut state.anomalies);
        state = AgentState::default();
        state.anomalies = keep_anomalies;
        rewritten = true;
    }
    let backfill = !had_prev || rewritten;

    let mut new_turns: Vec<NewTurn> = Vec::new();
    let mut new_messages: Vec<FtsMessage> = Vec::new();
    let mut intents: Vec<PetIntentEvent> = Vec::new();
    let mut anomalies_before = state.anomalies.len();
    let mut compact: Option<CompactEvent> = None;
    let mut state_changed = rewritten;

    if size > state.offset {
        if let Ok(mut f) = std::fs::File::open(&traj) {
            if f.seek(SeekFrom::Start(state.offset)).is_ok() {
                let mut buf = Vec::new();
                if f.read_to_end(&mut buf).is_ok() {
                    if let Some(last_nl) = buf.iter().rposition(|b| *b == b'\n') {
                        let chunk = &buf[..=last_nl];
                        state.offset += chunk.len() as u64;
                        state_changed = true;
                        parse_chunk(
                            &mut state,
                            chunk,
                            session_id,
                            agent_id,
                            now,
                            mtime,
                            backfill,
                            default_model,
                            fts_limits,
                            &mut new_turns,
                            &mut new_messages,
                            &mut intents,
                        );
                    }
                }
            }
        }
    }

    // 旧版本缓存没有 P3 的 project_stats / skill_hits / tool errors / cache_read：一次性全量重扫回填
    state.p3_scan_v = P3_SCAN_VERSION;
    if had_prev && !state.anomalies.is_empty() {
        state_changed = true;
    }
    // 工具报错汇总到轮次（errored 标记）
    for t in new_turns.iter_mut() {
        if t.errored {
            continue;
        }
        if state.errored_turns.contains(&t.seq) {
            t.errored = true;
            if !t.flags.contains(&"error".to_string()) {
                t.flags.push("error".to_string());
            }
        }
    }

    // 压缩事件
    if rewritten && prev_cum > 0 && state.cum < prev_cum {
        let ev = CompactEvent {
            id: 0,
            session: session_id.to_string(),
            ts: now,
            from_tokens: prev_cum,
            to_tokens: state.cum,
            drop_tokens: prev_cum - state.cum,
            diff: compact_before.map(|(bt, di, df)| {
                let n_items = di.len();
                let n_files = df.len();
                CompactDiff {
                    before_turns: bt,
                    after_turns: state.assistant_turns,
                    dropped_items: di,
                    dropped_tool_files: df,
                    note: format!(
                        "压缩前 {} 轮 → 压缩后 {} 轮；丢弃 {} 条历史大上下文条目 / {} 个 tool-results 文件",
                        bt, state.assistant_turns, n_items, n_files
                    ),
                }
            }),
        };
        state.anomalies.push(AnomalyEvent {
            id: 0,
            session_id: session_id.to_string(),
            agent_id: agent_id.to_string(),
            turn_seq: state.seq,
            ts: now,
            kind: "compact_drop".into(),
            severity: "warn".into(),
            summary: format!(
                "上下文压缩：{} → {} tokens（↓{}）",
                prev_cum, state.cum, prev_cum - state.cum
            ),
        });
        compact = Some(ev);
    }

    // 异常列表裁剪
    if state.anomalies.len() > MAX_ANOMALIES {
        let drop_n = state.anomalies.len() - MAX_ANOMALIES;
        state.anomalies.drain(0..drop_n);
        anomalies_before = anomalies_before.saturating_sub(drop_n);
    }
    let anomalies: Vec<AnomalyEvent> = if state.anomalies.len() > anomalies_before {
        state.anomalies[anomalies_before..].to_vec()
    } else if rewritten || anomalies_before == 0 {
        state.anomalies.clone()
    } else {
        Vec::new()
    };

    // ---------------- 组装 AgentInfo ----------------
    let mut sys_files: Vec<SysFile> = Vec::new();
    collect_files_recursive(&sys_dir, &agent_dir, &mut sys_files, &["trajectory.jsonl", "tool-results", "poll-monitors"]);
    for extra in [sess_dir.join("board.md"), sess_dir.join("memory").join("MEMORY.md"), agent_dir.join("socket").join("findings.jsonl")] {
        if let Ok(m) = std::fs::metadata(&extra) {
            if m.is_file() && m.len() > 0 {
                let rel = extra.strip_prefix(&sess_dir).unwrap_or(&extra).to_string_lossy().replace('\\', "/");
                sys_files.push(SysFile { name: rel, bytes: m.len() as i64, est_tokens: est_tokens(&read_text_lossy(&extra)) });
            }
        }
    }
    let tool_result_files = collect_tool_result_files(&sys_dir);

    let sys_tokens: i64 = sys_files.iter().map(|f| f.est_tokens).sum();
    let context_tokens = state.cum + sys_tokens;
    let context_pct = if context_limit > 0 {
        Some(((context_tokens as f64) * 100.0 / context_limit as f64 * 10.0).round() / 10.0)
    } else {
        None
    };

    let mut tool_list: Vec<ToolStat> = state.tool_stats.values().cloned().collect();
    tool_list.sort_by(|a, b| b.calls.cmp(&a.calls).then(b.arg_tokens.cmp(&a.arg_tokens)).then(a.name.cmp(&b.name)));

    let total_calls: i64 = state.tool_stats.values().map(|s| s.calls).sum();
    state.tool_calls = total_calls;

    let info = AgentInfo {
        agent: agent_id.to_string(),
        session: session_id.to_string(),
        traj_path: traj.to_string_lossy().to_string(),
        last_active: fmt_local(mtime),
        last_active_ts: mtime,
        traj_bytes: size as i64,
        assistant_turns: state.assistant_turns,
        user_messages: state.user_messages,
        tool_result_messages: state.tool_result_messages,
        tool_calls: total_calls,
        images: state.images,
        model_out_tokens: state.model_out_tokens,
        billed_input_tokens: state.billed_input_tokens,
        cache_read_tokens: state.cache_read_tokens,
        conversation_tokens: state.cum,
        context_tokens,
        context_limit,
        context_pct,
        sys_files,
        tool_result_files,
        tool_stats: tool_list,
        steps: state.steps.clone(),
        cum_curve: state.cum_curve.clone(),
        top_items: state.top_items.clone(),
        timeline: state.timeline.clone(),
        role_hint: role_hint_of(&[sys_dir.join("assignment.md"), agent_dir.join("assignment.md"), sess_dir.join("assignment.md")]),
        model: default_model.map(|s| s.to_string()),
        cost_cny: 0.0,
        skill_hits: state.skill_hits.keys().cloned().collect(),
        project_stats: state
            .project_stats
            .iter()
            .map(|(project, acc)| ProjectStat {
                project: project.clone(),
                calls: acc.calls,
                errors: acc.errors,
                tools: acc.tools.clone(),
            })
            .collect(),
    };

    Some(AgentScan {
        info,
        state,
        new_turns,
        cleared_turns: rewritten,
        new_messages,
        anomalies,
        compact,
        rewritten,
        state_changed,
        intents,
    })
}

#[allow(clippy::too_many_arguments)]
fn parse_chunk(
    state: &mut AgentState,
    chunk: &[u8],
    session_id: &str,
    agent_id: &str,
    now: f64,
    mtime: f64,
    backfill: bool,
    default_model: Option<&str>,
    fts_limits: FtsLimits,
    new_turns: &mut Vec<NewTurn>,
    new_messages: &mut Vec<FtsMessage>,
    intents: &mut Vec<PetIntentEvent>,
) {
    for line in chunk.split(|b| *b == b'\n') {
        let line = match std::str::from_utf8(line) {
            Ok(s) => s.trim(),
            Err(_) => {
                let lossy = String::from_utf8_lossy(line);
                // 直接借用以 lossy 字符串解析比较麻烦，跳过非法 UTF-8 行即可
                let t = lossy.trim();
                if t.is_empty() {
                    continue;
                }
                continue;
            }
        };
        if line.is_empty() {
            continue;
        }
        let Ok(msg) = serde_json::from_str::<Value>(line) else { continue };

        let idx = state.line_index;
        state.line_index += 1;

        let role = msg.get("role").and_then(|x| x.as_str()).unwrap_or("?").to_string();
        let content_val = msg.get("content").unwrap_or(&Value::Null);
        let text = value_text(content_val);
        let tcalls: Vec<&Value> = msg
            .get("tool_calls")
            .and_then(|x| x.as_array())
            .map(|a| a.iter().collect())
            .unwrap_or_default();

        let msg_tokens = est_tokens(&text);
        let mut call_tokens: i64 = 0;
        let mut names: Vec<String> = Vec::new();
        let mut tool_counter: Vec<(String, i64)> = Vec::new();
        let mut sig_parts: Vec<String> = Vec::new();
        let mut turn_projects: Vec<String> = Vec::new();

        for tc in &tcalls {
            let fn_obj = tc.get("function");
            let name = fn_obj.and_then(|f| f.get("name")).and_then(|x| x.as_str()).unwrap_or("?").to_string();
            let args_val = fn_obj.and_then(|f| f.get("arguments")).cloned().unwrap_or(Value::Null);
            let args_txt = match &args_val {
                Value::String(s) => s.clone(),
                other => value_text(other),
            };
            let t = est_tokens(&args_txt);
            call_tokens += t;
            names.push(name.clone());
            bump_counter(&mut tool_counter, &name);
            sig_parts.push(format!("{}({})", name, truncate_chars(&args_txt, 160)));
            let st = state.tool_stats.entry(name.clone()).or_insert_with(|| ToolStat { name: name.clone(), ..Default::default() });
            st.calls += 1;
            st.arg_tokens += t;
            let low_args = args_txt.to_lowercase();
            if is_skill_related(&name, &low_args) && state.skill_hits.len() < 300 {
                let key = format!("{}|{}", name.to_lowercase(), truncate_chars(&low_args, 600));
                *state.skill_hits.entry(key).or_default() += 1;
            }
            for proj in extract_projects(&args_txt) {
                let acc = state.project_stats.entry(proj.clone()).or_default();
                acc.calls += 1;
                *acc.tools.entry(name.clone()).or_default() += 1;
                if !turn_projects.contains(&proj) {
                    turn_projects.push(proj);
                }
            }
            if let Some(id) = tc.get("id").and_then(|x| x.as_str()) {
                if !id.is_empty() {
                    state.tool_id_names.insert(id.to_string(), name.clone());
                }
            }
        }
        if state.tool_id_names.len() > 800 {
            state.tool_id_names.clear();
        }
        if let Some(arr) = msg.get("image_link_list").and_then(|x| x.as_array()) {
            state.images += arr.len() as i64;
        }

        let total = msg_tokens + call_tokens;
        let cum_before = state.cum;
        let mut turn_seq_for_fts = state.seq + 1;
        let mut assistant_step_for_timeline: Option<i64> = None;

        match role.as_str() {
            "assistant" => {
                state.seq += 1;
                let turn_seq = state.seq;
                turn_seq_for_fts = turn_seq;
                assistant_step_for_timeline = Some(turn_seq);
                state.assistant_turns += 1;
                state.model_out_tokens += total;
                state.billed_input_tokens += cum_before;

                let mut flags: Vec<String> = Vec::new();
                if state.prev_turn_in_tok > 1000 && cum_before < (state.prev_turn_in_tok as f64 * 0.6) as i64 {
                    flags.push("compress".into());
                }
                let msg_sig: String = truncate_chars(&sig_parts.join(";"), 1000);
                if !msg_sig.is_empty() {
                    if state.last_call_sig == msg_sig {
                        state.last_call_streak += 1;
                    } else {
                        state.last_call_sig = msg_sig;
                        state.last_call_streak = 1;
                    }
                    // 同一次连续重复只在第 3 轮记一条「死循环嫌疑」；第 4、5… 轮沿用同一 streak 不再重复记事件（否则异常列表与托盘通知会连环刷屏）
                    if state.last_call_streak == 3 && state.loop_flagged_turn != turn_seq {
                        flags.push("loop".into());
                        state.loop_flagged_turn = turn_seq;
                        let first_name = names.first().cloned().unwrap_or_default();
                        state.anomalies.push(AnomalyEvent {
                            id: 0,
                            session_id: session_id.to_string(),
                            agent_id: agent_id.to_string(),
                            turn_seq,
                            ts: now,
                            kind: "loop_suspect".into(),
                            severity: "alert".into(),
                            summary: format!(
                                "疑似工具死循环：连续 {} 轮重复调用 {}（{}）",
                                state.last_call_streak,
                                first_name,
                                truncate_chars(&sig_parts.first().cloned().unwrap_or_default(), 60)
                            ),
                        });
                    }
                } else {
                    state.last_call_sig.clear();
                    state.last_call_streak = 0;
                }
                if text.trim().is_empty() && names.is_empty() {
                    state.anomalies.push(AnomalyEvent {
                        id: 0,
                        session_id: session_id.to_string(),
                        agent_id: agent_id.to_string(),
                        turn_seq,
                        ts: now,
                        kind: "empty_reply".into(),
                        severity: "warn".into(),
                        summary: format!("第 {} 轮模型返回空回复", turn_seq),
                    });
                }
                let cache_explicit = extract_cache_tokens(&msg);
                if let Some(c) = cache_explicit {
                    state.cache_read_tokens += c;
                }
                let summary = {
                    let p = preview(&text, 84);
                    if !p.is_empty() {
                        p
                    } else if !names.is_empty() {
                        format!("调用工具 {}", names.join("、"))
                    } else {
                        "（空回复）".to_string()
                    }
                };
                let turn_ts = if backfill { mtime } else { now };
                new_turns.push(NewTurn {
                    seq: turn_seq,
                    ts: turn_ts,
                    in_tok: cum_before,
                    out_tok: total,
                    cache_in_tok: cache_explicit.unwrap_or(0),
                    cache_explicit: cache_explicit.is_some(),
                    tools: names.len() as i64,
                    tool_list: tool_counter.clone(),
                    summary,
                    flags,
                    model: default_model.map(|s| s.to_string()),
                    errored: false,
                });
                state.prev_turn_in_tok = cum_before;

                state.steps.push(StepPoint {
                    step: state.assistant_turns,
                    assistant_tokens: total,
                    tool_tokens: 0,
                    cum: cum_before + total,
                });
                if state.steps.len() > MAX_STEPS {
                    let drop_n = state.steps.len() - MAX_STEPS;
                    state.steps.drain(0..drop_n);
                }
                state.last_turn_projects = turn_projects.clone();
            }
            "tool" => {
                turn_seq_for_fts = state.seq.max(1);
                state.tool_result_messages += 1;
                let tcid = msg.get("tool_call_id").and_then(|x| x.as_str()).unwrap_or("");
                let tool_err = is_tool_error(&text);
                if let Some(name) = state.tool_id_names.get(tcid).cloned() {
                    if let Some(st) = state.tool_stats.get_mut(&name) {
                        st.result_tokens += total;
                        if tool_err {
                            st.errors += 1;
                        }
                    }
                }
                if tool_err {
                    for proj in state.last_turn_projects.clone() {
                        if let Some(acc) = state.project_stats.get_mut(&proj) {
                            acc.errors += 1;
                        }
                    }
                    state.anomalies.push(AnomalyEvent {
                        id: 0,
                        session_id: session_id.to_string(),
                        agent_id: agent_id.to_string(),
                        turn_seq: state.seq,
                        ts: now,
                        kind: "tool_error".into(),
                        severity: "warn".into(),
                        summary: format!("工具报错：{}", preview(&text, 90)),
                    });
                    state.errored_turns.push(state.seq);
                    if state.errored_turns.len() > MAX_ERRORED_TURNS {
                        let drop_n = state.errored_turns.len() - MAX_ERRORED_TURNS;
                        state.errored_turns.drain(0..drop_n);
                    }
                }
                if let Some(last) = state.steps.last_mut() {
                    last.tool_tokens += total;
                    last.cum = cum_before + total;
                }
            }
            "user" => {
                state.user_messages += 1;
                // 只对实时新增的真实用户消息做意图检测；历史回填不触发，避免应用启动时乱演
                if !backfill {
                    if let Some((kind, confidence)) = crate::pet_intent::classify(&text) {
                        intents.push(PetIntentEvent { id: 0, ts: now, kind: kind.to_string(), confidence });
                    }
                }
            }
            _ => {}
        }

        state.cum += total;
        state.cum_curve.push(state.cum);
        if state.cum_curve.len() > MAX_CUM_CURVE {
            // 抽取式降采样：保留偶数位与最后一位
            let last_val = *state.cum_curve.last().unwrap();
            let mut sampled: Vec<i64> = state.cum_curve.iter().step_by(2).cloned().collect();
            if sampled.last() != Some(&last_val) {
                sampled.push(last_val);
            }
            state.cum_curve = sampled;
        }

        let preview_txt = if !text.is_empty() {
            preview(&text, 90)
        } else {
            preview(&format!("[tool_calls] {}", names.join(",")), 90)
        };
        state.timeline.push(TimelineEntry {
            step: assistant_step_for_timeline,
            index: idx,
            role: role.clone(),
            tokens: total,
            cum_tokens: state.cum,
            tools: names.clone(),
            preview: preview_txt.clone(),
        });
        if state.timeline.len() > MAX_TIMELINE {
            let drop_n = state.timeline.len() - MAX_TIMELINE;
            state.timeline.drain(0..drop_n);
        }
        if total > 0 {
            let label = if names.is_empty() {
                format!("#{} {}", idx, role)
            } else {
                format!("#{} {} · {}", idx, role, names.join(","))
            };
            state.top_items.push(TopItem {
                label,
                role: role.clone(),
                tokens: total,
                preview: preview_txt,
                index: idx,
            });
            state.top_items.sort_by(|a, b| b.tokens.cmp(&a.tokens));
            state.top_items.truncate(MAX_TOP_ITEMS);
        }

        // FTS 消息（正文按可配置上限截断：普通消息默认 2000 字符、tool 默认 800；原始 trajectory 只读不动）
        let fts_content = if text.trim().is_empty() {
            if names.is_empty() {
                String::new()
            } else {
                format!("[tool_calls] {}", names.join(" "))
            }
        } else {
            truncate_chars(&text, fts_limits.cap_for(&role))
        };
        if !fts_content.is_empty() || !names.is_empty() {
            let msg_ts = if backfill { mtime } else { now };
            new_messages.push(FtsMessage {
                session_id: session_id.to_string(),
                agent_id: agent_id.to_string(),
                turn_seq: turn_seq_for_fts,
                role,
                tools: names.join(","),
                content: fts_content,
                ts: msg_ts,
            });
        }
    }
}

/// 列出 `.sessions/<sid>/agents/<aid>` 的全部 agent 目录
pub fn discover_agents(sessions_dir: &Path) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let Ok(rd) = std::fs::read_dir(sessions_dir) else { return out };
    let mut sessions: Vec<PathBuf> = rd.filter_map(|e| e.ok()).map(|e| e.path()).filter(|p| p.is_dir()).collect();
    sessions.sort();
    for sess in sessions {
        let agents_root = sess.join("agents");
        let Ok(rd2) = std::fs::read_dir(&agents_root) else { continue };
        let mut agents: Vec<PathBuf> = rd2.filter_map(|e| e.ok()).map(|e| e.path()).filter(|p| p.is_dir()).collect();
        agents.sort();
        let sid = sess.file_name().and_then(|s| s.to_str()).unwrap_or("").to_string();
        if sid.is_empty() {
            continue;
        }
        for a in agents {
            let aid = a.file_name().and_then(|s| s.to_str()).unwrap_or("").to_string();
            if !aid.is_empty() {
                out.push((sid.clone(), aid));
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn tmp_dir(tag: &str) -> tempfile::TempDir {
        tempfile::Builder::new()
            .prefix(&format!("dounai_sess_test_{tag}_"))
            .tempdir()
            .unwrap()
    }

    fn write_traj(root: &Path, sid: &str, aid: &str, lines: &[Value]) -> PathBuf {
        let sys = root.join(sid).join("agents").join(aid).join("system");
        fs::create_dir_all(&sys).unwrap();
        let path = sys.join("trajectory.jsonl");
        let body: Vec<String> = lines.iter().map(|v| v.to_string()).collect();
        fs::write(&path, body.join("\n") + "\n").unwrap();
        path
    }

    fn append_lines(path: &Path, lines: &[Value]) {
        use std::io::Write;
        let mut f = fs::OpenOptions::new().append(true).open(path).unwrap();
        for v in lines {
            writeln!(f, "{}", v).unwrap();
        }
    }

    #[test]
    fn parses_incrementally_and_counts_tokens() {
        let root = tmp_dir("inc");
        let sid = "s1";
        let aid = "main";
        let traj = write_traj(
            root.path(),
            sid,
            aid,
            &[
                serde_json::json!({"role":"user","content":"你好，帮我检查标定逻辑"}),
                serde_json::json!({"role":"assistant","content":"好的，我先读取文件","tool_calls":[{"id":"t1","type":"function","function":{"name":"read_file","arguments":{"path":"a.txt"}}}]}),
                serde_json::json!({"role":"tool","tool_call_id":"t1","content":"文件内容 A"}),
            ],
        );
        // 额外系统文件 & 大文件
        let sys = root.path().join(sid).join("agents").join(aid).join("system");
        fs::write(sys.join("assignment.md"), "# 检查标定逻辑\n更多说明").unwrap();
        fs::create_dir_all(sys.join("tool-results")).unwrap();
        fs::write(sys.join("tool-results").join("diff_041.txt"), "x".repeat(4000)).unwrap();
        fs::create_dir_all(root.path().join(sid).join("memory")).unwrap();
        fs::write(root.path().join(sid).join("memory").join("MEMORY.md"), "记忆文件内容").unwrap();

        let s1 = scan_agent(root.path(), sid, aid, 300000, None, 1000.0, Some("DeepSeek V4.1 Flash")).unwrap();
        assert_eq!(s1.info.assistant_turns, 1);
        assert_eq!(s1.info.user_messages, 1);
        assert_eq!(s1.info.tool_result_messages, 1);
        assert_eq!(s1.info.tool_calls, 1);
        assert_eq!(s1.new_turns.len(), 1);
        let t1 = &s1.new_turns[0];
        assert_eq!(t1.seq, 1);
        assert!(t1.in_tok > 0, "in_tok = cum before assistant msg (user msg tokens)");
        assert!(t1.out_tok > 0);
        assert_eq!(t1.tool_list, vec![("read_file".to_string(), 1)]);
        assert_eq!(s1.info.tool_stats.len(), 1);
        assert_eq!(s1.info.tool_stats[0].calls, 1);
        assert!(s1.info.tool_stats[0].result_tokens > 0);
        assert!(s1.info.context_tokens > s1.info.conversation_tokens); // 含系统文件
        assert!(s1.info.sys_files.iter().any(|f| f.name.contains("MEMORY.md")));
        assert_eq!(s1.info.tool_result_files.len(), 1);
        assert!(s1.info.tool_result_files[0].est_tokens >= 1000);
        assert!(s1.info.role_hint.contains("检查标定逻辑"));
        // FTS 消息：user + assistant + tool = 3
        assert_eq!(s1.new_messages.len(), 3);
        assert_eq!(s1.new_messages[1].turn_seq, 1);
        assert_eq!(s1.new_messages[1].tools, "read_file");
        assert_eq!(s1.new_messages[2].turn_seq, 1);

        // 追加第二轮：只应解析新增行
        append_lines(
            &traj,
            &[
                serde_json::json!({"role":"assistant","content":"第二轮回复","tool_calls":[]}),
                serde_json::json!({"role":"user","content":"继续"}),
            ],
        );
        let s2 = scan_agent(root.path(), sid, aid, 300000, Some(&s1.state), 2000.0, Some("DeepSeek V4.1 Flash")).unwrap();
        assert_eq!(s2.new_turns.len(), 1);
        assert_eq!(s2.new_turns[0].seq, 2);
        assert_eq!(s2.new_turns[0].in_tok, s1.state.cum);
        assert_eq!(s2.info.assistant_turns, 2);
        assert_eq!(s2.info.user_messages, 2);
        assert!(!s2.rewritten);
        // 无变化时：不产生新轮次/新消息
        let s3 = scan_agent(root.path(), sid, aid, 300000, Some(&s2.state), 3000.0, Some("DeepSeek V4.1 Flash")).unwrap();
        assert!(s3.new_turns.is_empty());
        assert!(s3.new_messages.is_empty());
        assert!(!s3.state_changed);
    }

    #[test]
    fn classifies_live_user_intents_only() {
        let root = tmp_dir("intent");
        let (sid, aid) = ("s-intent", "main");
        let traj = write_traj(root.path(), sid, aid, &[serde_json::json!({"role":"user","content":"谢谢你，你好厉害"})]);
        // 首次扫描是历史回填：不产生意图事件，避免启动时乱演
        let s1 = scan_agent(root.path(), sid, aid, 300000, None, 1000.0, None).unwrap();
        assert!(s1.intents.is_empty());

        append_lines(&traj, &[serde_json::json!({"role":"user","content":"谢谢你"})]);
        let s2 = scan_agent(root.path(), sid, aid, 300000, Some(&s1.state), 2000.0, None).unwrap();
        assert_eq!(s2.intents.len(), 1);
        assert_eq!(s2.intents[0].kind, "thanks");
        assert_eq!(s2.intents[0].ts, 2000.0);

        append_lines(&traj, &[serde_json::json!({"role":"user","content":"你真笨"})]);
        let s3 = scan_agent(root.path(), sid, aid, 300000, Some(&s2.state), 3000.0, None).unwrap();
        assert_eq!(s3.intents.len(), 1);
        assert_eq!(s3.intents[0].kind, "scold");

        append_lines(&traj, &[serde_json::json!({"role":"user","content":"这个接口又报错了"})]);
        let s4 = scan_agent(root.path(), sid, aid, 300000, Some(&s3.state), 4000.0, None).unwrap();
        assert!(s4.intents.is_empty(), "工作吐槽不应触发桌宠意图");
    }

#[test]
    fn detects_loop_error_empty_and_compact() {
        let root = tmp_dir("anom");
        let sid = "s2";
        let aid = "a1";
        let call = serde_json::json!({"role":"assistant","content":"","tool_calls":[{"id":"x","type":"function","function":{"name":"run_terminal","arguments":{"cmd":"pytest"}}}]});
        let traj = write_traj(
            root.path(),
            sid,
            aid,
            &[
                call.clone(),
                serde_json::json!({"role":"tool","tool_call_id":"x","content":"Exit code 1\nstdout: failed"}),
                call.clone(),
                call.clone(),
                serde_json::json!({"role":"assistant","content":""}),
            ],
        );
        let s1 = scan_agent(root.path(), sid, aid, 100000, None, 100.0, None).unwrap();
        assert_eq!(s1.info.assistant_turns, 4);
        let kinds: Vec<&str> = s1.anomalies.iter().map(|a| a.kind.as_str()).collect();
        assert!(kinds.contains(&"tool_error"), "kinds={:?}", kinds);
        assert!(kinds.contains(&"loop_suspect"), "kinds={:?}", kinds);
        assert!(kinds.contains(&"empty_reply"), "kinds={:?}", kinds);
        // 第 3 轮（连续第三次同样的工具调用）应带 loop 标记
        let turn3 = s1.new_turns.iter().find(|t| t.seq == 3).unwrap();
        assert!(turn3.flags.contains(&"loop".to_string()));
        // 第 1 轮的工具报错应回填 errored
        let turn1 = s1.new_turns.iter().find(|t| t.seq == 1).unwrap();
        assert!(turn1.errored);
        assert!(turn1.flags.contains(&"error".to_string()));

        // 重写为更短的内容 → 触发 compact 检测
        let old_cum = s1.state.cum;
        let short = vec![
            serde_json::json!({"role":"user","content":"总结一下"}),
            serde_json::json!({"role":"assistant","content":"已压缩后的结论"}),
        ];
        let body: Vec<String> = short.iter().map(|v| v.to_string()).collect();
        fs::write(&traj, body.join("\n") + "\n").unwrap();
        let s2 = scan_agent(root.path(), sid, aid, 100000, Some(&s1.state), 200.0, None).unwrap();
        assert!(s2.rewritten);
        assert!(s2.cleared_turns);
        let ev = s2.compact.expect("compact event");
        assert_eq!(ev.from_tokens, old_cum);
        assert_eq!(ev.to_tokens, s2.state.cum);
        assert_eq!(ev.drop_tokens, old_cum - s2.state.cum);
        let diff = ev.diff.expect("compact diff snapshot");
        assert_eq!(diff.before_turns, s1.state.assistant_turns);
        assert_eq!(diff.after_turns, s2.state.assistant_turns);
        assert!(!diff.note.is_empty());
        assert!(s2.anomalies.iter().any(|a| a.kind == "compact_drop"));
    }

    #[test]
    fn long_repeat_streak_flags_loop_once() {
        let root = tmp_dir("loop-once");
        let (sid, aid) = ("s-loop", "main");
        let call = serde_json::json!({"role":"assistant","content":"","tool_calls":[{"id":"x","type":"function","function":{"name":"read_file","arguments":{"path":"a.cpp"}}}]});
        let _traj = write_traj(root.path(), sid, aid, &[call.clone(), call.clone(), call.clone(), call.clone(), call.clone()]);
        let s1 = scan_agent(root.path(), sid, aid, 100000, None, 100.0, None).unwrap();
        let loops = s1.anomalies.iter().filter(|a| a.kind == "loop_suspect").count();
        assert_eq!(loops, 1, "连续重复的同一 streak 只记一条死循环嫌疑");
        let flagged: Vec<i64> = s1
            .new_turns
            .iter()
            .filter(|t| t.flags.iter().any(|f| f == "loop"))
            .map(|t| t.seq)
            .collect();
        assert_eq!(flagged, vec![3], "只有第 3 轮（连续重复首次成立）带 loop 标记");
    }

    #[test]
    fn extract_cache_tokens_reads_explicit_fields() {
        let msg = serde_json::json!({"role":"assistant","content":"x","cache_read_input_tokens": 123});
        assert_eq!(extract_cache_tokens(&msg), Some(123));
        let msg2 = serde_json::json!({"role":"assistant","content":"x","usage": {"cached_tokens": 55}});
        assert_eq!(extract_cache_tokens(&msg2), Some(55));
        let msg3 = serde_json::json!({"role":"assistant","content":"x"});
        assert_eq!(extract_cache_tokens(&msg3), None);
    }

    #[test]
    fn tool_error_heuristics() {
        assert!(is_tool_error("Exit code 1\nsomething"));
        assert!(!is_tool_error("Exit code 0\nall good"));
        assert!(is_tool_error("Traceback (most recent call last):\n ..."));
        assert!(is_tool_error("{\"isError\":true,\"content\":[]}"));
        assert!(is_tool_error("Error: file not found"));
        assert!(!is_tool_error("Command 'ls' exited with code 0. stdout: ok"));
        // 回归：长中文输出（>400 字节）不得因非字符边界切片 panic
        assert!(!is_tool_error(&format!("Exit code 0\n{}", "输出数据 ".repeat(200))));
    }

    #[test]
    fn extracts_project_roots_from_tool_args() {
        let args = r#"{"file_path":"E:\\CodeX\\dounai-powertools\\src\\windows\\DashboardWindow.tsx","cwd":"C:\\Users\\WH\\AppData\\Local\\Temp"}"#;
        let ps = extract_projects(args);
        assert_eq!(ps, vec!["E:\\CodeX\\dounai-powertools".to_string()]);
        assert!(extract_projects(r#"{"path":"C:\\Users\\WH\\notes\\a.md"}"#).is_empty());
        let multi = extract_projects(r#"{"a":"D:/work/proj/src/main.rs","b":"D:/work/proj/docs/readme.md"}"#);
        assert_eq!(multi, vec!["D:\\work\\proj".to_string()]);
        // 深层子目录归并回顶层项目根
        let deep = extract_projects(r#"{"path":"E:\\FZH\\MyProject\\HT4041\\HT4041EA\\HT4041EA\\Application\\src\\a.cs"}"#);
        assert_eq!(deep, vec!["E:\\FZH\\MyProject".to_string()]);
        // URL 不得被误识别为盘符路径
        assert!(extract_projects(r#"{"url":"http://127.0.0.1:8123/?demo=1&theme=obsidian#","api":"https://api.github.com/repos/x/y"}"#).is_empty());
        // 代码片段里的转义换行 / 聊天软件缓存目录不得成为项目
        assert!(extract_projects(r#"{"code":"H:\\n                    continue\\n                row = grid"}"#).is_empty());
        assert!(extract_projects(r#"{"p":"D:\\WXWork\\1688855784254550\\FileStorage\\x.txt"}"#).is_empty());
        // P0 回归：C:\Users\<user>\<容器>\<项目> 归户（Desktop / Documents\GitHub / source\repos / IdeaProjects）
        assert_eq!(extract_projects(r#"{"path":"C:\\Users\\WH\\Desktop\\my-app\\src\\main.ts"}"#), vec!["C:\\Users\\WH\\Desktop\\my-app".to_string()]);
        assert_eq!(extract_projects(r#"{"path":"C:\\Users\\WH\\Documents\\GitHub\\demo\\README.md"}"#), vec!["C:\\Users\\WH\\Documents\\GitHub\\demo".to_string()]);
        assert_eq!(extract_projects(r#"{"path":"C:\\Users\\WH\\source\\repos\\Tool\\Program.cs"}"#), vec!["C:\\Users\\WH\\source\\repos\\Tool".to_string()]);
        assert_eq!(extract_projects(r#"{"path":"C:\\Users\\WH\\IdeaProjects\\server\\pom.xml"}"#), vec!["C:\\Users\\WH\\IdeaProjects\\server".to_string()]);
        // 系统 / 缓存 / 应用数据目录仍精准排除
        assert!(extract_projects(r#"{"path":"C:\\Users\\WH\\AppData\\Local\\DoubaoWork\\a.json"}"#).is_empty());
        assert!(extract_projects(r#"{"path":"C:\\Users\\WH\\.cargo\\registry\\src\\x\\lib.rs"}"#).is_empty());
        assert!(extract_projects(r#"{"path":"C:\\Users\\WH\\Temp\\scratch\\a.txt"}"#).is_empty());
        assert!(extract_projects(r#"{"path":"C:\\Users\\WH\\Downloads\\pack\\readme.txt"}"#).is_empty());
    }

    #[test]
    fn detects_skill_related_tool_args() {
        assert!(is_skill_related("Read", r#"{"file_path":"c:\\x\\skills\\foo\\skill.md"}"#));
        assert!(is_skill_related("Skill", r#"{"name":"foo"}"#));
        assert!(!is_skill_related("Edit", r#"{"file_path":"e:\\proj\\src\\main.ts"}"#));
    }

    #[test]
    fn fts_content_limits_are_configurable_and_tool_shorter() {
        let root = tmp_dir("fts_limits");
        let (sid, aid) = ("s-limits", "main");
        let long_user = "用户消息".repeat(300); // 1200 字符
        let long_tool = "工具输出".repeat(400); // 1600 字符
        write_traj(
            root.path(),
            sid,
            aid,
            &[
                serde_json::json!({"role":"user","content": long_user}),
                serde_json::json!({"role":"assistant","content":"调用工具","tool_calls":[{"id":"t1","type":"function","function":{"name":"read_file","arguments":{}}}]}),
                serde_json::json!({"role":"tool","tool_call_id":"t1","content": long_tool}),
            ],
        );
        let limits = FtsLimits { msg_chars: 300, tool_chars: 100 };
        let s = scan_agent_with_limits(root.path(), sid, aid, 300000, None, 1000.0, None, limits).unwrap();
        assert_eq!(s.new_messages.len(), 3);
        let user_msg = s.new_messages.iter().find(|m| m.role == "user").unwrap();
        assert_eq!(user_msg.content.chars().count(), 300);
        assert!(user_msg.ts > 0.0, "首次回填消息应带 mtime 时间戳");
        let tool_msg = s.new_messages.iter().find(|m| m.role == "tool").unwrap();
        assert_eq!(tool_msg.content.chars().count(), 100);
        // 默认上限：消息 2000 / tool 800
        let d = FtsLimits::default();
        assert_eq!(d.msg_chars, 2000);
        assert_eq!(d.tool_chars, 800);
        let from = FtsLimits::from_chars(99999, 1);
        assert_eq!(from.msg_chars, 8000);
        assert_eq!(from.tool_chars, 100);
    }
}
