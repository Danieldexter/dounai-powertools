//! 全工作区透明桌宠舞台（Windows）：无边框、无焦点、默认全穿透的顶层全屏窗口。
//!
//! 前端在 `#/pet-stage` 里跑 60fps 物理与行为引擎，只上报豆奶当前命中圆 `[cx, cy, r]`（物理像素）；
//! 本模块以 30Hz 在 Rust 侧读全局光标：
//! - 光标进入命中圆（或前端正在拖拽）→ 去掉 `WS_EX_TRANSPARENT` 获得点击，`SWP_NOZORDER | SWP_NOACTIVATE` 保持置顶与不抢焦点；
//! - 光标离开 120ms 后立即恢复 `WS_EX_TRANSPARENT` 全穿透；
//! - 前台是截图工具（微信 / QQ / Snipaste / PixPin / 系统截图）覆盖率 ≥60% 或全屏应用时退让 `HWND_NOTOPMOST` 并强制穿透；
//! - 读取豆包窗口矩形作为「停靠豆包顶栏」的栖息边缘，并向前端广播 `dounai://pet-stage`。

use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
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

/// 因为前台全屏应用 / 截图工具而把舞台真正隐藏（SW_HIDE）时为 true。
/// 监控线程在「退让中」仍保持轮询，离开全屏后据此恢复显示；`present()` / `hide()` 会清掉该标记。
static YIELD_HIDDEN: AtomicBool = AtomicBool::new(false);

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
    use windows::Win32::Foundation::{COLORREF, HWND, POINT, RECT};
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON, VK_RBUTTON};
    use windows::Win32::UI::WindowsAndMessaging::{LWA_ALPHA, *};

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

    /// 修复 WS_EX_LAYERED 窗口的命中测试：从未调用过 SetLayeredWindowAttributes / UpdateLayeredWindow 的
    /// 分层窗口，系统会把分层表面当全透明（alpha=0）处理——即便清掉了 WS_EX_TRANSPARENT，鼠标点击也
    /// 会整窗穿透到下层窗口（页面收不到任何 pointerdown/move，表现就是“桌宠不能点击、不能拖动”）。
    /// 显式设置 LWA_ALPHA=255 后命中测试按窗口矩形生效；视觉透明仍由 WebView2 透明背景 + DWM 提供。
    pub fn enable_hit_test(hwnd: HWND) {
        unsafe {
            let _ = SetLayeredWindowAttributes(hwnd, COLORREF(0), 255, LWA_ALPHA);
        }
    }

    /// 立即隐藏舞台（SW_HIDE）。全屏应用 / 截图工具在前台时退让用：
    /// 只取消置顶（HWND_NOTOPMOST）仍排在所有非置顶窗口之上，盖不住浏览器 F11 这类本身不置顶的全屏窗口，
    /// 必须真正藏起来；离开全屏后再由 `reveal` 重建置顶与显示。
    pub fn hide_now(hwnd: HWND) {
        unsafe {
            let _ = ShowWindow(hwnd, SW_HIDE);
        }
    }

    /// 全屏 / 截图结束后的恢复显示：重写无焦点 / 穿透 / 置顶扩展样式并铺满工作区（SWP_SHOWWINDOW 不激活）。
    pub fn reveal(hwnd: HWND, wa: RECT, topmost: bool) {
        let mut ex = ex_style(hwnd) | EX_LAYERED | EX_TRANSPARENT | EX_NOACTIVATE | EX_TOOLWINDOW;
        ex = if topmost { ex | EX_TOPMOST } else { ex & !EX_TOPMOST };
        set_ex_style(hwnd, ex);
        place_and_show(hwnd, wa, topmost);
    }

    /// 一步到位：设置位置/尺寸铺满工作区并显示（SWP_SHOWWINDOW），全程不激活、不抢焦点。
    /// `topmost` 尊重设置：关闭「始终置顶」时不再强行写入 EX_TOPMOST / HWND_TOPMOST。
    pub fn place_and_show(hwnd: HWND, wa: RECT, topmost: bool) {
        unsafe {
            let after = if topmost { HWND_TOPMOST } else { HWND_TOP };
            let _ = SetWindowPos(
                hwnd,
                after,
                wa.left,
                wa.top,
                wa.right - wa.left,
                wa.bottom - wa.top,
                SWP_NOACTIVATE | SWP_SHOWWINDOW,
            );
        }
    }

    /// 仅同步位置/尺寸（保持现有 Z 序与激活状态）：用于工作区变化（任务栏自动隐藏 / 分辨率切换）。
    pub fn resize_to_work_area(hwnd: HWND, wa: RECT) {
        unsafe {
            let _ = SetWindowPos(
                hwnd,
                HWND::default(),
                wa.left,
                wa.top,
                wa.right - wa.left,
                wa.bottom - wa.top,
                SWP_NOZORDER | SWP_NOACTIVATE,
            );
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
/// 是否置顶尊重 `settings.always_on_top`（默认开启）。
pub fn init_window(app: &AppHandle) {
    #[cfg(target_os = "windows")]
    if let Some(w) = app.get_webview_window("pet_stage") {
        if let Ok(h) = w.hwnd() {
            let hwnd = windows::Win32::Foundation::HWND(h.0);
            let topmost = app
                .try_state::<crate::AppState>()
                .and_then(|s| s.engine.lock().ok().map(|e| e.settings.always_on_top))
                .unwrap_or(true);
            let mut base = (win::ex_style(hwnd) | win::EX_LAYERED | win::EX_TRANSPARENT | win::EX_NOACTIVATE | win::EX_TOOLWINDOW) & !win::EX_TOPMOST;
            if topmost {
                base |= win::EX_TOPMOST;
            }
            win::style_window(hwnd, base);
            win::enable_hit_test(hwnd);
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
        // 读取「始终置顶」设置：关闭时不再强行写回 EX_TOPMOST / HWND_TOPMOST
        let topmost = app
            .try_state::<crate::AppState>()
            .and_then(|s| s.engine.lock().ok().map(|e| e.settings.always_on_top))
            .unwrap_or(true);
        // 先写入无焦点/穿透扩展样式，再用 SWP_SHOWWINDOW 一步铺满工作区并显示，避免 tauri.conf 的 800×600 闪一帧
        let mut ex = win::ex_style(hwnd) | win::EX_LAYERED | win::EX_TRANSPARENT | win::EX_NOACTIVATE | win::EX_TOOLWINDOW;
        ex = if topmost { ex | win::EX_TOPMOST } else { ex & !win::EX_TOPMOST };
        win::style_window(hwnd, ex);
        win::enable_hit_test(hwnd);
        win::place_and_show(hwnd, wa_r, topmost);
        YIELD_HIDDEN.store(false, Ordering::SeqCst);
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = w.show();
        Ok(())
    }
}

/// 隐藏舞台（切到其它形态或 close_float_widget）。
/// 注意：present() 用原始 SetWindowPos(SWP_SHOWWINDOW) 显示（为了不激活/不抢焦点），tao 内部的
/// VISIBLE 标志仍是 false，`w.hide()` 会因“标志没变化”被 tao 直接跳过（无操作），导致全屏置顶的
/// 舞台在被切走/右击回面板后永远残留可见。所以这里额外直接 ShowWindow(SW_HIDE)。
pub fn hide(app: &AppHandle) {
    // 主动隐藏（切走形态 / 收起至托盘）时取消「全屏退让」标记，避免监控线程之后误把舞台重新显示出来
    YIELD_HIDDEN.store(false, Ordering::SeqCst);
    if let Some(w) = app.get_webview_window("pet_stage") {
        #[cfg(target_os = "windows")]
        if let Ok(h) = w.hwnd() {
            unsafe {
                let _ = windows::Win32::UI::WindowsAndMessaging::ShowWindow(
                    windows::Win32::Foundation::HWND(h.0),
                    windows::Win32::UI::WindowsAndMessaging::SW_HIDE,
                );
            }
        }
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
        let mut granted_prev = false;
        let mut manual_prev = false;
        let mut last_cursor = (i32::MIN, i32::MIN);
        let mut last_emit = Instant::now() - Duration::from_secs(1);
        let mut last_wa: RECT = RECT::default();
        // 豆包窗口矩形独立节流缓存：纯鼠标移动不再触发 60Hz 全量 EnumWindows
        let mut last_doubao: Option<[i32; 4]> = None;
        let mut last_doubao_at: Option<Instant> = None;
        // 「始终置顶」设置缓存（每秒刷新一次，避免 60Hz 主循环频繁加锁）
        let mut topmost_cfg = true;
        let mut topmost_at = Instant::now() - Duration::from_secs(5);
        loop {
            // 60Hz 检查光标，缩短从“移出桌宠”到恢复穿透的延迟，避免吞掉下一个点击
            std::thread::sleep(Duration::from_millis(16));
            let Some(w) = app.get_webview_window("pet_stage") else { continue };
            let Ok(h) = w.hwnd() else { continue };
            let hwnd = HWND(h.0);
            let hidden_by_yield = YIELD_HIDDEN.load(Ordering::SeqCst);
            let visible = unsafe { windows::Win32::UI::WindowsAndMessaging::IsWindowVisible(hwnd).as_bool() };
            if !visible && !hidden_by_yield {
                granted_prev = false;
                manual_prev = false;
                continue;
            }
            let wa = win::work_area();
            let cur = win::cursor();
            let now = Instant::now();
            if now.saturating_duration_since(topmost_at) >= Duration::from_secs(1) {
                topmost_at = now;
                topmost_cfg = app
                    .try_state::<crate::AppState>()
                    .and_then(|s| s.engine.lock().ok().map(|e| e.settings.always_on_top))
                    .unwrap_or(topmost_cfg);
            }
            // 全屏退让中（舞台被 SW_HIDE 真隐藏）：前台仍是全屏 / 截图工具就继续藏着；
            // 离开全屏后重建扩展样式与置顶并重新铺满工作区（不激活、不抢焦点）。
            let mut restored = false;
            if hidden_by_yield {
                if win::foreground_yields(hwnd) {
                    continue;
                }
                YIELD_HIDDEN.store(false, Ordering::SeqCst);
                win::reveal(hwnd, wa, topmost_cfg);
                granted_prev = false;
                manual_prev = false;
                restored = true;
            }
            let st = hit().lock().map(|g| *g).unwrap_or_default();
            let yielded = win::foreground_yields(hwnd);
            if yielded {
                // 前台是真正盖满整屏的全屏应用 / 截图工具：真正隐藏舞台（SW_HIDE）。
                // 旧做法只 SetWindowPos(HWND_NOTOPMOST) 取消置顶——按 Win32 语义仍排在所有非置顶窗口之上，
                // 浏览器 F11 这类本身不置顶的全屏窗口仍会被桌宠盖住；这里改为彻底藏起来，离开全屏再恢复。
                if let Ok(mut s) = hit().lock() {
                    s.dragging = false;
                    s.lease_started = None;
                }
                YIELD_HIDDEN.store(true, Ordering::SeqCst);
                win::hide_now(hwnd);
                granted_prev = false;
                manual_prev = st.manual_through;
                last_cursor = (cur.x, cur.y);
                last_emit = now;
                last_wa = wa;
                let ev = StageEvent {
                    cursor_x: cur.x,
                    cursor_y: cur.y,
                    work_x: wa.left,
                    work_y: wa.top,
                    work_w: wa.right - wa.left,
                    work_h: wa.bottom - wa.top,
                    doubao: last_doubao,
                    yielded: true,
                    manual_through: st.manual_through,
                    granted: false,
                };
                let _ = app.emit_to("pet_stage", "dounai://pet-stage", ev);
                continue;
            }
            let manual = st.manual_through;
            let inside = !manual && cursor_in_hit(&st, cur.x, cur.y);
            // 拖拽租约带心跳（前端主循环 ≤300ms 刷新一次），并同时要求：
            // 1) 心跳够新（900ms 内），防 IPC 丢失 / 窗口卡死；
            // 2) 鼠标主键物理上仍按着，防 pointerup 漏事件后前端心跳无限续约；
            // 3) 单次按下最长 30s，兜底防极端情况。
            let dragging = lease_active(&st, now, win::primary_button_down());
            let want = !manual && (inside || dragging);
            let ex = win::ex_style(hwnd);
            let top_bit = if topmost_cfg { ex & win::EX_TOPMOST } else { 0 };
            let base = (ex | win::EX_LAYERED | win::EX_NOACTIVATE | win::EX_TOOLWINDOW) & !win::EX_TOPMOST;
            let want_ex = if want { base & !win::EX_TRANSPARENT } else { base | win::EX_TRANSPARENT };
            let wa_changed = last_wa != wa;
            if want_ex != (ex & !win::EX_TOPMOST) {
                // 保留置顶位（仅在设置开启时），只切穿透
                win::set_ex_style(hwnd, top_bit | want_ex);
                unsafe {
                    let _ = windows::Win32::UI::WindowsAndMessaging::SetWindowPos(
                        hwnd,
                        HWND::default(),
                        wa.left,
                        wa.top,
                        wa.right - wa.left,
                        wa.bottom - wa.top,
                        windows::Win32::UI::WindowsAndMessaging::SWP_NOZORDER
                            | windows::Win32::UI::WindowsAndMessaging::SWP_NOACTIVATE,
                    );
                }
            }
            // 工作区变化（任务栏自动隐藏 / 切换分辨率）：即使 want_ex 未变也要重新铺满舞台
            if wa_changed {
                win::resize_to_work_area(hwnd, wa);
            }
            let moved = last_cursor != (cur.x, cur.y);
            let state_changed = want != granted_prev || manual != manual_prev;
            let periodic = now.saturating_duration_since(last_emit) > Duration::from_millis(200);
            // 纯光标移动限 30Hz；状态切换（granted / yielded / manual / 工作区变化 / 全屏恢复）即时投递
            let cursor_due = moved && now.saturating_duration_since(last_emit) >= Duration::from_millis(33);
            if state_changed || restored || wa_changed || periodic || cursor_due {
                // 豆包窗口矩形 400ms 独立节流：远离豆包窗口时不空转 EnumWindows
                let doubao = if last_doubao_at
                    .map(|t| now.saturating_duration_since(t) >= Duration::from_millis(400))
                    .unwrap_or(true)
                {
                    last_doubao = win::doubao_rect();
                    last_doubao_at = Some(now);
                    last_doubao
                } else {
                    last_doubao
                };
                last_cursor = (cur.x, cur.y);
                last_wa = wa;
                last_emit = now;
                granted_prev = want;
                manual_prev = manual;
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
                // 定向投递给 pet_stage，不再广播给全部 WebView（含隐藏窗口）
                let _ = app.emit_to("pet_stage", "dounai://pet-stage", ev);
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