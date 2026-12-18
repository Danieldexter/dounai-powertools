//! 全工作区透明桌宠舞台（Windows）：无边框、无焦点、默认全穿透的顶层全屏窗口。
//!
//! 前端在 `#/pet-stage` 里跑 60fps 物理与行为引擎，只上报豆奶当前命中圆 `[cx, cy, r]`（物理像素）；
//! 本模块以 30Hz 在 Rust 侧读全局光标：
//! - 光标进入命中圆（或前端正在拖拽）→ 去掉 `WS_EX_TRANSPARENT` 获得点击，`SWP_NOZORDER | SWP_NOACTIVATE` 保持置顶与不抢焦点；
//! - 光标离开 120ms 后立即恢复 `WS_EX_TRANSPARENT` 全穿透；
//! - 前台是截图工具（微信 / QQ / Snipaste / PixPin / 系统截图）覆盖率 ≥60% 或全屏应用时退让 `HWND_NOTOPMOST` 并强制穿透；
//! - 读取豆包窗口矩形作为「停靠豆包顶栏」的栖息边缘，并向前端广播 `dounai://pet-stage`。

use serde::Serialize;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

#[derive(Clone, Copy)]
struct HitState {
    cx: f64,
    cy: f64,
    rx: f64,
    ry: f64,
    dragging: bool,
    lease_started: Option<Instant>,
    manual_through: bool,
    updated_at: Option<Instant>,
}

impl Default for HitState {
    fn default() -> Self {
        Self { cx: 0.0, cy: 0.0, rx: 0.0, ry: 0.0, dragging: false, lease_started: None, manual_through: false, updated_at: None }
    }
}

static HIT: OnceLock<Mutex<HitState>> = OnceLock::new();

fn hit() -> &'static Mutex<HitState> {
    HIT.get_or_init(|| Mutex::new(HitState::default()))
}

/// 前端上报命中椭圆（物理像素，中心 cx/cy + 半径 rx/ry）与拖拽锁定；rx/ry<=0 表示暂时不需要点击。
pub fn update_hitbox(cx: f64, cy: f64, rx: f64, ry: f64, dragging: bool) {
    if let Ok(mut s) = hit().lock() {
        let now = Instant::now();
        s.cx = cx;
        s.cy = cy;
        s.rx = if rx.is_finite() && rx > 0.0 { rx } else { 0.0 };
        s.ry = if ry.is_finite() && ry > 0.0 { ry } else { 0.0 };
        if dragging && !s.dragging {
            s.lease_started = Some(now);
        } else if !dragging {
            s.lease_started = None;
        }
        s.dragging = dragging;
        s.updated_at = Some(now);
    }
}

/// 光标（物理像素）是否落在命中椭圆内。纯函数，便于单测。
fn cursor_in_hit(st: &HitState, x: i32, y: i32) -> bool {
    if st.rx <= 2.0 || st.ry <= 2.0 {
        return false;
    }
    let dx = (x as f64 - st.cx) / st.rx;
    let dy = (y as f64 - st.cy) / st.ry;
    dx * dx + dy * dy <= 1.0
}

/// 拖拽租约是否仍然有效：心跳够新、且鼠标主键物理上仍处于按下状态。
/// 只信前端心跳是不够的——前端一旦漏掉 pointerup（松手在任务栏/窗口外、指针捕获失效等），
/// 主循环会不断续约，让全屏置顶窗口永久不穿透、整块工作区都点不了；
/// 用 GetAsyncKeyState 校验物理按键，松开即立刻作废租约（租约硬上限兜底）。
fn lease_active(st: &HitState, now: Instant, key_down: bool) -> bool {
    let fresh = st.updated_at.map(|t| now.saturating_duration_since(t) < Duration::from_millis(900)).unwrap_or(false);
    let under_cap = st
        .lease_started
        .map(|t| now.saturating_duration_since(t) < Duration::from_secs(30))
        .unwrap_or(true);
    st.dragging && fresh && under_cap && key_down
}

/// 设置里的「桌宠点击穿透」或 Alt+Shift+W：强制全穿透（r 仍上报但被 Rust 忽略）。
pub fn set_manual_through(on: bool) {
    if let Ok(mut s) = hit().lock() {
        s.manual_through = on;
    }
}

