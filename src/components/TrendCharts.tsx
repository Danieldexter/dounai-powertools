import { Fragment, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import type { HeatCell, SnapshotPayload } from '../types';
import { compactTok, fmtDateTime, fmtInt, fmtPoints, money, pointsOf, sessionLabel } from '../lib/format';
import { useMeasure } from '../lib/useMeasure';
import { buildTrendBars, RANGE_LABELS, shortModel, type BarDatum, type BarMetric, type BarRange, type BarSeries } from '../lib/trendBars';
import { ModelCompareCard } from './ModelCompareCard';

export type { BarDatum, BarSeries };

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

/**
 * 真实像素坐标系堆叠柱状图：ResizeObserver 量容器宽度，SVG 直接按 CSS 像素绘制，
 * 轴刻度恒定 12px（不随 viewBox 等比缩放）；支持任意多序列堆叠、4 档 Y 轴刻度与磨砂浮标。
 */
export function BarChart({
  data,
  series,
  height = 300,
  fill = false,
  formatValue = compactTok,
  unit = 'tok',
  ariaLabel = '用量趋势柱状图',
}: {
  data: BarDatum[];
  series: BarSeries[];
  height?: number;
  /** true 时铺满父容器（父容器需 position:relative 且有确定高度） */
  fill?: boolean;
  formatValue?: (v: number) => string;
  unit?: string;
  ariaLabel?: string;
}) {
  const [wrapRef, size] = useMeasure<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const W = size.w;
  const H = fill ? Math.max(160, size.h) : height;

  useEffect(() => {
    if (hover !== null && hover >= data.length) setHover(null);
  }, [data.length, hover]);

  const padL = 62;
  const padR = 12;
  const padT = 16;
  const padB = 30;
  const innerW = Math.max(10, W - padL - padR);
  const innerH = Math.max(10, H - padT - padB);
  const n = Math.max(1, data.length);
  const totals = data.map((d) => d.values.reduce((a, b) => a + Math.max(0, b || 0), 0));
  const totalSum = totals.reduce((a, b) => a + b, 0);
  // 同长度数据切换（换时间窗/维度/会话）也要清 hover；用首尾标签+合计签名避免后台刷新误清
  const barSig = `${data.length}|${data[0]?.label ?? ''}|${data[data.length - 1]?.label ?? ''}|${totalSum}`;
  useEffect(() => {
    setHover(null);
  }, [barSig]);
  const rawMax = Math.max(1, ...totals);
  const hasData = totalSum > 0;
  const step = hasData ? niceStep(rawMax / 4) : 1;
  const max = step * 4;
  const ticks = [0, step, step * 2, step * 3, step * 4];
  const slot = innerW / n;
  const barW = Math.max(2, Math.min(slot * 0.62, 30));
  const ready = W > 64 && H > 44;

  // X 轴标签：按像素间距排版——首尾锚点 + 中间按步长抽稀，保证任意宽度下标签都不重叠、不被裁切
  const labelW = 42;
  const labelGap = 10;
  const every = Math.max(1, Math.ceil(data.length / Math.max(2, Math.floor(innerW / (labelW + labelGap)))));
  const xLabels: { i: number; x: number; anchor: 'start' | 'middle' | 'end' }[] = [];
  if (data.length > 0) {
    if (data.length === 1) {
      xLabels.push({ i: 0, x: padL + slot / 2, anchor: 'middle' });
    } else {
      const lastIdx = data.length - 1;
      const lastX = W - padR;
      xLabels.push({ i: 0, x: padL, anchor: 'start' });
      let prevRight = padL + labelW;
      for (let i = every; i < lastIdx; i += every) {
        const cx = padL + slot * i + slot / 2;
        if (cx - labelW / 2 < prevRight + labelGap) continue;
        if (cx + labelW / 2 > lastX - labelW - labelGap) continue;
        xLabels.push({ i, x: cx, anchor: 'middle' });
        prevRight = cx + labelW / 2;
      }
      xLabels.push({ i: lastIdx, x: lastX, anchor: 'end' });
    }
  }

  const hoverDatum = hover !== null && hover < data.length ? data[hover] : null;
  const tipHalf = Math.min(120, Math.max(40, W / 2 - 6));
  const hoverCx = hover !== null ? padL + slot * (hover + 0.5) : 0;

  return (
    <div ref={wrapRef} style={fill ? { position: 'absolute', inset: 0 } : { position: 'relative', width: '100%', height }}>
      {ready && (
        <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} style={{ display: 'block', overflow: 'visible' }} role="img" aria-label={ariaLabel}>
          {/* 网格线 + Y 轴刻度（真实 12px） */}
          {ticks.map((tv, i) => {
            const y = padT + innerH - (tv / max) * innerH;
            return (
              <g key={i}>
                <line x1={padL} x2={W - padR} y1={y} y2={y} stroke="rgb(var(--ink-rgb) / 0.09)" strokeWidth="1" strokeDasharray={i === 0 ? undefined : '2 3'} />
                <text x={padL - 8} y={y + 4} textAnchor="end" fontSize="12" fill="rgb(var(--muted-rgb))" fontFamily="IBM Plex Mono, monospace">
                  {formatValue(tv)}
                </text>
              </g>
            );
          })}
          {/* 悬停列高亮背景 */}
          {hover !== null && hover < data.length && (
            <rect x={padL + slot * hover} y={padT} width={slot} height={innerH} fill="rgb(var(--ink-rgb) / 0.04)" />
          )}
          {/* 堆叠柱 */}
          {data.map((d, i) => {
            const dim = hover !== null && hover !== i;
            let acc = 0;
            return (
              <g key={i} opacity={dim ? 0.42 : 1} style={{ transition: 'opacity .12s' }}>
                {d.values.map((rawVal, k) => {
                  const val = Math.max(0, rawVal || 0);
                  if (val <= 0) return null;
                  const h = (val / max) * innerH;
                  const y = padT + innerH - acc - h;
                  acc += h;
                  const color = series[k]?.color ?? 'rgb(var(--accent-rgb))';
                  return (
                    <rect
                      key={k}
                      x={padL + slot * i + (slot - barW) / 2}
                      y={y}
                      width={barW}
                      height={Math.max(0.6, h)}
                      rx={Math.min(2.5, barW / 2)}
                      fill={color}
                      opacity={series[k]?.key === '__other__' ? 0.7 : 1}
                    />
                  );
                })}
                {totals[i] <= 0 && (
                  <rect x={padL + slot * i + (slot - barW) / 2} y={padT + innerH - 1.5} width={barW} height={1.5} rx={0.75} fill="rgb(var(--ink-rgb) / 0.12)" />
                )}
              </g>
            );
          })}
          {/* 悬停竖线 */}
          {hover !== null && hover < data.length && (
            <line x1={hoverCx} x2={hoverCx} y1={padT} y2={padT + innerH} stroke="rgb(var(--ink-rgb) / 0.22)" strokeWidth="1" strokeDasharray="3 3" pointerEvents="none" />
          )}
          {/* 命中区（整列） */}
          {data.map((_, i) => (
            <rect
              key={`hit-${i}`}
              x={padL + slot * i}
              y={padT}
              width={slot}
              height={innerH}
              fill="transparent"
              onMouseEnter={() => setHover(i)}
              onMouseLeave={() => setHover((h) => (h === i ? null : h))}
              style={{ cursor: 'crosshair' }}
            />
          ))}
          {/* X 轴标签 */}
          {xLabels.map(({ i, x, anchor }) => (
            <text key={i} x={x} y={H - 8} textAnchor={anchor} fontSize="12" fill="rgb(var(--muted-rgb))" fontFamily="IBM Plex Mono, monospace">
              {data[i]?.label}
            </text>
          ))}
        </svg>
      )}
      {ready && hoverDatum && (
        <div
          className="chart-tip"
          style={{
            left: clampNum(hoverCx, tipHalf, Math.max(tipHalf, W - tipHalf)),
            top: 4,
            transform: 'translateX(-50%)',
            zIndex: 20,
          }}
        >
          <div style={{ fontWeight: 700 }}>{hoverDatum.tip}</div>
          {series.map((s, k) => {
            const v = hoverDatum.values[k] ?? 0;
            if (!v) return null;
            return (
              <div key={s.key} className="mono" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <i style={{ width: 7, height: 7, borderRadius: 2, background: s.color, display: 'inline-block', flex: 'none' }} />
                <span>{s.name}</span>
                <b style={{ marginLeft: 'auto', paddingLeft: 14 }}>
                  {formatValue(v)} {unit}
                </b>
              </div>
            );
          })}
          {hoverDatum.turns !== undefined && <div className="mono t-muted">{hoverDatum.turns} 轮</div>}
        </div>
      )}
    </div>
  );
}

