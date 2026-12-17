//! 只读解析豆包工作聊天 IndexedDB（Chromium LevelDB：`.ldb` SSTable + `.log` WAL）
//! 以及 `Preferences` 中缓存的豆包模型目录（名称 / 倍率 / 上下文窗口）。
//!
//! v2 重构点：原生 `snap` crate 解压 Snappy（替代纯 Python 循环）；按文件 `mtime + size`
//! 缓存每个 `.ldb` 的解析结果，只重扫发生变化的活跃文件。

use crate::types::{CatalogItem, ContextWindow, IdbScan, ModelInfo};
use regex::bytes::Regex as BytesRegex;
use regex::Regex;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

const TABLE_MAGIC: [u8; 8] = [0x57, 0xfb, 0x80, 0x8b, 0x24, 0x75, 0x47, 0xdb];

fn cwu_re() -> &'static BytesRegex {
    static RE: OnceLock<BytesRegex> = OnceLock::new();
    RE.get_or_init(|| {
        BytesRegex::new(
            r#"\{"system_prompt":(\d+),"messages":(\d+),"skills":(\d+),"tools":(\d+),"total_window_size":(\d+)\}"#,
        )
        .expect("cwu regex")
    })
}

fn model_name_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"^[A-Za-z0-9\u{4e00}-\u{9fff}][A-Za-z0-9\u{4e00}-\u{9fff} ._\-/+()]{1,38}$")
            .expect("model name regex")
    })
}

fn mult_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(\d+(?:\.\d+)?)\s*[xX×]").expect("mult regex"))
}

// ---------------------------------------------------------------------------
// 基础读取：varint / Snappy / LevelDB block
// ---------------------------------------------------------------------------

fn read_varint(buf: &[u8], i: &mut usize) -> Option<u64> {
    let mut result: u64 = 0;
    let mut shift: u32 = 0;
    loop {
        let b = *buf.get(*i)?;
        *i += 1;
        result |= ((b & 0x7f) as u64) << shift;
        if b & 0x80 == 0 {
            break;
        }
        shift += 7;
        if shift > 63 {
            return None;
        }
    }
    Some(result)
}

/// Snappy 原始格式解压（LevelDB block 使用同款格式，含开头的 varint 原始长度）。
/// 容忍尾部多余字节（LevelDB 块填充 / v1 固定截取 512 字节）：解满原始长度即停止并返回已消耗字节数。
pub fn snappy_decompress_prefix(data: &[u8]) -> Option<(Vec<u8>, usize)> {
    if data.is_empty() {
        return None;
    }
    let mut pos = 0usize;
    let mut ulen: u64 = 0;
    let mut shift = 0u32;
    loop {
        if pos >= data.len() || shift > 35 {
            return None;
        }
        let b = data[pos];
        pos += 1;
        ulen |= ((b & 0x7f) as u64) << shift;
        if b & 0x80 == 0 {
            break;
        }
        shift += 7;
    }
    if ulen > 32 * 1024 * 1024 {
        return None;
    }
    let ulen = ulen as usize;
    let mut out: Vec<u8> = Vec::with_capacity(ulen);
    while out.len() < ulen {
        if pos >= data.len() {
            return None;
        }
        let tag = data[pos];
        pos += 1;
        match tag & 0b11 {
            0 => {
                // literal
                let lc = (tag >> 2) as usize;
                let len = if lc < 60 {
                    lc + 1
                } else {
                    let extra = lc - 59; // 1..=4
                    if pos + extra > data.len() {
                        return None;
                    }
                    let mut l: usize = 0;
                    for i in 0..extra {
                        l |= (data[pos + i] as usize) << (8 * i);
                    }
                    pos += extra;
                    l + 1
                };
                if pos + len > data.len() || out.len() + len > ulen {
                    return None;
                }
                out.extend_from_slice(&data[pos..pos + len]);
                pos += len;
            }
            t => {
                let (len, offset) = match t {
                    1 => {
                        if pos >= data.len() {
                            return None;
                        }
                        let len = (((tag >> 2) & 0b111) as usize) + 4;
                        let offset = (((tag >> 5) as usize) << 8) | data[pos] as usize;
                        pos += 1;
                        (len, offset)
                    }
                    2 => {
                        if pos + 2 > data.len() {
                            return None;
                        }
                        let len = ((tag >> 2) as usize) + 1;
                        let offset = data[pos] as usize | ((data[pos + 1] as usize) << 8);
                        pos += 2;
                        (len, offset)
                    }
                    _ => {
                        if pos + 4 > data.len() {
                            return None;
                        }
                        let len = ((tag >> 2) as usize) + 1;
                        let offset = u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]) as usize;
                        pos += 4;
                        (len, offset)
                    }
                };
                if offset == 0 || offset > out.len() || out.len() + len > ulen {
                    return None;
                }
                // 逐字节复制：天然支持 len > offset 的重叠拷贝
                let start = out.len() - offset;
                for i in 0..len {
                    let b = out[start + i];
                    out.push(b);
                }
            }
        }
    }
    Some((out, pos))
}

pub fn snappy_decompress(data: &[u8]) -> Option<Vec<u8>> {
    snappy_decompress_prefix(data).map(|(v, _)| v)
}

fn read_block(data: &[u8], off: usize, size: usize) -> Option<Vec<u8>> {
    let end = off.checked_add(size)?;
    if end >= data.len() {
        return None;
    }
    let raw = &data[off..end];
    match data[end] {
        0 => Some(raw.to_vec()),
        1 => snappy_decompress(raw),
        _ => None,
    }
}

