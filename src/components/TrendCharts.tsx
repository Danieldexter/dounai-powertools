import { useMemo, useState } from 'react';
import type { HeatCell, SnapshotPayload } from '../types';
import { compactTok, fmtDateTime, fmtInt, money, sessionLabel } from '../lib/format';
import { ModelCompareCard } from './ModelCompareCard';

export interface BarDatum {
  label: string;
  tip: string;
  inTok: number;
  outTok: number;
  turns: number;
}

/** 带完整坐标系的堆叠柱状图（纯 SVG，X/Y 刻度零裁切，跟随式磨砂浮标） */
export function BarChart({ data, height = 132, viewWidth = 372 }: { data: BarDatum[]; height?: number; viewWidth?: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const W = viewWidth;
  const H = height;
  const padL = 38;
  const padR = 8;
  const padT = 8;
  const padB = 18;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;
  const n = Math.max(1, data.length);
  const rawMax = Math.max(1, ...data.map((d) => d.inTok + d.outTok));
  // 取整到 1/2/5 × 10^n
  const pow = Math.pow(10, Math.floor(Math.log10(rawMax)));
  const frac = rawMax / pow;
  const nice = frac <= 1 ? 1 : frac <= 2 ? 2 : frac <= 5 ? 5 : 10;
  const max = nice * pow;
  const ticks = [0, max / 2, max];
  const slot = innerW / n;
  const barW = Math.max(2, Math.min(slot * 0.62, 22));

  const xLabelIdx = useMemo(() => {
    if (n <= 6) return data.map((_, i) => i);
    const set = new Set<number>([0, Math.round((n - 1) / 3), Math.round(((n - 1) * 2) / 3), n - 1]);
    return Array.from(set).sort((a, b) => a - b);
  }, [n, data.length]);

  const hoverDatum = hover !== null ? data[hover] : null;

  return (
    <div style={{ position: 'relative', width: '100%' }}>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" style={{ display: 'block', height: 'auto' }} role="img" aria-label="用量趋势柱状图">
        {/* 网格线 + Y 轴刻度 */}
        {ticks.map((tv, i) => {
          const y = padT + innerH - (tv / max) * innerH;
          return (
            <g key={i}>
              <line x1={padL} x2={W - padR} y1={y} y2={y} stroke="rgb(var(--ink-rgb) / 0.09)" strokeWidth="1" strokeDasharray={i === 0 ? undefined : '2 3'} />
              <text x={padL - 5} y={y + 3} textAnchor="end" fontSize="8.5" fill="rgb(var(--muted-rgb))" fontFamily="IBM Plex Mono, monospace">
                {compactTok(tv)}
              </text>
            </g>
          );
        })}
        {/* 柱 */}
        {data.map((d, i) => {
          const total = d.inTok + d.outTok;
          const x = padL + slot * i + (slot - barW) / 2;
          const hIn = (d.inTok / max) * innerH;
          const hOut = (d.outTok / max) * innerH;
          const yIn = padT + innerH - hIn;
          const yOut = yIn - hOut;
          const dim = hover !== null && hover !== i;
          return (
            <g key={i} opacity={dim ? 0.45 : 1} style={{ transition: 'opacity .12s' }}>
              {total > 0 ? (
                <>
                  <rect x={x} y={yIn} width={barW} height={Math.max(0.5, hIn)} rx={Math.min(2.5, barW / 2)} fill={hover === i ? 'rgb(var(--accent-rgb))' : 'rgb(var(--accent-rgb) / 0.82)'} />
                  {hOut > 0.4 && <rect x={x} y={yOut} width={barW} height={Math.max(0.5, hOut)} rx={Math.min(2, barW / 2)} fill="var(--seg-skills)" />}
                </>
              ) : (
                <rect x={x} y={padT + innerH - 1.5} width={barW} height={1.5} rx={0.75} fill="rgb(var(--ink-rgb) / 0.12)" />
              )}
              {/* 透明命中区 */}
              <rect
                x={padL + slot * i}
                y={padT}
                width={slot}
                height={innerH}
                fill="transparent"
                onMouseEnter={() => setHover(i)}
                onMouseLeave={() => setHover(null)}
                style={{ cursor: 'crosshair' }}
              />
            </g>
          );
        })}
        {/* X 轴标签：首尾使用 start/end 锚点避免裁切 */}
        {xLabelIdx.map((i) => {
          const cx = padL + slot * i + slot / 2;
          const anchor = i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle';
          const x = i === 0 ? padL : i === n - 1 ? W - padR : cx;
          return (
            <text key={i} x={x} y={H - 5} textAnchor={anchor} fontSize="8.5" fill="rgb(var(--muted-rgb))" fontFamily="IBM Plex Mono, monospace">
              {data[i]?.label}
            </text>
          );
        })}
      </svg>
      {hoverDatum && hover !== null && (
        <div
          className="chart-tip"
          style={{
            left: `${Math.min(78, Math.max(14, ((padL + slot * (hover + 0.5)) / W) * 100))}%`,
            top: 2,
            transform: 'translateX(-50%)',
          }}
        >
          <div style={{ fontWeight: 700 }}>{hoverDatum.tip}</div>
          <div className="mono" style={{ color: 'rgb(var(--secondary-rgb))' }}>
            <span style={{ color: 'rgb(var(--accent-rgb))' }}>■</span> 输入 {compactTok(hoverDatum.inTok)} · <span style={{ color: 'rgb(var(--jade-rgb))' }}>■</span> 输出 {compactTok(hoverDatum.outTok)}
          </div>
          <div className="mono t-muted">{hoverDatum.turns} 轮</div>
        </div>
      )}
    </div>
  );
}

const HEAT_COLORS = ['rgb(var(--ink-rgb) / 0.055)', 'rgb(var(--jade-rgb) / 0.2)', 'rgb(var(--jade-rgb) / 0.42)', 'rgb(var(--jade-rgb) / 0.66)', 'rgb(var(--jade-rgb) / 0.92)'];

function ymd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** 12 周活动热力图：严格 1:1 正方形圆角格阵；fluid=true 时按卡片宽度铺满（看板大卡） */
export function Heatmap({ cells, cellSize = 13, gap = 3, fluid = false }: { cells: HeatCell[]; cellSize?: number; gap?: number; fluid?: boolean }) {
  const map = useMemo(() => new Map(cells.map((c) => [c.day, c])), [cells]);
  const { grid, thresholds } = useMemo(() => {
    const now = new Date();
    const weekdayToday = (now.getDay() + 6) % 7; // 0=周一
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (11 * 7 + weekdayToday));
    const grid: { day: string; cell: HeatCell | undefined; future: boolean }[][] = [];
    for (let col = 0; col < 12; col++) {
      const column: { day: string; cell: HeatCell | undefined; future: boolean }[] = [];
      for (let row = 0; row < 7; row++) {
        const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + col * 7 + row);
        const key = ymd(d);
        const future = d.getTime() > new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
        column.push({ day: key, cell: map.get(key), future });
      }
      grid.push(column);
    }
    const vals = cells.map((c) => c.tokens).filter((v) => v > 0).sort((a, b) => a - b);
    const q = (p: number) => (vals.length ? vals[Math.min(vals.length - 1, Math.floor(vals.length * p))] : 0);
    return { grid, thresholds: [q(0.25), q(0.55), q(0.8)] };
  }, [cells, map]);

  const levelOf = (tokens: number) => {
    if (!tokens || tokens <= 0) return 0;
    if (tokens <= thresholds[0]) return 1;
    if (tokens <= thresholds[1]) return 2;
    if (tokens <= thresholds[2]) return 3;
    return 4;
  };
  const weekdayMarks: Record<number, string> = { 0: '一', 2: '三', 4: '五', 6: '日' };

  const legendSize = fluid ? 20 : cellSize;

  return (
    <div style={fluid ? { width: '100%' } : undefined}>
      <div
        style={
          fluid
            ? { display: 'grid', width: '100%', gridTemplateColumns: `22px repeat(12, minmax(0, 1fr))`, columnGap: gap, rowGap: gap }
            : { display: 'inline-grid', gridTemplateColumns: `14px repeat(12, ${cellSize}px)`, gridAutoRows: `${cellSize}px`, gap }
        }
      >
        {/* 表头占位 */}
        <span />
        {Array.from({ length: 12 }).map((_, c) => (
          <span key={`h${c}`} />
        ))}
        {Array.from({ length: 7 }).map((_, row) => (
          <RowCells key={row} row={row} grid={grid} cellSize={cellSize} levelOf={levelOf} weekdayMark={weekdayMarks[row]} fluid={fluid} />
        ))}
      </div>
      <div className="row gap-5" style={{ marginTop: fluid ? 12 : 8, justifyContent: 'flex-end' }}>
        <span className={fluid ? 't-muted' : 'tiny t-muted'}>少</span>
        {HEAT_COLORS.map((c, i) => (
          <span key={i} style={{ width: legendSize, height: legendSize, borderRadius: fluid ? 5 : 3, background: c, border: '1px solid rgb(var(--ink-rgb) / 0.05)' }} />
        ))}
        <span className={fluid ? 't-muted' : 'tiny t-muted'}>多</span>
      </div>
    </div>
  );
}