const HEAT_COLORS = ['rgb(var(--ink-rgb) / 0.055)', 'rgb(var(--jade-rgb) / 0.2)', 'rgb(var(--jade-rgb) / 0.42)', 'rgb(var(--jade-rgb) / 0.66)', 'rgb(var(--jade-rgb) / 0.92)'];
const WEEKDAY_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

function ymd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

interface HeatItem {
  day: string;
  week: Date;
  cell: HeatCell | undefined;
  future: boolean;
}

/**
 * 12 周活动热力图：格宽 clamp(14px, 1.5vw, 22px) 居中（不再被半栏拉伸成 34px 巨块）、
 * 顶部月份锚点、磨砂跟随浮标（日期 / Token / 轮次 / 点数）、点击格子筛选当日会话。
 */
export function Heatmap({
  cells,
  gap = 3,
  rate = 100,
  selectedDay = null,
  onSelectDay,
}: {
  cells: HeatCell[];
  gap?: number;
  rate?: number;
  selectedDay?: string | null;
  onSelectDay?: (day: string | null) => void;
}) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [tip, setTip] = useState<{ item: HeatItem; x: number; y: number } | null>(null);

  const { cols, thresholds, monthCols } = useMemo(() => {
    const map = new Map(cells.map((c) => [c.day, c]));
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const weekdayToday = (now.getDay() + 6) % 7;
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (77 + weekdayToday));
    const cols: HeatItem[][] = [];
    for (let col = 0; col < 12; col++) {
      const column: HeatItem[] = [];
      for (let row = 0; row < 7; row++) {
        const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + col * 7 + row);
        const key = ymd(d);
        column.push({ day: key, week: d, cell: map.get(key), future: d.getTime() > todayStart.getTime() });
      }
      cols.push(column);
    }
    const vals = cells
      .map((c) => c.tokens)
      .filter((v) => v > 0)
      .sort((a, b) => a - b);
    const q = (p: number) => (vals.length ? vals[Math.min(vals.length - 1, Math.floor(vals.length * p))] : 0);
    // 月份锚点：按月首次出现列取候选；首月只占 1 列时让位给下个月，后续冲突则右移一格（仍在同月内才标）
    const cands: { c: number; m: number }[] = [];
    for (let c = 0; c < 12; c++) {
      const m = cols[c][0].week.getMonth();
      const prevM = c > 0 ? cols[c - 1][0].week.getMonth() : -1;
      if (c === 0 || m !== prevM) cands.push({ c, m });
    }
    const monthCols = new Map<number, string>();
    const placed: number[] = [];
    for (let i = 0; i < cands.length; i++) {
      const cand = cands[i];
      const m = cand.m;
      let c = cand.c;
      // 首月与下个月只隔 1 列（首月往往只是残周）：跳过首月，保证下个月正常落标
      if (i === 0 && cands.length > 1 && cands[1].c - c < 2) continue;
      const prev = placed.length ? placed[placed.length - 1] : -10;
      if (c - prev < 2) c = prev + 2;
      if (c >= 12) continue;
      // 右移后若已落到别的月份列则放弃，避免把下个月标成当前月
      if (cols[c][0].week.getMonth() !== m) continue;
      monthCols.set(c, `${m + 1}月`);
      placed.push(c);
    }
    return { cols, thresholds: [q(0.25), q(0.55), q(0.8)], monthCols };
  }, [cells]);

  const levelOf = (tokens: number) => {
    if (!tokens || tokens <= 0) return 0;
    if (tokens <= thresholds[0]) return 1;
    if (tokens <= thresholds[1]) return 2;
    if (tokens <= thresholds[2]) return 3;
    return 4;
  };
  const weekdayMarks: Record<number, string> = { 0: '一', 2: '三', 4: '五', 6: '日' };

  const showTip = (item: HeatItem, el: HTMLElement) => {
    const root = rootRef.current;
    if (!root) return;
    const rr = root.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    setTip({ item, x: r.left - rr.left + r.width / 2, y: r.top - rr.top });
  };

  const tipItem = tip?.item ?? null;
  const tipTokens = tipItem?.cell?.tokens ?? 0;
  const tipTurns = tipItem?.cell?.turns ?? 0;
  const tipCost = tipItem?.cell?.cost_cny ?? 0;
  const rootW = rootRef.current?.clientWidth ?? 360;
  const tipHalf = Math.min(112, rootW / 2);
  const tipLeft = tip ? clampNum(tip.x, tipHalf, Math.max(tipHalf, rootW - tipHalf)) : 0;
  const tipBelow = tip ? tip.y < 92 : false;

  return (
    <div ref={rootRef} className="heat-wrap" style={{ '--heat-gap': `${gap}px` } as CSSProperties}>
      {/* 月份标签行 */}
      <div className="heat-grid heat-month-row">
        <span />
        {Array.from({ length: 12 }).map((_, c) => (
          <span key={`m${c}`} className="heat-month-label">
            {monthCols.get(c) ?? ''}
          </span>
        ))}
      </div>
      {/* 7 行 × 12 周格子：随卡片宽度自适应放大 */}
      <div className="heat-grid">
        {Array.from({ length: 7 }).map((_, row) => (
          <Fragment key={row}>
            <span className="heat-week-label">{weekdayMarks[row] ?? ''}</span>
            {cols.map((col, c) => {
              const item = col[row];
              if (item.future) return <span key={c} className="heat-cell heat-cell--future" aria-hidden="true" />;
              const tokens = item.cell?.tokens ?? 0;
              const lvl = levelOf(tokens);
              const selected = selectedDay === item.day;
              return (
                <button
                  key={c}
                  type="button"
                  className={`heat-cell${selected ? ' is-selected' : ''}`}
                  style={{
                    background: HEAT_COLORS[lvl],
                    boxShadow: lvl >= 3 ? 'inset 0 1px 0 rgb(255 255 255 / 0.25)' : undefined,
                  }}
                  aria-label={`${item.day} ${compactTok(tokens)} tok ${item.cell?.turns ?? 0} 轮`}
                  aria-pressed={selected}
                  onMouseEnter={(e) => showTip(item, e.currentTarget)}
                  onMouseLeave={() => setTip((t) => (t && t.item.day === item.day ? null : t))}
                  onFocus={(e) => showTip(item, e.currentTarget)}
                  onBlur={() => setTip((t) => (t && t.item.day === item.day ? null : t))}
                  onClick={() => onSelectDay?.(selected ? null : item.day)}
                />
              );
            })}
          </Fragment>
        ))}
      </div>
      {/* 图例 + 已筛选提示 */}
      <div className="row-between" style={{ width: '100%', marginTop: 12, gap: 8, flexWrap: 'wrap' }}>
        <div>
          {onSelectDay && selectedDay && (
            <button type="button" className="chip chip-coral" style={{ cursor: 'pointer', border: 'none', height: 24 }} onClick={() => onSelectDay(null)} title="清除日期筛选">
              已筛选 {selectedDay} · 清除 ✕
            </button>
          )}
        </div>
        <div className="row gap-4" style={{ marginLeft: 'auto' }}>
          <span className="tiny t-muted">少</span>
          {HEAT_COLORS.map((c, i) => (
            <span key={i} style={{ width: 16, height: 16, borderRadius: 4, background: c, border: '1px solid rgb(var(--ink-rgb) / 0.06)', display: 'inline-block' }} />
          ))}
          <span className="tiny t-muted">多</span>
        </div>
      </div>
      {/* 磨砂跟随浮标 */}
      {tip && tipItem && (
        <div
          className="chart-tip heat-tip"
          style={
            tipBelow
              ? { left: tipLeft, top: tip.y + 14, transform: 'translateX(-50%)', zIndex: 25 }
              : { left: tipLeft, top: tip.y - 10, transform: 'translate(-50%, -100%)', zIndex: 25 }
          }
        >
          <div style={{ fontWeight: 700 }}>
            {tipItem.day} <span className="t-muted">{WEEKDAY_NAMES[tipItem.week.getDay()]}</span>
          </div>
          <div className="mono">
            Token <b>{compactTok(tipTokens)}</b> · {tipTurns} 轮
          </div>
          <div className="mono t-muted">消耗 {fmtPoints(pointsOf(tipCost, rate))} 点</div>
        </div>
      )}
    </div>
  );
}