/// 解析一个 LevelDB block，返回 (key, value) 列表
fn parse_block(block: &[u8]) -> Vec<(Vec<u8>, Vec<u8>)> {
    let mut out: Vec<(Vec<u8>, Vec<u8>)> = Vec::new();
    if block.len() < 4 {
        return out;
    }
    let num = u32::from_le_bytes([block[block.len() - 4], block[block.len() - 3], block[block.len() - 2], block[block.len() - 1]]) as usize;
    let footer = 4usize.saturating_add(num.saturating_mul(4));
    if footer > block.len() {
        return out;
    }
    let end = block.len() - footer;
    let mut i = 0usize;
    let mut key: Vec<u8> = Vec::new();
    while i < end {
        let shared = match read_varint(block, &mut i) {
            Some(v) => v as usize,
            None => break,
        };
        let non_shared = match read_varint(block, &mut i) {
            Some(v) => v as usize,
            None => break,
        };
        let vlen = match read_varint(block, &mut i) {
            Some(v) => v as usize,
            None => break,
        };
        if i + non_shared + vlen > block.len() {
            break;
        }
        let mut k = Vec::with_capacity(shared + non_shared);
        if shared <= key.len() {
            k.extend_from_slice(&key[..shared]);
        }
        k.extend_from_slice(&block[i..i + non_shared]);
        i += non_shared;
        let val = block[i..i + vlen].to_vec();
        i += vlen;
        key = k.clone();
        out.push((k, val));
    }
    out
}

/// 遍历 `.ldb` SSTable，回调 (seq, value)
pub fn iter_ldb<F: FnMut(u64, &[u8])>(data: &[u8], mut f: F) {
    if data.len() < 48 || data[data.len() - 8..] != TABLE_MAGIC {
        return;
    }
    let footer = &data[data.len() - 48..];
    let mut i = 0usize;
    let (Some(_meta_off), Some(_meta_size), Some(idx_off), Some(idx_size)) = (
        read_varint(footer, &mut i),
        read_varint(footer, &mut i),
        read_varint(footer, &mut i),
        read_varint(footer, &mut i),
    ) else {
        return;
    };
    let (Some(idx_off), Some(idx_size)) = (usize::try_from(idx_off).ok(), usize::try_from(idx_size).ok()) else {
        return;
    };
    let Some(index_block) = read_block(data, idx_off, idx_size) else {
        return;
    };
    for (_k, handle) in parse_block(&index_block) {
        let mut j = 0usize;
        let (Some(bh_off), Some(bh_size)) = (read_varint(&handle, &mut j), read_varint(&handle, &mut j)) else {
            continue;
        };
        let (Ok(bh_off), Ok(bh_size)) = (usize::try_from(bh_off), usize::try_from(bh_size)) else {
            continue;
        };
        let Some(block) = read_block(data, bh_off, bh_size) else {
            continue;
        };
        for (ikey, val) in parse_block(&block) {
            if ikey.len() < 8 {
                continue;
            }
            let tag = u64::from_le_bytes(ikey[ikey.len() - 8..].try_into().unwrap());
            let seq = tag >> 8;
            f(seq, &val);
        }
    }
}

/// 遍历 `.log` WAL 文件（WriteBatch），回调 (seq, value)
pub fn iter_log<F: FnMut(u64, &[u8])>(data: &[u8], mut f: F) {
    const BLOCK: usize = 32768;
    let mut pos = 0usize;
    let mut buf: Vec<u8> = Vec::new();
    while pos + 7 <= data.len() {
        let block_off = pos % BLOCK;
        if BLOCK - block_off < 7 {
            pos += BLOCK - block_off;
            continue;
        }
        let length = u16::from_le_bytes([data[pos + 4], data[pos + 5]]) as usize;
        let typ = data[pos + 6];
        let payload_end = (pos + 7 + length).min(data.len());
        let payload = &data[pos + 7..payload_end];
        pos += 7 + length;
        let rec: Vec<u8> = match typ {
            0 => continue,
            1 => payload.to_vec(),
            2 => {
                buf = payload.to_vec();
                continue;
            }
            3 => {
                buf.extend_from_slice(payload);
                continue;
            }
            4 => {
                buf.extend_from_slice(payload);
                std::mem::take(&mut buf)
            }
            _ => continue,
        };
        if rec.len() < 12 {
            continue;
        }
        let batch_seq = u64::from_le_bytes(rec[0..8].try_into().unwrap());
        let count = u32::from_le_bytes(rec[8..12].try_into().unwrap());
        let mut p = 12usize;
        let mut k = 0u32;
        while p < rec.len() && k < count {
            let tag = rec[p];
            p += 1;
            let Some(klen) = read_varint(&rec, &mut p) else { break };
            p += klen as usize;
            if tag == 1 {
                let Some(vlen) = read_varint(&rec, &mut p) else { break };
                let vlen = vlen as usize;
                if p + vlen > rec.len() {
                    break;
                }
                f(batch_seq + k as u64, &rec[p..p + vlen]);
                p += vlen;
            }
            k += 1;
        }
    }
}

// ---------------------------------------------------------------------------
// V8 序列化字符串
// ---------------------------------------------------------------------------

/// 解析 Chromium IndexedDB(V8 序列化) 里的单字节/双字节字符串值。
pub fn v8_string(blob: &[u8], i: usize) -> Option<String> {
    if i >= blob.len() {
        return None;
    }
    match blob[i] {
        0x22 => {
            // one-byte string: '"' + len + ascii
            let j = i + 1;
            let n = *blob.get(j)? as usize;
            let start = j + 1;
            if start + n > blob.len() {
                return None;
            }
            let raw = &blob[start..start + n];
            if raw.iter().all(|c| (32..127).contains(c)) {
                Some(String::from_utf8_lossy(raw).into_owned())
            } else {
                None
            }
        }
        0x63 => {
            // two-byte string: 'c' + byte-len + utf-16le（Chromium 这里存的是字节数，不是字符数）
            let j = i + 1;
            let n = *blob.get(j)? as usize;
            let start = j + 1;
            if n % 2 != 0 || start + n > blob.len() {
                return None;
            }
            let raw = &blob[start..start + n];
            let units: Vec<u16> = raw.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
            let s = String::from_utf16(&units).ok()?;
            if s.chars().all(|c| (c as u32) >= 32) {
                Some(s)
            } else {
                None
            }
        }
        _ => None,
    }
}

fn find_sub(hay: &[u8], needle: &[u8], from: usize) -> Option<usize> {
    if from >= hay.len() || needle.is_empty() {
        return None;
    }
    hay[from..].windows(needle.len()).position(|w| w == needle).map(|p| p + from)
}

