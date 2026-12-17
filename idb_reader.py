#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
只读解析豆包工作聊天 IndexedDB（Chromium 的 LevelDB）目录。

背景：IndexedDB 的数据库比较器是 idb_cmp1，且 .ldb 文件是 Snappy 压缩的 SSTable，
普通工具/正则直接 grep 不到；这里用纯 Python 解析 LevelDB SSTable + Snappy 解压 + WAL 记录，
按写入序号取最新的 `context_window_usage` 和 `model_name`。
"""
from __future__ import annotations

import json
import os
import re
from pathlib import Path

DEFAULT_PREFS_FILE = (
    Path(os.environ.get("LOCALAPPDATA", Path.home() / "AppData" / "Local"))
    / "DoubaoWork"
    / "User Data"
    / "Default"
    / "Preferences"
)

_CWU_RE = re.compile(
    rb'\{"system_prompt":(\d+),"messages":(\d+),"skills":(\d+),"tools":(\d+),"total_window_size":(\d+)\}'
)
_MODEL_NAME_RE = re.compile(r"^[A-Za-z0-9\u4e00-\u9fff][A-Za-z0-9\u4e00-\u9fff ._\-/+()]{1,38}$")
_TABLE_MAGIC = b"\x57\xfb\x80\x8b\x24\x75\x47\xdb"


def _varint(buf: bytes, i: int):
    result, shift = 0, 0
    while True:
        b = buf[i]
        i += 1
        result |= (b & 0x7F) << shift
        if not (b & 0x80):
            break
        shift += 7
    return result, i


def snappy_decompress(data: bytes) -> bytes:
    """纯 Python 的 Snappy 原始格式解压（LevelDB 块用）。"""
    i = 0
    length, i = _varint(data, i)
    out = bytearray()
    n = len(data)
    while i < n:
        tag = data[i]
        i += 1
        t = tag & 0x03
        if t == 0:  # literal
            ln = tag >> 2
            if ln < 60:
                ln += 1
            else:
                extra = ln - 59
                ln = int.from_bytes(data[i:i + extra], "little") + 1
                i += extra
            out += data[i:i + ln]
            i += ln
        else:
            if t == 1:  # copy with 1-byte offset
                ln = ((tag >> 2) & 0x07) + 4
                off = ((tag >> 5) << 8) | data[i]
                i += 1
            elif t == 2:  # copy with 2-byte offset
                ln = (tag >> 2) + 1
                off = int.from_bytes(data[i:i + 2], "little")
                i += 2
            else:  # copy with 4-byte offset
                ln = (tag >> 2) + 1
                off = int.from_bytes(data[i:i + 4], "little")
                i += 4
            start = len(out) - off
            if off >= ln:
                out += out[start:start + ln]
            else:
                for _ in range(ln):
                    out.append(out[-off])
    return bytes(out[:length])


def _read_block(data: bytes, off: int, size: int) -> bytes:
    raw = data[off:off + size]
    ctype = data[off + size]
    if ctype == 0:
        return raw
    if ctype == 1:
        return snappy_decompress(raw)
    raise ValueError(f"unsupported block compression type {ctype}")


def _parse_block(block: bytes):
    num = int.from_bytes(block[-4:], "little")
    end = len(block) - 4 - num * 4
    i, key, out = 0, b"", []
    while i < end:
        shared, i = _varint(block, i)
        non_shared, i = _varint(block, i)
        vlen, i = _varint(block, i)
        key = key[:shared] + block[i:i + non_shared]
        i += non_shared
        val = block[i:i + vlen]
        i += vlen
        out.append((key, val))
    return out


def _iter_ldb(path: Path):
    """产出 (seq, value) —— leveldb SSTable 里的每个 key-value。"""
    data = path.read_bytes()
    if len(data) < 48 or data[-8:] != _TABLE_MAGIC:
        return
    footer = data[-48:]
    i = 0
    _mi_off, i = _varint(footer, i)
    _mi_size, i = _varint(footer, i)
    idx_off, i = _varint(footer, i)
    idx_size, i = _varint(footer, i)
    index_block = _read_block(data, idx_off, idx_size)
    for _k, handle in _parse_block(index_block):
        bh_off, j = _varint(handle, 0)
        bh_size, j = _varint(handle, j)
        try:
            block = _read_block(data, bh_off, bh_size)
            for ikey, val in _parse_block(block):
                seq = int.from_bytes(ikey[-8:], "little") >> 8
                yield seq, val
        except Exception:
            continue


def _iter_log(path: Path):
    """产出 (seq, value) —— leveldb WAL(.log) WriteBatch 里的每条写入。"""
    data = path.read_bytes()
    BLOCK = 32768
    pos = 0
    buf = b""
    while pos + 7 <= len(data):
        block_off = pos % BLOCK
        if BLOCK - block_off < 7:
            pos += BLOCK - block_off
            continue
        length = int.from_bytes(data[pos + 4:pos + 6], "little")
        typ = data[pos + 6]
        payload = data[pos + 7:pos + 7 + length]
        pos += 7 + length
        if typ == 0:
            continue
        if typ == 1:
            rec = payload
        elif typ == 2:
            buf = bytearray(payload)
            continue
        elif typ == 3:
            buf += payload
            continue
        elif typ == 4:
            buf += payload
            rec = bytes(buf)
            buf = b""
        else:
            continue
        if len(rec) < 12:
            continue
        batch_seq = int.from_bytes(rec[0:8], "little")
        count = int.from_bytes(rec[8:12], "little")
        p, k = 12, 0
        while p < len(rec) and k < count:
            tag = rec[p]
            p += 1
            try:
                klen, p = _varint(rec, p)
                p += klen
                if tag == 1:
                    vlen, p = _varint(rec, p)
                    val = rec[p:p + vlen]
                    p += vlen
                    yield batch_seq + k, val
            except Exception:
                break
            k += 1


def _v8_string(blob: bytes, i: int):
    if i >= len(blob):
        return None
    b = blob[i]
    if b == 0x22:  # one-byte string
        j = i + 1
        if j >= len(blob):
            return None
        n = blob[j]
        j += 1
        raw = blob[j:j + n]
        if len(raw) == n and all(32 <= c < 127 for c in raw):
            return raw.decode("ascii", "ignore")
    elif b == 0x63:  # two-byte string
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


def scan_chat_idb(idb_dir: Path) -> dict:
    """返回 {"context_window": {...}|None, "models": [{"name","count"}]}"""
    idb_dir = Path(idb_dir)
    best_seq, best_cw = -1, None
    models: dict[str, int] = {}
    model_latest: dict[str, int] = {}

    def _accept_cw(seq, d):
        nonlocal best_seq, best_cw
        if seq < best_seq:
            return
        sp, msg, sk, tl, tw = (int(d[k]) for k in ("system_prompt", "messages", "skills", "tools",
                                                   "total_window_size"))
        best_seq = seq
        best_cw = {"system_prompt": sp, "messages": msg, "skills": sk,
                   "tools": tl, "total_window_size": tw}

    def handle(seq: int, val: bytes):
        # 1) 明文 JSON
        for m in _CWU_RE.finditer(val):
            sp, msg, sk, tl, tw = (int(x) for x in m.groups())
            _accept_cw(seq, {"system_prompt": sp, "messages": msg, "skills": sk,
                             "tools": tl, "total_window_size": tw})
        # 2) 被 snappy 压缩过的 JSON 字符串（Chromium 会对 IndexedDB 里较长的字符串值做压缩）
        if b"context_window_usage" in val:
            pos = 0
            while True:
                idx = val.find(b"context_window_usage", pos)
                if idx < 0:
                    break
                pos = idx + 20
                j = val.find(b"{", idx)
                if j < 0:
                    continue
                for start in (j - 2, j - 1, j):
                    if start < 0:
                        continue
                    try:
                        out = snappy_decompress(val[start:start + 512])
                        d = json.loads(out.decode("utf-8"))
                        if isinstance(d, dict) and "system_prompt" in d and "total_window_size" in d:
                            _accept_cw(seq, d)
                            break
                    except Exception:
                        continue
        seen = set()
        for m in re.finditer(rb"model_name", val):
            s = _v8_string(val, m.end())
            if s and _MODEL_NAME_RE.match(s) and s not in seen:
                seen.add(s)
                models[s] = models.get(s, 0) + 1
                # 记录该模型最后一次写入的 LevelDB 序号，用于「按最新使用」排序
                if seq > model_latest.get(s, -1):
                    model_latest[s] = seq

    if idb_dir.is_dir():
        files = sorted((p for p in idb_dir.glob("*") if p.is_file() and not p.name.startswith("LOCK")),
                       key=lambda p: p.name)
        for p in files:
            try:
                if p.suffix == ".ldb":
                    for seq, val in _iter_ldb(p):
                        handle(seq, val)
                elif p.suffix == ".log":
                    for seq, val in _iter_log(p):
                        handle(seq, val)
            except Exception:
                continue

    cw = None
    if best_cw:
        used = best_cw["system_prompt"] + best_cw["messages"] + best_cw["skills"] + best_cw["tools"]
        cw = dict(best_cw)
        cw["used"] = used
        cw["pct"] = round(100.0 * used / cw["total_window_size"], 1) if cw["total_window_size"] else None
    # 最新写入的模型排在第一位：客户端切换模型后，面板自动跟随最新记录
    model_list = sorted(models.items(),
                        key=lambda kv: (model_latest.get(kv[0], -1), kv[1]),
                        reverse=True)[:10]
    return {
        "context_window": cw,
        "models": [{"name": k, "count": v, "last_seq": model_latest.get(k, -1)}
                   for k, v in model_list],
    }


_MULT_RE = re.compile(r"(\d+(?:\.\d+)?)\s*[xX×]")


def _iter_strings(obj):
    """递归产出 JSON 结构里的所有字符串（只用于查找客户端缓存的模型目录）。"""
    if isinstance(obj, str):
        yield obj
    elif isinstance(obj, dict):
        for v in obj.values():
            yield from _iter_strings(v)
    elif isinstance(obj, list):
        for v in obj:
            yield from _iter_strings(v)


def _find_mode_select_data(prefs: dict) -> dict | None:
    """在 Chrome Preferences 的 saman.local_storage_for_web 缓存里找到 modeSelectData。"""
    # 首选已知路径：saman.local_storage_for_web.frontend-request-cache
    try:
        ls = (prefs.get("saman") or {}).get("local_storage_for_web") or {}
        cache = ls.get("frontend-request-cache")
        if isinstance(cache, str):
            cache = json.loads(cache)
        if isinstance(cache, dict):
            for v in cache.values():
                if not isinstance(v, dict):
                    continue
                data = v.get("data")
                if isinstance(data, dict) and isinstance(data.get("modeSelectData"), dict):
                    d = data["modeSelectData"]
                    if isinstance(d.get("menuConfV2"), dict):
                        return d
    except Exception:
        pass
    # 兜底：Preferences 结构变化时，递归找带 modeSelectData 的 JSON 字符串
    try:
        for s in _iter_strings(prefs):
            if "modeSelectData" not in s or len(s) > 2_000_000:
                continue
            try:
                obj = json.loads(s)
            except Exception:
                continue
            stack = [obj]
            while stack:
                x = stack.pop()
                if isinstance(x, dict):
                    d = x.get("modeSelectData")
                    if isinstance(d, dict) and isinstance(d.get("menuConfV2"), dict):
                        return d
                    stack.extend(x.values())
                elif isinstance(x, list):
                    stack.extend(x)
    except Exception:
        pass
    return None


def parse_model_catalog(mode_select_data: dict) -> list[dict]:
    """从 modeSelectData.menuConfV2.mode_list 解析豆包模型目录。
    返回 [{key, name, multiplier, tags, note, memory_profile, context_window, modes, default}]。"""
    menu = (
        ((mode_select_data or {}).get("menuConfV2") or {})
        .get("mode_list") or {}
    ).get("item_list") or []
    out: list[dict] = []
    seen: set[str] = set()
    for mode in menu:
        if not isinstance(mode, dict):
            continue
        default_key = str(((mode.get("default_model") or {}).get("model_item_key")) or "")
        for it in (((mode.get("model_list") or {}).get("item_list")) or []):
            if not isinstance(it, dict):
                continue
            key = str(it.get("model_item_key") or "").strip()
            name = str(it.get("name") or "").strip()
            if not key or not name or key in seen:
                continue
            seen.add(key)
            tags: list[str] = []
            note: list[str] = []
            multiplier = None
            for t in (it.get("tag_list") or []):
                txt = t.get("text") if isinstance(t, dict) else str(t)
                if not txt:
                    continue
                txt = str(txt).strip()
                if txt:
                    tags.append(txt)
                m = _MULT_RE.search(txt)
                if m:
                    try:
                        val = float(m.group(1))
                        if multiplier is None:
                            multiplier = val
                    except Exception:
                        pass
                elif txt and txt not in note:
                    note.append(txt)
            extra = it.get("model_extra_params") or {}
            try:
                win = int(str(extra.get("total_window_size") or 0)) or None
            except Exception:
                win = None
            out.append({
                "key": key,
                "name": name,
                "multiplier": multiplier,
                "tags": tags,
                "note": " · ".join(note),
                "memory_profile": extra.get("memory_profile"),
                "context_window": win,
                "modes": it.get("conversation_mode_list") or [],
                "default": key == default_key,
            })
    return out


def scan_model_catalog(prefs_file: Path | None = None) -> list[dict]:
    """只读读取豆包工作 Preferences 中缓存的模型列表（名称 / 倍率 / 上下文窗口）。"""
    path = Path(prefs_file) if prefs_file else DEFAULT_PREFS_FILE
    try:
        prefs = json.loads(path.read_text(encoding="utf-8", errors="ignore"))
    except Exception:
        return []
    data = _find_mode_select_data(prefs)
    return parse_model_catalog(data) if data else []


def _norm_model(s: str) -> str:
    return re.sub(r"\s+", " ", str(s or "")).strip().lower()


def match_model_catalog(model_name: str | None, catalog: list[dict] | None) -> dict | None:
    """把客户端当前 model_name 自动匹配到豆包模型目录条目。"""
    if not model_name or not catalog:
        return None
    n = _norm_model(model_name)
    if not n:
        return None
    for c in catalog:
        if _norm_model(c.get("name")) == n:
            return c
    for c in catalog:
        if _norm_model(c.get("key")) == n:
            return c
    # 名称带后缀/前缀时做一次包含匹配，优先更长的名字，避免 "Kimi K3" 抢 "Kimi K3.1 Pro"
    cands = [c for c in catalog if _norm_model(c.get("name")) and
             (_norm_model(c.get("name")) in n or n in _norm_model(c.get("name")))]
    if cands:
        return max(cands, key=lambda c: len(_norm_model(c.get("name"))))
    return None


if __name__ == "__main__":
    import json
    import os
    d = Path(os.environ["LOCALAPPDATA"]) / "DoubaoWork/User Data/Default/IndexedDB/chrome_doubaowork-chat_0.indexeddb.leveldb"
    print(json.dumps(scan_chat_idb(d), ensure_ascii=False, indent=2))
    print(json.dumps(scan_model_catalog(), ensure_ascii=False, indent=2))