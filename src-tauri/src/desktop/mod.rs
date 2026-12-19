//! 桌面壳运行时：托盘、多窗口形态、材质、文件监听、热键与后台刷新线程。

pub mod geometry;
pub mod hotkeys;
pub mod pet_stage;
pub mod tray;
pub mod vibrancy;
pub mod watcher;
pub mod windows;

use crate::AppState;
use dounai_core::engine::RefreshOpts;
use dounai_core::runtime;
use std::sync::atomic::Ordering;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

/// 切换桌宠点击穿透并立刻刷新快照推送给所有窗口。
pub fn toggle_pet_click_through(app: &AppHandle) -> Result<(), String> {
    let next = windows::toggle_pet_click_through(app)?;
    let snap = {
        let st = app.state::<AppState>();
        let mut eng = st.engine.lock().map_err(|_| "引擎锁失败".to_string())?;
        eng.refresh(RefreshOpts {
            chat_title: windows::foreground_chat_title(),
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

/// 托盘快捷：切换桌宠自动漫步，并立即刷新快照推送给所有窗口。
pub fn toggle_pet_roam(app: &AppHandle) -> Result<(), String> {
    let (snap, next) = {
        let st = app.state::<AppState>();
        let mut eng = st.engine.lock().map_err(|_| "引擎锁失败".to_string())?;
        let next = !eng.settings.pet_roam;
        let _ = eng.save_settings(&serde_json::json!({ "pet_roam": next }))?;
        let snap = eng.refresh(RefreshOpts {
            chat_title: windows::foreground_chat_title(),
            force: false,
            now: None,
        });
        (snap, next)
    };
    let _ = app.emit("dounai://snapshot", &snap);
    let tip = format!("dounai · 桌宠自动漫步{}", if next { "已开启" } else { "已关闭" });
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
        let snap = eng.refresh(RefreshOpts {
            chat_title: windows::foreground_chat_title(),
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
        let snap = eng.refresh(RefreshOpts {
            chat_title: windows::foreground_chat_title(),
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
        loop {
            std::thread::sleep(Duration::from_millis(400));
            tick += 1;

            // 1) 处理来自 MCP / CLI 的 runtime 命令文件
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

            // 2) 首轮 / 文件变化 / 每 8 秒刷新一次快照
            let dirty = app
                .try_state::<AppState>()
                .map(|st| st.dirty.swap(false, Ordering::SeqCst))
                .unwrap_or(false);
            if tick != 1 && !dirty && tick % 20 != 0 {
                continue;
            }

            let snap = {
                let Some(st) = app.try_state::<AppState>() else { continue };
                let Ok(mut eng) = st.engine.lock() else { continue };
                eng.refresh(RefreshOpts {
                    chat_title: windows::foreground_chat_title(),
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

            // 4) 托盘 tooltip
            let ctx_txt = snap
                .session
                .as_ref()
                .and_then(|s| s.context.pct)
                .map(|v| format!("{v:.0}%"))
                .unwrap_or_else(|| "—".to_string());
            let tip = format!("dounai · 今日 ¥{:.3} · 上下文 {}", snap.cost.today_cny, ctx_txt);
            if tip != last_tip {
                last_tip = tip;
                tray::set_tooltip(&app, &last_tip);
            }

            // 5) 预算超限通知（每天至多一次）
            if snap.settings.budget_notify && snap.settings.daily_budget > 0.0 {
                if let Some(p) = snap.cost.budget_pct {
                    if p >= 100.0 {
                        let day: String = snap.generated_at.chars().take(13).collect();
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