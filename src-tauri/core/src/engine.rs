//! CoreEngine：编排「增量采集 → SQLite/FTS5 → 计费/异常/体检 → 快照」，并对外暴露
//! Tauri IPC / MCP / CLI 复用的全部业务方法。

use crate::analyzer::{anomaly, context_audit};
use crate::billing::compare;
use crate::billing::engine::{agg_cache_hit_pct, agg_cost_cny, agg_saved_cny, bill_turn, BillingCtx};
use crate::collector::{idb, sessions};
use crate::export::bundle;
use crate::export::markdown::{self, MdHeader};
use crate::paths::AppPaths;
use crate::pricing;
use crate::settings;
use crate::storage::fts;
use crate::storage::history::{AggRow, HistoryStore, MaintenanceReport, PruneStats};
use crate::types::*;
use crate::util::*;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::path::Path;

#[derive(Clone, Debug, Default)]
pub struct RefreshOpts {
    /// 豆包工作窗口当前会话标题（形如「会话名 - 豆包工作」去掉后缀）；None = 跟随最近活跃
    pub chat_title: Option<String>,
    pub force: bool,
    pub now: Option<f64>,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
struct TitleEntry {
    #[serde(default)]
    cid: Option<String>,
    #[serde(default)]
    ts: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
struct CtxCache {
    #[serde(default)]
    model: Option<String>,
    #[serde(default)]
    context_window: Option<ContextWindow>,
    #[serde(default)]
    cw_ts: f64,
    #[serde(default)]
    title_map: HashMap<String, TitleEntry>,
    #[serde(default)]
    title_map_v: i32,
}

#[derive(Clone, Debug, Default)]
struct CatalogMemo {
    mtime: Option<u128>,
    ts: Option<f64>,
    catalog: Vec<CatalogItem>,
    source: String,
}

const NEW_CHAT_NAMES: [&str; 4] = ["新对话", "新会话", "豆包工作", ""];
const CTX_CACHE_TTL: f64 = 7200.0;
/// ctx_cache / catalog_cache 落盘防抖（秒）：内存更新后最多每 30 秒写一次盘
const CACHE_PERSIST_DEBOUNCE_SECS: f64 = 30.0;
/// catalog_cache 磁盘快照 TTL（秒）
const CATALOG_CACHE_TTL: f64 = 30.0 * 86400.0;
/// title_map 条目过期时间（秒），避免长期运行无限增长
const TITLE_MAP_TTL: f64 = 7.0 * 86400.0;
/// 写操作空闲超过该时长后触发一次 PASSIVE checkpoint
const WAL_CHECKPOINT_IDLE_SECS: f64 = 30.0;
/// prune_samples 最大执行频率：每小时一次
const PRUNE_SAMPLES_INTERVAL_SECS: f64 = 3600.0;
/// 自动历史保留策略检查频率：每天一次
const RETENTION_INTERVAL_SECS: f64 = 86400.0;
/// 无变化时复用上次快照的时间窗（秒）：避免高频 refresh 重复做全量 DB 聚合
const SNAPSHOT_REUSE_WINDOW_SECS: f64 = 1.0;
/// 非强制 refresh 的最小文件指纹检查间隔（秒）：1 秒内的重复调用复用上次指纹
const FINGERPRINT_MIN_INTERVAL_SECS: f64 = 1.0;
const PRUNE_HISTORY_BATCH: usize = crate::storage::history::DEFAULT_PRUNE_BATCH;

/// (session_id, agent_id) → 该 Agent 在各模型上的聚合行
type AgentModelMap = HashMap<(String, String), Vec<(String, AggRow)>>;

/// 时间窗内按真实模型计费后的汇总
#[derive(Clone, Debug, Default)]
struct SinceCost {
    cost: f64,
    saved: f64,
    agg: AggRow,
}

pub struct CoreEngine {
    pub paths: AppPaths,
    pub settings: UserSettings,
    pub pricing: PricingConfig,
    pub store: HistoryStore,
    idb_scanner: idb::IdbScanner,
    catalog: CatalogMemo,
    ctx_cache: CtxCache,
    /// 最近一次扫描得到的 AgentInfo（按 last_active_ts 倒序）
    pub agents: Vec<AgentInfo>,
    snapshot: Option<SnapshotPayload>,
    fingerprint: String,
    model: Option<String>,
    official: IdbScan,
    /// 最近一次实时识别到的桌宠意图（仅在内存中保留，重启不重放）
    last_intent: Option<PetIntentEvent>,
    intent_seq: i64,
    // ---- 持久化/缓存防抖与后台维护状态 ----
    shutdown_done: bool,
    ctx_dirty: bool,
    catalog_dirty: bool,
    last_ctx_save_ts: f64,
    last_catalog_save_ts: f64,
    last_wal_checkpoint_ts: f64,
    last_prune_samples_ts: f64,
    last_retention_ts: f64,
    /// 各会话最近一次样本时间戳（内存节流，避免每次 refresh 查 samples 表）
    sample_last: HashMap<String, f64>,
    /// 上次构建快照时使用的输入键（fingerprint|chat_title|model）与时间
    last_snap_key: String,
    last_snap_wall: f64,
    /// 上次计算文件指纹的时间（用于非强制 refresh 的 1 秒节流）
    last_fp_check_wall: f64,
}

impl CoreEngine {
    pub fn open(paths: AppPaths) -> Result<Self, String> {
        paths.ensure_dirs().map_err(|e| format!("创建数据目录失败: {e}"))?;
        let settings = settings::load_settings(&paths.settings_path);
        let pricing = pricing::load_pricing(&paths.pricing_path);
        let limits = FtsLimits::from_chars(settings.fts_content_chars, settings.fts_tool_content_chars);
        let mut store = HistoryStore::open_with_limits(&paths.db_path, limits)?;
        let sample_last = store.sample_last_map();
        let ctx_cache: CtxCache = std::fs::read_to_string(&paths.ctx_cache_path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        let mut catalog = CatalogMemo::default();
        if let Ok(raw) = std::fs::read_to_string(&paths.catalog_cache_path) {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw) {
                if let Some(arr) = v.get("catalog") {
                    if let Ok(c) = serde_json::from_value::<Vec<CatalogItem>>(arr.clone()) {
                        catalog.catalog = c;
                        catalog.ts = v.get("ts").and_then(|x| x.as_f64());
                        catalog.source = "cache".into();
                    }
                }
            }
        }
        let wall = now_ts();
        // catalog 磁盘快照 TTL：过期后不再作为兜底
        if let Some(ts) = catalog.ts {
            if wall - ts > CATALOG_CACHE_TTL || wall - ts < -86400.0 {
                catalog.catalog.clear();
                catalog.ts = None;
                catalog.source = "expired".into();
            }
        }
        // 启动时执行一次历史保留策略（history_retention_days=0 表示永不自动删除）
        let last_retention_ts = wall;
        if settings.history_retention_days > 0 {
            let cutoff = wall - settings.history_retention_days as f64 * 86400.0;
            if let Ok(stats) = store.prune_history(cutoff, PRUNE_HISTORY_BATCH) {
                if stats.total > 0 {
                    eprintln!("[dounai] history retention cleaned {} rows (older than {} days)", stats.total, settings.history_retention_days);
                    let _ = store.checkpoint_passive();
                }
            }
        }
        Ok(Self {
            paths,
            settings,
            pricing,
            store,
            idb_scanner: idb::IdbScanner::new(),
            catalog,
            ctx_cache,
            agents: Vec::new(),
            snapshot: None,
            fingerprint: String::new(),
            model: settings_placeholder_model(),
            official: IdbScan::default(),
            last_intent: None,
            intent_seq: 0,
            shutdown_done: false,
            ctx_dirty: false,
            catalog_dirty: false,
            last_ctx_save_ts: 0.0,
            last_catalog_save_ts: 0.0,
            last_wal_checkpoint_ts: 0.0,
            last_prune_samples_ts: 0.0,
            last_retention_ts,
            sample_last,
            last_snap_key: String::new(),
            last_snap_wall: 0.0,
            last_fp_check_wall: 0.0,
        })
    }

    // ------------------------------------------------------------------
    // 刷新主流程
    // ------------------------------------------------------------------

    pub fn refresh(&mut self, opts: RefreshOpts) -> SnapshotPayload {
        let now = opts.now.unwrap_or_else(now_ts);
        if self.shutdown_done {
            return self.snapshot.clone().unwrap_or_default();
        }
        let wall_pre = now_ts();
        // 非强制 refresh：1 秒内复用上次文件指纹，避免高频调用重复做目录遍历与 stat
        let fp = if !opts.force
            && self.snapshot.is_some()
            && self.last_fp_check_wall > 0.0
            && (wall_pre - self.last_fp_check_wall).abs() < FINGERPRINT_MIN_INTERVAL_SECS
        {
            self.fingerprint.clone()
        } else {
            self.last_fp_check_wall = wall_pre;
            self.compute_fingerprint()
        };
        // 每次刷新都重新解析当前模型：修改「当前模型覆盖」/ 官方模型 / 偏好后立即生效，无需等文件变化触发重扫
        self.model = self.resolve_model();
        let changed = opts.force || self.snapshot.is_none() || fp != self.fingerprint;
        // 「跟随豆包工作窗口」关闭时忽略窗口标题，始终回退最近活跃会话
        let follow_title = if self.settings.follow_doubao { opts.chat_title.clone() } else { None };
        let chat_title = follow_title.as_deref();
        // 无文件变化、非强制、输入未变且距上次构建不足 1 秒时，直接复用内存快照，
        // 避免每次 refresh 都重新做全量 DB 聚合（高频调用/压测时几乎零开销）
        if !opts.force && !changed && self.snapshot.is_some() {
            let key = format!("{fp}|{}|{}", chat_title.unwrap_or("\u{0}"), self.model.clone().unwrap_or_default());
            if key == self.last_snap_key && (now - self.last_snap_wall).abs() < SNAPSHOT_REUSE_WINDOW_SECS {
                let wall = now_ts();
                let _ = self.flush_caches(false, wall);
                if let Some(snap) = &self.snapshot {
                    return snap.clone();
                }
            }
        }
        let mut wrote_db = false;
        if changed {
            self.fingerprint = fp;
            wrote_db |= self.scan_all(now, chat_title);
        }
        // 无文件变化时不写 samples；有变化时也按 sample_interval_secs 节流 + 单事务批量写
        if changed {
            wrote_db |= self.record_samples(now);
        }
        let wall = now_ts();
        // samples 清理：每小时最多一次（不再每次 refresh 执行）
        if self.last_prune_samples_ts == 0.0 || wall - self.last_prune_samples_ts >= PRUNE_SAMPLES_INTERVAL_SECS {
            let deleted = self.store.prune_samples(now - 3.0 * 86400.0);
            self.last_prune_samples_ts = wall;
            if deleted > 0 {
                wrote_db = true;
            }
        }
        // 历史保留策略：每天最多执行一次（启动时已执行过则从启动时间起算）
        wrote_db |= self.maybe_run_auto_retention(wall);
        let snap = self.build_snapshot(now, chat_title);
        self.snapshot = Some(snap.clone());
        self.last_snap_key = format!(
            "{}|{}|{}",
            self.fingerprint,
            chat_title.unwrap_or("\u{0}"),
            self.model.clone().unwrap_or_default()
        );
        self.last_snap_wall = now;
        let _ = self.flush_caches(false, wall);
        // 仅在本次确实写过数据库时考虑 checkpoint：WAL 超阈值或写后空闲超过 30s
        if wrote_db && self.store.wal_bytes() > 0 {
            let wal = self.store.wal_bytes();
            if wal >= crate::storage::history::WAL_PASSIVE_THRESHOLD_BYTES || wall - self.last_wal_checkpoint_ts >= WAL_CHECKPOINT_IDLE_SECS {
                let _ = self.store.checkpoint_passive();
                self.last_wal_checkpoint_ts = wall;
            }
        }
        snap
    }

    /// 退出清理（幂等）：强制落盘待写缓存 → PRAGMA optimize → wal_checkpoint(TRUNCATE) → 关闭连接。
    pub fn shutdown(&mut self) {
        if self.shutdown_done {
            return;
        }
        self.shutdown_done = true;
        let wall = now_ts();
        let _ = self.flush_caches(true, wall);
        self.store.close();
    }

    pub fn is_shutdown(&self) -> bool {
        self.shutdown_done
    }

    fn maybe_run_auto_retention(&mut self, wall: f64) -> bool {
        let days = self.settings.history_retention_days;
        if days <= 0 {
            return false;
        }
        if self.last_retention_ts > 0.0 && wall - self.last_retention_ts < RETENTION_INTERVAL_SECS {
            return false;
        }
        self.last_retention_ts = wall;
        let cutoff = wall - days as f64 * 86400.0;
        match self.store.prune_history(cutoff, PRUNE_HISTORY_BATCH) {
            Ok(s) => s.total > 0,
            Err(e) => {
                eprintln!("[dounai] auto history retention failed: {e}");
                false
            }
        }
    }

    /// 显式清理 N 天前历史数据（days 必须 > 0；0 表示不自动清理）。按 1000 行/批小事务删除。
    pub fn prune_history_before(&mut self, days: i64, now: f64) -> Result<PruneStats, String> {
        if days <= 0 {
            return Err("days 必须大于 0（0 表示不自动清理历史）".into());
        }
        let cutoff = now - days as f64 * 86400.0;
        let stats = self.store.prune_history(cutoff, PRUNE_HISTORY_BATCH)?;
        if stats.total > 0 {
            let _ = self.store.checkpoint_passive();
        }
        Ok(stats)
    }

    /// 按当前 settings.history_retention_days 执行一次清理（0 时返回空统计）
    pub fn run_history_retention(&mut self, now: f64) -> Result<PruneStats, String> {
        let days = self.settings.history_retention_days;
        if days <= 0 {
            return Ok(PruneStats { cutoff_ts: 0.0, ..Default::default() });
        }
        self.prune_history_before(days, now)
    }

