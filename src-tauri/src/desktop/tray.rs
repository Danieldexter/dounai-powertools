//! 系统托盘：左键切换主面板；菜单可打开面板 / 分析台、切换桌宠 / 胶囊 / 光刃形态、退出。
//! 托盘 tooltip 由后台线程按最新快照更新。

use crate::desktop::windows;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::AppHandle;
use tauri_plugin_notification::NotificationExt;

pub fn setup(app: &AppHandle) -> tauri::Result<()> {
    let open_panel = MenuItem::with_id(app, "open_panel", "打开主面板", true, None::<&str>)?;
    let open_dash = MenuItem::with_id(app, "open_dashboard", "打开宽屏分析台", true, None::<&str>)?;
    // 主级：桌宠窗口形态；次级：仅作用于对应窗口的走动模式
    let pet = MenuItem::with_id(app, "mode_pet", "桌宠 · 全屏舞台", true, None::<&str>)?;
    let pet_corner = MenuItem::with_id(app, "mode_pet_corner", "桌宠 · 角落小窗", true, None::<&str>)?;
    let pet_mode_free = MenuItem::with_id(app, "pet_stage_free", "全屏舞台模式：自由漫步", true, None::<&str>)?;
    let pet_mode_perch = MenuItem::with_id(app, "pet_stage_perch", "全屏舞台模式：停靠豆包顶栏", true, None::<&str>)?;
    let pet_mode_quiet = MenuItem::with_id(app, "pet_stage_quiet", "全屏舞台模式：安静陪伴", true, None::<&str>)?;
    let pet_roam = MenuItem::with_id(app, "toggle_pet_roam", "角落小窗自动漫步", true, None::<&str>)?;
    let pet_through = MenuItem::with_id(app, "toggle_pet_through", "切换桌宠穿透（Alt+Shift+W）", true, None::<&str>)?;
    let pet_mute = MenuItem::with_id(app, "toggle_pet_mute", "切换桌宠静音", true, None::<&str>)?;
    let theme = MenuItem::with_id(app, "cycle_theme", "切换主题（暖瓷 / 冰瓷 / 暗曜）", true, None::<&str>)?;
    let pill = MenuItem::with_id(app, "mode_pill", "胶囊形态", true, None::<&str>)?;
    let dock = MenuItem::with_id(app, "mode_dock", "边缘光刃", true, None::<&str>)?;
    let sep_open = PredefinedMenuItem::separator(app)?;
    let sep_pet = PredefinedMenuItem::separator(app)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, "quit", "退出 dounai Powertools", true, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[
            &open_panel,
            &open_dash,
            &sep_open,
            &pet,
            &pet_corner,
            &pet_mode_free,
            &pet_mode_perch,
            &pet_mode_quiet,
            &pet_roam,
            &sep_pet,
            &pet_through,
            &pet_mute,
            &theme,
            &pill,
            &dock,
            &sep,
            &quit,
        ],
    )?;

    let mut builder = TrayIconBuilder::with_id("main")
        .menu(&menu)
        .tooltip("dounai Powertools")
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open_panel" => {
                let _ = windows::set_mode(app, "panel");
            }
            "open_dashboard" => {
                let _ = windows::set_mode(app, "dashboard");
            }
            "mode_pet" => {
                let _ = crate::desktop::set_pet_window_mode(app, "stage");
            }
            "mode_pet_corner" => {
                let _ = crate::desktop::set_pet_window_mode(app, "corner");
            }
            "toggle_pet_through" => {
                let _ = crate::desktop::toggle_pet_click_through(app);
            }
            "toggle_pet_roam" => {
                let _ = crate::desktop::toggle_pet_roam(app);
            }
            "toggle_pet_mute" => {
                let _ = crate::desktop::toggle_pet_mute(app);
            }
            "pet_stage_free" => {
                let _ = crate::desktop::set_pet_stage_mode(app, "free");
            }
            "pet_stage_perch" => {
                let _ = crate::desktop::set_pet_stage_mode(app, "perch");
            }
            "pet_stage_quiet" => {
                let _ = crate::desktop::set_pet_stage_mode(app, "quiet");
            }
            "cycle_theme" => {
                let _ = crate::desktop::cycle_theme(app);
            }
            "mode_pill" => {
                let _ = windows::set_mode(app, "pill");
            }
            "mode_dock" => {
                let _ = windows::set_mode(app, "dock");
            }
            "quit" => {
                // 先异步走 Engine::shutdown（停 watcher/后台线程 → checkpoint(TRUNCATE) → 关库），再退出
                crate::desktop::shutdown_and_exit(app);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let app = tray.app_handle();
                #[cfg(target_os = "macos")]
                let _ = app;
                windows::toggle_panel(app);
            }
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    Ok(())
}

pub fn set_tooltip(app: &AppHandle, text: &str) {
    if let Some(tray) = app.tray_by_id("main") {
        let _ = tray.set_tooltip(Some(text));
    }
}

/// 预算超限 / 死循环告警系统通知（失败静默：Linux 无通知守护进程时不影响主流程）
pub fn notify(app: &AppHandle, title: &str, body: &str) {
    let _ = app.notification().builder().title(title).body(body).show();
}