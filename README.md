# dounai Powertools v2

为 **豆包工作（Doubao Work）桌面端** 打造的本地用量 / 上下文监控桌面端：**Tauri v2 + Rust 单二进制**核心 + **React 19 / TypeScript / Tailwind v4** 的 **Optic Frost 三主题**（暖瓷奶雾 `warm` / 冰瓷浅雾 `porcelain` / 暗曜磨砂 `obsidian`）界面。仓库：`Danieldexter/dounai-powertools`。

> 只读本机会话文件，**不抓包、不注入内存、不接管账号、不魔改豆包客户端 DOM**；所有数字均为本地估算，非官方账单。

## 界面预览

| 宽屏分析台 · 总览 | 趋势与比价 |
| --- | --- |
| ![宽屏分析台 · 总览](docs/screenshots/dashboard-overview.png) | ![趋势与比价](docs/screenshots/dashboard-trends.png) |
| **会话与子智能体** | **主悬浮面板 420×640** |
| ![会话与子智能体](docs/screenshots/dashboard-sessions.png) | <img src="docs/screenshots/panel.png" width="380" alt="主悬浮面板" /> |

> 截图使用内置演示数据（`?demo=1`），不代表真实账号用量。

## 功能总览

| 能力 | 说明 |
| --- | --- |
| 悬浮面板 420×640 | 顶部脊梁融合 30×30 dounai 情绪圆章 + 模型名 + `0.01x` 倍率胶囊 + 会话标题；4 色光学棱镜条（10px）+ 缓存命中青玉指示；双栏 Bento 主卡（今日消耗点数+套餐额度进度+省费 / 当前会话+轮次+燃烧速率+TPS 火花线）；上下文窗口分段明细 + 最近一轮缓存复用/新增 + 子智能体上下文；上下文 ≥75% 点亮「体检」 |
| 轮次明细 Turns | 每条左侧 3px 语义色条、`工具 ×1` 徽章；抽屉展示新增输入 / 缓存命中 / 模型输出三格与透明计费算式 + 缓存省费（`Set<seq>` 多抽屉保持展开）；搜索「当前/全局」切换；一键导出 `.md`；筛选芯片：异常与报错 / 死循环嫌疑 / 压缩 |
| 趋势与比价 | 无裁切 SVG 坐标系 24h / 14 天柱状图 + 跟随式磨砂浮标；12 周热力图（铺满卡片宽度、星期锚点、色阶图例）；会话消耗 Top、压缩事件、套餐额度（5h / 7 天点数）、20 模型换模型比价（紧凑 / 可展开全部） |
| 宽屏分析台 1280×800 | 大字号专属 Bento 布局（基准 `clamp(18px, 1.28vw, 22px)`、紧凑 `clamp(16px, 1.12vw, 20px)`）：左侧栏 6 视图 + 会话列表 + 顶栏会话选择器；总览含 5 卡 KPI（今日消耗点数 / 套餐额度月进度 / 当前会话消耗 / 输出速度 TPS / 上下文占用）、**会话统计卡**（轮次/步数、实际模型、累计 Token、参考费用、输出速度 sparkline、子智能体汇总）、**上下文窗口卡**（分段占比、最近一轮缓存复用 vs 本步新增、子智能体上下文列表）、上下文累计曲线（300K 上限虚线）、放大的每步模型输出/工具结果堆叠图（620×330，纵轴刻度 13.5px）、4 段拆解、上下文占用 Top、轮次审计表、系统/技能文件与工具落盘文件表、子智能体表；另有会话与子智能体、全文搜索与归档、异常与上下文体检、趋势与比价、价目与设置 |
| 多窗口形态 | `panel` 420×640 · `dashboard` 1280×800 · `pill` 340×52 · `pet` 150×200（纯透明无 Acrylic）· `dock` 6×86 边缘光刃（吸附左/右，健康青玉 / 预算预警琥珀 / 超限或死循环珊瑚）；看板右上角含 `−` 最小化与 `×` 关闭到托盘按钮，关闭后后台继续监控；透明窗按真实窗口区域裁剪圆角（`SetWindowRgn`），四角无方形阴影 |
| 桌宠状态机 | 情绪随会话推导（idle / think / focus / happy / warn / alert / sleep），死循环嫌疑时发抖 + 脉冲告警；待机呼吸/摆臂动画，按住全身可拖动，单击打开面板；开启「桌宠自动漫步」时会在屏幕右下安全区缓慢走动。**桌面端只保留桌宠图标与表情，不再显示文字状态气泡**；状态文字集中在主面板/看板侧栏状态条 |
| 子智能体监控 | 运行中 / 等待中 / 已静止分组，主 Agent 标记、轮次、工具、输出 tok、花费、最近活跃 |
| 异常中心 | 工具报错、空回复、死循环嫌疑、上下文压缩、模型未定价；桌面通知 + 托盘提示 |
| 全文搜索与归档 | SQLite FTS5 trigram 中英文子串检索（`\u0001…\u0002` 高亮）；导出 Markdown（可选折叠工具结果 / 统计头）、CSV / JSON 报表、配置与价目备份导入导出 |
| 价目与设置 | 搜索即过滤设置项；CNY/USD 汇率；未定价模型高亮一键补录；新模型添加；套餐额度（标准 9,000 / 加强 24,000 / 高级 60,000 / 自定义点，按自然月对标）+ 点数换算（1 元 = 100 点）；预算（日/月/5h/周配额）；主题 / 密度 / 毛玻璃 / 置顶 / 收起形态 / 热键 / 开机自启 |
| 单二进制 CLI & MCP | `dounai-powertools --mcp` 以 STDIO 提供 7 个 MCP 工具：`usage_report`、`open_float_widget`、`close_float_widget`、`open_dashboard`、`search_history`、`inspect_context_bloat`、`budget_summary`；`dounai-powertools report [--json] [--context-limit N]` 输出本机报告 |