#[derive(Clone, Serialize)]
pub struct StageEvent {
    pub cursor_x: i32,
    pub cursor_y: i32,
    pub work_x: i32,
    pub work_y: i32,
    pub work_w: i32,
    pub work_h: i32,
    pub doubao: Option<[i32; 4]>,
    pub yielded: bool,
    pub manual_through: bool,
    pub granted: bool,
}

#[cfg(target_os = "windows")]
mod win {
    use windows::Win32::Foundation::{HWND, POINT, RECT};
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON, VK_RBUTTON};
    use windows::Win32::UI::WindowsAndMessaging::*;

    pub const EX_LAYERED: u32 = 0x0008_0000;
    pub const EX_TRANSPARENT: u32 = 0x0000_0020;
    pub const EX_TOOLWINDOW: u32 = 0x0000_0080;
    pub const EX_NOACTIVATE: u32 = 0x0800_0000;
    pub const EX_TOPMOST: u32 = 0x0000_0008;

    pub fn work_area() -> RECT {
        let mut r = RECT::default();
        unsafe {
            let _ = SystemParametersInfoW(
                SPI_GETWORKAREA,
                0,
                Some(&mut r as *mut RECT as *mut core::ffi::c_void),
                SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
            );
        }
        if r.right <= r.left || r.bottom <= r.top {
            unsafe {
                r = RECT {
                    left: 0,
                    top: 0,
                    right: GetSystemMetrics(SM_CXSCREEN),
                    bottom: GetSystemMetrics(SM_CYSCREEN),
                };
            }
        }
        r
    }

    pub fn cursor() -> POINT {
        let mut p = POINT::default();
        unsafe {
            let _ = GetCursorPos(&mut p);
        }
        p
    }

    /// 鼠标主键（左键，或左右键互换时的右键）物理上是否仍按着。
    /// 不依赖前端 pointerup 事件，用来在指针抬起漏事件时立刻作废拖拽租约，防止全屏舞台一直拦截点击。
    pub fn primary_button_down() -> bool {
        unsafe {
            let l = (GetAsyncKeyState(VK_LBUTTON.0 as i32) as u16) & 0x8000 != 0;
            let r = (GetAsyncKeyState(VK_RBUTTON.0 as i32) as u16) & 0x8000 != 0;
            l || r
        }
    }

    pub fn ex_style(hwnd: HWND) -> u32 {
        unsafe { GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32 }
    }

    pub fn set_ex_style(hwnd: HWND, ex: u32) {
        unsafe {
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex as isize);
        }
    }

    pub fn style_window(hwnd: HWND, ex: u32) {
        set_ex_style(hwnd, ex);
    }

    pub fn topmost(hwnd: HWND, on: bool) {
        unsafe {
            if on {
                let _ = SetWindowPos(
                    hwnd,
                    HWND_TOPMOST,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                );
            } else {
                let _ = SetWindowPos(
                    hwnd,
                    HWND_NOTOPMOST,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                );
            }
        }
    }

    pub fn raise_without_activate(hwnd: HWND, wa: RECT, pos: bool) {
        unsafe {
            if pos {
                let _ = SetWindowPos(
                    hwnd,
                    HWND_TOPMOST,
                    wa.left,
                    wa.top,
                    wa.right - wa.left,
                    wa.bottom - wa.top,
                    SWP_NOACTIVATE | SWP_SHOWWINDOW,
                );
            } else {
                let _ = SetWindowPos(
                    hwnd,
                    HWND_TOPMOST,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOZORDER,
                );
            }
        }
    }

    fn window_text(hwnd: HWND) -> String {
        unsafe {
            let len = GetWindowTextLengthW(hwnd);
            if len <= 0 || len > 300 {
                return String::new();
            }
            let mut buf = vec![0u16; (len + 1) as usize];
            let n = GetWindowTextW(hwnd, &mut buf);
            if n <= 0 {
                return String::new();
            }
            String::from_utf16_lossy(&buf[..n as usize])
        }
    }

    fn class_name(hwnd: HWND) -> String {
        unsafe {
            let mut buf = [0u16; 128];
            let n = GetClassNameW(hwnd, &mut buf);
            if n <= 0 {
                return String::new();
            }
            String::from_utf16_lossy(&buf[..n as usize])
        }
    }

    fn is_own_process(hwnd: HWND) -> bool {
        unsafe {
            let mut pid = 0u32;
            let _ = GetWindowThreadProcessId(hwnd, Some(&mut pid as *mut u32));
            pid == std::process::id()
        }
    }

    fn is_shell(hwnd: HWND, class: &str) -> bool {
        let _ = hwnd;
        matches!(
            class,
            "Progman" | "WorkerW" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd" | "Windows.UI.Core.CoreWindow"
        )
    }

    /// 前台是覆盖率 ≥60% 的截图工具，或真正盖满整屏（含任务栏）的全屏应用 → 桌宠退让。
    /// 普通最大化窗口只铺满工作区、不盖任务栏，不能当成全屏应用，否则桌宠几乎永远点不到。
    pub fn foreground_yields(stage: HWND) -> bool {
        unsafe {
            let fg = GetForegroundWindow();
            if fg.0.is_null() || fg == stage || is_own_process(fg) {
                return false;
            }
            let class = class_name(fg);
            if is_shell(fg, &class) {
                return false;
            }
            let mut rect = RECT::default();
            if GetWindowRect(fg, &mut rect).is_err() {
                return false;
            }
            let sw_i = GetSystemMetrics(SM_CXSCREEN);
            let sh_i = GetSystemMetrics(SM_CYSCREEN);
            let w = (rect.right - rect.left).max(0) as f64;
            let h = (rect.bottom - rect.top).max(0) as f64;
            let sw = sw_i.max(1) as f64;
            let sh = sh_i.max(1) as f64;
            let coverage = (w * h) / (sw * sh);
            let title = window_text(fg).to_lowercase();
            let class_l = class.to_lowercase();
            let hay = format!("{title} {class_l}");
            // 只认真正的截图 / 截屏浮层，不再把微信、QQ 等聊天主窗口算进来：
            // 英文版微信大窗口会被误判成截图工具而让桌宠整体退让，表现为怎么点桌宠都没反应。
            let capture = [
                "snipaste",
                "pixpin",
                "snippingtool",
                "screensketch",
                "screenclippinghost",
                "screenclip",
                "screenshot",
                "截图",
            ]
            .iter()
            .any(|k| hay.contains(k));
            if capture && coverage >= 0.6 {
                return true;
            }
            // 无边框全屏应用 / 全屏游戏 / 全屏视频：四边都覆盖整屏边界（任务栏也被盖住）。
            // 仅最大化到工作区的窗口底边停在任务栏之上，不算全屏。
            rect.left <= 0 && rect.top <= 0 && rect.right >= sw_i && rect.bottom >= sh_i
        }
    }

    /// 查找豆包工作窗口（可见、足够大、标题含“豆包”），返回物理像素 [left, top, right, bottom]。
    pub fn doubao_rect() -> Option<[i32; 4]> {
        struct Ctx {
            best: Option<[i32; 4]>,
            best_area: i64,
        }
        unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: windows::Win32::Foundation::LPARAM) -> windows::Win32::Foundation::BOOL {
            let ctx = &mut *(lparam.0 as *mut Ctx);
            if !IsWindowVisible(hwnd).as_bool() || IsIconic(hwnd).as_bool() || is_own_process(hwnd) {
                return windows::Win32::Foundation::BOOL(1);
            }
            let mut rect = RECT::default();
            if GetWindowRect(hwnd, &mut rect).is_err() {
                return windows::Win32::Foundation::BOOL(1);
            }
            let w = rect.right - rect.left;
            let h = rect.bottom - rect.top;
            if w < 260 || h < 160 {
                return windows::Win32::Foundation::BOOL(1);
            }
            let title = window_text(hwnd);
            if !title.contains("豆包") || title.contains("dounai") {
                return windows::Win32::Foundation::BOOL(1);
            }
            let area = (w as i64) * (h as i64);
            if area > ctx.best_area {
                ctx.best_area = area;
                ctx.best = Some([rect.left, rect.top, rect.right, rect.bottom]);
            }
            windows::Win32::Foundation::BOOL(1)
        }
        let mut ctx = Ctx { best: None, best_area: 0 };
        unsafe {
            let _ = EnumWindows(Some(enum_proc), windows::Win32::Foundation::LPARAM(&mut ctx as *mut Ctx as isize));
        }
        ctx.best
    }
}

