---
name: doubao-powertools
description: 本机 dounai Powertools v2（豆包工作本地用量 / 上下文监控桌面端，Tauri v2 单二进制）。当用户说「打开 Powertools / 打开用量面板 / 打开悬浮窗 / 打开看板 / 看看这个会话用了多少上下文 / token 用量 / 预算还剩多少 / 有没有死循环」时使用。提供 GUI 多窗口、CLI report 与 STDIO MCP 7 个工具。
---

# dounai Powertools v2

**位置**：安装后的单二进制 `dounai-powertools`（Windows 通常为 `%LOCALAPPDATA%\Programs\dounai-powertools\bin\dounai-powertools.exe`，或 `src-tauri\target\release\dounai-powertools.exe`；macOS/Linux 在 `PATH` 中）。

**只读本地数据，不抓包、不注入内存、不接管账号、不魔改客户端 DOM。所有数字为本地估算，非官方账单。**

## 首选动作

| 用户意图 | 执行 |
| --- | --- |
| 打开 / 启动面板 | 运行 `dounai-powertools`（已有实例会唤起主面板）；`Alt+Shift+P` 切换显示，`Alt+Shift+W` 桌宠点击穿透 |
| 打开宽屏分析台 | 托盘菜单「打开宽屏分析台」，或让 MCP 工具 `open_dashboard` 触发；也可在面板点右上角看板图标 |
| 打开悬浮挂件 | MCP 工具 `open_float_widget`，`widget=pet|pill|dock|panel`；`close_float_widget` 收起 |
| 终端摘要（给 AI 读数字） | `dounai-powertools report` 或 `dounai-powertools report --json`（可加 `--context-limit 256000`） |

## MCP（STDIO，7 个工具）

在豆包工作「插件 → + 添加 → 新建自定义连接器」注册：命令 `dounai-powertools`，参数 `--mcp`。

- `usage_report`：用量与上下文快照（模型 / 倍率 / 今日 / 本周 / 会话 / 上下文 4 段拆解）
- `open_float_widget` / `close_float_widget`：切换桌宠、胶囊、边缘光刃或主面板（通过 runtime 命令文件通知桌面端，未启动时可自动拉起）
- `open_dashboard`：打开 1280×800 宽屏分析台
- `search_history`：SQLite FTS5 全文检索历史会话（中英文子串）
- `inspect_context_bloat`：上下文体检（4 段占比 + Top 元凶 + 优化建议 + 死循环/报错/压缩计数）
- `budget_summary`：日 / 月预算、5h / 周配额与剩余额度

## 数据来源

- 会话目录：`%LOCALAPPDATA%\DoubaoWork\User Data\Default\.doubaowork\agent_mode\workspace\.sessions`（可用 `DOUNAI_SESSIONS_DIR` 覆盖）；`chat_idb` LevelDB 与 `Preferences` 位于同级豆包用户数据目录（`DOUNAI_DOUBAO_USER_DATA`）。
- 本工具数据：`%LOCALAPPDATA%\dounai-powertools`（`DOUNAI_DATA_DIR` 可覆盖）：`history.db`、`pricing.json`、`settings.json`、`exports/`、`runtime/`。
- 每个会话的 `agents/<id>/system/trajectory.jsonl`、`tool-results/*`、`assignment.md`、`memory/MEMORY.md` 等由 `dounai-core` 只读解析。

## 边界（务必如实转述）

- token 数是**启发式估算**，用于趋势与占用大头，不是官方计费数字；官方上下文窗口缓存可用时优先采用官方 4 段拆解。
- 真实点数 / 额度以豆包工作客户端「左下角头像 → 额度状态」为准，本地无法读取；dounai 的「消耗（点）」按本地人民币估算 × `points_per_cny`（默认 1 元 = 100 点，对齐客户端「本轮消耗」如 46.74 点的口径）换算，套餐额度需在「价目与设置 → 套餐额度」手动选择标准 9,000 / 加强 24,000 / 高级 60,000 点/月或自定义，按自然月展示进度与剩余点数，不等同官方剩余额度。
- 仅支持桌面版豆包工作本地数据；不抓包、不注入、不接管账号。
