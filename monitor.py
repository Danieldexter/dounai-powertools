#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Doubao Powertools —— 豆包工作本地用量 / 上下文监控面板（参考 agy-powertools 的简化实现）

原理：只读扫描豆包工作本机会话目录（.sessions/<session>/agents/<agent>/system），
从 trajectory.jsonl 与 system 文件中估算 token 消耗、上下文占用、工具调用统计。

用法：
    python monitor.py report [--json] [--context-limit 128000]
    python monitor.py serve  [--port 8787] [--open]
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import threading
import webbrowser
from collections import Counter
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent
DASHBOARD = HERE / "dashboard.html"
PRICING_FILE = HERE / "pricing.json"

DEFAULT_SESSIONS_DIR = (
    Path(os.environ.get("LOCALAPPDATA", Path.home() / "AppData" / "Local"))
    / "DoubaoWork"
    / "User Data"
    / "Default"
    / ".doubaowork"
    / "agent_mode"
    / "workspace"
    / ".sessions"
)

CHAT_IDB_DIR = (
    Path(os.environ.get("LOCALAPPDATA", Path.home() / "AppData" / "Local"))
    / "DoubaoWork"
    / "User Data"
    / "Default"
    / "IndexedDB"
    / "chrome_doubaowork-chat_0.indexeddb.leveldb"
)

_CWU_RE = re.compile(
    rb'\{"system_prompt":(\d+),"messages":(\d+),"skills":(\d+),"tools":(\d+),"total_window_size":(\d+)\}'
)
_MODEL_NAME_RE = re.compile(r"^[A-Za-z0-9\u4e00-\u9fff][A-Za-z0-9\u4e00-\u9fff ._\-/+()]{1,38}$")


def _v8_string(blob: bytes, i: int):
    """解析 Chromium IndexedDB(V8 序列化) 里的单字节/双字节字符串值。"""
    if i >= len(blob):
        return None
    b = blob[i]
    if b == 0x22:  # one-byte string: '"' + len + ascii
        j = i + 1
        if j >= len(blob):
            return None
        n = blob[j]
        j += 1
        raw = blob[j:j + n]
        if len(raw) == n and all(32 <= c < 127 for c in raw):
            return raw.decode("ascii", "ignore")
    elif b == 0x63:  # two-byte string: 'c' + len + utf-16le
        j = i + 1
        if j >= len(blob):
            return None
        n = blob[j]
        j += 1
        raw = blob[j:j + 2 * n]
        if len(raw) == 2 * n:
            try:
                s = raw.decode("utf-16le")
                if len(s) == n and all(ord(c) >= 32 for c in s):
                    return s
            except Exception:
                return None
    return None


def scan_chat_db(idb_dir: Path | None = None) -> dict:
    """
    只读解析豆包工作聊天 IndexedDB（Chromium LevelDB），提取：
      - context_window: 客户端上报的官方上下文窗口占用
        {"system_prompt","messages","skills","tools","total_window_size"}
      - models: 会话中出现的模型名计数
    由 idb_reader 完成 SSTable/Snappy/WAL 解析；失败时退回纯 .log 明文扫描。
    """
    idb_dir = Path(idb_dir) if idb_dir else CHAT_IDB_DIR
    res = {"context_window": None, "models": []}
    try:
        import idb_reader
        res = idb_reader.scan_chat_idb(idb_dir)
    except Exception:
        pass
    if not res.get("context_window") and not res.get("models") and idb_dir.is_dir():
        # 兜底：未压缩的 .log 文件里直接找明文 JSON
        last = None
        models = Counter()
        model_latest = {}
        write_order = 0
        for p in sorted((x for x in idb_dir.glob("*.log") if x.is_file()), key=lambda x: x.name):
            try:
                data = p.read_bytes()
            except OSError:
                continue
            for m in _CWU_RE.finditer(data):
                sp, msg, sk, tl, tw = (int(x) for x in m.groups())
                last = {"system_prompt": sp, "messages": msg, "skills": sk, "tools": tl,
                        "total_window_size": tw}
            for m in re.finditer(rb"model_name", data):
                s = _v8_string(data, m.end())
                if s and _MODEL_NAME_RE.match(s):
                    models[s] += 1
                    write_order += 1
                    model_latest[s] = write_order
        if last:
            used = last["system_prompt"] + last["messages"] + last["skills"] + last["tools"]
            last["used"] = used
            last["pct"] = round(100.0 * used / last["total_window_size"], 1) if last["total_window_size"] else None
            res["context_window"] = last
        if models:
            names = sorted(models, key=lambda k: (model_latest.get(k, -1), models[k]), reverse=True)[:10]
            res["models"] = [{"name": k, "count": models[k]} for k in names]
    return res


