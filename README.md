# Doubao Powertools

为 **豆包工作（Doubao Work）桌面端** 做的本地用量 / 上下文监控面板：`dounai` 桌宠 + 440×620 悬浮面板 + 本地网页看板。仓库：`Danieldexter/dounai-powertools`。

豆包工作没有公开的界面插件接口，本地也不保存官方 token 账单，所以这版只做「本地可验证」的部分：只读扫描 `.sessions` 下的会话轨迹与 system 文件，估算 token 用量、上下文占用、工具调用分布，并起一个本地看板。

## 截图

悬浮面板（`panel.py` + `panel.html`，440×620，可收起为桌宠 `dounai`）：

<p>
  <img src="docs/screenshots/panel_overview.png" width="250" alt="面板 · 概览">
  <img src="docs/screenshots/panel_trend.png" width="250" alt="面板 · 趋势">
  <img src="docs/screenshots/panel_detail.png" width="250" alt="面板 · 明细">
</p>

本地网页看板（`monitor.py serve`，浏览器 3 秒自动刷新）：

![本地看板 · 图表](docs/screenshots/dashboard_charts.png)

dounai 桌宠（11 张矢量姿态：待机 / 眨眼 / 睡眠 / 漫步 / 挥手 / 忙碌 / 思考 / 警戒 / 告警）：

![dounai 动作套图](docs/screenshots/pet_sheet.png)

## AI 一键安装提示词

把下面整段复制给有本机终端权限的 AI 助手（例如豆包工作），它会照 GitHub 仓库把本工具装好并启动：

```text
请帮我在本机（Windows）安装并启动 Doubao Powertools（dounai-powertools）。

GitHub 仓库：https://github.com/Danieldexter/dounai-powertools
免 Python 的图形安装包：https://github.com/Danieldexter/dounai-powertools/releases/latest （下载 Doubao-Powertools-Windows.zip，解压后双击 Install.bat）

按源码安装，请依次做：
1. 确认有系统 Python 3.12（%LOCALAPPDATA%\Programs\Python\Python312\python.exe）；没有就用 winget install Python.Python.3.12 安装。
2. 装依赖：python -m pip install pywebview Pillow
3. 把仓库下载到 %USERPROFILE%\DoubaoWork\skills\doubao-powertools
   （git clone https://github.com/Danieldexter/dounai-powertools.git 或下载 zip 解压；目录已存在就先备份再更新）。
4. 复制一份到 %USERPROFILE%\.agents\skills\doubao-powertools，作为豆包工作用户技能（可选）。
5. 启动：wscript.exe "%USERPROFILE%\DoubaoWork\skills\doubao-powertools\launch.vbs"
   （等价于用 pythonw.exe 后台运行 panel.py；常驻后再运行 launch.vbs 会唤起已有面板，不会重复启动）。
6. 验证：python monitor.py report 能打印当前会话的上下文 / token 摘要，说明已读到 .sessions 数据。
7. 完成后告诉我怎么用：托盘 dounai 图标或 Alt+Shift+P 打开面板；托盘右键「退出程序」退出。
只做以上操作，不要改系统其它设置。
```

## 功能

- **上下文占用**：按轨迹逐条消息累计估算 tokens，给出相对上限的百分比（64K/128K/200K/256K 可切换）
- **每步 Token 柱状图**：模型输出 + 工具结果分别着色
- **工具调用统计**：每个工具的调用次数、入参 tokens、结果 tokens
- **上下文占用 Top**：哪几条消息 / 工具结果最吃上下文
- **system 侧文件**：assignment.md、memory、tool-results 落盘文件的大小与估算 tokens
- **最近轨迹**：最后 40 条消息的角色、tokens、累计值
- 本地 HTTP 服务 + 浏览器看板，3 秒自动刷新；纯 Python 标准库，零依赖

## 用法

```powershell
# 终端摘要
python monitor.py report

# JSON（给脚本或 AI 用）
python monitor.py report --json

# 启动看板（默认 http://127.0.0.1:8787/）
python monitor.py serve --open
```

也可以双击 `start-dashboard.bat`。

可选参数：`--port 8787`、`--context-limit 128000`、`--sessions-dir <路径>`。

## 数据来源

```
%LOCALAPPDATA%\DoubaoWork\User Data\Default\.doubaowork\agent_mode\workspace\.sessions
└─ <sessionId>\agents\<agentId>\
   ├─ system\trajectory.jsonl      # 会话消息（assistant / tool / user）
   ├─ system\tool-results\*.txt    # 落盘的大工具结果
   ├─ system\assignment.md 等
   └─ socket\findings.jsonl
```

## 估算口径

- CJK 字符（含全角标点）按 1 token/字
- 其他字符按 4 字符/token
- 工具调用按 `arguments` JSON 文本估算，结果按 `content` 估算
- 上下文中不包含客户端未落盘的 system prompt，所以实际值通常比估算值更大

## dounai 面板（悬浮窗）与系统托盘