/** CSS grid 按行填充：每个 weekday 行生成左侧星期锚点 + 12 周格子 */
function RowCells({
  row,
  grid,
  cellSize,
  levelOf,
  weekdayMark,
  fluid,
}: {
  row: number;
  grid: { day: string; cell: HeatCell | undefined; future: boolean }[][];
  cellSize: number;
  levelOf: (tokens: number) => number;
  weekdayMark?: string;
  fluid?: boolean;
}) {
  const boxStyle = fluid ? { width: '100%', aspectRatio: '1 / 1' } : { width: cellSize, height: cellSize };
  return (
    <>
      <span style={{ fontSize: fluid ? '0.74rem' : '0.62rem', color: 'rgb(var(--muted-rgb))', display: 'flex', alignItems: 'center', justifyContent: 'center', lineHeight: 1 }}>{weekdayMark ?? ''}</span>
      {grid.map((col, c) => {
        const item = col[row];
        if (item.future) {
          return <span key={c} style={{ ...boxStyle, borderRadius: fluid ? 6 : 3, background: 'transparent' }} />;
        }
        const tokens = item.cell?.tokens ?? 0;
        const lvl = levelOf(tokens);
        return (
          <span
            key={c}
            title={`${item.day} · ${compactTok(tokens)} tok · ${item.cell?.turns ?? 0} 轮`}
            style={{
              ...boxStyle,
              borderRadius: fluid ? 6 : 3,
              background: HEAT_COLORS[lvl],
              border: '1px solid rgb(var(--ink-rgb) / 0.05)',
              boxShadow: lvl >= 3 ? 'inset 0 1px 0 rgb(255 255 255 / 0.25)' : undefined,
            }}
          />
        );
      })}
    </>
  );
}

