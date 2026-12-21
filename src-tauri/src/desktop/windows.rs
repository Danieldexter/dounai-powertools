//! 多窗口形态管理：panel 480×740（可缩放 440–680 × 600–1000，记忆尺寸）/ dashboard 1440×900（首开按工作区自适应，记忆几何与最大化）/ pill 340×52 / pet 150×200 / dock 8×86。
//! `set_window_mode` IPC、托盘菜单、全局热键与 runtime 命令文件共用这里的逻辑。

use crate::AppState;
use tauri::{AppHandle, Manager, Position, WebviewWindow};

pub const FLOATS: [&str; 5] = ["panel", "pill", "pet", "pet_stage", "dock"];

fn show_and_focus(app: &AppHandle, label: &str) {
    if let Some(w) = app.get_webview_window(label) {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
        #[cfg(target_os = "windows")]
        crate::desktop::vibrancy::clip_webview(&w, label);
    }
}

pub fn show_window(app: &AppHandle, label: &str) {
    show_and_focus(app, label);
}

pub fn hide_window(app: &AppHandle, label: &str) {
    if let Some(w) = app.get_webview_window(label) {
        let _ = w.hide();
    }
}

/// 隐藏所有悬浮窗体（面板 / 胶囊 / 桌宠 / 光刃），保留分析台。
pub fn hide_floats(app: &AppHandle) {
    for l in FLOATS {
        if l == "pet_stage" {
            crate::desktop::pet_stage::hide(app);
        } else {
            hide_window(app, l);
        }
    }
}

/// 某个悬浮窗当前是否真的可见（用 Win32 IsWindowVisible：pet_stage 绕过 tao 直接 ShowWindow，tao 的可见标志不同步）。
fn float_is_visible(w: &WebviewWindow) -> bool {
    #[cfg(target_os = "windows")]
    if let Ok(h) = w.hwnd() {
        return unsafe {
            windows::Win32::UI::WindowsAndMessaging::IsWindowVisible(windows::Win32::Foundation::HWND(h.0)).as_bool()
        };
    }
    w.is_visible().unwrap_or(false)
}

/// 当前可见的悬浮窗形态标签（panel / pill / pet / pet_stage / dock）；都不可见返回 None。
pub fn visible_float(app: &AppHandle) -> Option<&'static str> {
    for l in FLOATS {
        if let Some(w) = app.get_webview_window(l) {
            if float_is_visible(&w) {
                return Some(l);
            }
        }
    }
    None
}

/// 重新显示某个悬浮窗但不抢焦点（豆包工作从最小化恢复时，还原之前被收起的悬浮窗）。
pub fn restore_float(app: &AppHandle, label: &str) {
    if label == "pet_stage" {
        let _ = crate::desktop::pet_stage::present(app);
        return;
    }
    let dock_left = app
        .try_state::<AppState>()
        .map(|st| st.engine.lock().map(|e| e.settings.dock_edge == "left").unwrap_or(false))
        .unwrap_or(false);
    if let Some(w) = app.get_webview_window(label) {
        if matches!(label, "panel" | "pill" | "pet" | "dock") {
            position_for_mode(&w, label, dock_left);
        }
        let _ = w.show();
        let _ = w.unminimize();
        #[cfg(target_os = "windows")]
        crate::desktop::vibrancy::clip_webview(&w, label);
    }
}

/// 托盘左键 / 热键：切换主面板显隐。
pub fn toggle_panel(app: &AppHandle) {
    let visible = app
        .get_webview_window("panel")
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false);
    if visible {
        hide_window(app, "panel");
    } else {
        let _ = set_mode(app, "panel");
    }
}

fn monitor_geometry(w: &WebviewWindow) -> Option<(f64, f64, f64, f64, f64)> {
    let m = w
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| w.primary_monitor().ok().flatten())?;
    let p = m.position();
    let s = m.size();
    let sf = w.scale_factor().unwrap_or(1.0);
    Some((p.x as f64, p.y as f64, s.width as f64, s.height as f64, sf))
}

