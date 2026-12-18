import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import type { StepPoint } from '../types';
import { compactTok, fmtInt } from '../lib/format';
import { useMeasure } from '../lib/useMeasure';

function niceStep(raw: number): number {
  if (!(raw > 0) || !Number.isFinite(raw)) return 1;
  const pow = Math.pow(10, Math.floor(Math.log10(raw)));
  const f = raw / pow;
  const nice = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
  return nice * pow;
}

function clampNum(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/* ========================================================================== */
/* 上下文累计曲线：真实像素 SVG + 十字准线 + 磨砂浮标 + 压缩红圈/竖虚线          */
/* ========================================================================== */

export interface CumPoint {
  /** 累计 token */
  v: number;
  /** 轮次序号（assistant turn seq）；无则为采样点序号 */
  step?: number;
  /** 相对上一轮增量（不传则由相邻点差值推算） */
  delta?: number;
}

export function CumChart({
  points,
  limit,
  height = 270,
  compressSeqs = [],
  fill = false,
}: {
  points: CumPoint[];
  limit: number;
  height?: number;
  compressSeqs?: number[];
  /** 撑满父容器剩余高度（最小 height），用于卡片随右侧内容等高时不留大片空白 */
  fill?: boolean;
}) {
  const [wrapRef, size] = useMeasure<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const W = size.w;
  const H = fill ? Math.max(height, size.h) : height;
  const padL = 60;
  const padR = 16;
  const padT = 20;
  const padB = 30;
  const innerW = Math.max(10, W - padL - padR);
  const innerH = Math.max(10, H - padT - padB);
  const n = points.length;
  const ready = W > 80 && n > 0;

  // 数据源变化（切换会话/刷新后点数相同）也要清掉悬停态，避免旧浮标残留；用首尾签名避免同数据刷新时误清
  const sig = n > 0 ? `${n}|${points[0].step ?? ''}|${points[0].v}|${points[n - 1].step ?? ''}|${points[n - 1].v}` : '';
  useEffect(() => {
    setHover(null);
  }, [sig]);
  // 点数变短时兜底越界
  useEffect(() => {
    if (hover !== null && hover >= n) setHover(null);
  }, [n, hover]);

  const maxV = Math.max(
    Number.isFinite(limit) ? limit * 1.04 : 0,
    ...points.map((p) => (Number.isFinite(p.v) && p.v > 0 ? p.v : 0)),
    1
  );
  const ticks = [0, maxV / 2, maxV];
  const xs = (i: number) => padL + (n <= 1 ? innerW / 2 : (i / (n - 1)) * innerW);
  const ys = (v: number) => padT + innerH - clampNum(Number.isFinite(v) ? v / maxV : 0, 0, 1) * innerH;
  const line = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${xs(i).toFixed(1)},${ys(p.v).toFixed(1)}`).join(' ');
  const area = n > 0 ? `${line} L${xs(n - 1).toFixed(1)},${padT + innerH} L${xs(0).toFixed(1)},${padT + innerH} Z` : '';
  const last = n > 0 ? points[n - 1].v : 0;

  const compressSet = useMemo(() => new Set(compressSeqs), [compressSeqs]);
  // 把压缩轮次映射到曲线上的下标（第一条 step >= seq 的点）
  const markers = useMemo(() => {
    const out: { idx: number; seq: number }[] = [];
    if (!n || !compressSeqs.length) return out;
    let firstStep: number | undefined;
    for (const p of points) {
      if (p.step !== undefined) {
        firstStep = p.step;
        break;
      }
    }
    if (firstStep === undefined) return out;
    const seen = new Set<number>();
    for (const seq of compressSeqs) {
      if (seen.has(seq) || seq < firstStep) continue;
      seen.add(seq);
      const idx = points.findIndex((p) => p.step !== undefined && p.step >= seq);
      if (idx >= 0) out.push({ idx, seq });
    }
    return out.sort((a, b) => a.idx - b.idx);
  }, [compressSeqs, points, n]);

  const hi = hover !== null && hover >= 0 && hover < n ? hover : null;
  const hp = hi !== null ? points[hi] : null;
  const hDelta = hp ? hp.delta ?? (hi! > 0 ? hp.v - points[hi! - 1].v : hp.v) : 0;
  const hCompact = !!hp && ((hp.step !== undefined && compressSet.has(hp.step)) || hDelta < 0);
  const tipHalf = Math.min(124, Math.max(40, W / 2 - 6));

  const onMove = (e: ReactMouseEvent<SVGRectElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = clampNum((e.clientX - rect.left) / rect.width, 0, 1);
    setHover(n <= 1 ? 0 : Math.round(ratio * (n - 1)));
  };

  // X 轴最多 4 个轮次锚点
  const xIdx: number[] = n <= 1 ? (n === 1 ? [0] : []) : Array.from(new Set([0, Math.round((n - 1) / 3), Math.round(((n - 1) * 2) / 3), n - 1])).sort((a, b) => a - b);

  return (
    <div
      ref={wrapRef}
      style={fill ? { position: 'relative', width: '100%', flex: '1 1 auto', minHeight: height } : { position: 'relative', width: '100%' }}
    >
      {ready ? (
        <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} style={{ display: 'block', overflow: 'visible' }} role="img" aria-label="上下文累计曲线">
          <defs>
            <linearGradient id="cumFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="rgb(var(--accent-rgb))" stopOpacity="0.28" />
              <stop offset="100%" stopColor="rgb(var(--accent-rgb))" stopOpacity="0.02" />
            </linearGradient>
          </defs>
          {/* 网格 + Y 轴刻度（真实 12px） */}
          {ticks.map((tv, i) => (
            <g key={i}>
              <line x1={padL} x2={W - padR} y1={ys(tv)} y2={ys(tv)} stroke="rgb(var(--ink-rgb) / 0.08)" strokeWidth="1" strokeDasharray={i === 0 ? undefined : '2 3'} />
              <text x={padL - 8} y={ys(tv) + 4} textAnchor="end" fontSize="12" fill="rgb(var(--muted-rgb))" fontFamily="IBM Plex Mono, monospace">
                {compactTok(tv)}
              </text>
            </g>
          ))}
          {/* 上下文上限虚线 */}
          <line x1={padL} x2={W - padR} y1={ys(limit)} y2={ys(limit)} stroke="rgb(var(--coral-rgb) / 0.72)" strokeWidth="1.2" strokeDasharray="5 4" />
          <text x={W - padR - 2} y={Math.max(padT + 10, ys(limit) - 6)} textAnchor="end" fontSize="12" fill="rgb(var(--coral-rgb))" fontFamily="IBM Plex Mono, monospace">
            上限 {compactTok(limit)}
          </text>
          {/* 面积 + 曲线 */}
          <path d={area} fill="url(#cumFill)" />
          <path d={line} fill="none" stroke="rgb(var(--accent-rgb))" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
          {n >= 1 && (
            <>
              <circle cx={xs(n - 1)} cy={ys(last)} r="3.4" fill="rgb(var(--accent-rgb))" />
              <circle cx={xs(n - 1)} cy={ys(last)} r="7" fill="rgb(var(--accent-rgb) / 0.18)" />
              <text
                x={clampNum(xs(n - 1), padL + 30, W - padR - 4)}
                y={Math.max(padT + 10, ys(last) - 10)}
                textAnchor={xs(n - 1) > W - 70 ? 'end' : 'start'}
                fontSize="13"
                fontWeight="700"
                fill="rgb(var(--ink-rgb))"
                fontFamily="IBM Plex Mono, monospace"
              >
                {compactTok(last)}
              </text>
            </>
          )}
          {/* 压缩点：珊瑚红空心圆 + 竖虚线 */}
          {markers.map((m, k) => {
            const mx = xs(m.idx);
            const my = ys(points[m.idx].v);
            const prevMx = k > 0 ? xs(markers[k - 1].idx) : -999;
            const showLabel = mx - prevMx > 30 && mx > padL + 12 && W - padR - mx > 20;
            return (
              <g key={`${m.seq}-${m.idx}`} pointerEvents="none">
                <line x1={mx} x2={mx} y1={padT} y2={padT + innerH} stroke="rgb(var(--coral-rgb) / 0.6)" strokeWidth="1.2" strokeDasharray="4 4" />
                <circle cx={mx} cy={my} r="5" fill="none" stroke="rgb(var(--coral-rgb))" strokeWidth="2" />
                <circle cx={mx} cy={my} r="1.8" fill="rgb(var(--coral-rgb))" />
                {showLabel && (
                  <text x={mx} y={Math.max(11, padT - 7)} textAnchor="middle" fontSize="11.5" fontWeight="600" fill="rgb(var(--coral-rgb))" fontFamily="IBM Plex Mono, monospace">
                    压缩
                  </text>
                )}
              </g>
            );
          })}
          {/* X 轴轮次锚点 */}
          {xIdx.map((i) => {
            const p = points[i];
            const anchor = n === 1 ? 'middle' : i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle';
            const x = n === 1 ? xs(i) : i === 0 ? padL : i === n - 1 ? W - padR : xs(i);
            const label = p.step !== undefined ? `第 ${p.step} 轮` : `#${i + 1}`;
            return (
              <text key={i} x={x} y={H - 8} textAnchor={anchor} fontSize="12" fill="rgb(var(--muted-rgb))" fontFamily="IBM Plex Mono, monospace">
                {label}
              </text>
            );
          })}
          {/* 十字准线 + 悬停点 */}
          {hp && hi !== null && (
            <g pointerEvents="none">
              <line x1={xs(hi)} x2={xs(hi)} y1={padT} y2={padT + innerH} stroke="rgb(var(--ink-rgb) / 0.32)" strokeWidth="1" strokeDasharray="3 3" />
              <line x1={padL} x2={W - padR} y1={ys(hp.v)} y2={ys(hp.v)} stroke="rgb(var(--ink-rgb) / 0.18)" strokeWidth="1" strokeDasharray="3 3" />
              <circle cx={xs(hi)} cy={ys(hp.v)} r="4.6" fill="rgb(var(--accent-rgb))" stroke="rgb(var(--card-rgb))" strokeWidth="2" />
            </g>
          )}
          {/* 交互命中区 */}
          <rect x={padL} y={padT} width={innerW} height={innerH} fill="transparent" onMouseMove={onMove} onMouseLeave={() => setHover(null)} style={{ cursor: 'crosshair' }} />
        </svg>
      ) : (
        <div className="tiny t-muted" style={{ height: H, display: 'grid', placeItems: 'center' }}>
          暂无累计曲线数据
        </div>
      )}
      {ready && hp && hi !== null && (
        <div
          className="chart-tip"
          style={{
            left: clampNum(xs(hi), tipHalf, Math.max(tipHalf, W - tipHalf)),
            top: 6,
            transform: 'translateX(-50%)',
            zIndex: 20,
            minWidth: 148,
          }}
        >
          <div style={{ fontWeight: 700 }}>{hp.step !== undefined ? `第 ${hp.step} 轮` : `第 ${hi + 1} 个采样点`}</div>
          <div className="mono">
            累计 <b>{compactTok(hp.v)}</b> <span className="t-muted">({fmtInt(hp.v)})</span>
          </div>
          <div className="mono">
            较上一轮{' '}
            <b style={{ color: hDelta < 0 ? 'rgb(var(--coral-rgb))' : 'rgb(var(--jade-rgb))' }}>
              {hDelta >= 0 ? '+' : ''}
              {compactTok(hDelta)}
            </b>
          </div>
          <div className="tiny" style={{ fontWeight: 600, color: hCompact ? 'rgb(var(--coral-rgb))' : 'rgb(var(--muted-rgb))' }}>
            {hCompact ? '● 已触发压缩（上下文回落）' : '○ 未触发压缩'}
          </div>
        </div>
      )}
    </div>
  );
}

