//! 窗口材质：Windows Acrylic / Mica、macOS NSVisualEffectView、Linux 无操作。
//! 颜色随主题切换：warm (251,247,241) / porcelain (244,247,252) / obsidian (16,22,34)。
//! 桌宠窗口（pet）保持纯透明，不应用任何 Acrylic。

use tauri::{AppHandle, Manager};

pub fn theme_tint(theme: &str) -> (u8, u8, u8, u8) {
    match theme {
        "porcelain" => (244, 247, 252, 185),
        "obsidian" => (16, 22, 34, 195),
        _ => (251, 247, 241, 185),
    }
}

/// 给面板 / 看板 / 胶囊 / 光刃窗口应用或清除材质；theme 或 acrylic 变化时由后台线程调用。
pub fn apply_theme(app: &AppHandle, theme: &str, acrylic: bool) {
    let tint = theme_tint(theme);
    let dark = matches!(theme, "obsidian");
    for label in ["panel", "dashboard", "pill", "dock"] {
        if let Some(w) = app.get_webview_window(label) {
            apply_window(&w, tint, acrylic, dark);
        }
    }
    if let Some(w) = app.get_webview_window("pet") {
        clear_window(&w);
    }
}

#[cfg(target_os = "windows")]
fn apply_window(window: &tauri::WebviewWindow, tint: (u8, u8, u8, u8), acrylic: bool, dark: bool) {
    if !acrylic {
        let _ = window_vibrancy::clear_acrylic(window);
        let _ = window_vibrancy::clear_mica(window);
        return;
    }
    // 优先 Acrylic（带主题色调）；失败时回退到 Windows 11 Mica
    if window_vibrancy::apply_acrylic(window, Some(tint)).is_err() {
        let _ = window_vibrancy::apply_mica(window, Some(dark));
    }
}

#[cfg(target_os = "macos")]
fn apply_window(window: &tauri::WebviewWindow, _tint: (u8, u8, u8, u8), acrylic: bool, _dark: bool) {
    use window_vibrancy::{apply_vibrancy, clear_vibrancy, NSVisualEffectMaterial, NSVisualEffectState};
    if !acrylic {
        let _ = clear_vibrancy(window);
        return;
    }
    let _ = apply_vibrancy(
        window,
        NSVisualEffectMaterial::HudWindow,
        Some(NSVisualEffectState::Active),
        Some(18.0),
    );
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
fn apply_window(_window: &tauri::WebviewWindow, _tint: (u8, u8, u8, u8), _acrylic: bool, _dark: bool) {}

#[cfg(any(target_os = "windows", target_os = "macos"))]
fn clear_window(window: &tauri::WebviewWindow) {
    #[cfg(target_os = "windows")]
    {
        let _ = window_vibrancy::clear_acrylic(window);
        let _ = window_vibrancy::clear_mica(window);
    }
    #[cfg(target_os = "macos")]
    {
        let _ = window_vibrancy::clear_vibrancy(window);
    }
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
fn clear_window(_window: &tauri::WebviewWindow) {}