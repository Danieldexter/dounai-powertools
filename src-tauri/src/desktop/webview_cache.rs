//! WebView2 纯缓存目录清理。
//!
//! 只清理白名单里的纯缓存目录（Code Cache / GPUCache / ShaderCache / Cache 等），
//! **绝不触碰** 登录态与用户状态目录：Local Storage、Local State、Network、Cookies、
//! Login Data、Preferences、Sessions、IndexedDB、WebStorage 等。
//! - 退出流程：`app.run` 返回、WebView2 进程结束后调用 `clean_on_exit()` 直接清理白名单目录内容；
//! - 启动流程：`maybe_clean_on_startup()` 异步检查白名单目录总大小，超过阈值（默认 150 MB）才清理。

use std::path::{Path, PathBuf};

pub const DEFAULT_THRESHOLD_BYTES: u64 = 150 * 1024 * 1024;

/// 相对 `EBWebView` 根目录的纯缓存白名单（仅这些目录会被清理）
const ALLOWLIST: &[&str] = &[
    "Default/Code Cache",
    "Default/GPUCache",
    "Default/Cache",
    "Default/DawnCache",
    "Default/DawnGraphiteCache",
    "Default/DawnWebGPUCache",
    "Default/Service Worker/CacheStorage",
    "Default/Service Worker/ScriptCache",
    "GPUCache",
    "ShaderCache",
    "GrShaderCache",
];

/// 默认 WebView2 用户数据目录：`%LOCALAPPDATA%\com.dounai.powertools\EBWebView`
pub fn default_webview_dir() -> Option<PathBuf> {
    let local = std::env::var_os("LOCALAPPDATA")?;
    Some(PathBuf::from(local).join("com.dounai.powertools").join("EBWebView"))
}

fn allowed_dirs(root: &Path) -> Vec<PathBuf> {
    ALLOWLIST
        .iter()
        .map(|rel| {
            let mut p = root.to_path_buf();
            for part in rel.split('/') {
                p.push(part);
            }
            p
        })
        .filter(|p| p.is_dir())
        .collect()
}

fn dir_size(path: &Path) -> u64 {
    let Ok(rd) = std::fs::read_dir(path) else { return 0 };
    let mut total = 0u64;
    for entry in rd.filter_map(|e| e.ok()) {
        let p = entry.path();
        match entry.file_type() {
            Ok(ft) if ft.is_dir() => total = total.saturating_add(dir_size(&p)),
            Ok(ft) if ft.is_file() => total = total.saturating_add(entry.metadata().map(|m| m.len()).unwrap_or(0)),
            _ => {}
        }
    }
    total
}

/// 白名单缓存目录当前占用字节数
pub fn cache_size(root: &Path) -> u64 {
    allowed_dirs(root).iter().map(|p| dir_size(p)).sum()
}

fn clear_dir_contents(dir: &Path) -> u64 {
    let Ok(rd) = std::fs::read_dir(dir) else { return 0 };
    let mut freed = 0u64;
    for entry in rd.filter_map(|e| e.ok()) {
        let p = entry.path();
        let size = match entry.file_type() {
            Ok(ft) if ft.is_dir() => dir_size(&p),
            Ok(ft) if ft.is_file() => entry.metadata().map(|m| m.len()).unwrap_or(0),
            _ => 0,
        };
        let ok = match entry.file_type() {
            Ok(ft) if ft.is_dir() => std::fs::remove_dir_all(&p).is_ok(),
            _ => std::fs::remove_file(&p).is_ok(),
        };
        if ok {
            freed = freed.saturating_add(size);
        }
    }
    freed
}

/// 清理白名单缓存目录的**内容**（保留目录本身），返回释放的字节数；失败/被占用的文件忽略
pub fn clean_allowlisted_caches(root: &Path) -> u64 {
    let mut freed = 0u64;
    for dir in allowed_dirs(root) {
        freed = freed.saturating_add(clear_dir_contents(&dir));
    }
    freed
}

/// 启动时：后台线程检查白名单缓存目录大小，超过阈值才清理（不阻塞启动、不触碰用户状态）
pub fn maybe_clean_on_startup(root: PathBuf, threshold_bytes: u64) {
    std::thread::spawn(move || {
        let size = cache_size(&root);
        if size > threshold_bytes {
            let freed = clean_allowlisted_caches(&root);
            eprintln!(
                "[webview-cache] startup cleanup: {} -> freed {} bytes",
                size, freed
            );
        }
    });
}

/// 退出时：WebView2 进程结束后清理白名单缓存（直接同步清理，失败忽略）
pub fn clean_on_exit(root: &Path) -> u64 {
    let freed = clean_allowlisted_caches(root);
    if freed > 0 {
        eprintln!("[webview-cache] exit cleanup: freed {} bytes", freed);
    }
    freed
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cleanup_only_touches_allowlisted_cache_dirs() {
        let dir = tempfile::Builder::new().prefix("dounai_webview_test_").tempdir().unwrap();
        let root = dir.path();
        // 允许清理的纯缓存
        let code_cache = root.join("Default").join("Code Cache").join("js");
        std::fs::create_dir_all(&code_cache).unwrap();
        std::fs::write(code_cache.join("a.bin"), vec![0u8; 2048]).unwrap();
        let gpu = root.join("Default").join("GPUCache");
        std::fs::create_dir_all(&gpu).unwrap();
        std::fs::write(gpu.join("data_0"), vec![0u8; 1024]).unwrap();
        // 必须保留的用户状态（登录态 / 本地存储 / 网络 / 偏好）
        let protected = [
            root.join("Default").join("Local Storage").join("leveldb"),
            root.join("Default").join("Network"),
            root.join("Default").join("IndexedDB"),
            root.join("Default").join("Session Storage"),
        ];
        for p in &protected {
            std::fs::create_dir_all(p).unwrap();
            std::fs::write(p.join("keep.txt"), "keep").unwrap();
        }
        for f in ["Local State", "Default/Preferences", "Default/Cookies", "Default/Login Data"] {
            let p = root.join(f);
            if let Some(parent) = p.parent() {
                std::fs::create_dir_all(parent).unwrap();
            }
            std::fs::write(&p, "keep").unwrap();
        }
        assert!(cache_size(root) >= 3072);
        let freed = clean_allowlisted_caches(root);
        assert!(freed >= 3072, "freed={freed}");
        assert!(!code_cache.join("a.bin").exists());
        assert!(!gpu.join("data_0").exists());
        // 目录本身保留
        assert!(root.join("Default").join("Code Cache").is_dir());
        // 用户状态完好无损
        for p in &protected {
            assert_eq!(std::fs::read_to_string(p.join("keep.txt")).unwrap(), "keep");
        }
        for f in ["Local State", "Default/Preferences", "Default/Cookies", "Default/Login Data"] {
            assert_eq!(std::fs::read_to_string(root.join(f)).unwrap(), "keep", "{f} must be preserved");
        }
    }
}