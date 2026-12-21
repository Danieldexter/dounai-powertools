//! Tauri IPC 命令：与前端 `src/lib/api.ts` 的 invoke 名称 / 参数一一对应。
//! 所有命令共享 `Arc<Mutex<CoreEngine>>`；刷新事件通过 `dounai://snapshot` 推送。

use crate::desktop::windows;
use crate::AppState;
use dounai_core::engine::RefreshOpts;
use dounai_core::storage::history::{MaintenanceReport, PruneStats};
use dounai_core::types::*;
use serde::Deserialize;
use std::collections::BTreeMap;
use tauri::{AppHandle, Emitter, Manager, State};

/// 前端 `getSnapshot({ force, chatTitle })` 传入的可选参数（camelCase 兼容）。
#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct RefreshOptsDto {
    #[serde(alias = "chatTitle")]
    pub chat_title: Option<String>,
    pub force: bool,
    pub now: Option<f64>,
}

impl RefreshOptsDto {
    fn into_opts(self) -> RefreshOpts {
        RefreshOpts {
            chat_title: self.chat_title,
            force: self.force,
            now: self.now,
        }
    }
}

fn lock_err<T>(r: Result<T, std::sync::PoisonError<T>>) -> Result<T, String> {
    r.map_err(|_| "核心引擎状态锁异常，请重试".to_string())
}

// ---------------------------------------------------------------------------
// 快照与查询
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn get_snapshot(
    state: State<'_, AppState>,
    opts: Option<RefreshOptsDto>,
) -> Result<SnapshotPayload, String> {
    let o = opts.unwrap_or_default().into_opts();
    let mut eng = lock_err(state.engine.lock())?;
    Ok(eng.refresh(o))
}

#[tauri::command]
pub async fn refresh_snapshot(
    state: State<'_, AppState>,
    chat_title: Option<String>,
) -> Result<SnapshotPayload, String> {
    let mut eng = lock_err(state.engine.lock())?;
    Ok(eng.refresh(RefreshOpts {
        chat_title,
        force: true,
        now: None,
    }))
}

#[tauri::command]
pub async fn get_agent_detail(
    state: State<'_, AppState>,
    session_id: String,
    agent_id: Option<String>,
) -> Result<Option<AgentInfo>, String> {
    let eng = lock_err(state.engine.lock())?;
    Ok(eng.get_agent_detail(&session_id, agent_id.as_deref()))
}

