//! 桌面壳运行时：托盘、多窗口形态、材质、文件监听、热键与后台刷新线程。

pub mod geometry;
pub mod hotkeys;
pub mod pet_stage;
pub mod tray;
pub mod vibrancy;
pub mod watcher;
pub mod webview_cache;
pub mod windows;

use crate::AppState;
use dounai_core::engine::RefreshOpts;
use dounai_core::runtime;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

/// 退出前清理（幂等、有界等待、任意线程可调用）：
/// 1) 置 shutdown 标志，后台线程退出循环；2) 释放文件 watcher；
/// 3) 最多等待 4 秒拿到引擎锁（等待当前 refresh 结束），执行 Engine::shutdown()
///    （强制落盘缓存 → PRAGMA optimize → wal_checkpoint(TRUNCATE) → 关闭 SQLite 连接）。
/// 超时则继续退出，绝不无限阻塞。
pub fn shutdown_engine(app: &AppHandle) {
    let Some(st) = app.try_state::<AppState>() else {
        return;
    };
    st.shutdown.store(true, Ordering::SeqCst);
    // 先在锁外取出 watcher 再 drop，避免持锁 drop 阻塞
    let watcher = st.watcher.lock().ok().and_then(|mut slot| slot.take());
    drop(watcher);
    let deadline = Instant::now() + Duration::from_secs(4);
    loop {
        match st.engine.try_lock() {
            Ok(mut eng) => {
                eng.shutdown();
                break;
            }
            Err(std::sync::TryLockError::Poisoned(_)) => break,
            Err(std::sync::TryLockError::WouldBlock) => {
                if Instant::now() >= deadline {
                    eprintln!("[shutdown] 等待 refresh 结束超时（4s），直接退出");
                    break;
                }
                std::thread::sleep(Duration::from_millis(25));
            }
        }
    }
}

/// 托盘「退出」/ follow_exit 共用：在后台线程完成 shutdown 后再 app.exit(0)，不阻塞 UI 线程。
pub fn shutdown_and_exit(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        shutdown_engine(&app);
        app.exit(0);
    });
}

/// 仅在设置开启「跟随豆包工作窗口」时读取前景窗口标题；关闭时返回 None（回退最近活跃会话）。
pub fn follow_title(follow_doubao: bool) -> Option<String> {
    if follow_doubao {
        windows::foreground_chat_title()
    } else {
        None
    }
}

/// 切换桌宠窗口形态：stage（全屏舞台）/ corner（角落小窗）。
/// 持久化到 settings.pet_window_mode，广播快照，并立即切换窗口（托盘 / 命令面板 / 设置页共用同一状态）。
pub fn set_pet_window_mode(app: &AppHandle, mode: &str) -> Result<(), String> {
    let persisted = match mode {
        "stage" | "pet" => "stage",
        "corner" | "pet_corner" => "corner",
        other => return Err(format!("未知桌宠窗口形态: {other}")),
    };
    let snap = {
        let st = app.state::<AppState>();
        let mut eng = st.engine.lock().map_err(|_| "引擎锁失败".to_string())?;
        eng.save_settings(&serde_json::json!({ "pet_window_mode": persisted }))?;
        let chat_title = follow_title(eng.settings.follow_doubao);
        eng.refresh(RefreshOpts {
            chat_title,
            force: false,
            now: None,
        })
    };
    let _ = app.emit("dounai://snapshot", &snap);
    windows::set_mode(app, if persisted == "corner" { "pet_corner" } else { "pet" })
}

/// 托盘菜单：切换桌宠舞台模式（free 自由漫步 / perch 停靠豆包顶栏 / quiet 安静陪伴）。
/// 写入 settings.pet_stage_mode 并广播快照，舞台窗口随快照即时生效（不再依赖孤立的 localStorage）。
pub fn set_pet_stage_mode(app: &AppHandle, mode: &str) -> Result<(), String> {
    if !matches!(mode, "free" | "perch" | "quiet") {
        return Err(format!("未知桌宠模式: {mode}"));
    }
    let snap = {
        let st = app.state::<AppState>();
        let mut eng = st.engine.lock().map_err(|_| "引擎锁失败".to_string())?;
        eng.save_settings(&serde_json::json!({ "pet_stage_mode": mode }))?;
        let chat_title = follow_title(eng.settings.follow_doubao);
        eng.refresh(RefreshOpts {
            chat_title,
            force: false,
            now: None,
        })
    };
    let _ = app.emit("dounai://snapshot", &snap);
    Ok(())
}

