//! 窗口几何记忆：面板（480×740 可缩放）与看板（1440×900，首开按工作区自适应）上次宽高、位置与最大化状态。
//! 存储于 `<runtime_dir>/window_geometry.json`；Resized / Moved 事件由 `on_resized` / `on_moved` 自动保存（150ms 节流 + 尾写）。
//! 恢复位置前会校验是否仍落在任一显示器工作区内，外接屏拔掉后自动回退主屏居中。

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Position, Size, WebviewWindow};

pub const PANEL_DEFAULT: (f64, f64) = (480.0, 740.0);
pub const PANEL_MIN: (f64, f64) = (440.0, 600.0);
pub const PANEL_MAX: (f64, f64) = (680.0, 1000.0);
pub const DASH_MIN: (f64, f64) = (1120.0, 720.0);
pub const DASH_MAX_W: f64 = 1600.0;
pub const DASH_MAX_H: f64 = 980.0;
const SAVE_INTERVAL_MS: u64 = 150;

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct Size2 {
    pub w: f64,
    pub h: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct Geom {
    #[serde(default)]
    pub panel: Option<Size2>,
    #[serde(default)]
    pub dashboard: Option<Size2>,
    #[serde(default)]
    pub dashboard_pos: Option<(f64, f64)>,
    #[serde(default)]
    pub dashboard_maximized: bool,
}

fn geom_path(runtime_dir: &Path) -> PathBuf {
    runtime_dir.join("window_geometry.json")
}

pub fn load(runtime_dir: &Path) -> Geom {
    std::fs::read_to_string(geom_path(runtime_dir))
        .ok()
        .and_then(|s| serde_json::from_str::<Geom>(&s).ok())
        .unwrap_or_default()
}

fn write_now(runtime_dir: &Path, g: &Geom) {
    if let Ok(s) = serde_json::to_string(g) {
        // 同目录 .tmp → fsync → rename 覆盖，避免半截 JSON 破坏窗口几何
        let _ = dounai_core::util::atomic_write_str(&geom_path(runtime_dir), &s);
    }
}

static LAST_WRITE_MS: AtomicU64 = AtomicU64::new(0);
/// 进程内几何缓存：所有 on_resized / on_moved 都在内存里读改写同一份状态，磁盘异步落盘，
/// 避免高频拖动时同步读盘读到旧文件、把另一窗口刚写入内存的尺寸覆盖掉。
static CACHE: Mutex<Option<Geom>> = Mutex::new(None);
/// 串行化磁盘写入，保证最后落盘的是最新缓存
static WRITE_LOCK: Mutex<()> = Mutex::new(());
/// 是否已有延迟尾写线程在排队
static FLUSHING: AtomicBool = AtomicBool::new(false);

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// 读几何：优先进程内缓存，仅首次（或缓存尚未初始化）才从磁盘读一次
fn cached(runtime_dir: &Path) -> Geom {
    if let Ok(c) = CACHE.lock() {
        if let Some(g) = c.as_ref() {
            return g.clone();
        }
    }
    let g = load(runtime_dir);
    if let Ok(mut c) = CACHE.lock() {
        if c.is_none() {
            *c = Some(g.clone());
            return g;
        }
        return c.as_ref().cloned().unwrap_or(g);
    }
    g
}

/// 在后台线程把最新缓存写盘（写入串行化，失败静默）
fn write_cached(runtime_dir: &Path) {
    let g = match CACHE.lock().ok().and_then(|c| c.clone()) {
        Some(g) => g,
        None => return,
    };
    if let Ok(_guard) = WRITE_LOCK.lock() {
        write_now(runtime_dir, &g);
        LAST_WRITE_MS.store(now_ms(), Ordering::Relaxed);
    }
}

/// 150ms 节流 + 异步落盘：内存缓存立即更新；节流窗口内的最后一次几何变化由延迟尾写补上，不会丢最终尺寸/位置。
fn save_throttled(runtime_dir: &Path, g: &Geom) {
    if let Ok(mut c) = CACHE.lock() {
        *c = Some(g.clone());
    }
    let now = now_ms();
    let last = LAST_WRITE_MS.load(Ordering::Relaxed);
    let dir = runtime_dir.to_path_buf();
    if now.saturating_sub(last) >= SAVE_INTERVAL_MS {
        LAST_WRITE_MS.store(now, Ordering::Relaxed);
        std::thread::spawn(move || write_cached(&dir));
        return;
    }
    if FLUSHING.swap(true, Ordering::SeqCst) {
        return;
    }
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(SAVE_INTERVAL_MS + 30));
        FLUSHING.store(false, Ordering::SeqCst);
        write_cached(&dir);
    });
}

