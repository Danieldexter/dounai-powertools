#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Doubao Powertools 本地聚合索引（SQLite，history.db）

- 水位线增量解析 trajectory：只解析新增的完整行，轮次写入 turns 表
- 历史轮次没有时间戳：首次建索引时归到该会话的 last_active；之后新轮次记录首次被索引的时间
- 采样表 samples：记录活动会话的累计输入/输出 token，用于燃烧率预测
- 只读本地文件；写入独立的 history.db，不触碰客户端数据
"""
from __future__ import annotations

import json
import sqlite3
import threading
import time
from datetime import datetime, timedelta
from pathlib import Path

HERE = Path(__file__).resolve().parent
DB_PATH = HERE / "history.db"

_LOCK = threading.RLock()
_SCHEMA = """
CREATE TABLE IF NOT EXISTS sessions (
  session_id TEXT PRIMARY KEY,
  agent TEXT,
  last_active TEXT,
  model TEXT,
  turns INTEGER,
  out_tokens INTEGER,
  billed_input INTEGER,
  context_pct REAL,
  updated_ts REAL
);
CREATE TABLE IF NOT EXISTS turns (
  session_id TEXT,
  seq INTEGER,
  ts REAL,
  in_tok INTEGER,
  out_tok INTEGER,
  tools INTEGER,
  model TEXT,
  PRIMARY KEY (session_id, seq)
);
CREATE TABLE IF NOT EXISTS watermarks (
  session_id TEXT PRIMARY KEY,
  offset INTEGER,
  cum INTEGER,
  seq INTEGER
);
CREATE TABLE IF NOT EXISTS samples (
  ts REAL,
  session_id TEXT,
  billed_input INTEGER,
  out_tokens INTEGER
);
CREATE INDEX IF NOT EXISTS idx_samples_session_ts ON samples(session_id, ts);
CREATE TABLE IF NOT EXISTS compact_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT,
  ts REAL,
  from_tokens INTEGER,
  to_tokens INTEGER,
  drop_tokens INTEGER
);
CREATE INDEX IF NOT EXISTS idx_compact_events_ts ON compact_events(ts);
"""


def _connect():
    conn = sqlite3.connect(str(DB_PATH), timeout=1.5)
    conn.execute("PRAGMA journal_mode=WAL")
    conn.executescript(_SCHEMA)
    return conn


def _ts_of_last_active(last_active: str | None, fallback: float) -> float:
    if last_active:
        for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M:%S"):
            try:
                return datetime.strptime(last_active[:19], fmt).timestamp()
            except Exception:
                continue
    return fallback


def _index_turns(conn, s: dict, now: float, default_model: str | None):
    import monitor
    sid = s.get("session")
    traj = s.get("traj_path")
    if not sid or not traj:
        return
    path = Path(traj)
    if not path.is_file():
        return
    wm = conn.execute("SELECT offset, cum, seq FROM watermarks WHERE session_id=?", (sid,)).fetchone()
    backfill = wm is None
    offset, cum, seq = (0, 0, 0) if backfill else (int(wm[0]), int(wm[1]), int(wm[2]))
    size = path.stat().st_size
    prev_cum = int(wm[1]) if wm else 0
    rewritten = False
    if size < offset:
        # trajectory 被客户端截断/重写：可能发生了上下文压缩（/compact 或自动摘要）
        rewritten = True
        offset, cum, seq = 0, 0, 0
        backfill = True
    base_ts = _ts_of_last_active(s.get("last_active"), now) if backfill else now
    model = s.get("model") or default_model
    if model:
        # 旧索引行可能是在模型名未知时写入的，补一次归属
        conn.execute("UPDATE turns SET model=? WHERE session_id=? AND (model IS NULL OR model='')", (model, sid))
    try:
        with open(path, "rb") as f:
            f.seek(offset)
            data = f.read()
    except OSError:
        return
    last_nl = data.rfind(b"\n")
    if last_nl < 0:
        return
    chunk = data[:last_nl + 1]
    new_offset = offset + len(chunk)
    rows = []
    for line in chunk.decode("utf-8", "ignore").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except Exception:
            continue
        role = msg.get("role")
        content = msg.get("content")
        tcalls = msg.get("tool_calls") or []
        msg_tokens = monitor.est_tokens(content) if content else 0
        call_tokens = 0
        for tc in tcalls:
            fn = (tc or {}).get("function") or {}
            args = fn.get("arguments")
            a_txt = args if isinstance(args, str) else json.dumps(args or {}, ensure_ascii=False)
            call_tokens += monitor.est_tokens(a_txt)
        total = msg_tokens + call_tokens
        if role == "assistant":
            seq += 1
            rows.append((sid, seq, base_ts if backfill else now, cum, total, len(tcalls), model))
        cum += total
    if rows:
        conn.executemany(
            "INSERT OR REPLACE INTO turns(session_id, seq, ts, in_tok, out_tok, tools, model) "
            "VALUES (?,?,?,?,?,?,?)", rows)
    conn.execute(
        "INSERT OR REPLACE INTO watermarks(session_id, offset, cum, seq) VALUES (?,?,?,?)",
        (sid, new_offset, cum, seq))
    if rewritten and prev_cum > 0 and cum < prev_cum:
        conn.execute(
            "INSERT INTO compact_events(session_id, ts, from_tokens, to_tokens, drop_tokens) "
            "VALUES (?,?,?,?,?)",
            (sid, now, prev_cum, cum, prev_cum - cum))


def _record_sample(conn, s: dict, now: float):
    sid = s.get("session")
    if not sid:
        return
    last = conn.execute("SELECT MAX(ts) FROM samples WHERE session_id=?", (sid,)).fetchone()
    if last and last[0] and now - float(last[0]) < 15:
        return
    conn.execute("INSERT INTO samples(ts, session_id, billed_input, out_tokens) VALUES (?,?,?,?)",
                 (now, sid, int(s.get("billed_input_tokens") or 0), int(s.get("model_out_tokens") or 0)))


def update_index(sessions: list[dict], default_model: str | None = None) -> dict:
    """增量更新索引并返回聚合结果；任何异常都静默返回空结构，不影响面板主流程。"""
    if not sessions:
        return {"daily": [], "hourly": [], "top_sessions": [], "totals": {},
                "windows": {}, "compact_events": []}
    now = time.time()
    with _LOCK:
        try:
            conn = _connect()
        except Exception:
            return {"daily": [], "hourly": [], "top_sessions": [], "totals": {},
                    "windows": {}, "compact_events": []}
        try:
            for s in sessions:
                try:
                    _index_turns(conn, s, now, default_model)
                    _record_sample(conn, s, now)
                    conn.execute(
                        "INSERT OR REPLACE INTO sessions(session_id, agent, last_active, model, turns, "
                        "out_tokens, billed_input, context_pct, updated_ts) VALUES (?,?,?,?,?,?,?,?,?)",
                        (s.get("session"), s.get("agent"), s.get("last_active"), s.get("model") or default_model,
                         int(s.get("assistant_turns") or 0), int(s.get("model_out_tokens") or 0),
                         int(s.get("billed_input_tokens") or 0), s.get("context_pct"), now))
                except Exception:
                    continue
            conn.execute("DELETE FROM samples WHERE ts < ?", (now - 3 * 86400,))
            conn.commit()

            daily = [
                {"day": r[0], "model": r[1] or "", "in_tok": int(r[2] or 0), "out_tok": int(r[3] or 0),
                 "turns": int(r[4] or 0)}
                for r in conn.execute(
                    "SELECT date(ts,'unixepoch','localtime') d, COALESCE(model,'') m, "
                    "SUM(in_tok), SUM(out_tok), COUNT(*) FROM turns GROUP BY d, m ORDER BY d, m")
            ]
            today = datetime.now().strftime("%Y-%m-%d")
            hourly = [
                {"h": int(r[0]), "in_tok": int(r[1] or 0), "out_tok": int(r[2] or 0), "turns": int(r[3] or 0)}
                for r in conn.execute(
                    "SELECT strftime('%H', ts,'unixepoch','localtime') h, SUM(in_tok), SUM(out_tok), COUNT(*) "
                    "FROM turns WHERE date(ts,'unixepoch','localtime')=? GROUP BY h ORDER BY h", (today,))
            ]
            top_sessions = [
                {"session": r[0], "in_tok": int(r[1] or 0), "out_tok": int(r[2] or 0), "turns": int(r[3] or 0)}
                for r in conn.execute(
                    "SELECT session_id, SUM(in_tok), SUM(out_tok), COUNT(*) FROM turns "
                    "GROUP BY session_id ORDER BY SUM(out_tok) DESC LIMIT 8")
            ]
            total_row = conn.execute(
                "SELECT COUNT(*), COALESCE(SUM(in_tok),0), COALESCE(SUM(out_tok),0), "
                "COUNT(DISTINCT date(ts,'unixepoch','localtime')) FROM turns").fetchone()
            totals = {"turns": int(total_row[0] or 0), "in_tok": int(total_row[1] or 0),
                      "out_tok": int(total_row[2] or 0), "active_days": int(total_row[3] or 0)}
            # 自设额度窗口：近 5 小时滚动窗口 + 本周（周一起，本地时区）
            midnight = datetime.now().replace(hour=0, minute=0, second=0, microsecond=0)
            week_start = midnight - timedelta(days=midnight.weekday())
            def _window(since_ts: float) -> dict:
                row = conn.execute(
                    "SELECT COALESCE(SUM(in_tok),0), COALESCE(SUM(out_tok),0), COUNT(*) "
                    "FROM turns WHERE ts >= ?", (since_ts,)).fetchone()
                return {"since": since_ts,
                        "since_label": datetime.fromtimestamp(since_ts).strftime("%m-%d %H:%M"),
                        "in_tok": int(row[0] or 0), "out_tok": int(row[1] or 0),
                        "turns": int(row[2] or 0)}
            windows = {"h5": _window(now - 5 * 3600), "week": _window(week_start.timestamp())}
            compact_events = [
                {"id": int(r[0]), "session": r[1], "ts": float(r[2] or 0),
                 "from_tokens": int(r[3] or 0), "to_tokens": int(r[4] or 0),
                 "drop_tokens": int(r[5] or 0)}
                for r in conn.execute(
                    "SELECT id, session_id, ts, from_tokens, to_tokens, drop_tokens "
                    "FROM compact_events ORDER BY ts DESC, id DESC LIMIT 8")
            ]
            return {"daily": daily, "hourly": hourly, "top_sessions": top_sessions,
                    "totals": totals, "windows": windows, "compact_events": compact_events}
        except Exception:
            return {"daily": [], "hourly": [], "top_sessions": [], "totals": {},
                    "windows": {}, "compact_events": []}
        finally:
            try:
                conn.close()
            except Exception:
                pass


def burn_rate(session_id: str | None) -> dict:
    """近 30 分钟采样窗口内的 token 增量，用于「按当前节奏每小时花费」估算。
    返回 {span_min, d_in, d_out}；样本不足时 span_min=0。"""
    empty = {"span_min": 0.0, "d_in": 0, "d_out": 0}
    if not session_id:
        return empty
    with _LOCK:
        try:
            conn = _connect()
        except Exception:
            return empty
        try:
            now = time.time()
            rows = conn.execute(
                "SELECT ts, billed_input, out_tokens FROM samples WHERE session_id=? AND ts >= ? "
                "ORDER BY ts", (session_id, now - 30 * 60)).fetchall()
            if len(rows) < 2:
                return empty
            t0, in0, out0 = rows[0]
            t1, in1, out1 = rows[-1]
            span = (float(t1) - float(t0)) / 60.0
            if span < 1.0:
                return empty
            return {"span_min": round(span, 1), "d_in": max(0, int(in1) - int(in0)),
                    "d_out": max(0, int(out1) - int(out0))}
        except Exception:
            return empty
        finally:
            try:
                conn.close()
            except Exception:
                pass


def recent_speed(session_id: str | None, window_s: int = 120) -> dict:
    """近 window_s 秒采样窗口内的输出速度（tok/s），用于趋势页展示。
    返回 {tok_s, window_s, out_tokens}；采样不足或空闲时为 tok_s=0。"""
    empty = {"tok_s": 0.0, "window_s": 0, "out_tokens": 0}
    if not session_id:
        return empty
    with _LOCK:
        try:
            conn = _connect()
        except Exception:
            return empty
        try:
            now = time.time()
            rows = conn.execute(
                "SELECT ts, out_tokens FROM samples WHERE session_id=? AND ts >= ? ORDER BY ts",
                (session_id, now - window_s)).fetchall()
            if len(rows) < 2:
                return empty
            t0, out0 = rows[0]
            t1, out1 = rows[-1]
            dt = float(t1) - float(t0)
            if dt < 5.0:
                return empty
            d_out = max(0, int(out1) - int(out0))
            return {"tok_s": round(d_out / dt, 1) if d_out > 0 else 0.0,
                    "window_s": int(round(dt)), "out_tokens": d_out}
        except Exception:
            return empty
        finally:
            try:
                conn.close()
            except Exception:
                pass


if __name__ == "__main__":
    import sys
    sys.path.insert(0, str(HERE))
    import monitor
    data = monitor.collect(monitor.DEFAULT_SESSIONS_DIR, 300000)
    out = update_index(data.get("sessions") or [], None)
    print(json.dumps(out, ensure_ascii=False, indent=2)[:1200])
    print("burn:", burn_rate((data.get("sessions") or [{}])[0].get("session")))