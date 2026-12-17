//! 本地文件监听：豆包会话目录 / chat_idb / 偏好文件发生变化时置脏标记，
//! 由后台线程节流后触发 CoreEngine 增量刷新（仅读取本地文件，不抓包不注入）。

use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

/// 启动监听；成功返回 watcher（需保存在 AppState 中保持存活），无有效路径时返回 None。
pub fn start(paths: Vec<PathBuf>, dirty: Arc<AtomicBool>) -> Option<RecommendedWatcher> {
    let targets: Vec<PathBuf> = paths.into_iter().filter(|p| p.exists()).collect();
    if targets.is_empty() {
        return None;
    }
    let mut watcher = notify::recommended_watcher(move |res: Result<Event, notify::Error>| {
        if let Ok(ev) = res {
            if ev.kind.is_access() {
                return;
            }
            dirty.store(true, Ordering::SeqCst);
        }
    })
    .ok()?;
    for p in targets {
        let mode = if p.is_dir() {
            RecursiveMode::Recursive
        } else {
            RecursiveMode::NonRecursive
        };
        let _ = watcher.watch(&p, mode);
    }
    Some(watcher)
}