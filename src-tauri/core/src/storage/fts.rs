//! SQLite FTS5 全文索引（trigram 分词：免外置分词库即可秒搜中文子串；1-2 字短词回退 LIKE 兜底）。

use crate::types::{FtsMessage, SearchHit};
use rusqlite::{params, Connection};

pub const HL_OPEN: char = '\u{1}';
pub const HL_CLOSE: char = '\u{2}';

pub fn insert_messages(conn: &Connection, msgs: &[FtsMessage]) -> rusqlite::Result<()> {
    if msgs.is_empty() {
        return Ok(());
    }
    let mut stmt = conn.prepare_cached(
        "INSERT INTO messages_fts(session_id, agent_id, turn_seq, role, tools, content) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
    )?;
    for m in msgs {
        stmt.execute(params![m.session_id, m.agent_id, m.turn_seq, m.role, m.tools, m.content])?;
    }
    Ok(())
}

pub fn delete_agent(conn: &Connection, session_id: &str, agent_id: &str) -> rusqlite::Result<()> {
    conn.execute(
        "DELETE FROM messages_fts WHERE session_id = ?1 AND agent_id = ?2",
        params![session_id, agent_id],
    )?;
    Ok(())
}

fn escape_like(q: &str) -> String {
    let mut s = String::with_capacity(q.len() + 8);
    for c in q.chars() {
        match c {
            '%' | '_' | '\\' => {
                s.push('\\');
                s.push(c);
            }
            _ => s.push(c),
        }
    }
    s
}

/// 为 LIKE 兜底结果生成带高亮标记的片段
pub fn make_like_snippet(content: &str, q: &str, radius: usize) -> String {
    let lower_c = content.to_lowercase();
    let lower_q = q.to_lowercase();
    // 以字符为单位的近似：ASCII 下 lower 长度一致；中文不受影响
    let byte_pos = lower_c.find(&lower_q);
    let Some(bp) = byte_pos else {
        let p: String = content.chars().take(radius * 2).collect();
        return if content.chars().count() > radius * 2 { format!("{}…", p) } else { p };
    };
    // 把字节位置换算成字符位置
    let byte_to_char = |b: usize| lower_c[..b].chars().count();
    let q_chars = q.chars().count();
    let start_char = byte_to_char(bp);
    let end_char = start_char + q_chars;
    let total_chars = content.chars().count();
    let win_start = start_char.saturating_sub(radius);
    let win_end = (end_char + radius).min(total_chars);
    let mut out = String::new();
    if win_start > 0 {
        out.push('…');
    }
    let mut in_hl = false;
    for (i, ch) in content.chars().enumerate() {
        if i < win_start || i >= win_end {
            continue;
        }
        if i == start_char {
            out.push(HL_OPEN);
            in_hl = true;
        }
        if i == end_char && in_hl {
            out.push(HL_CLOSE);
            in_hl = false;
        }
        out.push(ch);
    }
    if in_hl {
        out.push(HL_CLOSE);
    }
    if win_end < total_chars {
        out.push('…');
    }
    out
}