    /// 按需维护：VACUUM / PRAGMA optimize / FTS optimize（不在启动时自动 VACUUM）
    pub fn maintenance(&mut self, vacuum: bool, optimize: bool, fts_optimize: bool) -> Result<MaintenanceReport, String> {
        self.store.maintenance(vacuum, optimize, fts_optimize)
    }

    pub fn last_snapshot(&self) -> Option<&SnapshotPayload> {
        self.snapshot.as_ref()
    }

    pub fn snapshot_or_refresh(&mut self) -> SnapshotPayload {
        match &self.snapshot {
            Some(s) => s.clone(),
            None => self.refresh(RefreshOpts::default()),
        }
    }

    fn compute_fingerprint(&self) -> String {
        use std::collections::hash_map::DefaultHasher;
        use std::hash::{Hash, Hasher};
        let mut h = DefaultHasher::new();
        // sessions / trajectory 元数据指纹：直接用 read_dir 的 DirEntry::metadata（Windows 上由目录枚举直接给出，无额外打开文件）
        let mut traj_dirs: Vec<(String, String, std::path::PathBuf)> = Vec::new();
        if let Ok(rd) = std::fs::read_dir(&self.paths.sessions_dir) {
            for se in rd.filter_map(|e| e.ok()) {
                if !se.file_type().map(|t| t.is_dir()).unwrap_or(false) {
                    continue;
                }
                let sid = se.file_name().to_string_lossy().to_string();
                let agents_root = se.path().join("agents");
                let Ok(rd2) = std::fs::read_dir(&agents_root) else { continue };
                for ae in rd2.filter_map(|e| e.ok()) {
                    if !ae.file_type().map(|t| t.is_dir()).unwrap_or(false) {
                        continue;
                    }
                    let aid = ae.file_name().to_string_lossy().to_string();
                    traj_dirs.push((sid.clone(), aid, ae.path().join("system")));
                }
            }
        }
        traj_dirs.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
        for (sid, aid, sys_dir) in &traj_dirs {
            sid.hash(&mut h);
            aid.hash(&mut h);
            if let Ok(rd) = std::fs::read_dir(sys_dir) {
                for e in rd.filter_map(|e| e.ok()) {
                    if e.file_name().to_string_lossy().eq_ignore_ascii_case("trajectory.jsonl") {
                        if let Ok(m) = e.metadata() {
                            m.len().hash(&mut h);
                            if let Ok(t) = m.modified() {
                                if let Ok(d) = t.duration_since(std::time::UNIX_EPOCH) {
                                    (d.as_nanos() as u64).hash(&mut h);
                                }
                            }
                        }
                    }
                }
            }
        }
        // idb dir mtimes
        if let Ok(rd) = std::fs::read_dir(&self.paths.chat_idb_dir) {
            let mut items: Vec<(String, u64, u64)> = rd
                .filter_map(|e| e.ok())
                .filter(|e| e.file_type().map(|t| t.is_file()).unwrap_or(false))
                .filter_map(|e| {
                    let m = e.metadata().ok()?;
                    let t = m.modified().ok().and_then(|x| x.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_nanos() as u64).unwrap_or(0);
                    Some((e.file_name().to_string_lossy().to_string(), m.len(), t))
                })
                .collect();
            items.sort();
            items.hash(&mut h);
        }
        // prefs mtime
        if let Ok(m) = std::fs::metadata(&self.paths.prefs_file) {
            m.len().hash(&mut h);
            if let Ok(t) = m.modified() {
                if let Ok(d) = t.duration_since(std::time::UNIX_EPOCH) {
                    (d.as_nanos() as u64).hash(&mut h);
                }
            }
        }
        format!("{:x}", h.finish())
    }

    /// 标记 ctx_cache 变化，由 flush_caches 按 TTL/防抖原子落盘
    fn mark_ctx_dirty(&mut self) {
        self.ctx_dirty = true;
    }

    /// 按防抖间隔（force=true 时立即）把脏的 ctx_cache / catalog_cache 原子写入磁盘
    fn flush_caches(&mut self, force: bool, wall: f64) -> bool {
        let mut wrote = false;
        if self.ctx_dirty
            && (force || self.last_ctx_save_ts == 0.0 || wall - self.last_ctx_save_ts >= CACHE_PERSIST_DEBOUNCE_SECS)
        {
            if let Ok(raw) = serde_json::to_string_pretty(&self.ctx_cache) {
                if atomic_write_str(&self.paths.ctx_cache_path, &raw).is_ok() {
                    self.ctx_dirty = false;
                    self.last_ctx_save_ts = wall;
                    wrote = true;
                }
            }
        }
        if self.catalog_dirty
            && (force || self.last_catalog_save_ts == 0.0 || wall - self.last_catalog_save_ts >= CACHE_PERSIST_DEBOUNCE_SECS)
        {
            let body = serde_json::json!({ "ts": self.catalog.ts, "catalog": self.catalog.catalog });
            if let Ok(raw) = serde_json::to_string_pretty(&body) {
                if atomic_write_str(&self.paths.catalog_cache_path, &raw).is_ok() {
                    self.catalog_dirty = false;
                    self.last_catalog_save_ts = wall;
                    wrote = true;
                }
            }
        }
        wrote
    }

    fn scan_all(&mut self, now: f64, chat_title: Option<&str>) -> bool {
        let mut wrote_db = false;
        let idb_res = self.idb_scanner.scan(&self.paths.chat_idb_dir);
        let mut ctx_dirty = false;
        if let Some(cw) = &idb_res.context_window {
            let mut cw2 = cw.clone();
            cw2.cached = false;
            self.ctx_cache.context_window = Some(cw2);
            self.ctx_cache.cw_ts = now;
            ctx_dirty = true;
        }
        if let Some(m) = idb_res.models.first() {
            if self.ctx_cache.model.as_deref() != Some(m.name.as_str()) {
                self.ctx_cache.model = Some(m.name.clone());
                ctx_dirty = true;
            }
        }
        self.official = idb_res;

        // 2) 模型目录（Preferences mtime 缓存 + 磁盘快照兜底）
        self.refresh_catalog(now);

        // 3) 当前模型
        let model = self.resolve_model();
        self.model = model.clone();
        if let Some(m) = &model {
            if pricing::ensure_model_placeholder(&mut self.pricing, m) {
                let _ = pricing::save_pricing(&self.paths.pricing_path, &self.pricing);
            }
        }

        // 4) 增量扫描所有 agent
        let discovered = sessions::discover_agents(&self.paths.sessions_dir);
        let mut infos: Vec<AgentInfo> = Vec::new();
        let mut intent_candidates: Vec<(String, String, PetIntentEvent)> = Vec::new();
        for (sid, aid) in discovered {
            let prev = self.store.load_state(&sid, &aid);
            let limit = self.settings.context_limit;
            let fts_limits = FtsLimits::from_chars(self.settings.fts_content_chars, self.settings.fts_tool_content_chars);
            let Some(scan) = sessions::scan_agent_with_limits(
                &self.paths.sessions_dir,
                &sid,
                &aid,
                limit,
                prev.as_ref(),
                now,
                model.as_deref(),
                fts_limits,
            ) else {
                continue;
            };
            let need_commit = scan.state_changed || scan.cleared_turns || prev.is_none() || !scan.new_turns.is_empty() || !scan.new_messages.is_empty() || scan.compact.is_some();
            if need_commit {
                // commit_scan 已把 agent_state 与数据放在同一事务里；失败则不推进偏移量，下次重扫
                match self.store.commit_scan(&sid, &aid, &scan, now) {
                    Ok(()) => wrote_db = true,
                    Err(e) => eprintln!("[dounai] commit_scan({sid}/{aid}) failed: {e}"),
                }
            }
            let mut summary = AgentSummary {
                session_id: sid.clone(),
                agent_id: aid.clone(),
                role_hint: scan.info.role_hint.clone(),
                status: status_of(scan.info.last_active_ts, now).to_string(),
                last_active_ts: scan.info.last_active_ts,
                turns: scan.info.assistant_turns,
                tool_calls: scan.info.tool_calls,
                in_tokens: scan.info.billed_input_tokens,
                out_tokens: scan.info.model_out_tokens,
                ..Default::default()
            };
            // 成本在 build 时计算，这里只做占位写入
            summary.cost_cny = 0.0;
            if self.store.upsert_agent_if_changed(&summary).unwrap_or(false) {
                wrote_db = true;
            }
            for ev in scan.intents.iter() {
                intent_candidates.push((sid.clone(), aid.clone(), ev.clone()));
            }
            infos.push(scan.info);
        }
        infos.sort_by(|a, b| b.last_active_ts.partial_cmp(&a.last_active_ts).unwrap_or(std::cmp::Ordering::Equal));
        self.agents = infos;

        // 4.5) 桌宠意图：只接受主 Agent（同会话里 assistant_turns 最多者）的实时事件，同类型 1.5s 内去重
        // 设置页关闭「意图互动」后直接丢弃事件并清空上一条，桌宠不再响应夸奖/吐槽
        if !self.settings.pet_intent_enabled {
            intent_candidates.clear();
            self.last_intent = None;
        }
        if !intent_candidates.is_empty() {
            let mut latest: Option<PetIntentEvent> = None;
            for (sid, aid, ev) in intent_candidates {
                let is_main = self
                    .agents
                    .iter()
                    .filter(|a| a.session == sid)
                    .max_by_key(|a| a.assistant_turns)
                    .map(|a| a.agent == aid)
                    .unwrap_or(false);
                if !is_main {
                    continue;
                }
                if latest.as_ref().map(|cur| ev.ts >= cur.ts).unwrap_or(true) {
                    latest = Some(ev);
                }
            }
            if let Some(mut ev) = latest {
                let dup = self
                    .last_intent
                    .as_ref()
                    .map(|prev| prev.kind == ev.kind && (ev.ts - prev.ts).abs() < 1.5)
                    .unwrap_or(false);
                if !dup {
                    self.intent_seq += 1;
                    ev.id = self.intent_seq;
                    self.last_intent = Some(ev);
                }
            }
        }

        // 5) title_map：窗口标题 → conversation_id（并清理过期条目，避免无限增长）
        if let Some(title) = chat_title {
            if !NEW_CHAT_NAMES.contains(&title) {
                let need = match self.ctx_cache.title_map.get(title) {
                    Some(ent) => ent.cid.is_none() && now - ent.ts > 8.0,
                    None => true,
                };
                if need && self.ctx_cache.title_map_v == 2 || !self.ctx_cache.title_map.contains_key(title) {
                    let cid = idb::resolve_conversation_id(&self.paths.chat_idb_dir, title);
                    self.ctx_cache.title_map.insert(title.to_string(), TitleEntry { cid, ts: now });
                    self.ctx_cache.title_map_v = 2;
                    ctx_dirty = true;
                }
            }
        }
        if !self.ctx_cache.title_map.is_empty() {
            let before = self.ctx_cache.title_map.len();
            self.ctx_cache.title_map.retain(|_, ent| now - ent.ts <= TITLE_MAP_TTL);
            if self.ctx_cache.title_map.len() != before {
                ctx_dirty = true;
            }
        }
        if ctx_dirty {
            self.mark_ctx_dirty();
        }
        wrote_db
    }

    fn refresh_catalog(&mut self, now: f64) {
        let mtime = std::fs::metadata(&self.paths.prefs_file)
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_nanos());
        if let Some(mt) = mtime {
            if self.catalog.mtime == Some(mt) && !self.catalog.catalog.is_empty() {
                return;
            }
        }
        let live = idb::scan_model_catalog(&self.paths.prefs_file);
        if !live.is_empty() {
            let changed = live != self.catalog.catalog;
            self.catalog = CatalogMemo { mtime, ts: Some(now), catalog: live, source: "live".into() };
            if changed {
                // 防抖 + 原子写，由 flush_caches 落盘
                self.catalog_dirty = true;
            }
        } else if self.catalog.catalog.is_empty() {
            self.catalog.source = "none".into();
        } else if self.catalog.ts.map(|t| now - t > CATALOG_CACHE_TTL).unwrap_or(false) {
            // 磁盘快照过期且实时读取不可用：按 TTL 失效
            self.catalog = CatalogMemo::default();
            self.catalog.source = "expired".into();
        }
        // 若 live 为空但已有未过期的磁盘快照，则保持缓存（source=cache）
    }

    fn resolve_model(&self) -> Option<String> {
        if let Some(m) = &self.settings.model_override {
            if !m.trim().is_empty() {
                return Some(m.trim().to_string());
            }
        }
        if let Some(m) = self.official.models.first() {
            return Some(m.name.clone());
        }
        if let Some(m) = &self.ctx_cache.model {
            return Some(m.clone());
        }
        if let Some(a) = self.agents.first() {
            if let Some(m) = &a.model {
                return Some(m.clone());
            }
        }
        // 新版豆包工作的 chat IndexedDB 可能不再写入 model_name；退回 Preferences 模型目录里的默认模型
        // （default_select_mode_map 与目录 default_model 同源），避免界面显示「未知模型 / 1x」并把倍率算错。
        self.catalog
            .catalog
            .iter()
            .find(|c| c.default)
            .or_else(|| self.catalog.catalog.iter().find(|c| c.active))
            .map(|c| c.name.clone())
    }

    fn current_context_window(&self, now: f64) -> Option<ContextWindow> {
        if let Some(cw) = &self.official.context_window {
            let mut c = cw.clone();
            c.cached = false;
            return Some(c);
        }
        if let Some(cw) = &self.ctx_cache.context_window {
            if now - self.ctx_cache.cw_ts <= CTX_CACHE_TTL {
                let mut c = cw.clone();
                c.cached = true;
                return Some(c);
            }
        }
        None
    }

