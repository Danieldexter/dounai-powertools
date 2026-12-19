//! Doubao Powertools v2 core engine.
//!
//! 纯 Rust、零 GUI 依赖：只读解析豆包工作本机数据（trajectory.jsonl / IndexedDB LevelDB / Preferences），
//! 写入独立的 SQLite（WAL + FTS5 全文索引），提供计费、异常检测、上下文体检、导出与 STDIO MCP。

pub mod analyzer;
pub mod billing;
pub mod collector;
pub mod engine;
pub mod export;
pub mod mcp;
pub mod paths;
pub mod pet_intent;
pub mod pricing;
pub mod runtime;
pub mod settings;
pub mod storage;
pub mod types;
pub mod util;

pub const VERSION: &str = "2.2.1";