// ---------------------------------------------------------------------------
// 文件级缓存扫描
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, Default)]
struct FileScan {
    best_seq: i64,
    cw: Option<ContextWindow>,
    /// name -> (count, last_seq)
    models: HashMap<String, (i64, i64)>,
    /// conversation_id -> (last_seq, 标题)
    titles: HashMap<String, (i64, String)>,
}

impl FileScan {
    fn accept_cw(&mut self, seq: i64, system_prompt: i64, messages: i64, skills: i64, tools: i64, total: i64) {
        if seq < self.best_seq {
            return;
        }
        self.best_seq = seq;
        let used = system_prompt + messages + skills + tools;
        let pct = if total > 0 { Some(((used as f64) * 100.0 / total as f64 * 10.0).round() / 10.0) } else { None };
        self.cw = Some(ContextWindow {
            system_prompt,
            messages,
            skills,
            tools,
            total_window_size: total,
            used,
            pct,
            cached: false,
        });
    }

    fn handle_value(&mut self, seq: u64, val: &[u8]) {
        let seq = seq as i64;
        // 1) 明文 JSON
        for m in cwu_re().captures_iter(val) {
            let g = |i: usize| -> i64 { m.get(i).and_then(|x| std::str::from_utf8(x.as_bytes()).ok()).and_then(|s| s.parse().ok()).unwrap_or(0) };
            self.accept_cw(seq, g(1), g(2), g(3), g(4), g(5));
        }
        // 2) 被 snappy 压缩过的 JSON 字符串
        if find_sub(val, b"context_window_usage", 0).is_some() {
            let mut pos = 0usize;
            while let Some(idx) = find_sub(val, b"context_window_usage", pos) {
                pos = idx + 20;
                let Some(j) = find_sub(val, b"{", idx) else { continue };
                for start in [j.saturating_sub(2), j.saturating_sub(1), j] {
                    let end = (start + 512).min(val.len());
                    if let Some(out) = snappy_decompress(&val[start..end]) {
                        if let Ok(v) = serde_json::from_slice::<Value>(&out) {
                            if let (Some(sp), Some(msg), Some(sk), Some(tl), Some(tw)) = (
                                v.get("system_prompt").and_then(|x| x.as_i64()),
                                v.get("messages").and_then(|x| x.as_i64()),
                                v.get("skills").and_then(|x| x.as_i64()),
                                v.get("tools").and_then(|x| x.as_i64()),
                                v.get("total_window_size").and_then(|x| x.as_i64()),
                            ) {
                                self.accept_cw(seq, sp, msg, sk, tl, tw);
                                break;
                            }
                        }
                    }
                }
            }
        }
        // 3) 模型名（`model_name` 后紧跟 V8 字符串）
        let mut seen: HashSet<String> = HashSet::new();
        let mut search_from = 0usize;
        while let Some(p) = find_sub(val, b"model_name", search_from) {
            let after = p + b"model_name".len();
            search_from = after;
            if let Some(s) = v8_string(val, after) {
                if model_name_re().is_match(&s) && seen.insert(s.clone()) {
                    let ent = self.models.entry(s).or_insert((0, -1));
                    ent.0 += 1;
                    if seq > ent.1 {
                        ent.1 = seq;
                    }
                }
            }
        }
        // 4) 会话标题（conversation-list 记录或会话实体记录：conversation_id/_id + name）
        {
            for (cid, name) in iter_conversation_names(val) {
                let name = name.trim().to_string();
                if name.is_empty() || name.chars().count() > 120 || name.chars().any(|c| (c as u32) < 32) {
                    continue;
                }
                match self.titles.get(&cid) {
                    Some((old_seq, _)) if *old_seq > seq => {}
                    _ => {
                        self.titles.insert(cid, (seq, name));
                    }
                }
            }
        }
    }
}

/// 带 (mtime, size) 文件缓存的 IndexedDB 扫描器
#[derive(Default)]
pub struct IdbScanner {
    cache: HashMap<PathBuf, (u64, u64, FileScan)>,
}

impl IdbScanner {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn clear(&mut self) {
        self.cache.clear();
    }

    pub fn scan(&mut self, idb_dir: &Path) -> IdbScan {
        if !idb_dir.is_dir() {
            return IdbScan::default();
        }
        let mut files: Vec<PathBuf> = std::fs::read_dir(idb_dir)
            .map(|rd| {
                rd.filter_map(|e| e.ok())
                    .map(|e| e.path())
                    .filter(|p| p.is_file())
                    .filter(|p| {
                        let name = p.file_name().and_then(|s| s.to_str()).unwrap_or("");
                        !name.starts_with("LOCK")
                    })
                    .filter(|p| matches!(p.extension().and_then(|s| s.to_str()), Some("ldb") | Some("log")))
                    .collect()
            })
            .unwrap_or_default();
        files.sort();
        // 清理已消失文件
        self.cache.retain(|k, _| files.contains(k));

        let mut best_seq: i64 = -1;
        let mut best_cw: Option<ContextWindow> = None;
        let mut models: HashMap<String, (i64, i64)> = HashMap::new();
        let mut titles: HashMap<String, (i64, String)> = HashMap::new();

        for path in files {
            let Ok(meta) = std::fs::metadata(&path) else { continue };
            let mtime = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_nanos() as u64)
                .unwrap_or(0);
            let size = meta.len();
            let need_scan = match self.cache.get(&path) {
                Some((m, s, _)) => *m != mtime || *s != size,
                None => true,
            };
            if need_scan {
                let mut fs = FileScan::default();
                if let Ok(data) = std::fs::read(&path) {
                    match path.extension().and_then(|s| s.to_str()) {
                        Some("ldb") => iter_ldb(&data, |seq, val| fs.handle_value(seq, val)),
                        Some("log") => iter_log(&data, |seq, val| fs.handle_value(seq, val)),
                        _ => {}
                    }
                }
                self.cache.insert(path.clone(), (mtime, size, fs));
            }
            if let Some((_, _, fs)) = self.cache.get(&path) {
                if let Some(cw) = &fs.cw {
                    if fs.best_seq >= best_seq {
                        best_seq = fs.best_seq;
                        best_cw = Some(cw.clone());
                    }
                }
                for (name, (cnt, last)) in &fs.models {
                    let ent = models.entry(name.clone()).or_insert((0, -1));
                    ent.0 += *cnt;
                    if *last > ent.1 {
                        ent.1 = *last;
                    }
                }
                for (cid, (seq, title)) in &fs.titles {
                    match titles.get(cid) {
                        Some((old_seq, _)) if *old_seq > *seq => {}
                        _ => {
                            titles.insert(cid.clone(), (*seq, title.clone()));
                        }
                    }
                }
            }
        }