fn move_physical(w: &WebviewWindow, x: f64, y: f64) {
    let _ = w.set_position(Position::Physical(tauri::PhysicalPosition::new(
        x.round() as i32,
        y.round() as i32,
    )));
}

fn position_for_mode(w: &WebviewWindow, mode: &str, dock_left: bool) {
    let Some((mx, my, mw, mh, sf)) = monitor_geometry(w) else {
        return;
    };
    match mode {
        "pill" => {
            // 右上角，距边 24dp
            let x = mx + mw - (340.0 + 24.0) * sf;
            let y = my + 24.0 * sf;
            move_physical(w, x, y);
        }
        "pet" => {
            // 右下角，留出任务栏空间
            let x = mx + mw - (150.0 + 24.0) * sf;
            let y = my + mh - (200.0 + 72.0) * sf;
            move_physical(w, x, y);
        }
        "dock" => {
            // 吸附左 / 右边缘，垂直居中；按窗口实际外框尺寸贴边（Windows 未设 minWidth 时会被抬到 136px）
            let (aw, ah) = w
                .outer_size()
                .map(|s| (s.width as f64, s.height as f64))
                .unwrap_or((8.0 * sf, 86.0 * sf));
            let x = if dock_left { mx } else { mx + mw - aw };
            let y = my + (mh - ah) / 2.0;
            move_physical(w, x, y);
        }
        "panel" => {
            // 主面板：按实际外框尺寸贴屏幕右侧偏上（不遮挡豆包对话输入区），垂直居中
            let (aw, ah) = w
                .outer_size()
                .map(|s| (s.width as f64, s.height as f64))
                .unwrap_or((480.0 * sf, 740.0 * sf));
            let x = mx + mw - aw - 28.0 * sf;
            let y = my + ((mh - ah) / 2.0).max(24.0 * sf);
            move_physical(w, x, y);
        }
        _ => {}
    }
}

/// 切换窗口形态：panel/pet/pill/dock 互斥显示（悬浮挂件）；dashboard 独立显示并可同时存在。
pub fn set_mode(app: &AppHandle, mode0: &str) -> Result<(), String> {
    // Windows 下「桌宠形态」默认进入全屏舞台；pet_corner 保留原来的 150×200 角落小窗。
    let mode = match mode0 {
        "pet" if cfg!(target_os = "windows") => "pet_stage",
        "pet_corner" => "pet",
        other => other,
    };
    match mode {
        "pet_stage" => {
            for l in FLOATS {
                if l != "pet_stage" {
                    hide_window(app, l);
                }
            }
            crate::desktop::pet_stage::present(app)?;
        }
        "dashboard" => {
            let w = app
                .get_webview_window("dashboard")
                .ok_or_else(|| "dashboard 窗口不存在".to_string())?;
            let _ = w.show();
            let _ = w.unminimize();
            let _ = w.set_focus();
            #[cfg(target_os = "windows")]
            crate::desktop::vibrancy::clip_webview(&w, "dashboard");
        }
        "pet" | "pill" | "dock" | "panel" => {
            let dock_left = app
                .try_state::<AppState>()
                .map(|st| {
                    st.engine
                        .lock()
                        .map(|e| e.settings.dock_edge == "left")
                        .unwrap_or(false)
                })
                .unwrap_or(false);
            for l in FLOATS {
                if l != mode {
                    if l == "pet_stage" {
                        crate::desktop::pet_stage::hide(app);
                    } else {
                        hide_window(app, l);
                    }
                }
            }
            if let Some(w) = app.get_webview_window(mode) {
                position_for_mode(&w, mode, dock_left);
                let _ = w.show();
                let _ = w.unminimize();
                if mode == "panel" {
                    let _ = w.set_focus();
                }
                #[cfg(target_os = "windows")]
                crate::desktop::vibrancy::clip_webview(&w, mode);
            } else {
                return Err(format!("{mode} 窗口不存在"));
            }
        }
        other => return Err(format!("未知窗口形态: {other}")),
    }
    Ok(())
}

