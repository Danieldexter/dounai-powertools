//! 本地聚合索引（SQLite WAL，单连接）：v2 的 `turns_v2` / `agents` / `anomaly_events` /
//! `messages_fts` / `agent_state` 增量表 + 兼容保留 v1 的 `samples` / `compact_events`。
//!
//! 迁移策略：打开旧版 `history.db` 时只做增量建表（不破坏旧表）；v2 首次运行会从
//! `trajectory.jsonl` 重建 v2 索引表（旧 `turns`/`watermarks`/`sessions` 保留但不再使用）。

use crate::collector::sessions::AgentScan;
use crate::storage::fts;
use crate::types::*;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

/// 当前 schema 版本（PRAGMA user_version）：
/// v4 及更早 = 内置 content 表的 FTS5；v5 = `messages` 单份正文 + external content FTS5。
pub const SCHEMA_VERSION: i64 = 5;
/// WAL 文件上限：checkpoint 后自动截断到该大小以内
pub const WAL_SIZE_LIMIT_BYTES: i64 = 8 * 1024 * 1024;
/// 写操作后 WAL 超过该阈值触发 PASSIVE checkpoint
pub const WAL_PASSIVE_THRESHOLD_BYTES: u64 = 4 * 1024 * 1024;
/// 历史清理默认批大小（每批一个短事务，避免长时间锁库）
pub const DEFAULT_PRUNE_BATCH: usize = 1000;

const SCHEMA_BASE: &str = r#"
-- ---------- v1 兼容表（保留，不删除） ----------
CREATE TABLE IF NOT EXISTS sessions (
  session_id TEXT PRIMARY KEY, agent TEXT, last_active TEXT, model TEXT,
  turns INTEGER, out_tokens INTEGER, billed_input INTEGER, context_pct REAL, updated_ts REAL
);
CREATE TABLE IF NOT EXISTS turns (
  session_id TEXT, seq INTEGER, ts REAL, in_tok INTEGER, out_tok INTEGER, tools INTEGER, model TEXT,
  PRIMARY KEY (session_id, seq)
);
CREATE TABLE IF NOT EXISTS watermarks (session_id TEXT PRIMARY KEY, offset INTEGER, cum INTEGER, seq INTEGER);
CREATE TABLE IF NOT EXISTS compact_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, ts REAL,
  from_tokens INTEGER, to_tokens INTEGER, drop_tokens INTEGER,
  diff_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_compact_events_ts ON compact_events(ts);

-- ---------- v2 增量表 ----------
CREATE TABLE IF NOT EXISTS turns_v2 (
  session_id TEXT NOT NULL,
  agent TEXT NOT NULL DEFAULT '',
  seq INTEGER NOT NULL,
  ts REAL NOT NULL DEFAULT 0,
  in_tok INTEGER NOT NULL DEFAULT 0,
  out_tok INTEGER NOT NULL DEFAULT 0,
  cache_in_tok INTEGER NOT NULL DEFAULT 0,
  cache_explicit INTEGER NOT NULL DEFAULT 0,
  tools INTEGER NOT NULL DEFAULT 0,
  tool_list TEXT NOT NULL DEFAULT '[]',
  summary TEXT NOT NULL DEFAULT '',
  flags TEXT NOT NULL DEFAULT '[]',
  model TEXT,
  errored INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (session_id, agent, seq)
);
CREATE INDEX IF NOT EXISTS idx_turns_v2_ts ON turns_v2(ts);

CREATE TABLE IF NOT EXISTS agent_state (
  session_id TEXT NOT NULL, agent_id TEXT NOT NULL, state_json TEXT NOT NULL, updated_ts REAL,
  PRIMARY KEY (session_id, agent_id)
);

CREATE TABLE IF NOT EXISTS agents (
  session_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  role_hint TEXT DEFAULT '',
  status TEXT DEFAULT 'idle',
  last_active_ts REAL DEFAULT 0,
  turns INTEGER DEFAULT 0,
  tool_calls INTEGER DEFAULT 0,
  in_tokens INTEGER DEFAULT 0,
  out_tokens INTEGER DEFAULT 0,
  PRIMARY KEY (session_id, agent_id)
);

CREATE TABLE IF NOT EXISTS anomaly_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT, agent_id TEXT, turn_seq INTEGER, ts REAL,
  kind TEXT, severity TEXT, summary TEXT
);
CREATE INDEX IF NOT EXISTS idx_anomaly_ts ON anomaly_events(ts DESC);

-- ---------- v5 消息正文表（唯一一份正文；FTS 为 external content 仅存索引） ----------
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  turn_seq INTEGER NOT NULL DEFAULT 0,
  role TEXT NOT NULL DEFAULT '',
  tools TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  ts REAL NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_messages_ts ON messages(ts);
CREATE INDEX IF NOT EXISTS idx_messages_session_agent ON messages(session_id, agent_id);

CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
"#;

const SCHEMA_FTS: &str = r#"
CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
  session_id UNINDEXED,
  agent_id UNINDEXED,
  turn_seq UNINDEXED,
  role UNINDEXED,
  tools,
  content,
  content='messages',
  content_rowid='id',
  tokenize = 'trigram'
);

CREATE TRIGGER IF NOT EXISTS messages_ai AFTER INSERT ON messages BEGIN
  INSERT INTO messages_fts(rowid, session_id, agent_id, turn_seq, role, tools, content)
  VALUES (new.id, new.session_id, new.agent_id, new.turn_seq, new.role, new.tools, new.content);
END;

CREATE TRIGGER IF NOT EXISTS messages_ad AFTER DELETE ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, session_id, agent_id, turn_seq, role, tools, content)
  VALUES ('delete', old.id, old.session_id, old.agent_id, old.turn_seq, old.role, old.tools, old.content);
END;

CREATE TRIGGER IF NOT EXISTS messages_au AFTER UPDATE ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, session_id, agent_id, turn_seq, role, tools, content)
  VALUES ('delete', old.id, old.session_id, old.agent_id, old.turn_seq, old.role, old.tools, old.content);
  INSERT INTO messages_fts(rowid, session_id, agent_id, turn_seq, role, tools, content)
  VALUES (new.id, new.session_id, new.agent_id, new.turn_seq, new.role, new.tools, new.content);
END;
"#;

const SCHEMA_SAMPLES: &str = r#"
CREATE TABLE IF NOT EXISTS samples (
  ts REAL, session_id TEXT, billed_input INTEGER, out_tokens INTEGER
);
CREATE INDEX IF NOT EXISTS idx_samples_session_ts ON samples(session_id, ts);
"#;

/// 历史保留策略清理结果
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct PruneStats {
    pub cutoff_ts: f64,
    pub messages: usize,
    pub turns_v2: usize,
    pub anomaly_events: usize,
    pub compact_events: usize,
    pub total: usize,
    pub batches: usize,
}

/// 按需维护（VACUUM / PRAGMA optimize / FTS optimize）结果
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct MaintenanceReport {
    pub vacuum: bool,
    pub optimize: bool,
    pub fts_optimize: bool,
    pub db_bytes_before: u64,
    pub db_bytes_after: u64,
    pub wal_bytes_before: u64,
    pub wal_bytes_after: u64,
    pub page_count_before: i64,
    pub page_count_after: i64,
    pub freelist_before: i64,
    pub freelist_after: i64,
    pub elapsed_ms: f64,
}

#[derive(Clone, Debug, Default)]
pub struct AggRow {
    pub session_id: String,
    pub agent: String,
    pub in_tok: i64,
    pub out_tok: i64,
    pub explicit_in: i64,
    pub explicit_cache: i64,
    pub est_in_base: i64,
    pub turns: i64,
}

impl AggRow {
    /// 把另一聚合行累加到自身（各 token 计数与轮次均线性可加）
    pub fn merge_from(&mut self, o: &AggRow) {
        self.in_tok += o.in_tok;
        self.out_tok += o.out_tok;
        self.explicit_in += o.explicit_in;
        self.explicit_cache += o.explicit_cache;
        self.est_in_base += o.est_in_base;
        self.turns += o.turns;
    }
}

/// 趋势聚合桶：保留模型维度与「显式缓存 / 估算缓存」拆分，供引擎按真实计费口径算费用。
#[derive(Clone, Debug, Default)]
pub struct DayModelBucket {
    pub day: String,
    pub model: String,
    pub agg: AggRow,
}

#[derive(Clone, Debug, Default)]
pub struct HourModelBucket {
    pub h: i64,
    pub model: String,
    pub agg: AggRow,
}

#[derive(Clone, Debug, Default)]
pub struct DaySessionModelBucket {
    pub day: String,
    pub session: String,
    pub model: String,
    pub agg: AggRow,
}

#[derive(Clone, Debug, Default)]
pub struct SampleRow {
    pub ts: f64,
    pub billed_input: i64,
    pub out_tokens: i64,
}

pub struct HistoryStore {
    pub conn: Connection,
    db_path: Option<PathBuf>,
    closed: bool,
}

fn sidecar_path(db: &Path, suffix: &str) -> PathBuf {
    let mut os = db.as_os_str().to_os_string();
    os.push(suffix);
    PathBuf::from(os)
}

fn delete_batched(conn: &mut Connection, sql: &str, cutoff: f64, batch: i64, batches: &mut usize) -> Result<usize, String> {
    let mut total = 0usize;
    loop {
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let n = tx.execute(sql, params![cutoff, batch]).map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        total += n;
        *batches += 1;
        if n < batch as usize {
            break;
        }
    }
    Ok(total)
}

impl HistoryStore {
    pub fn open(db_path: &Path) -> Result<Self, String> {
        Self::open_with_limits(db_path, FtsLimits::default())
    }

    /// 打开数据库并完成初始化/迁移。
    /// `limits` 用于 v4→v5 迁移时把旧 FTS 正文表按新的上限截断并重建索引。
    pub fn open_with_limits(db_path: &Path, limits: FtsLimits) -> Result<Self, String> {
        if let Some(parent) = db_path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let conn = Connection::open(db_path).map_err(|e| format!("open history.db: {e}"))?;
        conn.execute_batch(&format!(
            "PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=1500; \
             PRAGMA wal_autocheckpoint=1000; PRAGMA journal_size_limit={WAL_SIZE_LIMIT_BYTES}; \
             PRAGMA temp_store=MEMORY;"
        ))
        .map_err(|e| format!("pragma: {e}"))?;
        let mut store = Self { conn, db_path: Some(db_path.to_path_buf()), closed: false };
        store.migrate(limits)?;
        Ok(store)
    }