#[tauri::command]
pub async fn search_history(
    state: State<'_, AppState>,
    query: String,
    session_id: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<SearchHit>, String> {
    let eng = lock_err(state.engine.lock())?;
    Ok(eng.search_history(&query, session_id.as_deref(), limit))
}

#[tauri::command]
pub async fn get_subagents(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<Vec<AgentSummary>, String> {
    let eng = lock_err(state.engine.lock())?;
    Ok(eng.get_subagents(&session_id))
}

#[tauri::command]
pub async fn get_context_audit(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<Option<ContextAuditReport>, String> {
    let eng = lock_err(state.engine.lock())?;
    Ok(eng.get_context_audit(&session_id))
}

#[tauri::command]
pub async fn simulate_model_costs(
    state: State<'_, AppState>,
    range: String,
) -> Result<Vec<ModelCostComparison>, String> {
    let eng = lock_err(state.engine.lock())?;
    Ok(eng.simulate_model_costs(&range))
}

/// 按对话 / 按项目范围的换模型比价：传 session_id 或 project（都不传 = 今日）
#[tauri::command]
pub async fn simulate_model_costs_scoped(
    state: State<'_, AppState>,
    session_id: Option<String>,
    project: Option<String>,
) -> Result<Vec<ModelCostComparison>, String> {
    let eng = lock_err(state.engine.lock())?;
    Ok(eng.simulate_model_costs_scoped(session_id.as_deref(), project.as_deref()))
}

// ---------------------------------------------------------------------------
// 导出 / 导入
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn export_session_markdown(
    state: State<'_, AppState>,
    session_id: String,
    opts: MdExportOptions,
) -> Result<ExportResult, String> {
    let mut eng = lock_err(state.engine.lock())?;
    Ok(eng.export_session_markdown(&session_id, &opts))
}

#[tauri::command]
pub async fn export_config_bundle(state: State<'_, AppState>) -> Result<ExportResult, String> {
    let eng = lock_err(state.engine.lock())?;
    Ok(eng.export_config_bundle())
}

#[tauri::command]
pub async fn import_config_bundle(
    state: State<'_, AppState>,
    path_or_json: String,
) -> Result<String, String> {
    let mut eng = lock_err(state.engine.lock())?;
    eng.import_config_bundle(&path_or_json)
}

#[tauri::command]
pub async fn export_report(
    state: State<'_, AppState>,
    format: String,
    range: String,
) -> Result<ExportResult, String> {
    let eng = lock_err(state.engine.lock())?;
    Ok(eng.export_report(&format, &range))
}

// ---------------------------------------------------------------------------
// 设置与价目
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn save_settings(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    patch: serde_json::Value,
) -> Result<UserSettings, String> {
    // 0) 「随豆包工作启动」联动：打开时自动同步打开开机自启（登录后需有小助手常驻托盘等待豆包工作），
    //    除非调用方在同一次 patch 里显式指定了 auto_start。
    let mut patch = patch;
    if patch.get("follow_doubao_start").and_then(|v| v.as_bool()) == Some(true)
        && patch.get("auto_start").is_none()
    {
        let old_auto = state.engine.lock().map(|e| e.settings.auto_start).unwrap_or(false);
        if !old_auto {
            if let Some(obj) = patch.as_object_mut() {
                obj.insert("auto_start".into(), serde_json::Value::Bool(true));
            }
        }
    }
    let (settings, old_settings, snap) = {
        let mut eng = lock_err(state.engine.lock())?;
        let old = eng.settings.clone();
        let settings = eng.save_settings(&patch)?;
        let chat_title = if settings.follow_doubao { windows::foreground_chat_title() } else { None };
        let snap = eng.refresh(RefreshOpts { chat_title, force: false, now: None });
        (settings, old, snap)
    };

    // 1) 开机自启
    if patch.get("auto_start").is_some() {
        crate::apply_autostart(&app, settings.auto_start);
    }

    // 2) 全局热键：保存后立即重新注册；失败时回滚热键设置并返回错误提示（而非静默）
    if patch.get("hotkey_panel").is_some() || patch.get("hotkey_pet_click_through").is_some() {
        if let Err(e) = crate::desktop::hotkeys::reregister(&app) {
            let rollback = serde_json::json!({
                "hotkey_panel": old_settings.hotkey_panel,
                "hotkey_pet_click_through": old_settings.hotkey_pet_click_through,
            });
            let snap_back = {
                match state.engine.lock() {
                    Ok(mut eng) => {
                        let _ = eng.save_settings(&rollback);
                        let chat_title = if eng.settings.follow_doubao { windows::foreground_chat_title() } else { None };
                        Some(eng.refresh(RefreshOpts { chat_title, force: false, now: None }))
                    }
                    Err(_) => None,
                }
            };
            let _ = crate::desktop::hotkeys::reregister(&app);
            if let Some(s) = snap_back {
                let _ = app.emit("dounai://snapshot", &s);
            }
            return Err(e);
        }
    }

    // 3) 材质 / 圆角：主题或毛玻璃变化时立即重新应用，不等后台 8 秒轮询
    if patch.get("theme").is_some() || patch.get("acrylic").is_some() {
        crate::desktop::vibrancy::apply_theme(&app, &settings.theme, settings.acrylic);
    }

    // 4) 桌宠点击穿透：同步全屏舞台与角落 pet 小窗
    if patch.get("pet_click_through").is_some() {
        crate::desktop::pet_stage::set_manual_through(settings.pet_click_through);
        if let Some(w) = app.get_webview_window("pet") {
            let _ = w.set_ignore_cursor_events(settings.pet_click_through);
        }
    }

    // 5) 悬浮窗置顶：保存后立即生效
    if patch.get("always_on_top").is_some() {
        let _ = windows::set_floats_always_on_top(&app, settings.always_on_top);
    }

    // 5.5) 桌宠窗口形态：保存后立即切换全屏舞台 / 角落小窗（与托盘、命令面板共用持久化状态）
    if patch.get("pet_window_mode").is_some() {
        let mode = if settings.pet_window_mode == "corner" { "pet_corner" } else { "pet" };
        windows::set_mode(&app, mode).map_err(|e| format!("切换桌宠窗口失败：{e}"))?;
    }

    // 6) 向所有窗口广播新快照（主题 / 静音 / 漫步 / 跟随窗口等立即跨窗同步）
    let _ = app.emit("dounai://snapshot", &snap);

    // 7) 随豆包工作启动：若豆包工作当前未运行，先把悬浮窗收起，留在托盘等待（后台线程每 2 秒轮询，检测到启动会自动拉起）
    if patch.get("follow_doubao_start").is_some() {
        if settings.follow_doubao_start && !windows::doubao_work_running() {
            windows::hide_floats(&app);
            crate::desktop::tray::notify(
                &app,
                "dounai · 随豆包工作启动",
                "已开启随豆包工作启动 · 正在托盘等待，豆包工作启动时自动唤出面板",
            );
        } else if settings.follow_doubao_start && !old_settings.auto_start && settings.auto_start {
            crate::desktop::tray::notify(
                &app,
                "dounai · 随豆包工作启动",
                "已开启随豆包工作启动，并同步开启开机自启",
            );
        }
    }
    Ok(settings)
}

#[tauri::command]
pub async fn save_pricing(
    state: State<'_, AppState>,
    models: BTreeMap<String, PricingModel>,
    currency: String,
    fx_rate: f64,
) -> Result<PricingConfig, String> {
    let mut eng = lock_err(state.engine.lock())?;
    eng.save_pricing(models, &currency, fx_rate)
}

// ---------------------------------------------------------------------------
// 窗口形态
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn set_window_mode(app: AppHandle, mode: String) -> Result<(), String> {
    match mode.as_str() {
        "pet" | "pet_corner" => crate::desktop::set_pet_window_mode(&app, &mode),
        other => windows::set_mode(&app, other),
    }
}

#[tauri::command]
pub async fn set_always_on_top(app: AppHandle, on: bool) -> Result<(), String> {
    windows::set_floats_always_on_top(&app, on)
}

/// 全屏桌宠舞台：前端上报命中椭圆（物理像素）与拖拽锁定，Rust 侧 60Hz 光标轮询据此切换点击穿透。
#[tauri::command]
pub fn pet_stage_hitbox(cx: f64, cy: f64, rx: f64, ry: f64, dragging: bool) {
    crate::desktop::pet_stage::update_hitbox(cx, cy, rx, ry, dragging);
}

/// 保存今日战报卡 PNG（base64 字符串入参，避免前端把 ~400KB 图片展开成 40 万个 JSON 数字）：
/// 优先写入用户 Downloads，目录不存在则落到本工具 `AppPaths.exports_dir`（不再硬编码 LOCALAPPDATA）。
/// 解码与写盘放到阻塞线程池，避免卡住主线程 / 异步运行时。
#[tauri::command]
pub async fn save_battle_card(
    state: State<'_, AppState>,
    png_base64: String,
    filename: String,
) -> Result<String, String> {
    let exports_dir = state.engine.lock().ok().map(|e| e.paths.exports_dir.clone());
    tauri::async_runtime::spawn_blocking(move || {
        let png = decode_png_base64(&png_base64)?;
        save_battle_card_sync(png, filename, exports_dir)
    })
    .await
    .map_err(|e| format!("保存战报图任务失败：{e}"))?
}

fn decode_png_base64(s: &str) -> Result<Vec<u8>, String> {
    let bytes: Vec<u8> = s.bytes().filter(|b| !b.is_ascii_whitespace()).collect();
    if bytes.is_empty() {
        return Err("战报图内容为空".into());
    }
    if bytes.len() % 4 != 0 {
        return Err("战报图 base64 长度非法".into());
    }
    let val = |c: u8| -> Option<u8> {
        match c {
            b'A'..=b'Z' => Some(c - b'A'),
            b'a'..=b'z' => Some(c - b'a' + 26),
            b'0'..=b'9' => Some(c - b'0' + 52),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    };
    let mut out = Vec::with_capacity(bytes.len() / 4 * 3);
    for chunk in bytes.chunks_exact(4) {
        let (a, b, c, d) = (chunk[0], chunk[1], chunk[2], chunk[3]);
        let va = val(a).ok_or_else(|| "战报图 base64 含非法字符".to_string())?;
        let vb = val(b).ok_or_else(|| "战报图 base64 含非法字符".to_string())?;
        out.push((va << 2) | (vb >> 4));
        if c != b'=' {
            let vc = val(c).ok_or_else(|| "战报图 base64 含非法字符".to_string())?;
            out.push((vb << 4) | (vc >> 2));
            if d != b'=' {
                let vd = val(d).ok_or_else(|| "战报图 base64 含非法字符".to_string())?;
                out.push((vc << 6) | vd);
            }
        }
    }
    Ok(out)
}

fn save_battle_card_sync(png: Vec<u8>, filename: String, exports_dir: Option<std::path::PathBuf>) -> Result<String, String> {
    if png.is_empty() {
        return Err("战报图内容为空".into());
    }
    if png.len() > 24 * 1024 * 1024 {
        return Err("战报图过大（>24MB）".into());
    }
    let safe: String = filename
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') { c } else { '-' })
        .collect();
    let mut name = if safe.trim_matches('-').is_empty() { "dounai-report.png".to_string() } else { safe };
    if !name.to_lowercase().ends_with(".png") {
        name.push_str(".png");
    }
    let downloads = std::env::var_os("USERPROFILE")
        .map(|p| std::path::PathBuf::from(p).join("Downloads"))
        .filter(|p| p.is_dir());
    let dir = downloads.unwrap_or_else(|| {
        exports_dir.unwrap_or_else(|| {
            std::env::var_os("LOCALAPPDATA")
                .map(std::path::PathBuf::from)
                .unwrap_or_else(std::env::temp_dir)
                .join("dounai-powertools")
                .join("exports")
        })
    });
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建导出目录失败：{e}"))?;
    let path = dir.join(&name);
    std::fs::write(&path, &png).map_err(|e| format!("写入战报图失败：{e}"))?;
    Ok(path.to_string_lossy().to_string())
}
// ---------------------------------------------------------------------------
// 历史保留策略 / 按需维护（耗时操作放到 blocking 线程池，不阻塞 UI / 异步运行时）
// ---------------------------------------------------------------------------

/// 显式清理 N 天前的历史数据（messages/FTS、turns_v2、anomaly_events、compact_events）。
/// 按 1000 行/批小事务删除；`days` 必须大于 0（0 表示不自动清理策略，不接受显式清理）。
#[tauri::command]
pub async fn prune_history(state: State<'_, AppState>, days: i64) -> Result<PruneStats, String> {
    let engine = state.engine.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut eng = lock_err(engine.lock())?;
        let now = dounai_core::util::now_ts();
        eng.prune_history_before(days, now)
    })
    .await
    .map_err(|e| format!("清理历史任务失败: {e}"))?
}

/// 按需维护：VACUUM / PRAGMA optimize / FTS optimize（不会在启动时自动 VACUUM）。
#[tauri::command]
pub async fn run_history_maintenance(
    state: State<'_, AppState>,
    vacuum: Option<bool>,
    optimize: Option<bool>,
    fts_optimize: Option<bool>,
) -> Result<MaintenanceReport, String> {
    let vacuum = vacuum.unwrap_or(false);
    let optimize = optimize.unwrap_or(true);
    let fts_optimize = fts_optimize.unwrap_or(false);
    let engine = state.engine.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut eng = lock_err(engine.lock())?;
        eng.maintenance(vacuum, optimize, fts_optimize)
    })
    .await
    .map_err(|e| format!("维护任务失败: {e}"))?
}