/// 仅对悬浮窗（面板 / 胶囊 / 桌宠 / 光刃）设置置顶；分析台不受影响。
pub fn set_floats_always_on_top(app: &AppHandle, on: bool) -> Result<(), String> {
    for l in FLOATS {
        if let Some(w) = app.get_webview_window(l) {
            w.set_always_on_top(on).map_err(|e| format!("{l}: {e}"))?;
        }
    }
    Ok(())
}

/// 切换桌宠点击穿透（Alt+Shift+W）：翻转设置并应用到 pet 窗口。
pub fn toggle_pet_click_through(app: &AppHandle) -> Result<bool, String> {
    let next = {
        let state = app.try_state::<AppState>().ok_or_else(|| "无应用状态".to_string())?;
        let mut eng = state.engine.lock().map_err(|_| "引擎锁失败".to_string())?;
        let cur = eng.settings.pet_click_through;
        let next = !cur;
        eng.save_settings(&serde_json::json!({ "pet_click_through": next }))?;
        next
    };
    if let Some(w) = app.get_webview_window("pet") {
        let _ = w.set_ignore_cursor_events(next);
    }
    crate::desktop::pet_stage::set_manual_through(next);
    Ok(next)
}

/// 读取前台「豆包工作 / 豆包」窗口标题并去掉「 - 豆包…」后缀；非 Windows 或未找到返回 None（跟随最近活跃）。
#[cfg(target_os = "windows")]
pub fn foreground_chat_title() -> Option<String> {
    use windows::Win32::Foundation::{BOOL, HWND, LPARAM, RECT};
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindowRect, GetWindowTextLengthW, GetWindowTextW, IsWindowVisible,
    };

    struct Ctx {
        found: Option<String>,
    }

    unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let ctx = &mut *(lparam.0 as *mut Ctx);
        if ctx.found.is_some() {
            return BOOL(0);
        }
        if !IsWindowVisible(hwnd).as_bool() {
            return BOOL(1);
        }
        // 过滤掉托盘/迷你角标之类的小窗口
        let mut rect = RECT::default();
        if GetWindowRect(hwnd, &mut rect).is_err() {
            return BOOL(1);
        }
        let w = rect.right - rect.left;
        let h = rect.bottom - rect.top;
        if w < 260 || h < 160 {
            return BOOL(1);
        }
        let len = GetWindowTextLengthW(hwnd);
        if len <= 0 || len > 200 {
            return BOOL(1);
        }
        let mut buf = vec![0u16; (len + 1) as usize];
        let n = GetWindowTextW(hwnd, &mut buf);
        if n <= 0 {
            return BOOL(1);
        }
        let title = String::from_utf16_lossy(&buf[..n as usize]);
        let t = title.trim();
        if !t.contains("豆包") {
            return BOOL(1);
        }
        // 形如「会话名 - 豆包工作」/「会话名 - 豆包」：按 " - " 取前缀；没有后缀则跳过（可能是首页副标题）
        let name = match t.rsplit_once(" - ") {
            Some((head, tail)) if tail.contains("豆包") => head.trim().to_string(),
            _ => {
                if t == "豆包" || t == "豆包工作" || t == "豆包桌面端" {
                    return BOOL(1);
                }
                return BOOL(1);
            }
        };
        if !name.is_empty() {
            ctx.found = Some(name);
            return BOOL(0);
        }
        BOOL(1)
    }

    let mut ctx = Ctx { found: None };
    unsafe {
        let _ = EnumWindows(Some(enum_proc), LPARAM(&mut ctx as *mut Ctx as isize));
    }
    ctx.found
}

#[cfg(not(target_os = "windows"))]
pub fn foreground_chat_title() -> Option<String> {
    None
}