    pub fn open_in_memory() -> Result<Self, String> {
        let conn = Connection::open_in_memory().map_err(|e| e.to_string())?;
        let mut store = Self { conn, db_path: None, closed: false };
        store.migrate(FtsLimits::default())?;
        Ok(store)
    }

    fn table_exists(&self, name: &str) -> bool {
        self.conn
            .query_row(
                "SELECT 1 FROM sqlite_master WHERE type IN ('table','view') AND name = ?1 LIMIT 1",
                params![name],
                |_| Ok(()),
            )
            .optional()
            .ok()
            .flatten()
            .is_some()
    }

    fn migrate(&mut self, limits: FtsLimits) -> Result<(), String> {
        self.conn.execute_batch(SCHEMA_BASE).map_err(|e| format!("migrate: {e}"))?;
        // 兼容旧库：为 compact_events 增量补 diff_json 列（已存在则忽略）
        let _ = self.conn.execute("ALTER TABLE compact_events ADD COLUMN diff_json TEXT", []);
        self.conn.execute_batch(SCHEMA_SAMPLES).map_err(|e| format!("migrate samples: {e}"))?;
        let migrated = self.ensure_messages_fts(limits)?;
        self.conn
            .execute(
                "INSERT OR REPLACE INTO meta(key, value) VALUES ('schema_version', ?1)",
                params![SCHEMA_VERSION.to_string()],
            )
            .map_err(|e| e.to_string())?;
        self.conn
            .pragma_update(None, "user_version", SCHEMA_VERSION)
            .map_err(|e| format!("set user_version: {e}"))?;
        if migrated {
            // 一次性（仅 v4→v5 迁移时）回收被删除的旧 FTS / shadow 表占用的空闲页，
            // 避免迁移后主库仍维持旧体积；日常启动不会执行 VACUUM。
            let _ = self.conn.execute_batch("VACUUM");
            let _ = self
                .conn
                .query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |r| r.get::<_, i64>(0));
        }
        Ok(())
    }

    /// 确保 FTS 处于 v5 external-content 结构；旧库（v4 及更早）在此完成可重复、可回滚的迁移。
    /// 返回 true 表示本次调用实际执行了 v4→v5 迁移。
    fn ensure_messages_fts(&mut self, limits: FtsLimits) -> Result<bool, String> {
        let fts_sql: Option<String> = self
            .conn
            .query_row(
                "SELECT sql FROM sqlite_master WHERE type='table' AND name='messages_fts'",
                [],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let is_external = fts_sql
            .as_deref()
            .map(|s| {
                let compact: String = s.chars().filter(|c| !c.is_whitespace()).collect::<String>().to_lowercase();
                compact.contains("content='messages'") || compact.contains("content=\"messages\"")
            })
            .unwrap_or(false);
        if is_external {
            // 已迁移：补建可能缺失的触发器（幂等），不重复重建索引
            self.conn.execute_batch(SCHEMA_FTS).map_err(|e| format!("fts schema: {e}"))?;
            return Ok(false);
        }
        let legacy_content = self.table_exists("messages_fts_content");
        let legacy_fts = fts_sql.is_some();
        if !legacy_fts && !legacy_content {
            // 全新库
            self.conn.execute_batch(SCHEMA_FTS).map_err(|e| format!("fts schema: {e}"))?;
            return Ok(false);
        }
        // ---- v4 → v5 迁移 ----
        if legacy_content {
            self.backup_legacy_fts()?;
        }
        let msg_cap = limits.msg_chars as i64;
        let tool_cap = limits.tool_chars as i64;
        let tx = self.conn.transaction().map_err(|e| e.to_string())?;
        if legacy_content {
            // 旧 messages_fts_content 是唯一保存正文的地方：按 id 原样迁入 messages（正文按新上限截断）；
            // 时间戳回填为该会话最近一轮 turn 的 ts，找不到则保留 0（视为未知时间，不自动清理）。
            tx.execute(
                "INSERT OR REPLACE INTO messages(id, session_id, agent_id, turn_seq, role, tools, content, ts) \
                 SELECT c.id, COALESCE(c.c0,''), COALESCE(c.c1,''), COALESCE(c.c2,0), COALESCE(c.c3,''), \
                        COALESCE(c.c4,''), \
                        substr(COALESCE(c.c5,''), 1, CASE WHEN c.c3 = 'tool' THEN ?2 ELSE ?1 END), \
                        COALESCE((SELECT MAX(t.ts) FROM turns_v2 t WHERE t.session_id = c.c0), 0.0) \
                 FROM messages_fts_content c",
                params![msg_cap, tool_cap],
            )
            .map_err(|e| format!("迁移 messages 正文失败: {e}"))?;
        }
        tx.execute_batch(
            "DROP TRIGGER IF EXISTS messages_ai; DROP TRIGGER IF EXISTS messages_ad; DROP TRIGGER IF EXISTS messages_au; \
             DROP TABLE IF EXISTS messages_fts; \
             DROP TABLE IF EXISTS messages_fts_content; DROP TABLE IF EXISTS messages_fts_data; \
             DROP TABLE IF EXISTS messages_fts_idx; DROP TABLE IF EXISTS messages_fts_docsize; \
             DROP TABLE IF EXISTS messages_fts_config;",
        )
        .map_err(|e| format!("删除旧 FTS 失败: {e}"))?;
        tx.execute_batch(SCHEMA_FTS).map_err(|e| format!("创建 v5 FTS 失败: {e}"))?;
        tx.execute("INSERT INTO messages_fts(messages_fts) VALUES('rebuild')", [])
            .map_err(|e| format!("重建 FTS 索引失败: {e}"))?;
        let now = crate::util::now_ts();
        tx.execute(
            "INSERT OR REPLACE INTO meta(key, value) VALUES ('fts_migrated_at', ?1)",
            params![format!("{now:.0}")],
        )
        .map_err(|e| e.to_string())?;
        tx.pragma_update(None, "user_version", SCHEMA_VERSION)
            .map_err(|e| format!("set user_version: {e}"))?;
        tx.commit().map_err(|e| format!("提交 v5 迁移失败: {e}"))?;
        Ok(true)
    }

    /// 迁移前把旧 FTS 正文表备份到数据目录 `history_v4_fts_backup.db`（只备份一份，不覆盖已有备份）
    fn backup_legacy_fts(&self) -> Result<(), String> {
        let Some(db) = &self.db_path else {
            return Ok(());
        };
        let dir = db.parent().unwrap_or_else(|| Path::new("."));
        let bak = dir.join("history_v4_fts_backup.db");
        if bak.exists() {
            return Ok(());
        }
        let tmp = dir.join(format!(".history_v4_fts_backup.tmp-{}.db", std::process::id()));
        let _ = std::fs::remove_file(&tmp);
        let res = (|| -> Result<(), String> {
            self.conn
                .execute("ATTACH DATABASE ?1 AS bak", params![tmp.to_string_lossy().to_string()])
                .map_err(|e| e.to_string())?;
            let inner = self
                .conn
                .execute_batch(
                    "CREATE TABLE bak.messages AS SELECT id, c0 AS session_id, c1 AS agent_id, c2 AS turn_seq, \
                     c3 AS role, c4 AS tools, c5 AS content FROM main.messages_fts_content; \
                     CREATE TABLE bak.meta AS SELECT * FROM main.meta;",
                )
                .map_err(|e| e.to_string());
            let _ = self.conn.execute_batch("DETACH DATABASE bak");
            inner
        })();
        match res {
            Ok(()) => {
                std::fs::rename(&tmp, &bak).map_err(|e| format!("保存旧 FTS 备份失败: {e}"))?;
                Ok(())
            }
            Err(e) => {
                let _ = std::fs::remove_file(&tmp);
                Err(format!("备份旧 FTS 正文失败（已中止迁移）: {e}"))
            }
        }
    }

    /// 应急回滚：把 v5 external-content FTS 还原成 v4 带 content 表的结构（正文从 messages 拷回）。
    /// 回滚后再次用新版打开会自动重新迁移到 v5。
    pub fn rollback_fts_v5(&mut self) -> Result<(), String> {
        let tx = self.conn.transaction().map_err(|e| e.to_string())?;
        tx.execute_batch(
            "DROP TRIGGER IF EXISTS messages_ai; DROP TRIGGER IF EXISTS messages_ad; DROP TRIGGER IF EXISTS messages_au; \
             DROP TABLE IF EXISTS messages_fts;",
        )
        .map_err(|e| e.to_string())?;
        tx.execute_batch(
            "CREATE VIRTUAL TABLE messages_fts USING fts5(\
               session_id UNINDEXED, agent_id UNINDEXED, turn_seq UNINDEXED, role UNINDEXED, tools, content, \
               tokenize='trigram');",
        )
        .map_err(|e| e.to_string())?;
        tx.execute(
            "INSERT INTO messages_fts(session_id, agent_id, turn_seq, role, tools, content) \
             SELECT session_id, agent_id, turn_seq, role, tools, content FROM messages ORDER BY id",
            [],
        )
        .map_err(|e| e.to_string())?;
        tx.execute_batch("DROP TABLE IF EXISTS messages;")
            .map_err(|e| e.to_string())?;
        tx.pragma_update(None, "user_version", 4i64).map_err(|e| e.to_string())?;
        tx.execute("INSERT OR REPLACE INTO meta(key, value) VALUES ('schema_version', '4')", [])
            .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    // ---------------- WAL / checkpoint / 关闭 ----------------

    pub fn db_bytes(&self) -> u64 {
        self.db_path
            .as_ref()
            .and_then(|p| std::fs::metadata(p).ok())
            .map(|m| m.len())
            .unwrap_or(0)
    }

    pub fn wal_bytes(&self) -> u64 {
        self.db_path
            .as_ref()
            .and_then(|p| std::fs::metadata(sidecar_path(p, "-wal")).ok())
            .map(|m| m.len())
            .unwrap_or(0)
    }

    pub fn shm_bytes(&self) -> u64 {
        self.db_path
            .as_ref()
            .and_then(|p| std::fs::metadata(sidecar_path(p, "-shm")).ok())
            .map(|m| m.len())
            .unwrap_or(0)
    }

    /// `PRAGMA wal_checkpoint(mode)`，返回 (busy, log, checkpointed) 帧数
    pub fn checkpoint(&self, mode: &str) -> Result<(i64, i64, i64), String> {
        if self.db_path.is_none() {
            return Ok((0, -1, -1));
        }
        let sql = format!("PRAGMA wal_checkpoint({mode})");
        self.conn
            .query_row(&sql, [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .map_err(|e| format!("wal_checkpoint({mode}): {e}"))
    }

    pub fn checkpoint_passive(&self) -> Result<(i64, i64, i64), String> {
        self.checkpoint("PASSIVE")
    }

    pub fn checkpoint_truncate(&self) -> Result<(i64, i64, i64), String> {
        self.checkpoint("TRUNCATE")
    }

    /// WAL 超过阈值时执行一次 PASSIVE checkpoint（不阻塞读者/写者）
    pub fn maybe_checkpoint_passive(&self, threshold_bytes: u64) -> bool {
        if self.wal_bytes() >= threshold_bytes {
            self.checkpoint_passive().is_ok()
        } else {
            false
        }
    }

    /// 退出清理：PRAGMA optimize → wal_checkpoint(TRUNCATE) → 关闭 SQLite 连接（释放 -wal/-shm）。
    /// 幂等；关闭后 conn 被替换为内存占位连接。
    pub fn close(&mut self) {
        if self.closed {
            return;
        }
        self.closed = true;
        let _ = self.conn.execute_batch("PRAGMA optimize");
        if self.db_path.is_some() {
            let _ = self.checkpoint_truncate();
        }
        if let Ok(dummy) = Connection::open_in_memory() {
            let old = std::mem::replace(&mut self.conn, dummy);
            drop(old);
        }
        self.db_path = None;
    }

    pub fn is_closed(&self) -> bool {
        self.closed
    }

    // ---------------- 增量解析状态 ----------------

    pub fn load_state(&self, session_id: &str, agent_id: &str) -> Option<crate::collector::sessions::AgentState> {
        let raw: Option<String> = self
            .conn
            .query_row(
                "SELECT state_json FROM agent_state WHERE session_id=?1 AND agent_id=?2",
                params![session_id, agent_id],
                |r| r.get(0),
            )
            .ok();
        raw.and_then(|s| serde_json::from_str(&s).ok())
    }

    pub fn save_state(&self, session_id: &str, agent_id: &str, state: &crate::collector::sessions::AgentState, now: f64) -> rusqlite::Result<()> {
        let json = serde_json::to_string(state).unwrap_or_else(|_| "{}".into());
        self.conn.execute(
            "INSERT OR REPLACE INTO agent_state(session_id, agent_id, state_json, updated_ts) VALUES (?1, ?2, ?3, ?4)",
            params![session_id, agent_id, json, now],
        )?;
        Ok(())
    }

    /// 原子提交一次扫描：turns_v2 / messages(+FTS 触发器) / anomaly_events / compact_events / agent_state 同事务写入
    pub fn commit_scan(&mut self, session_id: &str, agent_id: &str, scan: &AgentScan, now: f64) -> rusqlite::Result<()> {
        let tx = self.conn.transaction()?;
        if scan.cleared_turns {
            tx.execute("DELETE FROM turns_v2 WHERE session_id=?1 AND agent=?2", params![session_id, agent_id])?;
            fts::delete_agent(&tx, session_id, agent_id)?;
        }
        if !scan.new_turns.is_empty() {
            let mut stmt = tx.prepare_cached(
                "INSERT OR REPLACE INTO turns_v2(session_id, agent, seq, ts, in_tok, out_tok, cache_in_tok, cache_explicit, \
                 tools, tool_list, summary, flags, model, errored) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14)",
            )?;
            for t in &scan.new_turns {
                stmt.execute(params![
                    session_id,
                    agent_id,
                    t.seq,
                    t.ts,
                    t.in_tok,
                    t.out_tok,
                    t.cache_in_tok,
                    t.cache_explicit as i64,
                    t.tools,
                    serde_json::to_string(&t.tool_list).unwrap_or_else(|_| "[]".into()),
                    t.summary,
                    serde_json::to_string(&t.flags).unwrap_or_else(|_| "[]".into()),
                    t.model,
                    t.errored as i64,
                ])?;
            }
        }
        fts::insert_messages(&tx, &scan.new_messages)?;
        // 异常事件：按 (session, agent) 全量替换，保证状态一致
        tx.execute("DELETE FROM anomaly_events WHERE session_id=?1 AND agent_id=?2", params![session_id, agent_id])?;
        {
            let mut stmt = tx.prepare_cached(
                "INSERT INTO anomaly_events(session_id, agent_id, turn_seq, ts, kind, severity, summary) VALUES (?1,?2,?3,?4,?5,?6,?7)",
            )?;
            for a in &scan.state.anomalies {
                stmt.execute(params![session_id, agent_id, a.turn_seq, a.ts, a.kind, a.severity, a.summary])?;
            }
        }
        if let Some(ev) = &scan.compact {
            let diff_json = ev.diff.as_ref().and_then(|d| serde_json::to_string(d).ok());
            tx.execute(
                "INSERT INTO compact_events(session_id, ts, from_tokens, to_tokens, drop_tokens, diff_json) VALUES (?1,?2,?3,?4,?5,?6)",
                params![ev.session, ev.ts, ev.from_tokens, ev.to_tokens, ev.drop_tokens, diff_json],
            )?;
        }
        // 解析状态与数据同事务提交，减少一次 WAL 提交并保证偏移量与数据一致
        let state_json = serde_json::to_string(&scan.state).unwrap_or_else(|_| "{}".into());
        tx.execute(
            "INSERT OR REPLACE INTO agent_state(session_id, agent_id, state_json, updated_ts) VALUES (?1, ?2, ?3, ?4)",
            params![session_id, agent_id, state_json, now],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn upsert_agent(&self, a: &AgentSummary) -> rusqlite::Result<()> {
        self.conn.execute(
            "INSERT OR REPLACE INTO agents(session_id, agent_id, role_hint, status, last_active_ts, turns, tool_calls, in_tokens, out_tokens) \
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)",
            params![
                a.session_id,
                a.agent_id,
                a.role_hint,
                a.status,
                a.last_active_ts,
                a.turns,
                a.tool_calls,
                a.in_tokens,
                a.out_tokens
            ],
        )?;
        Ok(())
    }

    /// 仅在字段确实变化时更新 agents 行（避免 refresh 期间无意义的写放大）
    pub fn upsert_agent_if_changed(&self, a: &AgentSummary) -> rusqlite::Result<bool> {
        let before = self.conn.total_changes();
        self.conn.execute(
            "INSERT INTO agents(session_id, agent_id, role_hint, status, last_active_ts, turns, tool_calls, in_tokens, out_tokens) \
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9) \
             ON CONFLICT(session_id, agent_id) DO UPDATE SET \
               role_hint=excluded.role_hint, status=excluded.status, last_active_ts=excluded.last_active_ts, \
               turns=excluded.turns, tool_calls=excluded.tool_calls, in_tokens=excluded.in_tokens, out_tokens=excluded.out_tokens \
             WHERE agents.role_hint IS NOT excluded.role_hint OR agents.status IS NOT excluded.status \
                OR agents.last_active_ts IS NOT excluded.last_active_ts OR agents.turns IS NOT excluded.turns \
                OR agents.tool_calls IS NOT excluded.tool_calls OR agents.in_tokens IS NOT excluded.in_tokens \
                OR agents.out_tokens IS NOT excluded.out_tokens",
            params![
                a.session_id,
                a.agent_id,
                a.role_hint,
                a.status,
                a.last_active_ts,
                a.turns,
                a.tool_calls,
                a.in_tokens,
                a.out_tokens
            ],
        )?;
        Ok(self.conn.total_changes() != before)
    }

    pub fn agents_all(&self) -> Vec<AgentSummary> {
        let mut out = Vec::new();
        let Ok(mut stmt) = self.conn.prepare(
            "SELECT session_id, agent_id, COALESCE(role_hint,''), COALESCE(status,'idle'), COALESCE(last_active_ts,0), \
             COALESCE(turns,0), COALESCE(tool_calls,0), COALESCE(in_tokens,0), COALESCE(out_tokens,0) FROM agents",
        ) else {
            return out;
        };
        let rows = stmt.query_map([], |r| {
            Ok(AgentSummary {
                session_id: r.get(0)?,
                agent_id: r.get(1)?,
                role_hint: r.get(2)?,
                status: r.get(3)?,
                last_active_ts: r.get(4)?,
                turns: r.get(5)?,
                tool_calls: r.get(6)?,
                in_tokens: r.get(7)?,
                out_tokens: r.get(8)?,
                cost_cny: 0.0,
                context_tokens: 0,
                context_limit: 0,
                context_pct: None,
                model: None,
                cache_hit_pct: None,
                is_main: false,
                active: false,
            })
        });
        if let Ok(rows) = rows {
            out.extend(rows.filter_map(|x| x.ok()));
        }
        out
    }

    // ---------------- 样本（速度 / 燃烧率） ----------------

    /// 写入一条样本；`min_interval_secs` 内已有样本则跳过。返回是否真正写入。
    pub fn record_sample(
        &self,
        session_id: &str,
        billed_input: i64,
        out_tokens: i64,
        now: f64,
        min_interval_secs: f64,
    ) -> rusqlite::Result<bool> {
        let last: Option<f64> = self
            .conn
            .query_row("SELECT MAX(ts) FROM samples WHERE session_id=?1", params![session_id], |r| r.get(0))
            .ok()
            .flatten();
        if let Some(t) = last {
            if now - t < min_interval_secs {
                return Ok(false);
            }
        }
        self.conn.execute(
            "INSERT INTO samples(ts, session_id, billed_input, out_tokens) VALUES (?1,?2,?3,?4)",
            params![now, session_id, billed_input, out_tokens],
        )?;
        Ok(true)
    }

    /// 批量写入到期样本：所有会话合并在一个事务里，减少 WAL 提交次数。
    pub fn record_samples_batch(
        &mut self,
        rows: &[(String, i64, i64)],
        now: f64,
        min_interval_secs: f64,
    ) -> rusqlite::Result<usize> {
        if rows.is_empty() {
            return Ok(0);
        }
        let tx = self.conn.transaction()?;
        let mut written = 0usize;
        {
            let mut last_stmt = tx.prepare_cached("SELECT MAX(ts) FROM samples WHERE session_id=?1")?;
            let mut ins = tx.prepare_cached(
                "INSERT INTO samples(ts, session_id, billed_input, out_tokens) VALUES (?1,?2,?3,?4)",
            )?;
            for (sid, billed_input, out_tokens) in rows {
                let last: Option<f64> = last_stmt.query_row(params![sid], |r| r.get(0)).ok().flatten();
                if let Some(t) = last {
                    if now - t < min_interval_secs {
                        continue;
                    }
                }
                ins.execute(params![now, sid, billed_input, out_tokens])?;
                written += 1;
            }
        }
        if written == 0 {
            return Ok(0);
        }
        tx.commit()?;
        Ok(written)
    }

    /// 启动时加载每个会话最近一次采样时间戳（供内存节流，避免每次 refresh 查库）
    pub fn sample_last_map(&self) -> HashMap<String, f64> {
        let mut out = HashMap::new();
        if let Ok(mut stmt) = self
            .conn
            .prepare("SELECT session_id, MAX(ts) FROM samples WHERE session_id IS NOT NULL GROUP BY session_id")
        {
            if let Ok(rows) = stmt.query_map([], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, Option<f64>>(1)?.unwrap_or(0.0)))
            }) {
                for (sid, ts) in rows.flatten() {
                    out.insert(sid, ts);
                }
            }
        }
        out
    }

    /// 清理早于 `before` 的 samples，返回删除行数
    pub fn prune_samples(&self, before: f64) -> usize {
        self.conn.execute("DELETE FROM samples WHERE ts < ?1", params![before]).unwrap_or(0)
    }

    // ---------------- 历史保留策略 / 按需维护 ----------------

    /// 按批删除早于 `cutoff_ts` 的历史数据（messages/FTS、turns_v2、anomaly_events、compact_events）。
    /// 每批一个小事务（默认 1000 行），避免长时间持有写锁；messages 的 FTS 由触发器同步删除。
    /// ts<=0 的 messages 视为未知时间，不会被自动清理，避免误删旧库迁移数据。
    pub fn prune_history(&mut self, cutoff_ts: f64, batch_size: usize) -> Result<PruneStats, String> {
        let batch = batch_size.max(1) as i64;
        let mut stats = PruneStats { cutoff_ts, ..Default::default() };
        let mut batches = 0usize;
        stats.messages = delete_batched(
            &mut self.conn,
            "DELETE FROM messages WHERE id IN (SELECT id FROM messages WHERE ts > 0 AND ts < ?1 LIMIT ?2)",
            cutoff_ts,
            batch,
            &mut batches,
        )?;
        stats.turns_v2 = delete_batched(
            &mut self.conn,
            "DELETE FROM turns_v2 WHERE rowid IN (SELECT rowid FROM turns_v2 WHERE ts < ?1 LIMIT ?2)",
            cutoff_ts,
            batch,
            &mut batches,
        )?;
        stats.anomaly_events = delete_batched(
            &mut self.conn,
            "DELETE FROM anomaly_events WHERE id IN (SELECT id FROM anomaly_events WHERE ts IS NOT NULL AND ts < ?1 LIMIT ?2)",
            cutoff_ts,
            batch,
            &mut batches,
        )?;
        stats.compact_events = delete_batched(
            &mut self.conn,
            "DELETE FROM compact_events WHERE id IN (SELECT id FROM compact_events WHERE ts < ?1 LIMIT ?2)",
            cutoff_ts,
            batch,
            &mut batches,
        )?;
        stats.batches = batches;
        stats.total = stats.messages + stats.turns_v2 + stats.anomaly_events + stats.compact_events;
        Ok(stats)
    }

    /// 按需维护：VACUUM（重建压缩数据库）、PRAGMA optimize（更新统计信息）、FTS optimize（合并索引段）。
    /// 不会在启动时自动执行 VACUUM，需由用户/命令显式触发。
    pub fn maintenance(
        &mut self,
        vacuum: bool,
        optimize: bool,
        fts_optimize: bool,
    ) -> Result<MaintenanceReport, String> {
        let t0 = std::time::Instant::now();
        let page_count = |c: &Connection| c.query_row("PRAGMA page_count", [], |r| r.get::<_, i64>(0)).unwrap_or(0);
        let freelist = |c: &Connection| c.query_row("PRAGMA freelist_count", [], |r| r.get::<_, i64>(0)).unwrap_or(0);
        let mut rep = MaintenanceReport {
            vacuum,
            optimize,
            fts_optimize,
            db_bytes_before: self.db_bytes(),
            wal_bytes_before: self.wal_bytes(),
            page_count_before: page_count(&self.conn),
            freelist_before: freelist(&self.conn),
            ..Default::default()
        };
        if fts_optimize {
            fts::optimize(&self.conn).map_err(|e| format!("FTS optimize 失败: {e}"))?;
        }
        if vacuum {
            if self.db_path.is_none() {
                return Err("内存数据库不支持 VACUUM".into());
            }
            self.conn.execute_batch("VACUUM").map_err(|e| format!("VACUUM 失败: {e}"))?;
        }
        if optimize {
            self.conn.execute_batch("PRAGMA optimize").map_err(|e| format!("PRAGMA optimize 失败: {e}"))?;
        }
        if vacuum {
            // WAL 模式下 VACUUM 的产物先写进 WAL，需 TRUNCATE checkpoint 才能让主库文件真正缩小
            let _ = self.checkpoint_truncate();
        }
        rep.db_bytes_after = self.db_bytes();
        rep.wal_bytes_after = self.wal_bytes();
        rep.page_count_after = page_count(&self.conn);
        rep.freelist_after = freelist(&self.conn);
        rep.elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
        Ok(rep)
    }

    pub fn samples_since(&self, session_id: &str, since: f64) -> Vec<SampleRow> {
        let mut out = Vec::new();
        let Ok(mut stmt) = self.conn.prepare(
            "SELECT ts, COALESCE(billed_input,0), COALESCE(out_tokens,0) FROM samples WHERE session_id=?1 AND ts >= ?2 ORDER BY ts",
        ) else {
            return out;
        };
        let rows = stmt.query_map(params![session_id, since], |r| {
            Ok(SampleRow { ts: r.get(0)?, billed_input: r.get(1)?, out_tokens: r.get(2)? })
        });
        if let Ok(rows) = rows {
            out.extend(rows.filter_map(|x| x.ok()));
        }
        out
    }

    // ---------------- 查询（趋势 / 明细 / 成本） ----------------

    pub fn agg_all(&self) -> Vec<AggRow> {
        let mut out = Vec::new();
        let Ok(mut stmt) = self.conn.prepare(
            "SELECT session_id, agent, COALESCE(SUM(in_tok),0), COALESCE(SUM(out_tok),0), \
             COALESCE(SUM(CASE WHEN cache_explicit=1 THEN in_tok ELSE 0 END),0), \
             COALESCE(SUM(CASE WHEN cache_explicit=1 THEN cache_in_tok ELSE 0 END),0), \
             COALESCE(SUM(CASE WHEN cache_explicit=1 THEN 0 ELSE in_tok END),0), COUNT(*) \
             FROM turns_v2 GROUP BY session_id, agent",
        ) else {
            return out;
        };
        let rows = stmt.query_map([], |r| {
            Ok(AggRow {
                session_id: r.get(0)?,
                agent: r.get(1)?,
                in_tok: r.get(2)?,
                out_tok: r.get(3)?,
                explicit_in: r.get(4)?,
                explicit_cache: r.get(5)?,
                est_in_base: r.get(6)?,
                turns: r.get(7)?,
            })
        });
        if let Ok(rows) = rows {
            out.extend(rows.filter_map(|x| x.ok()));
        }
        out
    }

    pub fn agg_since(&self, since: f64) -> AggRow {
        self.conn
            .query_row(
                "SELECT COALESCE(SUM(in_tok),0), COALESCE(SUM(out_tok),0), \
                 COALESCE(SUM(CASE WHEN cache_explicit=1 THEN in_tok ELSE 0 END),0), \
                 COALESCE(SUM(CASE WHEN cache_explicit=1 THEN cache_in_tok ELSE 0 END),0), \
                 COALESCE(SUM(CASE WHEN cache_explicit=1 THEN 0 ELSE in_tok END),0), COUNT(*) \
                 FROM turns_v2 WHERE ts >= ?1",
                params![since],
                |r| {
                    Ok(AggRow {
                        session_id: String::new(),
                        agent: String::new(),
                        in_tok: r.get(0)?,
                        out_tok: r.get(1)?,
                        explicit_in: r.get(2)?,
                        explicit_cache: r.get(3)?,
                        est_in_base: r.get(4)?,
                        turns: r.get(5)?,
                    })
                },
            )
            .unwrap_or_default()
    }

    /// 按 `COALESCE(model, '')` 分组的聚合（时间窗内），保留显式缓存/估算缓存拆分。
    /// 空模型由调用方回退当前解析模型；跨模型混用的历史由各模型分别 `agg_cost_cny` 后求和。
    pub fn agg_since_by_model(&self, since: f64) -> Vec<(String, AggRow)> {
        let mut out = Vec::new();
        let Ok(mut stmt) = self.conn.prepare(
            "SELECT COALESCE(model,'') m, COALESCE(SUM(in_tok),0), COALESCE(SUM(out_tok),0), \
             COALESCE(SUM(CASE WHEN cache_explicit=1 THEN in_tok ELSE 0 END),0), \
             COALESCE(SUM(CASE WHEN cache_explicit=1 THEN cache_in_tok ELSE 0 END),0), \
             COALESCE(SUM(CASE WHEN cache_explicit=1 THEN 0 ELSE in_tok END),0), COUNT(*) \
             FROM turns_v2 WHERE ts >= ?1 GROUP BY m ORDER BY m",
        ) else {
            return out;
        };
        let rows = stmt.query_map(params![since], |r| {
            Ok((
                r.get::<_, String>(0)?,
                AggRow {
                    in_tok: r.get(1)?,
                    out_tok: r.get(2)?,
                    explicit_in: r.get(3)?,
                    explicit_cache: r.get(4)?,
                    est_in_base: r.get(5)?,
                    turns: r.get(6)?,
                    ..AggRow::default()
                },
            ))
        });
        if let Ok(rows) = rows {
            out.extend(rows.filter_map(|x| x.ok()));
        }
        out
    }

    /// 全量按「会话 × Agent × 模型」三维聚合（供会话 / 子智能体 / 项目账单按真实行模型计费）。
    pub fn agg_all_by_session_agent_model(&self) -> Vec<(String, String, String, AggRow)> {
        let mut out = Vec::new();
        let Ok(mut stmt) = self.conn.prepare(
            "SELECT session_id, agent, COALESCE(model,'') m, COALESCE(SUM(in_tok),0), COALESCE(SUM(out_tok),0), \
             COALESCE(SUM(CASE WHEN cache_explicit=1 THEN in_tok ELSE 0 END),0), \
             COALESCE(SUM(CASE WHEN cache_explicit=1 THEN cache_in_tok ELSE 0 END),0), \
             COALESCE(SUM(CASE WHEN cache_explicit=1 THEN 0 ELSE in_tok END),0), COUNT(*) \
             FROM turns_v2 GROUP BY session_id, agent, m",
        ) else {
            return out;
        };
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                AggRow {
                    in_tok: r.get(3)?,
                    out_tok: r.get(4)?,
                    explicit_in: r.get(5)?,
                    explicit_cache: r.get(6)?,
                    est_in_base: r.get(7)?,
                    turns: r.get(8)?,
                    ..AggRow::default()
                },
            ))
        });
        if let Ok(rows) = rows {
            out.extend(rows.filter_map(|x| x.ok()));
        }
        out
    }

    /// 给定会话集合的（输入, 输出）token 合计（跨会话下全部 Agent），供「按对话 / 按项目」换模型比价试算
    pub fn tokens_for_sessions(&self, session_ids: &[String]) -> (i64, i64) {
        if session_ids.is_empty() {
            return (0, 0);
        }
        let placeholders = vec!["?"; session_ids.len()].join(",");
        let sql = format!(
            "SELECT COALESCE(SUM(in_tok),0), COALESCE(SUM(out_tok),0) FROM turns_v2 WHERE session_id IN ({placeholders})"
        );
        let Ok(mut stmt) = self.conn.prepare(&sql) else {
            return (0, 0);
        };
        stmt.query_row(rusqlite::params_from_iter(session_ids.iter()), |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))
            .unwrap_or((0, 0))
    }

    pub fn turns_for(&self, session_id: &str, agent: &str, limit: i64) -> Vec<TurnDbRow> {
        let mut out = Vec::new();
        let Ok(mut stmt) = self.conn.prepare(
            "SELECT session_id, agent, seq, ts, in_tok, out_tok, cache_in_tok, cache_explicit, tools, tool_list, \
             summary, flags, model, errored FROM turns_v2 WHERE session_id=?1 AND agent=?2 ORDER BY seq DESC LIMIT ?3",
        ) else {
            return out;
        };
        let rows = stmt.query_map(params![session_id, agent, limit], row_to_turn);
        if let Ok(rows) = rows {
            out.extend(rows.filter_map(|x| x.ok()));
        }
        out.reverse();
        out
    }

    pub fn turns_since(&self, since: f64) -> Vec<TurnDbRow> {
        let mut out = Vec::new();
        let Ok(mut stmt) = self.conn.prepare(
            "SELECT session_id, agent, seq, ts, in_tok, out_tok, cache_in_tok, cache_explicit, tools, tool_list, \
             summary, flags, model, errored FROM turns_v2 WHERE ts >= ?1 ORDER BY ts, seq",
        ) else {
            return out;
        };
        let rows = stmt.query_map(params![since], row_to_turn);
        if let Ok(rows) = rows {
            out.extend(rows.filter_map(|x| x.ok()));
        }
        out
    }

    /// 按「本地日期 × 模型」聚合，保留显式缓存/估算缓存拆分。
    pub fn daily(&self) -> Vec<DayModelBucket> {
        let mut out = Vec::new();
        let Ok(mut stmt) = self.conn.prepare(
            "SELECT date(ts,'unixepoch','localtime') d, COALESCE(model,'') m, COALESCE(SUM(in_tok),0), \
             COALESCE(SUM(out_tok),0), \
             COALESCE(SUM(CASE WHEN cache_explicit=1 THEN in_tok ELSE 0 END),0), \
             COALESCE(SUM(CASE WHEN cache_explicit=1 THEN cache_in_tok ELSE 0 END),0), \
             COALESCE(SUM(CASE WHEN cache_explicit=1 THEN 0 ELSE in_tok END),0), COUNT(*) \
             FROM turns_v2 GROUP BY d, m ORDER BY d, m",
        ) else {
            return out;
        };
        let rows = stmt.query_map([], |r| {
            Ok(DayModelBucket {
                day: r.get(0)?,
                model: r.get(1)?,
                agg: AggRow {
                    in_tok: r.get(2)?,
                    out_tok: r.get(3)?,
                    explicit_in: r.get(4)?,
                    explicit_cache: r.get(5)?,
                    est_in_base: r.get(6)?,
                    turns: r.get(7)?,
                    ..AggRow::default()
                },
            })
        });
        if let Ok(rows) = rows {
            out.extend(rows.filter_map(|x| x.ok()));
        }
        out
    }

    /// 某本地日按「小时 × 模型」聚合，保留显式缓存/估算缓存拆分。
    pub fn hourly_on(&self, local_day: &str) -> Vec<HourModelBucket> {
        let mut out = Vec::new();
        let Ok(mut stmt) = self.conn.prepare(
            "SELECT CAST(strftime('%H', ts,'unixepoch','localtime') AS INTEGER) h, COALESCE(model,'') m, \
             COALESCE(SUM(in_tok),0), COALESCE(SUM(out_tok),0), \
             COALESCE(SUM(CASE WHEN cache_explicit=1 THEN in_tok ELSE 0 END),0), \
             COALESCE(SUM(CASE WHEN cache_explicit=1 THEN cache_in_tok ELSE 0 END),0), \
             COALESCE(SUM(CASE WHEN cache_explicit=1 THEN 0 ELSE in_tok END),0), COUNT(*) \
             FROM turns_v2 WHERE date(ts,'unixepoch','localtime') = ?1 \
             GROUP BY h, m ORDER BY h, m",
        ) else {
            return out;
        };
        let rows = stmt.query_map(params![local_day], |r| {
            Ok(HourModelBucket {
                h: r.get(0)?,
                model: r.get(1)?,
                agg: AggRow {
                    in_tok: r.get(2)?,
                    out_tok: r.get(3)?,
                    explicit_in: r.get(4)?,
                    explicit_cache: r.get(5)?,
                    est_in_base: r.get(6)?,
                    turns: r.get(7)?,
                    ..AggRow::default()
                },
            })
        });
        if let Ok(rows) = rows {
            out.extend(rows.filter_map(|x| x.ok()));
        }
        out
    }

    pub fn top_sessions(&self, limit: i64) -> Vec<TopSessionRow> {
        let mut out = Vec::new();
        let Ok(mut stmt) = self.conn.prepare(
            "SELECT session_id, COALESCE(SUM(in_tok),0), COALESCE(SUM(out_tok),0), COUNT(*) FROM turns_v2 \
             GROUP BY session_id ORDER BY SUM(out_tok) DESC LIMIT ?1",
        ) else {
            return out;
        };
        let rows = stmt.query_map(params![limit], |r| {
            Ok(TopSessionRow {
                session: r.get(0)?,
                title: None,
                in_tok: r.get(1)?,
                out_tok: r.get(2)?,
                turns: r.get(3)?,
                cost_cny: 0.0,
            })
        });
        if let Ok(rows) = rows {
            out.extend(rows.filter_map(|x| x.ok()));
        }
        out
    }

    pub fn trend_totals(&self) -> TrendTotals {
        self.conn
            .query_row(
                "SELECT COUNT(*), COALESCE(SUM(in_tok),0), COALESCE(SUM(out_tok),0), \
                 COUNT(DISTINCT date(ts,'unixepoch','localtime')) FROM turns_v2",
                [],
                |r| Ok(TrendTotals { turns: r.get(0)?, in_tok: r.get(1)?, out_tok: r.get(2)?, active_days: r.get(3)? }),
            )
            .unwrap_or_default()
    }

    /// 近 N 天按「本地日期 × 模型」聚合，保留显式缓存/估算缓存拆分。
    pub fn heatmap_since(&self, since_ts: f64) -> Vec<DayModelBucket> {
        let mut out = Vec::new();
        let Ok(mut stmt) = self.conn.prepare(
            "SELECT date(ts,'unixepoch','localtime') d, COALESCE(model,'') m, COALESCE(SUM(in_tok),0), \
             COALESCE(SUM(out_tok),0), \
             COALESCE(SUM(CASE WHEN cache_explicit=1 THEN in_tok ELSE 0 END),0), \
             COALESCE(SUM(CASE WHEN cache_explicit=1 THEN cache_in_tok ELSE 0 END),0), \
             COALESCE(SUM(CASE WHEN cache_explicit=1 THEN 0 ELSE in_tok END),0), COUNT(*) \
             FROM turns_v2 WHERE ts >= ?1 GROUP BY d, m ORDER BY d, m",
        ) else {
            return out;
        };
        let rows = stmt.query_map(params![since_ts], |r| {
            Ok(DayModelBucket {
                day: r.get(0)?,
                model: r.get(1)?,
                agg: AggRow {
                    in_tok: r.get(2)?,
                    out_tok: r.get(3)?,
                    explicit_in: r.get(4)?,
                    explicit_cache: r.get(5)?,
                    est_in_base: r.get(6)?,
                    turns: r.get(7)?,
                    ..AggRow::default()
                },
            })
        });
        if let Ok(rows) = rows {
            out.extend(rows.filter_map(|x| x.ok()));
        }
        out
    }

    /// 近 N 天按「本地日期 × 会话 × 模型」聚合，用于热力图点击后筛选当日会话（保留缓存拆分）。
    pub fn day_sessions_since(&self, since_ts: f64) -> Vec<DaySessionModelBucket> {
        let mut out = Vec::new();
        let Ok(mut stmt) = self.conn.prepare(
            "SELECT date(ts,'unixepoch','localtime') d, session_id, COALESCE(model,'') m, \
             COALESCE(SUM(in_tok),0), COALESCE(SUM(out_tok),0), \
             COALESCE(SUM(CASE WHEN cache_explicit=1 THEN in_tok ELSE 0 END),0), \
             COALESCE(SUM(CASE WHEN cache_explicit=1 THEN cache_in_tok ELSE 0 END),0), \
             COALESCE(SUM(CASE WHEN cache_explicit=1 THEN 0 ELSE in_tok END),0), COUNT(*) \
             FROM turns_v2 WHERE ts >= ?1 \
             GROUP BY d, session_id, m ORDER BY d, session_id, m",
        ) else {
            return out;
        };
        let rows = stmt.query_map(params![since_ts], |r| {
            Ok(DaySessionModelBucket {
                day: r.get(0)?,
                session: r.get(1)?,
                model: r.get(2)?,
                agg: AggRow {
                    in_tok: r.get(3)?,
                    out_tok: r.get(4)?,
                    explicit_in: r.get(5)?,
                    explicit_cache: r.get(6)?,
                    est_in_base: r.get(7)?,
                    turns: r.get(8)?,
                    ..AggRow::default()
                },
            })
        });
        if let Ok(rows) = rows {
            out.extend(rows.filter_map(|x| x.ok()));
        }
        out
    }

    pub fn compact_events(&self, limit: i64) -> Vec<CompactEvent> {
        let mut out = Vec::new();
        let Ok(mut stmt) = self.conn.prepare(
            "SELECT id, session_id, ts, from_tokens, to_tokens, drop_tokens, diff_json FROM compact_events ORDER BY ts DESC, id DESC LIMIT ?1",
        ) else {
            return out;
        };
        let rows = stmt.query_map(params![limit], |r| {
            let diff_raw: Option<String> = r.get(6).ok().flatten();
            let diff = diff_raw.and_then(|s| serde_json::from_str::<CompactDiff>(&s).ok());
            Ok(CompactEvent {
                id: r.get(0)?,
                session: r.get(1)?,
                ts: r.get::<_, Option<f64>>(2)?.unwrap_or(0.0),
                from_tokens: r.get(3)?,
                to_tokens: r.get(4)?,
                drop_tokens: r.get(5)?,
                diff,
            })
        });
        if let Ok(rows) = rows {
            out.extend(rows.filter_map(|x| x.ok()));
        }
        out
    }

    pub fn recent_anomalies(&self, limit: i64) -> Vec<AnomalyEvent> {
        let mut out = Vec::new();
        let Ok(mut stmt) = self.conn.prepare(
            "SELECT id, COALESCE(session_id,''), COALESCE(agent_id,''), COALESCE(turn_seq,0), COALESCE(ts,0), \
             COALESCE(kind,''), COALESCE(severity,'warn'), COALESCE(summary,'') FROM anomaly_events \
             ORDER BY ts DESC, id DESC LIMIT ?1",
        ) else {
            return out;
        };
        let rows = stmt.query_map(params![limit], |r| {
            Ok(AnomalyEvent {
                id: r.get(0)?,
                session_id: r.get(1)?,
                agent_id: r.get(2)?,
                turn_seq: r.get(3)?,
                ts: r.get(4)?,
                kind: r.get(5)?,
                severity: r.get(6)?,
                summary: r.get(7)?,
            })
        });
        if let Ok(rows) = rows {
            out.extend(rows.filter_map(|x| x.ok()));
        }
        out
    }

    pub fn count_events(&self, session_id: &str, kind: &str) -> i64 {
        self.conn
            .query_row(
                "SELECT COUNT(*) FROM anomaly_events WHERE session_id=?1 AND kind=?2",
                params![session_id, kind],
                |r| r.get(0),
            )
            .unwrap_or(0)
    }
}

