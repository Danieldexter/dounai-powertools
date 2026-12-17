#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Doubao Powertools 悬浮窗 —— 桌面置顶的豆包工作用量小部件（纯 tkinter，无依赖）

功能：
- 置顶、无边框、可拖动、半透明
- 紧凑模式：估算上下文 tokens / 占比 / 轮次 / 工具调用
- 详情模式（点「详情」）：客户端上报的官方上下文窗口拆解（系统提示词/消息/技能/工具）、
  会话所用模型、累计输入/输出估算、按单价估算的费用
- 跟随豆包工作：豆包工作窗口最小化/关闭时自动隐藏，恢复后自动出现
- 双击卡片空白处：浏览器打开完整看板
"""
from __future__ import annotations

import ctypes
import json
import socket
import subprocess
import sys
import time
import webbrowser
from ctypes import wintypes
from pathlib import Path

import tkinter as tk
from tkinter import font as tkfont

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from monitor import collect, DEFAULT_SESSIONS_DIR  # noqa: E402

STATE_FILE = HERE / "widget_state.json"
PID_FILE = HERE / "widget.pid"

W = 368
H_COLLAPSED = 66
H_EXPANDED = 172
H_DETAIL = 356
BG = "#131a2a"
STROKE = "#2c3b5c"
TEXT = "#e8edf6"
DIM = "#8b96a8"
ACCENT = "#5b8cff"
GREEN = "#35d29a"
AMBER = "#ffb454"
RED = "#ff6b6b"
TRACK = "#222c42"
KEY = "#010203"  # Windows transparent color key

LIMITS = [64000, 128000, 200000, 256000]

BREAKDOWN = [
    ("系统提示词", "system_prompt", "#7c5cff"),
    ("消息", "messages", "#5b8cff"),
    ("技能", "skills", "#35d29a"),
    ("工具", "tools", "#ffb454"),
]

try:
    ctypes.windll.shcore.SetProcessDpiAwareness(1)
except Exception:
    pass

# ---------- 检测豆包工作窗口是否可见 ----------
_user32 = ctypes.windll.user32
_kernel32 = ctypes.windll.kernel32
_EnumWindowsProc = ctypes.WINFUNCTYPE(ctypes.c_bool, wintypes.HWND, wintypes.LPARAM)
_kernel32.OpenProcess.restype = wintypes.HANDLE
_kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
_kernel32.QueryFullProcessImageNameW.argtypes = [wintypes.HANDLE, wintypes.DWORD,
                                                 wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)]
_kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
_pid_name_cache: dict[int, str] = {}


def _proc_path(pid: int) -> str:
    if pid in _pid_name_cache:
        return _pid_name_cache[pid]
    path = ""
    try:
        h = _kernel32.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
        if h:
            buf = ctypes.create_unicode_buffer(1024)
            size = wintypes.DWORD(1024)
            if _kernel32.QueryFullProcessImageNameW(h, 0, buf, ctypes.byref(size)):
                path = buf.value.lower()
            _kernel32.CloseHandle(h)
    except Exception:
        path = ""
    if len(_pid_name_cache) > 500:
        _pid_name_cache.clear()
    _pid_name_cache[pid] = path
    return path


def doubao_work_visible() -> bool:
    """豆包工作存在任意一个可见且未最小化的窗口时返回 True。"""
    found = [False]

    def cb(hwnd, lparam):
        try:
            if not _user32.IsWindowVisible(hwnd):
                return True
            if _user32.IsIconic(hwnd):
                return True
            pid = wintypes.DWORD()
            _user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
            if _proc_path(pid.value).endswith("doubaowork.exe"):
                found[0] = True
                return False
        except Exception:
            pass
        return True

    try:
        _user32.EnumWindows(_EnumWindowsProc(cb), 0)
    except Exception:
        return True
    return found[0]


def fmt(n) -> str:
    try:
        return f"{int(n):,}"
    except Exception:
        return "-"


def round_rect(c: tk.Canvas, x1, y1, x2, y2, r, **kw):
    pts = [x1 + r, y1, x2 - r, y1, x2, y1, x2, y1 + r, x2, y2 - r, x2, y2,
           x2 - r, y2, x1 + r, y2, x1, y2, x1, y2 - r, x1, y1 + r, x1, y1]
    return c.create_polygon(pts, smooth=True, splinesteps=24, **kw)


class Widget:
    def __init__(self):
        self.state = self._load_state()
        self.limit = self.state.get("limit", 128000)
        if self.limit not in LIMITS:
            self.limit = 128000
        self.collapsed = bool(self.state.get("collapsed", False))
        self.detail = bool(self.state.get("detail", False))
        self.sess_idx = 0
        self.data = None
        self.drag = None
        self.no_drag = False
        self.shown = True

        self.root = tk.Tk()
        self.root.title("Doubao Powertools")
        self.root.overrideredirect(True)
        self.root.attributes("-topmost", True)
        try:
            self.root.wm_attributes("-transparentcolor", KEY)
        except Exception:
            pass
        self.root.configure(bg=KEY)

        try:
            sw, sh = self.root.winfo_screenwidth(), self.root.winfo_screenheight()
        except Exception:
            sw, sh = 1920, 1080
        x = int(self.state.get("x", sw - W - 48))
        y = int(self.state.get("y", 96))
        x = max(0, min(x, sw - W))
        y = max(0, min(y, sh - 80))
        self.root.geometry(f"{W}x{self._cur_h()}+{x}+{y}")

        self.canvas = tk.Canvas(self.root, width=W, height=H_EXPANDED, bg=KEY,
                                highlightthickness=0, bd=0)
        self.canvas.pack(fill="both", expand=True)

        self.f_title = tkfont.Font(family="Microsoft YaHei UI", size=10, weight="bold")
        self.f_big = tkfont.Font(family="Segoe UI", size=21, weight="bold")
        self.f_big2 = tkfont.Font(family="Segoe UI", size=17, weight="bold")
        self.f_mid = tkfont.Font(family="Microsoft YaHei UI", size=9)
        self.f_small = tkfont.Font(family="Microsoft YaHei UI", size=8)
        self.f_btn = tkfont.Font(family="Segoe UI Symbol", size=10)

        c = self.canvas
        c.bind("<Button-1>", self.on_press)
        c.bind("<B1-Motion>", self.on_motion)
        c.bind("<ButtonRelease-1>", self.on_release)
        c.bind("<Double-Button-1>", lambda e: self.open_dashboard())

        self.refresh()
        self._write_pid()
        self.root.after(2500, self._tick)
        self.root.after(400, self._tick_visibility)

    def _cur_h(self) -> int:
        if self.collapsed:
            return H_COLLAPSED
        return H_DETAIL if self.detail else H_EXPANDED

    # ---------- state ----------
    def _load_state(self) -> dict:
        try:
            return json.loads(STATE_FILE.read_text(encoding="utf-8"))
        except Exception:
            return {}

    def _save_state(self):
        try:
            x, y = self.root.winfo_x(), self.root.winfo_y()
            STATE_FILE.write_text(json.dumps({
                "x": x, "y": y, "limit": self.limit, "collapsed": self.collapsed,
                "detail": self.detail,
            }), encoding="utf-8")
        except Exception:
            pass

    def _write_pid(self):
        try:
            PID_FILE.write_text(str(__import__("os").getpid()), encoding="utf-8")
        except Exception:
            pass

    # ---------- refresh ----------
    def _tick(self):
        self.refresh()
        self.root.after(2500, self._tick)

    def _tick_visibility(self):
        try:
            vis = doubao_work_visible()
        except Exception:
            vis = True
        if vis != self.shown:
            try:
                if vis:
                    self.root.deiconify()
                    self.root.attributes("-topmost", True)
                    self.root.lift()
                else:
                    self.root.withdraw()
            except Exception:
                pass
            self.shown = vis
        self.root.after(900, self._tick_visibility)

    def refresh(self):
        try:
            self.data = collect(DEFAULT_SESSIONS_DIR, self.limit)
        except Exception as e:
            self.data = {"error": str(e), "sessions": []}
        self.draw()

    # ---------- drawing ----------
    def draw(self):
        c = self.canvas
        c.delete("all")
        H = self._cur_h()
        c.configure(height=H)
        self.root.geometry(f"{W}x{H}")

        round_rect(c, 1, 1, W - 1, H - 1, 16, fill=BG, outline=STROKE, width=1)
        c.create_line(26, 1.5, W - 26, 1.5, fill="#3a4a6e", width=1)

        # header
        c.create_oval(18, 15, 25, 22, fill=ACCENT, outline="")
        c.create_text(32, 19, text="Doubao Powertools", anchor="w", fill=TEXT, font=self.f_title)

        if not self.collapsed:
            c.create_text(W - 128, 19, text="简略" if self.detail else "详情", anchor="center",
                          fill=ACCENT if not self.detail else DIM, font=self.f_small, tags="btn_detail")
            c.tag_bind("btn_detail", "<Button-1>", lambda e: self.act(self.toggle_detail))
        c.create_text(W - 92, 19, text="↻", anchor="center", fill=DIM, font=self.f_btn, tags="btn_refresh")
        c.create_text(W - 58, 19, text="+" if self.collapsed else "–", anchor="center",
                      fill=DIM, font=self.f_btn, tags="btn_collapse")
        c.create_text(W - 24, 19, text="✕", anchor="center", fill=DIM, font=self.f_btn, tags="btn_close")
        c.tag_bind("btn_refresh", "<Button-1>", lambda e: self.act(self.refresh))
        c.tag_bind("btn_collapse", "<Button-1>", lambda e: self.act(self.toggle_collapse))
        c.tag_bind("btn_close", "<Button-1>", lambda e: self.act(self.close))

        sessions = self.data.get("sessions", []) if self.data else []
        if not sessions:
            c.create_text(W / 2, H / 2 + 6, text="未找到会话数据", fill=AMBER, font=self.f_mid)
            return
        if self.sess_idx >= len(sessions):
            self.sess_idx = 0
        s = sessions[self.sess_idx]

        if self.collapsed:
            self._draw_collapsed(s)
            return

        if self.detail:
            self._draw_detail(s, sessions)
            return

        self._draw_compact(s, sessions)

    def _draw_progress(self, y, pct, color, h=9):
        c = self.canvas
        round_rect(c, 18, y, W - 18, y + h, h / 2 - 1, fill=TRACK, outline="")
        if pct > 0:
            round_rect(c, 18, y, 18 + max(8, (W - 36) * min(100, pct) / 100), y + h,
                       h / 2 - 1, fill=color, outline="")

    def _draw_collapsed(self, s):
        c = self.canvas
        tok = s.get("context_tokens", 0)
        pct = min(100.0, tok / self.limit * 100) if self.limit else 0
        color = RED if pct > 85 else (AMBER if pct > 60 else GREEN)
        c.create_text(18, 45, text=f"{fmt(tok)} tok", anchor="w", fill=TEXT,
                      font=tkfont.Font(family="Segoe UI", size=14, weight="bold"))
        c.create_text(W - 96, 45, text=f"{pct:.0f}%", anchor="e", fill=color, font=self.f_mid)
        self._draw_progress(H_COLLAPSED - 11, pct, color, 5)

    def _draw_compact(self, s, sessions):
        c = self.canvas
        tok = s.get("context_tokens", 0)
        pct = min(100.0, tok / self.limit * 100) if self.limit else 0
        color = RED if pct > 85 else (AMBER if pct > 60 else GREEN)

        c.create_text(18, 58, text=fmt(tok), anchor="w", fill=TEXT, font=self.f_big)
        tw = self.f_big.measure(fmt(tok))
        c.create_text(18 + tw + 10, 63, text="tokens 估算", anchor="w", fill=DIM, font=self.f_small)
        c.create_text(W - 18, 58, text=f"{pct:.1f}%", anchor="e", fill=color,
                      font=tkfont.Font(family="Segoe UI", size=13, weight="bold"))
        c.create_text(W - 18, 76, text=f"上限 {self.limit // 1000}K ▸", anchor="e", fill=DIM,
                      font=self.f_small, tags="btn_limit")
        c.tag_bind("btn_limit", "<Button-1>", lambda e: self.act(self.cycle_limit))

        self._draw_progress(94, pct, color, 9)

        top_tool = max(s.get("tool_stats", []), key=lambda t: t.get("calls", 0), default=None)
        c.create_text(18, 128, text=f"{s.get('assistant_turns', 0)} 轮 · {s.get('tool_calls', 0)} 次工具调用 · {s.get('user_messages', 0)} 条消息",
                      anchor="w", fill=DIM, font=self.f_mid)
        if top_tool:
            c.create_text(18, 150, text=f"占用最多：{top_tool['name']} × {top_tool['calls']}   ·   双击打开完整看板",
                          anchor="w", fill=DIM, font=self.f_small)
        if len(sessions) > 1:
            c.create_text(W - 18, 150, text=f"会话 {self.sess_idx + 1}/{len(sessions)} ▸", anchor="e",
                          fill=DIM, font=self.f_small, tags="btn_sess")
            c.tag_bind("btn_sess", "<Button-1>", lambda e: self.act(self.next_session))

    def _draw_detail(self, s, sessions):
        c = self.canvas
        official = (self.data or {}).get("official") or {}
        cw = official.get("context_window")
        models = official.get("models") or []

        # 1) 官方上下文窗口
        if cw:
            pct = cw.get("pct") or 0
            color = RED if pct > 85 else (AMBER if pct > 60 else GREEN)
            c.create_text(18, 44, text="官方上下文窗口（客户端上报）", anchor="w", fill=DIM, font=self.f_small)
            c.create_text(W - 18, 44, text=f"总窗口 {fmt(cw['total_window_size'])}", anchor="e", fill=DIM, font=self.f_small)
            c.create_text(18, 65, text=fmt(cw["used"]), anchor="w", fill=TEXT, font=self.f_big2)
            tw = self.f_big2.measure(fmt(cw["used"]))
            c.create_text(18 + tw + 8, 69, text="tokens 已用", anchor="w", fill=DIM, font=self.f_small)
            c.create_text(W - 18, 65, text=f"{pct:.1f}%", anchor="e", fill=color,
                          font=tkfont.Font(family="Segoe UI", size=13, weight="bold"))
            self._draw_progress(84, pct, color, 9)

            y = 108
            total = cw["total_window_size"] or 1
            for label, key, col in BREAKDOWN:
                v = cw.get(key, 0)
                c.create_text(18, y + 3, text=label, anchor="w", fill=DIM, font=self.f_small)
                bx1, bx2 = 76, W - 72
                round_rect(c, bx1, y - 2, bx2, y + 6, 4, fill=TRACK, outline="")
                w = (bx2 - bx1) * min(1.0, v / total)
                if w > 3:
                    round_rect(c, bx1, y - 2, bx1 + w, y + 6, 4, fill=col, outline="")
                c.create_text(W - 18, y + 2, text=fmt(v), anchor="e", fill=TEXT, font=self.f_small)
                y += 21
        else:
            c.create_text(18, 60, text="暂未读到官方上下文窗口记录", anchor="w", fill=AMBER, font=self.f_mid)
            c.create_text(18, 82, text="（需要客户端产生一次请求后才会写入）", anchor="w", fill=DIM, font=self.f_small)
            y = 108

        c.create_line(18, y + 4, W - 18, y + 4, fill="#26314a", width=1)

        # 2) 模型消耗与费用
        ty = y + 22
        c.create_text(18, ty, text="模型消耗与费用（估算，非官方账单）", anchor="w", fill=DIM, font=self.f_small)

        name = s.get("model") or (models[0]["name"] if models else "未识别到模型")
        cnt = next((m["count"] for m in models if m["name"] == name), None)
        c.create_oval(20, ty + 19, 26, ty + 25, fill=ACCENT, outline="")
        c.create_text(33, ty + 22, text=name, anchor="w", fill=TEXT, font=self.f_mid)
        if cnt:
            c.create_text(W - 18, ty + 22, text=f"记录 ×{cnt}", anchor="e", fill=DIM, font=self.f_small)

        cost = s.get("cost_est")
        if cost:
            c.create_text(18, ty + 46,
                          text=f"累计输入 ≈ {fmt(cost['input_tokens'])} tok · 输出 ≈ {fmt(cost['output_tokens'])} tok",
                          anchor="w", fill=DIM, font=self.f_small)
            c.create_text(18, ty + 70, text=f"≈ ¥{cost['cost']:.2f}", anchor="w", fill=GREEN,
                          font=tkfont.Font(family="Segoe UI", size=15, weight="bold"))
            c.create_text(W - 18, ty + 72, text="闲时单价估算", anchor="e", fill=DIM, font=self.f_small)
            c.create_text(18, ty + 94,
                          text=f"输入 ¥{cost['input_price']:g}/M · 输出 ¥{cost['output_price']:g}/M（pricing.json 可改）",
                          anchor="w", fill=DIM, font=self.f_small)
        else:
            c.create_text(18, ty + 46,
                          text=f"累计输入 ≈ {fmt(s.get('billed_input_tokens', 0))} tok · 输出 ≈ {fmt(s.get('model_out_tokens', 0))} tok",
                          anchor="w", fill=DIM, font=self.f_small)
            c.create_text(18, ty + 70, text="费用：pricing.json 未配置该模型单价", anchor="w", fill=AMBER, font=self.f_small)

        c.create_text(18, H_DETAIL - 20,
                      text="数据：本地 context_window_usage · 双击打开完整看板",
                      anchor="w", fill="#5b667c", font=self.f_small)

    # ---------- actions ----------
    def act(self, fn):
        self.no_drag = True
        try:
            fn()
        except Exception:
            pass

    def toggle_collapse(self):
        self.collapsed = not self.collapsed
        self._save_state()
        self.draw()

    def toggle_detail(self):
        self.detail = not self.detail
        self.collapsed = False
        self._save_state()
        self.draw()

    def cycle_limit(self):
        i = LIMITS.index(self.limit)
        self.limit = LIMITS[(i + 1) % len(LIMITS)]
        self._save_state()
        self.refresh()

    def next_session(self):
        n = len(self.data.get("sessions", [])) if self.data else 0
        if n:
            self.sess_idx = (self.sess_idx + 1) % n
            self.draw()

    def close(self):
        self._save_state()
        try:
            PID_FILE.unlink(missing_ok=True)
        except Exception:
            pass
        self.root.destroy()

    def open_dashboard(self):
        port = 8787
        ok = False
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=0.4):
                ok = True
        except OSError:
            ok = False
        if not ok:
            try:
                subprocess.Popen([sys.executable, str(HERE / "monitor.py"), "serve", "--port", str(port)],
                                 cwd=str(HERE), creationflags=0x08000000)
                time.sleep(0.8)
            except Exception:
                pass
        webbrowser.open(f"http://127.0.0.1:{port}/")

    # ---------- drag ----------
    def on_press(self, e):
        self.drag = (e.x_root, e.y_root, self.root.winfo_x(), self.root.winfo_y())

    def on_motion(self, e):
        if self.no_drag or not self.drag:
            return
        dx = e.x_root - self.drag[0]
        dy = e.y_root - self.drag[1]
        self.root.geometry(f"+{self.drag[2] + dx}+{self.drag[3] + dy}")

    def on_release(self, e):
        if not self.no_drag and self.drag:
            self._save_state()
        self.drag = None
        self.no_drag = False

    def run(self):
        self.root.mainloop()


if __name__ == "__main__":
    Widget().run()