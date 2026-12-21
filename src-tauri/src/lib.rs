//! dounai Powertools v2 — Tauri v2 桌面壳入口。
//!
//! 负责：单实例、托盘、多窗口形态（panel / dashboard / pill / pet / dock）、动态材质（Windows Acrylic / macOS Vibrancy）、
//! 文件监听 + 后台定时快照推送、全局热键、runtime 命令消费，以及 `commands` 中的 IPC 命令。
//! 业务逻辑全部在 `dounai-core` 中（纯 Rust、可独立测试）。

pub mod commands;
pub mod desktop;

use dounai_core::engine::CoreEngine;
use dounai_core::paths::AppPaths;
use dounai_core::runtime;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};
use tauri::Manager;

/// 全局应用状态：所有 IPC 命令、托盘、热键、后台线程共享同一个 CoreEngine。
pub struct AppState {
    pub engine: Arc<Mutex<CoreEngine>>,
    pub runtime_dir: PathBuf,
    pub dirty: Arc<AtomicBool>,
    /// 退出标志：通知后台 tick 线程停止
    pub shutdown: Arc<AtomicBool>,
    /// 文件监听 watcher（必须保活；进程退出时随状态释放）
    pub watcher: Mutex<Option<notify::RecommendedWatcher>>,
}

/// 设置里切换开机自启时调用 autostart 插件（失败仅记录日志，不影响保存设置）。
pub fn apply_autostart(app: &tauri::AppHandle, enable: bool) {
    use tauri_plugin_autostart::ManagerExt;
    let launcher = app.autolaunch();
    let res = if enable {
        launcher.enable()
    } else {
        launcher.disable()
    };
    if let Err(e) = res {
        eprintln!("[autostart] 切换开机自启失败: {e}");
    }
}