def load_pricing() -> dict:
    try:
        return json.loads(PRICING_FILE.read_text(encoding="utf-8"))
    except Exception:
        return {"currency": "CNY", "models": {}}


def estimate_cost(session: dict, model_name: str | None, pricing: dict) -> dict | None:
    """费用估算 = 累计输入(占位估算) × 输入单价 + 模型输出 × 输出单价。非官方账单。"""
    if not model_name:
        return None
    models = (pricing or {}).get("models") or {}
    entry = models.get(model_name) or models.get("*")
    if not entry:
        entry = next((v for k, v in models.items() if k != "*" and v), None)
    if not entry:
        return None
    in_price = float(entry.get("input", 0) or 0)
    out_price = float(entry.get("output", 0) or 0)
    in_tok = session.get("billed_input_tokens", 0)
    out_tok = session.get("model_out_tokens", 0)
    cost = in_tok / 1e6 * in_price + out_tok / 1e6 * out_price
    return {
        "model": model_name,
        "input_tokens": in_tok,
        "output_tokens": out_tok,
        "input_price": in_price,
        "output_price": out_price,
        "cost": round(cost, 4),
        "currency": (pricing or {}).get("currency", "CNY"),
        "note": (pricing or {}).get("note", "按配置单价估算，非官方账单"),
    }

CJK_RE = re.compile(r"[\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]")


def est_tokens(text) -> int:
    """粗略 token 估算：CJK 字符按 1 token/字，其他字符按 4 字符/token。仅用于相对比较。"""
    if not text:
        return 0
    if not isinstance(text, str):
        try:
            text = json.dumps(text, ensure_ascii=False)
        except Exception:
            text = str(text)
    cjk = len(CJK_RE.findall(text))
    other = max(0, len(text) - cjk)
    return int(round(cjk + other / 4.0))


def _fmt_ts(path: Path) -> str:
    try:
        ts = path.stat().st_mtime
        return datetime.fromtimestamp(ts).strftime("%Y-%m-%d %H:%M:%S")
    except OSError:
        return ""


def _read_text(path: Path, limit: int | None = None) -> str:
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as f:
            return f.read(limit) if limit else f.read()
    except OSError:
        return ""


def _preview(text: str, n: int = 90) -> str:
    t = re.sub(r"\s+", " ", (text or "")).strip()
    return t[:n] + ("…" if len(t) > n else "")


