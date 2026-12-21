//! 通用小工具：CJK Token 估算、文本预览、时间格式化。

use chrono::{Datelike, Local, TimeZone, Timelike};
use regex::Regex;
use std::io::Write;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::OnceLock;

fn cjk_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"[\u{3000}-\u{303f}\u{3400}-\u{4dbf}\u{4e00}-\u{9fff}\u{f900}-\u{faff}\u{ff00}-\u{ffef}]")
            .expect("cjk regex")
    })
}

/// 粗略 token 估算：CJK 字符按 1 token/字，其他字符按 4 字符/token。仅用于相对比较。
pub fn est_tokens(text: &str) -> i64 {
    if text.is_empty() {
        return 0;
    }
    let cjk = cjk_re().find_iter(text).count();
    let other = text.chars().count().saturating_sub(cjk);
    (cjk as f64 + other as f64 / 4.0).round() as i64
}

/// 把任意 JSON 值转成用于估算 / 预览的文本
pub fn value_text(v: &serde_json::Value) -> String {
    match v {
        serde_json::Value::Null => String::new(),
        serde_json::Value::String(s) => s.clone(),
        serde_json::Value::Array(items) => {
            // OpenAI 风格 content parts: [{"type":"text","text":"..."}]
            let mut parts: Vec<String> = Vec::new();
            for it in items {
                if let Some(t) = it.get("text").and_then(|x| x.as_str()) {
                    parts.push(t.to_string());
                } else if let Some(s) = it.as_str() {
                    parts.push(s.to_string());
                } else if !it.is_null() {
                    parts.push(it.to_string());
                }
            }
            parts.join("\n")
        }
        other => other.to_string(),
    }
}

/// 压缩空白并截断预览
pub fn preview(text: &str, n: usize) -> String {
    let collapsed: Vec<&str> = text.split_whitespace().collect();
    let joined = collapsed.join(" ");
    if joined.chars().count() <= n {
        return joined;
    }
    let cut: String = joined.chars().take(n).collect();
    format!("{}…", cut)
}

/// 本地时区 unix 秒 → "YYYY-MM-DD HH:MM:SS"
pub fn fmt_local(ts: f64) -> String {
    let secs = ts.floor() as i64;
    match Local.timestamp_opt(secs, 0) {
        chrono::LocalResult::Single(dt) => dt.format("%Y-%m-%d %H:%M:%S").to_string(),
        _ => String::new(),
    }
}

/// 本地时区 unix 秒 → "YYYY-MM-DD"
pub fn fmt_local_date(ts: f64) -> String {
    let secs = ts.floor() as i64;
    match Local.timestamp_opt(secs, 0) {
        chrono::LocalResult::Single(dt) => dt.format("%Y-%m-%d").to_string(),
        _ => String::new(),
    }
}

/// 本地时区 unix 秒 → "MM-DD HH:MM"
pub fn fmt_local_short(ts: f64) -> String {
    let secs = ts.floor() as i64;
    match Local.timestamp_opt(secs, 0) {
        chrono::LocalResult::Single(dt) => dt.format("%m-%d %H:%M").to_string(),
        _ => String::new(),
    }
}

/// 今日 00:00 本地时间的时间戳
pub fn local_midnight(now: f64) -> f64 {
    let dt = Local.timestamp_opt(now.floor() as i64, 0).single().unwrap_or_else(Local::now);
    let naive = dt.date_naive().and_hms_opt(0, 0, 0).unwrap();
    Local.from_local_datetime(&naive).single().map(|d| d.timestamp() as f64).unwrap_or(now)
}

/// 本周一 00:00 本地时间的时间戳
pub fn local_week_start(now: f64) -> f64 {
    let mid = local_midnight(now);
    let dt = Local.timestamp_opt(mid as i64, 0).single().unwrap_or_else(Local::now);
    let days = dt.weekday().num_days_from_monday() as i64;
    mid - days as f64 * 86400.0
}