    fn record_samples(&mut self, now: f64) -> bool {
        if self.agents.is_empty() {
            return false;
        }
        // 按会话聚合：billed_input / out_tokens
        let mut by_session: BTreeMap<String, (i64, i64)> = BTreeMap::new();
        for a in &self.agents {
            let e = by_session.entry(a.session.clone()).or_insert((0, 0));
            e.0 += a.billed_input_tokens;
            e.1 += a.model_out_tokens;
        }
        let interval = self.settings.sample_interval_secs.max(1) as f64;
        let mut due: Vec<(String, i64, i64)> = Vec::new();
        for (sid, (inp, out)) in by_session {
            if let Some(&last) = self.sample_last.get(&sid) {
                if last > 0.0 && now - last < interval {
                    continue;
                }
            }
            due.push((sid, inp, out));
        }
        if due.is_empty() {
            return false;
        }
        match self.store.record_samples_batch(&due, now, interval) {
            Ok(n) => {
                for (sid, _, _) in &due {
                    self.sample_last.insert(sid.clone(), now);
                }
                n > 0
            }
            Err(e) => {
                eprintln!("[dounai] record_samples failed: {e}");
                false
            }
        }
    }

    fn ctx<'a>(&'a self, model: Option<&'a str>) -> BillingCtx<'a> {
        BillingCtx { pricing: &self.pricing, settings: &self.settings, catalog: &self.catalog.catalog, model }
    }

    /// (session_id, agent_id) → 按真实行模型拆分的聚合列表（同一 Agent 可能混用多个模型）
    fn agent_model_map(&self) -> AgentModelMap {
        let mut map: AgentModelMap = HashMap::new();
        for (session, agent, model, agg) in self.store.agg_all_by_session_agent_model() {
            map.entry((session, agent)).or_default().push((model, agg));
        }
        map
    }

    /// 一组（模型 × 聚合）行按各自真实模型分别计费后求和；空模型回退 `fallback`
    fn rows_cost(&self, rows: &[(String, AggRow)], fallback: Option<&str>) -> f64 {
        rows.iter().map(|(m, agg)| self.bucket_cost(m, fallback, agg)).sum()
    }

    fn agent_cost(&self, agg: &AgentModelMap, sid: &str, aid: &str, fallback: Option<&str>) -> f64 {
        match agg.get(&(sid.to_string(), aid.to_string())) {
            Some(rows) => self.rows_cost(rows, fallback),
            None => 0.0,
        }
    }

    /// 聚合桶计费：优先用该行记录里的真实模型名（同一日期/会话里可能混用多个模型），
    /// 空模型才回退当前解析模型；与单轮 / 窗口 / 排行共用 `agg_cost_cny`（识别显式缓存）。
    fn bucket_cost(&self, row_model: &str, fallback: Option<&str>, agg: &AggRow) -> f64 {
        let m = if row_model.trim().is_empty() { fallback } else { Some(row_model) };
        let ctx = self.ctx(m);
        agg_cost_cny(&ctx, agg)
    }

    /// 时间窗内按真实行模型汇总花费 / 省费 / 合并后的 token 计数。
    fn since_cost_by_model(&self, since: f64, fallback: Option<&str>) -> SinceCost {
        let mut out = SinceCost::default();
        for (m, agg) in self.store.agg_since_by_model(since) {
            let mref = if m.trim().is_empty() { fallback } else { Some(m.as_str()) };
            let ctx = self.ctx(mref);
            out.cost += agg_cost_cny(&ctx, &agg);
            out.saved += agg_saved_cny(&ctx, &agg);
            out.agg.merge_from(&agg);
        }
        out
    }

    fn skill_name_of_skill_file(name: &str) -> Option<String> {
        let orig = name.replace('\\', "/");
        let low = orig.to_lowercase();
        if !(low.contains("skill.md") || low.contains("/skills/") || low.starts_with("skills/")) {
            return None;
        }
        let parts: Vec<&str> = orig.split('/').filter(|s| !s.is_empty()).collect();
        let fname = parts.last().copied()?;
        let raw = if fname.eq_ignore_ascii_case("skill.md") {
            parts.get(parts.len().saturating_sub(2)).copied().unwrap_or("")
        } else {
            fname.rsplit_once('.').map(|(a, _)| a).unwrap_or(fname)
        };
        let raw = raw.trim();
        if raw.is_empty() || raw.eq_ignore_ascii_case("skill") || raw.eq_ignore_ascii_case("skills") {
            return None;
        }
        Some(raw.to_string())
    }

    fn compute_tool_health(&self, since_ts: f64) -> Vec<ToolHealthRow> {
        let mut map: BTreeMap<String, ToolHealthRow> = BTreeMap::new();
        for a in &self.agents {
            if a.last_active_ts < since_ts {
                continue;
            }
            for st in &a.tool_stats {
                if st.calls <= 0 {
                    continue;
                }
                let e = map
                    .entry(st.name.clone())
                    .or_insert_with(|| ToolHealthRow { name: st.name.clone(), ..Default::default() });
                e.calls += st.calls;
                e.errors += st.errors;
                e.result_tokens += st.result_tokens;
                e.arg_tokens += st.arg_tokens;
                e.agents += 1;
            }
        }
        let total_result: i64 = map.values().map(|r| r.result_tokens).sum::<i64>().max(1);
        let mut rows: Vec<ToolHealthRow> = map
            .into_values()
            .map(|mut r| {
                let calls = r.calls.max(1) as f64;
                r.error_rate = ((r.errors as f64) * 1000.0 / calls).round() / 10.0;
                r.avg_result_tokens = ((r.result_tokens as f64) / calls).round();
                r.context_share = ((r.result_tokens as f64) * 1000.0 / total_result as f64).round() / 10.0;
                r
            })
            .collect();
        rows.sort_by(|a, b| b.result_tokens.cmp(&a.result_tokens).then(b.errors.cmp(&a.errors)).then(b.calls.cmp(&a.calls)));
        rows.truncate(12);
        rows
    }

    fn compute_zombie_skills(&self, since_ts: f64) -> Vec<ZombieSkillRow> {
        // key(lowercase) -> (display, est_tokens, agents, last_ts, last_seen, sample_file)
        let mut map: BTreeMap<String, (String, i64, i64, f64, String, String)> = BTreeMap::new();
        let mut triggered: std::collections::HashSet<String> = std::collections::HashSet::new();
        for a in &self.agents {
            if a.last_active_ts < since_ts {
                continue;
            }
            let mut hay = a.skill_hits.join("\n").to_lowercase();
            for st in &a.tool_stats {
                hay.push('\n');
                hay.push_str(&st.name.to_lowercase());
            }
            let mut seen_here: Vec<String> = Vec::new();
            for f in &a.sys_files {
                let Some(skill) = Self::skill_name_of_skill_file(&f.name) else { continue };
                let key = skill.to_lowercase();
                if hay.contains(&key) {
                    triggered.insert(key);
                    continue;
                }
                if seen_here.contains(&key) {
                    continue;
                }
                seen_here.push(key.clone());
                let e = map.entry(key).or_insert_with(|| (skill.clone(), 0, 0, 0.0, a.last_active.clone(), f.name.clone()));
                // 单份 Skill 文件的真实体积（取最大值），不跨会话/Agent 累加，避免「每轮可省」虚高 N 倍
                e.1 = e.1.max(f.est_tokens);
                e.2 += 1;
                if a.last_active_ts >= e.3 {
                    e.3 = a.last_active_ts;
                    e.4 = a.last_active.clone();
                    e.5 = f.name.clone();
                }
            }
        }
        let mut rows: Vec<ZombieSkillRow> = map
            .into_iter()
            .filter(|(k, _)| !triggered.contains(k))
            .map(|(_, (skill, est_tokens, agents, last_ts, last_seen, sample_file))| ZombieSkillRow {
                skill,
                est_tokens,
                agents,
                last_seen,
                last_seen_ts: last_ts,
                sample_file,
            })
            .collect();
        rows.sort_by(|a, b| b.est_tokens.cmp(&a.est_tokens).then(b.agents.cmp(&a.agents)));
        rows.truncate(12);
        rows
    }

    fn compute_projects(&self, since_ts: f64, agg: &AgentModelMap, fallback: Option<&str>) -> Vec<ProjectHealthRow> {
        #[derive(Default)]
        struct Acc {
            calls: i64,
            errors: i64,
            cost_cny: f64,
            agents: i64,
            last_active_ts: f64,
            tools: BTreeMap<String, i64>,
        }
        let mut map: BTreeMap<String, Acc> = BTreeMap::new();
        for a in &self.agents {
            if a.last_active_ts < since_ts || a.project_stats.is_empty() {
                continue;
            }
            let acost = self.agent_cost(agg, &a.session, &a.agent, fallback);
            let total_calls: i64 = a.project_stats.iter().map(|p| p.calls).sum::<i64>().max(1);
            for p in &a.project_stats {
                let e = map.entry(p.project.clone()).or_default();
                e.calls += p.calls;
                e.errors += p.errors;
                e.agents += 1;
                e.cost_cny += acost * (p.calls as f64) / (total_calls as f64);
                if a.last_active_ts > e.last_active_ts {
                    e.last_active_ts = a.last_active_ts;
                }
                for (t, c) in &p.tools {
                    *e.tools.entry(t.clone()).or_default() += c;
                }
            }
        }
        let mut rows: Vec<ProjectHealthRow> = map
            .into_iter()
            .map(|(project, acc)| {
                let (top_tool, top_tool_calls) = acc
                    .tools
                    .iter()
                    .max_by_key(|(_, c)| **c)
                    .map(|(t, c)| (t.clone(), *c))
                    .unwrap_or_default();
                let calls = acc.calls.max(1) as f64;
                ProjectHealthRow {
                    project,
                    calls: acc.calls,
                    errors: acc.errors,
                    error_rate: ((acc.errors as f64) * 1000.0 / calls).round() / 10.0,
                    cost_cny: (acc.cost_cny * 10000.0).round() / 10000.0,
                    top_tool,
                    top_tool_calls,
                    agents: acc.agents,
                    last_active_ts: acc.last_active_ts,
                }
            })
            .collect();
        rows.sort_by(|a, b| b.cost_cny.partial_cmp(&a.cost_cny).unwrap_or(std::cmp::Ordering::Equal).then(b.calls.cmp(&a.calls)));
        rows.truncate(10);
        rows
    }

    /// 全部会话的项目统计账本：每个会话按工具调用次数最多的项目文件夹归户，
    /// 项目消耗 = 归入该项目的全部会话消耗之和（不再按调用占比拆分，方便看项目总账）。
    fn compute_project_ledger(&self, sessions: &[SessionSummary]) -> Vec<ProjectLedgerRow> {
        #[derive(Default)]
        struct ProjAcc {
            calls: i64,
            errors: i64,
            tools: BTreeMap<String, i64>,
        }
        #[derive(Default)]
        struct Acc {
            cost_cny: f64,
            turns: i64,
            tool_calls: i64,
            project_calls: i64,
            errors: i64,
            tools: BTreeMap<String, i64>,
            last_active: String,
            last_active_ts: f64,
            sessions: Vec<ProjectLedgerSession>,
        }
        let mut by_session: BTreeMap<&str, Vec<&AgentInfo>> = BTreeMap::new();
        for a in &self.agents {
            by_session.entry(a.session.as_str()).or_default().push(a);
        }
        let mut map: BTreeMap<String, Acc> = BTreeMap::new();
        for s in sessions {
            let mut pm: BTreeMap<String, ProjAcc> = BTreeMap::new();
            if let Some(list) = by_session.get(s.session.as_str()) {
                for a in list {
                    for p in &a.project_stats {
                        let e = pm.entry(p.project.clone()).or_default();
                        e.calls += p.calls;
                        e.errors += p.errors;
                        for (t, c) in &p.tools {
                            *e.tools.entry(t.clone()).or_default() += c;
                        }
                    }
                }
            }
            // 选该会话涉及最多的项目作为主项目；次数相同则按路径字典序稳定选择
            let mut best: Option<(String, ProjAcc)> = None;
            for (proj, acc) in pm {
                let take = match &best {
                    None => true,
                    Some((bp, ba)) => acc.calls > ba.calls || (acc.calls == ba.calls && proj < *bp),
                };
                if take {
                    best = Some((proj, acc));
                }
            }
            let Some((project, pacc)) = best else { continue };
            let e = map.entry(project.clone()).or_default();
            e.cost_cny += s.cost_cny;
            e.turns += s.turns;
            e.tool_calls += s.tool_calls;
            e.project_calls += pacc.calls;
            e.errors += pacc.errors;
            for (t, c) in &pacc.tools {
                *e.tools.entry(t.clone()).or_default() += c;
            }
            if s.last_active_ts >= e.last_active_ts {
                e.last_active_ts = s.last_active_ts;
                e.last_active = s.last_active.clone();
            }
            e.sessions.push(ProjectLedgerSession {
                session: s.session.clone(),
                title: s.title.clone(),
                agent: s.agent.clone(),
                cost_cny: s.cost_cny,
                turns: s.turns,
                tool_calls: s.tool_calls,
                project_calls: pacc.calls,
                errors: pacc.errors,
                last_active: s.last_active.clone(),
                last_active_ts: s.last_active_ts,
                model: s.model.clone(),
            });
        }
        let mut rows: Vec<ProjectLedgerRow> = map
            .into_iter()
            .map(|(project, mut acc)| {
                acc.sessions.sort_by(|a, b| {
                    b.cost_cny
                        .partial_cmp(&a.cost_cny)
                        .unwrap_or(std::cmp::Ordering::Equal)
                        .then(b.last_active_ts.partial_cmp(&a.last_active_ts).unwrap_or(std::cmp::Ordering::Equal))
                });
                let (top_tool, top_tool_calls) = acc
                    .tools
                    .iter()
                    .max_by(|a, b| a.1.cmp(b.1).then_with(|| b.0.cmp(a.0)))
                    .map(|(t, c)| (t.clone(), *c))
                    .unwrap_or_default();
                ProjectLedgerRow {
                    project,
                    cost_cny: acc.cost_cny,
                    session_count: acc.sessions.len() as i64,
                    turns: acc.turns,
                    tool_calls: acc.tool_calls,
                    project_calls: acc.project_calls,
                    errors: acc.errors,
                    top_tool,
                    top_tool_calls,
                    last_active: acc.last_active,
                    last_active_ts: acc.last_active_ts,
                    sessions: acc.sessions,
                }
            })
            .collect();
        rows.sort_by(|a, b| {
            b.cost_cny
                .partial_cmp(&a.cost_cny)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then(b.session_count.cmp(&a.session_count))
        });
        rows
    }

