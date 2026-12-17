//! 运行期单实例命令文件：MCP 子进程（`--mcp`）→ 正在运行的桌面端（open/close/dashboard）。
//! 采用 `runtime/cmd-<毫秒>-<pid>.json` 原子写入文件，桌面端 watcher 监听该目录并消费。

use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

fn now_ms() -> u128 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0)
}

/// 写入一条命令文件，返回该文件路径
pub fn send_command(runtime_dir: &Path, cmd: &str) -> Result<String, String> {
    std::fs::create_dir_all(runtime_dir).map_err(|e| e.to_string())?;
    let name = format!("cmd-{:013}-{}.json", now_ms(), std::process::id());
    let path = runtime_dir.join(name);
    let body = serde_json::json!({ "cmd": cmd, "ts": now_ms() });
    std::fs::write(&path, body.to_string()).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().to_string())
}

/// 读取并删除全部待处理命令（按文件名排序保证时序）
pub fn take_commands(runtime_dir: &Path) -> Vec<String> {
    let mut out = Vec::new();
    let Ok(rd) = std::fs::read_dir(runtime_dir) else { return out };
    let mut files: Vec<std::path::PathBuf> = rd
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| {
            p.file_name()
                .and_then(|s| s.to_str())
                .map(|n| n.starts_with("cmd-") && n.ends_with(".json"))
                .unwrap_or(false)
        })
        .collect();
    files.sort();
    for p in files {
        let Ok(raw) = std::fs::read_to_string(&p) else { continue };
        let _ = std::fs::remove_file(&p);
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw) {
            if let Some(cmd) = v.get("cmd").and_then(|x| x.as_str()) {
                out.push(cmd.to_string());
            }
        }
    }
    out
}

pub fn pid_file(runtime_dir: &Path) -> std::path::PathBuf {
    runtime_dir.join("app.pid")
}

pub fn write_pid(runtime_dir: &Path) {
    let _ = std::fs::create_dir_all(runtime_dir);
    let _ = std::fs::write(pid_file(runtime_dir), std::process::id().to_string());
}

pub fn clear_pid(runtime_dir: &Path) {
    let _ = std::fs::remove_file(pid_file(runtime_dir));
}

/// 桌面端是否在运行（Linux 查 /proc；其它平台以 pid 文件存在为准）
pub fn app_running(runtime_dir: &Path) -> bool {
    let Ok(raw) = std::fs::read_to_string(pid_file(runtime_dir)) else { return false };
    let Ok(pid) = raw.trim().parse::<u32>() else { return false };
    #[cfg(target_os = "linux")]
    {
        return Path::new(&format!("/proc/{}", pid)).exists();
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = pid;
        true
    }
}