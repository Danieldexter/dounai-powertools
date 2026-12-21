# dounai Powertools v2

为 **豆包工作（Doubao Work）桌面端** 打造的本地用量 / 上下文监控桌面端：**Tauri v2 + Rust 单二进制**核心 + **React 19 / TypeScript / Tailwind v4** 的 **Optic Frost 三主题**（暖瓷奶雾 `warm` / 冰瓷浅雾 `porcelain` / 暗曜磨砂 `obsidian`）界面。仓库：`Danieldexter/dounai-powertools`。

> 只读本机会话文件，**不抓包、不注入内存、不接管账号、不魔改豆包客户端 DOM**；所有数字均为本地估算，非官方账单。

## 界面预览

| 宽屏分析台 · 总览（v2） | 趋势与比价（v2 响应式图表） |
| --- | --- |
| ![宽屏分析台 · 总览](docs/screenshots/dashboard-overview.png) | ![趋势与比价](docs/screenshots/dashboard-trends.png) |
| **会话与子智能体** | **主悬浮面板 480×740（v2 可缩放）** |
| ![会话与子智能体](docs/screenshots/dashboard-sessions.png) | <img src="docs/screenshots/panel.png" width="380" alt="主悬浮面板" /> |

> 截图使用内置演示数据（`?demo=1`），不代表真实账号用量。

## 近期更新（v2.3.0）

- **性能与缓存优化**：SQLite 增加 `journal_size_limit` / `wal_autocheckpoint` 与退出时 `wal_checkpoint(TRUNCATE)`，新增 Engine/Storage 显式 `shutdown()`（托盘退出、随豆包退出都先停 watcher/后台线程再 checkpoint 关库，退出后 `-wal` 为 0、`-shm` 清理）；settings / pricing / 窗口几何改为原子写，`ctx_cache` / `catalog_cache` 增加内存缓存与防抖；空闲 10 分钟 CPU 时间下降约 64%，磁盘写入量下降约 72%；1 万次无变化 refresh 压测由约 712 秒降至约 1 秒。
- **FTS5 去重与历史保留**：`messages_fts` 迁移为 external content（`content='messages'`，user_version 4→5，迁移前自动备份为 `history_v4_fts_backup.db`，支持回滚），消除约 14.8 MB 正文重复并显著缩小 `history.db`；`MAX_FTS_CONTENT` 变为可配置（默认 2000 字符 / 工具结果 800 字符）；新增 `history_retention_days`（默认 90 天，0 = 不自动删除）与分批清理，新增按需维护命令（VACUUM / PRAGMA optimize / FTS optimize）；WebView2 纯缓存目录（Code Cache / GPUCache 等白名单）在退出或超阈值时清理，不触碰登录态。
- **随豆包工作静默切换**：移除豆包工作最小化 / 恢复 / 启动 / 退出时的系统通知弹窗（仅保留预算超限与死循环告警通知）；收起 / 恢复悬浮窗行为保持不变。
- **桌宠设置层级理清**：设置页新增「桌宠窗口：全屏舞台 / 角落小窗」主选项（与托盘、命令面板共用持久化状态）；选全屏舞台时只显示「全屏舞台模式：自由漫步 / 停靠顶栏 / 安静陪伴」，选角落小窗时只显示「角落小窗自动漫步」；托盘菜单与命令面板同步分组、重命名。

## 往期更新（v2.2.2）