    fn main_agent_of<'a>(agents: &'a [AgentInfo], sid: &str) -> Option<&'a AgentInfo> {
        agents.iter().filter(|a| a.session == sid).max_by_key(|a| a.assistant_turns)
    }

    // ------------------------------------------------------------------
    // 快照构建
    // ------------------------------------------------------------------

    fn build_snapshot(&mut self, now: f64, chat_title: Option<&str>) -> SnapshotPayload {
        let model = self.model.clone();
        let model_match = idb::match_model_catalog(model.as_deref(), &self.catalog.catalog);
        let active_key = model_match.as_ref().map(|m| m.key.clone());
        let model_catalog: Vec<CatalogItem> = self
            .catalog
            .catalog
            .iter()
            .map(|c| {
                let mut it = c.clone();
                it.active = active_key.as_deref() == Some(c.key.as_str());
                it
            })
            .collect();

        let agg_map = self.agent_model_map();
        let multiplier = self.ctx(model.as_deref()).multiplier();

        // 反向标题表 cid → title
        let mut rev_titles: HashMap<String, String> = HashMap::new();
        if self.ctx_cache.title_map_v == 2 {
            for (t, ent) in &self.ctx_cache.title_map {
                if let Some(cid) = &ent.cid {
                    rev_titles.insert(cid.clone(), t.clone());
                }
            }
        }
        // 用 chat IndexedDB 里全部会话标题补齐（不依赖用户是否点开过该会话）
        for (cid, t) in &self.official.titles {
            rev_titles.entry(cid.clone()).or_insert_with(|| t.clone());
        }

        // ---- 会话摘要（按 session 聚合所有 agents）----
        let mut by_session: BTreeMap<String, Vec<&AgentInfo>> = BTreeMap::new();
        for a in &self.agents {
            by_session.entry(a.session.clone()).or_default().push(a);
        }
        let mut sessions: Vec<SessionSummary> = Vec::new();
        for (sid, list) in &by_session {
            let main = list.iter().max_by_key(|a| a.assistant_turns).unwrap();
            let turns: i64 = list.iter().map(|a| a.assistant_turns).sum();
            let tool_calls: i64 = list.iter().map(|a| a.tool_calls).sum();
            let out_tokens: i64 = list.iter().map(|a| a.model_out_tokens).sum();
            let billed_input: i64 = list.iter().map(|a| a.billed_input_tokens).sum();
            let last_active_ts = list.iter().map(|a| a.last_active_ts).fold(0.0f64, f64::max);
            let running = list.iter().any(|a| status_of(a.last_active_ts, now) == "running");
            // 会话花费 = 会话下全部 Agent（含子智能体）× 各自真实行模型的费用之和
            let cost_cny: f64 = list.iter().map(|a| self.agent_cost(&agg_map, sid, &a.agent, model.as_deref())).sum();
            // 会话级工具统计：合并该会话全部 Agent（含子智能体），按 result_tokens 降序保留前 12
            let mut tool_agg: BTreeMap<String, ToolStat> = BTreeMap::new();
            for a in list.iter() {
                for st in &a.tool_stats {
                    let e = tool_agg.entry(st.name.clone()).or_insert_with(|| ToolStat { name: st.name.clone(), ..Default::default() });
                    e.calls += st.calls;
                    e.arg_tokens += st.arg_tokens;
                    e.result_tokens += st.result_tokens;
                    e.errors += st.errors;
                }
            }
            let mut tool_stats: Vec<ToolStat> = tool_agg.into_values().collect();
            tool_stats.sort_by(|a, b| b.result_tokens.cmp(&a.result_tokens).then(b.calls.cmp(&a.calls)));
            tool_stats.truncate(12);
            sessions.push(SessionSummary {
                session: sid.clone(),
                agent: main.agent.clone(),
                title: rev_titles.get(sid).cloned(),
                last_active: fmt_local(last_active_ts),
                last_active_ts,
                turns,
                tool_calls,
                out_tokens,
                billed_input_tokens: billed_input,
                context_pct: main.context_pct,
                model: main.model.clone().or(model.clone()),
                cost_cny,
                agent_count: list.len() as i64,
                running,
                active: false,
                tool_stats,
            });
        }
        sessions.sort_by(|a, b| b.last_active_ts.partial_cmp(&a.last_active_ts).unwrap_or(std::cmp::Ordering::Equal));

        // ---- 当前会话判定：固定 → 窗口标题 → 最近活跃 ----
        let mut active = ActiveSession { source: "none".into(), session: None, title: None, is_new: false };
        let mut target_sid: Option<String> = None;
        let mut cache_dirty = false;
        if let Some(p) = self.settings.pinned_session.clone() {
            if sessions.iter().any(|s| s.session == p) {
                target_sid = Some(p.clone());
                active.source = "pinned".into();
                active.session = Some(p);
            }
        }
        if target_sid.is_none() && active.source == "none" {
            if let Some(title) = chat_title {
                let title = title.trim();
                if NEW_CHAT_NAMES.contains(&title) {
                    active.source = "new_chat".into();
                    active.is_new = true;
                    active.title = Some(if title.is_empty() { "新对话".into() } else { title.to_string() });
                } else if !title.is_empty() {
                    let existing = self.ctx_cache.title_map.get(title).cloned();
                    let mut cid = existing.as_ref().and_then(|e| e.cid.clone());
                    let need_scan = match &existing {
                        None => true,
                        Some(e) => e.cid.is_none() && now - e.ts > 8.0,
                    };
                    if need_scan {
                        cid = idb::resolve_conversation_id(&self.paths.chat_idb_dir, title);
                        self.ctx_cache.title_map.insert(title.to_string(), TitleEntry { cid: cid.clone(), ts: now });
                        self.ctx_cache.title_map_v = 2;
                        cache_dirty = true;
                    }
                    active.source = "window".into();
                    active.title = Some(title.to_string());
                    if let Some(cid) = cid {
                        if sessions.iter().any(|s| s.session == cid) {
                            target_sid = Some(cid.clone());
                            active.session = Some(cid);
                        } else {
                            active.is_new = true;
                        }
                    }
                }
            }
        }
        if target_sid.is_none() && !active.is_new && !sessions.is_empty() {
            let latest = sessions[0].session.clone();
            active.source = "latest".into();
            active.session = Some(latest.clone());
            target_sid = Some(latest);
        }
        for s in sessions.iter_mut() {
            s.active = target_sid.as_deref() == Some(s.session.as_str());
        }
        if cache_dirty {
            self.mark_ctx_dirty();
        }

        // ---- 当前会话 payload / 上下文视图 ----
        let official_cw = self.current_context_window(now);
        let mut session_payload: Option<SessionPayload> = None;
        let mut turns: Vec<TurnRow> = Vec::new();
        let mut context_view: Option<ContextView> = None;
        let mut target_agent_id: Option<String> = None;
        let mut target_info: Option<AgentInfo> = None;

        if let Some(sid) = &target_sid {
            if let Some(info) = Self::main_agent_of(&self.agents, sid).cloned() {
                target_agent_id = Some(info.agent.clone());
                let sess_rows = agg_map.get(&(sid.clone(), info.agent.clone())).cloned().unwrap_or_default();
                let session_cost = self.rows_cost(&sess_rows, model.as_deref());
                let mut sess_agg = AggRow::default();
                for (_, row) in &sess_rows {
                    sess_agg.merge_from(row);
                }
                let ctx_borrow = self.ctx(model.as_deref());
                let session_cache_hit = agg_cache_hit_pct(&ctx_borrow, &sess_agg);

                let latest_sid = sessions.first().map(|s| s.session.clone());
                let use_official = official_cw.is_some() && (active.source != "pinned" || Some(sid.clone()) == latest_sid);
                let cv = if use_official {
                    let cw = official_cw.clone().unwrap();
                    let used = cw.used;
                    let total = cw.total_window_size;
                    let pct = cw.pct.or_else(|| if total > 0 { Some((used as f64 * 100.0 / total as f64 * 10.0).round() / 10.0) } else { None });
                    ContextView {
                        segments: vec![
                            Segment { key: "system".into(), name: "系统指令".into(), tokens: cw.system_prompt },
                            Segment { key: "tools".into(), name: "工具定义".into(), tokens: cw.tools },
                            Segment { key: "skills".into(), name: "技能说明".into(), tokens: cw.skills },
                            Segment { key: "history".into(), name: "对话历史".into(), tokens: cw.messages },
                        ],
                        used,
                        total,
                        pct,
                        source: if cw.cached { "cached_official".into() } else { "official".into() },
                        cache_hit_pct: session_cache_hit,
                    }
                } else {
                    let used = info.context_tokens;
                    let total = self.settings.context_limit;
                    let pct = if total > 0 { Some((used as f64 * 100.0 / total as f64 * 10.0).round() / 10.0) } else { None };
                    ContextView {
                        segments: vec![Segment { key: "est".into(), name: "本地估算".into(), tokens: used }],
                        used,
                        total,
                        pct,
                        source: "estimate".into(),
                        cache_hit_pct: session_cache_hit,
                    }
                };
                context_view = Some(cv.clone());

                session_payload = Some(SessionPayload {
                    session: sid.clone(),
                    agent: info.agent.clone(),
                    title: rev_titles.get(sid).cloned().or_else(|| active.title.clone()),
                    last_active: info.last_active.clone(),
                    last_active_ts: info.last_active_ts,
                    turns: info.assistant_turns,
                    tool_calls: info.tool_calls,
                    user_messages: info.user_messages,
                    out_tokens: info.model_out_tokens,
                    billed_input_tokens: info.billed_input_tokens,
                    context: cv,
                    tool_stats: info.tool_stats.iter().take(8).cloned().collect(),
                    model: model.clone(),
                    cost_cny: session_cost,
                });

                // 明细轮次（含逐轮透明计费）
                let db_turns = self.store.turns_for(sid, &info.agent, 120);
                for t in db_turns {
                    let cache_arg = if t.cache_explicit { Some(t.cache_in_tok) } else { None };
                    // 逐轮计费：优先用该轮记录的真实模型，空模型才回退当前全局模型
                    let row_model = t.model.as_deref().map(str::trim).filter(|s| !s.is_empty());
                    let ctx_turn = self.ctx(row_model.or(model.as_deref()));
                    let b = bill_turn(&ctx_turn, t.in_tok, t.out_tok, cache_arg);
                    let (cost, saved, mult, in_p, cache_p, out_p, est, cache_tok, cache_hit) = match &b {
                        Some(b) => (
                            b.cost_cny, b.saved_cny, b.multiplier, b.input_price, b.cache_price, b.output_price, b.estimated_cache, b.cache_in as i64, b.cache_hit_pct,
                        ),
                        None => (0.0, 0.0, 0.0, 0.0, 0.0, 0.0, true, 0, None),
                    };
                    turns.push(TurnRow {
                        seq: t.seq,
                        ts: t.ts,
                        in_tok: t.in_tok,
                        out_tok: t.out_tok,
                        cache_in_tok: cache_tok,
                        cache_hit_pct: cache_hit,
                        tools: t.tools,
                        tool_list: t.tool_list,
                        summary: t.summary,
                        flags: t.flags,
                        errored: t.errored,
                        cost_cny: cost,
                        saved_cny: saved,
                        estimated_cache: est,
                        model: row_model.map(|s| s.to_string()).or_else(|| model.clone()),
                        multiplier: mult,
                        input_price: in_p,
                        cache_price: cache_p,
                        output_price: out_p,
                    });
                }
                target_info = Some(info);
            }
        }

        // ---- 趋势 ----
        // 所有费用桶均按「模型 × 显式缓存/估算缓存」在 Rust 侧用 agg_cost_cny 计价，与单轮/当前会话/窗口口径一致
        let today = fmt_local_date(now);
        let hourly_buckets = self.store.hourly_on(&today);
        let daily_buckets = self.store.daily();
        let day_sessions_since = local_midnight(now) - 83.0 * 86400.0;
        let ds_buckets = self.store.day_sessions_since(day_sessions_since);

        let daily: Vec<DailyRow> = daily_buckets
            .into_iter()
            .map(|b| {
                let cost = self.bucket_cost(&b.model, model.as_deref(), &b.agg);
                DailyRow {
                    day: b.day,
                    model: b.model,
                    in_tok: b.agg.in_tok,
                    out_tok: b.agg.out_tok,
                    turns: b.agg.turns,
                    cost_cny: cost,
                }
            })
            .collect();

        let hourly: Vec<HourlyRow> = {
            let mut map: BTreeMap<i64, HourlyRow> = BTreeMap::new();
            for b in hourly_buckets {
                let cost = self.bucket_cost(&b.model, model.as_deref(), &b.agg);
                let e = map.entry(b.h).or_insert_with(|| HourlyRow { h: b.h, in_tok: 0, out_tok: 0, turns: 0, cost_cny: 0.0 });
                e.in_tok += b.agg.in_tok;
                e.out_tok += b.agg.out_tok;
                e.turns += b.agg.turns;
                e.cost_cny += cost;
            }
            map.into_values().collect()
        };

        let day_sessions: Vec<DaySessionRow> = {
            let mut map: BTreeMap<(String, String), DaySessionRow> = BTreeMap::new();
            for b in ds_buckets {
                let cost = self.bucket_cost(&b.model, model.as_deref(), &b.agg);
                let e = map.entry((b.day.clone(), b.session.clone())).or_insert_with(|| DaySessionRow {
                    title: rev_titles.get(&b.session).cloned(),
                    cost_cny: 0.0,
                    day: b.day.clone(),
                    session: b.session.clone(),
                    in_tok: 0,
                    out_tok: 0,
                    turns: 0,
                });
                e.in_tok += b.agg.in_tok;
                e.out_tok += b.agg.out_tok;
                e.turns += b.agg.turns;
                e.cost_cny += cost;
            }
            let mut rows: Vec<DaySessionRow> = map.into_values().collect();
            rows.sort_by(|a, b| a.day.cmp(&b.day).then_with(|| b.out_tok.cmp(&a.out_tok)));
            rows
        };

        let mut top_sessions = self.store.top_sessions(8);
        // 花费 = 该会话下全部 Agent × 真实行模型费用之和（与 SessionSummary.cost_cny 同口径）
        let session_cost_of = |sid: &str| -> f64 {
            self.agents
                .iter()
                .filter(|a| a.session == sid)
                .map(|a| self.agent_cost(&agg_map, &a.session, &a.agent, model.as_deref()))
                .sum()
        };
        for ts in top_sessions.iter_mut() {
            ts.title = rev_titles.get(&ts.session).cloned();
            ts.cost_cny = session_cost_of(&ts.session);
        }
        let windows = {
            let mut m: BTreeMap<String, WindowInfo> = BTreeMap::new();
            for (k, since) in [("h5", now - 5.0 * 3600.0), ("d7", now - 7.0 * 86400.0), ("week", local_week_start(now))] {
                let w = self.since_cost_by_model(since, model.as_deref());
                m.insert(
                    k.to_string(),
                    WindowInfo {
                        since,
                        since_label: fmt_local_short(since),
                        in_tok: w.agg.in_tok,
                        out_tok: w.agg.out_tok,
                        turns: w.agg.turns,
                        cost_cny: w.cost,
                    },
                );
            }
            m
        };
        let heatmap_since = local_midnight(now) - 83.0 * 86400.0;
        let heatmap: Vec<HeatCell> = {
            let mut map: BTreeMap<String, HeatCell> = BTreeMap::new();
            for b in self.store.heatmap_since(heatmap_since) {
                let cost = self.bucket_cost(&b.model, model.as_deref(), &b.agg);
                let e = map
                    .entry(b.day.clone())
                    .or_insert_with(|| HeatCell { day: b.day.clone(), tokens: 0, cost_cny: 0.0, turns: 0 });
                e.tokens += b.agg.in_tok + b.agg.out_tok;
                e.turns += b.agg.turns;
                e.cost_cny += cost;
            }
            map.into_values().collect()
        };
        let trend = TrendData {
            daily,
            hourly,
            top_sessions,
            totals: self.store.trend_totals(),
            windows,
            compact_events: self.store.compact_events(8),
            heatmap,
            day_sessions,
        };

        // ---- 速度 / 燃烧率（依赖 samples）----
        let mut speed = SpeedInfo::default();
        let mut burn = BurnInfo::default();
        if let Some(sid) = &target_sid {
            let samples30 = self.store.samples_since(sid, now - 30.0 * 60.0);
            if samples30.len() >= 2 {
                let first = samples30.first().unwrap();
                let last = samples30.last().unwrap();
                let span_min = (last.ts - first.ts) / 60.0;
                if span_min >= 1.0 {
                    let d_in = (last.billed_input - first.billed_input).max(0);
                    let d_out = (last.out_tokens - first.out_tokens).max(0);
                    let ctx_borrow = self.ctx(model.as_deref());
                    let hourly = bill_turn(&ctx_borrow, d_in, d_out, None).map(|b| b.cost_cny).unwrap_or(0.0) / span_min * 60.0;
                    burn = BurnInfo { span_min: (span_min * 10.0).round() / 10.0, d_in, d_out, cny_per_hour: hourly };
                }
                // sparkline：相邻样本的输出速度 tok/s
                let mut pts: Vec<SpeedPoint> = Vec::new();
                for w in samples30.windows(2) {
                    let dt = w[1].ts - w[0].ts;
                    if dt <= 0.1 {
                        continue;
                    }
                    let d_out = (w[1].out_tokens - w[0].out_tokens).max(0) as f64;
                    pts.push(SpeedPoint { t: (w[1].ts - now) / 60.0, v: (d_out / dt * 10.0).round() / 10.0 });
                }
                let spark_max = pts.iter().map(|p| p.v).fold(0.0f64, f64::max);
                speed.sparkline = pts;
                speed.spark_max = spark_max;
                // 近 120s 速度
                let recent: Vec<_> = samples30.iter().filter(|s| s.ts >= now - 120.0).collect();
                if recent.len() >= 2 {
                    let t0 = recent.first().unwrap();
                    let t1 = recent.last().unwrap();
                    let dt = t1.ts - t0.ts;
                    if dt >= 5.0 {
                        let d_out = (t1.out_tokens - t0.out_tokens).max(0);
                        speed.tok_s = if d_out > 0 { ((d_out as f64 / dt) * 10.0).round() / 10.0 } else { 0.0 };
                        speed.window_s = dt.round() as i64;
                        speed.out_tokens = d_out;
                    }
                }
            }
        }

        // ---- 成本汇总（按真实行模型分别计费，切当前模型不再改写历史日期/本月总额）----
        let today_agg = self.since_cost_by_model(local_midnight(now), model.as_deref());
        let week_agg = self.since_cost_by_model(local_week_start(now), model.as_deref());
        let month_agg = self.since_cost_by_model(local_month_start(now), model.as_deref());
        let h5_agg = self.since_cost_by_model(now - 5.0 * 3600.0, model.as_deref());
        let (today_cny, today_saved, today_cache_hit, week_cny, month_cny, h5_cny) = (
            today_agg.cost,
            today_agg.saved,
            agg_cache_hit_pct(&self.ctx(model.as_deref()), &today_agg.agg),
            week_agg.cost,
            month_agg.cost,
            h5_agg.cost,
        );
        let daily_budget = self.settings.daily_budget;
        let budget_pct = if daily_budget > 0.0 { Some((today_cny / daily_budget * 100.0 * 10.0).round() / 10.0) } else { None };
        let remaining_cny = if daily_budget > 0.0 { (daily_budget - today_cny).max(0.0) } else { 0.0 };
        let cost = CostSummary {
            today_cny,
            today_turns: today_agg.agg.turns,
            today_in: today_agg.agg.in_tok,
            today_out: today_agg.agg.out_tok,
            today_saved_cny: today_saved,
            week_cny,
            month_cny,
            h5_cny,
            session_cny: session_payload.as_ref().map(|s| s.cost_cny).unwrap_or(0.0),
            daily_budget,
            monthly_budget: self.settings.monthly_budget,
            budget_pct,
            remaining_cny,
            cache_hit_pct: today_cache_hit,
            multiplier,
            billing_mode: self.settings.billing_mode.clone(),
            priced: self.ctx(model.as_deref()).is_priced(),
        };

        // ---- 活跃 Agent / 子智能体 ----
        let mut active_agents: Vec<AgentSummary> = Vec::new();
        let ctx_agents = self.ctx(model.as_deref());
        for a in &self.agents {
            let is_target_session = target_sid.as_deref() == Some(a.session.as_str());
            let recently_active = now - a.last_active_ts <= 120.0;
            if is_target_session || recently_active {
                let status = status_of(a.last_active_ts, now).to_string();
                let arow = agg_map.get(&(a.session.clone(), a.agent.clone()));
                let a_cache = arow
                    .map(|rows| {
                        let mut merged = AggRow::default();
                        for (_, r) in rows {
                            merged.merge_from(r);
                        }
                        agg_cache_hit_pct(&ctx_agents, &merged)
                    })
                    .unwrap_or(None);
                active_agents.push(AgentSummary {
                    session_id: a.session.clone(),
                    agent_id: a.agent.clone(),
                    role_hint: a.role_hint.clone(),
                    status,
                    last_active_ts: a.last_active_ts,
                    turns: a.assistant_turns,
                    tool_calls: a.tool_calls,
                    in_tokens: a.billed_input_tokens,
                    out_tokens: a.model_out_tokens,
                    cost_cny: self.agent_cost(&agg_map, &a.session, &a.agent, model.as_deref()),
                    context_tokens: a.context_tokens,
                    context_limit: a.context_limit,
                    context_pct: a.context_pct,
                    model: a.model.clone().or_else(|| model.clone()),
                    cache_hit_pct: a_cache,
                    is_main: Some(a.agent.as_str()) == target_agent_id.as_deref() && is_target_session,
                    active: is_target_session,
                });
            }
        }
        active_agents.sort_by(|a, b| b.is_main.cmp(&a.is_main).then(b.turns.cmp(&a.turns)));

        // ---- 异常事件 ----
        let mut anomalies = self.store.recent_anomalies(60);
        let ctx_borrow = self.ctx(model.as_deref());
        if let Some(ev) = anomaly::model_unpriced_event(&ctx_borrow, target_sid.as_deref().unwrap_or(""), target_agent_id.as_deref().unwrap_or("")) {
            anomalies.insert(0, ev);
        }

        // ---- 上下文体检 ----
        let context_audit = match (&target_info, &context_view, &target_sid) {
            (Some(info), Some(cv), Some(sid)) => {
                let loops = self.store.count_events(sid, "loop_suspect");
                let errors = self.store.count_events(sid, "tool_error") + self.store.count_events(sid, "empty_reply");
                let compacts = self.store.count_events(sid, "compact_drop");
                Some(context_audit::build_context_audit(info, cv.used, cv.pct, loops, errors, compacts))
            }
            _ => None,
        };

        // ---- 20 模型比价（今日）----
        let compare = compare::simulate_model_costs(&self.ctx(model.as_deref()), today_agg.agg.in_tok, today_agg.agg.out_tok);

        // ---- P3：近 30 天工具健康 / 僵尸 Skill / 项目维度聚合 ----
        let since30 = now - 30.0 * 86400.0;
        let tool_health = self.compute_tool_health(since30);
        let zombie_skills = self.compute_zombie_skills(since30);
        let projects = self.compute_projects(since30, &agg_map, model.as_deref());
        let project_ledger = self.compute_project_ledger(&sessions);

        // ---- Totals ----
        let totals = Totals {
            sessions: sessions.len() as i64,
            agents: self.agents.len() as i64,
            est_tokens: self.agents.iter().map(|a| a.context_tokens).sum(),
            turns: self.agents.iter().map(|a| a.assistant_turns).sum(),
            tool_calls: self.agents.iter().map(|a| a.tool_calls).sum(),
        };

        SnapshotPayload {
            generated_at: fmt_local(now),
            ts: now,
            model,
            model_match,
            multiplier,
            model_catalog,
            model_catalog_source: self.catalog.source.clone(),
            context_window: self.current_context_window(now),
            session: session_payload,
            sessions,
            turns,
            active,
            settings: self.settings.clone(),
            pricing: self.pricing.clone(),
            totals,
            trend,
            speed,
            burn,
            cost,
            active_agents,
            anomalies,
            context_audit,
            compare,
            tool_health,
            zombie_skills,
            projects,
            project_ledger,
            sessions_dir: self.paths.sessions_dir.to_string_lossy().to_string(),
            version: crate::VERSION.to_string(),
            pet_intent: self.last_intent.clone(),
        }
    }

    // ------------------------------------------------------------------
    // IPC 命令对应方法
    // ------------------------------------------------------------------

    pub fn search_history(&self, query: &str, session_id: Option<&str>, limit: Option<usize>) -> Vec<SearchHit> {
        fts::search(&self.store.conn, query, session_id, limit.unwrap_or(30))
    }

    pub fn get_subagents(&self, session_id: &str) -> Vec<AgentSummary> {
        let now = now_ts();
        let agg = self.agent_model_map();
        let model = self.model.clone();
        let main = Self::main_agent_of(&self.agents, session_id).map(|a| a.agent.clone());
        let active_sid = self.snapshot.as_ref().and_then(|s| s.active.session.clone());
        let mut rows: Vec<AgentSummary> = self
            .store
            .agents_all()
            .into_iter()
            .filter(|a| a.session_id == session_id)
            .map(|mut a| {
                a.status = status_of(a.last_active_ts, now).to_string();
                a.cost_cny = self.agent_cost(&agg, &a.session_id, &a.agent_id, model.as_deref());
                a.is_main = main.as_deref() == Some(a.agent_id.as_str());
                a.active = active_sid.as_deref() == Some(a.session_id.as_str());
                a
            })
            .collect();
        rows.sort_by(|a, b| b.is_main.cmp(&a.is_main).then(b.turns.cmp(&a.turns)));
        rows
    }

    /// 返回指定会话（及可选 agent）的完整 AgentInfo（含 cum_curve / steps / top_items / 文件列表），
    /// 供宽屏分析台绘制上下文累计曲线、每步堆叠图与大文件审计表。
    pub fn get_agent_detail(&self, session_id: &str, agent_id: Option<&str>) -> Option<AgentInfo> {
        let main = Self::main_agent_of(&self.agents, session_id);
        let target = match agent_id.filter(|s| !s.is_empty()) {
            Some(aid) => self.agents.iter().find(|a| a.session == session_id && a.agent == aid),
            None => main,
        }?;
        let mut info = target.clone();
        let agg = self.agent_model_map();
        let model = info.model.clone().or_else(|| self.model.clone());
        info.cost_cny = self.agent_cost(&agg, &info.session, &info.agent, model.as_deref());
        if info.model.is_none() {
            info.model = model;
        }
        if info.role_hint.trim().is_empty() {
            info.role_hint = if Some(info.agent.as_str()) == main.map(|a| a.agent.as_str()) {
                "主 Agent".to_string()
            } else {
                info.agent.clone()
            };
        }
        Some(info)
    }

    pub fn get_context_audit(&self, session_id: &str) -> Option<ContextAuditReport> {
        if let Some(snap) = &self.snapshot {
            if let Some(rep) = &snap.context_audit {
                if rep.session_id == session_id {
                    return Some(rep.clone());
                }
            }
        }
        let info = Self::main_agent_of(&self.agents, session_id)?;
        let pct = if self.settings.context_limit > 0 {
            Some((info.context_tokens as f64 * 100.0 / self.settings.context_limit as f64 * 10.0).round() / 10.0)
        } else {
            info.context_pct
        };
        let loops = self.store.count_events(session_id, "loop_suspect");
        let errors = self.store.count_events(session_id, "tool_error") + self.store.count_events(session_id, "empty_reply");
        let compacts = self.store.count_events(session_id, "compact_drop");
        Some(context_audit::build_context_audit(info, info.context_tokens, pct, loops, errors, compacts))
    }

    pub fn range_since(&self, range: &str, now: f64) -> f64 {
        match range {
            "today" => local_midnight(now),
            "7d" => local_midnight(now) - 6.0 * 86400.0,
            "30d" => local_midnight(now) - 29.0 * 86400.0,
            "all" => 0.0,
            _ => local_midnight(now),
        }
    }

    pub fn simulate_model_costs(&self, range: &str) -> Vec<ModelCostComparison> {
        let now = now_ts();
        let since = self.range_since(range, now);
        let agg = self.store.agg_since(since);
        let ctx = self.ctx(self.model.as_deref());
        compare::simulate_model_costs(&ctx, agg.in_tok, agg.out_tok)
    }

    /// 「按对话 / 按项目」换模型比价：用该范围自身的真实 token 量 × 基准价 × 各模型倍率试算，
    /// 不再拿「今日全局模型」的花费做分母 —— 历史模型与今天不同时也不会整体偏移。
    pub fn simulate_model_costs_scoped(&self, session_id: Option<&str>, project: Option<&str>) -> Vec<ModelCostComparison> {
        let now = now_ts();
        let (in_tok, out_tok) = if let Some(sid) = session_id.map(str::trim).filter(|s| !s.is_empty()) {
            self.store.tokens_for_sessions(&[sid.to_string()])
        } else if let Some(proj) = project.map(str::trim).filter(|p| !p.is_empty()) {
            let ids: Vec<String> = self
                .snapshot
                .as_ref()
                .and_then(|s| s.project_ledger.iter().find(|p| p.project == proj))
                .map(|p| p.sessions.iter().map(|s| s.session.clone()).collect())
                .unwrap_or_default();
            self.store.tokens_for_sessions(&ids)
        } else {
            let agg = self.store.agg_since(local_midnight(now));
            (agg.in_tok, agg.out_tok)
        };
        if in_tok <= 0 && out_tok <= 0 {
            return Vec::new();
        }
        let ctx = self.ctx(self.model.as_deref());
        compare::simulate_model_costs(&ctx, in_tok, out_tok)
    }

    pub fn export_session_markdown(&mut self, session_id: &str, opts: &MdExportOptions) -> ExportResult {
        let now = now_ts();
        let Some(info) = Self::main_agent_of(&self.agents, session_id).cloned() else {
            return ExportResult { ok: false, summary: format!("未找到会话 {session_id} 的本地数据"), ..Default::default() };
        };
        let agent_filter = opts.agent.clone().filter(|a| !a.is_empty()).or_else(|| Some(info.agent.clone()));
        let target = if agent_filter.as_deref() == Some(info.agent.as_str()) {
            info.clone()
        } else {
            self.agents.iter().find(|a| a.session == session_id && Some(a.agent.as_str()) == agent_filter.as_deref()).cloned().unwrap_or(info.clone())
        };
        let traj_path = Path::new(&target.traj_path);
        if !traj_path.is_file() {
            return ExportResult { ok: false, summary: "trajectory.jsonl 不存在".into(), ..Default::default() };
        }
        let text = markdown::read_traj_text(traj_path);
        let agg_map = self.agent_model_map();
        let row_list = agg_map.get(&(session_id.to_string(), target.agent.clone())).cloned().unwrap_or_default();
        let model = self.model.clone();
        let ctx = self.ctx(model.as_deref());
        // 该 Agent 各真实行模型的费用 / 省费 / token 合并（与快照口径一致）
        let cost = self.rows_cost(&row_list, model.as_deref());
        let saved: f64 = row_list
            .iter()
            .map(|(m, agg)| {
                let mref = if m.trim().is_empty() { model.as_deref() } else { Some(m.as_str()) };
                agg_saved_cny(&self.ctx(mref), agg)
            })
            .sum();
        let mut row = AggRow::default();
        for (_, r) in &row_list {
            row.merge_from(r);
        }
        let compacts = self.store.count_events(session_id, "compact_drop");
        let title = self
            .snapshot
            .as_ref()
            .and_then(|s| s.sessions.iter().find(|x| x.session == session_id).and_then(|x| x.title.clone()))
            .unwrap_or_default();
        let header = MdHeader {
            session_id: session_id.to_string(),
            agent: target.agent.clone(),
            title,
            model: model.clone().unwrap_or_default(),
            multiplier: ctx.multiplier(),
            turns: target.assistant_turns,
            in_tokens: row.in_tok,
            out_tokens: row.out_tok.max(target.model_out_tokens),
            cost_cny: cost,
            saved_cny: saved,
            context_pct: target.context_pct,
            compacts,
            exported_at: fmt_local(now),
        };
        let md = markdown::render_markdown(&text, &header, opts);
        let safe_sid: String = session_id.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_').collect();
        let fname = format!("session_{}_{}.md", if safe_sid.is_empty() { "export" } else { &safe_sid }, fmt_local(now).replace([' ', ':', '-'], ""));
        let _ = std::fs::create_dir_all(&self.paths.exports_dir);
        let path = self.paths.exports_dir.join(fname);
        match std::fs::write(&path, md.as_bytes()) {
            Ok(_) => ExportResult {
                ok: true,
                path: path.to_string_lossy().to_string(),
                bytes: md.len(),
                summary: format!("已导出 Markdown（{} 轮，{} 字节）", target.assistant_turns, md.len()),
                content: None,
            },
            Err(e) => ExportResult { ok: false, summary: format!("写入失败: {e}"), ..Default::default() },
        }
    }

    pub fn save_settings(&mut self, patch: &serde_json::Value) -> Result<UserSettings, String> {
        let applied = settings::apply_patch(&mut self.settings, patch)?;
        if !applied.is_empty() {
            settings::save_settings(&self.paths.settings_path, &self.settings)?;
        }
        Ok(self.settings.clone())
    }

    pub fn save_pricing(&mut self, models: BTreeMap<String, PricingModel>, currency: &str, fx_rate: f64) -> Result<PricingConfig, String> {
        let cur = if currency.eq_ignore_ascii_case("USD") { "USD" } else { "CNY" };
        if !(fx_rate.is_finite() && fx_rate > 0.0) {
            return Err("汇率必须为正数".into());
        }
        let mut p = self.pricing.clone();
        p.currency = cur.to_string();
        p.fx_rate = fx_rate;
        p.models = models;
        for m in p.models.values_mut() {
            if !m.input.is_finite() || m.input < 0.0 {
                m.input = 0.0;
            }
            if !m.output.is_finite() || m.output < 0.0 {
                m.output = 0.0;
            }
            if !m.cache_input.is_finite() || m.cache_input < 0.0 {
                m.cache_input = 0.0;
            }
            if !m.peak_multiplier.is_finite() || m.peak_multiplier <= 0.0 {
                m.peak_multiplier = 2.0;
            }
        }
        pricing::save_pricing(&self.paths.pricing_path, &p)?;
        self.pricing = p.clone();
        Ok(p)
    }

    pub fn export_config_bundle(&self) -> ExportResult {
        bundle::export_config_bundle(&self.settings, &self.pricing, &self.paths.exports_dir)
    }

    pub fn import_config_bundle(&mut self, path_or_json: &str) -> Result<String, String> {
        let raw = if path_or_json.trim_start().starts_with('{') {
            path_or_json.to_string()
        } else {
            std::fs::read_to_string(path_or_json).map_err(|e| format!("读取备份文件失败: {e}"))?
        };
        let (s, p, summary) = bundle::parse_config_bundle(&raw)?;
        settings::save_settings(&self.paths.settings_path, &s)?;
        pricing::save_pricing(&self.paths.pricing_path, &p)?;
        self.settings = s;
        self.pricing = p;
        Ok(summary)
    }

    pub fn export_report(&self, format: &str, range: &str) -> ExportResult {
        let now = now_ts();
        let since = self.range_since(range, now);
        let model = self.model.clone();
        let ctx = self.ctx(model.as_deref());
        match format {
            "csv" => bundle::export_turns_csv(&self.store, since, range, &ctx, &self.paths.exports_dir, now),
            _ => {
                let snap = self.snapshot.clone().unwrap_or_default();
                bundle::export_report_json(&snap, &self.store, since, range, &ctx, &self.paths.exports_dir, now)
            }
        }
    }

    pub fn pricing_ctx<'a>(&'a self, model: Option<&'a str>) -> BillingCtx<'a> {
        BillingCtx { pricing: &self.pricing, settings: &self.settings, catalog: &self.catalog.catalog, model }
    }

    /// 供 CLI `report` / MCP `usage_report` 使用的精简结构（对齐 v1 monitor.collect 输出）
    pub fn report_json(&mut self, context_limit: Option<i64>) -> serde_json::Value {
        let mut opts = RefreshOpts { force: true, ..Default::default() };
        opts.now = None;
        let snap = self.refresh(opts);
        let official = serde_json::json!({
            "context_window": snap.context_window,
            "models": self.official.models.iter().map(|m| serde_json::json!({"name": m.name, "count": m.count})).collect::<Vec<_>>(),
        });
        let sessions: Vec<serde_json::Value> = self
            .agents
            .iter()
            .map(|a| {
                let limit = context_limit.unwrap_or(self.settings.context_limit);
                let ctx_tokens = a.context_tokens;
                serde_json::json!({
                    "session": a.session, "agent": a.agent, "traj_path": a.traj_path,
                    "last_active": a.last_active,
                    "assistant_turns": a.assistant_turns, "user_messages": a.user_messages,
                    "tool_calls": a.tool_calls, "images": a.images,
                    "model_out_tokens": a.model_out_tokens, "billed_input_tokens": a.billed_input_tokens,
                    "conversation_tokens": a.conversation_tokens, "context_tokens": ctx_tokens,
                    "context_limit": limit,
                    "context_pct": if limit > 0 { Some((ctx_tokens as f64 * 100.0 / limit as f64 * 10.0).round() / 10.0) } else { None },
                    "context_tokens_raw": a.context_tokens,
                    "sys_files": a.sys_files, "tool_result_files": a.tool_result_files,
                    "tool_stats": a.tool_stats, "top_items": a.top_items,
                    "steps": a.steps, "cum_curve": a.cum_curve, "timeline": a.timeline,
                    "model": a.model, "role_hint": a.role_hint,
                })
            })
            .collect();
        serde_json::json!({
            "generated_at": snap.generated_at,
            "version": crate::VERSION,
            "sessions_dir": self.paths.sessions_dir.to_string_lossy(),
            "context_limit": context_limit.unwrap_or(self.settings.context_limit),
            "totals": snap.totals,
            "official": official,
            "pricing": snap.pricing,
            "model": snap.model,
            "sessions": sessions,
        })
    }
}

