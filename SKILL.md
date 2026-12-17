---
name: doubao-powertools
description: 打开本机 Doubao Powertools（豆包工作用量悬浮窗、本地用量看板、token/上下文估算）。当用户选择本技能，或说“打开 Powertools / 打开用量面板 / 打开悬浮窗 / 打开看板 / 这个会话用了多少上下文 / token 用量”时使用。
---

# Doubao Powertools

## 首选动作：选中即启动

用户选中本技能或说「打开 / 启动」时，**不要只回复用法，直接执行启动命令**（隐藏窗口运行，同时拉起悬浮窗与看板）：

```powershell
Start-Process wscript.exe -ArgumentList ('"' + "$env:USERPROFILE\DoubaoWork\skills\doubao-powertools\launch.vbs" + '"')
```

若该目录不存在，改用 `%USERPROFILE%\.agents\skills\doubao-powertools\launch.vbs`。

- 脚本行为（`launch.vbs`）：`panel.py` 已在后台常驻时写 `panel_show.flag` 唤起旧实例显示面板（不重复启动）；进程不在才用 `pythonw.exe panel.py` 启动。悬浮窗常驻系统托盘（主窗口不在任务栏/Alt+Tab 显示，只保留托盘图标），关闭窗口会隐藏到托盘，不退出进程。随豆包工作显隐默认开启：豆包工作主窗口最小化/隐藏，或前台切换到其他程序盖在上层时自动隐藏；切回豆包工作或点击本工具自身时显示（按豆包工作主窗口判断，过滤最小化后残留的 52x52 辅助小窗）；自设额度概览当前只显示本周单环，5 小时额度 UI 暂隐藏，后端 `quota_h5_budget` 保留。
- 只开悬浮窗：`& "$env:LOCALAPPDATA\Programs\Python\Python312\pythonw.exe" "<目录>\panel.py"`
- 唤起面板：点右下角 dounai 托盘图标，或按 `Alt+Shift+P`，或再次运行 `launch.vbs` / 桌面快捷方式
- 只开看板：`& "$env:LOCALAPPDATA\Programs\Python\Python312\pythonw.exe" "<目录>\monitor.py" serve --open`

# Doubao Powertools 说明

参考 agy-powertools 思路做的 **豆包工作本地用量与上下文面板**：只读解析本机会话数据，不联网、不改客户端。

脚本位置：`%USERPROFILE%\DoubaoWork\skills\doubao-powertools\monitor.py`
（也会同步在 `%USERPROFILE%\.agents\skills\doubao-powertools\`）

## 用法

终端摘要（给 AI / 用户看数字）：
```powershell
python monitor.py report                     # 文本摘要
python monitor.py report --json              # 机器可读 JSON
python monitor.py report --context-limit 256000
```

本地看板（浏览器，3 秒自动刷新）：
```powershell
python monitor.py serve --open               # 默认 127.0.0.1:8787
python monitor.py serve --port 8790 --open
```

悬浮窗（默认 dounai 面板，用系统 Python 3.12 的 pythonw 启动，沙箱内置 python 缺 Tcl/Tk）：
```powershell
& "$env:LOCALAPPDATA\Programs\Python\Python312\pythonw.exe" panel.py
# 或双击桌面快捷方式 / launch.vbs；已常驻时会唤起旧实例
```

作为本地 MCP 插件（STDIO）在豆包工作「插件 → +添加 → 新建自定义连接器」注册：
命令 `python`，参数 `<目录>\mcp_server.py`，提供 usage_report / open_float_widget / close_float_widget / open_dashboard 四个工具。

## 数据来源

- 根目录：`%LOCALAPPDATA%\DoubaoWork\User Data\Default\.doubaowork\agent_mode\workspace\.sessions`
- 每个会话：`.sessions\<sessionId>\agents\<agentId>\system\trajectory.jsonl` + `system\tool-results\*` + `assignment.md` / `board.md` / `memory\MEMORY.md` 等
- 可用 `--sessions-dir` 或环境变量 `LOCALAPPDATA` 指向别的位置

## 边界（务必如实转述）

- token 数是**启发式估算**（CJK 1 字≈1 token，其他 4 字符≈1 token），用于看趋势和占用大头，**不是官方计费数字**。
- 真实点数 / 额度只看客户端「左下角头像 → 额度状态」，本地没有该数据，本工具无法读取。
- 仅 Windows 桌面版豆包工作的目录结构；换机器/换版本后路径可能变化。