- **停靠顶栏可见性修复**：豆包工作窗口最大化 / 贴近屏幕上沿时，桌宠脚底下限改为整只高度（`PET_BOX_H × 缩放 + 4px`），不再被屏幕上沿裁掉大半只；窗口悬空时仍按真实顶边站立。
- **全屏应用真正隐藏桌宠**：前台是盖满整屏的全屏应用或截图工具时，舞台改为 `ShowWindow(SW_HIDE)` 真隐藏（旧做法只取消置顶，`HWND_NOTOPMOST` 仍排在所有非置顶窗口之上，浏览器 F11 等非置顶全屏仍会被桌宠盖住）；离开全屏后自动恢复显示与置顶。
- **随豆包工作最小化收起**：开启「随豆包工作启动」后，豆包工作主窗最小化 / 收起到托盘时，悬浮窗（面板 / 胶囊 / 桌宠 / 光刃）一并收起至托盘并记住收起前的形态；恢复窗口时无焦点还原该悬浮窗；豆包工作退出时的原有行为不变。
- **设置去重**：全屏舞台的走动 / 安静只由「桌宠模式」三选一决定（自由漫步 / 停靠顶栏 / 安静陪伴）；「桌宠自动漫步」更名「角落桌宠自动漫步」，仅作用于角落小窗（设置、托盘菜单、命令面板文案同步）。

## 往期更新（v2.2.1）

- **影分身无上限 + 放大无上限**：3 秒内连点 3 下召唤独立影分身，数量不设上限；存活时长随数量递减（180s / 当前数量，下限 3 秒；新增分身时已有分身的计时同步收紧）；Ctrl+滚轮 放大 40% 起不设上限，4 倍后按 20% 比例步进，Ctrl+0 还原 100%。

- **2.5D 贴图骨架桌宠**：舞台豆奶改成 2.5D 贴图骨架 SVG 动图——从无臂干净底图 `assets/pet/2d5/source/armless.png` 取躯干 / 双腿，从 `assets/pet/2d5/source/idle.png` 取原装手臂 / 头部底板 / 双眼 / 双眉 / 嘴唇并 base64 内嵌，手臂沿平滑后的躯干侧线裁切羽化（无背衬层、无四手残影、无锯齿轮廓）；手肘、膝盖、颈部锚点通过 CSS 变量 60fps 驱动摆臂迈腿、歪头、呼吸弹跳与眼神跟随光标，三态眨眼 + 9 种情绪嘴型 / 眉形 / 标点符号（开心星星 / 睡意 Zzz / 专注 / 思考 `。。。` / 疑问 `？？？` / 委屈 `！` / 惊慌 `！！！` / 害羞脸红 + 汗滴 `…`），保留 3D 盲盒质感。生成脚本：`assets/pet/svg/build_pet_rig3d.py`，全套切件导出脚本：`assets/pet/svg/export_pet_2d5.py`（已删除旧 3D 姿态 PNG 与旧版矢量桌宠素材）；全套切件/切图与预览图打包在 `assets/pet/pet_2d5_textures.zip`（说明见 `assets/pet/2d5/README.md`）。
- **本地意图检测 · 桌宠互动**：在 Rust 采集层用本地规则实时识别用户短句，**零网络请求、零延迟、不上传也不保存原文**，只携带 `kind + confidence + ts + id`：说「谢谢 / 你好厉害 / 做得棒 / 辛苦了」→ 豆奶欢呼点赞 + 开心星星；说「你好呀」→ 挥手打招呼；被骂 / 被批评（如「你真笨」「笨蛋」「you are stupid」）→ 害羞脸红（八字眉、波浪嘴、腮红、汗滴 `…` 与扭捏姿态约 3.4 秒）；说「哈哈哈 / 笑死我了 / 绷不住了 / lol / 🤣」→ 捧腹大笑（捂肚眯眼笑 + 哈字粒子 + 笑泪）；说「打篮球 / 唱跳 rap / 鸡你太美 / 练习时长两年半 / ikun」→ 唱跳篮球（接球 → 运球 → 胯下变向 → 指尖转球 → 抛接 → 铁山靠 / 抖肩 → 举球，配篮球道具与鼓点）；提问 → 托腮思考约 3 秒。只处理实时新增的 `role=user` 消息，跳过历史回填 / 代码块 / 引用 / 系统注入与长文本；「这个接口垃圾又报错了」这类带工作名词的吐槽不会触发；优先级 **告警 / 拖拽 / 晕眩 > 明确意图 > 工作 mood**，约 4.5 秒后自动回到工作状态。
- **2.5D 切件/表情打磨 + 互动整理**：左眼切件剔除粘连的刘海竖条；双臂移入躯干与头部之间并补 14px 羽化圆形肩帽；右眉带上缘上扩并加宽眉区 inpaint 补洞（消除专注态眉影重影）；躯干顶部剔除暗色发梢残留；`shy` 的 `…` 移到头外侧，`blush` 改为闭眼弯弧笑眼；新增「停靠豆包顶栏 / 安静陪伴 / 自由漫步」三选一（托盘 + 设置）、桌宠静音与意图检测开关；双击开分析台收窄为双击头部，肚皮可无阻连戳（气鼓鼓窗口 2.0s）；音量首次点击解锁、噪声缓冲复用、舞台事件直发 30–200Hz 节流，悬停晃手可摸头、`Ctrl+0` 还原 100%；3 秒内连点 3 下召唤影分身（独立分身自由漫步/奔跑，数量无上限，越多存活越短：180s / 当前数量，下限 3 秒，到时化烟消失）。
- **随豆包工作启动**：设置「快捷键与启动」新增「随豆包工作启动」开关（默认关）——开启后后台每 2 秒检测 `DoubaoWork.exe`，豆包工作启动时自动弹出悬浮面板并同步开机自启（HKCU Run）；另可勾选「豆包工作退出时一并退出」，不勾选则仅隐藏悬浮窗、保留托盘继续监控。
- **点击卡死修复**：桌宠舞台拖拽租约改为 60Hz 光标轮询 + 椭圆命中区，鼠标松开 / 失焦 / 指针捕获丢失会自动释放，连续点击不再卡住；设置页缓存命中率滑块改为松手才提交；全局搜索不再每次按键强制全量刷新；弹窗焦点不再被快照刷新抢走；战报图改为阻塞线程池写盘；设置保存加序号防旧回包覆盖；修复「始终置顶」开关未真正生效。
- **界面与打包细节**：桌宠舞台命中区与点击分区按新骨架重算，头像裁剪同步适配；清理 `widgets.css` 中与 SVG 驱动冲突的旧挥手动画；桌面 / 开始菜单 / 启动快捷方式指向 release 可执行文件。