        let mut model_list: Vec<ModelInfo> = models
            .into_iter()
            .map(|(name, (count, last_seq))| ModelInfo { name, count, last_seq })
            .collect();
        model_list.sort_by(|a, b| (b.last_seq, b.count).cmp(&(a.last_seq, a.count)).then_with(|| a.name.cmp(&b.name)));
        model_list.truncate(10);
        let titles = titles.into_iter().map(|(cid, (_, t))| (cid, t)).collect();
        IdbScan { context_window: best_cw, models: model_list, titles }
    }
}

// ---------------------------------------------------------------------------
// 会话标题 → conversation_id（只读扫 IndexedDB）
// ---------------------------------------------------------------------------

/// Chromium 会把较大的 IndexedDB value 整体做 Snappy 压缩：
/// 结构为 varint(record_version) + `ff 11 02` + snappy stream。
/// 仅当完整 value 命中该包装时返回解压结果（记录标题等字符串在原值里是压缩态）。
fn unwrap_idb_value(val: &[u8]) -> Option<Vec<u8>> {
    let mut p = 0usize;
    read_varint(val, &mut p)?;
    if val.get(p) == Some(&0xff) && val.get(p + 1) == Some(&0x11) && val.get(p + 2) == Some(&0x02) {
        let (out, _used) = snappy_decompress_prefix(&val[p + 3..])?;
        return Some(out);
    }
    None
}

pub fn iter_conversation_names(raw_val: &[u8]) -> Vec<(String, String)> {
    // 两种真实记录形态：
    //  A) conversation-list：key = '"' + 0x0f + "conversation_id"，value = '"' + 0x11 + 17位数字
    //  B) 会话实体记录：`\_id"\x11` + 17位数字（字段顺序 _id → type → creator → name）
    // 注意 `_id` 不能误匹配 `conversation_id` / `thread_id` 后缀，要求前一个字节不是标识符字符。
    // 另外 value 可能是 Snappy 压缩包装（Chromium IDB 压缩），需先解包再扫描。
    let owned = unwrap_idb_value(raw_val);
    let val: &[u8] = owned.as_deref().unwrap_or(raw_val);
    let mut out: Vec<(String, String)> = Vec::new();
    for (needle, win, need_boundary) in [
        (&b"\x22\x0fconversation_id\x22\x11"[..], 240usize, false),
        (&b"_id\x22\x11"[..], 320usize, true),
    ] {
        let mut from = 0usize;
        while let Some(p) = find_sub(val, needle, from) {
            if need_boundary && p > 0 {
                let prev = val[p - 1];
                if prev.is_ascii_alphanumeric() || prev == b'_' {
                    from = p + 1;
                    continue;
                }
            }
            let cid_start = p + needle.len();
            if cid_start + 17 > val.len() {
                break;
            }
            let cid = String::from_utf8_lossy(&val[cid_start..cid_start + 17]).to_string();
            from = cid_start + 17;
            if !cid.chars().all(|c| c.is_ascii_digit()) {
                continue;
            }
            let tail_end = (cid_start + 17 + win).min(val.len());
            let tail = &val[cid_start + 17..tail_end];
            let mut search = 0usize;
            let mut decoded: Option<String> = None;
            while let Some(j) = find_sub(tail, b"name", search) {
                search = j + 4;
                if j > 0 {
                    let prev = tail[j - 1];
                    if prev.is_ascii_alphanumeric() || prev == b'_' {
                        continue;
                    }
                }
                let mut pos = cid_start + 17 + j + 4;
                while pos < val.len() && val[pos] == 0x00 {
                    pos += 1;
                }
                if pos >= val.len() {
                    continue;
                }
                let tag = val[pos];
                pos += 1;
                let mut n = match read_varint(val, &mut pos) {
                    Some(v) => v as usize,
                    None => continue,
                };
                let name = if tag == 0x22 {
                    if n == 0 || n > 200 || pos + n > val.len() {
                        continue;
                    }
                    let name: String = val[pos..pos + n].iter().map(|&b| b as char).collect();
                    name
                } else if tag == 0x63 {
                    // 注意：Chromium V8 序列化里 0x63 双字节字符串的长度字段是「字节数」
                    if n == 0 || n > 512 || n % 2 != 0 || pos + n > val.len() {
                        continue;
                    }
                    if n > 1024 {
                        n = 1024;
                    }
                    let units: Vec<u16> = val[pos..pos + n].chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
                    match String::from_utf16(&units) {
                        Ok(s) => s,
                        Err(_) => continue,
                    }
                } else {
                    continue;
                };
                let name = name.trim().to_string();
                if name.is_empty() || name.chars().any(|c| c.is_control()) {
                    continue;
                }
                decoded = Some(name);
                break;
            }
            let Some(name) = decoded else { continue };
            if let Some(existing) = out.iter_mut().find(|(c, _)| c == &cid) {
                existing.1 = name;
            } else {
                out.push((cid, name));
            }
        }
    }
    out
}

