import { useId } from 'react';
import type { ReactNode } from 'react';
import type { Segment } from '../types';
import { usePowertoolsStore } from '../store/usePowertoolsStore';
import { compactTok, fmtInt } from '../lib/format';

/** 4 色光学棱镜上下文条：按 total（上下文窗口）比例着色，未用部分留底槽轨道 */
export function PrismBar({ segments, total, height = 10 }: { segments: Segment[]; total: number; height?: number }) {
  const denom = Math.max(1, total);
  return (
    <div className="prism-bar" style={{ height }} role="img" aria-label="上下文占用拆解">
      {segments.map((s) => {
        const width = Math.max(0, Math.min(100, (s.tokens / denom) * 100));
        const cls = s.key === 'history' || s.key === 'messages' || s.key === 'msg' ? 'seg-msg' : s.key === 'system' ? 'seg-sys' : s.key === 'est' ? 'seg-est' : `seg-${s.key}`;
        return <span key={s.key} className={cls} style={{ width: `${width}%` }} title={`${s.name} · ${fmtInt(s.tokens)} tok`} />;
      })}
    </div>
  );
}

export function segColorVar(key: string): string {
  switch (key) {
    case 'system':
      return 'var(--seg-sys)';
    case 'tools':
      return 'var(--seg-tools)';
    case 'skills':
      return 'var(--seg-skills)';
    case 'history':
    case 'messages':
      return 'var(--seg-msg)';
    default:
      return 'rgb(var(--accent-rgb))';
  }
}

/** 迷你速度火花线（TPS = tokens/s 随 30 分钟采样变化） */
export function Sparkline({
  points,
  max,
  width = 64,
  height = 18,
  stroke = 'rgb(var(--jade-rgb))',
}: {
  points: { t: number; v: number }[];
  max?: number;
  width?: number;
  height?: number;
  stroke?: string;
}) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, '');
  if (!points.length) {
    return (
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
        <line x1="1" y1={height - 2} x2={width - 1} y2={height - 2} stroke="rgb(var(--ink-rgb) / 0.15)" strokeWidth="1" strokeDasharray="2 3" />
      </svg>
    );
  }
  const m = Math.max(1, max ?? Math.max(...points.map((p) => p.v), 1));
  const pad = 2;
  const n = points.length;
  const xs = points.map((_, i) => pad + (n === 1 ? (width - pad * 2) / 2 : (i / (n - 1)) * (width - pad * 2)));
  const ys = points.map((p) => height - pad - Math.max(0, Math.min(1, p.v / m)) * (height - pad * 2));
  const line = xs.map((x, i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${ys[i].toFixed(1)}`).join(' ');
  const area = `${line} L${xs[n - 1].toFixed(1)},${height - pad} L${xs[0].toFixed(1)},${height - pad} Z`;
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true" style={{ overflow: 'visible' }}>
      <defs>
        <linearGradient id={`sp${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={stroke} stopOpacity="0.28" />
          <stop offset="100%" stopColor={stroke} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={area} fill={`url(#sp${id})`} />
      <path d={line} fill="none" stroke={stroke} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx={xs[n - 1]} cy={ys[n - 1]} r="1.8" fill={stroke} />
    </svg>
  );
}

/** 环形微进度（5h / 周配额） */
export function Ring({
  value,
  size = 46,
  strokeWidth = 5,
  color,
  children,
  title,
}: {
  value: number; // 0..1
  size?: number;
  strokeWidth?: number;
  color?: string;
  children?: ReactNode;
  title?: string;
}) {
  const v = Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
  return (
    <div
      className="ring"
      title={title}
      style={
        {
          '--p': v,
          '--size': `${size}px`,
          '--sw': `${strokeWidth}px`,
          '--ring-color': color ?? 'rgb(var(--accent-rgb))',
        } as React.CSSProperties
      }
    >
      <b>{children}</b>
    </div>
  );
}

export function Switch({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label?: string }) {
  return <button type="button" className="switch" data-on={on ? 'true' : 'false'} aria-pressed={on} aria-label={label} onClick={() => onChange(!on)} />;
}

export function ToastHost() {
  const toasts = usePowertoolsStore((s) => s.toasts);
  const dismiss = usePowertoolsStore((s) => s.dismissToast);
  if (!toasts.length) return null;
  return (
    <div className="toast-wrap" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast toast--${t.kind} fade-up`} onClick={() => dismiss(t.id)} title="点击关闭">
          {t.kind === 'success' ? '✓ ' : t.kind === 'error' ? '✕ ' : t.kind === 'warn' ? '⚠ ' : 'ℹ '}
          <span className="truncate" style={{ maxWidth: 360 }}>
            {t.text}
          </span>
        </div>
      ))}
    </div>
  );
}

/** 上下文紧凑展示：65.6k / 300k */
export function tokPair(used: number, total: number): string {
  return `${compactTok(used)} / ${compactTok(total)}`;
}