<details>
<summary>更早更新（v2.1.0）</summary>

- **项目统计**：按项目文件夹汇总全部会话费用，可展开会话明细并跳转，支持宽屏铺满。
- **布局自适应**：异常中心、趋势与比价、价目与设置消除大片留白；异常列表/压缩事件/模型比价改为窗内滚动；设置按窗口宽度自动 2 / 3 列瀑布分栏、列底对齐。
- **12 周活力图**：取消宽度上限，12 列等比铺满卡片并与右侧信息卡等高，格子保持正方形。
- **换模型比价**：20 个模型改为宽屏卡片网格，支持「今日 / 按项目 / 按对话」范围切换与等比例试算。
- **3D 桌宠**：自由漫步即时起步并加入防静止看门狗（走/跑占比 80%）；单击逗豆奶（头部开心、身体戳跳），右键直接打开面板，双击打开分析台，拖动可抛掷/抛飞。
- **战报与细节**：战报遮罩增加背景模糊、面板近乎不透明避免透字；工具报错与长列表统一窗内滚动；4 色 / 3 主题玻璃质感与圆角裁剪优化。

</details>

## 功能总览

| 能力 | 说明 |
| --- | --- |
| 悬浮面板 480×740 | 可缩放（440–680 宽、600 高起）并记忆尺寸；顶部脊梁融合 dounai 情绪圆章 + 模型名 + 倍率胶囊 + 会话标题；4 色光学棱镜条 + 缓存命中指示；左右 Bento 卡修复进度条空白、`TPS` 溢出与文本截断；上下文窗口分段明细 + 最近一轮缓存复用/新增 + 子智能体上下文；上下文 ≥75% 点亮「体检」 |
| 轮次明细 Turns | 每条左侧 3px 语义色条、`工具 ×1` 徽章；抽屉展示新增输入 / 缓存命中 / 模型输出三格与透明计费算式 + 缓存省费（`Set<seq>` 多抽屉保持展开）；搜索「当前/全局」切换；一键导出 `.md`；筛选芯片：异常与报错 / 死循环嫌疑 / 压缩 |
| 趋势与比价 | ResizeObserver 真实像素 SVG 图表（轴刻度 ≥12px）：24h / 14 天堆叠柱状图可切 Token / 点数 / 模型与多时间窗并放大检视；上下文累计曲线含十字准线与压缩红点标记、可展开压缩前后 Diff；12 周活力图铺满卡片宽度并与右栏等高，支持点击当日筛选；会话消耗 Top；20 模型宽屏网格比价（支持「今日 / 按项目 / 按对话」范围切换、等比例试算与无今日消耗时的倍率回退） |
| 宽屏分析台 1440×900 | 最小 1120×720，顶栏含最大化/还原与左侧栏折叠；`15px` 基准字号 + 全局 UI 缩放 90%/100%/115%/130%；总览含 KPI（含套餐续航预测）、会话统计、上下文窗口、响应式累计曲线与堆叠图、**工具健康 Token 黑洞榜**、**僵尸 Skill 体检**、**项目/工作区账单聚合**；异常中心/趋势比价/价目设置自适应铺满、长列表窗内滚动，设置按宽度自动 2/3 列瀑布分栏、列底对齐；另有会话与子智能体、**项目统计**（按项目文件夹汇总全部会话费用，可展开查看每个会话并跳转）、全文搜索与归档、异常与上下文体检、趋势与比价、价目与设置 |
| P3 高效洞察 | 套餐续航（近 7 个有消耗自然日日均 → 剩余天数 / 预计耗尽日）；工具报错率 / 平均返回 Token / 上下文污染占比；近 30 天僵尸 Skill 交叉比对；从轨迹读写路径提取项目点数 / 最常工具 / 报错率；压缩前后 Diff 摘要；`Ctrl+K` 全局命令面板（跳转、快捷操作、会话语义搜索、历史消息搜索、设置快捷）；双会话对比（轮次、缓存命中、上下文膨胀斜率、总点数）；暖瓷毛玻璃**今日战报卡**（浏览器预览、保存 PNG、复制文字）；45 分钟久坐提醒 + 伸懒腰音效；托盘快捷切换桌宠自动漫步 / 静音 / 主题 |
| 多窗口形态 | `panel` 480×740 · `dashboard` 1440×900 · `pill` 340×52 · `pet` 150×200（纯透明无 Acrylic）· `dock` 6×86 边缘光刃 · `pet-stage` 全屏透明桌宠舞台；看板右上角含最小化与关闭到托盘；关闭后后台继续监控；透明窗按真实窗口区域裁剪圆角（`SetWindowRgn`） |
| 2.5D 桌宠舞台 | `pet-stage` 全工作区透明无焦点置顶舞台（`WS_EX_LAYERED / TRANSPARENT / NOACTIVATE / TOOLWINDOW`），60Hz 光标椭圆命中 + 拖拽租约动态穿透；**2.5D 贴图骨架 SVG 动图**（摆臂迈腿 / 歪头 / 眨眼 / 眼神跟随 / 9 种情绪嘴型眉形与标点 `。。。` `？？？` 害羞腮红）+ 60fps 物理引擎（重力 2200px/s²、挤压拉伸、墙壁回弹、漫步/疾跑/急刹/跳跃/打盹/拎起挣扎/抛掷晕眩/摸头/戳肚皮/托腮/点赞/告警）+ 本地用户意图检测（夸/谢/打招呼→欢呼、大笑→捧腹大笑、唱跳篮球→打篮球、被骂→害羞脸红、提问→思考）+ **捧腹大笑 / 分身术 / 唱跳篮球动画**（捂肚眯眼笑 + 哈字粒子 + 笑泪；结印蓄力 → 镜像分身滑出同步摇摆 → 化烟收回，带烟雾与蓝色查克拉辉光；接球 → 右手运球×2 → 胯下变向 → 左手运球 → 指尖转球 → 抛起接住 → 铁山靠 + 抖肩 → 侧举球小跳，7 秒全程带独立的橙色篮球道具、音符 / 闪光 / 扬尘粒子与鼓点音效）+ 粒子与 Web Audio 合成音效；**鼠标悬停在豆奶头顶左右晃手即可摸头（`blush` 闭眼笑）；悬停在豆奶身上按住 Ctrl + 滚轮可缩放角色本体（40% 起、放大不设上限，只缩放人物、不影响界面字体，命中椭圆同步缩放并持久化，`Ctrl+0` 还原 100%）**；自由漫步即时起步 + 防静止看门狗；**单击逗豆奶**（头部开心点赞、身体戳跳，连戳 4 次气鼓鼓）、**长按肚皮（约 0.4 秒）挠痒痒捧腹大笑**、**长按脑袋（约 0.6 秒）释放分身术**、**长按脚边（约 0.5 秒）唱跳打篮球**、**3 秒内连点 3 下召唤影分身（独立分身满屏漫步/奔跑，数量无上限，越多存活越短：180s / 当前数量，下限 3 秒，到时化烟消失）**、**右键直接打开面板**、**双击头部打开分析台**、拖动可抛掷；**舞台模式三选一**（自由漫步 / 停靠豆包顶栏 / 安静陪伴，可在托盘或设置切换）；保留角落小窗形态 |
| 子智能体监控 | 运行中 / 等待中 / 已静止分组，主 Agent 标记、轮次、工具、输出 tok、花费、最近活跃 |
| 异常中心 | 工具报错、空回复、死循环嫌疑、上下文压缩、模型未定价；桌面通知 + 托盘提示 |
| 全文搜索与归档 | SQLite FTS5 trigram 中英文子串检索（`\u0001…\u0002` 高亮）；导出 Markdown（可选折叠工具结果 / 统计头）、CSV / JSON 报表、配置与价目备份导入导出 |
| 价目与设置 | 搜索即过滤设置项；UI 缩放（90%/100%/115%/130%）；桌宠模式（自由漫步 / 停靠顶栏 / 安静陪伴）/ 静音 / 意图检测 / 角色缩放 / 点击穿透 / 主题循环（暖瓷 / 冰瓷 / 暗曜）；CNY/USD 汇率；未定价模型高亮一键补录；新模型添加；套餐额度（标准 9,000 / 加强 24,000 / 高级 60,000 / 自定义点）+ 点数换算（1 元 = 100 点）；预算（日/月/5h/周配额）；主题 / 密度 / 毛玻璃 / 置顶 / 收起形态 / 热键 / 开机自启 / **随豆包工作启动（含豆包工作退出时一并退出）** |
| 单二进制 CLI & MCP | `dounai-powertools --mcp` 以 STDIO 提供 7 个 MCP 工具：`usage_report`、`open_float_widget`、`close_float_widget`、`open_dashboard`、`search_history`、`inspect_context_bloat`、`budget_summary`；`dounai-powertools report [--json] [--context-limit N]` 输出本机报告 |