/** 面板 · 趋势页：无裁切柱状图 + 1:1 热力图 + 会话 Top + 压缩事件 + 换模型比价 */
export function TrendCharts({ snapshot }: { snapshot: SnapshotPayload }) {
  const [range, setRange] = useState<'24h' | '14d'>('24h');
  const { trend, pricing, cost } = snapshot;

  const hourly: BarDatum[] = useMemo(() => {
    const rows = Array.from({ length: 24 }, (_, h) => trend.hourly.find((x) => x.h === h) ?? { h, in_tok: 0, out_tok: 0, turns: 0 });
    return rows.map((r) => ({
      label: `${String(r.h).padStart(2, '0')}`,
      tip: `${String(r.h).padStart(2, '0')}:00 – ${String((r.h + 1) % 24).padStart(2, '0')}:00`,
      inTok: r.in_tok,
      outTok: r.out_tok,
      turns: r.turns,
    }));
  }, [trend.hourly]);

  const daily: BarDatum[] = useMemo(() => {
    const last = trend.daily.slice(-14);
    return last.map((d) => ({ label: d.day.slice(5), tip: d.day, inTok: d.in_tok, outTok: d.out_tok, turns: d.turns }));
  }, [trend.daily]);

  const data = range === '24h' ? hourly : daily;
  const sumIn = data.reduce((a, b) => a + b.inTok, 0);
  const sumOut = data.reduce((a, b) => a + b.outTok, 0);
  const sumTurns = data.reduce((a, b) => a + b.turns, 0);
  const topMax = Math.max(...trend.top_sessions.map((s) => s.cost_cny), 1e-9);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {/* 用量柱状图 */}
      <div className="glass-card" style={{ padding: '10px 12px 8px' }}>
        <div className="row-between" style={{ marginBottom: 4 }}>
          <div className="row gap-6">
            <span style={{ fontWeight: 700, fontSize: '0.92rem' }}>用量趋势</span>
            <span className="row gap-4 tiny t-muted">
              <i style={{ width: 7, height: 7, borderRadius: 2, background: 'rgb(var(--accent-rgb))', display: 'inline-block' }} />
              输入
              <i style={{ width: 7, height: 7, borderRadius: 2, background: 'var(--seg-skills)', display: 'inline-block', marginLeft: 4 }} />
              输出
            </span>
          </div>
          <div className="seg">
            <button type="button" data-active={range === '24h'} onClick={() => setRange('24h')}>
              今日 24h
            </button>
            <button type="button" data-active={range === '14d'} onClick={() => setRange('14d')}>
              近 14 天
            </button>
          </div>
        </div>
        <BarChart data={data} height={132} viewWidth={372} />
        <div className="row-between tiny t-muted" style={{ marginTop: 3 }}>
          <span>
            合计 <b className="mono t-sec">{sumTurns}</b> 轮
          </span>
          <span className="mono">
            输入 {compactTok(sumIn)} · 输出 {compactTok(sumOut)} tok
          </span>
        </div>
      </div>

      {/* 12 周热力图 */}
      <div className="glass-card" style={{ padding: '10px 12px 9px' }}>
        <div className="row-between" style={{ marginBottom: 8 }}>
          <span style={{ fontWeight: 700, fontSize: '0.92rem' }}>12 周活动热力图</span>
          <span className="tiny t-muted">每日 Token · 活跃 {trend.totals.active_days} 天</span>
        </div>
        <Heatmap cells={trend.heatmap} cellSize={13} gap={3} />
      </div>

      {/* 会话消耗 Top */}
      {trend.top_sessions.length > 0 && (
        <div className="glass-card" style={{ padding: '10px 12px' }}>
          <div className="row-between" style={{ marginBottom: 6 }}>
            <span style={{ fontWeight: 700, fontSize: '0.92rem' }}>会话消耗 Top</span>
            <span className="tiny t-muted">近 30 天累计 {fmtInt(trend.totals.turns)} 轮</span>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {trend.top_sessions.slice(0, 3).map((s) => (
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
        </div>
      )}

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