/// 全文搜索：>=3 字符走 FTS5 trigram MATCH + snippet；1-2 字符回退 LIKE
pub fn search(conn: &Connection, query: &str, session_id: Option<&str>, limit: usize) -> Vec<SearchHit> {
    let q = query.trim();
    if q.is_empty() {
        return Vec::new();
    }
    let limit = if limit == 0 { 30 } else { limit.min(200) };
    let mut hits: Vec<SearchHit> = Vec::new();
    let char_n = q.chars().count();
    if char_n >= 3 {
        let match_expr = format!("\"{}\"", q.replace('"', "\"\""));
        let sql = "SELECT session_id, agent_id, turn_seq, role, tools, \
                   snippet(messages_fts, 5, char(1), char(2), '…', 14) AS snip, bm25(messages_fts) AS score \
                   FROM messages_fts WHERE messages_fts MATCH ?1 AND (?2 IS NULL OR session_id = ?2) \
                   ORDER BY score LIMIT ?3";
        let res = (|| -> rusqlite::Result<Vec<SearchHit>> {
            let mut stmt = conn.prepare_cached(sql)?;
            let rows = stmt.query_map(params![match_expr, session_id, limit as i64], |r| {
                Ok(SearchHit {
                    session_id: r.get(0)?,
                    agent_id: r.get(1)?,
                    turn_seq: r.get(2)?,
                    role: r.get(3)?,
                    tools: r.get::<_, Option<String>>(4)?.unwrap_or_default(),
                    snippet: r.get(5)?,
                    score: r.get(6)?,
                })
            })?;
            rows.collect()
        })();
        if let Ok(mut v) = res {
            hits.append(&mut v);
        }
    }
    if char_n < 3 || hits.is_empty() {
        let like = format!("%{}%", escape_like(q));
        let sql = "SELECT session_id, agent_id, turn_seq, role, tools, content FROM messages_fts \
                   WHERE (content LIKE ?1 ESCAPE '\\' OR tools LIKE ?1 ESCAPE '\\') \
                   AND (?2 IS NULL OR session_id = ?2) ORDER BY turn_seq DESC LIMIT ?3";
        let res = (|| -> rusqlite::Result<Vec<SearchHit>> {
            let mut stmt = conn.prepare_cached(sql)?;
            let rows = stmt.query_map(params![like, session_id, limit as i64], |r| {
                let content: String = r.get::<_, Option<String>>(5)?.unwrap_or_default();
                let tools: String = r.get::<_, Option<String>>(4)?.unwrap_or_default();
                let snippet = make_like_snippet(&content, q, 46);
                Ok(SearchHit {
                    session_id: r.get(0)?,
                    agent_id: r.get(1)?,
                    turn_seq: r.get(2)?,
                    role: r.get(3)?,
                    tools,
                    snippet,
                    score: 0.0,
                })
            })?;
            rows.collect()
        })();
        if let Ok(mut v) = res {
            hits.append(&mut v);
        }
    }
    hits.truncate(limit);
    hits
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::Connection;

    fn mem_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE VIRTUAL TABLE messages_fts USING fts5(\
              session_id UNINDEXED, agent_id UNINDEXED, turn_seq UNINDEXED, role UNINDEXED, tools, content, tokenize='trigram');",
        )
        .unwrap();
        conn
    }

    fn sample_msgs() -> Vec<FtsMessage> {
        vec![
            FtsMessage { session_id: "s1".into(), agent_id: "a1".into(), turn_seq: 1, role: "user".into(), tools: "".into(), content: "请检查 HT4041EA 的标定逻辑问题".into() },
            FtsMessage { session_id: "s1".into(), agent_id: "a1".into(), turn_seq: 1, role: "assistant".into(), tools: "read_file".into(), content: "我先读取 calibration.cpp 核对 offset 标定算法".into() },
            FtsMessage { session_id: "s1".into(), agent_id: "a1".into(), turn_seq: 2, role: "tool".into(), tools: "run_terminal".into(), content: "Exit code 1: assertion failed at line 42".into() },
            FtsMessage { session_id: "s2".into(), agent_id: "b1".into(), turn_seq: 1, role: "user".into(), tools: "".into(), content: "另一个会话：生成毛玻璃主题 token".into() },
        ]
    }

    #[test]
    fn trigram_search_chinese_and_english() {
        let conn = mem_db();
        insert_messages(&conn, &sample_msgs()).unwrap();
        // 中文子串（4 字）→ FTS 命中
        let hits = search(&conn, "标定逻辑", None, 10);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].session_id, "s1");
        assert!(hits[0].snippet.contains(HL_OPEN) && hits[0].snippet.contains(HL_CLOSE), "snippet={}", hits[0].snippet);
        assert!(hits[0].snippet.contains("标定逻辑"));
        // 英文 / 代码子串
        let hits = search(&conn, "calibration", None, 10);
        assert_eq!(hits.len(), 1);
        let hits = search(&conn, "assertion failed", None, 10);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].role, "tool");
        // session 过滤
        let hits = search(&conn, "毛玻璃", None, 10);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].session_id, "s2");
        let hits = search(&conn, "毛玻璃", Some("s1"), 10);
        assert!(hits.is_empty());
        // 大小写不敏感
        let hits = search(&conn, "CALIBRATION", None, 10);
        assert_eq!(hits.len(), 1);
    }

    #[test]
    fn short_query_falls_back_to_like() {
        let conn = mem_db();
        insert_messages(&conn, &sample_msgs()).unwrap();
        let hits = search(&conn, "标定", None, 10);
        assert_eq!(hits.len(), 2, "should match both 标定逻辑 and 标定算法 messages, got {:?}", hits);
        assert!(hits.iter().any(|h| h.snippet.contains(HL_OPEN)));
        let hits = search(&conn, "主题", None, 10);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].session_id, "s2");
        // 空查询
        assert!(search(&conn, "  ", None, 10).is_empty());
    }

    #[test]
    fn delete_agent_removes_rows() {
        let conn = mem_db();
        insert_messages(&conn, &sample_msgs()).unwrap();
        delete_agent(&conn, "s1", "a1").unwrap();
        assert!(search(&conn, "标定逻辑", None, 10).is_empty());
        assert_eq!(search(&conn, "毛玻璃", None, 10).len(), 1);
    }
}