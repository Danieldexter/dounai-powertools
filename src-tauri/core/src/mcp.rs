//! MCP stdio 服务（`dounai --mcp`）：行分隔 JSON-RPC 2.0，同时兼容 Content-Length 帧。
//! 7 个工具：usage_report / open_float_widget / close_float_widget / open_dashboard /
//! search_history / inspect_context_bloat / budget_summary。

use crate::engine::{CoreEngine, RefreshOpts};
use crate::runtime;
use crate::types::*;
use crate::util::{fmt_local, fmt_num};
use serde_json::{json, Value};
use std::io::{BufRead, Write};

pub struct McpServer<'a> {
    pub engine: &'a mut CoreEngine,
    pub auto_launch: bool,
}

fn tool_defs() -> Value {
    json!([
        {
            "name": "usage_report",
            "description": "获取豆包工作（Doubao Work）本地用量估算报告：今日/本周/本月费用、轮次、token、缓存省费、预算进度、当前会话上下文占用。数据全部来自本地只读文件，非官方账单。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "session": {"type": "string", "description": "可选：限定某个会话 ID"},
                    "range": {"type": "string", "enum": ["today", "7d", "30d", "all"], "description": "统计范围，默认 today"}
                }
            }
        },
        {
            "name": "open_float_widget",
            "description": "打开/显示桌宠悬浮窗（无边框透明置顶）。若桌面端未运行会尝试后台拉起。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "mode": {"type": "string", "enum": ["pet", "pill", "dock"], "description": "pet=桌宠(默认)，pill=胶囊挂件，dock=侧边迷你条"}
                }
            }
        },
        {
            "name": "close_float_widget",
            "description": "关闭/隐藏桌宠、胶囊、侧边条等所有悬浮小窗。",
            "inputSchema": {"type": "object", "properties": {}}
        },
        {
            "name": "open_dashboard",
            "description": "打开完整宽屏看板窗口（Dashboard）。",
            "inputSchema": {"type": "object", "properties": {}}
        },
        {
            "name": "search_history",
            "description": "全文搜索本地历史会话消息（SQLite FTS5 trigram，中文可用），返回命中片段。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "query": {"type": "string", "description": "搜索关键词（支持中文，至少 3 个字符走全文索引，更短走模糊匹配）"},
                    "session_id": {"type": "string", "description": "可选：限定会话 ID"},
                    "limit": {"type": "integer", "description": "最多返回条数，默认 15，最大 50"}
                },
                "required": ["query"]
            }
        },
        {
            "name": "inspect_context_bloat",
            "description": "上下文体检：分析当前（或指定）会话的上下文占用、可疑占用项（大型工具输出/记忆文件/系统文件/消息）并给出压缩建议。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "session": {"type": "string", "description": "可选：会话 ID；缺省为当前活跃会话"}
                }
            }
        },
        {
            "name": "budget_summary",
            "description": "预算概览：日/月预算使用比例与剩余、套餐额度（点）与本月消耗进度、近 5 小时 / 近 7 天 / 本周消耗、配额对比、是否接近或超出预算。",
            "inputSchema": {"type": "object", "properties": {}}
        }
    ])
}

impl<'a> McpServer<'a> {
    pub fn new(engine: &'a mut CoreEngine) -> Self {
        Self { engine, auto_launch: true }
    }

    /// 处理一行文本（可为 JSON 消息或 Content-Length 头）；返回需写回的响应 JSON 字符串
    pub fn handle_line(&mut self, line: &str) -> Option<String> {
        let t = line.trim();
        if t.is_empty() || t.starts_with("Content-Length") || t.starts_with("Content-Type") || t.starts_with('{') && t.is_empty() {
            return None;
        }
        let Ok(msg) = serde_json::from_str::<Value>(t) else {
            return Some(json!({"jsonrpc":"2.0","id":Value::Null,"error":{"code":-32700,"message":"Parse error"}}).to_string());
        };
        self.handle_message(&msg).map(|v| v.to_string())
    }

