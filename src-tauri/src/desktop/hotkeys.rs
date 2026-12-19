//! 全局热键：从设置读取 `hotkey_panel`（唤出/收起主面板）与 `hotkey_pet_click_through`（切换桌宠点击穿透），
//! 保存设置时通过 `reregister` 动态解绑旧热键并重新注册。

use crate::AppState;
use tauri::{AppHandle, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

/// 启动时注册一次（读取当前设置；失败仅记录日志，不阻塞启动）。
pub fn register(app: &AppHandle) {
    if let Err(e) = reregister(app) {
        eprintln!("[hotkey] 注册全局热键失败: {e}");
    }
}

/// 解绑全部全局热键 → 按当前设置重新注册；返回可展示的错误信息（格式非法 / 被其它应用占用 / 两个热键冲突）。
pub fn reregister(app: &AppHandle) -> Result<(), String> {
    let (panel, pet) = {
        let st = app.state::<AppState>();
        let eng = st.engine.lock().map_err(|_| "核心引擎状态锁异常，请重试".to_string())?;
        (eng.settings.hotkey_panel.trim().to_string(), eng.settings.hotkey_pet_click_through.trim().to_string())
    };
    let gs = app.global_shortcut();
    let _ = gs.unregister_all();

    let mut errs: Vec<String> = Vec::new();
    if let Err(e) = gs.on_shortcut(panel.as_str(), |app, _shortcut, event| {
        if event.state() == ShortcutState::Pressed {
            crate::desktop::windows::toggle_panel(app);
        }
    }) {
        errs.push(format!("面板热键 {panel}: {e}"));
    }
    if pet.eq_ignore_ascii_case(panel.as_str()) {
        errs.push(format!("桌宠穿透热键 {pet} 与面板热键相同"));
    } else if let Err(e) = gs.on_shortcut(pet.as_str(), |app, _shortcut, event| {
        if event.state() == ShortcutState::Pressed {
            let _ = crate::desktop::toggle_pet_click_through(app);
        }
    }) {
        errs.push(format!("桌宠穿透热键 {pet}: {e}"));
    }
    if errs.is_empty() {
        Ok(())
    } else {
        Err(format!("全局热键注册失败（可能格式非法或已被其它应用占用）：{}", errs.join("；")))
    }
}