/// 豆包工作进程（DoubaoWork.exe）的全部 PID；进程快照失败返回 None。
#[cfg(target_os = "windows")]
fn doubao_work_pids() -> Option<Vec<u32>> {
    use windows::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
    };
    unsafe {
        let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else {
            return None;
        };
        if snap == INVALID_HANDLE_VALUE {
            return None;
        }
        let mut pids = Vec::new();
        let mut entry = PROCESSENTRY32W {
            dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        if Process32FirstW(snap, &mut entry).is_ok() {
            loop {
                let len = entry.szExeFile.iter().position(|&c| c == 0).unwrap_or(entry.szExeFile.len());
                let name = String::from_utf16_lossy(&entry.szExeFile[..len]);
                if name.eq_ignore_ascii_case("DoubaoWork.exe") {
                    pids.push(entry.th32ProcessID);
                }
                if Process32NextW(snap, &mut entry).is_err() {
                    break;
                }
            }
        }
        let _ = CloseHandle(snap);
        Some(pids)
    }
}

/// 是否检测到豆包工作正在运行（进程名 `DoubaoWork.exe`）。
/// 用 Toolhelp 进程快照枚举，单次开销极小，供后台线程 2 秒一次的轻量轮询；
/// 快照失败时保守返回 true，避免误隐藏 / 误退出。
#[cfg(target_os = "windows")]
pub fn doubao_work_running() -> bool {
    match doubao_work_pids() {
        Some(pids) => !pids.is_empty(),
        None => true,
    }
}

#[cfg(not(target_os = "windows"))]
pub fn doubao_work_running() -> bool {
    true
}

/// 豆包工作是否处于「最小化 / 收起到托盘」状态：进程在运行，但没有任何一个可见且未最小化的豆包主窗
///（所有标题含「豆包」的 DoubaoWork 主窗都最小化了，或窗口被收起到托盘）。
/// 供「随豆包工作启动」联动：最小化时把悬浮窗一并收起至托盘，恢复窗口时重新显示。
#[cfg(target_os = "windows")]
pub fn doubao_work_minimized() -> bool {
    use windows::Win32::Foundation::{BOOL, HWND, LPARAM};
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindowLongPtrW, GetWindowTextLengthW, GetWindowTextW, GetWindowThreadProcessId, IsIconic,
        IsWindowVisible, GWL_EXSTYLE,
    };
    const EX_TOOLWINDOW: u32 = 0x0000_0080;
    let Some(pids) = doubao_work_pids() else { return false };
    if pids.is_empty() {
        return false;
    }
    struct Ctx {
        pids: Vec<u32>,
        total: u32,
        minimized: u32,
    }
    unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let ctx = &mut *(lparam.0 as *mut Ctx);
        let mut pid = 0u32;
        let _ = GetWindowThreadProcessId(hwnd, Some(&mut pid as *mut u32));
        if !ctx.pids.contains(&pid) {
            return BOOL(1);
        }
        if !IsWindowVisible(hwnd).as_bool() {
            return BOOL(1);
        }
        let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32;
        if ex & EX_TOOLWINDOW != 0 {
            return BOOL(1);
        }
        let len = GetWindowTextLengthW(hwnd);
        if len <= 0 || len > 300 {
            return BOOL(1);
        }
        let mut buf = vec![0u16; (len + 1) as usize];
        let n = GetWindowTextW(hwnd, &mut buf);
        if n <= 0 {
            return BOOL(1);
        }
        let title = String::from_utf16_lossy(&buf[..n as usize]);
        let t = title.trim();
        if !t.contains("豆包") || t.contains("dounai") {
            return BOOL(1);
        }
        ctx.total += 1;
        if IsIconic(hwnd).as_bool() {
            ctx.minimized += 1;
        }
        BOOL(1)
    }
    let mut ctx = Ctx { pids, total: 0, minimized: 0 };
    unsafe {
        let _ = EnumWindows(Some(enum_proc), LPARAM(&mut ctx as *mut Ctx as isize));
    }
    ctx.minimized == ctx.total
}

#[cfg(not(target_os = "windows"))]
pub fn doubao_work_minimized() -> bool {
    false
}