入口是 `panel.py` + `panel.html`（pywebview + WebView2 / 系统 Python 3.12）：

- 440×620 四标签信息面板（概览 / 明细 / 趋势 / 设置），可收起为桌宠 `dounai` 或胶囊（设置 →「收起的形态」）
- **右下角系统托盘图标**（`assets/pet/dounai.ico`，dounai 头部裁剪生成）：悬停提示显示 `dounai · 当前模型 · 豆包倍率/口径 · 上下文 %`；左键或双击打开面板；右键菜单「打开面板 / 显示桌宠 / 隐藏到托盘 / 退出程序」；`TaskbarCreated` 后自动重建图标
- **只保留托盘图标**：主窗口从 Windows 任务栏和 Alt+Tab 隐藏（WinForms `ShowInTaskbar=False` + `WS_EX_TOOLWINDOW`），不再占任务栏按钮
- **随豆包工作显隐**：默认开启；豆包工作主窗口最小化或隐藏时约 0.4 秒内自动隐藏到托盘，切到其他程序盖在上层时也会自动隐藏，切回豆包工作（或点击本工具的桌宠/面板）时自动重新显示且不抢走豆包工作的键盘焦点。判断时会过滤主窗口最小化后仍可见的 52x52 辅助悬浮小窗；托盘左键打开时后端会立刻通知前端同步切回面板形态
- **关闭不退出**：Alt+F4，以及设置页「隐藏到托盘」按钮，都只会把窗口隐藏到托盘，进程继续常驻；只有托盘菜单「退出程序」或设置页「退出程序」才真正退出
- **重新打开**：左键点托盘图标；或按全局热键 `Alt+Shift+P`；或双击桌面/开始菜单快捷方式 `Doubao Powertools.lnk` —— 常驻进程存活时 `launch.vbs` 会写 `panel_show.flag` 让旧实例显示面板，不会重复启动
- 桌宠形态仍支持 `Alt+Shift+W` 全局热键切换点击穿透

## 面板增强：自设额度双环 & 压缩事件

- **自设额度 · 本周单环**：概览页显示本周（周一起，本地时区）的估算花费和自设周限额水位；5 小时额度暂未使用，界面先隐藏（设置项与双环中 5 小时部分都不显示，后端仍保留 `quota_h5_budget` 以便以后恢复）。在「设置 → 预算与窗口」填写 `quota_week_budget`（默认 0 = 未启用）；水位环 <70% 玉青、≥70% 琥珀、≥100% 珊瑚；仅为自设参考，不是官方限额，也不触发系统通知
- **压缩事件 · 回落差值**：`history_index.py` 新增 `compact_events` 表；当同一会话的 trajectory 被客户端截断/重写且累计输入回落时记录 `from_tokens → to_tokens`、回落 token 数与百分比，概览页卡片展示最近事件。属于疑似 `/compact` 信号，不是官方事件；正常追加写入不会误报
- **模型自动识别与豆包倍率**：面板每次刷新都会只读扫描客户端 IndexedDB 中最新写入的 `model_name`（按 LevelDB 写入序号取最新，不再按出现次数），在客户端切换模型并产生记录后自动跟随；同时读取 `%LOCALAPPDATA%\DoubaoWork\User Data\Default\Preferences` 里 `saman.local_storage_for_web["frontend-request-cache"]` 缓存的豆包模型目录（本机识别 20 个模型：豆包 2.2 Turbo 0.05x、DeepSeek V4.1 Flash 0.01x、豆包 2.1 Pro 0.65x、Qwen 4 Max 0.47x、GLM 5.4 0.80x、Kimi K3.1 Pro 0.95x、MiniMax M4 0.38x 等），按模型名称自动匹配倍率并显示在概览、设置页和托盘悬浮提示里；目录快照落盘 `panel_models_cache.json`，Preferences 未变化时走内存缓存。计费口径默认「豆包倍率（自动匹配）」= 基准价 × 当前模型倍率；未单独配置单价的模型按 DeepSeek V4.1 Flash 挂牌价 × 该模型倍率估算（可在设置 → 价目表为任意模型填写专属单价），`自动（小额免费）` 按免费；仅本地估算，非官方账单。轨迹文件本身没有逐轮模型字段，历史轮次统一按当前检测到的模型估算

## 桌宠（SVG 动作套图）

收起形态默认是桌宠 `dounai`（`panel.py` + `panel.html`，WebView2 真透明 + DWM Glass + 像素级命中区）：