/// 在聊天 IndexedDB 里按会话标题精确匹配 conversation_id（只读扫描）
pub fn resolve_conversation_id(idb_dir: &Path, title: &str) -> Option<String> {
    if title.is_empty() || !idb_dir.is_dir() {
        return None;
    }
    let mut files: Vec<(std::time::SystemTime, PathBuf)> = std::fs::read_dir(idb_dir)
        .ok()?
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| p.is_file())
        .filter(|p| {
            let name = p.file_name().and_then(|s| s.to_str()).unwrap_or("");
            !name.starts_with("LOCK")
        })
        .filter(|p| matches!(p.extension().and_then(|s| s.to_str()), Some("ldb") | Some("log")))
        .filter_map(|p| {
            let m = std::fs::metadata(&p).ok()?.modified().ok()?;
            Some((m, p))
        })
        .collect();
    files.sort_by(|a, b| b.0.cmp(&a.0));
    let check = |val: &[u8]| -> Option<String> {
        let owned = unwrap_idb_value(val);
        let val: &[u8] = owned.as_deref().unwrap_or(val);
        if find_sub(val, b"_id", 0).is_none() {
            return None;
        }
        for (cid, name) in iter_conversation_names(val) {
            if name == title {
                return Some(cid);
            }
        }
        None
    };
    for (_, p) in files {
        let Ok(data) = std::fs::read(&p) else { continue };
        let mut found: Option<String> = None;
        match p.extension().and_then(|s| s.to_str()) {
            Some("ldb") => iter_ldb(&data, |_seq, val| {
                if found.is_none() {
                    found = check(val);
                }
            }),
            Some("log") => iter_log(&data, |_seq, val| {
                if found.is_none() {
                    found = check(val);
                }
            }),
            _ => {}
        }
        if found.is_some() {
            return found;
        }
    }
    None
}

// ---------------------------------------------------------------------------
// Preferences 模型目录
// ---------------------------------------------------------------------------

fn find_mode_select_data_in_value(root: &Value) -> Option<Value> {
    let mut stack: Vec<&Value> = vec![root];
    while let Some(x) = stack.pop() {
        match x {
            Value::Object(map) => {
                if let Some(msd) = map.get("modeSelectData") {
                    if msd.get("menuConfV2").map(|v| v.is_object()).unwrap_or(false) {
                        return Some(msd.clone());
                    }
                }
                for v in map.values() {
                    stack.push(v);
                }
            }
            Value::Array(arr) => {
                for v in arr {
                    stack.push(v);
                }
            }
            _ => {}
        }
    }
    None
}

fn collect_strings<'a>(v: &'a Value, out: &mut Vec<&'a str>) {
    match v {
        Value::String(s) => out.push(s.as_str()),
        Value::Object(m) => m.values().for_each(|x| collect_strings(x, out)),
        Value::Array(a) => a.iter().for_each(|x| collect_strings(x, out)),
        _ => {}
    }
}

/// 在 Chrome Preferences JSON 里找 `modeSelectData`
pub fn find_mode_select_data(prefs: &Value) -> Option<Value> {
    // 首选已知路径：saman.local_storage_for_web.frontend-request-cache
    if let Some(cache) = prefs
        .get("saman")
        .and_then(|s| s.get("local_storage_for_web"))
        .and_then(|l| l.get("frontend-request-cache"))
    {
        let parsed: Option<Value> = match cache {
            Value::String(s) => serde_json::from_str(s).ok(),
            Value::Object(_) => Some(cache.clone()),
            _ => None,
        };
        if let Some(Value::Object(map)) = parsed {
            for v in map.values() {
                if let Some(msd) = v
                    .get("data")
                    .and_then(|d| d.get("modeSelectData"))
                    .filter(|m| m.get("menuConfV2").map(|x| x.is_object()).unwrap_or(false))
                {
                    return Some(msd.clone());
                }
            }
        }
    }
    // 直接对象遍历
    if let Some(found) = find_mode_select_data_in_value(prefs) {
        return Some(found);
    }
    // 兜底：递归找带 modeSelectData 的 JSON 字符串
    let mut strings = Vec::new();
    collect_strings(prefs, &mut strings);
    for s in strings {
        if s.len() > 2_000_000 || !s.contains("modeSelectData") {
            continue;
        }
        let Ok(obj) = serde_json::from_str::<Value>(s) else { continue };
        if let Some(found) = find_mode_select_data_in_value(&obj) {
            return Some(found);
        }
    }
    None
}

/// 从 `modeSelectData.menuConfV2.mode_list` 解析豆包模型目录
pub fn parse_model_catalog(mode_select_data: &Value) -> Vec<CatalogItem> {
    let menu = mode_select_data
        .get("menuConfV2")
        .and_then(|m| m.get("mode_list"))
        .and_then(|m| m.get("item_list"))
        .and_then(|x| x.as_array())
        .cloned()
        .unwrap_or_default();
    let mut out: Vec<CatalogItem> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for mode in menu {
        let default_key = mode
            .get("default_model")
            .and_then(|d| d.get("model_item_key"))
            .and_then(|x| x.as_str())
            .unwrap_or("")
            .to_string();
        let items = mode
            .get("model_list")
            .and_then(|m| m.get("item_list"))
            .and_then(|x| x.as_array())
            .cloned()
            .unwrap_or_default();
        for it in items {
            let key = it.get("model_item_key").and_then(|x| x.as_str()).unwrap_or("").trim().to_string();
            let name = it.get("name").and_then(|x| x.as_str()).unwrap_or("").trim().to_string();
            if key.is_empty() || name.is_empty() || !seen.insert(key.clone()) {
                continue;
            }
            let mut tags: Vec<String> = Vec::new();
            let mut note: Vec<String> = Vec::new();
            let mut multiplier: Option<f64> = None;
            if let Some(tag_list) = it.get("tag_list").and_then(|x| x.as_array()) {
                for t in tag_list {
                    let txt = match t {
                        Value::Object(o) => o.get("text").and_then(|x| x.as_str()).unwrap_or("").trim().to_string(),
                        Value::String(s) => s.trim().to_string(),
                        _ => String::new(),
                    };
                    if txt.is_empty() {
                        continue;
                    }
                    if let Some(c) = mult_re().captures(&txt) {
                        if multiplier.is_none() {
                            if let Ok(v) = c.get(1).map(|m| m.as_str()).unwrap_or("").parse::<f64>() {
                                multiplier = Some(v);
                            }
                        }
                    } else if !note.contains(&txt) {
                        note.push(txt.clone());
                    }
                    tags.push(txt);
                }
            }
            let extra = it.get("model_extra_params");
            let win = extra
                .and_then(|e| e.get("total_window_size"))
                .and_then(|x| {
                    x.as_i64()
                        .or_else(|| x.as_str().and_then(|s| s.parse::<i64>().ok()))
                        .or_else(|| x.as_f64().map(|f| f as i64))
                })
                .filter(|v| *v > 0);
            let memory_profile = extra
                .and_then(|e| e.get("memory_profile"))
                .and_then(|x| x.as_str())
                .map(|s| s.to_string());
            out.push(CatalogItem {
                key: key.clone(),
                name,
                multiplier,
                tags,
                note: note.join(" · "),
                memory_profile,
                context_window: win,
                default: key == default_key,
                active: false,
            });
        }
    }
    out
}

