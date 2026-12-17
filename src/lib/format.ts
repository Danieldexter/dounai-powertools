// 格式化工具（纯函数，前后端数值都以 CNY 为内部真源）
import type { PricingConfig } from '../types';

export function compactTok(n: number): string {
  const v = Math.abs(n || 0);
  if (v >= 1e8) return (n / 1e8).toFixed(2) + '亿';
  if (v >= 1e6) return (n / 1e6).toFixed(2) + 'M';
  if (v >= 1e3) return (n / 1e3).toFixed(v >= 1e4 ? 1 : 2) + 'k';
  return String(Math.round(n || 0));
}

export function fmtInt(n: number): string {
  return Math.round(n || 0).toLocaleString('en-US');
}

/** 会话显示名：优先 IndexedDB 解析出的真实标题；旧会话缺失标题时给可读占位，不伪造标题 */
export function sessionLabel(s: { title?: string | null; session: string }): string {
  const t = s.title?.trim();
  return t ? t : `旧会话 ${s.session.slice(-4)}`;
}

export function fmtMultiplier(m: number | null | undefined): string {
  if (m === null || m === undefined) return '—';
  if (m === 0) return '免费';
  const s = m.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
  return s + 'x';
}

/** 把内部 CNY 金额按价目币种/汇率换算为展示金额字符串 */
export function money(cny: number, pricing?: PricingConfig | null, opts?: { compact?: boolean }): string {
  const v = Number.isFinite(cny) ? cny : 0;
  let amount = v;
  let symbol = '¥';
  if (pricing && pricing.currency === 'USD' && pricing.fx_rate > 0) {
    amount = v / pricing.fx_rate;
    symbol = '$';
  }
  const a = Math.abs(amount);
  if (opts?.compact && a >= 1000) {
    return symbol + (amount / 1000).toFixed(1) + 'k';
  }
  if (a === 0) return symbol + '0.00';
  if (a >= 100) return symbol + amount.toFixed(1);
  if (a >= 1) return symbol + amount.toFixed(2);
  if (a >= 0.01) return symbol + amount.toFixed(3);
  if (a >= 0.0001) return symbol + amount.toFixed(4);
  return symbol + amount.toFixed(6);
}

/** 人民币 → 豆包「消耗」点数（默认 1 元 = 100 点；客户端示例 46.74 点 ≈ ¥0.4674） */
export function pointsOf(cny: number, rate?: number | null): number {
  const r = rate && Number.isFinite(rate) && rate > 0 ? rate : 100;
  const v = Number.isFinite(cny) ? cny : 0;
  return v * r;
}

/** 点数格式化：小额保留 2 位（46.74），大额千分位（1,241 / 9,000） */
export function fmtPoints(v: number, digits?: number): string {
  const n = Number.isFinite(v) ? v : 0;
  const d = digits ?? (Math.abs(n) >= 100 ? 1 : 2);
  return n.toLocaleString('zh-CN', { minimumFractionDigits: 0, maximumFractionDigits: d });
}

/** 单价（元/百万 token） */
export function pricePerM(v: number, pricing?: PricingConfig | null): string {
  let amount = v;
  let symbol = '¥';
  if (pricing && pricing.currency === 'USD' && pricing.fx_rate > 0) {
    amount = v / pricing.fx_rate;
    symbol = '$';
  }
  const s = amount >= 10 ? amount.toFixed(1) : amount.toFixed(2);
  return symbol + s.replace(/\.?0+$/, '') + '/M';
}

export function pct(v: number | null | undefined, digits = 1): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  return v.toFixed(digits) + '%';
}

export function fmtClock(ts: number): string {
  if (!ts) return '—';
  const d = new Date(ts * 1000);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function fmtDateTime(ts: number): string {
  if (!ts) return '—';
  const d = new Date(ts * 1000);
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function fmtFullDateTime(ts: number): string {
  if (!ts) return '—';
  const d = new Date(ts * 1000);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function relTime(ts: number, now?: number): string {
  if (!ts) return '—';
  const n = now ?? Date.now() / 1000;
  const diff = Math.max(0, n - ts);
  if (diff < 10) return '刚刚';
  if (diff < 60) return `${Math.floor(diff)} 秒前`;
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
  return `${Math.floor(diff / 86400)} 天前`;
}

export function pad(n: number): string {
  return n < 10 ? '0' + n : String(n);
}

/** 本地日期键 YYYY-MM-DD */
export function dayKey(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** 距离下一个周一 00:00 的倒计时 */
export function untilNextMonday(now = new Date()): { days: number; hours: number; minutes: number; text: string } {
  const d = new Date(now.getTime());
  const dow = (d.getDay() + 6) % 7; // 0=Mon
  const daysToMonday = 7 - dow;
  const target = new Date(d.getFullYear(), d.getMonth(), d.getDate() + daysToMonday, 0, 0, 0);
  let ms = target.getTime() - d.getTime();
  if (ms < 0) ms = 0;
  const days = Math.floor(ms / 86400000);
  const hours = Math.floor((ms % 86400000) / 3600000);
  const minutes = Math.floor((ms % 3600000) / 60000);
  const text = days > 0 ? `${days} 天 ${hours} 小时` : hours > 0 ? `${hours} 小时 ${minutes} 分` : `${minutes} 分钟`;
  return { days, hours, minutes, text };
}

export function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

export function sum(arr: number[]): number {
  return arr.reduce((a, b) => a + b, 0);
}

/** 把 SearchHit.snippet 中的 \u0001…\u0002 高亮标记转成安全片段数组 */
export function parseHighlight(snippet: string): { text: string; hl: boolean }[] {
  const out: { text: string; hl: boolean }[] = [];
  let hl = false;
  let buf = '';
  for (const ch of snippet) {
    if (ch === '\u0001') {
      if (buf) out.push({ text: buf, hl });
      buf = '';
      hl = true;
    } else if (ch === '\u0002') {
      if (buf) out.push({ text: buf, hl });
      buf = '';
      hl = false;
    } else {
      buf += ch;
    }
  }
  if (buf) out.push({ text: buf, hl });
  return out;
}

export function flagLabel(f: string): string {
  switch (f) {
    case 'compress':
      return '压缩';
    case 'loop':
      return '死循环?';
    case 'error':
      return '报错';
    default:
      return f;
  }
}

export function anomalyLabel(kind: string): string {
  switch (kind) {
    case 'tool_error':
      return '工具报错';
    case 'empty_reply':
      return '空回复';
    case 'loop_suspect':
      return '死循环嫌疑';
    case 'compact_drop':
      return '上下文压缩';
    case 'model_unpriced':
      return '模型未定价';
    default:
      return kind;
  }
}

export function roleLabel(role: string): string {
  switch (role) {
    case 'user':
      return '用户';
    case 'assistant':
      return '助手';
    case 'tool':
      return '工具';
    default:
      return role;
  }
}