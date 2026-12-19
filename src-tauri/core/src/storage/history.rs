//! 本地聚合索引（SQLite WAL，单连接）：v2 的 `turns_v2` / `agents` / `anomaly_events` /
//! `messages_fts` / `agent_state` 增量表 + 兼容保留 v1 的 `samples` / `compact_events`。
//!
//! 迁移策略：打开旧版 `history.db` 时只做增量建表（不破坏旧表）；v2 首次运行会从
//! `trajectory.jsonl` 重建 v2 索引表（旧 `turns`/`watermarks`/`sessions` 保留但不再使用）。

use crate::collector::sessions::AgentScan;
use crate::storage::fts;
use crate::types::*;
use rusqlite::{params, Connection};
use std::path::Path;

const SCHEMA: &str = r#"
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

CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
  session_id UNINDEXED,
  agent_id UNINDEXED,
  turn_seq UNINDEXED,
  role UNINDEXED,
  tools,
  content,
  tokenize = 'trigram'
);

CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
"#;

const SCHEMA_SAMPLES: &str = r#"
CREATE TABLE IF NOT EXISTS samples (
  ts REAL, session_id TEXT, billed_input INTEGER, out_tokens INTEGER
);
CREATE INDEX IF NOT EXISTS idx_samples_session_ts ON samples(session_id, ts);
"#;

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
}

impl HistoryStore {
    pub fn open(db_path: &Path) -> Result<Self, String> {
        if let Some(parent) = db_path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let conn = Connection::open(db_path).map_err(|e| format!("open history.db: {e}"))?;
        conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=1500;")
            .map_err(|e| format!("pragma: {e}"))?;
        let store = Self { conn };
        store.migrate()?;
        Ok(store)
    }

    pub fn open_in_memory() -> Result<Self, String> {
        let conn = Connection::open_in_memory().map_err(|e| e.to_string())?;
        let store = Self { conn };
        store.migrate()?;
        Ok(store)
    }

    fn migrate(&self) -> Result<(), String> {
        self.conn.execute_batch(SCHEMA).map_err(|e| format!("migrate: {e}"))?;
        // 兼容旧库：为 compact_events 增量补 diff_json 列（已存在则忽略）
        let _ = self.conn.execute("ALTER TABLE compact_events ADD COLUMN diff_json TEXT", []);
        self.conn.execute_batch(SCHEMA_SAMPLES).map_err(|e| format!("migrate samples: {e}"))?;
        self.conn
            .execute("INSERT OR IGNORE INTO meta(key, value) VALUES ('schema_version', '2')", [])
            .map_err(|e| e.to_string())?;
        Ok(())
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

    /// 原子提交一次扫描：turns_v2 / FTS / anomaly_events / compact_events
    pub fn commit_scan(&mut self, session_id: &str, agent_id: &str, scan: &AgentScan, _now: f64) -> rusqlite::Result<()> {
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

    pub fn record_sample(&self, session_id: &str, billed_input: i64, out_tokens: i64, now: f64) -> rusqlite::Result<()> {
        let last: Option<f64> = self
            .conn
            .query_row("SELECT MAX(ts) FROM samples WHERE session_id=?1", params![session_id], |r| r.get(0))
            .ok()
            .flatten();
        if let Some(t) = last {
            if now - t < 15.0 {
                return Ok(());
            }
        }
        self.conn.execute(
            "INSERT INTO samples(ts, session_id, billed_input, out_tokens) VALUES (?1,?2,?3,?4)",
            params![now, session_id, billed_input, out_tokens],
        )?;
        Ok(())
    }

    pub fn prune_samples(&self, before: f64) {
        let _ = self.conn.execute("DELETE FROM samples WHERE ts < ?1", params![before]);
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

    fn fixture_root(tag: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("dounai_hist_test_{}_{}", tag, std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn commit_scan_and_query_turns() {
        let root = fixture_root("commit");
        let sys = root.join("s1/agents/a1/system");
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
        let scan = sessions::scan_agent(&root, "s1", "a1", 100000, None, 1000.0, Some("m")).unwrap();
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
        let mut scan2 = sessions::scan_agent(&root, "s1", "a1", 100000, Some(&scan.state), 2000.0, Some("m")).unwrap();
        // 模拟 compact：文件缩短
        std::fs::write(sys.join("trajectory.jsonl"), "{\"role\":\"assistant\",\"content\":\"压缩后\"}\n").unwrap();
        scan2 = sessions::scan_agent(&root, "s1", "a1", 100000, Some(&scan.state), 2000.0, Some("m")).unwrap();
        assert!(scan2.rewritten);
        store.commit_scan("s1", "a1", &scan2, 2000.0).unwrap();
        let rows = store.turns_for("s1", "a1", 10);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].seq, 1);
        assert!(fts::search(&store.conn, "done", None, 10).is_empty());
        assert_eq!(store.compact_events(5).len(), 1);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn sample_throttling_and_speed_queries() {
        let store = HistoryStore::open_in_memory().unwrap();
        store.record_sample("s1", 100, 10, 1000.0).unwrap();
        store.record_sample("s1", 110, 20, 1005.0).unwrap(); // 5 秒内，被节流
        store.record_sample("s1", 200, 80, 1030.0).unwrap();
        let rows = store.samples_since("s1", 0.0);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[1].out_tokens, 80);
        store.prune_samples(1020.0);
        assert_eq!(store.samples_since("s1", 0.0).len(), 1);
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