- 头顶只保留大号上下文百分比徽章（16px，绿 `<62%` / 琥珀 `≥62%` / 红 `≥85%`）；悬停显示两行大字气泡（16px 上下文 + 14px 会话费用），已去掉细圆环、原始 token 小字与 `tok/s` 小徽章
- `Alt+Shift+W` 全局热键切换点击穿透；点角色展开 440×620 面板，`Esc` 收回；自由漫步、点击穿透、点击桌宠是否展开在设置 →「桌宠」卡片里开关
- 拖动桌宠只改变位置并写回 `panel_state.json`，不会触发展开面板；关闭「点击桌宠展开」后，单击只触发挥手互动，仍可右键或双击打开面板（`pet_click_open`）
- **3D 手办质感造型**（v3，按参考公仔 200×400 逐像素测绘）：窄圆顶软波波头 + 左重右轻侧分圆拱刘海、发尾在下颌处圆润内收；宽颊娃娃脸 + 奶油受光高光、暖桃腮红、深棕大虹膜 + 平收小眼尾、微垂平眉、高位小橙桃嘟唇；暖金梨形胖身 + 光滑饱满的奶白大穹顶肚皮（底部内收 + 暖灰边缘暗部）；手臂与躯干共用同一径向渐变并作为整体叠放，肩线无缝；短粗腿 + 深灰扁圆脚帽、手腕黄→炭灰自然过渡；多层暖棕柔影 + 柔光模拟哑光搪胶手办体积感
- **思考中状态**：豆包工作最近 2 分钟内有新消息时，dounai 切换「思考」表情（单眉轻挑 + 歪嘴小嘟唇 + 向右上抬眼）+ 歪头抬右手挠头动作，头顶右侧弹出玻璃「···」三点气泡，轻呼吸起伏；用它替代 3D 进度粒子球作为生成中的进度反馈
- **SVG 分层骨架**（`assets/pet/svg/pet_rig.svg`，由 `build_pet_svg.py` 生成，`panel.py` 加载页面时内联）：
  - 动作：待机呼吸、慢眨眼（半闭 140ms → 闭眼 960ms → 半闭 150ms，单次约 1.2s）、睡眠（头微垂 + Zzz）、思考（歪头 + 抬手挠头 + 抬眼思考 + 三点气泡）、忙碌（双手敲击 + 轻跳，保留姿态）、警戒/告警（发抖 + 汗滴）、自由漫步（迈步 + 摆臂）、悬停/点击挥手
  - 表情：睁眼/半闭/闭眼三态，七种嘴型与五套眉形（neutral / happy / sleep / focus / think / warn / alert）；鼠标在角色上移动时视线跟随，空闲时随机小幅扫视
  - **动作套图**：`assets/pet/svg/` 下另有 11 张固定姿态 SVG（`pet_idle.svg`、`pet_blink_half.svg`、`pet_blink_closed.svg`、`pet_sleep.svg`、`pet_walk_l.svg`、`pet_walk_r.svg`、`pet_wave.svg`、`pet_work.svg`、`pet_think.svg`、`pet_warn.svg`、`pet_alert.svg`）与总览页 `pet_sheet.html`
  - **命中剪影**：`assets/pet/pet_mask.png`（由 `pet_idle.svg` 透明渲染的 200×400 alpha 图），`_pet_mask_grid()` 读取它生成像素级窗口区域

## 作为本地插件（STDIO MCP）接入豆包工作

`mcp_server.py` 是一个零依赖的本地 MCP（STDIO）服务，在豆包工作客户端里注册后就能作为插件被调用：

1. 打开豆包工作客户端 → 左侧「插件 · 技能 · 伙伴」→「插件」→ 右上角「+ 添加」→「新建自定义连接器」
2. 传输类型选 **STDIO**
3. 运行命令：`python`（或系统 Python 3.12 的 `python.exe` 全路径）
4. 参数：`<本目录>\mcp_server.py`（如 `%USERPROFILE%\DoubaoWork\skills\doubao-powertools\mcp_server.py`）
5. 保存后，任务里就能让我调用它

提供的 4 个工具：

| 工具 | 作用 |
|---|---|
| `usage_report` | 返回本地会话的上下文/token 估算、轮次、工具调用摘要 |
| `open_float_widget` | 打开或唤起悬浮面板（进程常驻时写 `panel_show.flag` 唤起旧实例，不重复启动） |
| `close_float_widget` | 关闭桌面悬浮窗 |
| `open_dashboard` | 启动本地看板服务并打开浏览器 |

## 关于「上架豆包开放平台」

- **豆包应用插件**（open.doubao.com，`dbx` CLI 开发、`dbx audit` 提审，周期约 4–6 周）运行在豆包对话环境里，是**云端 MCP 服务**，只能拿到对话参数，**读不到用户本机的 `.sessions` 文件，也没法往桌面注入悬浮窗**。所以「本机用量监控」这件事不适合走商店上架，审核也过不了（拿不到本机数据）。
- 真正对口的是豆包工作的**自定义连接器（STDIO）**：程序跑在本机、能读本地文件，见上面一节；企业管理员也可以把它作为企业自建插件上传分发。
- 悬浮窗是本地桌面程序，与开放平台无关，自己跑就行。

## 安装为 Skill

把本目录复制到 `%USERPROFILE%\.agents\skills\doubao-powertools\` 即可被豆包工作识别为用户技能。