    pub fn handle_message(&mut self, msg: &Value) -> Option<Value> {
        let method = msg.get("method").and_then(|m| m.as_str()).unwrap_or("");
        let id = msg.get("id").cloned();
        // 通知（无 id）不回复
        if method.starts_with("notifications/") || (id.is_none() && method != "initialize") {
            return None;
        }
        let id = id.unwrap_or(Value::Null);
        let params = msg.get("params").cloned().unwrap_or(Value::Null);
        match method {
            "initialize" => {
                let pv = params.get("protocolVersion").and_then(|x| x.as_str()).unwrap_or("2024-11-05");
                Some(json!({
                    "jsonrpc": "2.0", "id": id,
                    "result": {
                        "protocolVersion": pv,
                        "capabilities": {"tools": {"listChanged": false}},
                        "serverInfo": {"name": "dounai-powertools", "version": crate::VERSION},
                        "instructions": "豆包工作用量与桌宠助手（本地只读估算，非官方账单）。优先用 usage_report / budget_summary 看用量，inspect_context_bloat 看上下文，search_history 找历史，open_float_widget/open_dashboard 控制窗口。"
                    }
                }))
            }
            "ping" => Some(json!({"jsonrpc": "2.0", "id": id, "result": {}})),
            "tools/list" => Some(json!({"jsonrpc": "2.0", "id": id, "result": {"tools": tool_defs()}})),
            "tools/call" => {
                let name = params.get("name").and_then(|x| x.as_str()).unwrap_or("");
                let args = params.get("arguments").cloned().unwrap_or(json!({}));
                match self.call_tool(name, &args) {
                    Ok(text) => Some(json!({"jsonrpc": "2.0", "id": id, "result": {"content": [{"type": "text", "text": text}], "isError": false}})),
                    Err(e) => Some(json!({"jsonrpc": "2.0", "id": id, "result": {"content": [{"type": "text", "text": format!("调用 {} 失败: {}", name, e)}], "isError": true}})),
                }
            }
            "resources/list" => Some(json!({"jsonrpc": "2.0", "id": id, "result": {"resources": []}})),
            "prompts/list" => Some(json!({"jsonrpc": "2.0", "id": id, "result": {"prompts": []}})),
            other => Some(json!({"jsonrpc": "2.0", "id": id, "error": {"code": -32601, "message": format!("Method not found: {}", other)}})),
        }
    }

    fn call_tool(&mut self, name: &str, args: &Value) -> Result<String, String> {
        match name {
            "usage_report" => self.tool_usage_report(args),
            "open_float_widget" => self.tool_open_float(args),
            "close_float_widget" => self.tool_close_float(),
            "open_dashboard" => self.tool_open_dashboard(),
            "search_history" => self.tool_search_history(args),
            "inspect_context_bloat" => self.tool_inspect_context(args),
            "budget_summary" => self.tool_budget_summary(),
            _ => Err(format!("未知工具: {}", name)),
        }
    }

    fn tool_usage_report(&mut self, args: &Value) -> Result<String, String> {
        let range = args.get("range").and_then(|x| x.as_str()).unwrap_or("today").to_string();
        let session = args.get("session").and_then(|x| x.as_str()).map(|s| s.to_string());
        let snap = self.engine.refresh(RefreshOpts { force: true, ..Default::default() });
        let now = snap.ts;
        let since = self.engine.range_since(&range, now);
        let agg = self.engine.store.agg_since(since);
        let model = snap.model.clone();
        let ctx = self.engine.pricing_ctx(model.as_deref());
        let cost = crate::billing::engine::agg_cost_cny(&ctx, &agg);
        let saved = crate::billing::engine::agg_saved_cny(&ctx, &agg);
        let hit = crate::billing::engine::agg_cache_hit_pct(&ctx, &agg);
        let mut out = String::new();
        out.push_str(&format!("📊 豆包工作用量报告 · {}（数据：本地估算，非官方账单）\n", fmt_local(now)));
        out.push_str(&format!(
            "模型：{}（{}x 倍率，{}）\n",
            snap.model.as_deref().unwrap_or("未知"),
            fmt_num(snap.multiplier, 2),
            if snap.cost.priced { "已定价" } else { "未定价补录" }
        ));
        let range_label = match range.as_str() {
            "7d" => "近 7 天",
            "30d" => "近 30 天",
            "all" => "全部",
            _ => "今日",
        };
        out.push_str(&format!(
            "{}：¥{:.4} · {} 轮 · 输入 {} tok / 输出 {} tok · 缓存省费 ¥{:.4}（估算命中率 {}%）\n",
            range_label,
            cost,
            agg.turns,
            fmt_num(agg.in_tok as f64, 0),
            fmt_num(agg.out_tok as f64, 0),
            saved,
            hit.map(|h| format!("{:.1}", h)).unwrap_or_else(|| "-".into())
        ));
        out.push_str(&format!(
            "今日 ¥{:.4} · 近5小时 ¥{:.4} · 本周 ¥{:.4} · 本月 ¥{:.4}\n",
            snap.cost.today_cny, snap.cost.h5_cny, snap.cost.week_cny, snap.cost.month_cny
        ));
        if snap.cost.daily_budget > 0.0 {
            out.push_str(&format!(
                "日预算：¥{:.2} · 已用 {}% · 剩余 ¥{:.2}\n",
                snap.cost.daily_budget,
                snap.cost.budget_pct.map(|p| format!("{:.1}", p)).unwrap_or_else(|| "-".into()),
                snap.cost.remaining_cny
            ));
        }
        // 当前会话或指定会话
        let target_sess = match &session {
            Some(s) => snap.sessions.iter().find(|x| &x.session == s).cloned(),
            None => snap.session.as_ref().map(|sp| SessionSummary {
                session: sp.session.clone(),
                title: sp.title.clone(),
                turns: sp.turns,
                cost_cny: sp.cost_cny,
                context_pct: sp.context.pct,
                model: sp.model.clone(),
                ..Default::default()
            }),
        };
        if let Some(s) = target_sess {
            out.push_str(&format!(
                "\n当前会话：{}「{}」· {} 轮 · 估算费用 ¥{:.4} · 上下文占用 {}%\n",
                s.session,
                s.title.as_deref().unwrap_or("未命名"),
                s.turns,
                s.cost_cny,
                s.context_pct.map(|p| format!("{:.1}", p)).unwrap_or_else(|| "-".into())
            ));
        } else if let Some(sid) = &session {
            out.push_str(&format!("\n未找到会话 {} 的本地记录。\n", sid));
        }
        Ok(out.trim_end().to_string())
    }