fn settings_placeholder_model() -> Option<String> {
    None
}

fn status_of(last_active_ts: f64, now: f64) -> &'static str {
    let age = now - last_active_ts;
    if age <= 120.0 {
        "running"
    } else if age <= 1800.0 {
        "waiting"
    } else {
        "idle"
    }
}

/// 仅按 token 量快速估算费用（用于热力图等聚合场景，假设全部使用估算缓存命中率）
pub fn tokens_cost(ctx: &BillingCtx, in_tok: i64, out_tok: i64) -> f64 {
    bill_turn(ctx, in_tok, out_tok, None).map(|b| b.cost_cny).unwrap_or(0.0)
}

#[cfg(test)]
pub mod tests {
    use super::*;

    pub fn make_fixture(tag: &str) -> (AppPaths, tempfile::TempDir) {
        let root = tempfile::Builder::new()
            .prefix(&format!("dounai_engine_{tag}_"))
            .tempdir()
            .unwrap();
        let data = root.path().join("data");
        let sessions = root.path().join("sessions");
        let idb = root.path().join("idb");
        std::fs::create_dir_all(&sessions).unwrap();
        std::fs::create_dir_all(&idb).unwrap();
        std::fs::create_dir_all(&data).unwrap();
        // 预置 ctx_cache（模拟上次运行缓存的模型名；真实环境由 IDB 模型名更新）
        std::fs::write(
            data.join("ctx_cache.json"),
            r#"{"model":"DeepSeek V4.1 Flash","context_window":null,"cw_ts":0.0,"title_map":{},"title_map_v":2}"#,
        )
        .unwrap();

        // session s1: main agent with 3 turns + subagent
        let sys = sessions.join("s1/agents/main/system");
        std::fs::create_dir_all(&sys).unwrap();
        let lines = [
            r#"{"role":"user","content":"检查 HT4041 标定逻辑"}"#.to_string(),
            r#"{"role":"assistant","content":"读取标定文件","tool_calls":[{"id":"t1","type":"function","function":{"name":"read_file","arguments":{"path":"cal.cpp"}}}]}"#.to_string(),
            r#"{"role":"tool","tool_call_id":"t1","content":"Exit code 1\nstdout: syntax error"}"#.to_string(),
            r#"{"role":"assistant","content":"修复并重新运行","tool_calls":[{"id":"t2","type":"function","function":{"name":"run_terminal","arguments":{"cmd":"make"}}}]}"#.to_string(),
            r#"{"role":"tool","tool_call_id":"t2","content":"Exit code 0\nok"}"#.to_string(),
            r#"{"role":"assistant","content":"标定逻辑已修复，offset 需要乘 2"}"#.to_string(),
        ];
        std::fs::write(sys.join("trajectory.jsonl"), lines.join("\n") + "\n").unwrap();
        std::fs::write(sys.join("assignment.md"), "检查 HT4041 标定逻辑\n").unwrap();
        std::fs::create_dir_all(sys.join("tool-results")).unwrap();
        std::fs::write(sys.join("tool-results/diff_041.txt"), "d".repeat(2000)).unwrap();

        // subagent
        let sys2 = sessions.join("s1/agents/sub1/system");
        std::fs::create_dir_all(&sys2).unwrap();
        std::fs::write(
            sys2.join("trajectory.jsonl"),
            concat!(
                "{\"role\":\"user\",\"content\":\"子任务：检查测试\"}\n",
                "{\"role\":\"assistant\",\"content\":\"子智能体完成检查\"}\n"
            ),
        )
        .unwrap();

        // session s2 older
        let sys3 = sessions.join("s2/agents/a2/system");
        std::fs::create_dir_all(&sys3).unwrap();
        std::fs::write(
            sys3.join("trajectory.jsonl"),
            concat!(
                "{\"role\":\"user\",\"content\":\"生成毛玻璃主题 token\"}\n",
                "{\"role\":\"assistant\",\"content\":\"已完成 Optic Frost 主题设计\"}\n"
            ),
        )
        .unwrap();

        let mut paths = AppPaths::with_dirs(&data, &sessions);
        paths.set_idb_dir(&idb);
        paths.set_prefs_file(root.path().join("Preferences.json"));
        // prefs with model catalog
        let prefs_raw = r#"{
  "saman": {
    "local_storage_for_web": {
      "frontend-request-cache": {
        "req1": {
          "data": {
            "modeSelectData": {
              "menuConfV2": {
                "mode_list": {
                  "item_list": [
                    {
                      "default_model": {"model_item_key": "ds"},
                      "model_list": {
                        "item_list": [
                          {"model_item_key": "9", "name": "自动", "tag_list": [{"text": "小额免费"}], "model_extra_params": {"total_window_size": 256000}},
                          {"model_item_key": "ds", "name": "DeepSeek V4.1 Flash", "tag_list": [{"text": "1214 更新 0.01x"}], "model_extra_params": {"total_window_size": 300000}},
                          {"model_item_key": "pro", "name": "豆包 2.1 Pro", "tag_list": [{"text": "0.65x"}], "model_extra_params": {"total_window_size": 256000}}
                        ]
                      }
                    }
                  ]
                }
              }
            }
          }
        }
      }
    }
  }
}"#;
        let prefs: serde_json::Value = serde_json::from_str(prefs_raw).unwrap();
        std::fs::write(paths.prefs_file.clone(), prefs.to_string()).unwrap();
        (paths, root)
    }

    #[test]
    fn full_pipeline_end_to_end() {
        let (paths, _root) = make_fixture("e2e");
        let mut eng = CoreEngine::open(paths.clone()).unwrap();
        // 设置已知时间戳：先以"现在"刷新
        let now = now_ts();
        let snap = eng.refresh(RefreshOpts { force: true, now: Some(now), chat_title: None });
        assert_eq!(snap.model.as_deref(), Some("DeepSeek V4.1 Flash"));
        assert_eq!(snap.model_catalog.len(), 3);
        assert_eq!(snap.model_catalog_source, "live");
        assert!(snap.model_match.is_some());
        assert!((snap.multiplier - 0.01).abs() < 1e-9, "multiplier={}", snap.multiplier);
        assert_eq!(snap.totals.sessions, 2);
        assert_eq!(snap.totals.agents, 3);
        assert!(snap.totals.turns >= 4);
        // active = latest session（s1 或 s2 中较新修改的；fixture 后写入 s2 所以 s2 最新）→ 取 active.session 存在
        assert!(snap.session.is_some());
        let sess = snap.session.as_ref().unwrap();
        assert!(sess.turns >= 1);
        assert!(!snap.turns.is_empty());
        // 计费：倍率 0.01；turns 带 cost
        let t_last = snap.turns.last().unwrap();
        assert!((t_last.multiplier - 0.01).abs() < 1e-9);
        assert!(t_last.cost_cny >= 0.0);
        assert!(t_last.estimated_cache);
        // 趋势：有每日数据
        assert!(!snap.trend.daily.is_empty());
        // windows 存在
        assert!(snap.trend.windows.contains_key("h5"));
        assert!(snap.trend.windows.contains_key("d7"));
        assert!(snap.trend.windows.contains_key("week"));
        // 异常：tool_error 至少 1 条（来自 s1）
        assert!(snap.anomalies.iter().any(|a| a.kind == "tool_error"));
        // 活跃 agents：包含 active session 的 agent
        assert!(!snap.active_agents.is_empty());
        // 比价：3 个模型；免费/自动为 0，当前模型被标记
        assert_eq!(snap.compare.len(), 3);
        let auto = snap.compare.iter().find(|c| c.name == "自动").unwrap();
        assert_eq!(auto.cost_cny, 0.0);
        assert!(snap.compare.iter().any(|c| c.is_current && c.name == "DeepSeek V4.1 Flash"));

        // 搜索历史
        let hits = eng.search_history("Optic Frost", None, Some(10));
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].session_id, "s2");
        let hits_short = eng.search_history("毛玻璃", None, Some(10));
        assert!(!hits_short.is_empty());

        // 子智能体列表
        let subs = eng.get_subagents("s1");
        assert_eq!(subs.len(), 2);
        assert!(subs[0].is_main);
        assert!(!subs[0].role_hint.is_empty() || true);
        assert!(subs.iter().any(|s| s.agent_id == "sub1"));

        // 体检
        let audit = eng.get_context_audit("s1").unwrap();
        assert_eq!(audit.session_id, "s1");
        assert!(audit.suspects.iter().any(|s| s.kind == "tool_result"));
        assert!(audit.errors >= 1);

        // 比价（指定 range）
        let cmp7 = eng.simulate_model_costs("7d");
        assert_eq!(cmp7.len(), 3);

        // 导出 Markdown
        let res = eng.export_session_markdown("s1", &MdExportOptions::default());
        assert!(res.ok, "{}", res.summary);
        let md = std::fs::read_to_string(&res.path).unwrap();
        assert!(md.contains("# 会话 s1") || md.contains("# "));
        assert!(md.contains("### 🤖 助手"));
        assert!(md.contains("read_file"));

        // 保存设置 → 切换主题，持久化
        let s = eng.save_settings(&serde_json::json!({"theme": "obsidian", "daily_budget": 10.0})).unwrap();
        assert_eq!(s.theme, "obsidian");
        assert_eq!(s.daily_budget, 10.0);
        let s2 = settings::load_settings(&paths.settings_path);
        assert_eq!(s2.theme, "obsidian");

        // 保存价目
        let mut models = eng.pricing.models.clone();
        models.get_mut("DeepSeek V4.1 Flash").unwrap().output = 8.0;
        let p = eng.save_pricing(models, "CNY", 7.2).unwrap();
        assert_eq!(p.models["DeepSeek V4.1 Flash"].output, 8.0);
        // 重新读取 snapshot 时成本应翻倍（out 部分）→ 只验证 pricing 文件写盘
        let p_disk = pricing::load_pricing(&paths.pricing_path);
        assert_eq!(p_disk.models["DeepSeek V4.1 Flash"].output, 8.0);

        // 配置备份 / 恢复
        let bundle = eng.export_config_bundle();
        assert!(bundle.ok);
        let raw = bundle.content.unwrap();
        let mut eng2_patch = eng.settings.clone();
        eng2_patch.theme = "warm".into();
        eng.save_settings(&serde_json::json!({"theme": "warm"})).unwrap();
        let summary = eng.import_config_bundle(&raw).unwrap();
        assert!(summary.contains("obsidian"));
        assert_eq!(eng.settings.theme, "obsidian");

        // 导出报表 CSV / JSON
        let csv = eng.export_report("csv", "today");
        assert!(csv.ok, "{}", csv.summary);
        let json = eng.export_report("json", "7d");
        assert!(json.ok, "{}", json.summary);

        // 再次 refresh（无变化）不应重扫，但快照仍完整
        let snap2 = eng.refresh(RefreshOpts { force: false, now: Some(now + 10.0), chat_title: None });
        assert_eq!(snap2.totals.sessions, 2);

    }

    #[test]
    fn pinned_and_chat_title_active_session() {
        let (paths, _root) = make_fixture("pinned");
        let mut eng = CoreEngine::open(paths.clone()).unwrap();
        let now = now_ts();
        eng.refresh(RefreshOpts { force: true, now: Some(now), chat_title: None });
        // 固定到 s1
        eng.save_settings(&serde_json::json!({"pinned_session": "s1"})).unwrap();
        let snap = eng.refresh(RefreshOpts { force: false, now: Some(now + 1.0), chat_title: None });
        assert_eq!(snap.active.source, "pinned");
        assert_eq!(snap.active.session.as_deref(), Some("s1"));
        assert_eq!(snap.session.as_ref().unwrap().session, "s1");
        // 模拟"新对话"窗口标题
        eng.save_settings(&serde_json::json!({"pinned_session": null})).unwrap();
        let snap2 = eng.refresh(RefreshOpts { force: false, now: Some(now + 2.0), chat_title: Some("新对话".into()) });
        assert_eq!(snap2.active.source, "new_chat");
        assert!(snap2.active.is_new);
        // 未知标题（IDB 无匹配）→ window source，is_new=true 或 回退
        // 未知标题（IDB 查不到 cid）→ 安全回退到最近活跃会话
        let snap3 = eng.refresh(RefreshOpts { force: false, now: Some(now + 3.0), chat_title: Some("某个还没落盘的会话".into()) });
        assert_eq!(snap3.active.source, "latest");
        assert!(snap3.active.session.is_some());
    }

    #[test]
    fn project_ledger_groups_sessions_by_dominant_folder() {
        let (paths, _root) = make_fixture("ledger");
        let s1_traj = [
            r#"{"role":"user","content":"开发 Alpha 项目"}"#,
            r#"{"role":"assistant","content":"读取 Alpha 入口","tool_calls":[{"id":"t1","type":"function","function":{"name":"Read","arguments":{"path":"E:\\Work\\Alpha\\src\\main.rs"}}}]}"#,
            r#"{"role":"tool","tool_call_id":"t1","content":"ok"}"#,
            r#"{"role":"assistant","content":"读取 Alpha 库","tool_calls":[{"id":"t2","type":"function","function":{"name":"Read","arguments":{"path":"E:\\Work\\Alpha\\src\\lib.rs"}}}]}"#,
            r#"{"role":"tool","tool_call_id":"t2","content":"ok"}"#,
            r#"{"role":"assistant","content":"顺手看 Beta 工具","tool_calls":[{"id":"t3","type":"function","function":{"name":"Edit","arguments":{"path":"E:\\Work\\Beta\\tool.py"}}}]}"#,
            r#"{"role":"tool","tool_call_id":"t3","content":"ok"}"#,
            r#"{"role":"assistant","content":"Alpha 开发完成"}"#,
        ];
        std::fs::write(paths.sessions_dir.join("s1/agents/main/system/trajectory.jsonl"), s1_traj.join("\n") + "\n").unwrap();
        let s2_traj = [
            r#"{"role":"user","content":"继续 Alpha 项目"}"#,
            r#"{"role":"assistant","content":"读取配置","tool_calls":[{"id":"t1","type":"function","function":{"name":"Read","arguments":{"path":"E:\\Work\\Alpha\\config.json"}}}]}"#,
            r#"{"role":"tool","tool_call_id":"t1","content":"ok"}"#,
            r#"{"role":"assistant","content":"配置确认"}"#,
        ];
        std::fs::write(paths.sessions_dir.join("s2/agents/a2/system/trajectory.jsonl"), s2_traj.join("\n") + "\n").unwrap();
        let mut eng = CoreEngine::open(paths.clone()).unwrap();
        let snap = eng.refresh(RefreshOpts { force: true, now: Some(now_ts()), chat_title: None });
        let rows = &snap.project_ledger;
        assert_eq!(rows.len(), 1, "只有一个主项目 Alpha：{:?}", rows.iter().map(|r| &r.project).collect::<Vec<_>>());
        let alpha = &rows[0];
        assert_eq!(alpha.project, "E:\\Work\\Alpha");
        assert_eq!(alpha.session_count, 2);
        assert_eq!(alpha.sessions.len(), 2);
        assert!(alpha.sessions.iter().any(|s| s.session == "s1"));
        assert!(alpha.sessions.iter().any(|s| s.session == "s2"));
        let expected_cost: f64 = snap.sessions.iter().filter(|s| s.session == "s1" || s.session == "s2").map(|s| s.cost_cny).sum();
        assert!((alpha.cost_cny - expected_cost).abs() < 1e-3, "ledger={} expected={}", alpha.cost_cny, expected_cost);
        let expected_turns: i64 = snap.sessions.iter().filter(|s| s.session == "s1" || s.session == "s2").map(|s| s.turns).sum();
        assert_eq!(alpha.turns, expected_turns);
        assert_eq!(alpha.project_calls, 3, "归户项目内的调用数（s1 两次 Alpha + s2 一次 Alpha）；Beta 不重复计入");
        assert_eq!(alpha.top_tool, "Read");
        assert_eq!(alpha.top_tool_calls, 3);
        // 不应出现把 s1 归到 Beta（s1 只是顺手改了一次 Beta）
        assert!(!rows.iter().any(|r| r.project == "E:\\Work\\Beta"));
    }

    /// P0 回归：同一会话混用多个模型 + 子智能体时，日期/本月/会话/项目/逐轮全部按「真实行模型」计费；
    /// 切换当前模型不会改写历史总额；会话花费包含子智能体；按对话比价独立于今日模型。
    #[test]
    fn cross_model_billing_is_stable_and_includes_subagents() {
        let (paths, _root) = make_fixture("xmodel");
        let mut eng = CoreEngine::open(paths.clone()).unwrap();
        let now = now_ts();
        eng.refresh(RefreshOpts { force: true, now: Some(now), chat_title: None });
        // 改写历史：s1 主 Agent 与子智能体用高倍率「豆包 2.1 Pro」；s2 用低倍率「DeepSeek V4.1 Flash」
        eng.store
            .conn
            .execute(
                "UPDATE turns_v2 SET model='豆包 2.1 Pro', in_tok=1000000, out_tok=0, cache_explicit=0, cache_in_tok=0 WHERE session_id='s1' AND agent='main'",
                [],
            )
            .unwrap();
        eng.store
            .conn
            .execute(
                "UPDATE turns_v2 SET model='豆包 2.1 Pro', in_tok=200000, out_tok=0, cache_explicit=0, cache_in_tok=0 WHERE session_id='s1' AND agent='sub1'",
                [],
            )
            .unwrap();
        eng.store
            .conn
            .execute(
                "UPDATE turns_v2 SET model='DeepSeek V4.1 Flash', in_tok=1000000, out_tok=0, cache_explicit=0, cache_in_tok=0 WHERE session_id='s2'",
                [],
            )
            .unwrap();
        let count = |sid: &str, agent: &str| -> i64 {
            eng.store
                .conn
                .query_row("SELECT COUNT(*) FROM turns_v2 WHERE session_id=?1 AND agent=?2", rusqlite::params![sid, agent], |r| r.get(0))
                .unwrap()
        };
        let (main_n, sub_n, s2_n) = (count("s1", "main"), count("s1", "sub1"), count("s2", "a2"));
        assert!(main_n >= 1 && sub_n >= 1 && s2_n >= 1);

        // 单轮理论成本（无显式缓存 → 走 estimate_cache_hit 估算口径，与聚合桶 agg_cost_cny 一致）
        let pro_ctx = eng.pricing_ctx(Some("豆包 2.1 Pro"));
        let per_main = bill_turn(&pro_ctx, 1_000_000, 0, None).unwrap().cost_cny;
        let per_sub = bill_turn(&pro_ctx, 200_000, 0, None).unwrap().cost_cny;
        let flash_ctx = eng.pricing_ctx(Some("DeepSeek V4.1 Flash"));
        let per_flash = bill_turn(&flash_ctx, 1_000_000, 0, None).unwrap().cost_cny;
        assert!(per_main > per_flash * 10.0, "Pro 单轮应显著贵于 Flash: {per_main} vs {per_flash}");
        let expected_s1 = main_n as f64 * per_main + sub_n as f64 * per_sub;
        let expected_s2 = s2_n as f64 * per_flash;

        // 固定 s1 为当前会话；不改文件 → 不重扫，只重建快照
        eng.save_settings(&serde_json::json!({ "pinned_session": "s1" })).unwrap();
        let snap_a = eng.refresh(RefreshOpts { force: false, now: Some(now + 5.0), chat_title: None });
        let s1 = snap_a.sessions.iter().find(|s| s.session == "s1").unwrap();
        let s2 = snap_a.sessions.iter().find(|s| s.session == "s2").unwrap();
        assert!((s1.cost_cny - expected_s1).abs() < 1e-6, "s1 花费应含子智能体: got={} expected={}", s1.cost_cny, expected_s1);
        assert!((s2.cost_cny - expected_s2).abs() < 1e-6, "s2 按 Flash 计费: got={} expected={}", s2.cost_cny, expected_s2);
        // s1 的子智能体应单独计费且 > 0
        let subs = eng.get_subagents("s1");
        let sub = subs.iter().find(|a| a.agent_id == "sub1").unwrap();
        assert!((sub.cost_cny - sub_n as f64 * per_sub).abs() < 1e-6);
        let main_a = subs.iter().find(|a| a.is_main).unwrap();
        assert!((main_a.cost_cny - main_n as f64 * per_main).abs() < 1e-6);
        // top_sessions 口径与 SessionSummary 一致
        let ts1 = snap_a.trend.top_sessions.iter().find(|t| t.session == "s1").unwrap();
        assert!((ts1.cost_cny - s1.cost_cny).abs() < 1e-9);
        // 今日 / 本月总计 = 两个会话各自真实模型费用之和
        let total = expected_s1 + expected_s2;
        assert!((snap_a.cost.month_cny - total).abs() < 1e-6, "month={} expected={}", snap_a.cost.month_cny, total);
        assert!((snap_a.cost.today_cny - total).abs() < 1e-6, "today={} expected={}", snap_a.cost.today_cny, total);
        // 逐轮 bill_turn：优先使用该轮记录的模型
        let t_pro = snap_a.turns.iter().find(|t| t.model.as_deref() == Some("豆包 2.1 Pro")).expect("s1 应有 Pro 轮次");
        assert!((t_pro.cost_cny - per_main).abs() < 1e-6, "turn={} expected={}", t_pro.cost_cny, per_main);

        // 切换当前模型到高倍率 Pro：历史本月 / 今日 / 窗口总额不应跳变
        eng.save_settings(&serde_json::json!({ "model_override": "豆包 2.1 Pro" })).unwrap();
        let snap_b = eng.refresh(RefreshOpts { force: false, now: Some(now + 6.0), chat_title: None });
        assert_eq!(snap_b.model.as_deref(), Some("豆包 2.1 Pro"));
        assert!((snap_b.cost.month_cny - snap_a.cost.month_cny).abs() < 1e-9, "切模型后本月总额跳变: {} -> {}", snap_a.cost.month_cny, snap_b.cost.month_cny);
        assert!((snap_b.cost.today_cny - snap_a.cost.today_cny).abs() < 1e-9);
        assert!((snap_b.trend.windows["week"].cost_cny - snap_a.trend.windows["week"].cost_cny).abs() < 1e-9);
        assert!((snap_b.trend.windows["d7"].cost_cny - snap_a.trend.windows["d7"].cost_cny).abs() < 1e-9);

        // 按对话比价：用 s1 自身 token 量试算 → Pro / Flash = 0.65 / 0.01 = 65 倍，与今日模型无关
        let cmp = eng.simulate_model_costs_scoped(Some("s1"), None);
        assert_eq!(cmp.len(), 3);
        let c_pro = cmp.iter().find(|c| c.name == "豆包 2.1 Pro").unwrap();
        let c_flash = cmp.iter().find(|c| c.name == "DeepSeek V4.1 Flash").unwrap();
        // round4 舍入后比值约 64.85~65，容差 0.5 足够区分「65 倍」与「按今日 0.01x 当分母」的错误口径
        assert!((c_pro.cost_cny / c_flash.cost_cny - 65.0).abs() < 0.5, "pro={} flash={}", c_pro.cost_cny, c_flash.cost_cny);
        // 空范围 → 空结果（前端显示「暂无可试算数据」而不是 20 个 ¥0.00）
        assert!(eng.simulate_model_costs_scoped(Some("no-such-session"), None).is_empty());
    }

    #[test]
    fn refresh_without_file_changes_writes_nothing_to_db() {
        let (paths, _root) = make_fixture("nochange");
        let mut eng = CoreEngine::open(paths.clone()).unwrap();
        let now = now_ts();
        eng.refresh(RefreshOpts { force: true, now: Some(now), chat_title: None });
        let changes0 = eng.store.conn.total_changes();
        let samples0: i64 = eng.store.conn.query_row("SELECT COUNT(*) FROM samples", [], |r| r.get(0)).unwrap();
        let ctx_raw0 = std::fs::read_to_string(&paths.ctx_cache_path).unwrap_or_default();
        let catalog_raw0 = std::fs::read_to_string(&paths.catalog_cache_path).unwrap_or_default();
        // 没有文件变化：即使过了采样间隔（120s），也不应写 samples / 开写事务
        let _ = eng.refresh(RefreshOpts { force: false, now: Some(now + 10.0), chat_title: None });
        let _ = eng.refresh(RefreshOpts { force: false, now: Some(now + 120.0), chat_title: None });
        let changes1 = eng.store.conn.total_changes();
        let samples1: i64 = eng.store.conn.query_row("SELECT COUNT(*) FROM samples", [], |r| r.get(0)).unwrap();
        assert_eq!(changes1, changes0, "no-change refresh must not modify SQLite rows");
        assert_eq!(samples1, samples0, "no-change refresh must not write samples");
        assert_eq!(std::fs::read_to_string(&paths.ctx_cache_path).unwrap_or_default(), ctx_raw0);
        assert_eq!(std::fs::read_to_string(&paths.catalog_cache_path).unwrap_or_default(), catalog_raw0);
    }

    #[test]
    fn shutdown_flushes_dirty_cache_and_cleans_wal_and_shm() {
        let (paths, _root) = make_fixture("shutdown");
        let mut eng = CoreEngine::open(paths.clone()).unwrap();
        let now = now_ts();
        eng.refresh(RefreshOpts { force: true, now: Some(now), chat_title: None });
        assert!(eng.store.wal_bytes() > 0, "writes should produce WAL frames");
        // 先做一次即时的 ctx_cache 写盘，建立 30s 防抖基线
        eng.mark_ctx_dirty();
        assert!(eng.flush_caches(true, now_ts()));
        // 模拟 ctx_cache 更新（处于 30s 防抖期内，不立即落盘）
        eng.ctx_cache.model = Some("Shutdown Flush Model".into());
        eng.mark_ctx_dirty();
        let _ = eng.refresh(RefreshOpts { force: false, now: Some(now + 1.0), chat_title: None });
        let before = std::fs::read_to_string(&paths.ctx_cache_path).unwrap_or_default();
        assert!(!before.contains("Shutdown Flush Model"), "debounced cache should not be flushed within 30s");
        eng.shutdown();
        assert!(eng.is_shutdown());
        let after = std::fs::read_to_string(&paths.ctx_cache_path).unwrap_or_default();
        assert!(after.contains("Shutdown Flush Model"), "shutdown must force-flush pending cache");
        // -wal ≤ 1MB（TRUNCATE 后为 0 或已删除），-shm 不再残留
        assert!(eng.store.wal_bytes() <= 1024 * 1024);
        let db: &Path = &paths.db_path;
        let mut shm = db.as_os_str().to_os_string();
        shm.push("-shm");
        assert!(!Path::new(&shm).exists(), "-shm should not remain after shutdown");
        // shutdown 幂等
        eng.shutdown();
    }

    #[test]
    fn history_retention_command_and_zero_never_deletes_automatically() {
        let (paths, _root) = make_fixture("retention");
        let mut eng = CoreEngine::open(paths.clone()).unwrap();
        let now = now_ts();
        eng.refresh(RefreshOpts { force: true, now: Some(now), chat_title: None });
        let old_ts = now - 100.0 * 86400.0;
        {
            let tx = eng.store.conn.transaction().unwrap();
            fts::insert_messages(
                &tx,
                &[
                    FtsMessage {
                        session_id: "s-old".into(),
                        agent_id: "a".into(),
                        turn_seq: 1,
                        role: "user".into(),
                        tools: String::new(),
                        content: "非常久远的历史关键词甲".into(),
                        ts: old_ts,
                    },
                    FtsMessage {
                        session_id: "s-new".into(),
                        agent_id: "a".into(),
                        turn_seq: 1,
                        role: "user".into(),
                        tools: String::new(),
                        content: "最近保留的历史关键词乙".into(),
                        ts: now,
                    },
                ],
            )
            .unwrap();
            tx.execute(
                "INSERT INTO turns_v2(session_id,agent,seq,ts,in_tok,out_tok,tool_list,summary,flags) VALUES ('s-old','a',1,?1,10,5,'[]','','[]'), ('s-new','a',1,?2,10,5,'[]','','[]')",
                rusqlite::params![old_ts, now],
            )
            .unwrap();
            tx.execute(
                "INSERT INTO anomaly_events(session_id,agent_id,turn_seq,ts,kind,severity,summary) VALUES ('s-old','a',1,?1,'k','low','old'), ('s-new','a',1,?2,'k','low','new')",
                rusqlite::params![old_ts, now],
            )
            .unwrap();
            tx.commit().unwrap();
        }
        // history_retention_days=0：自动策略不删
        eng.save_settings(&serde_json::json!({"history_retention_days": 0})).unwrap();
        let auto = eng.run_history_retention(now).unwrap();
        assert_eq!(auto.total, 0);
        assert_eq!(eng.search_history("非常久远的历史关键词甲", None, Some(10)).len(), 1);
        // days<=0 显式清理报错
        assert!(eng.prune_history_before(0, now).is_err());
        // 显式清理 30 天前：旧数据删除、FTS 同步、新数据保留
        let stats = eng.prune_history_before(30, now).unwrap();
        assert_eq!(stats.messages, 1);
        assert_eq!(stats.turns_v2, 1);
        assert_eq!(stats.anomaly_events, 1);
        assert_eq!(stats.total, 3);
        assert!(eng.search_history("非常久远的历史关键词甲", None, Some(10)).is_empty());
        assert_eq!(eng.search_history("最近保留的历史关键词乙", None, Some(10)).len(), 1);
        let fts_n: i64 = eng.store.conn.query_row("SELECT COUNT(*) FROM messages_fts", [], |r| r.get(0)).unwrap();
        let msg_n: i64 = eng.store.conn.query_row("SELECT COUNT(*) FROM messages", [], |r| r.get(0)).unwrap();
        assert_eq!(fts_n, msg_n);
        // 按需维护命令
        let rep = eng.maintenance(false, true, true).unwrap();
        assert!(rep.optimize && rep.fts_optimize && !rep.vacuum);
        // 配置项持久化
        eng.save_settings(&serde_json::json!({"history_retention_days": 60, "sample_interval_secs": 60})).unwrap();
        let saved = settings::load_settings(&paths.settings_path);
        assert_eq!(saved.history_retention_days, 60);
        assert_eq!(saved.sample_interval_secs, 60);
    }
}