def scan_agent(agent_dir: Path, context_limit: int) -> dict | None:
    traj = agent_dir / "system" / "trajectory.jsonl"
    if not traj.exists():
        return None

    timeline: list[dict] = []
    tool_names: dict[str, str] = {}
    tool_stats: dict[str, dict] = {}
    cum = 0
    cum_curve: list[int] = []
    assistant_turns = 0
    tool_call_count = 0
    user_msgs = 0
    tool_result_msgs = 0
    model_out_tokens = 0
    billed_input_tokens = 0
    images = 0
    top_items: list[dict] = []

    for idx, line in enumerate(_read_text(traj).splitlines()):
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
        msg_tokens = est_tokens(content) if content else 0
        call_tokens = 0
        names = []
        for tc in tcalls:
            fn = (tc or {}).get("function") or {}
            name = fn.get("name", "?")
            names.append(name)
            args = fn.get("arguments")
            a_txt = args if isinstance(args, str) else json.dumps(args or {}, ensure_ascii=False)
            t = est_tokens(a_txt)
            call_tokens += t
            st = tool_stats.setdefault(name, {"name": name, "calls": 0, "arg_tokens": 0, "result_tokens": 0})
            st["calls"] += 1
            st["arg_tokens"] += t
            if tc.get("id"):
                tool_names[tc["id"]] = name
        images += len(msg.get("image_link_list") or [])

        total_tokens = msg_tokens + call_tokens
        if role == "assistant":
            assistant_turns += 1
            model_out_tokens += total_tokens
            billed_input_tokens += cum
        elif role == "user":
            user_msgs += 1
        elif role == "tool":
            tool_result_msgs += 1
            tcid = msg.get("tool_call_id")
            name = tool_names.get(tcid)
            if name:
                tool_stats[name]["result_tokens"] += total_tokens

        cum += total_tokens
        cum_curve.append(cum)

        entry = {
            "step": assistant_turns if role == "assistant" else None,
            "index": idx,
            "role": role,
            "tokens": total_tokens,
            "cum_tokens": cum,
            "tools": names,
            "preview": _preview(content if isinstance(content, str) else ("[tool_calls] " + ",".join(names))),
        }
        timeline.append(entry)
        if total_tokens > 0:
            top_items.append({
                "label": f"#{idx} {role}" + (f" · {','.join(names)}" if names else ""),
                "role": role,
                "tokens": total_tokens,
                "preview": entry["preview"],
            })

    # system 文件（assignment / memory / board / findings 等）
    sys_files: list[dict] = []
    sys_dir = agent_dir / "system"
    for p in sorted(sys_dir.rglob("*")):
        if p.is_file() and p != traj and "tool-results" not in p.parts and "poll-monitors" not in p.parts:
            size = p.stat().st_size
            if size == 0:
                continue
            sys_files.append({"name": str(p.relative_to(agent_dir)), "bytes": size,
                              "est_tokens": est_tokens(_read_text(p))})
    # 会话级文件（memory / board / socket）
    sess_dir = agent_dir.parent.parent
    for extra in [sess_dir / "board.md", sess_dir / "memory" / "MEMORY.md",
                  agent_dir / "socket" / "findings.jsonl"]:
        if extra.is_file() and extra.stat().st_size > 0:
            sys_files.append({"name": str(extra.relative_to(sess_dir)), "bytes": extra.stat().st_size,
                              "est_tokens": est_tokens(_read_text(extra))})

    # tool-results 落盘的大文件（通常被 trajectory 截断，这里给出真实占用）
    tool_result_files = []
    tr_dir = sys_dir / "tool-results"
    if tr_dir.is_dir():
        for p in sorted(tr_dir.glob("*")):
            if p.is_file():
                tool_result_files.append({"name": p.name, "bytes": p.stat().st_size,
                                          "est_tokens": est_tokens(_read_text(p))})

    total_calls = sum(s["calls"] for s in tool_stats.values())
    context_tokens = cum + sum(f["est_tokens"] for f in sys_files)
    top_items.sort(key=lambda x: -x["tokens"])
    tool_list = sorted(tool_stats.values(), key=lambda x: (-x["calls"], -x["arg_tokens"]))

    # 每步 token（assistant 输出 + 紧随其后的 tool 结果），用于柱状图
    steps = []
    cur = None
    for e in timeline:
        if e["role"] == "assistant":
            cur = {"step": len(steps) + 1, "assistant_tokens": e["tokens"], "tool_tokens": 0, "cum": e["cum_tokens"]}
            steps.append(cur)
        elif e["role"] == "tool" and cur is not None:
            cur["tool_tokens"] += e["tokens"]
            cur["cum"] = e["cum_tokens"]

    return {
        "agent": agent_dir.name,
        "session": sess_dir.name,
        "traj_path": str(traj),
        "last_active": _fmt_ts(traj),
        "traj_bytes": traj.stat().st_size,
        "assistant_turns": assistant_turns,
        "user_messages": user_msgs,
        "tool_result_messages": tool_result_msgs,
        "tool_calls": total_calls,
        "images": images,
        "model_out_tokens": model_out_tokens,
        "billed_input_tokens": billed_input_tokens,
        "conversation_tokens": cum,
        "context_tokens": context_tokens,
        "context_limit": context_limit,
        "context_pct": round(100.0 * context_tokens / context_limit, 1) if context_limit else None,
        "sys_files": sys_files,
        "tool_result_files": tool_result_files,
        "tool_stats": tool_list,
        "steps": steps,
        "cum_curve": cum_curve,
        "top_items": top_items[:15],
        "timeline": timeline[-40:],
    }


def collect(sessions_dir: Path, context_limit: int = 128000) -> dict:
    sessions = []
    if sessions_dir.is_dir():
        for sess in sorted(sessions_dir.iterdir()):
            if not sess.is_dir():
                continue
            agents_root = sess / "agents"
            if not agents_root.is_dir():
                continue
            for agent_dir in sorted(agents_root.iterdir()):
                if not agent_dir.is_dir():
                    continue
                info = scan_agent(agent_dir, context_limit)
                if info:
                    sessions.append(info)
    official = scan_chat_db()
    pricing = load_pricing()
    primary_model = official["models"][0]["name"] if official["models"] else None
    for s in sessions:
        s["model"] = primary_model
        s["cost_est"] = estimate_cost(s, primary_model, pricing)
    totals = {
        "sessions": len({s["session"] for s in sessions}),
        "agents": len(sessions),
        "est_tokens": sum(s["context_tokens"] for s in sessions),
        "turns": sum(s["assistant_turns"] for s in sessions),
        "tool_calls": sum(s["tool_calls"] for s in sessions),
    }
    return {
        "generated_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "sessions_dir": str(sessions_dir),
        "context_limit": context_limit,
        "totals": totals,
        "official": official,
        "pricing": pricing,
        "sessions": sessions,
    }