/// 只读读取豆包工作 Preferences 缓存的模型列表
pub fn scan_model_catalog(prefs_file: &Path) -> Vec<CatalogItem> {
    let Ok(raw) = std::fs::read_to_string(prefs_file) else { return Vec::new() };
    let Ok(prefs) = serde_json::from_str::<Value>(&raw) else { return Vec::new() };
    match find_mode_select_data(&prefs) {
        Some(msd) => parse_model_catalog(&msd),
        None => Vec::new(),
    }
}

fn norm_model(s: &str) -> String {
    // 去除全部空白并转小写（"豆包 2.1 Pro" 与 "豆包2.1pro" 视为同一模型）
    s.chars().filter(|c| !c.is_whitespace()).collect::<String>().to_lowercase()
}

/// 把客户端当前 model_name 自动匹配到豆包模型目录条目
pub fn match_model_catalog(model_name: Option<&str>, catalog: &[CatalogItem]) -> Option<CatalogItem> {
    let name = model_name?;
    let n = norm_model(name);
    if n.is_empty() {
        return None;
    }
    if let Some(c) = catalog.iter().find(|c| norm_model(&c.name) == n) {
        return Some(c.clone());
    }
    if let Some(c) = catalog.iter().find(|c| norm_model(&c.key) == n) {
        return Some(c.clone());
    }
    let mut cands: Vec<&CatalogItem> = catalog
        .iter()
        .filter(|c| {
            let cn = norm_model(&c.name);
            !cn.is_empty() && (cn.contains(&n) || n.contains(&cn))
        })
        .collect();
    cands.sort_by_key(|c| std::cmp::Reverse(norm_model(&c.name).len()));
    cands.first().map(|c| (*c).clone())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn write_varint(out: &mut Vec<u8>, mut v: u64) {
        loop {
            let mut b = (v & 0x7f) as u8;
            v >>= 7;
            if v != 0 {
                b |= 0x80;
            }
            out.push(b);
            if v == 0 {
                break;
            }
        }
    }

    fn make_block(entries: &[(&[u8], &[u8])]) -> Vec<u8> {
        let mut out = Vec::new();
        for (k, v) in entries {
            write_varint(&mut out, 0); // shared
            write_varint(&mut out, k.len() as u64);
            write_varint(&mut out, v.len() as u64);
            out.extend_from_slice(k);
            out.extend_from_slice(v);
        }
        // 1 restart point at offset 0
        out.extend_from_slice(&0u32.to_le_bytes());
        out.extend_from_slice(&1u32.to_le_bytes());
        out
    }

    /// 手工构造一个最小 SSTable（一份 data block + index block + footer）
    fn make_ldb(entries: &[(u64, &[u8], &[u8])]) -> Vec<u8> {
        let mut internal: Vec<(Vec<u8>, Vec<u8>)> = entries
            .iter()
            .map(|(seq, k, v)| {
                let mut ik = k.to_vec();
                let tag: u64 = (*seq << 8) | 1; // ValueType::Value = 1
                ik.extend_from_slice(&tag.to_le_bytes());
                (ik, v.to_vec())
            })
            .collect();
        internal.sort();
        let pairs: Vec<(&[u8], &[u8])> = internal.iter().map(|(k, v)| (k.as_slice(), v.as_slice())).collect();
        let data_block = make_block(&pairs);

        let mut file: Vec<u8> = Vec::new();
        let data_off = 0usize;
        let data_size = data_block.len();
        let data_crc = (entries.len() as u32) | 0x8000_0000; // 伪造的非零 crc（本解析器不校验）
        file.extend_from_slice(&data_block);
        file.push(0); // compression type: none
        file.extend_from_slice(&data_crc.to_le_bytes());

        // index block: key = 最后一条 internal key，value = block handle
        let mut handle = Vec::new();
        write_varint(&mut handle, data_off as u64);
        write_varint(&mut handle, data_size as u64);
        let last_key = internal.last().map(|(k, _)| k.clone()).unwrap_or_default();
        let index_block = make_block(&[(&last_key, &handle)]);
        let index_off = file.len();
        let index_size = index_block.len();
        file.extend_from_slice(&index_block);
        file.push(0);
        file.extend_from_slice(&0u32.to_le_bytes());

        // footer: meta_index_handle(0,0) + index_handle + padding + magic
        let mut footer = Vec::new();
        write_varint(&mut footer, 0);
        write_varint(&mut footer, 0);
        write_varint(&mut footer, index_off as u64);
        write_varint(&mut footer, index_size as u64);
        footer.resize(40, 0);
        footer.extend_from_slice(&TABLE_MAGIC);
        assert_eq!(footer.len(), 48);
        file.extend_from_slice(&footer);
        file
    }

    fn make_log_record(seq: u64, pairs: &[(&[u8], &[u8])]) -> Vec<u8> {
        let mut rec = Vec::new();
        rec.extend_from_slice(&seq.to_le_bytes());
        rec.extend_from_slice(&(pairs.len() as u32).to_le_bytes());
        for (k, v) in pairs {
            rec.push(1);
            write_varint(&mut rec, k.len() as u64);
            rec.extend_from_slice(k);
            write_varint(&mut rec, v.len() as u64);
            rec.extend_from_slice(v);
        }
        let mut out = Vec::new();
        out.extend_from_slice(&0u32.to_le_bytes()); // crc
        out.extend_from_slice(&(rec.len() as u16).to_le_bytes());
        out.push(1); // FULL
        out.extend_from_slice(&rec);
        out
    }

    #[test]
    fn snappy_roundtrip_with_trailing_garbage() {
        let raw = br#"{"system_prompt":100,"messages":200,"skills":3,"tools":4,"total_window_size":1000}"#;
        let mut enc = snap::raw::Encoder::new();
        let mut compressed = enc.compress_vec(raw).unwrap();
        let natural_len = compressed.len();
        compressed.extend_from_slice(&[0xAB; 64]); // 模拟 v1 里固定截取 512 字节带尾部垃圾
        let out = snappy_decompress(&compressed).expect("decompress ok");
        assert_eq!(out, raw);
        assert!(natural_len > 0);
    }

    #[test]
    fn ldb_iter_reads_seq_and_values() {
        let data = make_ldb(&[
            (5, b"k1", b"hello"),
            (9, b"k2", br#"{"system_prompt":10,"messages":20,"skills":3,"tools":4,"total_window_size":100}"#),
        ]);
        let mut got: Vec<(u64, Vec<u8>)> = Vec::new();
        iter_ldb(&data, |seq, val| got.push((seq, val.to_vec())));
        assert_eq!(got.len(), 2);
        assert_eq!(got[0].0, 5);
        assert_eq!(got[0].1, b"hello");
        assert_eq!(got[1].0, 9);
        assert!(got[1].1.starts_with(b"{"));
    }

    #[test]
    fn log_iter_reads_write_batch() {
        let val = make_log_record(42, &[(b"keyA", b"valueA"), (b"keyB", b"valueB")]);
        let mut got: Vec<(u64, Vec<u8>)> = Vec::new();
        iter_log(&val, |seq, v| got.push((seq, v.to_vec())));
        assert_eq!(got, vec![(42, b"valueA".to_vec()), (43, b"valueB".to_vec())]);
    }

    #[test]
    fn v8_string_parses_ascii_and_utf16() {
        // one-byte string: '"' + len + ascii
        let mut b = vec![0x22, 5];
        b.extend_from_slice(b"hello");
        assert_eq!(v8_string(&b, 0).as_deref(), Some("hello"));
        // two-byte string: 'c' + byte-len + utf-16le
        let s = "豆包 2.1 Pro";
        let units: Vec<u16> = s.encode_utf16().collect();
        let mut c = vec![0x63, (units.len() * 2) as u8];
        for u in units {
            c.extend_from_slice(&u.to_le_bytes());
        }
        assert_eq!(v8_string(&c, 0).as_deref(), Some(s));
        // 回归：真实 Chromium 记录里 0x63 后面是字节长度（11 个汉字/字符 = 22 字节），
        // 只能读取这 22 字节，不能把后续字段（如 "image"）当 UTF-16 吞进来
        let mut real = vec![0x22, 4];
        real.extend_from_slice(b"name");
        real.push(0x63);
        real.push(22);
        for u in "升级dounai并测试".encode_utf16() {
            real.extend_from_slice(&u.to_le_bytes());
        }
        real.extend_from_slice(b"\x22\x05image");
        assert_eq!(v8_string(&real, 6).as_deref(), Some("升级dounai并测试"));
    }

    #[test]
    fn iter_conversation_names_reads_real_chromium_byte_lengths() {
        let mut val: Vec<u8> = Vec::new();
        val.extend_from_slice(b"\x22\x0fconversation_id\x22\x11");
        val.extend_from_slice(b"38461026501741058");
        val.extend_from_slice(b"\x22\x11conversation_type\x22\x02I\x0f");
        val.extend_from_slice(b"\x22\x04name");
        val.push(0x63);
        val.push(22);
        for u in "升级dounai并测试".encode_utf16() {
            val.extend_from_slice(&u.to_le_bytes());
        }
        val.extend_from_slice(b"\x22\x05image\x6f\x22\x03key");
        let names = iter_conversation_names(&val);
        assert_eq!(names, vec![("38461026501741058".to_string(), "升级dounai并测试".to_string())]);
    }

    #[test]
    fn iter_conversation_names_reads_conversation_entity_id_records() {
        // 真实会话实体记录：`_id"\x11` + 17 位 cid，随后 type/creator 字段，再是 name（双字节 V8 字符串）
        let mut val: Vec<u8> = Vec::new();
        val.extend_from_slice(b"\\_id\x22\x11");
        val.extend_from_slice(b"38461042459968514");
        val.extend_from_slice(b"\x22\x11x\x24\x00\x38typeI\x06\x22\x0acreator\x014F\xa1\x00");
        val.extend_from_slice(b"\x22\x04name");
        val.push(0x63);
        let name = "HT4041B标定";
        let bytes: Vec<u8> = name.encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
        val.push(bytes.len() as u8);
        val.extend_from_slice(&bytes);
        val.extend_from_slice(b"\x22\x05image");
        assert_eq!(
            iter_conversation_names(&val),
            vec![("38461042459968514".to_string(), name.to_string())]
        );
    }

    #[test]
    fn iter_conversation_names_ignores_thread_id_suffix_matches() {
        // 回归：`thread_id"` 以 `_id"` 结尾，不能把它后面的 17 位 thread id 当会话实体，
        // 更不能让窗口里下一个会话的 name（如 "HT4041"）覆盖已有会话标题。
        let mut val: Vec<u8> = Vec::new();
        val.extend_from_slice(b"\x22\x09thread_id\x22\x11");
        val.extend_from_slice(b"38461026501741058");
        val.extend_from_slice(b"\x22\x04name\x22\x06HT4041\x22\x0dconversations");
        val.extend_from_slice(b"\x22\x0fconversation_id\x22\x11");
        val.extend_from_slice(b"38461026501741058");
        val.extend_from_slice(b"\x22\x0acreator_id\x22\x10x\x22\x04name");
        val.push(0x63);
        let name = "升级dounai并测试";
        let bytes: Vec<u8> = name.encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
        val.push(bytes.len() as u8);
        val.extend_from_slice(&bytes);
        assert_eq!(
            iter_conversation_names(&val),
            vec![("38461026501741058".to_string(), name.to_string())]
        );
    }

    #[test]
    fn iter_conversation_names_unwraps_snappy_idb_value() {
        // 回归：Chromium 会把较大 IndexedDB value 整体 Snappy 压缩：
        // varint(version) + ff 11 02 + snappy stream，标题等字符串需解包后再扫描。
        let mut inner: Vec<u8> = Vec::new();
        inner.extend_from_slice(b"\\_id\x22\x11");
        inner.extend_from_slice(b"38461042459968514");
        inner.extend_from_slice(b"\x22\x11x\x24\x00\x38typeI\x06\x22\x0acreator\x014F\xa1\x00\x6c\x04name");
        inner.push(0x63);
        let name = "HT4041EA/EC/EB与HT4041B标定逻辑问题检查 2";
        let bytes: Vec<u8> = name.encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
        inner.push(bytes.len() as u8);
        inner.extend_from_slice(&bytes);
        inner.extend_from_slice(b"\x22\x05image");
        let mut val = vec![0xB2, 0x19, 0xff, 0x11, 0x02];
        val.extend_from_slice(&snap::raw::Encoder::new().compress_vec(&inner).unwrap());
        assert_eq!(
            iter_conversation_names(&val),
            vec![("38461042459968514".to_string(), name.to_string())]
        );
    }

    #[test]
    fn idb_scan_finds_latest_context_window_and_models() {
        let dir = std::env::temp_dir().join(format!("dounai_idb_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let ldb = make_ldb(&[(
            3,
            b"key1",
            br#"{"system_prompt":100,"messages":200,"skills":30,"tools":40,"total_window_size":1000}"#,
        )]);
        std::fs::write(dir.join("000003.ldb"), &ldb).unwrap();
        // 活跃 .log：写入更新的 context_window 与 model_name（V8 字符串）
        let mut val = Vec::new();
        val.extend_from_slice(br#"{"system_prompt":1000,"messages":2000,"skills":300,"tools":400,"total_window_size":10000}"#);
        val.extend_from_slice(b"model_name");
        val.push(0x22);
        val.push(13);
        val.extend_from_slice(b"Doubao 2.1Pro");
        // 注意：名字里含空格，长度也要匹配
        let name = "Doubao 2.1Pro";
        let mut val = Vec::new();
        val.extend_from_slice(br#"{"system_prompt":1000,"messages":2000,"skills":300,"tools":400,"total_window_size":10000}"#);
        val.extend_from_slice(b"model_name");
        val.push(0x22);
        val.push(name.len() as u8);
        val.extend_from_slice(name.as_bytes());
        let log = make_log_record(100, &[(b"k2", &val)]);
        std::fs::write(dir.join("000004.log"), &log).unwrap();

        let mut sc = IdbScanner::new();
        let res = sc.scan(&dir);
        let cw = res.context_window.expect("cw");
        assert_eq!(cw.used, 3700);
        assert_eq!(cw.total_window_size, 10000);
        assert_eq!(cw.pct, Some(37.0));
        assert_eq!(res.models.len(), 1);
        assert_eq!(res.models[0].name, "Doubao 2.1Pro");
        assert_eq!(res.models[0].last_seq, 100);
        // 第二次扫描应命中缓存
        let res2 = sc.scan(&dir);
        assert_eq!(res2.context_window.unwrap().used, 3700);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn parse_catalog_from_preferences_shape() {
        let msd = json!({
          "menuConfV2": { "mode_list": { "item_list": [ {
            "default_model": { "model_item_key": "person-deepseek-v4-1-flash-261017" },
            "model_list": { "item_list": [
              {"model_item_key": "9", "name": "自动", "tag_list": [{"text": "小额免费"}],
               "model_extra_params": {"total_window_size": "256000"}, "conversation_mode_list": ["office"]},
              {"model_item_key": "person-deepseek-v4-1-flash-261017", "name": "DeepSeek V4.1 Flash",
               "tag_list": [{"text": "1214 更新 0.01x"}],
               "model_extra_params": {"total_window_size": 300000, "memory_profile": "300k_230"}},
              {"model_item_key": "5", "name": "豆包 2.1 Pro", "tag_list": [{"text": "0.65x"}],
               "model_extra_params": {"total_window_size": 256000}},
              {"model_item_key": "person-minimax-m4-highspeed", "name": "MiniMax M4 高速", "tag_list": [{"text": "0.76X"}]}
            ]}
          } ] } }
        });
        let cat = parse_model_catalog(&msd);
        assert_eq!(cat.len(), 4);
        assert_eq!(cat[0].name, "自动");
        assert_eq!(cat[0].multiplier, None);
        assert_eq!(cat[0].note, "小额免费");
        assert_eq!(cat[0].context_window, Some(256000));
        assert_eq!(cat[1].multiplier, Some(0.01));
        assert!(cat[1].default);
        assert_eq!(cat[1].context_window, Some(300000));
        assert_eq!(cat[1].memory_profile.as_deref(), Some("300k_230"));
        assert_eq!(cat[2].multiplier, Some(0.65));
        assert_eq!(cat[3].multiplier, Some(0.76));

        let m = match_model_catalog(Some("DeepSeek V4.1 Flash"), &cat).unwrap();
        assert_eq!(m.key, "person-deepseek-v4-1-flash-261017");
        let m2 = match_model_catalog(Some("豆包2.1pro"), &cat).unwrap();
        assert_eq!(m2.key, "5");
        assert!(match_model_catalog(Some("unknown-model"), &cat).is_none());
    }

    #[test]
    fn find_catalog_in_prefs_frontend_request_cache() {
        let inner = json!({ "data": { "modeSelectData": { "menuConfV2": { "mode_list": { "item_list": [
            { "default_model": {"model_item_key": "a"},
              "model_list": { "item_list": [ {"model_item_key": "a", "name": "Model A", "tag_list": [{"text":"0.5x"}]} ] } }
        ] } } } } });
        let cache = json!({ "req-1": inner });
        let prefs = json!({ "saman": { "local_storage_for_web": { "frontend-request-cache": cache.to_string() } } });
        let msd = find_mode_select_data(&prefs).expect("msd");
        let cat = parse_model_catalog(&msd);
        assert_eq!(cat.len(), 1);
        assert_eq!(cat[0].multiplier, Some(0.5));
    }
}