/** 面板 · 趋势页：真实像素柱状图（190px，三维度 × 四时间窗）+ 热力图（点击筛选）+ 会话 Top + 压缩事件 + 换模型比价 */
export function TrendCharts({ snapshot }: { snapshot: SnapshotPayload }) {
  const [range, setRange] = useState<BarRange>('24h');
  const [metric, setMetric] = useState<BarMetric>('tokens');
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const { trend, pricing, cost, settings } = snapshot;
  const rate = settings.points_per_cny > 0 ? settings.points_per_cny : 100;
  const bars = useMemo(() => buildTrendBars(trend, { range, metric, rate }), [trend, range, metric, rate]);

  const daySessions = trend.day_sessions ?? [];
  const filteredDay = useMemo(() => (selectedDay ? daySessions.filter((d) => d.day === selectedDay) : []), [daySessions, selectedDay]);
  // 数据刷新/跨天/窗口滑动后，所选日期若已不存在则自动清除，避免「已筛选」chip 与空列表残留
  useEffect(() => {
    if (selectedDay && !trend.heatmap.some((c) => c.day === selectedDay)) setSelectedDay(null);
  }, [selectedDay, trend.heatmap]);
  const topList = selectedDay
    ? filteredDay.map((d) => ({ session: d.session, title: d.title ?? null, cost_cny: d.cost_cny ?? 0, turns: d.turns }))
    : trend.top_sessions;
  const topMax = Math.max(...topList.map((s) => s.cost_cny), 1e-9);
  const RANGES: BarRange[] = ['24h', '7d', '14d', '30d'];
  const METRICS: { key: BarMetric; label: string }[] = [
    { key: 'tokens', label: 'Token' },
    { key: 'points', label: '点数' },
    { key: 'models', label: '模型' },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {/* 用量柱状图 */}
      <div className="glass-card" style={{ padding: '10px 12px 8px' }}>
        <div className="row-between" style={{ marginBottom: 6, gap: 8 }}>
          <span style={{ fontWeight: 700, fontSize: '0.92rem' }}>用量趋势</span>
          <div className="seg">
            {RANGES.map((r) => (
              <button key={r} type="button" data-active={range === r} onClick={() => setRange(r)}>
                {RANGE_LABELS[r]}
              </button>
            ))}
          </div>
        </div>
        <div className="row-between" style={{ marginBottom: 4, gap: 8, flexWrap: 'wrap' }}>
          <div className="seg">
            {METRICS.map((m) => (
              <button key={m.key} type="button" data-active={metric === m.key} onClick={() => setMetric(m.key)}>
                {m.label}
              </button>
            ))}
          </div>
          <span className="row gap-6 tiny t-muted" style={{ flexWrap: 'wrap' }}>
            {bars.series.slice(0, 3).map((s) => (
              <span key={s.key} className="row gap-4">
                <i style={{ width: 7, height: 7, borderRadius: 2, background: s.color, display: 'inline-block' }} />
                {metric === 'models' ? shortModel(s.name) : s.name.replace(' tok', '')}
              </span>
            ))}
            {bars.series.length > 3 && <span>+{bars.series.length - 3}</span>}
          </span>
        </div>
        <BarChart data={bars.data} series={bars.series} height={190} formatValue={bars.formatValue} unit={bars.unit} />
        <div className="row-between tiny t-muted" style={{ marginTop: 4 }}>
          <span>
            合计 <b className="mono t-sec">{bars.totals.turns}</b> 轮
          </span>
          <span className="mono">
            {metric === 'points'
              ? `消耗 ${fmtPoints(bars.totals.points)} 点`
              : `输入 ${compactTok(bars.totals.inTok)} · 输出 ${compactTok(bars.totals.outTok)} tok`}
          </span>
        </div>
      </div>

      {/* 12 周活力图 */}
      <div className="glass-card" style={{ padding: '12px 14px 10px' }}>
        <div className="row-between" style={{ marginBottom: 8, gap: 8 }}>
          <div className="row gap-6">
            <span style={{ fontWeight: 700, fontSize: '0.98rem' }}>12 周活力图</span>
            <span className="chip chip-jade" style={{ height: 20, fontSize: '0.78rem' }}>活跃 {trend.totals.active_days} 天</span>
          </div>
          <span className="tiny t-muted">{fmtInt(trend.totals.turns)} 轮</span>
        </div>
        <Heatmap cells={trend.heatmap} gap={4} rate={rate} selectedDay={selectedDay} onSelectDay={setSelectedDay} />
      </div>

      {/* 会话消耗 Top（支持按热力图所选日期筛选） */}
      {topList.length > 0 || selectedDay ? (
        <div className="glass-card" style={{ padding: '10px 12px' }}>
          <div className="row-between" style={{ marginBottom: 6 }}>
            <span style={{ fontWeight: 700, fontSize: '0.92rem' }}>会话消耗 Top</span>
            <span className="tiny t-muted">
              {selectedDay ? `${selectedDay} · ${topList.length} 个会话` : `近 30 天累计 ${fmtInt(trend.totals.turns)} 轮`}
            </span>
          </div>
          {topList.length === 0 ? (
            <div className="tiny t-muted" style={{ padding: '6px 0' }}>
              {selectedDay ? '当日暂无会话记录（更早日期未在本地聚合范围内）' : '暂无会话消耗数据'}
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {topList.slice(0, selectedDay ? 5 : 3).map((s) => (
                <div key={s.session}>
                  <div className="row-between gap-8">
                    <span className="truncate" style={{ fontSize: '0.82rem', fontWeight: 500 }} title={s.title ?? s.session}>
                      {sessionLabel(s)}
                    </span>
                    <span className="mono tiny" style={{ flex: 'none', fontWeight: 600 }}>
                      {money(s.cost_cny, pricing)}
                    </span>
                  </div>
                  <div style={{ height: 4, borderRadius: 2, background: 'rgb(var(--ink-rgb) / 0.07)', marginTop: 3, overflow: 'hidden' }}>
                    <div style={{ width: `${Math.max(3, (s.cost_cny / topMax) * 100)}%`, height: '100%', borderRadius: 2, background: 'linear-gradient(90deg, rgb(var(--accent-rgb) / .85), rgb(var(--accent-rgb) / .55))' }} />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : null}

      {/* 压缩事件 */}
      {trend.compact_events.length > 0 && (
        <div className="glass-card" style={{ padding: '10px 12px' }}>
          <div className="row-between" style={{ marginBottom: 6 }}>
            <span style={{ fontWeight: 700, fontSize: '0.92rem' }}>上下文压缩事件</span>
            <span className="tiny t-muted">{trend.compact_events.length} 次</span>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {trend.compact_events.slice(0, 3).map((e) => (
              <div key={`${e.id}-${e.ts}`} className="row-between tiny">
                <span className="mono t-muted">{fmtDateTime(e.ts)}</span>
                <span className="mono">
                  {compactTok(e.from_tokens)}
                  <span className="t-muted"> → </span>
                  <b>{compactTok(e.to_tokens)}</b>
                  <span className="t-coral" style={{ marginLeft: 5 }}>
                    丢弃 {compactTok(e.drop_tokens)}
                  </span>
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 换模型比价 */}
      <ModelCompareCard compare={snapshot.compare} pricing={pricing} inTok={cost.today_in} outTok={cost.today_out} />
    </div>
  );
}