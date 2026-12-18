//! Tauri IPC 命令：与前端 `src/lib/api.ts` 的 invoke 名称 / 参数一一对应。
//! 所有命令共享 `Arc<Mutex<CoreEngine>>`；刷新事件通过 `dounai://snapshot` 推送。

use crate::desktop::windows;
use crate::AppState;
use dounai_core::engine::RefreshOpts;
use dounai_core::types::*;
use serde::Deserialize;
use std::collections::BTreeMap;
use tauri::{AppHandle, State};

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
    let mut eng = lock_err(state.engine.lock())?;
    let settings = eng.save_settings(&patch)?;
    if patch.get("auto_start").is_some() {
        crate::apply_autostart(&app, settings.auto_start);
    }
    if patch.get("pet_click_through").is_some() {
        crate::desktop::pet_stage::set_manual_through(settings.pet_click_through);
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
    windows::set_mode(&app, &mode)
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

/// 保存今日战报卡 PNG：优先写入用户 Downloads，目录不存在则落到本工具 exports 目录。
/// 文件可能很大，放到阻塞线程池写盘，避免卡住主线程 / 异步运行时。
#[tauri::command]
pub async fn save_battle_card(png: Vec<u8>, filename: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || save_battle_card_sync(png, filename))
        .await
        .map_err(|e| format!("保存战报图任务失败：{e}"))?
}

fn save_battle_card_sync(png: Vec<u8>, filename: String) -> Result<String, String> {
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
        let base = std::env::var_os("LOCALAPPDATA")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(std::env::temp_dir);
        base.join("dounai-powertools").join("exports")
    });
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建导出目录失败：{e}"))?;
    let path = dir.join(&name);
    std::fs::write(&path, &png).map_err(|e| format!("写入战报图失败：{e}"))?;
    Ok(path.to_string_lossy().to_string())
}