    fn ensure_runtime(&mut self) -> Result<(), String> {
        let running = runtime::app_running(&self.engine.paths.runtime_dir);
        if !running && self.auto_launch {
            if let Ok(exe) = std::env::current_exe() {
                // 后台拉起桌面端（无参数 = 正常 GUI 模式）
                let _ = std::process::Command::new(exe).stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).spawn();
                std::thread::sleep(std::time::Duration::from_millis(400));
            }
        }
        Ok(())
    }

    fn tool_open_float(&mut self, args: &Value) -> Result<String, String> {
        let mode = args.get("mode").and_then(|x| x.as_str()).unwrap_or("pet");
        if !["pet", "pill", "dock"].contains(&mode) {
            return Err("mode 仅支持 pet / pill / dock".into());
        }
        self.ensure_runtime()?;
        runtime::send_command(&self.engine.paths.runtime_dir, &format!("open_float_widget:{}", mode))?;
        Ok(format!("已请求打开悬浮窗（{}）。若桌面端刚刚启动，窗口会在 1~2 秒内出现。", match mode { "pill" => "胶囊挂件", "dock" => "侧边迷你条", _ => "桌宠" }))
    }

    fn tool_close_float(&mut self) -> Result<String, String> {
        runtime::send_command(&self.engine.paths.runtime_dir, "close_float_widget")?;
        Ok("已请求关闭桌宠/胶囊/侧边条等悬浮小窗。".into())
    }

    fn tool_open_dashboard(&mut self) -> Result<String, String> {
        self.ensure_runtime()?;
        runtime::send_command(&self.engine.paths.runtime_dir, "open_dashboard")?;
        Ok("已请求打开完整看板（Dashboard）。".into())
    }

    fn tool_search_history(&mut self, args: &Value) -> Result<String, String> {
        let q = args.get("query").and_then(|x| x.as_str()).unwrap_or("").trim();
        if q.is_empty() {
            return Err("缺少 query 参数".into());
        }
        let sid = args.get("session_id").and_then(|x| x.as_str());
        let limit = args.get("limit").and_then(|x| x.as_u64()).unwrap_or(15).clamp(1, 50) as usize;
        // 确保 FTS 索引为最新
        let _ = self.engine.refresh(RefreshOpts { force: false, ..Default::default() });
        let hits = self.engine.search_history(q, sid, Some(limit));
        if hits.is_empty() {
            return Ok(format!("未找到包含「{}」的历史消息。", q));
        }
        let mut out = format!("🔍 找到 {} 条包含「{}」的历史消息：\n", hits.len(), q);
        for (i, h) in hits.iter().enumerate() {
            let snip = h.snippet.replace('\u{1}', "「").replace('\u{2}', "」").replace('\n', " ");
            out.push_str(&format!("{}. [{} / {} · 第 {} 轮] {} · {}\n   {}\n", i + 1, h.session_id, h.agent_id, h.turn_seq, h.role, if h.tools.is_empty() { "无工具".to_string() } else { h.tools.clone() }, snip));
        }
        Ok(out.trim_end().to_string())
    }

    fn tool_inspect_context(&mut self, args: &Value) -> Result<String, String> {
        let sid = args.get("session").and_then(|x| x.as_str()).map(|s| s.to_string());
        let snap = self.engine.refresh(RefreshOpts { force: true, ..Default::default() });
        let target = sid.or_else(|| snap.active.session.clone()).or_else(|| snap.session.as_ref().map(|s| s.session.clone()));
        let Some(sid) = target else { return Ok("当前没有活跃会话，无法体检。".into()) };
        let Some(rep) = self.engine.get_context_audit(&sid) else { return Ok(format!("未找到会话 {} 的上下文数据。", sid)) };
        let mut out = format!("🧭 上下文体检 · 会话 {}（agent {}）\n", rep.session_id, rep.agent_id);
        out.push_str(&format!(
            "占用：{} tokens（{}%）· 死循环嫌疑 {} · 报错 {} · 压缩 {} 次 · 可疑项 {} 个\n",
            fmt_num(rep.total_tokens as f64, 0),
            rep.context_pct.map(|p| format!("{:.1}", p)).unwrap_or_else(|| "-".into()),
            rep.loops,
            rep.errors,
            rep.compacts,
            rep.suspects.len()
        ));
        if !rep.suspects.is_empty() {
            out.push_str(&format!("\n可疑占用 Top {}：\n", rep.suspects.len()));
            for (i, s) in rep.suspects.iter().enumerate() {
                out.push_str(&format!(
                    " {:>2}. [{}] {} · ~{} tok（占 {}%）\n     {}\n",
                    i + 1,
                    match s.kind.as_str() { "tool_result" => "工具输出", "message" => "消息", "memory" => "记忆文件", "sysfile" => "系统文件", other => other },
                    s.label,
                    fmt_num(s.tokens as f64, 0),
                    fmt_num(s.pct, 1),
                    s.detail
                ));
            }
        } else {
            out.push_str("\n未发现明显可疑的大块占用。\n");
        }
        out.push_str("\n建议：\n");
        for sug in &rep.suggestions {
            out.push_str(&format!(" - {}\n", sug));
        }
        Ok(out.trim_end().to_string())
    }

    fn tool_budget_summary(&mut self) -> Result<String, String> {
        let snap = self.engine.refresh(RefreshOpts { force: true, ..Default::default() });
        let c = &snap.cost;
        let s = &snap.settings;
        let mut out = String::new();
        out.push_str(&format!("💰 预算概览 · {}（本地估算）\n", snap.generated_at));
        let status = |used: f64, budget: f64| -> &'static str {
            if budget <= 0.0 {
                "未设置"
            } else if used >= budget {
                "已超支"
            } else if used >= budget * 0.8 {
                "接近上限"
            } else {
                "正常"
            }
        };
        if c.daily_budget > 0.0 {
            out.push_str(&format!(
                "日预算：¥{:.2} · 已用 ¥{:.4}（{}）· 剩余 ¥{:.2} · 状态：{}\n",
                c.daily_budget,
                c.today_cny,
                c.budget_pct.map(|p| format!("{:.1}%", p)).unwrap_or_else(|| "-".into()),
                c.remaining_cny,
                status(c.today_cny, c.daily_budget)
            ));
        } else {
            out.push_str(&format!("日预算：未设置 · 今日已用 ¥{:.4}\n", c.today_cny));
        }
        if c.monthly_budget > 0.0 {
            let pct = c.month_cny / c.monthly_budget * 100.0;
            out.push_str(&format!(
                "月预算：¥{:.2} · 已用 ¥{:.4}（{:.1}%）· 剩余 ¥{:.2} · 状态：{}\n",
                c.monthly_budget,
                c.month_cny,
                pct,
                (c.monthly_budget - c.month_cny).max(0.0),
                status(c.month_cny, c.monthly_budget)
            ));
        } else {
            out.push_str(&format!("月预算：未设置 · 本月已用 ¥{:.4}\n", c.month_cny));
        }
        let rate = if s.points_per_cny > 0.0 { s.points_per_cny } else { 100.0 };
        let pts = |cny: f64| cny * rate;
        let month_pts = pts(c.month_cny);
        if s.plan_quota_points > 0.0 {
            let pct = month_pts / s.plan_quota_points * 100.0;
            out.push_str(&format!(
                "套餐额度：{:.0} 点 · 本月已消耗 {:.2} 点（{:.1}%）· 剩余 {:.2} 点 · 状态：{}\n",
                s.plan_quota_points,
                month_pts,
                pct,
                (s.plan_quota_points - month_pts).max(0.0),
                status(month_pts, s.plan_quota_points)
            ));
        } else {
            out.push_str(&format!("套餐额度：未设置 · 本月已消耗 {:.2} 点\n", month_pts));
        }
        let h5 = snap.trend.windows.get("h5");
        let d7 = snap.trend.windows.get("d7");
        let week = snap.trend.windows.get("week");
        let h5_cost = h5.map(|w| w.cost_cny).unwrap_or(0.0);
        let d7_cost = d7.map(|w| w.cost_cny).unwrap_or(0.0);
        let week_cost = week.map(|w| w.cost_cny).unwrap_or(0.0);
        out.push_str(&format!(
            "近 5 小时：¥{:.4}{} · 本周：¥{:.4}{}\n",
            h5_cost,
            if s.quota_h5_budget > 0.0 { format!(" / 配额 ¥{:.2}（{}）", s.quota_h5_budget, status(h5_cost, s.quota_h5_budget)) } else { "（未设配额）".into() },
            week_cost,
            if s.quota_week_budget > 0.0 { format!(" / 配额 ¥{:.2}（{}）", s.quota_week_budget, status(week_cost, s.quota_week_budget)) } else { "（未设配额）".into() },
        ));
        out.push_str(&format!(
            "消耗点数（本地估算 · 1 元 = {:.0} 点）：今日 {:.2} 点 · 近 5 小时 {:.2} 点 · 近 7 天 {:.2} 点 · 本周 {:.2} 点 · 当前会话 {:.2} 点\n",
            rate,
            pts(c.today_cny),
            pts(h5_cost),
            pts(d7_cost),
            pts(week_cost),
            pts(c.session_cny)
        ));
        let live_tps = snap.speed.tok_s;
        let last_tps = snap.speed.sparkline.iter().rev().find(|p| p.v > 0.0).map(|p| p.v).unwrap_or(0.0);
        let tps = if live_tps > 0.0 { live_tps } else { last_tps };
        if tps > 0.0 {
            if live_tps > 0.0 {
                out.push_str(&format!(
                    "输出速度：{:.1} TPS（近 {}s · 输出 {} tok · 峰值 {:.1} TPS）\n",
                    tps, snap.speed.window_s, snap.speed.out_tokens, snap.speed.spark_max
                ));
            } else {
                out.push_str(&format!("输出速度：{:.1} TPS（最近一次生成 · 峰值 {:.1} TPS）\n", tps, snap.speed.spark_max));
            }
        } else {
            out.push_str("输出速度：空闲（暂无速度采样）\n");
        }
        out.push_str(&format!(
            "今日：{} 轮 · 缓存省费 ¥{:.4} · 估算缓存命中率 {}% · 当前模型 {}（{}x）\n",
            c.today_turns,
            c.today_saved_cny,
            c.cache_hit_pct.map(|h| format!("{:.1}", h)).unwrap_or_else(|| "-".into()),
            snap.model.as_deref().unwrap_or("未知"),
            fmt_num(c.multiplier, 2)
        ));
        Ok(out.trim_end().to_string())
    }
}