/// 切换桌宠点击穿透并立刻刷新快照推送给所有窗口。
pub fn toggle_pet_click_through(app: &AppHandle) -> Result<(), String> {
    let next = windows::toggle_pet_click_through(app)?;
    let snap = {
        let st = app.state::<AppState>();
        let mut eng = st.engine.lock().map_err(|_| "引擎锁失败".to_string())?;
        let chat_title = follow_title(eng.settings.follow_doubao);
        eng.refresh(RefreshOpts {
            chat_title,
            force: false,
            now: None,
        })
    };
    let _ = app.emit("dounai://snapshot", &snap);
    let tip = format!("dounai · 桌宠穿透{}", if next { "已开启（Alt+Shift+W 关闭）" } else { "已关闭" });
    tray::set_tooltip(app, &tip);
    let _ = app.emit("dounai://toast", tip);
    Ok(())
}

/// 托盘快捷：切换角落桌宠自动漫步（仅角落小窗生效；全屏舞台由桌宠模式决定），并立即刷新快照推送给所有窗口。
pub fn toggle_pet_roam(app: &AppHandle) -> Result<(), String> {
    let (snap, next) = {
        let st = app.state::<AppState>();
        let mut eng = st.engine.lock().map_err(|_| "引擎锁失败".to_string())?;
        let next = !eng.settings.pet_roam;
        let _ = eng.save_settings(&serde_json::json!({ "pet_roam": next }))?;
        let chat_title = follow_title(eng.settings.follow_doubao);
        let snap = eng.refresh(RefreshOpts {
            chat_title,
            force: false,
            now: None,
        });
        (snap, next)
    };
    let _ = app.emit("dounai://snapshot", &snap);
    let tip = format!("dounai · 角落桌宠自动漫步{}", if next { "已开启" } else { "已关闭" });
    tray::set_tooltip(app, &tip);
    let _ = app.emit("dounai://toast", tip);
    Ok(())
}

/// 托盘快捷：切换桌宠静音（写入 settings.pet_muted，舞台窗口监听快照同步）。
pub fn toggle_pet_mute(app: &AppHandle) -> Result<(), String> {
    let (snap, next) = {
        let st = app.state::<AppState>();
        let mut eng = st.engine.lock().map_err(|_| "引擎锁失败".to_string())?;
        let next = !eng.settings.pet_muted;
        let _ = eng.save_settings(&serde_json::json!({ "pet_muted": next }))?;
        let chat_title = follow_title(eng.settings.follow_doubao);
        let snap = eng.refresh(RefreshOpts {
            chat_title,
            force: false,
            now: None,
        });
        (snap, next)
    };
    let _ = app.emit("dounai://snapshot", &snap);
    let tip = format!("dounai · 桌宠{}", if next { "已静音" } else { "音效已开启" });
    tray::set_tooltip(app, &tip);
    let _ = app.emit("dounai://toast", tip);
    Ok(())
}

/// 托盘快捷：在 暖瓷 / 冰瓷 / 暗曜 三套主题间循环切换并立即应用材质。
pub fn cycle_theme(app: &AppHandle) -> Result<(), String> {
    let (snap, next) = {
        let st = app.state::<AppState>();
        let mut eng = st.engine.lock().map_err(|_| "引擎锁失败".to_string())?;
        let next = match eng.settings.theme.as_str() {
            "warm" => "porcelain",
            "porcelain" => "obsidian",
            _ => "warm",
        };
        let _ = eng.save_settings(&serde_json::json!({ "theme": next }))?;
        let chat_title = follow_title(eng.settings.follow_doubao);
        let snap = eng.refresh(RefreshOpts {
            chat_title,
            force: false,
            now: None,
        });
        (snap, next)
    };
    vibrancy::apply_theme(app, &next, snap.settings.acrylic);
    let _ = app.emit("dounai://snapshot", &snap);
    let label = match next {
        "warm" => "暖瓷奶雾",
        "porcelain" => "冰瓷浅雾",
        _ => "暗曜磨砂",
    };
    let tip = format!("dounai · 主题已切换：{label}");
    tray::set_tooltip(app, &tip);
    let _ = app.emit("dounai://toast", tip);
    Ok(())
}