/* ========================================================================== */
/* 每步模型输出 / 工具结果堆叠柱状图：真实像素 + 步数>60 横向缩放滚动 + 异常标记 + 点击联动审计行 */
/* ========================================================================== */

/** 工具结果异常高的步：均值 + 2σ（至少 1.5×均值且 >1000 tok 且 >2×中位数）；无则回退到 >3×中位数的最多 3 步 */
export function findToolOutliers(steps: StepPoint[]): Set<number> {
  const out = new Set<number>();
  const nz = steps.map((s) => s.tool_tokens).filter((v) => v > 0);
  if (nz.length < 4) return out;
  const mean = nz.reduce((a, b) => a + b, 0) / nz.length;
  const std = Math.sqrt(nz.reduce((a, b) => a + (b - mean) * (b - mean), 0) / nz.length);
  const threshold = Math.max(mean + 2 * std, mean * 1.5, 1000);
  const sorted = [...nz].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  for (const s of steps) {
    if (s.tool_tokens > threshold && s.tool_tokens > median * 2) out.add(s.step);
  }
  if (out.size === 0) {
    const cand = steps
      .filter((s) => s.tool_tokens > Math.max(median * 3, 2000))
      .sort((a, b) => b.tool_tokens - a.tool_tokens)
      .slice(0, 3);
    for (const s of cand) out.add(s.step);
  }
  return out;
}

