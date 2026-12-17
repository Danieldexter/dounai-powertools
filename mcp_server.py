#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Doubao Powertools · 本地 STDIO MCP 服务（零依赖）

可以在豆包工作客户端里注册为「自定义连接器 / 自定义插件」：
    插件 · 技能 → 插件 → + 添加 → 新建自定义连接器 → 传输类型 STDIO
    命令: python       参数: <本目录>\\mcp_server.py

协议：MCP stdio（每行一条 JSON-RPC 2.0 消息）。
提供的工具：
    usage_report        读取本地会话数据，返回用量/上下文估算摘要
    open_float_widget   打开桌面悬浮窗（置顶小组件）
    close_float_widget  关闭桌面悬浮窗
    open_dashboard      拉起本地看板服务并在浏览器打开
"""
from __future__ import annotations

import json
import os
import socket
import subprocess
import sys
import time
import webbrowser
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from monitor import collect, DEFAULT_SESSIONS_DIR  # noqa: E402

CREATE_NO_WINDOW = 0x08000000
SERVER_INFO = {"name": "doubao-powertools", "version": "0.1.0"}

TOOLS = [
    {
        "name": "usage_report",
        "description": "读取豆包工作本机会话数据，返回上下文/token 估算、轮次、工具调用统计（估算值，非官方计费）",
        "inputSchema": {
            "type": "object",
            "properties": {
                "context_limit": {"type": "integer", "description": "上下文上限假设，默认 128000",
                                  "default": 128000}
            },
        },
    },
    {
        "name": "open_float_widget",
        "description": "打开豆包工作用量悬浮窗（置顶、可拖动的桌面小部件）",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "close_float_widget",
        "description": "关闭豆包工作用量悬浮窗",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "open_dashboard",
        "description": "启动本地看板服务并在浏览器打开 Doubao Powertools 完整看板",
        "inputSchema": {"type": "object", "properties": {}},
    },
]


def _send(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def _text(t: str):
    return {"content": [{"type": "text", "text": t}]}


def _port_open(port: int) -> bool:
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=0.4):
            return True
    except OSError:
        return False


def _usage_report(args: dict) -> str:
    limit = int(args.get("context_limit") or 128000)
    data = collect(DEFAULT_SESSIONS_DIR, limit)
    t = data["totals"]
    lines = [f"扫描时间 {data['generated_at']} · 上下文上限假设 {limit:,} tokens（估算值，非官方计费）",
             f"会话 {t['sessions']} · Agent {t['agents']} · 估算总 Token {t['est_tokens']:,} · 轮次 {t['turns']} · 工具调用 {t['tool_calls']}"]
    for s in data["sessions"]:
        lines.append(f"\n会话 {s['session']} / {s['agent']}（最近活动 {s['last_active']}）")
        lines.append(f"  上下文估算 {s['context_tokens']:,} tok（{s['context_pct']}% of {limit:,}）· 模型输出 {s['model_out_tokens']:,} tok")
        lines.append(f"  轮次 {s['assistant_turns']} · 工具调用 {s['tool_calls']} · 用户消息 {s['user_messages']} · 图片 {s['images']}")
        tops = "、".join(f"{x['name']}×{x['calls']}" for x in s["tool_stats"][:5])
        if tops:
            lines.append("  工具: " + tops)
        big = s["top_items"][:3]
        if big:
            lines.append("  占用大头: " + "；".join(f"{b['label']} ~{b['tokens']:,}tok" for b in big))
    lines.append("\n真实点数/额度请在豆包工作客户端左下角头像 → 额度状态 查看。")
    return "\n".join(lines)


def _gui_python_candidates() -> list[str]:
    """找一个带可用 tkinter 的 pythonw（豆包内置 python 可能缺 Tcl/Tk 数据）。"""
    import shutil
    cands: list[Path] = []
    exe = Path(sys.executable)
    cands.append(exe.with_name("pythonw.exe"))
    local = Path(os.environ.get("LOCALAPPDATA", "")) / "Programs" / "Python"
    if local.is_dir():
        for d in sorted(local.glob("Python3*"), reverse=True):
            cands.append(d / "pythonw.exe")
    w = shutil.which("pythonw")
    if w:
        cands.append(Path(w))
    seen, out = set(), []
    for c in cands:
        s = str(c)
        if s.lower() not in seen and Path(s).exists():
            seen.add(s.lower())
            out.append(s)
    return out


def _pid_alive(pid: int) -> bool:
    try:
        import ctypes
        k32 = ctypes.windll.kernel32
        k32.OpenProcess.restype = ctypes.c_void_p
        k32.OpenProcess.argtypes = [ctypes.c_uint32, ctypes.c_bool, ctypes.c_uint32]
        k32.GetExitCodeProcess.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_ulong)]
        k32.CloseHandle.argtypes = [ctypes.c_void_p]
        h = k32.OpenProcess(0x1000, False, int(pid))
        if not h:
            return False
        code = ctypes.c_ulong()
        ok = k32.GetExitCodeProcess(h, ctypes.byref(code))
        k32.CloseHandle(h)
        return bool(ok) and code.value == 259
    except Exception:
        return False


def _open_widget() -> str:
    pid_file = HERE / "panel.pid"
    if pid_file.exists():
        try:
            old_pid = int(pid_file.read_text(encoding="utf-8").strip())
            if _pid_alive(old_pid):
                (HERE / "panel_show.flag").write_text("show", encoding="utf-8")
                return f"悬浮面板已在后台常驻（pid {old_pid}），已发送唤起请求；托盘图标左键或 Alt+Shift+P 也可以打开。"
        except Exception:
            pass
    try:
        pid_file.unlink(missing_ok=True)
    except Exception:
        pass
    entry = HERE / "panel.py" if (HERE / "panel.py").exists() else HERE / "widget.py"
    for exe in _gui_python_candidates():
        try:
            p = subprocess.Popen([exe, str(entry)], cwd=str(HERE),
                                 creationflags=CREATE_NO_WINDOW, close_fds=True)
            time.sleep(1.6)
            if pid_file.exists() and p.poll() is None:
                return f"悬浮面板已启动（pid {p.pid}，解释器 {exe}）；会常驻系统托盘，关闭窗口后会隐藏到托盘。"
            try:
                p.terminate()
            except Exception:
                pass
        except Exception:
            continue
    return "启动悬浮面板失败：没有找到可用的 pythonw（需系统 Python 3.12 且已安装 pywebview / WebView2 运行时）。"


def _close_widget() -> str:
    for name in ("panel.pid", "widget.pid"):
        pid_file = HERE / name
        if pid_file.exists():
            try:
                pid = int(pid_file.read_text(encoding="utf-8").strip())
                os.kill(pid, 15)
                time.sleep(0.3)
                pid_file.unlink(missing_ok=True)
                return f"已关闭悬浮窗（pid {pid}）。"
            except Exception as e:
                try:
                    pid_file.unlink(missing_ok=True)
                except Exception:
                    pass
                return f"关闭悬浮窗时出错: {e}"
    return "悬浮窗没有在运行（找不到 panel.pid）。"


def _open_dashboard() -> str:
    port = 8787
    if not _port_open(port):
        subprocess.Popen([sys.executable, str(HERE / "monitor.py"), "serve", "--port", str(port)],
                         cwd=str(HERE), creationflags=CREATE_NO_WINDOW, close_fds=True)
        time.sleep(0.8)
    webbrowser.open(f"http://127.0.0.1:{port}/")
    return f"看板已打开: http://127.0.0.1:{port}/"


def _call_tool(name: str, args: dict):
    if name == "usage_report":
        return _text(_usage_report(args or {}))
    if name == "open_float_widget":
        return _text(_open_widget())
    if name == "close_float_widget":
        return _text(_close_widget())
    if name == "open_dashboard":
        return _text(_open_dashboard())
    raise ValueError(f"unknown tool: {name}")


def handle(msg: dict):
    method = msg.get("method")
    mid = msg.get("id")
    params = msg.get("params") or {}

    if method == "initialize":
        if mid is None:
            return None
        return {"jsonrpc": "2.0", "id": mid, "result": {
            "protocolVersion": params.get("protocolVersion", "2024-11-05"),
            "capabilities": {"tools": {}},
            "serverInfo": SERVER_INFO,
        }}
    if method == "notifications/initialized":
        return None
    if method == "ping":
        return {"jsonrpc": "2.0", "id": mid, "result": {}} if mid is not None else None
    if method == "tools/list":
        return {"jsonrpc": "2.0", "id": mid, "result": {"tools": TOOLS}} if mid is not None else None
    if method == "tools/call":
        try:
            result = _call_tool(params.get("name", ""), params.get("arguments") or {})
            return {"jsonrpc": "2.0", "id": mid, "result": result}
        except Exception as e:
            return {"jsonrpc": "2.0", "id": mid,
                    "result": {"content": [{"type": "text", "text": f"error: {e}"}], "isError": True}}
    if mid is None:
        return None
    return {"jsonrpc": "2.0", "id": mid, "error": {"code": -32601, "message": f"Method not found: {method}"}}


def main():
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except Exception:
            continue
        resp = handle(msg)
        if resp is not None:
            _send(resp)


if __name__ == "__main__":
    main()