pub fn run() -> Result<(), String> {
    let paths = AppPaths::discover();
    if let Err(e) = paths.ensure_dirs() {
        eprintln!("[paths] 创建数据目录失败: {e}");
    }
    let runtime_dir = paths.runtime_dir.clone();
    let sessions_dir = paths.sessions_dir.clone();
    let chat_idb_dir = paths.chat_idb_dir.clone();
    let prefs_file = paths.prefs_file.clone();

    let engine = CoreEngine::open(paths)?;
    let engine = Arc::new(Mutex::new(engine));
    let dirty = Arc::new(AtomicBool::new(false));
    let shutdown = Arc::new(AtomicBool::new(false));

    let app = tauri::Builder::default()
        // 单实例：二次启动时唤起已有实例的主面板
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            let _ = desktop::windows::set_mode(app, "panel");
        }))
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .manage(AppState {
            engine: engine.clone(),
            runtime_dir: runtime_dir.clone(),
            dirty: dirty.clone(),
            shutdown: shutdown.clone(),
            watcher: Mutex::new(None),
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_snapshot,
            commands::refresh_snapshot,
            commands::get_agent_detail,
            commands::search_history,
            commands::get_subagents,
            commands::get_context_audit,
            commands::simulate_model_costs,
            commands::simulate_model_costs_scoped,
            commands::export_session_markdown,
            commands::export_config_bundle,
            commands::import_config_bundle,
            commands::export_report,
            commands::save_settings,
            commands::save_pricing,
            commands::prune_history,
            commands::run_history_maintenance,
            commands::set_window_mode,
            commands::set_always_on_top,
            commands::pet_stage_hitbox,
            commands::save_battle_card,
        ])
        .setup(move |app| {
            let handle = app.handle().clone();
            runtime::write_pid(&runtime_dir);
            // 托盘
            if let Err(e) = desktop::tray::setup(&handle) {
                eprintln!("[tray] 初始化失败: {e}");
            }
            // 监听本机豆包数据文件（会话目录 / chat_idb / Preferences）
            let watcher = desktop::watcher::start(vec![sessions_dir, chat_idb_dir, prefs_file], dirty.clone());
            if let Some(state) = handle.try_state::<AppState>() {
                if let Ok(mut slot) = state.watcher.lock() {
                    *slot = watcher;
                }
            }
            // 全局热键（从设置读取 hotkey_panel / hotkey_pet_click_through）
            desktop::hotkeys::register(&handle);
            // 启动即按已保存设置恢复材质 / 置顶 / 桌宠点击穿透（不等首轮快照）
            let (theme, acrylic, always_on_top, pet_click_through, follow_doubao_start) = handle
                .try_state::<AppState>()
                .and_then(|st| {
                    st.engine.lock().ok().map(|e| {
                        (
                            e.settings.theme.clone(),
                            e.settings.acrylic,
                            e.settings.always_on_top,
                            e.settings.pet_click_through,
                            e.settings.follow_doubao_start,
                        )
                    })
                })
                .unwrap_or_else(|| ("warm".to_string(), true, true, false, false));
            desktop::vibrancy::apply_theme(&handle, &theme, acrylic);
            desktop::pet_stage::set_manual_through(pet_click_through);
            if let Some(w) = handle.get_webview_window("pet") {
                let _ = w.set_ignore_cursor_events(pet_click_through);
            }
            if !always_on_top {
                let _ = desktop::windows::set_floats_always_on_top(&handle, false);
            }
            // 恢复上次窗口几何（面板 480×740 记忆尺寸 / 看板自适应工作区与最大化状态）
            desktop::geometry::restore(&handle);
            // 全屏桌宠舞台：先写入无焦点/穿透/工具窗扩展样式，再启动 30Hz 光标命中租约线程
            desktop::pet_stage::init_window(&handle);
            desktop::pet_stage::spawn_monitor(handle.clone());
            // 主面板贴屏幕右侧偏上（不遮挡豆包对话输入区）；开启「随豆包工作启动」且豆包工作尚未运行时先留在托盘待命
            if !follow_doubao_start || desktop::windows::doubao_work_running() {
                let _ = desktop::windows::set_mode(&handle, "panel");
            }
            // 后台线程：runtime 命令、监听脏标记、定时刷新快照并 emit dounai://snapshot
            desktop::spawn_background(handle.clone());
            // 启动时异步检查 WebView2 纯缓存目录大小（>150MB 才清理，不阻塞启动、不触碰登录态）
            if let Some(webview_root) = desktop::webview_cache::default_webview_dir() {
                if webview_root.is_dir() {
                    desktop::webview_cache::maybe_clean_on_startup(
                        webview_root,
                        desktop::webview_cache::DEFAULT_THRESHOLD_BYTES,
                    );
                }
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            // 调整窗口大小时同步圆角区域（最大化时清除 20px 圆角裁切以免四角透出桌面）；并记忆面板 / 看板宽高与最大化状态
            if let tauri::WindowEvent::Resized(_) = event {
                #[cfg(target_os = "windows")]
                {
                    if window.is_maximized().unwrap_or(false) {
                        if let Ok(h) = window.hwnd() {
                            desktop::vibrancy::clear_window_region(h.0);
                        }
                    } else if let Some(radius) = desktop::vibrancy::corner_radius(window.label()) {
                        if let (Ok(h), Ok(sz), Ok(sf)) = (window.hwnd(), window.outer_size(), window.scale_factor()) {
                            desktop::vibrancy::clip_window_region(h.0, sz.width, sz.height, radius, sf);
                        }
                    }
                }
                if let Some(w) = window.app_handle().get_webview_window(window.label()) {
                    desktop::geometry::on_resized(&w);
                }
            }
            // 缩放比例变化（跨显示器拖动 / 系统缩放修改）：重新按新 DPI 生成圆角区域
            if let tauri::WindowEvent::ScaleFactorChanged { .. } = event {
                #[cfg(target_os = "windows")]
                if let Some(radius) = desktop::vibrancy::corner_radius(window.label()) {
                    if let (Ok(h), Ok(sz), Ok(sf)) = (window.hwnd(), window.outer_size(), window.scale_factor()) {
                        desktop::vibrancy::clip_window_region(h.0, sz.width, sz.height, radius, sf);
                    }
                }
            }
            // 纯移动不改变尺寸：不再重复重建 GDI region / SetWindowRgn 触发整窗重绘，只记录位置
            if let tauri::WindowEvent::Moved(_) = event {
                if let Some(w) = window.app_handle().get_webview_window(window.label()) {
                    desktop::geometry::on_moved(&w);
                }
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                // 关闭窗口仅隐藏（托盘常驻）；退出请用托盘菜单
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .build(tauri::generate_context!())
        .map_err(|e| format!("构建 Tauri 应用失败: {e}"))?;

    app.run(move |app_handle, event| {
        if let tauri::RunEvent::Exit = event {
            // 兜底：无论从哪个路径退出，都完成 engine shutdown（幂等、有界等待）+ WAL 清理
            desktop::shutdown_engine(app_handle);
            if let Some(state) = app_handle.try_state::<AppState>() {
                runtime::clear_pid(&state.runtime_dir);
            }
        }
    });

    // 事件循环结束、WebView2 进程退出后清理纯缓存目录（不触碰 Local Storage / Network / Cookies 等登录态）
    if let Some(webview_root) = desktop::webview_cache::default_webview_dir() {
        if webview_root.is_dir() {
            desktop::webview_cache::clean_on_exit(&webview_root);
        }
    }

    Ok(())
}