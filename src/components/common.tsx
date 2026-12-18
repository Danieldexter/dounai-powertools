import { useEffect, useId, useRef, useState } from 'react';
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

/** 迷你速度火花线（TPS = tokens/s 随 30 分钟采样变化）
 *  响应式宽度 100%（ResizeObserver 真实像素），带峰值虚线参考线与悬停读数。 */
export function Sparkline({
  points,
  max,
  height = 28,
  stroke = 'rgb(var(--jade-rgb))',
  showPeak = true,
  showHover = true,
}: {
  points: { t: number; v: number }[];
  max?: number;
  height?: number;
  stroke?: string;
  showPeak?: boolean;
  showHover?: boolean;
}) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, '');
  const wrapRef = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  const [hover, setHover] = useState<number | null>(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const apply = () => {
      const cw = el.clientWidth;
      if (cw > 0) setW(Math.round(cw));
    };
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // 采样数组内容变化（长度相同但换会话/刷新）也要重置悬停态；用首尾签名避免同数据刷新误清
  const sparkSig = points.length ? `${points.length}|${points[0].t}|${points[0].v}|${points[points.length - 1].t}|${points[points.length - 1].v}` : '';
  useEffect(() => {
    setHover(null);
  }, [sparkSig]);

  if (!points.length) {
    return (
      <div ref={wrapRef} style={{ width: '100%', height, position: 'relative' }} aria-hidden="true">
        {w > 4 && (
          <svg width={w} height={height} viewBox={`0 0 ${w} ${height}`} style={{ display: 'block' }}>
            <line x1="1" y1={height - 2} x2={w - 1} y2={height - 2} stroke="rgb(var(--ink-rgb) / 0.15)" strokeWidth="1" strokeDasharray="2 3" />
          </svg>
        )}
      </div>
    );
  }

  const vals = points.map((p) => (Number.isFinite(p.v) && p.v > 0 ? p.v : 0));
  const peak = Math.max(...vals, 0);
  const m = Math.max(0.1, max !== undefined && Number.isFinite(max) && max > 0 ? max : 0, peak, 1);
  const padTop = 3;
  const padBottom = 2;
  const n = points.length;
  // 与 SVG 实际渲染宽度一致（w>4 才渲染），避免极窄容器坐标错位
  const cw = w > 4 ? w : 4;
  const padX = Math.min(3, cw * 0.15);
  const xs = points.map((_, i) => padX + (n === 1 ? (cw - padX * 2) / 2 : (i / (n - 1)) * (cw - padX * 2)));
  const ys = vals.map((v) => height - padBottom - Math.max(0, Math.min(1, v / m)) * (height - padTop - padBottom));
  const line = xs.map((x, i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${ys[i].toFixed(1)}`).join(' ');
  const area = `${line} L${xs[n - 1].toFixed(1)},${height - padBottom} L${xs[0].toFixed(1)},${height - padBottom} Z`;
  const peakY = padTop;

  const onMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!showHover || w <= 4) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < n; i++) {
      const d = Math.abs(xs[i] - x);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    setHover(best);
  };

  const hi = hover !== null && hover >= 0 && hover < n ? hover : null;
  const hp = hi !== null ? points[hi] : null;
  const tipLeft = hi !== null ? Math.max(44, Math.min(cw - 44, xs[hi])) : 0;

  return (
    <div
      ref={wrapRef}
      style={{ width: '100%', height, position: 'relative', minWidth: 0 }}
      onMouseMove={onMove}
      onMouseLeave={() => setHover(null)}
    >
      {w > 4 && (
        <svg width={w} height={height} viewBox={`0 0 ${w} ${height}`} aria-hidden="true" style={{ display: 'block', overflow: 'visible' }}>
          <defs>
            <linearGradient id={`sp${id}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={stroke} stopOpacity="0.28" />
              <stop offset="100%" stopColor={stroke} stopOpacity="0" />
            </linearGradient>
          </defs>
          {showPeak && peak > 0 && (
            <line x1={padX} y1={peakY} x2={w - padX} y2={peakY} stroke={stroke} strokeOpacity="0.35" strokeWidth="1" strokeDasharray="3 3" />
          )}
          <path d={area} fill={`url(#sp${id})`} />
          <path d={line} fill="none" stroke={stroke} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx={xs[n - 1]} cy={ys[n - 1]} r="2" fill={stroke} />
          {hi !== null && (
            <>
              <line x1={xs[hi]} y1={padTop} x2={xs[hi]} y2={height - padBottom} stroke="rgb(var(--ink-rgb) / 0.25)" strokeWidth="1" />
              <circle cx={xs[hi]} cy={ys[hi]} r="2.6" fill={stroke} stroke="rgb(var(--card-rgb))" strokeWidth="1.2" />
            </>
          )}
        </svg>
      )}
      {hp && (
        <div
          className="spark-tip"
          style={{ left: tipLeft, top: -6, transform: 'translate(-50%, -100%)' }}
        >
          {hp.t === 0 ? '现在' : `${Math.abs(Math.round(hp.t))} 分钟前`} · <b>{hp.v.toFixed(1)}</b> TPS
          {showPeak && peak > 0 && <span className="t-muted"> · 峰值 {peak.toFixed(1)}</span>}
        </div>
      )}
    </div>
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