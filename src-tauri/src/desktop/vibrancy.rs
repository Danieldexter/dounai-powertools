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
            #[cfg(target_os = "windows")]
            clip_webview(&w, label);
        }
    }
    if let Some(w) = app.get_webview_window("pet") {
        clear_window(&w);
    }
}

/// 圆角玻璃窗的 CSS 半径（逻辑像素）；0 表示不裁剪窗口区域
pub fn corner_radius(label: &str) -> Option<f64> {
    match label {
        "panel" => Some(22.0),
        "dashboard" => Some(20.0),
        "pill" => Some(16.0),
        _ => None,
    }
}

#[cfg(target_os = "windows")]
#[link(name = "dwmapi")]
extern "system" {
    fn DwmSetWindowAttribute(hwnd: *mut core::ffi::c_void, attr: u32, pv: *const core::ffi::c_void, cb: u32) -> i32;
}

/// Windows 11 原生圆角：Acrylic 材质由 DWM 绘制，不跟随 CSS border-radius / SetWindowRgn，
/// 会在四角露出直角虚影。设置 DWMWA_WINDOW_CORNER_PREFERENCE = DWMWCP_ROUND 让系统把整个窗口
/// （包含 Acrylic 背景）裁成圆角；Windows 10 不支持时忽略，继续走 SetWindowRgn 兜底。
#[cfg(target_os = "windows")]
fn prefer_round_corners(hwnd_ptr: *mut core::ffi::c_void) {
    const DWMWA_WINDOW_CORNER_PREFERENCE: u32 = 33;
    const DWMWCP_ROUND: i32 = 2;
    let pref = DWMWCP_ROUND;
    unsafe {
        let _ = DwmSetWindowAttribute(
            hwnd_ptr,
            DWMWA_WINDOW_CORNER_PREFERENCE,
            &pref as *const i32 as *const core::ffi::c_void,
            core::mem::size_of::<i32>() as u32,
        );
    }
}

/// Windows 下 Acrylic/Mica 材质会铺满整个矩形窗口，CSS border-radius 无法裁掉四角。
/// 用 SetWindowRgn 把真实窗口区域裁成与玻璃壳一致的圆角，四角真正透明，不再露出方形材质阴影。
#[cfg(target_os = "windows")]
pub fn clip_window_region(hwnd_ptr: *mut core::ffi::c_void, width: u32, height: u32, radius_logical: f64, scale: f64) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::Graphics::Gdi::{CreateRoundRectRgn, DeleteObject, SetWindowRgn, HGDIOBJ};
    if width == 0 || height == 0 || radius_logical <= 0.0 {
        return;
    }
    prefer_round_corners(hwnd_ptr);
    let r = ((radius_logical * scale).round() as i32).max(1);
    let w = width as i32;
    let h = height as i32;
    unsafe {
        let hrgn = CreateRoundRectRgn(0, 0, w + 1, h + 1, r * 2, r * 2);
        if hrgn.is_invalid() {
            return;
        }
        let hwnd = HWND(hwnd_ptr);
        let ok = SetWindowRgn(hwnd, hrgn, true);
        if ok == 0 {
            // 失败时窗口不接管 region，需要手动释放
            let _ = DeleteObject(HGDIOBJ(hrgn.0));
        }
    }
}

/// 清除窗口区域裁剪（恢复完整矩形）：分析台最大化 / 全屏时调用，避免四角被 20px 圆角裁掉透出桌面。
#[cfg(target_os = "windows")]
pub fn clear_window_region(hwnd_ptr: *mut core::ffi::c_void) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::Graphics::Gdi::{SetWindowRgn, HRGN};
    unsafe {
        let _ = SetWindowRgn(HWND(hwnd_ptr), HRGN::default(), true);
    }
}

#[cfg(target_os = "windows")]
pub fn clip_webview(window: &tauri::WebviewWindow, label: &str) {
    if window.is_maximized().unwrap_or(false) {
        if let Ok(hwnd) = window.hwnd() {
            clear_window_region(hwnd.0);
        }
        return;
    }
    let Some(radius) = corner_radius(label) else { return };
    let (Ok(hwnd), Ok(size), Ok(scale)) = (window.hwnd(), window.outer_size(), window.scale_factor()) else { return };
    clip_window_region(hwnd.0, size.width, size.height, radius, scale);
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