/// stdio 主循环：逐行读 JSON-RPC，写回单行 JSON 响应。返回时进程即可退出。
pub fn serve_stdio(engine: &mut CoreEngine, auto_launch: bool) -> std::io::Result<()> {
    let stdin = std::io::stdin();
    let mut reader = std::io::BufReader::new(stdin.lock());
    let stdout = std::io::stdout();
    let mut writer = stdout.lock();
    let mut server = McpServer { engine, auto_launch };
    loop {
        let mut line = String::new();
        let n = reader.read_line(&mut line)?;
        if n == 0 {
            break;
        }
        let t = line.trim();
        if t.is_empty() {
            continue;
        }
        // Content-Length 帧（LSP 风格）兼容
        if let Some(rest) = t.strip_prefix("Content-Length:") {
            if let Ok(len) = rest.trim().parse::<usize>() {
                // 读完剩余头直到空行
                loop {
                    let mut h = String::new();
                    let m = reader.read_line(&mut h)?;
                    if m == 0 || h.trim().is_empty() {
                        break;
                    }
                }
                let mut buf = vec![0u8; len];
                std::io::Read::read_exact(&mut reader, &mut buf)?;
                let body = String::from_utf8_lossy(&buf).to_string();
                let resp = server.handle_line(&body);
                if let Some(r) = resp {
                    writeln!(writer, "{}", r)?;
                    writer.flush()?;
                }
            }
            continue;
        }
        if let Some(resp) = server.handle_line(t) {
            writeln!(writer, "{}", resp)?;
            writer.flush()?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::tests::make_fixture;

    #[test]
    fn mcp_handshake_and_tools() {
        let (paths, root) = make_fixture("mcp");
        let mut eng = CoreEngine::open(paths.clone()).unwrap();
        let mut srv = McpServer { engine: &mut eng, auto_launch: false };
        let init = srv.handle_message(&json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26"}})).unwrap();
        assert_eq!(init["result"]["protocolVersion"], "2025-03-26");
        assert_eq!(init["result"]["serverInfo"]["name"], "dounai-powertools");
        assert!(srv.handle_message(&json!({"jsonrpc":"2.0","method":"notifications/initialized"})).is_none());
        let ping = srv.handle_message(&json!({"jsonrpc":"2.0","id":2,"method":"ping"})).unwrap();
        assert!(ping.get("result").is_some());
        let list = srv.handle_message(&json!({"jsonrpc":"2.0","id":3,"method":"tools/list"})).unwrap();
        let names: Vec<String> = list["result"]["tools"].as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap().to_string()).collect();
        assert_eq!(names.len(), 7);
        for n in ["usage_report", "open_float_widget", "close_float_widget", "open_dashboard", "search_history", "inspect_context_bloat", "budget_summary"] {
            assert!(names.contains(&n.to_string()), "missing {n}");
        }
        // usage_report
        let rep = srv.handle_message(&json!({"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"usage_report","arguments":{}}})).unwrap();
        let text = rep["result"]["content"][0]["text"].as_str().unwrap();
        assert_eq!(rep["result"]["isError"], false);
        assert!(text.contains("豆包工作用量报告"));
        assert!(text.contains("DeepSeek V4.1 Flash"));
        // search_history via MCP
        let srch = srv.handle_message(&json!({"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"search_history","arguments":{"query":"Optic Frost"}}})).unwrap();
        let stext = srch["result"]["content"][0]["text"].as_str().unwrap();
        assert!(stext.contains("s2"));
        assert!(stext.contains("「Optic Frost」") || stext.contains("Optic Frost"));
        // inspect_context_bloat
        let aud = srv.handle_message(&json!({"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"inspect_context_bloat","arguments":{}}})).unwrap();
        let atext = aud["result"]["content"][0]["text"].as_str().unwrap();
        assert!(atext.contains("上下文体检"));
        // budget_summary
        let bud = srv.handle_message(&json!({"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"budget_summary","arguments":{}}})).unwrap();
        let btext = bud["result"]["content"][0]["text"].as_str().unwrap();
        assert!(btext.contains("预算概览"));
        // open_float_widget → runtime command file
        let ofw = srv.handle_message(&json!({"jsonrpc":"2.0","id":8,"method":"tools/call","params":{"name":"open_float_widget","arguments":{"mode":"pill"}}})).unwrap();
        assert_eq!(ofw["result"]["isError"], false);
        let cmds = runtime::take_commands(&paths.runtime_dir);
        assert_eq!(cmds, vec!["open_float_widget:pill".to_string()]);
        srv.handle_message(&json!({"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"open_dashboard","arguments":{}}})).unwrap();
        assert_eq!(runtime::take_commands(&paths.runtime_dir), vec!["open_dashboard".to_string()]);
        // unknown method / tool
        let unk = srv.handle_message(&json!({"jsonrpc":"2.0","id":10,"method":"foo/bar"})).unwrap();
        assert_eq!(unk["error"]["code"], -32601);
        let bad = srv.handle_message(&json!({"jsonrpc":"2.0","id":11,"method":"tools/call","params":{"name":"nope","arguments":{}}})).unwrap();
        assert_eq!(bad["result"]["isError"], true);
        // parse error
        let pe = srv.handle_line("not json").unwrap();
        assert!(pe.contains("-32700"));
        let _ = std::fs::remove_dir_all(&root);
    }
}