fn row_to_turn(r: &rusqlite::Row<'_>) -> rusqlite::Result<TurnDbRow> {
    let tool_list_raw: String = r.get::<_, Option<String>>(9)?.unwrap_or_else(|| "[]".into());
    let flags_raw: String = r.get::<_, Option<String>>(11)?.unwrap_or_else(|| "[]".into());
    Ok(TurnDbRow {
        session_id: r.get(0)?,
        agent: r.get(1)?,
        seq: r.get(2)?,
        ts: r.get(3)?,
        in_tok: r.get(4)?,
        out_tok: r.get(5)?,
        cache_in_tok: r.get(6)?,
        cache_explicit: r.get::<_, i64>(7)? != 0,
        tools: r.get(8)?,
        tool_list: serde_json::from_str(&tool_list_raw).unwrap_or_default(),
        summary: r.get::<_, Option<String>>(10)?.unwrap_or_default(),
        flags: serde_json::from_str(&flags_raw).unwrap_or_default(),
        model: r.get(12)?,
        errored: r.get::<_, i64>(13)? != 0,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::collector::sessions;

    fn fixture_root(tag: &str) -> tempfile::TempDir {
        tempfile::Builder::new()
            .prefix(&format!("dounai_hist_test_{tag}_"))
            .tempdir()
            .unwrap()
    }

    #[test]
    fn commit_scan_and_query_turns() {
        let root = fixture_root("commit");
        let base = root.path();
        let sys = base.join("s1/agents/a1/system");
        std::fs::create_dir_all(&sys).unwrap();
        std::fs::write(
            sys.join("trajectory.jsonl"),
            concat!(
                "{\"role\":\"user\",\"content\":\"hi\"}\n",
                "{\"role\":\"assistant\",\"content\":\"ok\",\"tool_calls\":[{\"id\":\"1\",\"function\":{\"name\":\"read_file\",\"arguments\":{\"p\":\"a\"}}}]}\n",
                "{\"role\":\"assistant\",\"content\":\"done\"}\n"
            ),
        )
        .unwrap();
        let scan = sessions::scan_agent(base, "s1", "a1", 100000, None, 1000.0, Some("m")).unwrap();
        let mut store = HistoryStore::open_in_memory().unwrap();
        store.commit_scan("s1", "a1", &scan, 1000.0).unwrap();
        store.save_state("s1", "a1", &scan.state, 1000.0).unwrap();

        let rows = store.turns_for("s1", "a1", 10);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].seq, 1);
        assert_eq!(rows[0].tool_list, vec![("read_file".to_string(), 1)]);
        assert_eq!(rows[1].seq, 2);
        let agg = store.agg_all();
        assert_eq!(agg.len(), 1);
        assert_eq!(agg[0].turns, 2);
        assert_eq!(agg[0].in_tok, rows[0].in_tok + rows[1].in_tok);
        let total = store.trend_totals();
        assert_eq!(total.turns, 2);
        let st = store.load_state("s1", "a1").unwrap();
        assert_eq!(st.seq, 2);
        // FTS 可搜
        let hits = fts::search(&store.conn, "done", None, 10);
        assert_eq!(hits.len(), 1);

        // 重写 + commit 会清理旧 turns/FTS
        let mut scan2 = sessions::scan_agent(base, "s1", "a1", 100000, Some(&scan.state), 2000.0, Some("m")).unwrap();
        // 模拟 compact：文件缩短
        std::fs::write(sys.join("trajectory.jsonl"), "{\"role\":\"assistant\",\"content\":\"压缩后\"}\n").unwrap();
        scan2 = sessions::scan_agent(base, "s1", "a1", 100000, Some(&scan.state), 2000.0, Some("m")).unwrap();
        assert!(scan2.rewritten);
        store.commit_scan("s1", "a1", &scan2, 2000.0).unwrap();
        let rows = store.turns_for("s1", "a1", 10);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].seq, 1);
        assert!(fts::search(&store.conn, "done", None, 10).is_empty());
        assert_eq!(store.compact_events(5).len(), 1);
        // TempDir drop 自动清理
    }

    #[test]
    fn sample_throttling_and_speed_queries() {
        let store = HistoryStore::open_in_memory().unwrap();
        assert!(store.record_sample("s1", 100, 10, 1000.0, 45.0).unwrap());
        assert!(!store.record_sample("s1", 110, 20, 1030.0, 45.0).unwrap()); // 30 秒内，被节流
        assert!(store.record_sample("s1", 200, 80, 1046.0, 45.0).unwrap());
        assert_eq!(store.samples_since("s1", 0.0).len(), 2);
        let rows = store.samples_since("s1", 0.0);
        assert_eq!(rows[1].out_tokens, 80);
        assert_eq!(store.prune_samples(1040.0), 1);
        assert_eq!(store.samples_since("s1", 0.0).len(), 1);
    }

    #[test]
    fn record_samples_batch_groups_writes_and_respects_interval() {
        let mut store = HistoryStore::open_in_memory().unwrap();
        let rows = vec![("s1".to_string(), 100, 10), ("s2".to_string(), 200, 20)];
        assert_eq!(store.record_samples_batch(&rows, 1000.0, 45.0).unwrap(), 2);
        // 未到间隔：即使传入也跳过
        assert_eq!(store.record_samples_batch(&rows, 1020.0, 45.0).unwrap(), 0);
        // 到间隔：写入
        assert_eq!(store.record_samples_batch(&rows[..1], 1046.0, 45.0).unwrap(), 1);
        assert_eq!(store.samples_since("s1", 0.0).len(), 2);
        assert_eq!(store.samples_since("s2", 0.0).len(), 1);
        let last = store.sample_last_map();
        assert_eq!(last.get("s1").copied().unwrap(), 1046.0);
        assert_eq!(last.get("s2").copied().unwrap(), 1000.0);
    }

    #[test]
    fn wal_checkpoint_and_close_cleanup_sidecars() {
        let dir = fixture_root("wal");
        let db = dir.path().join("history.db");
        let mut store = HistoryStore::open(&db).unwrap();
        // 写入一些数据产生 WAL
        {
            let tx = store.conn.transaction().unwrap();
            let msgs: Vec<FtsMessage> = (0..50)
                .map(|i| FtsMessage {
                    session_id: "s1".into(),
                    agent_id: "a1".into(),
                    turn_seq: i,
                    role: "assistant".into(),
                    tools: String::new(),
                    content: format!("性能测试消息 {i} 中文内容"),
                    ts: 1000.0,
                })
                .collect();
            fts::insert_messages(&tx, &msgs).unwrap();
            tx.commit().unwrap();
        }
        assert!(store.wal_bytes() > 0, "WAL should have data before checkpoint");
        let (busy, log, ckpt) = store.checkpoint_passive().unwrap();
        assert_eq!(busy, 0);
        assert!(log >= 0 && ckpt >= 0);
        let _ = store.checkpoint_truncate().unwrap();
        assert!(store.wal_bytes() <= 4096, "wal after TRUNCATE should be ~0, got {}", store.wal_bytes());
        store.close();
        assert!(store.is_closed());
        // close 后连接已释放：-wal 为 0 或不存在，-shm 不再残留
        let wal = sidecar_path(&db, "-wal");
        let shm = sidecar_path(&db, "-shm");
        let wal_len = std::fs::metadata(&wal).map(|m| m.len()).unwrap_or(0);
        assert!(wal_len <= 1024 * 1024, "wal after close = {wal_len}");
        assert!(!shm.exists(), "-shm should be removed after close");
        // 数据库内容仍完整可再次打开
        let store2 = HistoryStore::open(&db).unwrap();
        let n: i64 = store2.conn.query_row("SELECT COUNT(*) FROM messages", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 50);
        assert_eq!(fts::search(&store2.conn, "中文内容", None, 100).len(), 50);
        drop(store2);
    }

    #[test]
    fn upsert_agent_if_changed_skips_unchanged_rows() {
        let store = HistoryStore::open_in_memory().unwrap();
        let a = AgentSummary {
            session_id: "s1".into(),
            agent_id: "a1".into(),
            role_hint: "main".into(),
            status: "idle".into(),
            last_active_ts: 1000.0,
            turns: 3,
            tool_calls: 2,
            in_tokens: 100,
            out_tokens: 50,
            ..Default::default()
        };
        assert!(store.upsert_agent_if_changed(&a).unwrap());
        assert!(!store.upsert_agent_if_changed(&a).unwrap());
        let mut b = a.clone();
        b.turns = 4;
        assert!(store.upsert_agent_if_changed(&b).unwrap());
        assert_eq!(store.agents_all()[0].turns, 4);
    }

    #[test]
    fn prune_history_deletes_expired_in_batches_and_keeps_new() {
        let mut store = HistoryStore::open_in_memory().unwrap();
        let msgs = vec![
            FtsMessage { session_id: "s1".into(), agent_id: "a1".into(), turn_seq: 1, role: "user".into(), tools: String::new(), content: "过期关键词甲 旧数据".into(), ts: 1000.0 },
            FtsMessage { session_id: "s1".into(), agent_id: "a1".into(), turn_seq: 2, role: "user".into(), tools: String::new(), content: "过期关键词乙 旧数据".into(), ts: 1100.0 },
            FtsMessage { session_id: "s1".into(), agent_id: "a1".into(), turn_seq: 3, role: "user".into(), tools: String::new(), content: "过期关键词丙 旧数据".into(), ts: 1200.0 },
            FtsMessage { session_id: "s1".into(), agent_id: "a1".into(), turn_seq: 4, role: "user".into(), tools: String::new(), content: "保留关键词丁 新数据".into(), ts: 5000.0 },
            // ts=0：未知时间，迁移旧数据，不能被自动清理
            FtsMessage { session_id: "s1".into(), agent_id: "a1".into(), turn_seq: 5, role: "user".into(), tools: String::new(), content: "未知时间关键词戊".into(), ts: 0.0 },
        ];
        fts::insert_messages(&store.conn, &msgs).unwrap();
        store.conn.execute_batch(
            "INSERT INTO turns_v2(session_id,agent,seq,ts,in_tok,out_tok,tool_list,summary,flags) VALUES \
             ('s1','a1',1,1000.0,10,5,'[]','','[]'), ('s1','a1',2,1100.0,10,5,'[]','','[]'), \
             ('s1','a1',3,1200.0,10,5,'[]','','[]'), ('s1','a1',4,5000.0,10,5,'[]','','[]'); \
             INSERT INTO anomaly_events(session_id,agent_id,turn_seq,ts,kind,severity,summary) VALUES \
             ('s1','a1',1,1000.0,'k','low','old'), ('s1','a1',4,5000.0,'k','low','new'); \
             INSERT INTO compact_events(session_id,ts,from_tokens,to_tokens,drop_tokens) VALUES \
             ('s1',1000.0,1,1,0), ('s1',5000.0,1,1,0);",
        )
        .unwrap();
        let cutoff = 3000.0;
        let stats = store.prune_history(cutoff, 2).unwrap();
        assert_eq!(stats.messages, 3);
        assert_eq!(stats.turns_v2, 3);
        assert_eq!(stats.anomaly_events, 1);
        assert_eq!(stats.compact_events, 1);
        assert!(stats.batches >= 4, "batches={}", stats.batches);
        let msg_n: i64 = store.conn.query_row("SELECT COUNT(*) FROM messages", [], |r| r.get(0)).unwrap();
        let fts_n: i64 = store.conn.query_row("SELECT COUNT(*) FROM messages_fts", [], |r| r.get(0)).unwrap();
        assert_eq!(msg_n, 2, "expired 3 deleted, new + unknown-ts kept");
        assert_eq!(msg_n, fts_n);
        assert!(fts::search(&store.conn, "过期关键词甲", None, 10).is_empty());
        assert_eq!(fts::search(&store.conn, "保留关键词丁", None, 10).len(), 1);
        assert_eq!(fts::search(&store.conn, "未知时间关键词戊", None, 10).len(), 1);
        fts::integrity_check(&store.conn).unwrap();
        let turns_n: i64 = store.conn.query_row("SELECT COUNT(*) FROM turns_v2", [], |r| r.get(0)).unwrap();
        assert_eq!(turns_n, 1);
        let an_n: i64 = store.conn.query_row("SELECT COUNT(*) FROM anomaly_events", [], |r| r.get(0)).unwrap();
        assert_eq!(an_n, 1);
        let ce_n: i64 = store.conn.query_row("SELECT COUNT(*) FROM compact_events", [], |r| r.get(0)).unwrap();
        assert_eq!(ce_n, 1);
        // 再跑一次：无可删数据
        let again = store.prune_history(cutoff, 2).unwrap();
        assert_eq!(again.total, 0);
    }

    #[test]
    fn maintenance_vacuum_reclaims_free_pages() {
        let dir = fixture_root("vacuum");
        let db = dir.path().join("history.db");
        let mut store = HistoryStore::open(&db).unwrap();
        {
            let tx = store.conn.transaction().unwrap();
            let msgs: Vec<FtsMessage> = (0..160)
                .map(|i| FtsMessage {
                    session_id: "s1".into(),
                    agent_id: "a1".into(),
                    turn_seq: i,
                    role: "assistant".into(),
                    tools: String::new(),
                    content: format!("vacuum filler {i} {}", "x".repeat(600)),
                    ts: 1000.0 + i as f64,
                })
                .collect();
            fts::insert_messages(&tx, &msgs).unwrap();
            tx.commit().unwrap();
        }
        // 删掉大部分数据，制造空闲页；先把 WAL 落回主库再测量（WAL 模式下未 checkpoint 前主库文件不反映真实页数）
        store.conn.execute("DELETE FROM messages WHERE turn_seq < 150", []).unwrap();
        let _ = store.checkpoint_truncate().unwrap();
        let pages_before: i64 = store.conn.query_row("PRAGMA page_count", [], |r| r.get(0)).unwrap();
        let free_before: i64 = store.conn.query_row("PRAGMA freelist_count", [], |r| r.get(0)).unwrap();
        assert!(free_before > 0, "expected free pages after delete");
        let rep = store.maintenance(true, true, true).unwrap();
        assert!(rep.vacuum && rep.optimize && rep.fts_optimize);
        assert!(rep.freelist_after == 0, "freelist_after={}", rep.freelist_after);
        assert!(rep.page_count_after < pages_before, "pages {} -> {}", pages_before, rep.page_count_after);
        assert!(rep.db_bytes_after < rep.db_bytes_before, "db {} -> {}", rep.db_bytes_before, rep.db_bytes_after);
        assert!(rep.wal_bytes_after <= 1024 * 1024, "wal_after={}", rep.wal_bytes_after);
        assert_eq!(fts::search(&store.conn, "vacuum filler", None, 200).len(), 10);
        fts::integrity_check(&store.conn).unwrap();
    }

    fn create_legacy_v4_db(path: &Path) {
        let conn = Connection::open(path).unwrap();
        conn.execute_batch(
            "CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT); \
             INSERT INTO meta(key,value) VALUES ('schema_version','2'); \
             CREATE TABLE turns_v2 (session_id TEXT NOT NULL, agent TEXT NOT NULL DEFAULT '', seq INTEGER NOT NULL, \
               ts REAL NOT NULL DEFAULT 0, in_tok INTEGER NOT NULL DEFAULT 0, out_tok INTEGER NOT NULL DEFAULT 0, \
               cache_in_tok INTEGER NOT NULL DEFAULT 0, cache_explicit INTEGER NOT NULL DEFAULT 0, tools INTEGER NOT NULL DEFAULT 0, \
               tool_list TEXT NOT NULL DEFAULT '[]', summary TEXT NOT NULL DEFAULT '', flags TEXT NOT NULL DEFAULT '[]', \
               model TEXT, errored INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (session_id, agent, seq)); \
             INSERT INTO turns_v2(session_id,agent,seq,ts,in_tok,out_tok) VALUES ('s1','a1',1,1000.0,10,5); \
             CREATE VIRTUAL TABLE messages_fts USING fts5(session_id UNINDEXED, agent_id UNINDEXED, turn_seq UNINDEXED, \
               role UNINDEXED, tools, content, tokenize='trigram');",
        )
        .unwrap();
        let long_content = format!("中文标定逻辑开头 {}", "长".repeat(260));
        let rows = [
            ("user", "", "请检查标定逻辑与温度漂移"),
            ("assistant", "read_file", long_content.as_str()),
            ("tool", "run_terminal", "Exit code 1: assertion failed at line 42"),
        ];
        for (i, (role, tools, content)) in rows.iter().enumerate() {
            conn.execute(
                "INSERT INTO messages_fts(session_id, agent_id, turn_seq, role, tools, content) VALUES (?1,?2,?3,?4,?5,?6)",
                params!["s1", "a1", (i + 1) as i64, role, tools, content],
            )
            .unwrap();
        }
        conn.pragma_update(None, "user_version", 4i64).unwrap();
    }

    #[test]
    fn migrate_v4_to_v5_keeps_chinese_search_counts_and_is_idempotent() {
        let dir = fixture_root("migrate");
        let db = dir.path().join("history.db");
        create_legacy_v4_db(&db);
        // 迁移前确认旧结构：user_version=4 且存在 messages_fts_content
        {
            let raw = Connection::open(&db).unwrap();
            let uv: i64 = raw.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
            assert_eq!(uv, 4);
            let cnt: i64 = raw.query_row("SELECT COUNT(*) FROM messages_fts_content", [], |r| r.get(0)).unwrap();
            assert_eq!(cnt, 3);
        }
        let limits = FtsLimits { msg_chars: 200, tool_chars: 100 };
        let mut store = HistoryStore::open_with_limits(&db, limits).unwrap();
        let uv: i64 = store.conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(uv, 5);
        let msg_n: i64 = store.conn.query_row("SELECT COUNT(*) FROM messages", [], |r| r.get(0)).unwrap();
        let fts_n: i64 = store.conn.query_row("SELECT COUNT(*) FROM messages_fts", [], |r| r.get(0)).unwrap();
        assert_eq!(msg_n, 3);
        assert_eq!(fts_n, 3);
        // 旧 shadow 表已清除，不存在重复正文
        let content_table: i64 = store
            .conn
            .query_row("SELECT COUNT(*) FROM sqlite_master WHERE name='messages_fts_content'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(content_table, 0);
        let fts_sql: String = store
            .conn
            .query_row("SELECT sql FROM sqlite_master WHERE name='messages_fts'", [], |r| r.get(0))
            .unwrap();
        assert!(fts_sql.contains("content='messages'"), "fts_sql={fts_sql}");
        // 中文 / 英文搜索仍可用（两条消息含「标定逻辑」）
        assert_eq!(fts::search(&store.conn, "标定逻辑", None, 10).len(), 2);
        assert_eq!(fts::search(&store.conn, "断言", None, 10).len(), 0); // 仅 2 字走 LIKE，不匹配
        assert_eq!(fts::search(&store.conn, "assertion failed", None, 10).len(), 1);
        assert_eq!(fts::search(&store.conn, "温度漂移", Some("s1"), 10).len(), 1);
        fts::integrity_check(&store.conn).unwrap();
        // 新上限生效：超长正文被截断到 200 字符（开头保留，结尾 "长长长..." 仍匹配，改搜尾部独特词验证截断）
        let long_len: i64 = store
            .conn
            .query_row("SELECT length(content) FROM messages WHERE role='assistant'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(long_len, 200);
        assert!(fts::search(&store.conn, "标定逻辑开头", None, 10).len() == 1);
        // ts 回填为该会话 turn 的 ts
        let ts: f64 = store
            .conn
            .query_row("SELECT ts FROM messages WHERE role='user'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(ts, 1000.0);
        // 迁移前备份存在且保留完整旧正文
        let backup = dir.path().join("history_v4_fts_backup.db");
        assert!(backup.exists(), "lightweight backup should exist");
        {
            let bak = Connection::open(&backup).unwrap();
            let n: i64 = bak.query_row("SELECT COUNT(*) FROM messages", [], |r| r.get(0)).unwrap();
            assert_eq!(n, 3);
            let old_len: i64 = bak
                .query_row("SELECT length(content) FROM messages WHERE role='assistant'", [], |r| r.get(0))
                .unwrap();
            assert!(old_len > 260, "backup keeps original untruncated content, got {old_len}");
        }
        drop(store);
        // 幂等重开：不重复迁移、不覆盖备份、数据仍一致
        let store2 = HistoryStore::open_with_limits(&db, limits).unwrap();
        let msg_n2: i64 = store2.conn.query_row("SELECT COUNT(*) FROM messages", [], |r| r.get(0)).unwrap();
        let fts_n2: i64 = store2.conn.query_row("SELECT COUNT(*) FROM messages_fts", [], |r| r.get(0)).unwrap();
        assert_eq!(msg_n2, 3);
        assert_eq!(fts_n2, 3);
        assert_eq!(fts::search(&store2.conn, "标定逻辑", None, 10).len(), 2);
        drop(store2);
    }

    #[test]
    fn rollback_v5_to_v4_then_reopen_migrates_again() {
        let dir = fixture_root("rollback");
        let db = dir.path().join("history.db");
        let mut store = HistoryStore::open(&db).unwrap();
        let msgs = vec![
            FtsMessage { session_id: "s1".into(), agent_id: "a1".into(), turn_seq: 1, role: "user".into(), tools: String::new(), content: "回滚测试中文内容一".into(), ts: 1000.0 },
            FtsMessage { session_id: "s1".into(), agent_id: "a1".into(), turn_seq: 2, role: "assistant".into(), tools: String::new(), content: "回滚测试中文内容二".into(), ts: 1001.0 },
        ];
        fts::insert_messages(&store.conn, &msgs).unwrap();
        store.rollback_fts_v5().unwrap();
        let uv: i64 = store.conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(uv, 4);
        let old_content: i64 = store.conn.query_row("SELECT COUNT(*) FROM messages_fts_content", [], |r| r.get(0)).unwrap();
        assert_eq!(old_content, 2);
        let old_tbl: i64 = store.conn.query_row("SELECT COUNT(*) FROM sqlite_master WHERE name='messages'", [], |r| r.get(0)).unwrap();
        assert_eq!(old_tbl, 0);
        let hits = fts::search(&store.conn, "回滚测试", None, 10);
        assert_eq!(hits.len(), 2);
        drop(store);
        // 再次用新版打开自动迁移回 v5
        let store2 = HistoryStore::open(&db).unwrap();
        let uv2: i64 = store2.conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(uv2, 5);
        assert_eq!(fts::search(&store2.conn, "回滚测试", None, 10).len(), 2);
        let n: i64 = store2.conn.query_row("SELECT COUNT(*) FROM messages", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 2);
    }

    #[test]
    fn trend_buckets_keep_explicit_cache_and_model_split() {
        let store = HistoryStore::open_in_memory().unwrap();
        store
            .conn
            .execute_batch(
                "INSERT INTO turns_v2(session_id,agent,seq,ts,in_tok,out_tok,cache_in_tok,cache_explicit,tools,tool_list,summary,flags,model,errored) VALUES \
                 ('s1','a',1,1000.0,100,50,40,1,0,'[]','','[]','m1',0), \
                 ('s1','a',2,1060.0,200,60,0,0,0,'[]','','[]','m1',0), \
                 ('s2','a',1,1000.0,300,70,100,1,0,'[]','','[]','m2',0);",
            )
            .unwrap();
        let day: String = store
            .conn
            .query_row("SELECT date(1000,'unixepoch','localtime')", [], |r| r.get(0))
            .unwrap();

        // daily：按 (day, model) 分组，保留显式缓存与估算基数拆分
        let daily = store.daily();
        assert_eq!(daily.len(), 2);
        let m1 = daily.iter().find(|b| b.model == "m1").unwrap();
        assert_eq!(m1.agg.in_tok, 300);
        assert_eq!(m1.agg.out_tok, 110);
        assert_eq!(m1.agg.explicit_in, 100);
        assert_eq!(m1.agg.explicit_cache, 40);
        assert_eq!(m1.agg.est_in_base, 200);
        assert_eq!(m1.agg.turns, 2);

        // hourly：按 (hour, model) 分组，可按 model 合并回小时
        let hourly = store.hourly_on(&day);
        let h_m1_in: i64 = hourly.iter().filter(|b| b.model == "m1").map(|b| b.agg.in_tok).sum();
        assert_eq!(h_m1_in, 300);
        let h_m2 = hourly.iter().find(|b| b.model == "m2").unwrap();
        assert_eq!(h_m2.agg.in_tok, 300);
        assert_eq!(h_m2.agg.explicit_cache, 100);

        // heatmap：按 (day, model) 分组，token 合计与原始数据一致
        let heat = store.heatmap_since(0.0);
        assert_eq!(heat.len(), 2);
        let total_tokens: i64 = heat.iter().map(|b| b.agg.in_tok + b.agg.out_tok).sum();
        assert_eq!(total_tokens, 780);
        let total_turns: i64 = heat.iter().map(|b| b.agg.turns).sum();
        assert_eq!(total_turns, 3);

        // day_sessions：按 (day, session, model) 分组
        let ds = store.day_sessions_since(0.0);
        assert_eq!(ds.len(), 2);
        let s1 = ds.iter().find(|b| b.session == "s1").unwrap();
        assert_eq!(s1.day, day);
        assert_eq!(s1.agg.in_tok, 300);
        assert_eq!(s1.agg.explicit_cache, 40);
        assert_eq!(s1.agg.est_in_base, 200);
        let s2 = ds.iter().find(|b| b.session == "s2").unwrap();
        assert_eq!(s2.agg.explicit_in, 300);
        assert_eq!(s2.agg.explicit_cache, 100);
    }
}