fn work_area_logical(w: &WebviewWindow) -> (f64, f64, f64, f64) {
    let sf = w.scale_factor().unwrap_or(1.0);
    match w
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| w.primary_monitor().ok().flatten())
    {
        Some(m) => {
            let wa = m.work_area();
            (
                wa.position.x as f64 / sf,
                wa.position.y as f64 / sf,
                wa.size.width as f64 / sf,
                wa.size.height as f64 / sf,
            )
        }
        None => (0.0, 0.0, 1920.0, 1080.0),
    }
}

/// 看板首次打开（无记忆几何）：按主屏工作区取 min(1600, w×0.84) × min(980, h×0.86) 并居中。
pub fn size_dashboard_default(w: &WebviewWindow) {
    let (mx, my, mw, mh) = work_area_logical(w);
    let wl = DASH_MAX_W.min(mw * 0.84).max(DASH_MIN.0.min(mw));
    let hl = DASH_MAX_H.min(mh * 0.86).max(DASH_MIN.1.min(mh));
    let _ = w.set_size(Size::Logical(LogicalSize::new(wl, hl)));
    let x = mx + (mw - wl) / 2.0;
    let y = my + (mh - hl) / 2.0;
    let _ = w.set_position(Position::Logical(LogicalPosition::new(x, y)));
}

/// 校验记忆的看板位置是否与任一显示器工作区有足够重叠（≥120×60 逻辑像素），避免离屏。
fn pos_on_some_work_area(app: &AppHandle, x: f64, y: f64, w: f64, h: f64, sf: f64) -> bool {
    if !(x.is_finite() && y.is_finite() && w.is_finite() && h.is_finite()) || sf <= 0.0 {
        return false;
    }
    let Ok(monitors) = app.available_monitors() else { return false };
    let px = (x * sf).round() as i64;
    let py = (y * sf).round() as i64;
    let pw = (w * sf).round() as i64;
    let ph = (h * sf).round() as i64;
    let need_x = (120.0 * sf) as i64;
    let need_y = (60.0 * sf) as i64;
    for m in monitors {
        let wa = m.work_area();
        let l = wa.position.x as i64;
        let t = wa.position.y as i64;
        let r = l + wa.size.width as i64;
        let b = t + wa.size.height as i64;
        let ox = r.min(px + pw) - l.max(px);
        let oy = b.min(py + ph) - t.max(py);
        if ox >= need_x && oy >= need_y {
            return true;
        }
    }
    false
}

/// 启动时恢复面板 / 看板尺寸与位置（并恢复上次的最大化状态）。
pub fn restore(app: &AppHandle) {
    let Some(state) = app.try_state::<crate::AppState>() else { return };
    let dir = state.runtime_dir.clone();
    let g = cached(&dir);

    if let Some(w) = app.get_webview_window("panel") {
        let (dw, dh) = g
            .panel
            .as_ref()
            .map(|s| (s.w, s.h))
            .unwrap_or(PANEL_DEFAULT);
        let pw = if dw.is_finite() { dw.clamp(PANEL_MIN.0, PANEL_MAX.0) } else { PANEL_DEFAULT.0 };
        let ph = if dh.is_finite() { dh.clamp(PANEL_MIN.1, PANEL_MAX.1) } else { PANEL_DEFAULT.1 };
        let _ = w.set_size(Size::Logical(LogicalSize::new(pw, ph)));
    }

    if let Some(w) = app.get_webview_window("dashboard") {
        let sf = w.scale_factor().unwrap_or(1.0);
        let valid_size = g
            .dashboard
            .as_ref()
            .map(|s| s.w.is_finite() && s.h.is_finite() && s.w >= DASH_MIN.0 && s.h >= DASH_MIN.1 && s.w <= 6000.0 && s.h <= 4000.0)
            .unwrap_or(false);
        if valid_size {
            let s = g.dashboard.as_ref().unwrap().clone();
            let _ = w.set_size(Size::Logical(LogicalSize::new(s.w, s.h)));
            let pos_ok = g
                .dashboard_pos
                .map(|(x, y)| pos_on_some_work_area(app, x, y, s.w, s.h, sf))
                .unwrap_or(false);
            if pos_ok {
                let (x, y) = g.dashboard_pos.unwrap();
                let _ = w.set_position(Position::Logical(LogicalPosition::new(x, y)));
            } else {
                // 记忆位置已不在任何显示器工作区（如外接屏被拔掉）：回退主屏居中
                size_dashboard_default(&w);
            }
        } else {
            size_dashboard_default(&w);
        }
        if g.dashboard_maximized {
            let _ = w.maximize();
        }
    }
}

