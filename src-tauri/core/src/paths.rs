//! 路径发现：豆包工作只读数据目录 + 本工具自有数据目录（可通过环境变量覆盖，方便测试与自定义路径）。

use std::path::{Path, PathBuf};

#[derive(Clone, Debug)]
pub struct AppPaths {
    /// 本工具自有数据目录（history.db、settings.json、pricing.json、缓存、导出）
    pub data_dir: PathBuf,
    /// 豆包工作 `.sessions` 目录（只读）
    pub sessions_dir: PathBuf,
    /// 豆包工作聊天 IndexedDB LevelDB 目录（只读）
    pub chat_idb_dir: PathBuf,
    /// 豆包工作 `Default/Preferences`（只读）
    pub prefs_file: PathBuf,
    /// SQLite 历史库
    pub db_path: PathBuf,
    /// 价目表
    pub pricing_path: PathBuf,
    /// 用户设置
    pub settings_path: PathBuf,
    /// 导出目录
    pub exports_dir: PathBuf,
    /// 运行期命令文件目录（MCP ↔ 桌面端单实例唤醒）
    pub runtime_dir: PathBuf,
    /// 豆包官方上下文窗口 / 模型名快照缓存
    pub ctx_cache_path: PathBuf,
    /// 模型目录磁盘快照缓存
    pub catalog_cache_path: PathBuf,
}

fn env_path(key: &str) -> Option<PathBuf> {
    std::env::var_os(key)
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
}

/// 豆包工作用户数据根（`.../DoubaoWork/User Data/Default`）
fn doubao_user_data_dir() -> PathBuf {
    if let Some(p) = env_path("DOUNAI_DOUBAO_USER_DATA") {
        return p;
    }
    #[cfg(target_os = "windows")]
    {
        let base = env_path("LOCALAPPDATA").unwrap_or_else(|| {
            dirs_home().join("AppData").join("Local")
        });
        return base.join("DoubaoWork").join("User Data").join("Default");
    }
    #[cfg(target_os = "macos")]
    {
        return dirs_home()
            .join("Library")
            .join("Application Support")
            .join("DoubaoWork")
            .join("User Data")
            .join("Default");
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        // 非 Windows/macOS 平台（例如 Linux 云主机测试 / 预览）：默认不存在，仅用于合成夹具或自定义路径
        if let Some(p) = env_path("XDG_DATA_HOME") {
            return p.join("DoubaoWork").join("User Data").join("Default");
        }
        return dirs_home()
            .join(".local")
            .join("share")
            .join("DoubaoWork")
            .join("User Data")
            .join("Default");
    }
}

fn dirs_home() -> PathBuf {
    env_path("HOME")
        .or_else(|| env_path("USERPROFILE"))
        .unwrap_or_else(|| PathBuf::from("."))
}

/// 本工具自有数据目录
fn default_app_data_dir() -> PathBuf {
    if let Some(p) = env_path("DOUNAI_DATA_DIR") {
        return p;
    }
    #[cfg(target_os = "windows")]
    {
        let base = env_path("LOCALAPPDATA").unwrap_or_else(|| dirs_home().join("AppData").join("Local"));
        return base.join("dounai-powertools");
    }
    #[cfg(target_os = "macos")]
    {
        return dirs_home()
            .join("Library")
            .join("Application Support")
            .join("dounai-powertools");
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let base = env_path("XDG_DATA_HOME")
            .unwrap_or_else(|| dirs_home().join(".local").join("share"));
        return base.join("dounai-powertools");
    }
}

impl AppPaths {
    /// 自动发现（支持环境变量覆盖：`DOUNAI_DATA_DIR` / `DOUNAI_SESSIONS_DIR` / `DOUNAI_DOUBAO_USER_DATA`）
    pub fn discover() -> Self {
        let data_dir = default_app_data_dir();
        let user_data = doubao_user_data_dir();
        let default_sessions = user_data
            .join(".doubaowork")
            .join("agent_mode")
            .join("workspace")
            .join(".sessions");
        let sessions_dir = env_path("DOUNAI_SESSIONS_DIR").unwrap_or(default_sessions);
        let mut p = Self::with_dirs(data_dir, sessions_dir);
        p.chat_idb_dir = user_data
            .join("IndexedDB")
            .join("chrome_doubaowork-chat_0.indexeddb.leveldb");
        p.prefs_file = user_data.join("Preferences");
        p
    }

    /// 给定数据目录与会话目录（豆包其余路径指向数据目录下的占位位置，测试可另行覆盖字段）
    pub fn with_dirs(data_dir: impl Into<PathBuf>, sessions_dir: impl Into<PathBuf>) -> Self {
        let data_dir = data_dir.into();
        let sessions_dir = sessions_dir.into();
        let mut p = Self {
            db_path: data_dir.join("history.db"),
            pricing_path: data_dir.join("pricing.json"),
            settings_path: data_dir.join("settings.json"),
            exports_dir: data_dir.join("exports"),
            runtime_dir: data_dir.join("runtime"),
            ctx_cache_path: data_dir.join("ctx_cache.json"),
            catalog_cache_path: data_dir.join("catalog_cache.json"),
            chat_idb_dir: data_dir.join("no-idb"),
            prefs_file: data_dir.join("no-preferences.json"),
            data_dir,
            sessions_dir,
        };
        p.refresh_derived();
        p
    }

    fn refresh_derived(&mut self) {
        self.db_path = self.data_dir.join("history.db");
        self.pricing_path = self.data_dir.join("pricing.json");
        self.settings_path = self.data_dir.join("settings.json");
        self.exports_dir = self.data_dir.join("exports");
        self.runtime_dir = self.data_dir.join("runtime");
        self.ctx_cache_path = self.data_dir.join("ctx_cache.json");
        self.catalog_cache_path = self.data_dir.join("catalog_cache.json");
    }

    pub fn set_data_dir(&mut self, dir: impl Into<PathBuf>) {
        self.data_dir = dir.into();
        self.refresh_derived();
    }

    pub fn set_sessions_dir(&mut self, dir: impl Into<PathBuf>) {
        self.sessions_dir = dir.into();
    }

    pub fn set_idb_dir(&mut self, dir: impl Into<PathBuf>) {
        self.chat_idb_dir = dir.into();
    }

    pub fn set_prefs_file(&mut self, file: impl Into<PathBuf>) {
        self.prefs_file = file.into();
    }

    pub fn ensure_dirs(&self) -> std::io::Result<()> {
        std::fs::create_dir_all(&self.data_dir)?;
        std::fs::create_dir_all(&self.exports_dir)?;
        std::fs::create_dir_all(&self.runtime_dir)?;
        Ok(())
    }

    pub fn sessions_dir_exists(&self) -> bool {
        Path::new(&self.sessions_dir).is_dir()
    }
}