/// 本月 1 日 00:00 本地时间
pub fn local_month_start(now: f64) -> f64 {
    let dt = Local.timestamp_opt(now.floor() as i64, 0).single().unwrap_or_else(Local::now);
    let naive = dt.date_naive().with_day(1).unwrap().and_hms_opt(0, 0, 0).unwrap();
    Local.from_local_datetime(&naive).single().map(|d| d.timestamp() as f64).unwrap_or(now)
}

/// 当前 unix 秒（f64）
pub fn now_ts() -> f64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs_f64())
        .unwrap_or(0.0)
}

/// 今天是星期几（0=周一 .. 6=周日，本地时区）
pub fn weekday_index(now: f64) -> u32 {
    let dt = Local.timestamp_opt(now.floor() as i64, 0).single().unwrap_or_else(Local::now);
    dt.weekday().num_days_from_monday()
}

/// 当前本地小时（0-23）
pub fn local_hour(now: f64) -> u32 {
    let dt = Local.timestamp_opt(now.floor() as i64, 0).single().unwrap_or_else(Local::now);
    dt.hour()
}

/// 把 1.23456 格式化成最多 4 位小数并去掉多余 0
pub fn fmt_num(v: f64, digits: usize) -> String {
    let s = format!("{:.*}", digits, v);
    if s.contains('.') {
        s.trim_end_matches('0').trim_end_matches('.').to_string()
    } else {
        s
    }
}

static ATOMIC_TMP_SEQ: AtomicU64 = AtomicU64::new(0);

/// 原子写文件：同目录写唯一临时文件 → flush/sync → rename 覆盖目标。
/// 失败时清理临时文件，目标文件保持旧内容；适合设置 / 缓存 / 窗口几何等小 JSON。
pub fn atomic_write(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let parent = match path.parent() {
        Some(p) if !p.as_os_str().is_empty() => p,
        _ => Path::new("."),
    };
    std::fs::create_dir_all(parent)?;
    let file_name = path.file_name().and_then(|s| s.to_str()).unwrap_or("data");
    let mut last_err: Option<std::io::Error> = None;
    for _ in 0..8 {
        let seq = ATOMIC_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let tmp = parent.join(format!(".{}.tmp-{}-{}", file_name, std::process::id(), seq));
        let res = (|| -> std::io::Result<()> {
            let mut f = std::fs::OpenOptions::new().write(true).create_new(true).open(&tmp)?;
            f.write_all(bytes)?;
            f.sync_all()?;
            drop(f);
            std::fs::rename(&tmp, path)?;
            Ok(())
        })();
        match res {
            Ok(()) => return Ok(()),
            Err(e) => {
                let _ = std::fs::remove_file(&tmp);
                if e.kind() == std::io::ErrorKind::AlreadyExists {
                    last_err = Some(e);
                    continue;
                }
                return Err(e);
            }
        }
    }
    Err(last_err.unwrap_or_else(|| std::io::Error::other("atomic_write: 无法创建临时文件")))
}

pub fn atomic_write_str(path: &Path, text: &str) -> std::io::Result<()> {
    atomic_write(path, text.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn atomic_write_replaces_existing_without_tmp_leftovers() {
        let dir = tempfile::Builder::new().prefix("dounai_util_test_").tempdir().unwrap();
        let path = dir.path().join("settings.json");
        atomic_write_str(&path, "{\"v\":1}").unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "{\"v\":1}");
        atomic_write_str(&path, "{\"v\":2,\"中文\":\"值\"}").unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "{\"v\":2,\"中文\":\"值\"}");
        let leftovers: Vec<String> = std::fs::read_dir(dir.path())
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().to_string())
            .filter(|n| n.contains(".tmp-"))
            .collect();
        assert!(leftovers.is_empty(), "unexpected tmp files: {leftovers:?}");
    }

    #[test]
    fn tempdir_is_auto_removed_on_drop() {
        let path = {
            let dir = tempfile::Builder::new().prefix("dounai_raii_test_").tempdir().unwrap();
            let p = dir.path().to_path_buf();
            std::fs::write(p.join("a.txt"), "x").unwrap();
            assert!(p.exists());
            p
        };
        assert!(!path.exists(), "TempDir should remove directory on drop");
    }
}