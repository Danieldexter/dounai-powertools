//! 全局热键：Alt+Shift+P 唤出/收起主面板；Alt+Shift+W 切换桌宠点击穿透。

use tauri::AppHandle;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

pub fn register(app: &AppHandle) {
    let gs = app.global_shortcut();
    if let Err(e) = gs.on_shortcut("Alt+Shift+P", |app, _shortcut, event| {
        if event.state() == ShortcutState::Pressed {
            crate::desktop::windows::toggle_panel(app);
        }
    }) {
        eprintln!("[hotkey] 注册 Alt+Shift+P 失败（可能被其它应用占用）: {e}");
    }
    if let Err(e) = gs.on_shortcut("Alt+Shift+W", |app, _shortcut, event| {
        if event.state() == ShortcutState::Pressed {
            let _ = crate::desktop::toggle_pet_click_through(app);
        }
    }) {
        eprintln!("[hotkey] 注册 Alt+Shift+W 失败（可能被其它应用占用）: {e}");
    }
}