## 架构

```
dounai-powertools (单二进制)
├─ src-tauri/                 Tauri v2 桌面壳（Rust）
│  ├─ src/main.rs             入口：默认 GUI / --mcp / report
│  ├─ src/lib.rs              AppState、插件（single-instance / autostart / notification / global-shortcut）、后台线程
│  ├─ src/commands.rs         15 个 IPC 命令（与 src/lib/api.ts 一一对应）
│  ├─ src/desktop/            windows / vibrancy（Acrylic 材质 + SetWindowRgn 圆角裁剪） / tray / watcher / hotkeys
│  ├─ core/                   dounai-core：纯 Rust、零 GUI 依赖
│  │  ├─ collector/           trajectory.jsonl / IndexedDB LevelDB(Snappy) / Preferences 只读解析
│  │  ├─ storage/             SQLite（WAL）+ FTS5 trigram：agents / anomaly_events / messages_fts / daily_agg / settings / pricing
│  │  ├─ analyzer/            上下文体检、死循环 / 报错 / 压缩检测
│  │  ├─ billing/             含 cache_input 的透明计费 + 20 模型比价
│  │  ├─ export/              Markdown（<details> 折叠）/ CSV(BOM) / JSON 报表 / 配置 bundle
│  │  ├─ engine.rs            CoreEngine：增量扫描 → 存储 → 分析 → 快照
│  │  └─ mcp.rs               STDIO MCP Server（行分隔 JSON-RPC + Content-Length 兼容）
│  ├─ tauri.conf.json         5 个窗口定义（透明无边框）、bundle 图标
│  └─ capabilities/           Tauri v2 ACL（窗口拖动 / 最小化 / 关闭 / 事件 / 热键 / 通知 / 自启）
├─ src/                       React 19 + TypeScript + Tailwind v4 前端
│  ├─ styles/                 tokens.css（三主题 RGB token）/ glass.css（Optic Frost 基类）/ widgets.css
│  ├─ components/             SpineHeader / SessionStatsCard / ContextBreakdownCard / SubagentStrip / TurnList / TrendCharts / ModelCompareCard / PricingStudio / SettingsSearch / BudgetGuard / PetRig / common
│  ├─ windows/                PanelWindow / DashboardWindow / PillWindow / EdgeDockWindow / PetWindow
│  ├─ store/usePowertoolsStore.ts   zustand 状态机
│  └─ lib/                    api.ts（Tauri invoke / 浏览器演示数据自动切换）、demo.ts、format.ts、pet.ts
├─ assets/pet/svg/            pet_rig.svg 等 11 姿态矢量桌宠
├─ docs/screenshots/          README 界面预览图（内置演示数据）
└─ public/fonts/              Plus Jakarta Sans + IBM Plex Mono 子集（合计 35.8KB < 45KB）
```

## 快速开始（Windows / macOS / Linux）

前置：Node.js ≥ 20（开发用 22）、Rust stable、Tauri v2 平台依赖（Windows：WebView2 + MSVC Build Tools；Linux：`libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf`；macOS：Xcode CLT）。

```bash
npm install
npm run tauri dev        # 开发：Vite 5173 + Tauri 壳热更新
npm run build            # 前端生产构建（tsc --noEmit && vite build → dist/）
npm run tauri build      # 打包单二进制 + 安装包（src-tauri/target/release/dounai-powertools）
cargo test -p dounai-core --manifest-path src-tauri/Cargo.toml   # 核心引擎单元/集成测试
```

浏览器预览（无需 Tauri，自动使用内置演示数据）：