/// 初始化舞台窗口扩展样式（隐藏状态下调用，确保首次 show 也不抢焦点、不进入任务栏、纯透明）。
pub fn init_window(app: &AppHandle) {
    #[cfg(target_os = "windows")]
    if let Some(w) = app.get_webview_window("pet_stage") {
        if let Ok(h) = w.hwnd() {
            let hwnd = windows::Win32::Foundation::HWND(h.0);
            let base = win::ex_style(hwnd) | win::EX_LAYERED | win::EX_TRANSPARENT | win::EX_NOACTIVATE | win::EX_TOOLWINDOW | win::EX_TOPMOST;
            win::style_window(hwnd, base);
        }
    }
    #[cfg(not(target_os = "windows"))]
    let _ = app;
}

/// 显示全屏舞台：铺满主屏工作区（任务栏上沿），置顶且不激活。
pub fn present(app: &AppHandle) -> Result<(), String> {
    let w = app
        .get_webview_window("pet_stage")
        .ok_or_else(|| "pet_stage 窗口不存在".to_string())?;
    #[cfg(target_os = "windows")]
    {
        let h = w.hwnd().map_err(|e| format!("pet_stage hwnd: {e}"))?;
        let hwnd = windows::Win32::Foundation::HWND(h.0);
        let wa = win::work_area();
        let mut st = hit().lock().map(|g| *g).unwrap_or_default();
        st.manual_through = app
            .try_state::<crate::AppState>()
            .and_then(|s| s.engine.lock().ok().map(|e| e.settings.pet_click_through))
            .unwrap_or(st.manual_through);
        if let Ok(mut g) = hit().lock() {
            *g = st;
        }
        let wa_r = windows::Win32::Foundation::RECT { left: wa.left, top: wa.top, right: wa.right, bottom: wa.bottom };
        // 先写入无焦点/穿透/置顶样式，再展示并铺满工作区；全程不激活窗口
        win::style_window(
            hwnd,
            win::ex_style(hwnd) | win::EX_LAYERED | win::EX_TRANSPARENT | win::EX_NOACTIVATE | win::EX_TOOLWINDOW | win::EX_TOPMOST,
        );
        let _ = w.show();
        win::raise_without_activate(hwnd, wa_r, true);
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = w.show();
        Ok(())
    }
}