/// Resized 事件回调：非最大化时保存当前逻辑宽高（看板同时记录位置与最大化标记）。
pub fn on_resized(window: &WebviewWindow) {
    let label = window.label();
    if label != "panel" && label != "dashboard" {
        return;
    }
    let Some(state) = window.app_handle().try_state::<crate::AppState>() else { return };
    let dir = state.runtime_dir.clone();
    let sf = window.scale_factor().unwrap_or(1.0);
    if sf <= 0.0 || window.is_minimized().unwrap_or(false) {
        return;
    }
    let maximized = window.is_maximized().unwrap_or(false);
    let mut g = cached(&dir);

    if label == "panel" {
        if let Ok(sz) = window.outer_size() {
            let w = sz.width as f64 / sf;
            let h = sz.height as f64 / sf;
            if w >= PANEL_MIN.0 - 2.0 && h >= PANEL_MIN.1 - 2.0 && w <= PANEL_MAX.0 + 12.0 && h <= PANEL_MAX.1 + 12.0 {
                let next = Size2 { w: w.round(), h: h.round() };
                let changed = g.panel.as_ref().map(|p| (p.w - next.w).abs() > 0.5 || (p.h - next.h).abs() > 0.5).unwrap_or(true);
                if changed {
                    g.panel = Some(next);
                    save_throttled(&dir, &g);
                }
            }
        }
    } else if maximized {
        if !g.dashboard_maximized {
            g.dashboard_maximized = true;
            save_throttled(&dir, &g);
        }
    } else if let (Ok(sz), Ok(pos)) = (window.outer_size(), window.outer_position()) {
        let w = sz.width as f64 / sf;
        let h = sz.height as f64 / sf;
        if w >= DASH_MIN.0 - 2.0 && h >= DASH_MIN.1 - 2.0 && w <= 6000.0 && h <= 4000.0 {
            let next = Size2 { w: w.round(), h: h.round() };
            let nx = (pos.x as f64 / sf).round();
            let ny = (pos.y as f64 / sf).round();
            let changed = g
                .dashboard
                .as_ref()
                .map(|p| (p.w - next.w).abs() > 0.5 || (p.h - next.h).abs() > 0.5)
                .unwrap_or(true)
                || g.dashboard_pos.map(|(x, y)| (x - nx).abs() > 0.5 || (y - ny).abs() > 0.5).unwrap_or(true)
                || g.dashboard_maximized;
            if changed {
                g.dashboard = Some(next);
                g.dashboard_pos = Some((nx, ny));
                g.dashboard_maximized = false;
                save_throttled(&dir, &g);
            }
        }
    }
}

/// Moved 事件回调：只拖动看板（不改尺寸）时也更新记忆位置；最大化期间不记录位置。
pub fn on_moved(window: &WebviewWindow) {
    if window.label() != "dashboard" {
        return;
    }
    let Some(state) = window.app_handle().try_state::<crate::AppState>() else { return };
    let dir = state.runtime_dir.clone();
    let sf = window.scale_factor().unwrap_or(1.0);
    if sf <= 0.0 || window.is_minimized().unwrap_or(false) {
        return;
    }
    let maximized = window.is_maximized().unwrap_or(false);
    let mut g = cached(&dir);
    if maximized {
        if !g.dashboard_maximized {
            g.dashboard_maximized = true;
            save_throttled(&dir, &g);
        }
        return;
    }
    let Ok(pos) = window.outer_position() else { return };
    let nx = (pos.x as f64 / sf).round();
    let ny = (pos.y as f64 / sf).round();
    if !(nx.is_finite() && ny.is_finite()) {
        return;
    }
    // 尺寸尚未记录时（首次定位）不单独记录位置，避免保存半截状态
    let Some(cur_size) = g.dashboard.clone() else { return };
    if cur_size.w < DASH_MIN.0 || cur_size.h < DASH_MIN.1 {
        return;
    }
    let moved = g.dashboard_pos.map(|(x, y)| (x - nx).abs() > 0.5 || (y - ny).abs() > 0.5).unwrap_or(true);
    let unmax = g.dashboard_maximized;
    if moved || unmax {
        g.dashboard_pos = Some((nx, ny));
        g.dashboard_maximized = false;
        save_throttled(&dir, &g);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn write_now_is_atomic_and_roundtrips() {
        let dir = tempfile::Builder::new().prefix("dounai_geometry_test_").tempdir().unwrap();
        let mut g = Geom::default();
        g.panel = Some(Size2 { w: 480.0, h: 740.0 });
        g.dashboard_pos = Some((12.0, 34.0));
        write_now(dir.path(), &g);
        let loaded = load(dir.path());
        assert_eq!(loaded.panel.unwrap().w, 480.0);
        assert_eq!(loaded.dashboard_pos, Some((12.0, 34.0)));
        // 覆盖写后内容完整，且不残留临时文件
        g.panel = Some(Size2 { w: 560.0, h: 820.0 });
        write_now(dir.path(), &g);
        assert_eq!(load(dir.path()).panel.unwrap().h, 820.0);
        let leftovers: Vec<String> = std::fs::read_dir(dir.path())
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().to_string())
            .filter(|n| n.contains(".tmp-"))
            .collect();
        assert!(leftovers.is_empty(), "unexpected tmp files: {leftovers:?}");
    }
}