def print_report(data: dict) -> None:
    print(f"Doubao Powertools · 扫描自 {data['sessions_dir']}")
    print(f"生成时间 {data['generated_at']} · 上下文上限假设 {data['context_limit']:,} tokens（可调）")
    t = data["totals"]
    print(f"会话 {t['sessions']} · Agent {t['agents']} · 估算总 Token {t['est_tokens']:,} · 轮次 {t['turns']} · 工具调用 {t['tool_calls']}")
    for s in data["sessions"]:
        print("\n" + "=" * 72)
        print(f"会话 {s['session']} / {s['agent']}   最近活动 {s['last_active']}")
        print(f"  上下文估算: {s['context_tokens']:,} tokens ({s['context_pct']}% of {s['context_limit']:,})")
        print(f"  对话轮次 {s['assistant_turns']} · 工具调用 {s['tool_calls']} · 用户消息 {s['user_messages']} · 图片 {s['images']}")
        print(f"  模型输出估算 {s['model_out_tokens']:,} tokens · 轨迹文件 {s['traj_bytes']:,} bytes")
        print("  工具调用 Top:")
        for st in s["tool_stats"][:10]:
            print(f"    - {st['name']:<22} {st['calls']:>3} 次  入参~{st['arg_tokens']:,} tok  结果~{st['result_tokens']:,} tok")
        print("  上下文占用 Top:")
        for it in s["top_items"][:6]:
            print(f"    - {it['label']:<28} ~{it['tokens']:,} tok  {it['preview'][:50]}")
        print("  上下文增长(每步累计): " + " → ".join(f"{x:,}" for x in s["cum_curve"][::max(1, len(s['cum_curve']) // 10)][:12]))
    print("\n提示：这里只是本地估算，真实点数/额度请在客户端左下角头像 → 额度状态 查看。")


def make_handler(sessions_dir: Path, context_limit: int):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, fmt, *args):  # 静默访问日志
            pass

        def _send(self, code: int, body: bytes, ctype: str):
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            path = self.path.split("?")[0]
            if path in ("/", "/index.html"):
                html = DASHBOARD.read_text(encoding="utf-8") if DASHBOARD.exists() else \
                    "<h1>dashboard.html 缺失</h1>"
                self._send(200, html.encode("utf-8"), "text/html; charset=utf-8")
            elif path == "/api/data":
                lc = self.path.split("limit=")
                limit = context_limit
                if len(lc) == 2:
                    try:
                        limit = max(1000, int(lc[1].split("&")[0]))
                    except ValueError:
                        pass
                body = json.dumps(collect(sessions_dir, limit), ensure_ascii=False)
                self._send(200, body.encode("utf-8"), "application/json; charset=utf-8")
            else:
                self._send(404, b"not found", "text/plain")

    return Handler


def main():
    ap = argparse.ArgumentParser(description="Doubao Powertools - 豆包工作本地用量/上下文面板")
    sub = ap.add_subparsers(dest="cmd", required=True)

    rp = sub.add_parser("report", help="在终端输出用量摘要")
    rp.add_argument("--json", action="store_true", help="输出 JSON")
    rp.add_argument("--context-limit", type=int, default=128000)
    rp.add_argument("--sessions-dir", default=str(DEFAULT_SESSIONS_DIR))

    sp = sub.add_parser("serve", help="启动本地看板服务")
    sp.add_argument("--port", type=int, default=8787)
    sp.add_argument("--open", action="store_true", help="启动后自动打开浏览器")
    sp.add_argument("--context-limit", type=int, default=128000)
    sp.add_argument("--sessions-dir", default=str(DEFAULT_SESSIONS_DIR))

    args = ap.parse_args()
    sessions_dir = Path(args.sessions_dir)

    if args.cmd == "report":
        data = collect(sessions_dir, args.context_limit)
        if args.json:
            print(json.dumps(data, ensure_ascii=False, indent=2))
        else:
            print_report(data)
        return

    if args.cmd == "serve":
        srv = ThreadingHTTPServer(("127.0.0.1", args.port), make_handler(sessions_dir, args.context_limit))
        url = f"http://127.0.0.1:{args.port}/"
        print(f"Doubao Powertools 已启动: {url}  (Ctrl+C 退出)")
        if args.open:
            threading.Timer(0.6, lambda: webbrowser.open(url)).start()
        try:
            srv.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()