## 架构

```
dounai-powertools (单二进制)
├─ src-tauri/                 Tauri v2 桌面壳（Rust）
│  ├─ src/main.rs             入口：默认 GUI / --mcp / report
│  ├─ src/lib.rs              AppState、插件（single-instance / autostart / notification / global-shortcut）、后台线程
│  ├─ src/commands.rs         17 个 IPC 命令（与 src/lib/api.ts 对应，含 save_battle_card / pet_stage_hitbox）
│  ├─ src/desktop/            windows / vibrancy / tray / watcher / hotkeys / geometry / pet_stage（全屏舞台 + 动态穿透租约）
│  ├─ core/                   dounai-core：纯 Rust、零 GUI 依赖
│  │  ├─ collector/           trajectory.jsonl / IndexedDB LevelDB(Snappy) / Preferences 只读解析
│  │  ├─ storage/             SQLite（WAL）+ FTS5 trigram：agents / anomaly_events / messages_fts / daily_agg / settings / pricing
│  │  ├─ analyzer/            上下文体检、死循环 / 报错 / 压缩检测
│  │  ├─ billing/             含 cache_input 的透明计费 + 20 模型比价
│  │  ├─ export/              Markdown（<details> 折叠）/ CSV(BOM) / JSON 报表 / 配置 bundle
│  │  ├─ engine.rs            CoreEngine：增量扫描 → 存储 → 分析 → 快照
│  │  ├─ pet_intent.rs       桌宠意图本地规则分类器（praise / thanks / greet / scold / question / laugh / basketball，不保存原文）
│  │  └─ mcp.rs               STDIO MCP Server（行分隔 JSON-RPC + Content-Length 兼容）
│  ├─ tauri.conf.json         6 个窗口定义（panel / dashboard / pill / pet / dock / pet_stage，透明无边框）、bundle 图标
│  └─ capabilities/           Tauri v2 ACL（窗口拖动 / 最小化 / 关闭 / 事件 / 热键 / 通知 / 自启）
├─ src/                       React 19 + TypeScript + Tailwind v4 前端
│  ├─ styles/                 tokens.css（三主题 RGB token）/ glass.css（Optic Frost 基类）/ widgets.css
│  ├─ components/             Charts（响应式 SVG）/ P3Insights（工具健康·僵尸 Skill·项目聚合·战报卡·双会话对比）/ CommandPalette（Ctrl+K）/ SessionStatsCard / ContextBreakdownCard / SubagentStrip / TurnList / TrendCharts / ModelCompareCard / PricingStudio / BudgetGuard 等
│  ├─ windows/                PanelWindow / DashboardWindow / PillWindow / EdgeDockWindow / PetWindow / PetStageWindow
│  ├─ pet/                    assets / audio / engine（60fps 物理与行为引擎）/ rigPose（2.5D 骨架姿态驱动）
│  ├─ store/usePowertoolsStore.ts   zustand 状态机
│  └─ lib/                    api.ts（Tauri invoke / 浏览器演示数据自动切换）、demo.ts、format.ts、pet.ts
├─ assets/pet/2d5/            2.5D 全套切件（parts/ 13 张透明底 PNG + manifest.json + 三张总览图 + 生成底图 source/）
├─ assets/pet/svg/            2.5D 骨架 SVG（pet_rig.svg）与生成/导出脚本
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
# 路由：#/panel · #/dashboard · #/pet · #/pet-stage · #/pill · #/dock；主题：?theme=warm|porcelain|obsidian
```