```bash
npm run preview          # http://127.0.0.1:4173/?theme=warm#/panel
# 路由：#/panel · #/dashboard · #/pet · #/pill · #/dock；主题：?theme=warm|porcelain|obsidian
```

## 单二进制用法

```bash
dounai-powertools                         # 启动桌面端（托盘常驻；Alt+Shift+P 面板，Alt+Shift+W 桌宠穿透）
dounai-powertools report                  # 终端可读摘要
dounai-powertools report --json           # 机器可读 JSON
dounai-powertools report --context-limit 256000
dounai-powertools --mcp                   # STDIO MCP Server（在豆包工作「插件 → 新建自定义连接器」注册）
```

MCP 配置（任选支持 STDIO 的客户端）：

```json
{
  "mcpServers": {
    "dounai-powertools": { "command": "dounai-powertools", "args": ["--mcp"] }
  }
}
```

## 数据来源与位置

- 自动探测豆包工作数据（Windows）：`%LOCALAPPDATA%\DoubaoWork\User Data\Default\.doubaowork\agent_mode\workspace\.sessions`、`chat_idb` LevelDB、`Preferences`。
- 可用环境变量覆盖：`DOUNAI_DATA_DIR`（本工具数据目录）、`DOUNAI_SESSIONS_DIR`、`DOUNAI_DOUBAO_USER_DATA`。
- 本工具数据目录：Windows `%LOCALAPPDATA%\dounai-powertools`，macOS `~/Library/Application Support/dounai-powertools`，Linux `~/.local/share/dounai-powertools`；内含 `history.db`（SQLite）、`pricing.json`、`settings.json`、`exports/`、`runtime/`。

## IPC 契约（前端 ↔ Rust）

事件：`dounai://snapshot`（完整 `SnapshotPayload`，后台线程在文件变化或每 8 秒推送）。

命令：`get_snapshot(opts)`、`refresh_snapshot(chatTitle)`、`get_agent_detail(sessionId, agentId?)`、`search_history(query, sessionId?, limit?)`、`get_subagents(sessionId)`、`get_context_audit(sessionId)`、`simulate_model_costs(range)`、`export_session_markdown(sessionId, opts)`、`save_settings(patch)`、`save_pricing(models, currency, fxRate)`、`export_config_bundle()`、`import_config_bundle(pathOrJson)`、`export_report(format, range)`、`set_window_mode(mode)`、`set_always_on_top(on)`。

## 设计规范（Optic Frost v2）

- 所有颜色一律 `rgb(var(--x-rgb) / alpha)`；三主题 token 定义在 `src/styles/tokens.css`，主题挂在 `<html data-theme>`。
- 材质分层：`.glass-shell::before`（折射面纱 z=0）、`::after`（静态噪点 z=1 opacity .02）、`> *`（内容 z=2）。
- 降级：`prefers-reduced-transparency` / `prefers-reduced-motion` / `forced-colors` / 设置里关闭毛玻璃（`[data-solid=true]` 实色）。
- 面板宽 420 高 640；`spine` 顶栏融合桌宠圆章；棱镜 4 色：系统 `--seg-sys` / 工具 `--seg-tools` / 技能 `--seg-skills` / 对话 `--seg-msg`。
- 字体子集：Plus Jakarta Sans（23.5KB）+ IBM Plex Mono（12.3KB）共 35.8KB < 45KB 预算。

## 测试

- `cargo test -p dounai-core`：37 项单测 / 集成测试（Snappy 自实现解压、LevelDB、IndexedDB 会话标题按 Chromium 字节长度解码及 Snappy value 解包、FTS5 中英文、死循环 / 压缩检测、含 cache_input 计费、20 模型比价、Markdown/CSV/bundle 导出、MCP JSON-RPC、端到端流水线）。
- 前端：`npx tsc --noEmit && npx vite build`。
- 浏览器演示模式可用于界面回归与截图（Playwright）。

## 边界与非目标

- token / 花费全部是本地启发式估算（CJK 1 字≈1 token，其他 4 字符≈1 token；缓存命中在无显式 `cache_input` 字段时按设置比例估算），**不是官方账单**；「消耗点数」按 1 元 = 100 点把本地估算换算成与豆包客户端「本轮消耗」同口径的点数（如 46.74 点 ≈ ¥0.4674），套餐额度由用户在设置中按客户端「额度状态」手动选择/填写（标准 9,000 / 加强 24,000 / 高级 60,000 点/月，或自定义），真实剩余额度仍以豆包工作客户端「左下角头像 → 额度状态」为准。
- 不抓包、不注入内存、不接管账号、不读取/修改豆包客户端 DOM，不实现多语言与 SSH 等无关功能。
- 不保证所有豆包工作版本目录结构一致；路径变化时可用环境变量覆盖。
