#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Doubao Powertools 悬浮面板 —— Optic Frost（pywebview / WebView2 壳）

- 无边框、置顶、透明窗口；胶囊 340x52 与 4 标签小面板 440x620 原位形变
- 数据来自 monitor.collect()（本地 trajectory 与客户端上报的 context_window）与 pricing.json
- 只读本地文件；不联网、不改客户端
"""
from __future__ import annotations

import ctypes
import base64
import html as _html
import json
import math
import os
import random
import re
import socket
import subprocess
import sys
import threading
import time
import webbrowser
from ctypes import wintypes
from datetime import datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import monitor  # noqa: E402
import idb_reader  # noqa: E402
import history_index  # noqa: E402
import webview  # noqa: E402

STATE_FILE = HERE / "panel_state.json"
PID_FILE = HERE / "panel.pid"
PRICING_FILE = HERE / "pricing.json"
PANEL_HTML = HERE / "panel.html"
CTX_CACHE_FILE = HERE / "panel_ctx_cache.json"
CATALOG_CACHE_FILE = HERE / "panel_models_cache.json"
SHOW_FLAG = HERE / "panel_show.flag"
PET_SHOW_FLAG = HERE / "pet_show.flag"
TRAY_ICON = HERE / "assets" / "pet" / "dounai.ico"
CTX_CACHE_TTL = 2 * 3600  # 官方窗口快照缓存有效期（秒）
ALERTS_FILE = HERE / "panel_alerts.json"
EXPORT_DIR = HERE / "exports"

DEBUG_LOG = HERE / "panel_debug.log"


def _dbg(msg: str) -> None:
    if not os.environ.get("DOUNAI_DEBUG"):
        return
    try:
        with open(DEBUG_LOG, "a", encoding="utf-8") as f:
            f.write(f"{datetime.now().strftime('%H:%M:%S.%f')[:-3]} [{os.getpid()}] {msg}\n")
    except Exception:
        pass


TITLE = "Doubao Powertools"
PILL_W, PILL_H = 340, 52
PANEL_W, PANEL_H = 440, 620
PET_W, PET_H = 150, 200  # 桌宠形态（收起时；顶部留出上下文环 HUD）
PET_ASSETS = {
    "__PET_IDLE__": HERE / "assets" / "pet" / "pet_idle.png",
    "__PET_SLEEP__": HERE / "assets" / "pet" / "pet_sleep.png",
}
PET_RIG_FILE = HERE / "assets" / "pet" / "svg" / "pet_rig.svg"
PET_MASK_PNG = HERE / "assets" / "pet" / "pet_mask.png"

DEFAULT_STATE = {
    "x": None, "y": None,
    "mode": "pet",
    "theme": "light",
    "frost": "standard",
    "daily_budget": 20.0,
    "monthly_budget": 0.0,       # 0 = 关闭月预算提醒
    "quota_h5_budget": 0.0,      # 自设近 5 小时额度（¥），0 = 关闭双环
    "quota_week_budget": 0.0,    # 自设本周额度（¥），0 = 关闭双环
    "budget_notify": True,       # 预算 90%/100% 时发一次 Windows 通知
    "follow_doubao": True,
    "acrylic": True,
    "pinned_session": None,      # None = 自动跟随豆包工作当前会话
    "billing_mode": "auto",      # auto | standard | peak | custom | free
    "billing_multiplier": 1.0,   # billing_mode == custom 时生效
    "collapsed_form": "pet",     # 收起时的形态：pet（桌宠）| pill（胶囊）
    "pet_roam": True,            # 桌宠自由漫步
    "pet_click_through": False,  # 桌宠点击穿透锁定（Alt+Shift+W，展开面板自动解除）
    "pet_click_open": True,      # 单击桌宠是否展开信息面板（拖动始终不展开）
}

_WIN = sys.platform == "win32"
if _WIN:
    try:
        ctypes.windll.shcore.SetProcessDpiAwareness(1)
    except Exception:
        pass
    _user32 = ctypes.windll.user32
    _kernel32 = ctypes.windll.kernel32
    _user32.SetWindowRgn.argtypes = [wintypes.HWND, ctypes.c_void_p, wintypes.BOOL]
    _user32.SetWindowRgn.restype = ctypes.c_int
    _EnumWindowsProc = ctypes.WINFUNCTYPE(ctypes.c_bool, wintypes.HWND, wintypes.LPARAM)
    _kernel32.OpenProcess.restype = wintypes.HANDLE
    _kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    _kernel32.QueryFullProcessImageNameW.argtypes = [wintypes.HANDLE, wintypes.DWORD,
                                                     wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)]
    _kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    _pid_path_cache: dict[int, str] = {}

    def _proc_path(pid: int) -> str:
        if pid in _pid_path_cache:
            return _pid_path_cache[pid]
        path = ""
        try:
            h = _kernel32.OpenProcess(0x1000, False, pid)
            if h:
                buf = ctypes.create_unicode_buffer(1024)
                size = wintypes.DWORD(1024)
                if _kernel32.QueryFullProcessImageNameW(h, 0, buf, ctypes.byref(size)):
                    path = buf.value.lower()
                _kernel32.CloseHandle(h)
        except Exception:
            path = ""
        if len(_pid_path_cache) > 500:
            _pid_path_cache.clear()
        _pid_path_cache[pid] = path
        return path

    def doubao_work_visible() -> bool:
        """豆包工作主窗口可见且未最小化时返回 True；忽略 52x52 等悬浮辅助小窗。"""
        found = [False]

        def cb(hwnd, lparam):
            try:
                if not _user32.IsWindowVisible(hwnd):
                    return True
                if _user32.IsIconic(hwnd):
                    return True
                pid = wintypes.DWORD()
                _user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
                if not _proc_path(pid.value).endswith("doubaowork.exe"):
                    return True
                cls = ctypes.create_unicode_buffer(128)
                _user32.GetClassNameW(hwnd, cls, 128)
                if cls.value != "Chrome_WidgetWin_1":
                    return True
                rect = wintypes.RECT()
                _user32.GetWindowRect(hwnd, ctypes.byref(rect))
                w, h = rect.right - rect.left, rect.bottom - rect.top
                # 主窗口最小化后仍会有 52x52 的辅助悬浮窗可见，不能把它当成工作窗口
                if w < 400 or h < 300:
                    return True
                if _user32.GetWindowTextLengthW(hwnd) <= 0:
                    return True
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

    def _foreground_owner() -> str:
        """当前前台窗口归属：doubao=豆包工作，own=本工具自身（点桌宠/面板时），other=其他程序。"""
        try:
            hwnd = _user32.GetForegroundWindow()
            if not hwnd:
                return "other"
            pid = wintypes.DWORD()
            _user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
            if pid.value == os.getpid():
                return "own"
            if _proc_path(pid.value).endswith("doubaowork.exe"):
                return "doubao"
            return "other"
        except Exception:
            return "other"

    def _foreground_is_other_maximized(hwnd=None) -> bool:
        """前台是否是其他应用的最大化/全屏窗口（盖满所在显示器工作区）；普通小窗口不算。"""
        try:
            if hwnd is None:
                hwnd = _user32.GetForegroundWindow()
            if not hwnd:
                return False
            pid = wintypes.DWORD()
            _user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
            if pid.value == os.getpid():
                return False
            if _proc_path(pid.value).endswith("doubaowork.exe"):
                return False
            if not _user32.IsWindowVisible(hwnd) or _user32.IsIconic(hwnd):
                return False
            cls = ctypes.create_unicode_buffer(128)
            _user32.GetClassNameW(hwnd, cls, 128)
            if cls.value in ("Progman", "WorkerW", "Shell_TrayWnd", "Shell_SecondaryTrayWnd"):
                return False
            rc = wintypes.RECT()
            if not _user32.GetWindowRect(hwnd, ctypes.byref(rc)):
                return False

            class _MONITORINFO(ctypes.Structure):
                _fields_ = [
                    ("cbSize", wintypes.DWORD),
                    ("rcMonitor", wintypes.RECT),
                    ("rcWork", wintypes.RECT),
                    ("dwFlags", wintypes.DWORD),
                ]

            hmon = _user32.MonitorFromWindow(hwnd, 2)  # MONITOR_DEFAULTTONEAREST
            if not hmon:
                return False
            mi = _MONITORINFO()
            mi.cbSize = ctypes.sizeof(_MONITORINFO)
            if not _user32.GetMonitorInfoW(hmon, ctypes.byref(mi)):
                return False
            w = mi.rcWork
            # 最大化窗口会带几像素不可见边框外扩，所以用容差判断；必须盖满整个工作区（全屏窗口也满足）
            return (rc.left <= w.left + 1 and rc.top <= w.top + 1
                    and rc.right >= w.right - 1 and rc.bottom >= w.bottom - 1)
        except Exception:
            return False

    def _find_app_hwnd():
        """定位本进程真正的 WinForms 主窗口；任务栏代理窗口同名，不能按标题 FindWindow。"""
        try:
            my_pid = os.getpid()
            found = [0]

            def cb(hwnd, lparam):
                try:
                    pid = wintypes.DWORD()
                    _user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
                    if pid.value != my_pid:
                        return True
                    cls = ctypes.create_unicode_buffer(128)
                    _user32.GetClassNameW(hwnd, cls, 128)
                    if not cls.value.startswith("WindowsForms10."):
                        return True
                    n = _user32.GetWindowTextLengthW(hwnd)
                    if n < 2:
                        return True
                    buf = ctypes.create_unicode_buffer(n + 1)
                    _user32.GetWindowTextW(hwnd, buf, n + 1)
                    if buf.value != TITLE:
                        return True
                    found[0] = hwnd
                    return False
                except Exception:
                    pass
                return True

            _user32.EnumWindows(_EnumWindowsProc(cb), 0)
            return found[0]
        except Exception:
            return 0

else:
    def doubao_work_visible() -> bool:
        return True

    def _find_app_hwnd():
        return 0

    def _foreground_owner() -> str:
        return "doubao"

    def _foreground_is_other_maximized(hwnd=None) -> bool:
        return False


if _WIN:
    class _NOTIFYICONDATAW(ctypes.Structure):
        _fields_ = [
            ("cbSize", wintypes.DWORD),
            ("hWnd", wintypes.HWND),
            ("uID", wintypes.UINT),
            ("uFlags", wintypes.UINT),
            ("uCallbackMessage", wintypes.UINT),
            ("hIcon", wintypes.HANDLE),
            ("szTip", wintypes.WCHAR * 128),
            ("dwState", wintypes.DWORD),
            ("dwStateMask", wintypes.DWORD),
            ("szInfo", wintypes.WCHAR * 256),
            ("uVersion", wintypes.UINT),
            ("szInfoTitle", wintypes.WCHAR * 64),
            ("dwInfoFlags", wintypes.DWORD),
            ("guidItem", ctypes.c_byte * 16),
            ("hBalloonIcon", wintypes.HANDLE),
        ]

    _TRAY_WNDPROC = ctypes.WINFUNCTYPE(
        ctypes.c_ssize_t, wintypes.HWND, wintypes.UINT, ctypes.c_size_t, ctypes.c_ssize_t
    )
else:
    class _NOTIFYICONDATAW(ctypes.Structure):  # pragma: no cover - 占位，非 Windows 不调用
        _fields_ = []
    _TRAY_WNDPROC = None


# ============================================================
# 当前会话识别：豆包工作窗口标题 → 会话 ID
# ============================================================
_NEW_CHAT_NAMES = {"新对话", "新会话", "豆包工作", ""}


def get_doubao_chat_title():
    """返回豆包工作当前会话标题（窗口标题形如「会话名 - 豆包工作」）；找不到窗口时返回 None。"""
    if not _WIN:
        return None
    names: list[str] = []

    def cb(hwnd, lparam):
        try:
            if not _user32.IsWindowVisible(hwnd):
                return True
            cls = ctypes.create_unicode_buffer(128)
            _user32.GetClassNameW(hwnd, cls, 128)
            if not cls.value.startswith("Chrome_WidgetWin"):
                return True
            n = _user32.GetWindowTextLengthW(hwnd)
            if n <= 0:
                return True
            buf = ctypes.create_unicode_buffer(n + 1)
            _user32.GetWindowTextW(hwnd, buf, n + 1)
            t = buf.value
            suffix = " - 豆包工作"
            if t.endswith(suffix):
                pid = wintypes.DWORD()
                _user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
                path = _proc_path(pid.value) if pid.value else ""
                if not path or path.endswith("doubaowork.exe"):
                    names.append(t[:-len(suffix)].strip())
        except Exception:
            pass
        return True

    try:
        _user32.EnumWindows(_EnumWindowsProc(cb), 0)
    except Exception:
        return None
    if not names:
        return None
    for n in names:
        if n and n not in _NEW_CHAT_NAMES:
            return n
    return names[0]


_CONV_ID_RE = re.compile(rb'\x22\x0fconversation_id\x22\x11(\d{17})')


def _iter_conversation_names(val: bytes):
    """从 IndexedDB 会话记录里精确取出 (conversation_id, name)。
    V8 序列化：key 是 one-byte string（0x22+varint 长度），value 是 0x22（latin1）或 0x63（utf-16le），
    长度是字节数（不是字符数）。"""
    for m in _CONV_ID_RE.finditer(val):
        tail = val[m.end(): m.end() + 240]
        j = tail.find(b'\x22\x04name')
        if j < 0:
            continue
        pos = m.end() + j + 6
        if pos >= len(val):
            continue
        # 个别会话条目在 key 和值之间带 0x00 填充字节（客户端序列化差异）
        while pos < len(val) and val[pos] == 0x00:
            pos += 1
        if pos >= len(val):
            continue
        tag = val[pos]
        pos += 1
        try:
            n, pos = idb_reader._varint(val, pos)
        except Exception:
            continue
        raw = val[pos:pos + n]
        if tag == 0x22:
            name = raw.decode('latin1', 'ignore')
        elif tag == 0x63:
            name = raw.decode('utf-16-le', 'ignore')
        else:
            continue
        yield m.group(1).decode(), name


def resolve_conversation_id(title: str):
    """在聊天 IndexedDB 里按会话标题精确匹配 conversation_id（只读扫描，~0.2s）；找不到返回 None。"""
    if not title:
        return None
    try:
        import idb_reader  # noqa: F401  (module-level import for _iter_conversation_names)
        idb = monitor.CHAT_IDB_DIR
        if not idb.is_dir():
            return None
        files = sorted((p for p in idb.glob("*") if p.is_file() and not p.name.startswith("LOCK")),
                       key=lambda p: p.stat().st_mtime, reverse=True)
        for p in files:
            try:
                if p.suffix == ".ldb":
                    it = idb_reader._iter_ldb(p)
                elif p.suffix == ".log":
                    it = idb_reader._iter_log(p)
                else:
                    continue
                for _seq, val in it:
                    if b"conversation_id" not in val:
                        continue
                    try:
                        for cid, name in _iter_conversation_names(val):
                            if name == title:
                                return cid
                    except Exception:
                        continue
            except Exception:
                continue
    except Exception:
        pass
    return None


# ============================================================
# 状态文件
# ============================================================
def load_state() -> dict:
    st = dict(DEFAULT_STATE)
    try:
        raw = json.loads(STATE_FILE.read_text(encoding="utf-8"))
        if isinstance(raw, dict):
            st.update({k: v for k, v in raw.items() if k in DEFAULT_STATE})
    except Exception:
        pass
    return st


def save_state(st: dict) -> None:
    try:
        clean = {k: st.get(k) for k in DEFAULT_STATE}
        STATE_FILE.write_text(json.dumps(clean, ensure_ascii=False, indent=2), encoding="utf-8")
    except Exception:
        pass


def _mode_size(mode: str) -> tuple[int, int]:
    if mode == "panel":
        return PANEL_W, PANEL_H
    if mode == "pet":
        return PET_W, PET_H
    return PILL_W, PILL_H


_PET_MASK_CACHE: dict = {}


def _pet_mask_grid() -> list[list[bool]]:
    """150x200 逻辑坐标下桌宠角色（SVG 骨架 alpha 剪影）的命中掩码，外扩 2px 保留抗锯齿边缘。
    用于 SetWindowRgn：透明像素不挡桌面点击，实现像素级命中（参考 hachimi-pet）。"""
    if "grid" in _PET_MASK_CACHE:
        return _PET_MASK_CACHE["grid"]
    W, H = PET_W, PET_H
    grid = [[False] * W for _ in range(H)]
    # 与 panel.html 布局对应：.pet-figure 120x138 底部对齐（stage padding-bottom 2px）；
    # .pet-svg height:128px bottom:7px 水平居中（left:50% + translateX(-50%)），宽高比 1:2 → 64x128。
    sprite_h = 128.0
    sprite_top = H - 2 - 7 - sprite_h  # 63
    cx = W / 2.0
    sources: list[Path] = []
    if PET_MASK_PNG.exists():
        sources = [PET_MASK_PNG]
    else:
        sources = [PET_ASSETS[k] for k in ("__PET_IDLE__", "__PET_SLEEP__") if PET_ASSETS.get(k, None) and PET_ASSETS[k].exists()]
    for path in sources:
        try:
            from PIL import Image
            with Image.open(path) as im0:
                iw, ih = im0.size
            rw = max(1, int(round(sprite_h * iw / float(ih))))
            rh = int(round(sprite_h))
            x0 = int(round(cx - rw / 2.0))
            im = Image.open(path).convert("RGBA").resize((rw, rh), Image.BILINEAR)
            px = im.load()
            for yy in range(rh):
                gy = int(round(sprite_top)) + yy
                if gy < 0 or gy >= H:
                    continue
                row = grid[gy]
                for xx in range(rw):
                    gx = x0 + xx
                    if 0 <= gx < W and px[xx, yy][3] > 18:
                        row[gx] = True
        except Exception:
            pass
    # Pillow 不可用/解码失败时的椭圆兜底
    if not any(any(r) for r in grid):
        for yy in range(H):
            for xx in range(W):
                if ((xx - 75.0) / 38.0) ** 2 + ((yy - 128.0) / 68.0) ** 2 <= 1.0:
                    grid[yy][xx] = True
    # 向外膨胀 2px
    out = [[False] * W for _ in range(H)]
    for yy in range(H):
        for xx in range(W):
            if grid[yy][xx]:
                for dy in range(-2, 3):
                    ny = yy + dy
                    if ny < 0 or ny >= H:
                        continue
                    orow = out[ny]
                    for dx in range(-2, 3):
                        nx = xx + dx
                        if 0 <= nx < W:
                            orow[nx] = True
    _PET_MASK_CACHE["grid"] = out
    return out


def _pet_region_runs(hover: bool) -> list[tuple]:
    """把角色掩码 + HUD 命中区转成矩形 run 列表（逻辑坐标）。
    常态：角色轮廓 + 顶部百分比徽章；悬停：额外放开顶部整条以容纳气泡并和角色连通。"""
    key = "runs_hover" if hover else "runs"
    if key in _PET_MASK_CACHE:
        return _PET_MASK_CACHE[key]
    W, H = PET_W, PET_H
    grid = [row[:] for row in _pet_mask_grid()]

    def mark_rect(x0, y0, x1, y1):
        for y in range(max(0, y0), min(H, y1)):
            row = grid[y]
            for x in range(max(0, x0), min(W, x1)):
                row[x] = True

    if hover:
        mark_rect(0, 0, W, 66)        # 气泡 + 徽章整条，并桥接角色顶部
    else:
        mark_rect(43, 0, 107, 37)     # 顶部 58x30 百分比徽章（居中）的命中区
    runs = []
    for y, row in enumerate(grid):
        x = 0
        while x < W:
            if row[x]:
                x0 = x
                while x < W and row[x]:
                    x += 1
                runs.append((x0, y, x, y + 1))
            else:
                x += 1
    _PET_MASK_CACHE[key] = runs
    return runs


def load_panel_html() -> str:
    """读取 panel.html，内联桌宠 SVG 骨架（WebView2 加载 HTML 字符串时无法解析相对文件路径）。"""
    html = PANEL_HTML.read_text(encoding="utf-8")
    try:
        rig = PET_RIG_FILE.read_text(encoding="utf-8")
        # 去掉 xml 声明，保留 <svg> 开始的骨架
        rig = rig[rig.find("<svg"):].strip()
        html = html.replace("__PET_SVG__", rig)
    except Exception:
        html = html.replace("__PET_SVG__", "")
    return html


def load_pricing() -> dict:
    try:
        p = json.loads(PRICING_FILE.read_text(encoding="utf-8"))
        if isinstance(p, dict):
            return p
    except Exception:
        pass
    return {"currency": "CNY", "models": {}}


_CATALOG_MEMO: dict = {"mtime": None, "ts": None, "catalog": [], "source": "none"}


def load_model_catalog() -> dict:
    """读取豆包客户端缓存的模型目录（名称 / 倍率 / 上下文窗口），并做磁盘快照兜底。
    Preferences 没变时直接用内存缓存，避免每 5 秒轮询都重复解析和写盘。"""
    try:
        mtime = idb_reader.DEFAULT_PREFS_FILE.stat().st_mtime_ns
    except Exception:
        mtime = None
    if mtime and mtime == _CATALOG_MEMO.get("mtime") and _CATALOG_MEMO.get("catalog"):
        return {"catalog": _CATALOG_MEMO["catalog"], "ts": _CATALOG_MEMO.get("ts"),
                "source": _CATALOG_MEMO.get("source", "live")}
    catalog: list[dict] = []
    try:
        catalog = idb_reader.scan_model_catalog()
    except Exception:
        catalog = []
    now = time.time()
    if catalog:
        changed = catalog != _CATALOG_MEMO.get("catalog")
        _CATALOG_MEMO.update({"mtime": mtime, "ts": now, "catalog": catalog, "source": "live"})
        if changed:
            try:
                CATALOG_CACHE_FILE.write_text(
                    json.dumps({"ts": now, "catalog": catalog}, ensure_ascii=False, indent=2),
                    encoding="utf-8",
                )
            except Exception:
                pass
        return {"catalog": catalog, "ts": now, "source": "live"}
    try:
        raw = json.loads(CATALOG_CACHE_FILE.read_text(encoding="utf-8"))
        if isinstance(raw, dict) and isinstance(raw.get("catalog"), list) and raw["catalog"]:
            _CATALOG_MEMO.update({"mtime": mtime, "ts": raw.get("ts"), "catalog": raw["catalog"], "source": "cache"})
            return {"catalog": raw["catalog"], "ts": raw.get("ts"), "source": "cache"}
    except Exception:
        pass
    return {"catalog": [], "ts": None, "source": "none"}


def _ensure_tray_icon() -> Path | None:
    """把桌宠头部裁成方形 .ico 供 Windows 系统托盘使用；Pillow 不可用时返回 None。"""
    src = PET_ASSETS.get("__PET_IDLE__", HERE / "assets" / "pet" / "pet_idle.png")
    ico = TRAY_ICON
    try:
        if ico.exists() and (not src.exists() or ico.stat().st_mtime >= src.stat().st_mtime):
            return ico
        from PIL import Image
        with Image.open(src) as im0:
            im = im0.convert("RGBA")
        bbox = im.getbbox()
        if bbox:
            x0, y0, x1, y1 = bbox
            # 托盘图标很小，截头像（角色上部 58%）更醒目
            ch = max(1, int(round((y1 - y0) * 0.58)))
            im = im.crop((x0, y0, x1, y0 + ch))
        w, h = im.size
        side = max(w, h)
        pad = max(2, int(round(side * 0.08)))
        canvas = Image.new("RGBA", (side + pad * 2, side + pad * 2), (0, 0, 0, 0))
        canvas.paste(im, ((canvas.width - w) // 2, (canvas.height - h) // 2), im)
        canvas = canvas.resize((256, 256), Image.LANCZOS)
        ico.parent.mkdir(parents=True, exist_ok=True)
        canvas.save(ico, format="ICO", sizes=[(16, 16), (20, 20), (24, 24), (32, 32),
                                              (40, 40), (48, 48), (64, 64), (128, 128), (256, 256)])
        return ico if ico.exists() else None
    except Exception:
        return None


# ============================================================
# 数据组装
# ============================================================
def read_turns(traj: Path, limit: int = 60) -> list[dict]:
    """从 trajectory.jsonl 拆出逐轮记录（assistant 为轮次边界）。
    trajectory 无逐轮时间戳，输入 token = 该轮开始前累计的上下文估算。"""
    runs: list[dict] = []
    cum = 0
    seq = 0
    for line in monitor._read_text(traj).splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except Exception:
            continue
        role = msg.get("role", "?")
        content = msg.get("content")
        tcalls = msg.get("tool_calls") or []
        msg_tokens = monitor.est_tokens(content) if content else 0
        call_tokens = 0
        tool_counter: dict[str, int] = {}
        names: list[str] = []
        for tc in tcalls:
            fn = (tc or {}).get("function") or {}
            name = fn.get("name", "?")
            names.append(name)
            tool_counter[name] = tool_counter.get(name, 0) + 1
            args = fn.get("arguments")
            a_txt = args if isinstance(args, str) else json.dumps(args or {}, ensure_ascii=False)
            call_tokens += monitor.est_tokens(a_txt)
        total = msg_tokens + call_tokens
        if role == "assistant":
            seq += 1
            flags: list[str] = []
            if runs and runs[-1]["inTok"] > 1000 and cum < runs[-1]["inTok"] * 0.6:
                flags.append("compress")
            summary = monitor._preview(content if isinstance(content, str) else "", 84)
            if not summary:
                summary = ("调用工具 " + "、".join(names)) if names else "（空回复）"
            runs.append({
                "seq": seq,
                "inTok": cum,
                "outTok": total,
                "tools": len(names),
                "toolList": [[k, v] for k, v in tool_counter.items()],
                "summary": summary,
                "flags": flags,
            })
        cum += total
    return runs[-limit:]


def _load_ctx_cache() -> dict:
    try:
        raw = json.loads(CTX_CACHE_FILE.read_text(encoding="utf-8"))
        return raw if isinstance(raw, dict) else {}
    except Exception:
        return {}


def _save_ctx_cache(cache: dict) -> None:
    try:
        CTX_CACHE_FILE.write_text(json.dumps(cache, ensure_ascii=False, indent=2), encoding="utf-8")
    except Exception:
        pass


def build_payload(runtime: dict) -> dict:
    data = monitor.collect(monitor.DEFAULT_SESSIONS_DIR, 300000)
    sessions = sorted(data.get("sessions") or [], key=lambda s: s.get("last_active") or "", reverse=True)
    official = data.get("official") or {}
    cw = official.get("context_window") or {}
    pricing = data.get("pricing") or load_pricing()
    model = (official.get("models") or [{}])[0].get("name") if official.get("models") else None

    # 客户端的 IndexedDB（LevelDB）是异步落盘的，偶发读不到 context_window / 模型名。
    # 读到就写快照缓存；读不到时回退到 2 小时内的快照，再不然用会话字段 / 价目表唯一模型兜底。
    cache = _load_ctx_cache()
    now_ts = time.time()
    dirty = False
    if cw:
        cache["context_window"] = cw
        cache["cw_ts"] = now_ts
        dirty = True
    if model:
        cache["model"] = model
        dirty = True
    if dirty:
        _save_ctx_cache(cache)

    cached = False
    if not cw and cache.get("context_window") and now_ts - float(cache.get("cw_ts") or 0) <= CTX_CACHE_TTL:
        cw = cache["context_window"]
        cached = True
    if not model:
        model = cache.get("model") or next((s.get("model") for s in sessions if s.get("model")), None)
        if not model:
            names = list((pricing.get("models") or {}).keys())
            if len(names) == 1:
                model = names[0]
    # 自动识别到的新模型如果还没进价目表，按定价基准（DeepSeek V4.1 Flash 挂牌价）给一份可编辑占位行，
    # 再乘该模型在豆包目录里的倍率；避免切到其它模型后估算金额变成 ¥0
    if model:
        pmodels = pricing.setdefault("models", {})
        if model not in pmodels:
            base = next((v for k, v in pmodels.items() if k != "*" and isinstance(v, dict)
                         and (float(v.get("input") or 0) > 0 or float(v.get("output") or 0) > 0)), None)
            base = dict(base or {"input": 1.0, "output": 4.0, "cache_input": 0.02, "peak_multiplier": 2})
            base["estimated_base"] = True
            pmodels[model] = base

    # 豆包客户端 Preferences 缓存里的模型目录：自动匹配当前模型 → 倍率 / 上下文窗口
    cat_info = load_model_catalog()
    catalog = cat_info["catalog"]
    model_match = idb_reader.match_model_catalog(model, catalog) if model else None
    active_key = model_match.get("key") if model_match else None
    model_catalog = []
    for c in catalog:
        item = dict(c)
        item["active"] = bool(active_key and c.get("key") == active_key)
        model_catalog.append(item)

    # ---- 当前会话：固定会话 → 豆包窗口标题 → 最近活跃 ----
    pinned = runtime.get("pinned_session") or None
    chat_title = None if pinned else get_doubao_chat_title()
    active = {"source": "latest", "session": None, "title": None, "is_new": False}
    target = None
    by_id = {s["session"]: s for s in sessions}

    if pinned and pinned in by_id:
        target = by_id[pinned]
        active.update(source="pinned", session=pinned)
    elif chat_title is not None:
        if chat_title in _NEW_CHAT_NAMES:
            active.update(source="new_chat", is_new=True, title=chat_title or "新对话")
        else:
            tmap = cache.get("title_map") if (isinstance(cache.get("title_map"), dict) and cache.get("title_map_v") == 2) else {}
            entry = tmap.get(chat_title)
            cid = entry.get("cid") if isinstance(entry, dict) else None
            need_scan = (not isinstance(entry, dict)) or (cid is None and now_ts - float(entry.get("ts") or 0) > 8)
            if need_scan:
                cid = resolve_conversation_id(chat_title)
                tmap[chat_title] = {"cid": cid, "ts": now_ts}
                cache["title_map"] = tmap
                cache["title_map_v"] = 2
                _save_ctx_cache(cache)
            if cid:
                target = by_id.get(cid)
                active.update(source="window", session=cid, title=chat_title)
                if target is None:
                    active["is_new"] = True  # 对话存在但还没产生本地会话数据
            else:
                active.update(source="latest", title=chat_title)
    if target is None and not active["is_new"] and sessions:
        target = sessions[0]
        active.update(source="latest", session=target["session"])

    # ---- Phase 2：本地聚合索引（水位线增量解析 trajectory）与燃烧率 ----
    trend = history_index.update_index(sessions, model)
    trend["burn"] = history_index.burn_rate(active.get("session"))
    trend["speed"] = history_index.recent_speed(active.get("session"))

    session_payload = None
    turns: list[dict] = []
    if target is not None:
        s = target
        # 官方 context_window 来自客户端最新一次上报，只对「跟随窗口 / 最近活跃」有效；
        # 手动固定到别的历史会话时改用该会话自己的本地估算。
        use_cw = cw if active["source"] != "pinned" or s["session"] == sessions[0]["session"] else None
        if use_cw:
            def g(k: str) -> int:
                try:
                    return int(use_cw.get(k) or 0)
                except Exception:
                    return 0
            segments = [
                {"key": "system", "name": "系统指令", "tokens": g("system_prompt")},
                {"key": "tools", "name": "工具定义", "tokens": g("tools")},
                {"key": "skills", "name": "技能", "tokens": g("skills")},
                {"key": "history", "name": "对话历史", "tokens": g("messages")},
            ]
            used = int(use_cw.get("used") or sum(x["tokens"] for x in segments))
            total = int(use_cw.get("total_window_size") or 0)
            pct = round(100.0 * used / total, 1) if total else None
            ctx = {"segments": segments, "used": used, "total": total, "pct": pct,
                   "source": "official", "cached": cached}
        else:
            used = int(s.get("context_tokens") or 0)
            total = int(s.get("context_limit") or 0)
            ctx = {
                "segments": [{"key": "est", "name": "本地估算", "tokens": used}],
                "used": used, "total": total, "pct": s.get("context_pct"), "source": "estimate",
            }
        turns = read_turns(Path(s["traj_path"]))
        session_payload = {
            "session": s["session"],
            "agent": s["agent"],
            "last_active": s.get("last_active"),
            "turns": s.get("assistant_turns", 0),
            "tool_calls": s.get("tool_calls", 0),
            "out_tokens": s.get("model_out_tokens", 0),
            "billed_input_tokens": s.get("billed_input_tokens", 0),
            "context": ctx,
            "tool_stats": s.get("tool_stats", [])[:8],
        }

    # 反向标题表：title_map 是 标题 → {cid, ts}，这里翻成 cid → 标题，供会话列表展示
    rev_titles: dict[str, str] = {}
    tmap_all = cache.get("title_map") if (isinstance(cache.get("title_map"), dict) and cache.get("title_map_v") == 2) else {}
    for tname, ent in (tmap_all or {}).items():
        if isinstance(ent, dict) and ent.get("cid"):
            rev_titles[ent["cid"]] = tname

    return {
        "generated_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "model": model,
        "model_match": model_match,
        "model_catalog": model_catalog,
        "model_catalog_ts": cat_info.get("ts"),
        "model_catalog_source": cat_info.get("source"),
        "session": session_payload,
        "turns": turns,
        "active": active,
        "pricing": pricing,
        "pricing_file": str(PRICING_FILE),
        "settings": runtime,
        "totals": data.get("totals") or {},
        "trend": trend,
        "sessions": [
            {"session": x["session"], "agent": x["agent"], "last_active": x.get("last_active"),
             "turns": x.get("assistant_turns", 0), "out_tokens": x.get("model_out_tokens", 0),
             "context_pct": x.get("context_pct"),
             "title": rev_titles.get(x["session"]) or (active.get("title") if target is not None and x["session"] == target["session"] else None),
             "active": bool(target is not None and x["session"] == target["session"])}
            for x in sessions
        ],
    }


def _port_open(port: int) -> bool:
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=0.4):
            return True
    except OSError:
        return False


def _existing_instance_pid() -> int:
    """检查 panel.pid 指向的常驻实例是否还活着；用来避免重复启动，并让再次启动变成唤起面板。"""
    try:
        pid = int(PID_FILE.read_text(encoding="utf-8").strip())
    except Exception:
        return 0
    if pid <= 0 or pid == os.getpid():
        return 0
    if _WIN:
        try:
            _kernel32.GetExitCodeProcess.argtypes = [wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD)]
            _kernel32.GetExitCodeProcess.restype = wintypes.BOOL
        except Exception:
            pass
        h = _kernel32.OpenProcess(0x1000, False, pid)
        if not h:
            return 0
        try:
            code = wintypes.DWORD()
            if _kernel32.GetExitCodeProcess(h, ctypes.byref(code)) and code.value == 259:  # STILL_ACTIVE
                return pid
            return 0
        except Exception:
            return 0
        finally:
            _kernel32.CloseHandle(h)
    try:
        os.kill(pid, 0)
        return pid
    except Exception:
        return 0


# ============================================================
# 预算提醒（Windows Toast）与历史导出
# ============================================================
def _load_alerts() -> dict:
    try:
        raw = json.loads(ALERTS_FILE.read_text(encoding="utf-8"))
        return raw if isinstance(raw, dict) else {}
    except Exception:
        return {}


def _toast(title: str, msg: str) -> None:
    """通过隐藏 PowerShell 调 WinRT ToastNotificationManager 发系统通知；失败静默。"""
    if not _WIN:
        return
    try:
        t = _html.escape(title, quote=True)
        m = _html.escape(msg, quote=True)
        xml = ('<toast><visual><binding template="ToastGeneric">'
               f'<text>{t}</text><text>{m}</text></binding></visual></toast>')
        script = (
            "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null\n"
            "[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] > $null\n"
            "$xml = New-Object Windows.Data.Xml.Dom.XmlDocument\n"
            f"$xml.LoadXml('{xml}')\n"
            "$toast = [Windows.UI.Notifications.ToastNotification]::new($xml)\n"
            "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('Doubao Powertools').Show($toast)\n"
        )
        enc = base64.b64encode(script.encode("utf-16-le")).decode("ascii")
        subprocess.Popen(["powershell.exe", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden",
                          "-EncodedCommand", enc],
                         creationflags=0x08000000, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except Exception:
        pass


def notify_budget(level: str, spent: float, budget: float) -> bool:
    """按「天 + 级别」去重，每个阈值每天只提醒一次；返回是否真的发出了通知。"""
    if level not in ("alert", "over"):
        return False
    if not _APP or not _APP.state.get("budget_notify", True):
        return False
    try:
        spent = float(spent)
        budget = float(budget)
    except Exception:
        return False
    if budget <= 0:
        return False
    day = datetime.now().strftime("%Y-%m-%d")
    key = f"{day}:{level}"
    alerts = {k: v for k, v in _load_alerts().items() if k.startswith(day + ":")}
    if alerts.get(key):
        return False
    alerts[key] = time.time()
    try:
        ALERTS_FILE.write_text(json.dumps(alerts, ensure_ascii=False, indent=2), encoding="utf-8")
    except Exception:
        return False
    pct = int(round(100.0 * spent / budget))
    if level == "over":
        _toast("Doubao Powertools · 预算已超", f"今日估算 ¥{spent:.2f}，已超过日预算 ¥{budget:.2f}（{pct}%）")
    else:
        _toast("Doubao Powertools · 预算预警", f"今日估算 ¥{spent:.2f}，已达日预算 ¥{budget:.2f} 的 {pct}%")
    return True


# ============================================================
# JS API
# 注意：Api 实例不能持有 PanelApp / Window 的引用属性，否则 pywebview 递归
# 内省 js_api 属性时会陷入 maximum recursion depth exceeded。
# ============================================================
_APP: "PanelApp | None" = None


class Api:
    def get_data(self):
        try:
            payload = build_payload(_APP.runtime_state() if _APP else {})
            if _APP:
                _APP.update_tray_summary(payload)
            return payload
        except Exception:
            import traceback
            try:
                (HERE / "panel.log").write_text(traceback.format_exc(), encoding="utf-8")
            except Exception:
                pass
            raise

    def set_mode(self, mode: str):
        if _APP:
            _APP.set_mode(mode)
        return True

    def pet_hover(self, on: bool):
        if _APP:
            _APP.set_pet_hover(on)
        return True

    def pet_drag_start(self):
        if _APP:
            _APP.pet_drag_start()
        return True

    def pet_drag_end(self):
        if _APP:
            _APP.pet_drag_end()
        return True

    def save_pricing(self, models: dict):
        pricing = load_pricing()
        cur = pricing.get("models") or {}
        clean = {}
        for name, m in (models or {}).items():
            if not isinstance(m, dict):
                continue
            base = dict(cur.get(name) or {})
            for k in ("input", "output", "cache_input", "peak_multiplier"):
                if k in m:
                    try:
                        base[k] = max(0.0, float(m[k]))
                    except Exception:
                        pass
            clean[str(name)] = base
        pricing["models"] = clean
        PRICING_FILE.write_text(json.dumps(pricing, ensure_ascii=False, indent=2), encoding="utf-8")
        return {"ok": True, "pricing": pricing}

    def save_settings(self, patch: dict):
        if _APP:
            _APP.save_settings(patch or {})
            return _APP.runtime_state()
        return {}

    def export_text(self, name: str, content: str):
        """把前端生成的 CSV / JSON 导出到 exports/ 目录，返回保存路径。"""
        try:
            safe = re.sub(r"[^A-Za-z0-9._-]", "_", str(name or "export.txt"))[:90] or "export.txt"
            EXPORT_DIR.mkdir(parents=True, exist_ok=True)
            p = EXPORT_DIR / safe
            enc = "utf-8-sig" if safe.lower().endswith(".csv") else "utf-8"
            p.write_text(str(content or ""), encoding=enc)
            return {"ok": True, "path": str(p)}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def notify_budget(self, level: str, spent: float, budget: float):
        return notify_budget(level, spent, budget)

    def open_dashboard(self):
        port = 8787
        if not _port_open(port):
            if getattr(sys, "frozen", False):
                cmd = [sys.executable, "--monitor-serve", "serve", "--port", str(port)]
            else:
                cmd = [sys.executable, str(HERE / "monitor.py"), "serve", "--port", str(port)]
            subprocess.Popen(cmd, cwd=str(HERE), creationflags=0x08000000, close_fds=True)
            time.sleep(0.8)
        webbrowser.open(f"http://127.0.0.1:{port}/")
        return f"http://127.0.0.1:{port}/"

    def close_app(self):
        if _APP:
            _APP.hide_to_tray()
        return True

    def quit_app(self):
        if _APP:
            _APP.quit()
        return True

    def show_panel(self, mode: str = "panel"):
        if _APP:
            _APP.show_window(mode)
        return True


# ============================================================
# 主窗口
# ============================================================
class PanelApp:
    def __init__(self):
        global _APP
        _APP = self
        self.state = load_state()
        self.window: webview.Window | None = None
        self._mode = self.state.get("mode") if self.state.get("mode") in ("pill", "panel", "pet") else "pet"
        self._start_hidden = "--autostart" in sys.argv
        self._enabled = True
        self._hidden = bool(self._start_hidden)
        self._quit = False
        self._lock = threading.Lock()
        self._region_lock = threading.Lock()
        self._tweening = False
        self._mode_epoch = 0
        self._pet_hover = False
        self._dragging = False
        self._manual_hidden = False
        self._manual_hold = False
        self._show_grace_until = 0.0
        self._loaded = False
        self._tray_tip = "dounai · 点击打开面板"
        self._tray_tip_sent = None
        self._tray_hwnd = None
        self._tray_proc = None
        self._tray_hicon = None
        self._tray_thread_id = 0
        self._tray_ok = False
        self._taskbar_created_msg = 0
        self._last_hide_balloon = 0.0

        sw = _user32.GetSystemMetrics(0) if _WIN else 1920
        sh = _user32.GetSystemMetrics(1) if _WIN else 1080
        w, h = _mode_size(self._mode)
        if self.state.get("x") is None:
            self.state["x"] = sw - w - 24
        if self.state.get("y") is None:
            self.state["y"] = max(16, sh - h - 90) if self._mode == "pet" else 16
        self.state["x"] = max(0, min(int(self.state["x"]), max(0, sw - 120)))
        self.state["y"] = max(0, min(int(self.state["y"]), max(0, sh - 80)))

    # ---- runtime state passed to the UI ----
    def runtime_state(self) -> dict:
        st = dict(self.state)
        st["mode"] = self._mode
        return st

    def save_settings(self, patch: dict):
        for k in ("theme", "frost", "daily_budget", "monthly_budget",
                  "quota_h5_budget", "quota_week_budget", "budget_notify",
                  "follow_doubao", "acrylic", "pinned_session", "billing_mode", "billing_multiplier",
                  "collapsed_form", "pet_roam", "pet_click_through", "pet_click_open"):
            if k in patch:
                self.state[k] = patch[k]
        if self.state.get("collapsed_form") not in ("pill", "pet"):
            self.state["collapsed_form"] = "pet"
        self.state["pet_roam"] = bool(self.state.get("pet_roam", True))
        self.state["pet_click_through"] = bool(self.state.get("pet_click_through", False))
        self.state["pet_click_open"] = bool(self.state.get("pet_click_open", True))
        for k in ("daily_budget", "monthly_budget", "quota_h5_budget", "quota_week_budget"):
            try:
                self.state[k] = max(0.0, float(self.state.get(k) or 0))
            except Exception:
                self.state[k] = 0.0
        self.state["budget_notify"] = bool(self.state.get("budget_notify", True))
        if self.state.get("pinned_session") in ("auto", "", "none"):
            self.state["pinned_session"] = None
        if self.state.get("billing_mode") not in ("auto", "standard", "peak", "custom", "free"):
            self.state["billing_mode"] = "auto"
        try:
            self.state["billing_multiplier"] = max(0.0, float(self.state.get("billing_multiplier") or 1.0))
        except Exception:
            self.state["billing_multiplier"] = 1.0
        if "follow_doubao" in patch and not patch["follow_doubao"] and self._hidden:
            try:
                self.window.show()
                self._hidden = False
            except Exception:
                pass
        if "pet_click_through" in patch:
            self._apply_click_through(bool(self.state["pet_click_through"]) and self._mode == "pet")
        save_state(self.state)

    # ---- geometry ----
    def _tween(self, target_mode: str, origin_mode: str | None = None, epoch: int | None = None):
        with self._lock:
            w = self.window
            if w is None:
                if epoch is None or self._mode_epoch == epoch:
                    self._tweening = False
                return
            tw, th = _mode_size(target_mode)
            try:
                sw = _user32.GetSystemMetrics(0) if _WIN else 1920
                sh = _user32.GetSystemMetrics(1) if _WIN else 1080
                w0, h0 = w.width, w.height
                x0, y0 = w.x, w.y
                # 桌宠与面板之间按右下角锚定（桌宠贴着桌面角落，面板向上展开）；胶囊沿用右上角锚定
                use_bottom = target_mode == "pet" or origin_mode == "pet"
                rx = x0 + w0
                anchor_y = (y0 + h0) if use_bottom else y0
                if target_mode == "pet":
                    self._apply_acrylic(False)
                    self._apply_dwm_glass(True)
                # 桌宠参与形变时先撤掉旧 region，避免缩小时被旧裁剪框切掉；最后一帧再按目标形态重建
                if target_mode == "pet" or origin_mode == "pet":
                    try:
                        hwnd = _find_app_hwnd()
                        if hwnd:
                            _user32.SetWindowRgn(hwnd, None, True)
                    except Exception:
                        pass
                steps, dur = 16, 0.22
                for i in range(1, steps + 1):
                    t = i / steps
                    e = 1 - (1 - t) ** 3
                    nw = int(round(w0 + (tw - w0) * e))
                    nh = int(round(h0 + (th - h0) * e))
                    nx = max(0, min(rx - nw, max(0, sw - nw)))
                    ny = anchor_y - nh if use_bottom else anchor_y
                    ny = max(0, min(ny, max(0, sh - nh)))
                    w.resize(nw, nh)
                    w.move(nx, ny)
                    if (target_mode != "pet" and origin_mode != "pet") or i == steps:
                        self._apply_region(nw, nh, target_mode, force=(i == steps))
                    time.sleep(dur / steps)
                if target_mode == "pet":
                    if self.state.get("pet_click_through"):
                        self._apply_click_through(True)
                elif origin_mode == "pet":
                    self._apply_dwm_glass(False)
                if target_mode != "pet":
                    if self.state.get("acrylic", True):
                        self._apply_acrylic(True)
                self.state["x"], self.state["y"] = w.x, w.y
                self.state["mode"] = target_mode
                save_state(self.state)
                self._apply_tool_window()
            except Exception:
                try:
                    w.resize(tw, th)
                except Exception:
                    pass
            finally:
                if epoch is None or self._mode_epoch == epoch:
                    self._tweening = False
                    if self._mode == "pet":
                        # 等 WinForms 完成最终尺寸落盘后再按 150x200 重建一次区域，
                        # 防止形变期间并发触发的 hover 事件用中间尺寸的 region 把头顶裁掉。
                        threading.Timer(0.18, self._reapply_pet_region, args=(epoch,)).start()

    def _push_mode_to_ui(self, mode: str):
        """托盘菜单/热键切换形态时立刻通知前端，避免 5 秒轮询窗口内形态与尺寸不一致。"""
        try:
            if self.window is not None and mode in ("pill", "panel", "pet"):
                self.window.evaluate_js(f"if (typeof setMode === 'function') setMode('{mode}')")
        except Exception:
            pass

    def set_pet_hover(self, on: bool):
        """桌宠悬停时放开顶部命中区（气泡/圆环），让鼠标可以从角色移到气泡不掉出窗口。"""
        on = bool(on)
        if on == self._pet_hover:
            return
        self._pet_hover = on
        # 形变未结束时不要用中间窗口尺寸重算 region；最终帧会按最新 hover 状态重建
        if self._mode == "pet" and not self._tweening:
            self._apply_region()

    def _reapply_pet_region(self, epoch: int | None = None):
        if self._quit or self._mode != "pet" or self._tweening:
            return
        if epoch is not None and self._mode_epoch != epoch:
            return
        try:
            hwnd = _find_app_hwnd()
            if not hwnd:
                return
            r = wintypes.RECT()
            _user32.GetWindowRect(hwnd, ctypes.byref(r))
            w, h = r.right - r.left, r.bottom - r.top
            if abs(w - PET_W) <= 3 and abs(h - PET_H) <= 3:
                self._apply_region(w, h, "pet")
        except Exception:
            pass

    def pet_drag_start(self):
        """用户开始拖动桌宠：暂停漫步，避免和拖拽抢窗口位置。"""
        self._dragging = True

    def pet_drag_end(self):
        """拖动结束：把新的窗口坐标写回 panel_state.json，下次启动保持在拖到的位置。"""
        self._dragging = False
        try:
            if self.window is not None and self._mode == "pet":
                self.state["x"], self.state["y"] = int(self.window.x), int(self.window.y)
                save_state(self.state)
        except Exception:
            pass

    def set_mode(self, mode: str):
        if mode not in ("pill", "panel", "pet") or mode == self._mode:
            return
        origin = self._mode
        self._pet_hover = False
        if mode != "pet" and self.state.get("pet_click_through"):
            # 展开面板 / 切回胶囊时自动解除穿透锁定，否则面板同样点不到
            self.state["pet_click_through"] = False
            self._apply_click_through(False)
            save_state(self.state)
        self._mode = mode
        self._mode_epoch += 1
        epoch = self._mode_epoch
        self._tweening = True
        self._push_mode_to_ui(mode)
        threading.Thread(target=self._tween, args=(mode, origin, epoch), daemon=True).start()

    def update_tray_summary(self, payload: dict):
        """托盘悬停提示：当前模型 / 倍率口径 / 上下文水位，静默更新不打扰窗口。"""
        try:
            model = payload.get("model") or "未知模型"
            match = payload.get("model_match") or {}
            mode = self.state.get("billing_mode") or "auto"
            if mode == "free":
                tag = "免费"
            elif mode == "peak":
                tag = "高峰价"
            elif mode == "custom":
                tag = f"自定义 ×{float(self.state.get('billing_multiplier') or 0):g}"
            elif mode == "standard":
                tag = "标准价"
            else:
                mult = match.get("multiplier")
                if mult is not None:
                    tag = f"豆包倍率 {float(mult):g}x"
                elif match.get("note"):
                    tag = str(match.get("note"))
                elif match:
                    tag = "倍率未标注"
                else:
                    tag = "豆包倍率未匹配"
            tip = f"dounai · {model} · {tag}"
            sess = payload.get("session") or {}
            ctx = sess.get("context") or {}
            pct = ctx.get("pct")
            if pct is not None:
                tip += f" · 上下文 {float(pct):g}%"
            self._tray_tip = tip[:127]
            _dbg("tray tip: " + self._tray_tip)
        except Exception:
            pass

    def show_window(self, mode: str | None = "panel"):
        """从托盘/快捷方式重新打开窗口；显式打开后暂停随豆包显隐的自动隐藏。"""
        if self._quit:
            return
        _dbg(f"show_window mode={mode} hidden={self._hidden} manual_hidden={self._manual_hidden}")
        self._manual_hidden = False
        self._show_grace_until = time.time() + 1.5
        try:
            vis = doubao_work_visible()
        except Exception:
            vis = True
        # 主动唤起（托盘 / 热键 / 快捷方式 / 旗标）：先保持显示，直到用户切回豆包工作再恢复自动跟随
        self._manual_hold = True
        w = self.window
        if w is None:
            return
        try:
            w.show()
            self._hidden = False
        except Exception:
            pass
        threading.Timer(0.05, self._apply_tool_window).start()
        if self.state.get("pet_click_through"):
            self.state["pet_click_through"] = False
            self._apply_click_through(False)
            save_state(self.state)
        target = mode if mode in ("panel", "pet", "pill") else self._mode
        if target != self._mode:
            self.set_mode(target)
        else:
            self._push_mode_to_ui(target)
        try:
            hwnd = _find_app_hwnd()
            if hwnd:
                _user32.SetForegroundWindow(hwnd)
        except Exception:
            pass

    def hide_to_tray(self):
        """隐藏窗口到系统托盘，进程继续常驻；点击托盘图标即可重新打开。"""
        if self._quit:
            return
        _dbg("hide_to_tray")
        self._manual_hidden = True
        self._manual_hold = False
        try:
            if self.window is not None:
                self._remember_geometry()
                self.window.hide()
                self._hidden = True
        except Exception:
            pass
        now = time.time()
        if now - self._last_hide_balloon > 90:
            self._last_hide_balloon = now
            threading.Thread(
                target=self._tray_balloon,
                args=("dounai 已隐藏到托盘", "点击右下角 dounai 图标，或桌面快捷方式，可重新打开面板"),
                daemon=True,
            ).start()

    def quit(self):
        if self._quit:
            return
        _dbg("quit() called")
        self._quit = True
        try:
            self._tray_remove()
        except Exception:
            pass
        try:
            if self._tray_hwnd:
                _user32.PostMessageW(self._tray_hwnd, 0x0010, 0, 0)  # WM_CLOSE
        except Exception:
            pass
        try:
            if self.window is not None:
                self.window.destroy()
        except Exception:
            pass

    # ---- window hooks ----
    def _window_actually_visible(self) -> bool:
        """按真实窗口状态判断可见性；透明 WebView 导航时可能会绕过 hidden 参数自动 show。"""
        try:
            if _WIN:
                hwnd = _find_app_hwnd()
                return bool(hwnd and _user32.IsWindowVisible(hwnd))
            return not self._hidden
        except Exception:
            return not self._hidden

    def _remember_geometry(self):
        try:
            w = self.window
            if w is not None:
                self.state["x"], self.state["y"] = w.x, w.y
                self.state["mode"] = self._mode
                save_state(self.state)
        except Exception:
            pass

    def _on_loaded(self, *args):
        _dbg(f"on_loaded args={args!r}")
        self._loaded = True
        self._remember_geometry()
        # 首次 create_window 对无边框窗口会按带标题栏尺寸扣减客户区（桌宠 150x178 变 134x139），loaded 后按目标尺寸校正一次
        threading.Timer(0.1, self._fix_initial_size).start()
        # 刚 loaded 时窗口可能还没完成布局，延迟多次重新裁剪，避免拿到 0 尺寸把整窗裁没
        for delay in (0.15, 0.5, 1.2):
            threading.Timer(delay, self._apply_region).start()
        # 隐藏任务栏按钮与 Alt+Tab 条目：只保留托盘图标
        for delay in (0.05, 0.3, 0.8):
            threading.Timer(delay, self._apply_tool_window).start()
        threading.Timer(2.0, self._debug_dom).start()
        if self._mode == "pet":
            self._apply_dwm_glass(True)
            threading.Timer(0.15, lambda: self._apply_dwm_glass(True)).start()
            if self.state.get("pet_click_through"):
                threading.Timer(0.6, lambda: self._apply_click_through(True)).start()
        elif self.state.get("acrylic", True):
            threading.Timer(0.35, self._apply_acrylic).start()

    def _debug_dom(self):
        if not os.environ.get("DOUNAI_DEBUG"):
            return
        try:
            v = self.window.evaluate_js(
                "(function(){try{var pb=document.querySelector('.panel-body'),sh=document.getElementById('shell'),sp=document.querySelector('.spine');"
                "return JSON.stringify({h:document.documentElement.dataset.mode,"
                "s:sh&&sh.dataset.mode,"
                "pb:pb?getComputedStyle(pb).display:null,"
                "sp:sp?getComputedStyle(sp).flex:null,"
                "pbr:pb?pb.getBoundingClientRect().toJSON():null,"
                "spr:sp?sp.getBoundingClientRect().toJSON():null,"
                "shr:sh?sh.getBoundingClientRect().toJSON():null,"
                "children:sh?sh.children.length:0,"
                "tabs:document.querySelectorAll('.tab').length,"
                "t:(document.body.innerText||'').slice(0,120),"
                "e:window.__dounaiErrors||[],ready:document.readyState,"
                "w:innerWidth,hh:innerHeight});}catch(e){return 'JSERR:'+e;}})()"
            )
            _dbg("dom " + str(v))
        except Exception as exc:
            _dbg("dom err " + repr(exc))

    def _fix_initial_size(self):
        try:
            w = self.window
            if w is None:
                return
            tw, th = _mode_size(self._mode)
            if (int(w.width), int(w.height)) != (tw, th):
                w.resize(tw, th)
            self._apply_region()
        except Exception:
            pass

    def _apply_region(self, w: int | None = None, h: int | None = None, mode: str | None = None, force: bool = False):
        """把窗口裁剪成与 CSS 一致的圆角形状（胶囊 26px / 面板 20px），避免 acrylic 在透明角落露出方角。"""
        if not _WIN:
            return
        try:
            mode = mode or self._mode
            if mode == "pet":
                if not force and (self._tweening or self._mode != "pet"):
                    return
            with self._region_lock:
                hwnd = _find_app_hwnd()
                if not hwnd:
                    return
                if w is None or h is None:
                    r = wintypes.RECT()
                    _user32.GetWindowRect(hwnd, ctypes.byref(r))
                    w, h = r.right - r.left, r.bottom - r.top
                if w < 60 or h < 24:
                    w, h = _mode_size(mode)
                if mode == "pet":
                    # 桌宠：按角色 alpha 掩码 + HUD 命中区裁出像素级窗口形状（透明处点击穿透）
                    # 形状坐标基于 150x200 逻辑布局；仅窗口已收拢到该尺寸时才按实际大小缩放，
                    # 避免动画中间的大尺寸把区域成倍放大后裁掉头顶。
                    if not force and (abs(w - PET_W) > 3 or abs(h - PET_H) > 3):
                        return
                    runs = _pet_region_runs(self._pet_hover)
                    gdi32 = ctypes.windll.gdi32
                    gdi32.CreateRectRgn.restype = ctypes.c_void_p
                    gdi32.CreateRectRgn.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int]
                    gdi32.CombineRgn.restype = ctypes.c_int
                    gdi32.CombineRgn.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_int]
                    gdi32.DeleteObject.argtypes = [ctypes.c_void_p]
                    rgn = gdi32.CreateRectRgn(0, 0, 0, 0)
                    sx, sy = float(w) / PET_W, float(h) / PET_H
                    for (x0, y0, x1, y1) in runs:
                        tmp = gdi32.CreateRectRgn(int(round(x0 * sx)), int(round(y0 * sy)),
                                                  int(round(x1 * sx)), int(round(y1 * sy)))
                        gdi32.CombineRgn(rgn, rgn, tmp, 2)  # RGN_OR
                        gdi32.DeleteObject(tmp)
                    _user32.SetWindowRgn(hwnd, rgn, True)
                    return
            try:
                scale = max(1.0, _user32.GetDpiForWindow(hwnd) / 96.0)
            except Exception:
                scale = 1.0
            wp, hp = int(w * scale), int(h * scale)
            rad = 26 if mode == "pill" else 20
            dia = int(rad * 2 * scale)
            gdi32 = ctypes.windll.gdi32
            gdi32.CreateRoundRectRgn.restype = wintypes.HRGN
            hrgn = gdi32.CreateRoundRectRgn(0, 0, wp + 1, hp + 1, dia, dia)
            _user32.SetWindowRgn(hwnd, hrgn, True)
        except Exception:
            pass

    def _apply_acrylic(self, enable: bool = True):
        """Windows 11：DWM 圆角 + Acrylic 背景模糊（失败静默跳过，退回 CSS 半透明）。enable=False 时关闭毛玻璃底。"""
        if not _WIN:
            return
        try:
            hwnd = _find_app_hwnd()
            if not hwnd:
                return
            # DWMWA_WINDOW_CORNER_PREFERENCE = 33, DWMWCP_ROUND = 2
            try:
                pref = ctypes.c_int(2)
                ctypes.windll.dwmapi.DwmSetWindowAttribute(hwnd, 33, ctypes.byref(pref), ctypes.sizeof(pref))
            except Exception:
                pass

            class ACCENTPOLICY(ctypes.Structure):
                _fields_ = [("AccentState", ctypes.c_uint),
                            ("AccentFlags", ctypes.c_uint),
                            ("GradientColor", ctypes.c_uint),
                            ("AnimationId", ctypes.c_uint)]

            class WINCOMPATTRDATA(ctypes.Structure):
                _fields_ = [("Attribute", ctypes.c_int),
                            ("Data", ctypes.POINTER(ACCENTPOLICY)),
                            ("SizeOfData", ctypes.c_size_t)]

            # ACCENT_ENABLE_ACRYLICBLURBEHIND = 4；ACCENT_DISABLED = 0；GradientColor = AABBGGRR
            accent = ACCENTPOLICY(4, 2, 0x33F4F7FB, 0) if enable else ACCENTPOLICY(0, 0, 0, 0)
            data = WINCOMPATTRDATA(19, ctypes.pointer(accent), ctypes.sizeof(accent))
            _user32.SetWindowCompositionAttribute(hwnd, ctypes.byref(data))
        except Exception:
            pass

    def _set_form_backcolor(self, r: int, g: int, b: int):
        """跨线程修改 pywebview 的 WinForms Form 背景色（桌宠透明用黑色底 + DWM Glass）。"""
        try:
            from webview.platforms import winforms as wf
            inst = getattr(getattr(wf, "BrowserView", None), "instances", None)
            if not inst:
                return
            form = next(iter(inst.values()))
            from System.Drawing import Color
            from System import Action
            color = Color.FromArgb(int(r), int(g), int(b))
            def apply():
                try:
                    form.BackColor = color
                except Exception:
                    pass
            if form.InvokeRequired:
                form.Invoke(Action(apply))
            else:
                apply()
        except Exception:
            pass

    def _apply_dwm_glass(self, enable: bool):
        """桌宠形态透明：WinForms 底色刷成纯黑 + DwmExtendFrameIntoClientArea(-1)，
        黑色背景由 DWM 抠成真透明，WebView2 透明底即可透出桌面且没有灰白边。"""
        # Form 底色必须先改，DWM 扩展才能生效
        if enable:
            self._set_form_backcolor(0, 0, 0)
        else:
            self._set_form_backcolor(240, 240, 240)
        if not _WIN:
            return
        try:
            hwnd = _find_app_hwnd()
            if not hwnd:
                return

            class MARGINS(ctypes.Structure):
                _fields_ = [("left", ctypes.c_int), ("right", ctypes.c_int),
                            ("top", ctypes.c_int), ("bottom", ctypes.c_int)]

            v = -1 if enable else 0
            margins = MARGINS(v, v, v, v)
            dwm = ctypes.windll.dwmapi
            dwm.DwmExtendFrameIntoClientArea(hwnd, ctypes.byref(margins))
            try:
                if enable:
                    # 去掉 Win11 DWM 给玻璃窗口画的 1-2px 灰边框和圆角（窗口形状交给 SetWindowRgn 掩码）
                    pref = ctypes.c_int(1)  # DWMWCP_DONOTROUND
                    dwm.DwmSetWindowAttribute(hwnd, 33, ctypes.byref(pref), 4)
                    none = ctypes.c_int(-2)  # DWMWA_COLOR_NONE = 0xFFFFFFFE
                    dwm.DwmSetWindowAttribute(hwnd, 34, ctypes.byref(none), 4)
                else:
                    default = ctypes.c_int(-1)  # DWMWA_COLOR_DEFAULT = 0xFFFFFFFF
                    dwm.DwmSetWindowAttribute(hwnd, 34, ctypes.byref(default), 4)
            except Exception:
                pass
        except Exception:
            pass

    def _apply_tool_window(self):
        """只保留右下角托盘图标：从任务栏和 Alt+Tab 列表中隐藏本窗口。"""
        if not _WIN:
            return
        try:
            # WinForms 层关闭 ShowInTaskbar，Shell 会立刻回收任务栏按钮
            from webview.platforms import winforms as wf
            inst = getattr(getattr(wf, "BrowserView", None), "instances", None)
            if inst:
                form = next(iter(inst.values()))
                from System import Action
                def apply_winforms():
                    try:
                        form.ShowInTaskbar = False
                    except Exception:
                        pass
                if form.InvokeRequired:
                    form.Invoke(Action(apply_winforms))
                else:
                    apply_winforms()
        except Exception:
            pass
        try:
            # 只处理本进程真正的 WinForms 主窗口，避免 FindWindow 命中任务栏壳窗口
            u32 = ctypes.windll.user32
            get_long = getattr(u32, "GetWindowLongPtrW", u32.GetWindowLongW)
            set_long = getattr(u32, "SetWindowLongPtrW", u32.SetWindowLongW)
            get_long.restype = ctypes.c_ssize_t
            get_long.argtypes = [wintypes.HWND, ctypes.c_int]
            set_long.restype = ctypes.c_ssize_t
            set_long.argtypes = [wintypes.HWND, ctypes.c_int, ctypes.c_ssize_t]
            GWL_EXSTYLE = -20
            WS_EX_TOOLWINDOW = 0x00000080
            WS_EX_APPWINDOW = 0x00040000
            my_pid = os.getpid()
            ENUMPROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

            def _fix_one(hwnd, _lp):
                try:
                    pid = wintypes.DWORD()
                    u32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
                    if pid.value != my_pid:
                        return True
                    cls = ctypes.create_unicode_buffer(128)
                    u32.GetClassNameW(hwnd, cls, 128)
                    if not cls.value.startswith("WindowsForms10."):
                        return True
                    n = u32.GetWindowTextLengthW(hwnd)
                    if n < 2:
                        return True
                    buf = ctypes.create_unicode_buffer(n + 1)
                    u32.GetWindowTextW(hwnd, buf, n + 1)
                    if buf.value != TITLE:
                        return True
                    style = int(get_long(hwnd, GWL_EXSTYLE))
                    new_style = (style | WS_EX_TOOLWINDOW) & ~WS_EX_APPWINDOW
                    if new_style != style:
                        set_long(hwnd, GWL_EXSTYLE, new_style)
                except Exception:
                    pass
                return True

            u32.EnumWindows(ENUMPROC(_fix_one), 0)
        except Exception:
            pass

    def _apply_click_through(self, enable: bool):
        """桌宠点击穿透锁定：给无边框窗口加 WS_EX_LAYERED|WS_EX_TRANSPARENT，鼠标事件直接落到下层窗口。"""
        if not _WIN:
            return
        try:
            hwnd = _find_app_hwnd()
            if not hwnd:
                return
            u32 = ctypes.windll.user32
            get_long = getattr(u32, "GetWindowLongPtrW", u32.GetWindowLongW)
            set_long = getattr(u32, "SetWindowLongPtrW", u32.SetWindowLongW)
            get_long.restype = ctypes.c_ssize_t
            get_long.argtypes = [wintypes.HWND, ctypes.c_int]
            set_long.restype = ctypes.c_ssize_t
            set_long.argtypes = [wintypes.HWND, ctypes.c_int, ctypes.c_ssize_t]
            GWL_EXSTYLE = -20
            WS_EX_TRANSPARENT = 0x00000020
            WS_EX_LAYERED = 0x00080000
            style = int(get_long(hwnd, GWL_EXSTYLE))
            if enable:
                style |= WS_EX_TRANSPARENT | WS_EX_LAYERED
            else:
                style &= ~(WS_EX_TRANSPARENT | WS_EX_LAYERED)
            set_long(hwnd, GWL_EXSTYLE, style)
        except Exception:
            pass

    def _toggle_click_through(self, value: bool | None = None):
        new = (not bool(self.state.get("pet_click_through"))) if value is None else bool(value)
        self.state["pet_click_through"] = new
        self._apply_click_through(new and self._mode == "pet")
        save_state(self.state)

    # ---- Windows 系统托盘（右下角状态栏小控件） ----
    def _tray_make_nid(self, flags: int):
        nid = _NOTIFYICONDATAW()
        nid.cbSize = ctypes.sizeof(_NOTIFYICONDATAW)
        nid.hWnd = self._tray_hwnd
        nid.uID = 1
        nid.uFlags = flags
        return nid

    def _tray_add(self):
        if not _WIN or not self._tray_hwnd:
            return
        try:
            u32 = ctypes.windll.user32
            shell32 = ctypes.windll.shell32
            shell32.Shell_NotifyIconW.argtypes = [wintypes.DWORD, ctypes.POINTER(_NOTIFYICONDATAW)]
            shell32.Shell_NotifyIconW.restype = wintypes.BOOL
            if not self._tray_hicon:
                icon_path = _ensure_tray_icon()
                if icon_path:
                    u32.LoadImageW.argtypes = [wintypes.HINSTANCE, wintypes.LPCWSTR, wintypes.UINT,
                                               ctypes.c_int, ctypes.c_int, wintypes.UINT]
                    u32.LoadImageW.restype = wintypes.HANDLE
                    self._tray_hicon = u32.LoadImageW(None, str(icon_path), 1, 32, 32, 0x10)
                if not self._tray_hicon:
                    u32.LoadIconW.argtypes = [wintypes.HINSTANCE, ctypes.c_void_p]
                    u32.LoadIconW.restype = wintypes.HANDLE
                    self._tray_hicon = u32.LoadIconW(None, ctypes.c_void_p(32512))  # IDI_APPLICATION
            nid = self._tray_make_nid(0x1 | 0x2 | 0x4)  # NIF_MESSAGE | NIF_ICON | NIF_TIP
            nid.uCallbackMessage = 0x8001
            nid.hIcon = self._tray_hicon or 0
            nid.szTip = (self._tray_tip or "dounai")[:127]
            ok = bool(shell32.Shell_NotifyIconW(0, ctypes.byref(nid)))  # NIM_ADD
            self._tray_ok = ok
            if ok:
                self._tray_tip_sent = nid.szTip
        except Exception:
            self._tray_ok = False

    def _tray_update_tip(self):
        if not _WIN or not self._tray_hwnd or not self._tray_ok:
            return
        tip = (self._tray_tip or "dounai")[:127]
        if tip == self._tray_tip_sent:
            return
        try:
            shell32 = ctypes.windll.shell32
            nid = self._tray_make_nid(0x4)  # NIF_TIP
            nid.szTip = tip
            if shell32.Shell_NotifyIconW(1, ctypes.byref(nid)):  # NIM_MODIFY
                self._tray_tip_sent = tip
        except Exception:
            pass

    def _tray_remove(self):
        if not _WIN or not self._tray_hwnd:
            return
        try:
            shell32 = ctypes.windll.shell32
            nid = self._tray_make_nid(0)
            shell32.Shell_NotifyIconW(2, ctypes.byref(nid))  # NIM_DELETE
        except Exception:
            pass
        self._tray_ok = False
        self._tray_tip_sent = None

    def _tray_balloon(self, title: str, msg: str):
        if not _WIN or not self._tray_hwnd:
            return
        try:
            shell32 = ctypes.windll.shell32
            nid = self._tray_make_nid(0x10)  # NIF_INFO
            nid.szInfoTitle = str(title or "")[:63]
            nid.szInfo = str(msg or "")[:255]
            nid.dwInfoFlags = 0x1  # NIIF_INFO
            nid.uVersion = 0
            shell32.Shell_NotifyIconW(1, ctypes.byref(nid))  # NIM_MODIFY
        except Exception:
            pass

    def _tray_menu(self) -> int:
        u32 = ctypes.windll.user32
        try:
            u32.CreatePopupMenu.restype = ctypes.c_void_p
            u32.AppendMenuW.argtypes = [ctypes.c_void_p, wintypes.UINT, ctypes.c_size_t, wintypes.LPCWSTR]
            u32.AppendMenuW.restype = wintypes.BOOL
            u32.TrackPopupMenu.argtypes = [ctypes.c_void_p, wintypes.UINT, ctypes.c_int, ctypes.c_int,
                                           ctypes.c_int, wintypes.HWND, ctypes.c_void_p]
            u32.TrackPopupMenu.restype = ctypes.c_int
            u32.DestroyMenu.argtypes = [ctypes.c_void_p]
            u32.SetForegroundWindow.argtypes = [wintypes.HWND]
            u32.SetForegroundWindow.restype = wintypes.BOOL
            hmenu = u32.CreatePopupMenu()
            if not hmenu:
                return 0
            MF_STRING = 0x0
            MF_SEPARATOR = 0x800
            u32.AppendMenuW(hmenu, MF_STRING, 1, "打开面板")
            u32.AppendMenuW(hmenu, MF_STRING, 2, "显示桌宠")
            u32.AppendMenuW(hmenu, MF_SEPARATOR, 0, None)
            u32.AppendMenuW(hmenu, MF_STRING, 3, "隐藏到托盘")
            u32.AppendMenuW(hmenu, MF_SEPARATOR, 0, None)
            u32.AppendMenuW(hmenu, MF_STRING, 4, "退出程序")
            pt = wintypes.POINT()
            u32.GetCursorPos(ctypes.byref(pt))
            u32.SetForegroundWindow(self._tray_hwnd)
            cmd = u32.TrackPopupMenu(
                hmenu, 0x0100 | 0x0002 | 0x0080 | 0x0020,  # RETURNCMD | RIGHTBUTTON | NONOTIFY | BOTTOMALIGN
                pt.x, pt.y, 0, self._tray_hwnd, None,
            )
            u32.DestroyMenu(hmenu)
            u32.PostMessageW(self._tray_hwnd, 0x0000, 0, 0)  # WM_NULL
            return int(cmd or 0)
        except Exception:
            return 0

    def _tray_run_command(self, cmd: int):
        if cmd == 1:
            self.show_window("panel")
        elif cmd == 2:
            self.show_window("pet")
        elif cmd == 3:
            self.hide_to_tray()
        elif cmd == 4:
            self.quit()

    def _tray_wndproc(self, hwnd, msg, wparam, lparam):
        try:
            if msg not in (0x8001, 0x0113) and msg != self._taskbar_created_msg:
                if msg not in (0x0001, 0x0002, 0x0003, 0x0047, 0x0005, 0x000F, 0x0014, 0x0200):  # 忽略创建/绘制/激活/鼠标移动噪声
                    _dbg(f"tray wndproc msg=0x{int(msg):04x} wparam={int(wparam)} lparam={int(lparam)}")
            if msg == 0x8001:  # tray callback
                ev = int(lparam) & 0xFFFF
                if ev not in (0x0200, 0x0402, 0x0404):  # 忽略鼠标移动与气泡显示/隐藏通知，避免刷日志
                    _dbg(f"tray callback ev=0x{ev:04x}")
                if ev in (0x0202, 0x0203, 0x0405):  # LButtonUp / LButtonDblClk / BalloonUserClick
                    threading.Thread(target=self.show_window, args=("panel",), daemon=True).start()
                    return 0
                if ev in (0x0205, 0x007B):  # RButtonUp / ContextMenu
                    cmd = self._tray_menu()
                    if cmd:
                        threading.Thread(target=self._tray_run_command, args=(cmd,), daemon=True).start()
                    return 0
                return 0
            if self._taskbar_created_msg and msg == self._taskbar_created_msg:
                self._tray_ok = False
                self._tray_tip_sent = None
                self._tray_add()
                return 0
            if msg == 0x0113:  # WM_TIMER
                self._tray_update_tip()
                return 0
            if msg in (0x0010, 0x0002):  # WM_CLOSE / WM_DESTROY
                _dbg(f"tray wndproc close/destroy 0x{int(msg):04x}")
                self._tray_remove()
                ctypes.windll.user32.PostQuitMessage(0)
                return 0
        except Exception as exc:
            _dbg(f"tray wndproc err {exc!r}")
        try:
            return ctypes.windll.user32.DefWindowProcW(hwnd, msg, wparam, lparam)
        except Exception:
            return 0

    def _tray_loop(self):
        """独立线程：创建隐藏消息窗口，承载 Shell_NotifyIconW 托盘图标与右键菜单。"""
        if not _WIN:
            return
        u32 = ctypes.windll.user32
        k32 = ctypes.windll.kernel32
        try:
            u32.DefWindowProcW.argtypes = [wintypes.HWND, wintypes.UINT, ctypes.c_size_t, ctypes.c_ssize_t]
            u32.DefWindowProcW.restype = ctypes.c_ssize_t
            u32.CreateWindowExW.argtypes = [wintypes.DWORD, wintypes.LPCWSTR, wintypes.LPCWSTR, wintypes.DWORD,
                                            ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int,
                                            wintypes.HWND, ctypes.c_void_p, wintypes.HINSTANCE, ctypes.c_void_p]
            u32.CreateWindowExW.restype = wintypes.HWND
            k32.GetModuleHandleW.argtypes = [wintypes.LPCWSTR]
            k32.GetModuleHandleW.restype = wintypes.HINSTANCE
            u32.RegisterWindowMessageW.argtypes = [wintypes.LPCWSTR]
            u32.RegisterWindowMessageW.restype = wintypes.UINT
            u32.SetWindowLongPtrW.argtypes = [wintypes.HWND, ctypes.c_int, ctypes.c_void_p]
            u32.SetWindowLongPtrW.restype = ctypes.c_void_p
            u32.GetMessageW.argtypes = [ctypes.POINTER(wintypes.MSG), wintypes.HWND, wintypes.UINT, wintypes.UINT]
            u32.GetMessageW.restype = ctypes.c_int
            u32.TranslateMessage.argtypes = [ctypes.POINTER(wintypes.MSG)]
            u32.DispatchMessageW.argtypes = [ctypes.POINTER(wintypes.MSG)]
            u32.DispatchMessageW.restype = ctypes.c_ssize_t
            u32.SetTimer.argtypes = [wintypes.HWND, ctypes.c_size_t, wintypes.UINT, ctypes.c_void_p]
            u32.SetTimer.restype = ctypes.c_size_t
            u32.KillTimer.argtypes = [wintypes.HWND, ctypes.c_size_t]
            u32.PostQuitMessage.argtypes = [ctypes.c_int]

            self._tray_thread_id = k32.GetCurrentThreadId()
            hinst = k32.GetModuleHandleW(None)
            hwnd = u32.CreateWindowExW(0, "STATIC", "DounaiTrayHost", 0, 0, 0, 0, 0,
                                       None, None, hinst, None)
            if not hwnd:
                return
            self._tray_hwnd = hwnd
            self._tray_proc = _TRAY_WNDPROC(self._tray_wndproc)
            u32.SetWindowLongPtrW(hwnd, -4, ctypes.cast(self._tray_proc, ctypes.c_void_p))  # GWLP_WNDPROC
            self._taskbar_created_msg = u32.RegisterWindowMessageW("TaskbarCreated")
            self._tray_add()
            u32.SetTimer(hwnd, 1, 1000, None)
            msg = wintypes.MSG()
            while True:
                r = u32.GetMessageW(ctypes.byref(msg), None, 0, 0)
                if r <= 0:
                    _dbg(f"tray GetMessage returned {r}")
                    break
                u32.TranslateMessage(ctypes.byref(msg))
                u32.DispatchMessageW(ctypes.byref(msg))
            try:
                u32.KillTimer(hwnd, 1)
            except Exception:
                pass
        except Exception as exc:
            _dbg(f"tray loop exception {exc!r}")
        finally:
            try:
                self._tray_remove()
            except Exception:
                pass
            try:
                if self._tray_hwnd:
                    ctypes.windll.user32.DestroyWindow(self._tray_hwnd)
            except Exception:
                pass
            if self._tray_hicon:
                try:
                    ctypes.windll.user32.DestroyIcon(ctypes.c_void_p(self._tray_hicon))
                except Exception:
                    pass
            self._tray_hwnd = None
            self._tray_hicon = None

    def _hotkey_loop(self):
        """全局热键 Alt+Shift+W 开关桌宠点击穿透；Alt+Shift+P 重新打开面板。"""
        if not _WIN:
            return
        try:
            u32 = ctypes.windll.user32
            MOD_ALT, MOD_SHIFT, MOD_NOREPEAT = 0x0001, 0x0004, 0x4000
            HOTKEY_ID = 0xBEEF
            HOTKEY_SHOW_ID = 0xBEF0
            if not u32.RegisterHotKey(None, HOTKEY_ID, MOD_ALT | MOD_SHIFT | MOD_NOREPEAT, 0x57):
                return
            try:
                u32.RegisterHotKey(None, HOTKEY_SHOW_ID, MOD_ALT | MOD_SHIFT | MOD_NOREPEAT, 0x50)
            except Exception:
                pass
            msg = wintypes.MSG()
            while not self._quit:
                r = u32.GetMessageW(ctypes.byref(msg), None, 0, 0)
                if r <= 0:
                    break
                if msg.message == 0x0312 and msg.wParam == HOTKEY_ID:
                    self._toggle_click_through()
                elif msg.message == 0x0312 and msg.wParam == HOTKEY_SHOW_ID:
                    threading.Thread(target=self.show_window, args=("panel",), daemon=True).start()
            try:
                u32.UnregisterHotKey(None, HOTKEY_ID)
                u32.UnregisterHotKey(None, HOTKEY_SHOW_ID)
            except Exception:
                pass
        except Exception:
            pass

    def _roam_loop(self):
        """桌宠自由漫步：每隔几秒在桌面下半区随机走一小段，移动窗口并带步行摆动动画。"""
        time.sleep(3.0)
        rng = random.Random()
        while not self._quit:
            time.sleep(rng.uniform(6.0, 12.0))
            try:
                if (self._quit or self._mode != "pet" or self._hidden
                        or not self.state.get("pet_roam", True) or self.window is None):
                    continue
                sw = _user32.GetSystemMetrics(0) if _WIN else 1920
                sh = _user32.GetSystemMetrics(1) if _WIN else 1080
                cur_x, cur_y = int(self.window.x), int(self.window.y)
                direction = rng.choice((-1, 1))
                tx = cur_x + direction * rng.randint(80, 300)
                # 靠近屏幕边缘时往回走，避免原地踏步
                if tx < 8 or tx > sw - PET_W - 8:
                    tx = cur_x - direction * rng.randint(80, 260)
                tx = max(8, min(sw - PET_W - 8, tx))
                min_y = int(sh * 0.5)
                max_y = max(min_y, sh - PET_H - 70)
                ty = cur_y + rng.randint(-36, 36)
                ty = max(min_y, min(max_y, ty))
                if getattr(self, "_dragging", False):
                    continue
                self._walk_to(tx, ty)
            except Exception:
                pass

    def _walk_to(self, tx: int, ty: int):
        with self._lock:
            w = self.window
            if w is None or self._quit or self._mode != "pet":
                return
            x0, y0 = int(w.x), int(w.y)
            dist = math.hypot(tx - x0, ty - y0)
            if dist < 24:
                return
            dur = max(0.9, min(3.8, dist / 130.0))
            steps = max(8, int(dur * 30))
            facing = "right" if tx >= x0 else "left"
            try:
                w.evaluate_js(f"document.documentElement.dataset.walk='{facing}'")
            except Exception:
                pass
            try:
                for i in range(1, steps + 1):
                    if (self._quit or self._mode != "pet" or self._hidden
                            or not self.state.get("pet_roam", True)
                            or getattr(self, "_dragging", False)):
                        break
                    t = i / steps
                    e = t * t * (3.0 - 2.0 * t)
                    nx = int(round(x0 + (tx - x0) * e))
                    ny = int(round(y0 + (ty - y0) * e))
                    w.move(nx, ny)
                    time.sleep(0.033)
            finally:
                try:
                    w.evaluate_js("delete document.documentElement.dataset.walk")
                except Exception:
                    pass
                try:
                    if self.window is not None and self._mode == "pet" and not getattr(self, "_dragging", False):
                        self.state["x"], self.state["y"] = int(self.window.x), int(self.window.y)
                        save_state(self.state)
                except Exception:
                    pass

    def _watch_doubao(self):
        time.sleep(1.2)
        while not self._quit:
            try:
                # 桌面/开始菜单快捷方式或 MCP 唤起：写 panel_show.flag，常驻实例收到后立即显示面板
                if SHOW_FLAG.exists():
                    try:
                        SHOW_FLAG.unlink()
                    except Exception:
                        pass
                    self.show_window("panel")
                if PET_SHOW_FLAG.exists():
                    try:
                        PET_SHOW_FLAG.unlink()
                    except Exception:
                        pass
                    self.show_window("pet")
                if not self._manual_hidden and self.state.get("follow_doubao", True) and self.window is not None and self._loaded:
                    vis = doubao_work_visible()
                    fg = _foreground_owner()
                    covered_other = _foreground_is_other_maximized()
                    if self._manual_hold and vis and fg == "doubao":
                        # 用户从托盘/快捷方式主动打开后，等切回豆包工作再恢复自动跟随
                        self._manual_hold = False
                    # 自动模式：豆包工作还在（未最小化/隐藏），且前台不是其他应用的最大化/全屏窗口时显示桌宠；
                    # 普通小窗口盖在上面不隐藏，桌宠会浮在最上层。
                    if covered_other:
                        want_show = False
                    elif self._manual_hold or time.time() < self._show_grace_until:
                        want_show = True
                    else:
                        want_show = vis
                    actual_visible = self._window_actually_visible()
                    if want_show and not actual_visible:
                        fg_hwnd = _user32.GetForegroundWindow() if _WIN else 0
                        self.window.show()
                        self._hidden = False
                        # 自动恢复显示时不要抢走豆包工作（或其他前台小窗口）的输入焦点
                        if _WIN and fg != "own" and fg_hwnd and _foreground_owner() == "own":
                            try:
                                _user32.SetForegroundWindow(fg_hwnd)
                            except Exception:
                                pass
                    elif want_show and actual_visible:
                        self._hidden = False
                    elif (not want_show) and actual_visible:
                        self._remember_geometry()
                        self.window.hide()
                        self._hidden = True
            except Exception:
                pass
            time.sleep(0.4)

    # ---- run ----
    def run(self):
        # 只替换 <html> 开头的初始 data-mode；不能全局替换，否则会把 CSS 里的 html[data-mode="pill"] 选择器一起改掉
        html = load_panel_html().replace('data-mode="pill"', f'data-mode="{self._mode}"', 1)
        w, h = _mode_size(self._mode)
        self.window = webview.create_window(
            TITLE,
            html=html,
            js_api=Api(),
            width=w, height=h, x=int(self.state["x"]), y=int(self.state["y"]),
            hidden=bool(self._start_hidden),
            frameless=True, easy_drag=False, on_top=True, transparent=True,
            resizable=True, min_size=(120, 40), shadow=False, text_select=True, zoomable=False,
            background_color="#000000",
        )
        self.window.events.loaded += self._on_loaded
        try:
            self.window.events.closing += self._on_closing
        except Exception:
            pass
        PID_FILE.write_text(str(os.getpid()), encoding="utf-8")
        _dbg(f"run start mode={self._mode} size={w}x{h} pos={self.state['x']},{self.state['y']}")
        try:
            SHOW_FLAG.unlink(missing_ok=True)
        except Exception:
            pass
        threading.Thread(target=self._tray_loop, daemon=True).start()
        threading.Thread(target=self._watch_doubao, daemon=True).start()
        threading.Thread(target=self._hotkey_loop, daemon=True).start()
        threading.Thread(target=self._roam_loop, daemon=True).start()
        threading.Timer(4.0, self._debug_dom).start()
        try:
            webview.start(gui="edgechromium", debug=False)
        except Exception as exc:
            _dbg(f"webview.start exception {exc!r}")
            raise
        finally:
            _dbg("webview.start returned")
            self._quit = True
            self._remember_geometry()
            try:
                PID_FILE.unlink(missing_ok=True)
            except Exception:
                pass

    def _on_closing(self, *args):
        _dbg("window closing event")
        self._remember_geometry()
        if self._quit:
            return True
        # Alt+F4 / 任务栏关闭窗口：隐藏到托盘常驻，不退出进程；只有托盘菜单「退出程序」才真正退出
        self.hide_to_tray()
        return False


def _smoke_test() -> int:
    """打包/安装后的无界面自检：不创建窗口、不碰鼠标，只验证资源和依赖是否齐全。"""
    res = {"ok": True, "frozen": bool(getattr(sys, "frozen", False)), "here": str(HERE)}
    try:
        res["html_len"] = len(load_panel_html())
    except Exception as exc:
        res["ok"] = False
        res["error"] = repr(exc)
    missing = []
    for name, path in {
        "panel.html": PANEL_HTML,
        "pricing.json": PRICING_FILE,
        "tray_icon": TRAY_ICON,
        "pet_rig": PET_RIG_FILE,
        "pet_mask": PET_MASK_PNG,
        "pet_idle": PET_ASSETS["__PET_IDLE__"],
        "pet_sleep": PET_ASSETS["__PET_SLEEP__"],
    }.items():
        if not Path(path).exists():
            missing.append(name)
    if missing:
        res["ok"] = False
        res["missing"] = missing
    try:
        import importlib
        res["webview"] = str(getattr(webview, "__version__", "ok"))
        importlib.import_module("webview.platforms.edgechromium")
        importlib.import_module("webview.platforms.winforms")
        res["ui_stack"] = "edgechromium"
    except Exception as exc:
        res["ok"] = False
        res["webview_error"] = repr(exc)
    try:
        (HERE / "smoke_test_result.json").write_text(json.dumps(res, ensure_ascii=False), encoding="utf-8")
    except Exception:
        pass
    return 0 if res["ok"] else 2


if __name__ == "__main__":
    _args = sys.argv[1:]
    if _args and _args[0] == "--monitor-serve":
        # 打包后的本地看板服务：同一个 exe 以隐藏子进程方式运行 monitor.main()
        sys.argv = [sys.argv[0]] + _args[1:]
        monitor.main()
    elif "--smoke-test" in _args:
        raise SystemExit(_smoke_test())
    else:
        _live_pid = _existing_instance_pid()
        if _live_pid:
            # 已有常驻实例：开机自启不重复弹面板；用户手动再次启动时写唤起标记显示信息面板
            if "--autostart" not in _args:
                try:
                    SHOW_FLAG.write_text("show", encoding="utf-8")
                except Exception:
                    pass
            raise SystemExit(0)
        PanelApp().run()