## AI 一键安装（复制提示词）

把下面整段提示词发给有本机终端权限的 AI 助手（Claude Code、Codex、豆包工作等），它会自动检查环境、下载最新 Release 并完成 Windows 安装：

```text
请帮我在这台 Windows 电脑上安装 dounai Powertools，仓库地址：https://github.com/Danieldexter/dounai-powertools

1. 打开 https://github.com/Danieldexter/dounai-powertools/releases/latest ，确认最新版本号，下载 Windows x64 安装包（优先 NSIS 的 dounai-powertools_*_x64-setup.exe；没有则用 .msi）。
2. 安装前先结束正在运行的 dounai-powertools.exe 进程。
3. 静默安装：exe 用 `dounai-powertools_*_x64-setup.exe /S`；msi 用 `msiexec /i dounai-powertools_*_x64.msi /qn`。如需管理员权限，请提示我确认 UAC。
4. 安装后启动 dounai-powertools.exe，确认进程正常运行。
5. 告诉我：安装的版本号、安装路径、是否已启动。
注意：不要修改我的其他文件；下载的安装包放到临时目录，完成后可清理；遇系统安全提示如实反馈，不要绕过。
```

从源码构建安装（开发或 macOS / Linux）：

```text
请克隆 https://github.com/Danieldexter/dounai-powertools 到本机，按 README 的「快速开始」检查 Node.js >= 20、Rust stable 和 Tauri v2 平台依赖，执行 npm install && npm run build && npm run tauri build，最后告诉我安装包/二进制产物路径。若已有 dounai-powertools 在运行，请先停止。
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

命令：`get_snapshot(opts)`、`refresh_snapshot(chatTitle)`、`get_agent_detail(sessionId, agentId?)`、`search_history(query, sessionId?, limit?)`、`get_subagents(sessionId)`、`get_context_audit(sessionId)`、`simulate_model_costs(range)`、`export_session_markdown(sessionId, opts)`、`save_settings(patch)`、`save_pricing(models, currency, fxRate)`、`export_config_bundle()`、`import_config_bundle(pathOrJson)`、`export_report(format, range)`、`set_window_mode(mode)`、`set_always_on_top(on)`、`pet_stage_hitbox(cx, cy, r, dragging)`、`save_battle_card(png, filename)`。

## 设计规范（Optic Frost v2）

- 所有颜色一律 `rgb(var(--x-rgb) / alpha)`；三主题 token 定义在 `src/styles/tokens.css`，主题挂在 `<html data-theme>`。
- 材质分层：`.glass-shell::before`（折射面纱 z=0）、`::after`（静态噪点 z=1 opacity .02）、`> *`（内容 z=2）。
- 降级：`prefers-reduced-transparency` / `prefers-reduced-motion` / `forced-colors` / 设置里关闭毛玻璃（`[data-solid=true]` 实色）。
- 面板默认 480×740（可缩放并记忆），看板默认 1440×900；`spine` 顶栏融合桌宠圆章；棱镜 4 色：系统 `--seg-sys` / 工具 `--seg-tools` / 技能 `--seg-skills` / 对话 `--seg-msg`。
- 字体子集：Plus Jakarta Sans（23.5KB）+ IBM Plex Mono（12.3KB）共 35.8KB < 45KB 预算。

## 测试

- `cargo test -p dounai-core`：53 项单测 / 集成测试（Snappy 自实现解压、LevelDB、IndexedDB 会话标题与值解包、FTS5、死循环 / 压缩及 Diff 检测、项目路径归并过滤、项目统计按主文件夹归集会话、Skill 触发识别、含 cache_input 计费、20 模型比价、Markdown/CSV/bundle 导出、MCP JSON-RPC、桌宠意图整词防误触与大笑道谢优先级、唱跳篮球短语识别、设置补丁校验、端到端流水线）。
- 前端：`npx tsc --noEmit && npx vite build`。
- 浏览器演示模式可用于界面回归与截图（Playwright）。

## 边界与非目标

- token / 花费全部是本地启发式估算（CJK 1 字≈1 token，其他 4 字符≈1 token；缓存命中在无显式 `cache_input` 字段时按设置比例估算），**不是官方账单**；「消耗点数」按 1 元 = 100 点把本地估算换算成与豆包客户端「本轮消耗」同口径的点数（如 46.74 点 ≈ ¥0.4674），套餐额度由用户在设置中按客户端「额度状态」手动选择/填写（标准 9,000 / 加强 24,000 / 高级 60,000 点/月，或自定义），真实剩余额度仍以豆包工作客户端「左下角头像 → 额度状态」为准。
- 不抓包、不注入内存、不接管账号、不读取/修改豆包客户端 DOM，不实现多语言与 SSH 等无关功能。
- 不保证所有豆包工作版本目录结构一致；路径变化时可用环境变量覆盖。
