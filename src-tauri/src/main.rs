#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

//! dounai-powertools 单二进制入口：
//! - 默认：启动 Tauri 桌面壳（托盘常驻，多窗口形态）
//! - `--mcp`：以 STDIO MCP Server 方式运行（7 个工具：usage_report / open_float_widget / close_float_widget /
//!   open_dashboard / search_history / inspect_context_bloat / budget_summary）
//! - `report [--json] [--context-limit N]`：打印本机用量报告（不启动 GUI）

use dounai_core::engine::{CoreEngine, RefreshOpts};
use dounai_core::paths::AppPaths;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.iter().any(|a| a == "--mcp") {
        std::process::exit(run_mcp());
    }
    if args.get(1).map(String::as_str) == Some("report") {
        std::process::exit(run_report(&args[2..]));
    }
    if args.get(1).map(String::as_str) == Some("prune-history") {
        std::process::exit(run_prune_history(&args[2..]));
    }
    if args.get(1).map(String::as_str) == Some("maintenance") {
        std::process::exit(run_maintenance(&args[2..]));
    }
    if let Err(e) = dounai_powertools_lib::run() {
        eprintln!("dounai-powertools 启动失败: {e}");
        std::process::exit(1);
    }
}

fn open_engine() -> Result<CoreEngine, String> {
    let paths = AppPaths::discover();
    paths
        .ensure_dirs()
        .map_err(|e| format!("创建数据目录失败: {e}"))?;
    CoreEngine::open(paths)
}

fn run_mcp() -> i32 {
    let mut engine = match open_engine() {
        Ok(e) => e,
        Err(e) => {
            eprintln!("[mcp] 初始化失败: {e}");
            return 1;
        }
    };
    // 启动前先做一次刷新，保证工具调用立刻能读到最新快照
    let _ = engine.refresh(RefreshOpts {
        force: true,
        ..Default::default()
    });
    let code = match dounai_core::mcp::serve_stdio(&mut engine, true) {
        Ok(()) => 0,
        Err(e) => {
            eprintln!("[mcp] stdio 错误: {e}");
            1
        }
    };
    engine.shutdown();
    code
}

/// `prune-history --days N`：显式清理 N 天前的历史数据（N 必须 > 0）
fn run_prune_history(args: &[String]) -> i32 {
    let mut days: i64 = 30;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--days" => {
                i += 1;
                if let Some(v) = args.get(i).and_then(|s| s.parse::<i64>().ok()) {
                    days = v;
                }
            }
            other => {
                if let Some(v) = other.strip_prefix("--days=").and_then(|s| s.parse::<i64>().ok()) {
                    days = v;
                }
            }
        }
        i += 1;
    }
    let mut engine = match open_engine() {
        Ok(e) => e,
        Err(e) => {
            eprintln!("[prune-history] 初始化失败: {e}");
            return 1;
        }
    };
    let res = engine.prune_history_before(days, dounai_core::util::now_ts());
    let code = match res {
        Ok(stats) => {
            println!("{}", serde_json::to_string_pretty(&stats).unwrap_or_default());
            0
        }
        Err(e) => {
            eprintln!("[prune-history] 失败: {e}");
            1
        }
    };
    engine.shutdown();
    code
}

/// `maintenance [--vacuum] [--optimize] [--fts-optimize]`：按需维护（默认 --optimize）
fn run_maintenance(args: &[String]) -> i32 {
    let mut vacuum = false;
    let mut optimize = false;
    let mut fts_optimize = false;
    for a in args {
        match a.as_str() {
            "--vacuum" => vacuum = true,
            "--optimize" => optimize = true,
            "--fts-optimize" => fts_optimize = true,
            _ => {}
        }
    }
    if !vacuum && !optimize && !fts_optimize {
        optimize = true;
    }
    let mut engine = match open_engine() {
        Ok(e) => e,
        Err(e) => {
            eprintln!("[maintenance] 初始化失败: {e}");
            return 1;
        }
    };
    let res = engine.maintenance(vacuum, optimize, fts_optimize);
    let code = match res {
        Ok(rep) => {
            println!("{}", serde_json::to_string_pretty(&rep).unwrap_or_default());
            0
        }
        Err(e) => {
            eprintln!("[maintenance] 失败: {e}");
            1
        }
    };
    engine.shutdown();
    code
}

fn run_report(args: &[String]) -> i32 {
    let mut as_json = false;
    let mut context_limit: Option<i64> = None;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--json" => as_json = true,
            "--context-limit" => {
                i += 1;
                if let Some(v) = args.get(i) {
                    context_limit = v.parse::<i64>().ok();
                }
            }
            other => {
                if let Some(v) = other.strip_prefix("--context-limit=") {
                    context_limit = v.parse::<i64>().ok();
                }
            }
        }
        i += 1;
    }

    let mut engine = match open_engine() {
        Ok(e) => e,
        Err(e) => {
            eprintln!("[report] 初始化失败: {e}");
            return 1;
        }
    };
    let value = engine.report_json(context_limit);
    if as_json {
        let out = match serde_json::to_string_pretty(&value) {
            Ok(s) => s,
            Err(e) => {
                eprintln!("[report] 序列化失败: {e}");
                engine.shutdown();
                return 1;
            }
        };
        println!("{out}");
        engine.shutdown();
        return 0;
    }

    // 人类可读摘要
    println!("dounai Powertools v{} — 本机用量报告（只读本地数据，估算值非官方账单）", dounai_core::VERSION);
    if let Some(s) = engine.last_snapshot() {
        println!("生成时间: {}", s.generated_at);
        println!(
            "模型: {}  ·  倍率: {:.2}x  ·  计费模式: {}",
            s.model.clone().unwrap_or_else(|| "未识别".into()),
            s.multiplier,
            s.cost.billing_mode
        );
        println!(
            "今日: ¥{:.4}  ({} 轮 · 输入 {} / 输出 {} tok)  缓存省费 ¥{:.4}",
            s.cost.today_cny, s.cost.today_turns, s.cost.today_in, s.cost.today_out, s.cost.today_saved_cny
        );
        println!(
            "本周: ¥{:.4}  ·  近 5h: ¥{:.4}  ·  本月: ¥{:.4}",
            s.cost.week_cny, s.cost.h5_cny, s.cost.month_cny
        );
        if let Some(sess) = &s.session {
            println!(
                "当前会话: {}  ({} 轮 · {} 次工具 · 上下文 {:.1}%)",
                sess.title.clone().unwrap_or_else(|| sess.session.clone()),
                sess.turns,
                sess.tool_calls,
                sess.context.pct.unwrap_or(0.0)
            );
        } else {
            println!("当前会话: 未找到豆包工作会话数据");
        }
        println!(
            "会话目录: {}  ·  共 {} 个会话 / {} 个智能体",
            s.sessions_dir, s.totals.sessions, s.totals.agents
        );
        println!(
            "异常: {} 条（死循环 {} / 工具报错 {} / 压缩 {}）",
            s.anomalies.len(),
            s.anomalies.iter().filter(|a| a.kind == "loop_suspect").count(),
            s.anomalies.iter().filter(|a| a.kind == "tool_error").count(),
            s.anomalies.iter().filter(|a| a.kind == "compact_drop").count()
        );
    } else {
        println!("{}", serde_json::to_string_pretty(&value).unwrap_or_default());
    }
    engine.shutdown();
    0
}