/// 隐藏舞台（切到其它形态或 close_float_widget）。
pub fn hide(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("pet_stage") {
        let _ = w.hide();
    }
    if let Ok(mut s) = hit().lock() {
        s.cx = 0.0;
        s.cy = 0.0;
        s.rx = 0.0;
        s.ry = 0.0;
        s.dragging = false;
        s.lease_started = None;
    }
}

/// 30Hz 舞台守护线程：光标命中租约、点击穿透切换、截图/全屏退让、豆包窗口顶缘与事件广播。
pub fn spawn_monitor(app: AppHandle) {
    #[cfg(target_os = "windows")]
    std::thread::spawn(move || {
        use windows::Win32::Foundation::{HWND, RECT};
        let mut yielded_prev = false;
        let mut last_cursor = (i32::MIN, i32::MIN);
        let mut last_emit = Instant::now();
        let mut last_wa: RECT = RECT::default();
        loop {
            // 60Hz 检查光标，缩短从“移出桌宠”到恢复穿透的延迟，避免吞掉下一个点击
            std::thread::sleep(Duration::from_millis(16));
            let Some(w) = app.get_webview_window("pet_stage") else { continue };
            let Ok(h) = w.hwnd() else { continue };
            let hwnd = HWND(h.0);
            let visible = unsafe { windows::Win32::UI::WindowsAndMessaging::IsWindowVisible(hwnd).as_bool() };
            if !visible {
                yielded_prev = false;
                continue;
            }
            let wa = win::work_area();
            let cur = win::cursor();
            let now = Instant::now();
            let st = hit().lock().map(|g| *g).unwrap_or_default();
            let yielded = win::foreground_yields(hwnd);
            let manual = st.manual_through;
            let inside = !manual && !yielded && cursor_in_hit(&st, cur.x, cur.y);
            // 拖拽租约带心跳（前端主循环 ≤300ms 刷新一次），并同时要求：
            // 1) 心跳够新（900ms 内），防 IPC 丢失 / 窗口卡死；
            // 2) 鼠标主键物理上仍按着，防 pointerup 漏事件后前端心跳无限续约；
            // 3) 单次按下最长 30s，兜底防极端情况。
            let dragging = lease_active(&st, now, win::primary_button_down());
            let want = !manual && !yielded && (inside || dragging);
            let ex = win::ex_style(hwnd);
            let top_bit = ex & win::EX_TOPMOST;
            let base = (ex | win::EX_LAYERED | win::EX_NOACTIVATE | win::EX_TOOLWINDOW) & !win::EX_TOPMOST;
            let want_ex = if want { base & !win::EX_TRANSPARENT } else { base | win::EX_TRANSPARENT };
            if want_ex != (ex & !win::EX_TOPMOST) {
                // 保留置顶位，只切穿透
                win::set_ex_style(hwnd, top_bit | want_ex);
                // SWP_NOZORDER | SWP_NOACTIVATE：保层级不抢焦点
                unsafe {
                    let _ = windows::Win32::UI::WindowsAndMessaging::SetWindowPos(
                        hwnd,
                        windows::Win32::UI::WindowsAndMessaging::HWND_TOPMOST,
                        wa.left,
                        wa.top,
                        wa.right - wa.left,
                        wa.bottom - wa.top,
                        windows::Win32::UI::WindowsAndMessaging::SWP_NOZORDER
                            | windows::Win32::UI::WindowsAndMessaging::SWP_NOACTIVATE,
                    );
                }
            }
            if yielded != yielded_prev {
                yielded_prev = yielded;
                if yielded {
                    win::topmost(hwnd, false);
                    win::set_ex_style(hwnd, (win::ex_style(hwnd) | win::EX_TRANSPARENT) & !win::EX_TOPMOST);
                } else {
                    win::topmost(hwnd, true);
                    win::set_ex_style(hwnd, win::ex_style(hwnd) | win::EX_TOPMOST);
                }
            }
            let moved = last_cursor != (cur.x, cur.y);
            let wa_changed = last_wa != wa;
            let due = moved || wa_changed || now.saturating_duration_since(last_emit) > Duration::from_millis(200);
            if due {
                // 只有真要发事件时才枚举窗口找豆包矩形，避免 60Hz 全量 EnumWindows 空转
                let doubao = win::doubao_rect();
                last_cursor = (cur.x, cur.y);
                last_wa = wa;
                last_emit = now;
                let ev = StageEvent {
                    cursor_x: cur.x,
                    cursor_y: cur.y,
                    work_x: wa.left,
                    work_y: wa.top,
                    work_w: wa.right - wa.left,
                    work_h: wa.bottom - wa.top,
                    doubao,
                    yielded,
                    manual_through: manual,
                    granted: want,
                };
                let _ = app.emit("dounai://pet-stage", ev);
            }
        }
    });
    #[cfg(not(target_os = "windows"))]
    let _ = app;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hit_uses_ellipse_not_circle() {
        let s = HitState { cx: 1000.0, cy: 800.0, rx: 140.0, ry: 176.0, ..Default::default() };
        assert!(cursor_in_hit(&s, 1000, 800));
        assert!(cursor_in_hit(&s, 1130, 800));
        assert!(cursor_in_hit(&s, 1000, 970));
        // 旧命中圆（半径 168）里会误吞的区域，现在必须判为未命中
        assert!(!cursor_in_hit(&s, 1160, 800));
        assert!(!cursor_in_hit(&s, 1000, 980));
        assert!(!cursor_in_hit(&s, 1100, 940));
        // rx/ry=0 表示暂时不需要点击（穿透）
        let z = HitState::default();
        assert!(!cursor_in_hit(&z, 0, 0));
    }

    #[test]
    fn lease_requires_key_down_fresh_heartbeat_and_cap() {
        let now = Instant::now();
        let mut s = HitState { dragging: true, updated_at: Some(now), lease_started: Some(now), ..Default::default() };
        assert!(lease_active(&s, now, true));
        // 前端心跳还在续，但鼠标已抬起 → 必须立刻作废（防止全屏舞台永久挡住点击）
        assert!(!lease_active(&s, now, false));
        // 心跳过期 → 失效
        assert!(!lease_active(&s, now + Duration::from_millis(1200), true));
        // 心跳一直续也绕不过单次按下 30s 硬上限
        let late = now + Duration::from_secs(31);
        s.updated_at = Some(late);
        assert!(!lease_active(&s, late, true));
        // 未处于拖拽状态
        s.dragging = false;
        s.updated_at = Some(now);
        assert!(!lease_active(&s, now, true));
    }
}