export function StepChart({
  steps,
  height = 300,
  selectedStep = null,
  onSelect,
}: {
  steps: StepPoint[];
  height?: number;
  selectedStep?: number | null;
  onSelect?: (step: number) => void;
}) {
  const [measureRef, size] = useMeasure<HTMLDivElement>();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  // 稳定 ref 回调：避免每次渲染（包括 hover 引发的渲染）都 disconnect 重建 ResizeObserver
  const setRoot = useCallback(
    (el: HTMLDivElement | null) => {
      rootRef.current = el;
      measureRef(el);
    },
    [measureRef]
  );
  const [hover, setHover] = useState<number | null>(null);
  const [tipLeft, setTipLeft] = useState(0);
  const [zoom, setZoom] = useState(1);

  const containerW = Math.max(100, size.w);
  const n = steps.length;
  const padL = 60;
  const padR = 14;
  const padT = 20;
  const padB = 30;
  const innerH = Math.max(10, height - padT - padB);
  const scrollable = n > 60;
  // 步数 >60 时：每步至少 18px × 缩放倍数，超出视口即横向滚动（89 步时约 1600px，宽屏也会出现滚动）
  const canvasW = scrollable ? Math.max(containerW, Math.round(padL + padR + n * 18 * zoom)) : containerW;
  const innerW = Math.max(10, canvasW - padL - padR);
  const slot = innerW / Math.max(1, n);
  const barW = Math.max(3, Math.min(slot * 0.66, 26));

  const rawMax = Math.max(
    1,
    ...steps.map((s) => {
      const a = Number.isFinite(s.assistant_tokens) && s.assistant_tokens > 0 ? s.assistant_tokens : 0;
      const t = Number.isFinite(s.tool_tokens) && s.tool_tokens > 0 ? s.tool_tokens : 0;
      return a + t;
    })
  );
  const stepSize = niceStep(rawMax / 4);
  const max = stepSize * 4;
  const ticks = [0, stepSize, stepSize * 2, stepSize * 3, stepSize * 4];
  const outliers = useMemo(() => findToolOutliers(steps), [steps]);
  // 选中步校验：步数变化/切换会话后若该步不存在则不显示选中状态
  const selStep = selectedStep !== null && steps.some((s) => s.step === selectedStep) ? selectedStep : null;

  // 数据源变化（含同为 60+ 步的新会话）时清空 hover 并重置缩放；用首尾签名避免后台刷新把用户缩放重置
  const stepSig = n > 0 ? `${n}|${steps[0].step}|${steps[0].cum}|${steps[n - 1].step}|${steps[n - 1].cum}` : '';
  useEffect(() => {
    setHover(null);
    setTipLeft(0);
    setZoom(1);
  }, [stepSig]);
  useEffect(() => {
    if (hover !== null && hover >= n) setHover(null);
  }, [n, hover]);

  const maxLabels = Math.max(2, Math.floor(innerW / 44));
  const every = Math.max(1, Math.ceil(n / maxLabels));
  const labelIdx = steps
    .map((_, i) => i)
    .filter((i) => i === 0 || i === n - 1 || (i % every === 0 && n - 1 - i >= Math.ceil(every / 2)));

  const hd = hover !== null && hover >= 0 && hover < n ? steps[hover] : null;
  const ready = containerW > 60 && n > 0;
  const tipHalf = Math.min(122, Math.max(40, containerW / 2 - 4));

  const handleEnter = (i: number, e: ReactMouseEvent<SVGRectElement>) => {
    setHover(i);
    const root = rootRef.current;
    if (root) setTipLeft(clampNum(e.clientX - root.getBoundingClientRect().left, tipHalf, Math.max(tipHalf, containerW - tipHalf)));
  };
  const handleClick = (i: number) => {
    if (!onSelect) return;
    onSelect(steps[i].step);
    if (scrollable && scrollRef.current) {
      const cx = padL + slot * (i + 0.5);
      const viewW = scrollRef.current.clientWidth;
      scrollRef.current.scrollTo({ left: Math.max(0, cx - viewW / 2), behavior: 'smooth' });
    }
  };

  return (
    <div ref={setRoot} style={{ position: 'relative', width: '100%', minWidth: 0 }}>
      {n === 0 ? (
        <div className="tiny t-muted" style={{ padding: '34px 0', textAlign: 'center' }}>
          该会话暂无逐步 Token 数据（仅活跃会话可解析 trajectory）
        </div>
      ) : (
        <div
          ref={scrollRef}
          className="step-scroll"
          style={{ maxWidth: '100%', overflowX: scrollable ? 'auto' : 'hidden', overflowY: 'hidden' }}
          onScroll={(e) => {
            // 横向滚动时把浮标重新对齐到当前悬停柱的可见位置
            if (hover === null || hover >= n) return;
            const cx = padL + slot * (hover + 0.5) - e.currentTarget.scrollLeft;
            setTipLeft(clampNum(cx, tipHalf, Math.max(tipHalf, containerW - tipHalf)));
          }}
        >
          {ready && (
            <svg
              width={canvasW}
              height={height}
              viewBox={`0 0 ${canvasW} ${height}`}
              style={{ display: 'block', overflow: 'visible' }}
              role="img"
              aria-label="每步模型输出与工具结果堆叠图"
            >
              {/* 网格 + Y 轴刻度 */}
              {ticks.map((tv, i) => {
                const y = padT + innerH - (tv / max) * innerH;
                return (
                  <g key={i}>
                    <line x1={padL} x2={canvasW - padR} y1={y} y2={y} stroke="rgb(var(--ink-rgb) / 0.08)" strokeWidth="1" strokeDasharray={i === 0 ? undefined : '2 3'} />
                    <text x={padL - 8} y={y + 4} textAnchor="end" fontSize="12" fill="rgb(var(--muted-rgb))" fontFamily="IBM Plex Mono, monospace">
                      {compactTok(tv)}
                    </text>
                  </g>
                );
              })}
              {steps.map((s, i) => {
                const x = padL + slot * i + (slot - barW) / 2;
                const total = s.assistant_tokens + s.tool_tokens;
                const hA = (s.assistant_tokens / max) * innerH;
                const hT = (s.tool_tokens / max) * innerH;
                const yA = padT + innerH - hA;
                const yT = yA - hT;
                const dim = hover !== null && hover !== i;
                const selected = selStep === s.step;
                const outlier = outliers.has(s.step);
                const cx = x + barW / 2;
                const topY = padT + innerH - (total / max) * innerH;
                return (
                  <g key={`${s.step}-${i}`} opacity={dim && !selected ? 0.45 : 1} style={{ transition: 'opacity .12s' }}>
                    <rect x={x} y={yA} width={barW} height={Math.max(0.5, hA)} rx={Math.min(2, barW / 2)} fill="rgb(var(--accent-rgb) / 0.86)" />
                    {hT > 0.3 && <rect x={x} y={yT} width={barW} height={Math.max(0.5, hT)} rx={Math.min(2, barW / 2)} fill="var(--seg-skills)" />}
                    {/* 选中高亮框 */}
                    {selected && (
                      <rect
                        x={x - 2.5}
                        y={Math.max(padT, Math.min(yA, yT) - 2.5)}
                        width={barW + 5}
                        height={Math.min(innerH + 4, Math.max(6, hA + hT + 5))}
                        rx={4}
                        fill="rgb(var(--accent-rgb) / 0.1)"
                        stroke="rgb(var(--accent-rgb))"
                        strokeWidth="1.8"
                        pointerEvents="none"
                      />
                    )}
                    {/* 工具输出异常高标记（琥珀色小三角） */}
                    {outlier && (
                      <g pointerEvents="none">
                        <path
                          d={`M${cx},${Math.max(padT + 4, topY - 11)} L${cx - 4.2},${Math.max(padT + 4, topY - 11) + 7} L${cx + 4.2},${Math.max(padT + 4, topY - 11) + 7} Z`}
                          fill="rgb(var(--amber-rgb))"
                        />
                      </g>
                    )}
                    {/* 命中区 */}
                    <rect
                      x={padL + slot * i}
                      y={padT}
                      width={slot}
                      height={innerH}
                      fill="transparent"
                      onMouseEnter={(e) => handleEnter(i, e)}
                      onMouseMove={(e) => handleEnter(i, e)}
                      onMouseLeave={() => setHover((h) => (h === i ? null : h))}
                      onClick={() => handleClick(i)}
                      style={{ cursor: onSelect ? 'pointer' : 'crosshair' }}
                    />
                    {labelIdx.includes(i) && (
                      <text x={padL + slot * i + slot / 2} y={height - 8} textAnchor="middle" fontSize="12" fill="rgb(var(--muted-rgb))" fontFamily="IBM Plex Mono, monospace">
                        {s.step}
                      </text>
                    )}
                  </g>
                );
              })}
            </svg>
          )}
        </div>
      )}

      {ready && hd && (
        <div
          className="chart-tip"
          style={{ left: tipLeft, top: 6, transform: 'translateX(-50%)', zIndex: 25 }}
        >
          <div style={{ fontWeight: 700 }}>第 {hd.step} 步</div>
          <div className="mono">
            <span style={{ color: 'rgb(var(--accent-rgb))' }}>■</span> 模型输出 {compactTok(hd.assistant_tokens)}
          </div>
          <div className="mono">
            <span style={{ color: 'rgb(var(--jade-rgb))' }}>■</span> 工具结果 {compactTok(hd.tool_tokens)}
          </div>
          <div className="mono t-muted">累计 {compactTok(hd.cum)}</div>
          {outliers.has(hd.step) && <div className="tiny" style={{ color: 'rgb(var(--amber-rgb))', fontWeight: 600 }}>▲ 工具输出异常偏高</div>}
          {onSelect && <div className="tiny t-muted">点击{selStep === hd.step ? '取消高亮' : '高亮审计行'}</div>}
        </div>
      )}

      {n > 0 && (
        <div className="row gap-8 tiny t-muted" style={{ marginTop: 8, fontSize: '0.82rem', flexWrap: 'wrap', alignItems: 'center' }}>
          <span className="row gap-4">
            <i style={{ width: 10, height: 10, borderRadius: 2, background: 'rgb(var(--accent-rgb))', display: 'inline-block' }} />
            模型输出
          </span>
          <span className="row gap-4">
            <i style={{ width: 10, height: 10, borderRadius: 2, background: 'var(--seg-skills)', display: 'inline-block' }} />
            工具结果
          </span>
          <span className="row gap-4">
            <i style={{ width: 0, height: 0, borderLeft: '4.5px solid transparent', borderRight: '4.5px solid transparent', borderBottom: '8px solid rgb(var(--amber-rgb))', display: 'inline-block' }} />
            工具输出偏高
          </span>
          {scrollable && (
            <span className="row gap-4" style={{ marginLeft: 6 }}>
              <button
                type="button"
                className="icon-btn icon-btn--sm"
                disabled={zoom <= 1}
                onClick={() => {
                  setHover(null);
                  setZoom((z) => Math.max(1, z - 0.5));
                }}
                aria-label="缩小步宽"
                title="缩小步宽"
              >
                −
              </button>
              <span className="mono" style={{ minWidth: 38, textAlign: 'center' }}>
                {Math.round(zoom * 100)}%
              </span>
              <button
                type="button"
                className="icon-btn icon-btn--sm"
                disabled={zoom >= 3}
                onClick={() => {
                  setHover(null);
                  setZoom((z) => Math.min(3, z + 0.5));
                }}
                aria-label="放大步宽"
                title="放大步宽"
              >
                ＋
              </button>
              <span>横向滚动</span>
            </span>
          )}
          <span className="mono" style={{ marginLeft: 'auto' }}>
            {selStep !== null ? `已选第 ${selStep} 步 · 共 ${n} 步` : `共 ${n} 步${scrollable ? ' · 点击柱子联动审计行' : ''}`}
          </span>
        </div>
      )}
    </div>
  );
}