/// 后台线程：消费 runtime 命令文件（MCP open_float_widget / open_dashboard / close_float_widget）、
/// 监听脏标记与定时刷新快照 `dounai://snapshot`、动态应用窗口材质、更新托盘 tooltip、预算/死循环通知。
pub fn spawn_background(app: AppHandle) {
    std::thread::spawn(move || {
        let mut tick: u64 = 0;
        let mut last_sig = String::new();
        let mut last_tip = String::new();
        let mut last_budget_day = String::new();
        let mut last_loop_key = String::new();
        let mut last_doubao_running: Option<bool> = None;
        // 豆包工作主窗是否处于最小化/收起（None = 还没观察过）；min_hidden_float 记录因最小化被收起前可见的悬浮窗形态
        let mut last_doubao_min: Option<bool> = None;
        let mut min_hidden_float: Option<&'static str> = None;
        let mut last_refresh_at: Option<Instant> = None;
        let shutdown = app
            .try_state::<AppState>()
            .map(|st| st.shutdown.clone())
            .unwrap_or_default();
        loop {
            std::thread::sleep(Duration::from_millis(400));
            if shutdown.load(Ordering::SeqCst) {
                return;
            }
            tick += 1;

            // 1) 每 2 秒处理一次来自 MCP / CLI 的 runtime 命令文件（400ms tick 不做目录遍历）
            if tick == 1 || tick % 5 == 0 {
                let cmds = match app.try_state::<AppState>() {
                    Some(st) => runtime::take_commands(&st.runtime_dir),
                    None => Vec::new(),
                };
                for c in cmds {
                    match c.as_str() {
                        "open_dashboard" => {
                            let _ = windows::set_mode(&app, "dashboard");
                        }
                        "close_float_widget" => windows::hide_floats(&app),
                        other => {
                            if let Some(m) = other.strip_prefix("open_float_widget:") {
                                let _ = windows::set_mode(&app, m.trim());
                            }
                        }
                    }
                }
            }

            // 2.5) 随豆包工作启动：每 2 秒检测一次 DoubaoWork.exe 进程状态（启动即拉起面板；退出按设置隐藏或一并退出）。
            // 独立于下方「8 秒刷新」节流，不受 dirty / tick%20 的 continue 影响。
            if tick == 1 || tick % 5 == 0 {
                let running = windows::doubao_work_running();
                let prev = last_doubao_running.replace(running);
                let (follow_start, follow_exit) = match app.try_state::<AppState>() {
                    Some(st) => match st.engine.lock() {
                        Ok(eng) => (eng.settings.follow_doubao_start, eng.settings.follow_doubao_exit),
                        Err(_) => (false, false),
                    },
                    None => (false, false),
                };
                if follow_start {
                    let mut just_started = false;
                    if let Some(prev) = prev {
                        if running && !prev {
                            just_started = true;
                            let _ = windows::set_mode(&app, "panel");
                        } else if !running && prev {
                            if follow_exit {
                                shutdown_engine(&app);
                                app.exit(0);
                                return;
                            }
                            windows::hide_floats(&app);
                        }
                    }
                    // 2.5.1) 豆包工作主窗最小化 / 收起到托盘 → 悬浮窗一并收起至托盘；恢复窗口 → 重新显示（不抢焦点）
                    if running && !just_started {
                        let minimized = windows::doubao_work_minimized();
                        match last_doubao_min {
                            None => {
                                // 首次观察（含应用刚启动时豆包工作已经最小化）：已在最小化状态则收起当前可见的悬浮窗
                                if minimized {
                                    if let Some(label) = windows::visible_float(&app) {
                                        min_hidden_float = Some(label);
                                        windows::hide_floats(&app);
                                    }
                                }
                            }
                            Some(prev_min) if prev_min != minimized => {
                                if minimized {
                                    if let Some(label) = windows::visible_float(&app) {
                                        min_hidden_float = Some(label);
                                        windows::hide_floats(&app);
                                    }
                                } else if let Some(label) = min_hidden_float.take() {
                                    // 最小化期间用户已手动打开别的悬浮窗时不再抢回
                                    if windows::visible_float(&app).is_none() {
                                        windows::restore_float(&app, label);
                                    }
                                }
                            }
                            _ => {}
                        }
                        last_doubao_min = Some(minimized);
                    } else if !running {
                        last_doubao_min = None;
                        min_hidden_float = None;
                    }
                } else {
                    last_doubao_min = None;
                    min_hidden_float = None;
                }
            }

            // 2) 首轮 / 每 8 秒定时刷新；dirty 事件做 1 秒最小间隔防抖/合并（消费前不丢标志）
            let now_i = Instant::now();
            let dirty = app.try_state::<AppState>().map(|st| st.dirty.load(Ordering::SeqCst)).unwrap_or(false);
            let periodic = tick == 1 || tick % 20 == 0;
            let dirty_due = dirty && last_refresh_at.map(|t| now_i.duration_since(t) >= Duration::from_secs(1)).unwrap_or(true);
            if !periodic && !dirty_due {
                continue;
            }
            if let Some(st) = app.try_state::<AppState>() {
                st.dirty.store(false, Ordering::SeqCst);
            }
            last_refresh_at = Some(now_i);

            let snap = {
                let Some(st) = app.try_state::<AppState>() else { continue };
                let Ok(mut eng) = st.engine.lock() else { continue };
                let chat_title = follow_title(eng.settings.follow_doubao);
                eng.refresh(RefreshOpts {
                    chat_title,
                    force: false,
                    now: None,
                })
            };

            let _ = app.emit("dounai://snapshot", &snap);

            // 3) 主题 / 毛玻璃变化时重新应用窗口材质
            let sig = format!("{}:{}", snap.settings.theme, snap.settings.acrylic);
            if sig != last_sig {
                last_sig = sig;
                vibrancy::apply_theme(&app, &snap.settings.theme, snap.settings.acrylic);
            }

            // 4) 托盘 tooltip：与前端统一为「点数 + 当前币种」（点数 = 今日花费 × 1 元对应点数，币种按价目配置换算）
            let ctx_txt = snap
                .session
                .as_ref()
                .and_then(|s| s.context.pct)
                .map(|v| format!("{v:.0}%"))
                .unwrap_or_else(|| "—".to_string());
            let sym = snap.pricing.currency_symbol();
            let disp = snap.pricing.display(snap.cost.today_cny);
            let money_txt = if disp > 0.0 && disp < 0.01 {
                format!("{sym}{disp:.4}")
            } else {
                format!("{sym}{disp:.2}")
            };
            let pts_today = (snap.cost.today_cny * snap.settings.points_per_cny).round();
            let tip = format!("dounai · 今日 {pts_today:.0} 点（≈{money_txt}） · 上下文 {ctx_txt}");
            if tip != last_tip {
                last_tip = tip;
                tray::set_tooltip(&app, &last_tip);
            }

            // 5) 预算超限通知（每天至多一次）
            if snap.settings.budget_notify && snap.settings.daily_budget > 0.0 {
                if let Some(p) = snap.cost.budget_pct {
                    if p >= 100.0 {
                        let day: String = snap.generated_at.chars().take(10).collect();
                        if day != last_budget_day {
                            last_budget_day = day;
                            tray::notify(
                                &app,
                                "dounai · 预算超限",
                                &format!(
                                    "今日估算 ¥{:.2} 已超过日预算 ¥{:.0}（{:.0}%）",
                                    snap.cost.today_cny, snap.settings.daily_budget, p
                                ),
                            );
                        }
                    }
                }
            }

            // 6) 死循环告警通知（仅当前会话；同一嫌疑只通知一次；120 秒内的新事件）
            let cur_sid = snap.session.as_ref().map(|s| s.session.as_str()).unwrap_or("");
            if let Some(a) = snap
                .anomalies
                .iter()
                .find(|a| a.kind == "loop_suspect" && a.severity == "alert" && a.session_id == cur_sid)
            {
                let key = format!("{}#{}", a.session_id, a.turn_seq);
                if key != last_loop_key && (snap.ts - a.ts).abs() <= 120.0 {
                    last_loop_key = key;
                    tray::notify(&app, "dounai · 疑似死循环", &a.summary);
                }
            }
        }
    });
}