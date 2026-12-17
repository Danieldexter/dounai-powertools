import { useEffect, useMemo, useRef, useState } from 'react';
import {
  LayoutGrid,
  Bot,
  Search,
  ShieldCheck,
  ChartColumn,
  Settings,
  RefreshCw,
  Palette,
  ExternalLink,
  Pin,
  PinOff,
  Download,
  FileText,
  ChevronRight,
  Sparkles,
  Activity,
  TrendingUp,
  Wallet,
  Layers,
  Flame,
  Gauge,
  Timer,
  Wrench,
  ListTree,
  CircleAlert,
  CircleCheck,
  ScanEye,
  Archive,
  Stethoscope,
  ArrowDownRight,
  LoaderCircle,
  FolderOpen,
  Zap,
  Minus,
  X,
} from 'lucide-react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import type { ReactNode } from 'react';
import type { AgentInfo, AgentSummary, ContextAuditReport, MdExportOptions, RangeKey, SearchHit, SnapshotPayload, ThemeName, TurnRow } from '../types';
import type { DashView } from '../store/usePowertoolsStore';
import { activeSessionIdOf, dashboardSessionIdOf, usePowertoolsStore } from '../store/usePowertoolsStore';
import { getAgentDetail, getContextAudit, getSubagents, isTauri, searchHistory, setWindowMode } from '../lib/api';
import { anomalyLabel, compactTok, flagLabel, fmtClock, fmtDateTime, fmtInt, fmtMultiplier, fmtPoints, money, parseHighlight, pct, pointsOf, relTime, roleLabel, sessionLabel } from '../lib/format';
import { PetAvatar, derivePetState } from '../components/PetRig';
import { PrismBar, Ring, Sparkline, ToastHost } from '../components/common';
import { ContextBreakdownCard } from '../components/ContextBreakdownCard';
import { SessionStatsCard } from '../components/SessionStatsCard';
import { BarChart, Heatmap } from '../components/TrendCharts';
import { ModelCompareCard } from '../components/ModelCompareCard';
import { SettingsSearch } from '../components/SettingsSearch';
import { modelShort, sourceChip } from '../components/SpineHeader';

const NAV: { key: DashView; label: string; icon: typeof LayoutGrid }[] = [
  { key: 'overview', label: '总览', icon: LayoutGrid },
  { key: 'sessions', label: '会话与子智能体', icon: Bot },
  { key: 'search', label: '全文搜索与归档', icon: Search },
  { key: 'anomalies', label: '异常与上下文体检', icon: ShieldCheck },
  { key: 'trends', label: '趋势与比价', icon: ChartColumn },
  { key: 'settings', label: '价目与设置', icon: Settings },
];

function fmtBytes(b: number): string {
  if (b < 1024) return `${b} B`;
  if (b < 1048576) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / 1048576).toFixed(2)} MB`;
}

function statusTone(status: string): { text: string; color: string } {
  switch (status) {
    case 'running':
      return { text: '运行中', color: 'rgb(var(--jade-rgb))' };
    case 'waiting':
      return { text: '等待中', color: 'rgb(var(--amber-rgb))' };
    default:
      return { text: '已静止', color: 'rgb(var(--muted-rgb))' };
  }
}

/* ========================================================================== */
/* 总览视图                                                                    */
/* ========================================================================== */

function Kpi({
  icon,
  label,
  value,
  sub,
  extra,
  tone = 'accent',
  hint,
  span,
}: {
  icon: ReactNode;
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  extra?: ReactNode;
  tone?: 'accent' | 'jade' | 'amber' | 'coral';
  hint?: string;
  span?: 2 | 3;
}) {
  return (
    <div
      className="glass-card"
      title={hint}
      style={{ padding: '15px 16px', display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0, gridColumn: span ? `span ${span}` : undefined }}
    >
      <div className="row gap-6">
        <span
          style={{
            width: 28,
            height: 28,
            borderRadius: 9,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: `rgb(var(--${tone}-rgb) / 0.13)`,
            color: `rgb(var(--${tone}-rgb))`,
            flex: 'none',
          }}
        >
          {icon}
        </span>
        <span className="t-muted" style={{ fontWeight: 600, fontSize: '0.9rem' }}>
          {label}
        </span>
      </div>
      <div className="mono" style={{ fontSize: '1.66rem', fontWeight: 700, letterSpacing: '-0.02em', lineHeight: 1.15 }}>
        {value}
      </div>
      {sub && <div className="t-muted" style={{ fontSize: '0.86rem', lineHeight: 1.45 }}>{sub}</div>}
      {extra}
    </div>
  );
}

/** 上下文累计曲线（SVG，含 300K 上限虚线） */
function CumChart({ points, limit }: { points: number[]; limit: number }) {
  const W = 620;
  const H = 172;
  const padL = 54;
  const padR = 12;
  const padT = 12;
  const padB = 22;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;
  const maxV = Math.max(limit * 1.04, ...points, 1);
  const n = points.length;
  const xs = (i: number) => padL + (n <= 1 ? innerW / 2 : (i / (n - 1)) * innerW);
  const ys = (v: number) => padT + innerH - Math.max(0, Math.min(1, v / maxV)) * innerH;
  const line = points.map((v, i) => `${i === 0 ? 'M' : 'L'}${xs(i).toFixed(1)},${ys(v).toFixed(1)}`).join(' ');
  const area = n > 0 ? `${line} L${xs(n - 1).toFixed(1)},${padT + innerH} L${xs(0).toFixed(1)},${padT + innerH} Z` : '';
  const ticks = [0, maxV / 2, maxV];
  const last = n > 0 ? points[n - 1] : 0;

  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" style={{ display: 'block', height: 'auto' }} role="img" aria-label="上下文累计曲线">
      <defs>
        <linearGradient id="cumFill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="rgb(var(--accent-rgb))" stopOpacity="0.28" />
          <stop offset="100%" stopColor="rgb(var(--accent-rgb))" stopOpacity="0.02" />
        </linearGradient>
      </defs>
      {ticks.map((tv, i) => (
        <g key={i}>
          <line x1={padL} x2={W - padR} y1={ys(tv)} y2={ys(tv)} stroke="rgb(var(--ink-rgb) / 0.08)" strokeDasharray={i === 0 ? undefined : '2 3'} />
          <text x={padL - 6} y={ys(tv) + 3} textAnchor="end" fontSize="11.5" fill="rgb(var(--muted-rgb))" fontFamily="IBM Plex Mono, monospace">
            {compactTok(tv)}
          </text>
        </g>
      ))}
      {/* 上限虚线 */}
      <line x1={padL} x2={W - padR} y1={ys(limit)} y2={ys(limit)} stroke="rgb(var(--coral-rgb) / 0.72)" strokeWidth="1.2" strokeDasharray="5 4" />
      <text x={W - padR - 2} y={ys(limit) - 4} textAnchor="end" fontSize="11.5" fill="rgb(var(--coral-rgb))" fontFamily="IBM Plex Mono, monospace">
        上限 {compactTok(limit)}
      </text>
      {n > 0 && (
        <>
          <path d={area} fill="url(#cumFill)" />
          <path d={line} fill="none" stroke="rgb(var(--accent-rgb))" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" />
          <circle cx={xs(n - 1)} cy={ys(last)} r="3.2" fill="rgb(var(--accent-rgb))" />
          <circle cx={xs(n - 1)} cy={ys(last)} r="7" fill="rgb(var(--accent-rgb) / 0.18)" />
          <text x={Math.min(xs(n - 1), W - padR - 44)} y={Math.max(padT + 8, ys(last) - 9)} textAnchor="end" fontSize="12" fontWeight="700" fill="rgb(var(--ink-rgb))" fontFamily="IBM Plex Mono, monospace">
            {compactTok(last)}
          </text>
          <text x={padL} y={H - 6} fontSize="11.5" fill="rgb(var(--muted-rgb))" fontFamily="IBM Plex Mono, monospace">
            第 1 轮
          </text>
          <text x={W - padR} y={H - 6} textAnchor="end" fontSize="11.5" fill="rgb(var(--muted-rgb))" fontFamily="IBM Plex Mono, monospace">
            第 {Math.max(1, n - 1)} 轮
          </text>
        </>
      )}
    </svg>
  );
}

/** 每步模型输出 / 工具结果堆叠柱状图 */
function StepChart({ steps }: { steps: AgentInfo['steps'] }) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 620;
  const H = 330;
  const padL = 52;
  const padR = 12;
  const padT = 12;
  const padB = 28;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;
  const n = Math.max(1, steps.length);
  const rawMax = Math.max(1, ...steps.map((s) => s.assistant_tokens + s.tool_tokens));
  const pow = Math.pow(10, Math.floor(Math.log10(rawMax)));
  const frac = rawMax / pow;
  const max = (frac <= 1 ? 1 : frac <= 2 ? 2 : frac <= 5 ? 5 : 10) * pow;
  const slot = innerW / n;
  const barW = Math.max(2, Math.min(slot * 0.68, 18));
  const ticks = [0, max / 2, max];
  const xEvery = Math.max(1, Math.ceil(n / 10));
  const hd = hover !== null ? steps[hover] : null;

  return (
    <div style={{ position: 'relative' }}>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" style={{ display: 'block', height: 'auto' }} role="img" aria-label="每步模型输出与工具结果堆叠图">
        {ticks.map((tv, i) => {
          const y = padT + innerH - (tv / max) * innerH;
          return (
            <g key={i}>
              <line x1={padL} x2={W - padR} y1={y} y2={y} stroke="rgb(var(--ink-rgb) / 0.08)" strokeDasharray={i === 0 ? undefined : '2 3'} />
              <text x={padL - 7} y={y + 4.5} textAnchor="end" fontSize="13.5" fill="rgb(var(--muted-rgb))" fontFamily="IBM Plex Mono, monospace">
                {compactTok(tv)}
              </text>
            </g>
          );
        })}
        {steps.map((s, i) => {
          const x = padL + slot * i + (slot - barW) / 2;
          const hA = (s.assistant_tokens / max) * innerH;
          const hT = (s.tool_tokens / max) * innerH;
          const yA = padT + innerH - hA;
          const yT = yA - hT;
          const dim = hover !== null && hover !== i;
          return (
            <g key={s.step} opacity={dim ? 0.45 : 1}>
              <rect x={x} y={yA} width={barW} height={Math.max(0.5, hA)} rx={Math.min(2, barW / 2)} fill="rgb(var(--accent-rgb) / 0.86)" />
              {hT > 0.3 && <rect x={x} y={yT} width={barW} height={Math.max(0.5, hT)} rx={Math.min(2, barW / 2)} fill="var(--seg-skills)" />}
              <rect
                x={padL + slot * i}
                y={padT}
                width={slot}
                height={innerH}
                fill="transparent"
                onMouseEnter={() => setHover(i)}
                onMouseLeave={() => setHover(null)}
                style={{ cursor: 'crosshair' }}
              >
                <title>{`第 ${s.step} 步 · 助手 ${compactTok(s.assistant_tokens)} + 工具 ${compactTok(s.tool_tokens)} · 累计 ${compactTok(s.cum)}`}</title>
              </rect>
              {i % xEvery === 0 && (
                <text x={padL + slot * i + slot / 2} y={H - 7} textAnchor="middle" fontSize="12.5" fill="rgb(var(--muted-rgb))" fontFamily="IBM Plex Mono, monospace">
                  {s.step}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      {hd && hover !== null && (
        <div
          className="chart-tip"
          style={{
            left: `${Math.min(76, Math.max(16, ((padL + slot * (hover + 0.5)) / W) * 100))}%`,
            top: 0,
            transform: 'translateX(-50%)',
          }}
        >
          <div style={{ fontWeight: 700 }}>第 {hd.step} 步</div>
          <div className="mono">
            <span style={{ color: 'rgb(var(--accent-rgb))' }}>■</span> 模型输出 {compactTok(hd.assistant_tokens)}
          </div>
          <div className="mono">
            <span style={{ color: 'rgb(var(--jade-rgb))' }}>■</span> 工具结果 {compactTok(hd.tool_tokens)}
          </div>
          <div className="mono t-muted">累计 {compactTok(hd.cum)}</div>
        </div>
      )}
      <div className="row gap-8 tiny t-muted" style={{ marginTop: 8, fontSize: '0.86rem' }}>
        <span className="row gap-4">
          <i style={{ width: 10, height: 10, borderRadius: 2, background: 'rgb(var(--accent-rgb))', display: 'inline-block' }} />
          模型输出（assistant）
        </span>
        <span className="row gap-4">
          <i style={{ width: 10, height: 10, borderRadius: 2, background: 'var(--seg-skills)', display: 'inline-block' }} />
          工具结果（tool result）
        </span>
        <span className="mono" style={{ marginLeft: 'auto' }}>
          共 {steps.length} 步
        </span>
      </div>
    </div>
  );
}

const FLAG_CHIP: Record<string, { label: string; cls: string }> = {
  compress: { label: '压缩', cls: 'chip-coral' },
  loop_suspect: { label: '死循环?', cls: 'chip-amber' },
  error: { label: '报错', cls: 'chip-coral' },
  errored: { label: '报错', cls: 'chip-coral' },
};

function TurnAuditRow({ t, pricing }: { t: TurnRow; pricing: SnapshotPayload['pricing'] }) {
  return (
    <tr className="row-hover" style={t.errored ? { background: 'rgb(var(--coral-rgb) / 0.05)' } : undefined}>
      <td className="mono" style={{ fontWeight: 600 }}>#{t.seq}</td>
      <td className="mono t-muted">{fmtClock(t.ts)}</td>
      <td className="truncate" style={{ maxWidth: 130 }} title={t.model ?? ''}>{t.model || '—'}</td>
      <td className="mono" style={{ textAlign: 'right' }}>{fmtInt(t.in_tok)}</td>
      <td className="mono" style={{ textAlign: 'right' }} title={`缓存读 ${fmtInt(t.cache_in_tok)}`}>
        {t.cache_hit_pct !== null && t.cache_hit_pct !== undefined ? pct(t.cache_hit_pct, 0) : '—'}
      </td>
      <td className="mono" style={{ textAlign: 'right' }}>{fmtInt(t.out_tok)}</td>
      <td style={{ maxWidth: 150 }}>
        <div className="row gap-3" style={{ flexWrap: 'wrap' }}>
          {t.tool_list.slice(0, 3).map(([name, cnt]) => (
            <span key={name} className="tool-chip">
              {name}×{cnt}
            </span>
          ))}
          {t.tool_list.length > 3 && <span className="tiny t-muted">+{t.tool_list.length - 3}</span>}
          {t.tool_list.length === 0 && <span className="tiny t-muted">—</span>}
        </div>
      </td>
      <td className="mono" style={{ textAlign: 'right', fontWeight: 600 }}>{money(t.cost_cny, pricing)}</td>
      <td>
        <div className="row gap-3" style={{ flexWrap: 'wrap' }}>
          {(t.flags ?? []).map((f) => {
            const meta = FLAG_CHIP[f] ?? { label: flagLabel(f), cls: '' };
            return (
              <span key={f} className={`chip ${meta.cls}`} style={{ height: 17, fontSize: '0.84rem', padding: '0 4px' }}>
                {meta.label}
              </span>
            );
          })}
          {t.summary && <span className="tiny t-muted truncate" style={{ maxWidth: 130 }} title={t.summary}>{t.summary}</span>}
        </div>
      </td>
    </tr>
  );
}

function OverviewView({ snapshot, agent }: { snapshot: SnapshotPayload; agent: AgentInfo | null }) {
  const { cost, session, pricing, settings, trend } = snapshot;
  const rate = settings.points_per_cny > 0 ? settings.points_per_cny : 100;
  const todayPts = pointsOf(cost.today_cny, rate);
  const todaySavedPts = pointsOf(cost.today_saved_cny, rate);
  const weekPts = pointsOf(cost.week_cny, rate);
  const monthPts = pointsOf(cost.month_cny, rate);
  const sessionPts = pointsOf(cost.session_cny, rate);
  const burnPts = pointsOf(snapshot.burn.cny_per_hour, rate);
  const planQuota = settings.plan_quota_points > 0 ? settings.plan_quota_points : 0;
  const planPct = planQuota > 0 ? (monthPts / planQuota) * 100 : null;
  const planTone: 'accent' | 'jade' | 'amber' | 'coral' =
    planPct === null ? 'accent' : planPct >= 100 ? 'coral' : planPct >= 80 ? 'amber' : 'jade';
  const planRemain = Math.max(0, planQuota - monthPts);
  const lastActiveTps = [...snapshot.speed.sparkline].reverse().find((p) => p.v > 0)?.v ?? 0;
  const tpsLive = snapshot.speed.tok_s > 0;
  const tps = tpsLive ? snapshot.speed.tok_s : lastActiveTps;
  const tpsPeak = snapshot.speed.spark_max;
  const tpsWindow = snapshot.speed.window_s;
  const ctx = session?.context ?? null;
  const limit = agent?.context_limit ?? settings.context_limit ?? 300000;
  const cum = agent?.cum_curve?.length ? agent.cum_curve : ctx ? [0, ctx.used] : [];
  const compacts = snapshot.anomalies.filter((a) => a.kind === 'compact_drop').length;
  const days = snapshot.trend.daily.slice(-30);
  const dailyBars = days.map((d) => ({ label: d.day.slice(5), tip: d.day, inTok: d.in_tok, outTok: d.out_tok, turns: d.turns }));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {/* 5 卡 KPI（3 + 2 Bento 布局，适配大字号） */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(6, minmax(0, 1fr))', gap: 12 }}>
        <Kpi
          icon={<Wallet size={15} />}
          span={2}
          label="今日消耗"
          value={
            <>
              {fmtPoints(todayPts)} <span style={{ fontSize: '0.9rem', fontWeight: 600 }} className="t-muted">点</span>
            </>
          }
          sub={
            <>
              ≈ {money(cost.today_cny, pricing)} · {cost.today_turns} 轮
              <br />
              入 {compactTok(cost.today_in)} / 出 {compactTok(cost.today_out)} tok
            </>
          }
          extra={
            <span className="row gap-4 tiny" style={{ color: 'rgb(var(--jade-rgb))', fontWeight: 600 }} title={`≈ ${money(cost.today_saved_cny, pricing)}`}>
              <ArrowDownRight size={12} /> 缓存省 {fmtPoints(todaySavedPts)} 点
            </span>
          }
        />
        <Kpi
          icon={<Gauge size={15} />}
          span={2}
          label="套餐额度"
          value={
            planQuota > 0 && planPct !== null ? (
              pct(planPct, 1)
            ) : (
              '未设置'
            )
          }
          tone={planTone}
          hint="套餐额度按自然月统计；1 元 = 100 点为默认换算口径，可在设置中调整"
          sub={
            planQuota > 0 ? (
              <>本月 {fmtPoints(monthPts)} / {fmtPoints(planQuota, 0)} 点</>
            ) : (
              <>本月已消耗 {fmtPoints(monthPts)} 点 · 本周 {fmtPoints(weekPts)} 点</>
            )
          }
          extra={
            planQuota > 0 ? (
              <div>
                <div className={`progress progress--${planTone === 'jade' ? 'jade' : planTone === 'amber' ? 'amber' : planTone === 'coral' ? 'coral' : ''}`} style={{ height: 5, marginTop: 2 }}>
                  <i style={{ width: `${Math.min(100, Math.max(2, planPct ?? 0))}%` }} />
                </div>
                <div className="row-between tiny t-muted" style={{ marginTop: 4, gap: 6, whiteSpace: 'nowrap' }}>
                  <span>余 <b className="mono" style={{ color: `rgb(var(--${planTone}-rgb))` }}>{fmtPoints(planRemain)}</b> 点</span>
                  <span>1元=100点</span>
                </div>
              </div>
            ) : (
              <span className="tiny t-muted">在「价目与设置 → 套餐额度」选择档位或填自定义点数</span>
            )
          }
        />
        <Kpi
          icon={<Timer size={15} />}
          span={2}
          label="当前会话消耗"
          value={
            <>
              {fmtPoints(sessionPts)} <span style={{ fontSize: '0.9rem', fontWeight: 600 }} className="t-muted">点</span>
            </>
          }
          tone="amber"
          sub={
            <>
              ≈ {money(cost.session_cny, pricing)} · {session?.turns ?? 0} 轮
              <br />
              {session?.tool_calls ?? 0} 工具 · 输出 {compactTok(session?.out_tokens ?? 0)}
            </>
          }
          extra={<span className="tiny t-muted">燃烧速率 {fmtPoints(burnPts)} 点/h</span>}
        />
        <Kpi
          icon={<Zap size={15} />}
          span={3}
          label="输出速度"
          hint="TPS = tokens per second（输出 tokens/秒）；实时值取近 120 秒，空闲时显示最近一次生成速度"
          value={
            tps > 0 ? (
              <>
                {tps.toFixed(1)} <span style={{ fontSize: '0.9rem', fontWeight: 600 }} className="t-muted">TPS</span>
              </>
            ) : (
              '—'
            )
          }
          tone="jade"
          sub={
            tps > 0 ? (
              tpsLive ? (
                <>近 {tpsWindow || 120}s · 输出 {compactTok(snapshot.speed.out_tokens)} tok</>
              ) : (
                <>最近生成 · 峰值 {tpsPeak.toFixed(1)} TPS</>
              )
            ) : (
              '近 2 分钟空闲无输出'
            )
          }
          extra={
            tpsPeak > 0 ? (
              <span className="row gap-6" style={{ alignItems: 'center', minWidth: 0 }}>
                <Sparkline points={snapshot.speed.sparkline} max={Math.max(tpsPeak, 1)} width={58} height={14} />
                <span className="tiny t-muted" style={{ whiteSpace: 'nowrap' }}>峰值 {tpsPeak.toFixed(1)} TPS</span>
              </span>
            ) : (
              <span className="tiny t-muted">暂无速度采样</span>
            )
          }
        />
        <Kpi
          icon={<Gauge size={15} />}
          span={3}
          label="上下文占用"
          value={ctx?.pct !== null && ctx?.pct !== undefined ? pct(ctx.pct, 1) : '—'}
          tone={ctx?.pct !== null && ctx?.pct !== undefined && ctx.pct >= 75 ? 'coral' : ctx?.pct !== null && ctx?.pct !== undefined && ctx.pct >= 50 ? 'amber' : 'accent'}
          sub={
            ctx ? (
              <>
                {compactTok(ctx.used)}/{compactTok(ctx.total)}
                <br />
                缓存命中 {ctx.cache_hit_pct !== null ? pct(ctx.cache_hit_pct, 0) : '—'}
              </>
            ) : (
              '暂无上下文数据'
            )
          }
          extra={ctx ? <PrismBar segments={ctx.segments} total={ctx.total} height={6} /> : undefined}
        />
      </div>

      {/* 会话统计：轮次/步数、Token、费用、速度采样与子智能体汇总 */}
      <SessionStatsCard snapshot={snapshot} agent={agent} />

      {/* 上下文累计曲线 + 4 段拆解 */}
      <div style={{ display: 'grid', gridTemplateColumns: '1.35fr 1fr', gap: 12 }}>
        <div className="glass-card" style={{ padding: '12px 14px 10px' }}>
          <div className="row-between" style={{ marginBottom: 4 }}>
            <div className="row gap-6">
              <Activity size={14} className="t-accent" />
              <span style={{ fontWeight: 700, fontSize: '1.06rem' }}>上下文累计曲线</span>
              <span className="chip" style={{ height: 20, fontSize: '0.78rem', flex: 'none' }}>{session?.agent ? '主 Agent' : '会话'}</span>
            </div>
            <div className="row gap-8 tiny t-muted">
              <span>
                {session?.turns ?? 0} 轮 · 压缩 <b style={{ color: 'rgb(var(--secondary-rgb))' }}>{compacts}</b> 次 · 上限 <b className="mono" style={{ color: 'rgb(var(--coral-rgb))' }}>{compactTok(limit)}</b>
              </span>
            </div>
          </div>
          <CumChart points={cum} limit={limit} />
        </div>
        <div style={{ minWidth: 0 }}>
          <ContextBreakdownCard snapshot={snapshot} />
        </div>
      </div>

      {/* 每步堆叠图 + 工具占用 Top */}
      <div style={{ display: 'grid', gridTemplateColumns: '1.35fr 1fr', gap: 12 }}>
        <div className="glass-card" style={{ padding: '12px 14px 10px' }}>
          <div className="row-between" style={{ marginBottom: 4 }}>
            <div className="row gap-6">
              <Layers size={14} className="t-accent" />
              <span style={{ fontWeight: 700, fontSize: '1.06rem' }}>每步模型输出 / 工具结果</span>
            </div>
            <span className="tiny t-muted">
              助手输出 {compactTok(agent?.model_out_tokens ?? 0)} tok · 工具调用 {agent?.tool_calls ?? 0} 次
            </span>
          </div>
          {agent && agent.steps.length > 0 ? (
            <StepChart steps={agent.steps} />
          ) : (
            <div className="tiny t-muted" style={{ padding: '34px 0', textAlign: 'center' }}>
              该会话暂无逐步 Token 数据（仅活跃会话可解析 trajectory）
            </div>
          )}
        </div>
        <div className="glass-card" style={{ padding: '12px 14px', minWidth: 0 }}>
          <div className="row-between" style={{ marginBottom: 8 }}>
            <div className="row gap-6">
              <Flame size={14} className="t-coral" />
              <span style={{ fontWeight: 700, fontSize: '1.06rem' }}>上下文占用 Top</span>
            </div>
            <span className="tiny t-muted">单条消息 / 工具输出</span>
          </div>
          {agent && agent.top_items.length > 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {agent.top_items.slice(0, 5).map((it, i) => {
                const maxT = Math.max(...agent.top_items.map((x) => x.tokens), 1);
                return (
                  <div key={`${it.index}-${i}`}>
                    <div className="row-between gap-8">
                      <span className="row gap-5" style={{ minWidth: 0 }}>
                        <span className="mono tiny t-muted" style={{ width: 12, flex: 'none' }}>{i + 1}</span>
                        <span className="chip" style={{ height: 17, fontSize: '0.84rem', padding: '0 5px', flex: 'none' }}>{roleLabel(it.role)}</span>
                        <span className="truncate" style={{ fontSize: '0.9rem', fontWeight: 600 }} title={it.label}>{it.label}</span>
                      </span>
                      <span className="mono tiny" style={{ fontWeight: 700, flex: 'none' }}>{compactTok(it.tokens)}</span>
                    </div>
                    <div className="truncate tiny t-muted" style={{ margin: '2px 0 0 17px' }} title={it.preview}>
                      {it.preview || '—'}
                    </div>
                    <div style={{ height: 4, borderRadius: 2, background: 'rgb(var(--ink-rgb) / 0.07)', marginTop: 3, overflow: 'hidden' }}>
                      <div style={{ width: `${Math.max(3, (it.tokens / maxT) * 100)}%`, height: '100%', borderRadius: 2, background: i === 0 ? 'rgb(var(--coral-rgb))' : 'rgb(var(--coral-rgb) / 0.5)' }} />
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="tiny t-muted" style={{ padding: '34px 0', textAlign: 'center' }}>暂无 Top 占用数据</div>
          )}
        </div>
      </div>

      {/* 大文件与轮次审计表 */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: 10 }}>
        <div className="glass-card" style={{ padding: '12px 14px' }}>
          <div className="row-between" style={{ marginBottom: 8 }}>
            <div className="row gap-6">
              <ListTree size={14} className="t-accent" />
              <span style={{ fontWeight: 700, fontSize: '1.06rem' }}>轮次审计表</span>
              <span className="chip" style={{ height: 18, fontSize: '0.86rem' }}>{snapshot.turns.length} 轮</span>
            </div>
            <span className="tiny t-muted">按时间正序 · 估算值，非官方账单</span>
          </div>
          <div className="scroll-y" style={{ maxHeight: 248, borderRadius: 10, border: '1px solid rgb(var(--ink-rgb) / 0.07)' }}>
            <table className="tbl" style={{ fontSize: '0.86rem' }}>
              <thead>
                <tr>
                  <th>#</th>
                  <th>时间</th>
                  <th>模型</th>
                  <th style={{ textAlign: 'right' }}>输入 tok</th>
                  <th style={{ textAlign: 'right' }}>缓存</th>
                  <th style={{ textAlign: 'right' }}>输出 tok</th>
                  <th>工具</th>
                  <th style={{ textAlign: 'right' }}>花费</th>
                  <th>标记 / 摘要</th>
                </tr>
              </thead>
              <tbody>
                {[...snapshot.turns].sort((a, b) => a.seq - b.seq).map((t) => (
                  <TurnAuditRow key={t.seq} t={t} pricing={pricing} />
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 10 }}>
          <div className="glass-card" style={{ padding: '12px 14px', minWidth: 0 }}>
            <div className="row-between" style={{ marginBottom: 6 }}>
              <div className="row gap-6">
                <FileText size={13} className="t-accent" />
                <span style={{ fontWeight: 700, fontSize: '0.9rem' }}>系统 / 技能说明文件</span>
              </div>
              <span className="tiny t-muted">{agent?.sys_files.length ?? 0} 个</span>
            </div>
            {(agent?.sys_files ?? []).length === 0 ? (
              <div className="tiny t-muted" style={{ padding: '12px 0' }}>暂无文件记录</div>
            ) : (
              <table className="tbl" style={{ fontSize: '0.84rem' }}>
                <thead>
                  <tr>
                    <th>文件</th>
                    <th style={{ textAlign: 'right' }}>大小</th>
                    <th style={{ textAlign: 'right' }}>估算 tok</th>
                  </tr>
                </thead>
                <tbody>
                  {agent!.sys_files.map((f) => (
                    <tr key={f.name}>
                      <td className="mono truncate" style={{ maxWidth: 150 }} title={f.name}>{f.name}</td>
                      <td className="mono t-muted" style={{ textAlign: 'right' }}>{fmtBytes(f.bytes)}</td>
                      <td className="mono" style={{ textAlign: 'right' }}>{compactTok(f.est_tokens)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div className="glass-card" style={{ padding: '12px 14px', minWidth: 0 }}>
            <div className="row-between" style={{ marginBottom: 6 }}>
              <div className="row gap-6">
                <FolderOpen size={13} className="t-accent" />
                <span style={{ fontWeight: 700, fontSize: '0.9rem' }}>工具结果落盘文件</span>
              </div>
              <span className="tiny t-muted">{agent?.tool_result_files.length ?? 0} 个</span>
            </div>
            {(agent?.tool_result_files ?? []).length === 0 ? (
              <div className="tiny t-muted" style={{ padding: '12px 0' }}>暂无落盘文件</div>
            ) : (
              <table className="tbl" style={{ fontSize: '0.84rem' }}>
                <thead>
                  <tr>
                    <th>文件</th>
                    <th style={{ textAlign: 'right' }}>大小</th>
                    <th style={{ textAlign: 'right' }}>估算 tok</th>
                  </tr>
                </thead>
                <tbody>
                  {agent!.tool_result_files.map((f) => (
                    <tr key={f.name}>
                      <td className="mono truncate" style={{ maxWidth: 150 }} title={f.name}>{f.name}</td>
                      <td className="mono t-muted" style={{ textAlign: 'right' }}>{fmtBytes(f.bytes)}</td>
                      <td className="mono" style={{ textAlign: 'right' }}>{compactTok(f.est_tokens)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div className="glass-card" style={{ padding: '12px 14px', minWidth: 0 }}>
            <div className="row-between" style={{ marginBottom: 6 }}>
              <div className="row gap-6">
                <Bot size={13} className="t-accent" />
                <span style={{ fontWeight: 700, fontSize: '0.9rem' }}>子智能体</span>
              </div>
              <span className="tiny t-muted">{snapshot.active_agents.length} 个</span>
            </div>
            {snapshot.active_agents.length === 0 ? (
              <div className="tiny t-muted" style={{ padding: '12px 0' }}>暂无子智能体</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                {snapshot.active_agents.map((a) => {
                  const st = statusTone(a.status);
                  return (
                    <div key={`${a.session_id}-${a.agent_id}`} className="row-between gap-6">
                      <span className="row gap-5 truncate" style={{ minWidth: 0 }}>
                        <i style={{ width: 7, height: 7, borderRadius: 4, background: st.color, flex: 'none' }} />
                        <span className="truncate" style={{ fontSize: '0.78rem', fontWeight: 600 }} title={a.role_hint || a.agent_id}>
                          {a.is_main ? '主 Agent' : a.role_hint || a.agent_id}
                        </span>
                        <span className="tiny" style={{ color: st.color, flex: 'none', whiteSpace: 'nowrap' }}>{st.text}</span>
                      </span>
                      <span className="mono tiny t-muted" style={{ flex: 'none' }}>
                        {a.turns} 轮 · {money(a.cost_cny, pricing)}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 近 30 天用量概览（紧凑） + 会话消耗 Top */}
      <div style={{ display: 'grid', gridTemplateColumns: '1.35fr 1fr', gap: 12 }}>
        <div className="glass-card" style={{ padding: '12px 14px 8px' }}>
          <div className="row-between" style={{ marginBottom: 4 }}>
            <div className="row gap-6">
              <ChartColumn size={14} className="t-accent" />
              <span style={{ fontWeight: 700, fontSize: '1.06rem' }}>近 30 天用量</span>
            </div>
            <span className="tiny t-muted">活跃 {trend.totals.active_days} 天 · {fmtInt(trend.totals.turns)} 轮</span>
          </div>
          <BarChart data={dailyBars} height={150} viewWidth={640} />
        </div>
        <div className="glass-card" style={{ padding: '12px 14px', minWidth: 0 }}>
          <div className="row-between" style={{ marginBottom: 6 }}>
            <div className="row gap-6">
              <Sparkles size={14} className="t-accent" />
              <span style={{ fontWeight: 700, fontSize: '1.06rem' }}>会话消耗 Top</span>
            </div>
            <span className="tiny t-muted">近 30 天</span>
          </div>
          {trend.top_sessions.length === 0 ? (
            <div className="tiny t-muted" style={{ padding: '12px 0' }}>暂无会话消耗数据</div>
          ) : (
            <table className="tbl" style={{ fontSize: '0.86rem' }}>
              <thead>
                <tr>
                  <th>会话</th>
                  <th style={{ textAlign: 'right' }}>轮次</th>
                  <th style={{ textAlign: 'right' }}>输入</th>
                  <th style={{ textAlign: 'right' }}>输出</th>
                  <th style={{ textAlign: 'right' }}>花费</th>
                </tr>
              </thead>
              <tbody>
                {trend.top_sessions.slice(0, 6).map((s) => (
                  <tr key={s.session}>
                    <td className="truncate" style={{ maxWidth: 180 }} title={s.title || s.session}>{sessionLabel(s)}</td>
                    <td className="mono" style={{ textAlign: 'right' }}>{s.turns}</td>
                    <td className="mono" style={{ textAlign: 'right' }}>{compactTok(s.in_tok)}</td>
                    <td className="mono" style={{ textAlign: 'right' }}>{compactTok(s.out_tok)}</td>
                    <td className="mono" style={{ textAlign: 'right', fontWeight: 600 }}>{money(s.cost_cny, pricing)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      <div className="tiny t-muted" style={{ textAlign: 'center' }}>
        会话目录：<span className="mono">{snapshot.sessions_dir}</span> · 数据仅存本机
      </div>
    </div>
  );
}

/* ========================================================================== */
/* 会话与子智能体                                                               */
/* ========================================================================== */

function SessionsView({ snapshot, selectedId }: { snapshot: SnapshotPayload; selectedId: string | null }) {
  const setDashSession = usePowertoolsStore((s) => s.setDashSession);
  const updateSettings = usePowertoolsStore((s) => s.updateSettings);
  const setDashView = usePowertoolsStore((s) => s.setDashView);
  const [subs, setSubs] = useState<AgentSummary[]>([]);
  const [loadingSubs, setLoadingSubs] = useState(false);
  const pinned = snapshot.settings.pinned_session;

  useEffect(() => {
    let alive = true;
    if (!selectedId) {
      setSubs([]);
      return;
    }
    setLoadingSubs(true);
    getSubagents(selectedId)
      .then((list) => {
        if (alive) setSubs(list);
      })
      .catch(() => {
        if (alive) setSubs([]);
      })
      .finally(() => {
        if (alive) setLoadingSubs(false);
      });
    return () => {
      alive = false;
    };
  }, [selectedId]);

  const sel = snapshot.sessions.find((s) => s.session === selectedId) ?? snapshot.sessions.find((s) => s.session === snapshot.session?.session) ?? null;
  const groups: Record<'running' | 'waiting' | 'idle', AgentSummary[]> = { running: [], waiting: [], idle: [] };
  for (const a of subs) {
    if (a.status === 'running') groups.running.push(a);
    else if (a.status === 'waiting') groups.waiting.push(a);
    else groups.idle.push(a);
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="glass-card" style={{ padding: '12px 14px' }}>
        <div className="row-between" style={{ marginBottom: 8 }}>
          <div className="row gap-6">
            <ListTree size={14} className="t-accent" />
            <span style={{ fontWeight: 700, fontSize: '1.06rem' }}>会话列表</span>
            <span className="chip" style={{ height: 20, fontSize: '0.78rem' }}>{snapshot.sessions.length} 个</span>
          </div>
          <span className="tiny t-muted">点击行切换当前查看会话 · 固定后主面板始终跟随该会话</span>
        </div>
        <table className="tbl" style={{ fontSize: '0.8rem' }}>
          <thead>
            <tr>
              <th style={{ width: 26 }} />
              <th>会话标题</th>
              <th>模型</th>
              <th style={{ textAlign: 'right' }}>轮次</th>
              <th style={{ textAlign: 'right' }}>工具</th>
              <th style={{ textAlign: 'right' }}>上下文</th>
              <th style={{ textAlign: 'right' }}>花费</th>
              <th>最近活跃</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {snapshot.sessions.map((s) => {
              const isSel = s.session === selectedId;
              const isPinned = pinned === s.session;
              return (
                <tr
                  key={s.session}
                  className="row-hover"
                  onClick={() => setDashSession(s.session)}
                  style={{ cursor: 'pointer', background: isSel ? 'rgb(var(--accent-rgb) / 0.08)' : undefined }}
                >
                  <td>
                    <i
                      style={{
                        display: 'inline-block',
                        width: 8,
                        height: 8,
                        borderRadius: 4,
                        background: s.running ? 'rgb(var(--jade-rgb))' : s.active ? 'rgb(var(--accent-rgb))' : 'rgb(var(--muted-rgb) / 0.5)',
                        boxShadow: s.running ? '0 0 0 3px rgb(var(--jade-rgb) / 0.18)' : undefined,
                      }}
                      title={s.running ? '运行中' : s.active ? '当前活跃' : '已静止'}
                    />
                  </td>
                  <td style={{ minWidth: 200 }}>
                    <div className="row gap-5">
                      <span className="truncate" style={{ fontWeight: isSel ? 700 : 500, maxWidth: 300 }} title={s.title || s.session}>
                        {s.title || s.session}
                      </span>
                      {isPinned && (
                        <span className="chip chip-accent" style={{ height: 17, fontSize: '0.84rem', flex: 'none' }}>
                          <Pin size={9} /> 已固定
                        </span>
                      )}
                      {s.agent_count > 1 && (
                        <span className="chip" style={{ height: 17, fontSize: '0.84rem', flex: 'none' }} title="含子智能体数量">
                          <Bot size={9} /> {s.agent_count}
                        </span>
                      )}
                    </div>
                    <div className="mono tiny t-muted" style={{ marginTop: 1 }}>{s.session}</div>
                  </td>
                  <td className="truncate" style={{ maxWidth: 150 }}>{s.model || '—'}</td>
                  <td className="mono" style={{ textAlign: 'right' }}>{s.turns}</td>
                  <td className="mono" style={{ textAlign: 'right' }}>{s.tool_calls}</td>
                  <td className="mono" style={{ textAlign: 'right', color: s.context_pct !== null && s.context_pct >= 75 ? 'rgb(var(--coral-rgb))' : undefined }}>
                    {s.context_pct !== null ? pct(s.context_pct, 0) : '—'}
                  </td>
                  <td className="mono" style={{ textAlign: 'right', fontWeight: 600 }}>{money(s.cost_cny, snapshot.pricing)}</td>
                  <td className="tiny t-muted" style={{ whiteSpace: 'nowrap' }}>{s.last_active_ts ? relTime(s.last_active_ts) : s.last_active}</td>
                  <td onClick={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      className="btn"
                      style={{ height: 24, fontSize: '0.72rem', padding: '0 7px' }}
                      onClick={() => void updateSettings({ pinned_session: isPinned ? null : s.session })}
                      title={isPinned ? '取消固定会话' : '固定为当前会话'}
                    >
                      {isPinned ? <PinOff size={11} /> : <Pin size={11} />}
                      {isPinned ? '取消固定' : '固定'}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {sel && (
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(330px, 0.9fr) minmax(0, 1.6fr)', gap: 12 }}>
          {/* 选中会话概要 */}
          <div className="glass-card" style={{ padding: '13px 14px', display: 'flex', flexDirection: 'column', gap: 9 }}>
            <div className="row-between gap-8">
              <div className="row gap-6" style={{ minWidth: 0 }}>
                <Bot size={14} className="t-accent" />
                <span className="truncate" style={{ fontWeight: 700, fontSize: '1.06rem' }} title={sel.title || sel.session}>
                  {sessionLabel(sel)}
                </span>
              </div>
              <span className="chip chip-accent" style={{ height: 18, flex: 'none' }}>当前选中</span>
            </div>
            <div className="mono tiny t-muted">{sel.session} · agent {sel.agent}</div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
              {[
                ['花费', money(sel.cost_cny, snapshot.pricing)],
                ['轮次', String(sel.turns)],
                ['工具调用', String(sel.tool_calls)],
                ['输出 tok', compactTok(sel.out_tokens)],
                ['计费输入', compactTok(sel.billed_input_tokens)],
                ['模型', sel.model || '—'],
              ].map(([k, v]) => (
                <div key={k} className="glass-inset" style={{ padding: '6px 8px' }}>
                  <div className="tiny t-muted">{k}</div>
                  <div className="mono" style={{ fontWeight: 700, fontSize: '0.86rem', marginTop: 1 }}>{v}</div>
                </div>
              ))}
            </div>
            <div className="row gap-8">
              <Ring value={(sel.context_pct ?? 0) / 100} size={44} strokeWidth={5} color={sel.context_pct !== null && sel.context_pct >= 75 ? 'rgb(var(--coral-rgb))' : sel.context_pct !== null && sel.context_pct >= 50 ? 'rgb(var(--amber-rgb))' : 'rgb(var(--jade-rgb))'}>
                <span className="mono" style={{ fontSize: '0.84rem' }}>{sel.context_pct !== null ? pct(sel.context_pct, 0) : '—'}</span>
              </Ring>
              <div className="grow">
                <div style={{ fontWeight: 600, fontSize: '0.9rem' }}>上下文占用</div>
                <div className="tiny t-muted" style={{ marginTop: 2 }}>
                  {sel.last_active ? `最近活跃 ${sel.last_active}` : relTime(sel.last_active_ts)}
                </div>
              </div>
              <button type="button" className="btn" style={{ height: 26, fontSize: '0.86rem' }} onClick={() => setDashView('anomalies')}>
                <Stethoscope size={12} /> 上下文体检
              </button>
            </div>
            <div className="row gap-6">
              <button
                type="button"
                className={'btn ' + (pinned === sel.session ? '' : 'btn-primary')}
                style={{ height: 28, fontSize: '0.78rem', flex: 1 }}
                onClick={() => void updateSettings({ pinned_session: pinned === sel.session ? null : sel.session })}
              >
                {pinned === sel.session ? <PinOff size={12} /> : <Pin size={12} />}
                {pinned === sel.session ? '取消固定（恢复自动跟随）' : '固定为当前会话'}
              </button>
              <button type="button" className="btn" style={{ height: 28, fontSize: '0.78rem' }} onClick={() => setDashView('overview')}>
                查看总览 <ChevronRight size={12} />
              </button>
            </div>
          </div>

          {/* 子智能体分组 */}
          <div className="glass-card" style={{ padding: '13px 14px', minWidth: 0 }}>
            <div className="row-between" style={{ marginBottom: 8 }}>
              <div className="row gap-6">
                <Sparkles size={14} className="t-accent" />
                <span style={{ fontWeight: 700, fontSize: '1.06rem', whiteSpace: 'nowrap' }}>子智能体监控</span>
                <span className="chip chip-jade" style={{ height: 20, fontSize: '0.78rem' }}>运行中 {groups.running.length}</span>
                <span className="chip chip-amber" style={{ height: 20, fontSize: '0.78rem' }}>等待中 {groups.waiting.length}</span>
                <span className="chip" style={{ height: 20, fontSize: '0.78rem' }}>已静止 {groups.idle.length}</span>
              </div>
              {loadingSubs && <LoaderCircle size={13} className="spin-slow t-accent" />}
            </div>
            {subs.length === 0 ? (
              <div className="tiny t-muted" style={{ padding: '22px 0', textAlign: 'center' }}>
                {loadingSubs ? '正在读取子智能体…' : '该会话暂无子智能体记录（仅主 Agent 在会话目录下运行）'}
              </div>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table className="tbl sub-tbl" style={{ fontSize: '0.84rem', whiteSpace: 'nowrap' }}>
                  <thead>
                    <tr>
                      <th>智能体 / 角色</th>
                      <th>状态</th>
                      <th style={{ textAlign: 'right' }}>轮次</th>
                      <th style={{ textAlign: 'right' }}>工具</th>
                      <th style={{ textAlign: 'right' }}>输出 tok</th>
                      <th style={{ textAlign: 'right' }}>花费</th>
                      <th>最近活跃</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(['running', 'waiting', 'idle'] as const).flatMap((g) =>
                      groups[g].map((a) => {
                        const st = statusTone(a.status);
                        return (
                          <tr key={`${a.agent_id}-${g}`}>
                            <td style={{ whiteSpace: 'nowrap' }}>
                              <div className="row gap-5" style={{ whiteSpace: 'nowrap' }}>
                                <span style={{ fontWeight: 600, whiteSpace: 'nowrap', flex: 'none' }}>{a.is_main ? '主 Agent' : a.role_hint || a.agent_id}</span>
                                {a.is_main && (
                                  <span className="chip" style={{ height: 18, fontSize: '0.7rem', padding: '0 5px', flex: 'none' }}>
                                    主
                                  </span>
                                )}
                              </div>
                              <div className="mono tiny t-muted truncate" style={{ maxWidth: 140, marginTop: 1 }} title={a.agent_id}>
                                {a.agent_id}
                              </div>
                            </td>
                            <td style={{ whiteSpace: 'nowrap' }}>
                              <span className="row gap-4" style={{ color: st.color, fontSize: '0.86rem', fontWeight: 600, whiteSpace: 'nowrap' }}>
                                <i className={a.status === 'running' ? 'dot dot--running' : 'dot'} style={{ background: a.status === 'running' ? undefined : st.color, flex: 'none' }} />
                                {st.text}
                              </span>
                            </td>
                            <td className="mono" style={{ textAlign: 'right' }}>{a.turns}</td>
                            <td className="mono" style={{ textAlign: 'right' }}>{a.tool_calls}</td>
                            <td className="mono" style={{ textAlign: 'right' }}>{compactTok(a.out_tokens)}</td>
                            <td className="mono" style={{ textAlign: 'right', fontWeight: 600 }}>{money(a.cost_cny, snapshot.pricing)}</td>
                            <td className="tiny t-muted" style={{ whiteSpace: 'nowrap' }}>{relTime(a.last_active_ts)}</td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            )}
            <div className="tiny t-muted" style={{ marginTop: 8 }}>
              分组规则：运行中 = 90 秒内有产出；等待中 = 等待用户/父任务（较近活跃）；已静止 = 超时无新写入。全部来自本地文件 mtime 与内容解析。
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* ========================================================================== */
/* 全文搜索与归档                                                               */
/* ========================================================================== */

function SearchView({ snapshot }: { snapshot: SnapshotPayload }) {
  const activeId = activeSessionIdOf(snapshot);
  const exportMd = usePowertoolsStore((s) => s.exportMd);
  const exportReport = usePowertoolsStore((s) => s.exportReport);
  const exportBundle = usePowertoolsStore((s) => s.exportBundle);
  const updateSettings = usePowertoolsStore((s) => s.updateSettings);
  const toast = usePowertoolsStore((s) => s.toast);
  const [q, setQ] = useState('');
  const [scope, setScope] = useState<'global' | 'session'>('global');
  const [results, setResults] = useState<SearchHit[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [opts, setOpts] = useState<MdExportOptions>({ include_tools: true, fold_tool_output: true, include_stats: true });
  const [reportRange, setReportRange] = useState<RangeKey>('7d');

  const run = async () => {
    const kw = q.trim();
    if (!kw) return;
    setSearching(true);
    try {
      const hits = await searchHistory(kw, scope === 'session' ? activeId ?? undefined : undefined, 60);
      setResults(hits);
    } catch (e) {
      toast('error', '搜索失败：' + (e instanceof Error ? e.message : String(e)));
      setResults([]);
    } finally {
      setSearching(false);
    }
  };

  const quick = ['标定', '拟合', 'error', '压缩', '死循环', '预算'];
  const session = snapshot.session;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="glass-card" style={{ padding: '13px 14px' }}>
        <div className="row gap-6" style={{ marginBottom: 8 }}>
          <Search size={14} className="t-accent" />
          <span style={{ fontWeight: 700, fontSize: '1.06rem' }}>历史全文搜索</span>
          <span className="tiny t-muted">SQLite FTS5 trigram 索引 · 支持中英文子串与多关键词 AND</span>
        </div>
        <div className="row gap-6">
          <div style={{ position: 'relative', flex: 1, display: 'flex', alignItems: 'center' }}>
            <Search size={14} style={{ position: 'absolute', left: 10, color: 'rgb(var(--muted-rgb))', pointerEvents: 'none' }} />
            <input
              className="input"
              style={{ paddingLeft: 30, height: 34, fontSize: '0.86rem' }}
              placeholder="搜索对话内容 / 工具调用 / 报错…（Enter 搜索）"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void run();
              }}
              aria-label="全文搜索"
            />
            {q && (
              <button type="button" className="icon-btn icon-btn--sm" style={{ position: 'absolute', right: 4 }} onClick={() => { setQ(''); setResults(null); }} aria-label="清空">
                ✕
              </button>
            )}
          </div>
          <div className="seg" title="搜索范围">
            <button type="button" data-active={scope === 'global'} onClick={() => setScope('global')}>
              全局
            </button>
            <button type="button" data-active={scope === 'session'} onClick={() => setScope('session')}>
              当前会话
            </button>
          </div>
          <button type="button" className="btn btn-primary" style={{ height: 34, padding: '0 14px' }} onClick={() => void run()} disabled={searching || !q.trim()}>
            {searching ? <LoaderCircle size={13} className="spin-slow" /> : <Search size={13} />} 搜索
          </button>
        </div>
        <div className="row gap-5" style={{ marginTop: 7, flexWrap: 'wrap' }}>
          <span className="tiny t-muted">试试：</span>
          {quick.map((k) => (
            <button key={k} type="button" className="chip" style={{ cursor: 'pointer', height: 20 }} onClick={() => { setQ(k); }}>
              {k}
            </button>
          ))}
          {scope === 'session' && session && <span className="tiny t-muted">· 限定：{session.title || session.session}</span>}
        </div>
      </div>

      {results !== null && (
        <div className="glass-card" style={{ padding: '13px 14px' }}>
          <div className="row-between" style={{ marginBottom: 8 }}>
            <span style={{ fontWeight: 700, fontSize: '0.92rem' }}>
              搜索结果 <span className="t-accent">{results.length}</span> 条
            </span>
            <button type="button" className="btn btn-ghost" style={{ height: 22, fontSize: '0.84rem' }} onClick={() => setResults(null)}>
              返回归档
            </button>
          </div>
          {results.length === 0 ? (
            <div className="tiny t-muted" style={{ padding: '18px 0', textAlign: 'center' }}>
              没有找到包含「{q}」的对话片段。可换用更短的关键词，或确认会话索引已刷新。
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
              {results.map((h, i) => (
                <div key={`${h.session_id}-${h.agent_id}-${h.turn_seq}-${i}`} className="glass-inset" style={{ padding: '8px 10px' }}>
                  <div className="row gap-5" style={{ marginBottom: 4, flexWrap: 'wrap' }}>
                    <span className="chip chip-accent" style={{ height: 18, fontSize: '0.66rem' }}>{roleLabel(h.role)}</span>
                    <span className="mono tiny t-muted">#{h.turn_seq}</span>
                    {scope === 'global' && <span className="mono tiny t-muted">· {h.session_id}</span>}
                    {h.tools && h.tools.split(',').filter(Boolean).slice(0, 4).map((t) => (
                      <span key={t} className="tool-chip">{t.trim()}</span>
                    ))}
                    <span className="grow" />
                    <span className="mono tiny t-muted">score {h.score.toFixed(2)}</span>
                  </div>
                  <div className="hit-snippet">
                    {parseHighlight(h.snippet).map((seg, j) => (seg.hl ? <mark key={j} className="hl">{seg.text}</mark> : <span key={j}>{seg.text}</span>))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 12 }}>
        {/* 导出 Markdown */}
        <div className="glass-card" style={{ padding: '13px 14px', minWidth: 0 }}>
          <div className="row gap-6" style={{ marginBottom: 8 }}>
            <FileText size={14} className="t-accent" />
            <span style={{ fontWeight: 700, fontSize: '1.06rem' }}>导出当前会话 Markdown</span>
          </div>
          <div className="tiny t-muted" style={{ marginBottom: 8 }}>
            当前会话：<b style={{ color: 'rgb(var(--secondary-rgb))' }}>{session?.title || activeId || '无'}</b> · {session?.turns ?? 0} 轮 · {session?.tool_calls ?? 0} 次工具调用
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {(
              [
                ['include_tools', '包含工具调用参数与结果', '关闭后仅导出对话正文'],
                ['fold_tool_output', '折叠工具结果（<details>）', '长输出默认折叠，点击展开'],
                ['include_stats', '包含统计头（模型 / 花费 / 压缩 / 上下文）', 'Markdown 顶部 YAML 风格摘要'],
              ] as const
            ).map(([key, label, hint]) => (
              <label key={key} className="row gap-6" style={{ cursor: 'pointer', alignItems: 'flex-start' }}>
                <input
                  type="checkbox"
                  checked={Boolean(opts[key])}
                  onChange={(e) => setOpts((o) => ({ ...o, [key]: e.target.checked }))}
                  style={{ accentColor: 'rgb(var(--accent-rgb))', marginTop: 3, flex: 'none' }}
                />
                <span style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
                  <span style={{ fontSize: '0.9rem', fontWeight: 600 }}>{label}</span>
                  <span className="tiny t-muted">{hint}</span>
                </span>
              </label>
            ))}
          </div>
          <button
            type="button"
            className="btn btn-primary"
            style={{ height: 30, marginTop: 10, fontSize: '0.9rem' }}
            disabled={!activeId}
            onClick={() => {
              if (activeId) void exportMd(activeId, opts);
            }}
          >
            <Download size={13} /> 导出 .md 到 exports 目录
          </button>
          <div className="tiny t-muted" style={{ marginTop: 6 }}>
            已归档会话 {snapshot.totals.sessions} 个 · 子智能体 {snapshot.totals.agents} 个 · 工具调用 {fmtInt(snapshot.totals.tool_calls)} 次
          </div>
        </div>

        {/* 归档统计与报表 */}
        <div className="glass-card" style={{ padding: '13px 14px', minWidth: 0 }}>
          <div className="row gap-6" style={{ marginBottom: 8 }}>
            <Archive size={14} className="t-accent" />
            <span style={{ fontWeight: 700, fontSize: '1.06rem' }}>归档与报表</span>
          </div>
          <div className="glass-inset row gap-6" style={{ padding: '7px 9px', marginBottom: 8 }}>
            <FolderOpen size={13} className="t-muted" style={{ flex: 'none' }} />
            <span className="mono tiny truncate" style={{ flex: 1, minWidth: 0 }} title={snapshot.sessions_dir}>{snapshot.sessions_dir}</span>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 7, marginBottom: 10 }}>
            {[
              ['会话', String(snapshot.totals.sessions)],
              ['轮次', fmtInt(snapshot.totals.turns)],
              ['估算 tok', compactTok(snapshot.totals.est_tokens)],
            ].map(([k, v]) => (
              <div key={k} className="glass-inset" style={{ padding: '6px 8px' }}>
                <div className="tiny t-muted">{k}</div>
                <div className="mono" style={{ fontWeight: 700, fontSize: '0.86rem' }}>{v}</div>
              </div>
            ))}
          </div>
          <div className="row gap-6" style={{ flexWrap: 'wrap' }}>
            <select className="select" style={{ height: 28, fontSize: '0.78rem', width: 96 }} value={reportRange} onChange={(e) => setReportRange(e.target.value as RangeKey)} aria-label="报表范围">
              <option value="today">今日</option>
              <option value="7d">近 7 天</option>
              <option value="30d">近 30 天</option>
              <option value="all">全部</option>
            </select>
            <button type="button" className="btn" style={{ height: 28, fontSize: '0.78rem' }} onClick={() => void exportReport('csv', reportRange)}>
              <Download size={12} /> 导出 CSV 报表
            </button>
            <button type="button" className="btn" style={{ height: 28, fontSize: '0.78rem' }} onClick={() => void exportReport('json', reportRange)}>
              <Download size={12} /> 导出 JSON 报表
            </button>
          </div>
          <div className="row gap-6" style={{ marginTop: 10, flexWrap: 'wrap' }}>
            <button type="button" className="btn" style={{ height: 26, fontSize: '0.86rem' }} onClick={() => void exportBundle()}>
              <Download size={12} /> 导出配置备份
            </button>
            <button type="button" className="btn btn-ghost" style={{ height: 26, fontSize: '0.86rem' }} onClick={() => void updateSettings({ follow_doubao: !snapshot.settings.follow_doubao })}>
              {snapshot.settings.follow_doubao ? '关闭窗口跟随' : '开启窗口跟随'}
            </button>
          </div>
          <div className="tiny t-muted" style={{ marginTop: 7 }}>
            CSV 带 UTF-8 BOM 可直接用 Excel 打开；所有导出写入本机 exports 目录，不上传网络。
          </div>
        </div>
      </div>
    </div>
  );
}

/* ========================================================================== */
/* 异常与上下文体检                                                             */
/* ========================================================================== */

function AnomaliesView({ snapshot, selectedId }: { snapshot: SnapshotPayload; selectedId: string | null }) {
  const pricing = snapshot.pricing;
  const activeId = activeSessionIdOf(snapshot);
  const [audit, setAudit] = useState<ContextAuditReport | null>(snapshot.context_audit);
  const [loading, setLoading] = useState(false);
  const sessionId = selectedId ?? activeId;

  const loadAudit = (sid: string | null) => {
    if (!sid) {
      setAudit(null);
      return;
    }
    if (sid === activeId && snapshot.context_audit && !loading) {
      setAudit(snapshot.context_audit);
    }
    setLoading(true);
    getContextAudit(sid)
      .then((r) => setAudit(r))
      .catch(() => setAudit(null))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    let alive = true;
    if (!sessionId) {
      setAudit(null);
      return;
    }
    setLoading(true);
    getContextAudit(sessionId)
      .then((r) => {
        if (alive) setAudit(r);
      })
      .catch(() => {
        if (alive) setAudit(null);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  const anomalies = snapshot.anomalies;
  const loops = anomalies.filter((a) => a.kind === 'loop_suspect');
  const errors = anomalies.filter((a) => a.kind === 'tool_error');
  const compacts = anomalies.filter((a) => a.kind === 'compact_drop');
  const empty = anomalies.filter((a) => a.kind === 'empty_reply');
  const kindTone: Record<string, string> = {
    loop_suspect: 'coral',
    tool_error: 'coral',
    compact_drop: 'amber',
    empty_reply: 'muted',
    model_unpriced: 'amber',
  };
  const auditPct = audit?.context_pct ?? null;
  const kindName: Record<string, string> = { tool_result: '工具输出', memory: '记忆文件', message: '消息内容', sysfile: '系统/技能文件' };

  return (
    <div style={{ display: 'grid', gridTemplateColumns: '1.15fr 1fr', gap: 12 }}>
      {/* 左：异常中心 */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0 }}>
        <div className="glass-card" style={{ padding: '13px 14px' }}>
          <div className="row-between" style={{ marginBottom: 9 }}>
            <div className="row gap-6">
              <ShieldCheck size={14} className="t-accent" />
              <span style={{ fontWeight: 700, fontSize: '1.06rem' }}>异常中心</span>
              <span className="chip chip-coral" style={{ height: 18, fontSize: '0.86rem' }}>{anomalies.length} 条</span>
            </div>
            <span className="tiny t-muted">本地启发式检测 · 不修改豆包客户端</span>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8, marginBottom: 10 }}>
            {[
              ['死循环嫌疑', loops.length, 'coral'],
              ['工具报错', errors.length, 'coral'],
              ['上下文压缩', compacts.length, 'amber'],
              ['空回复', empty.length, 'muted'],
            ].map(([label, count, tone]) => (
              <div key={label as string} className="glass-inset" style={{ padding: '7px 9px' }}>
                <div className="mono" style={{ fontSize: '1.16rem', fontWeight: 700, color: `rgb(var(--${tone}-rgb))` }}>{count}</div>
                <div className="tiny t-muted">{label}</div>
              </div>
            ))}
          </div>
          {anomalies.length === 0 ? (
            <div className="row gap-6" style={{ padding: '20px 0', justifyContent: 'center', color: 'rgb(var(--jade-rgb))' }}>
              <CircleCheck size={15} /> 当前没有检测到异常事件
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {anomalies.map((a) => {
                const tone = kindTone[a.kind] ?? 'amber';
                return (
                  <div key={a.id} className="anom-item" data-severity={a.severity} style={{ display: 'block', borderLeft: `3px solid rgb(var(--${tone}-rgb))` }}>
                    <div className="row-between gap-8">
                      <div className="row gap-5" style={{ minWidth: 0, flexWrap: 'wrap' }}>
                        <span className={`chip chip-${tone === 'muted' ? '' : tone}`} style={{ height: 18, fontSize: '0.66rem' }}>
                          {anomalyLabel(a.kind)}
                        </span>
                        <span className="chip" style={{ height: 18, fontSize: '0.66rem', padding: '0 5px' }}>#{a.turn_seq}</span>
                        <span className="truncate" style={{ fontWeight: 600, fontSize: '0.9rem' }} title={a.summary}>{a.summary}</span>
                      </div>
                      <span className="mono tiny t-muted" style={{ flex: 'none' }}>{fmtDateTime(a.ts)}</span>
                    </div>
                    <div className="row gap-5 tiny t-muted" style={{ marginTop: 3 }}>
                      <span className="mono">{a.session_id}</span>
                      <span>·</span>
                      <span className="mono">{a.agent_id}</span>
                      <span>·</span>
                      <span>严重度 {a.severity === 'alert' ? '告警' : '提醒'}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="glass-card" style={{ padding: '12px 14px' }}>
          <div className="row gap-6" style={{ marginBottom: 6 }}>
            <CircleAlert size={13} className="t-amber" />
            <span style={{ fontWeight: 700, fontSize: '0.9rem' }}>死循环预警规则（本地启发式）</span>
          </div>
          <ul className="tiny t-muted" style={{ margin: 0, paddingLeft: 16, lineHeight: 1.7 }}>
            <li>同一 agent 连续多轮调用相同工具且参数高度相似 / 反复读取同一文件或路径；</li>
            <li>连续出现空回复或重复摘要；工具报错后立即重试同一调用；</li>
            <li>触发后：桌宠进入 alert 情绪发抖 + 顶部珊瑚脉冲 + 边缘光刃变红，主面板概览提示异常；</li>
            <li>所有判断只基于会话文件与统计规则，不抓包、不注入内存、不接管账号。</li>
          </ul>
        </div>
      </div>

      {/* 右：上下文体检 */}
      <div className="glass-card" style={{ padding: '13px 14px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div className="row-between">
          <div className="row gap-6">
            <Stethoscope size={14} className="t-accent" />
            <span style={{ fontWeight: 700, fontSize: '1.06rem' }}>上下文体检</span>
            <span className="chip" style={{ height: 18, fontSize: '0.86rem' }}>≥75% 自动提示</span>
          </div>
          <button type="button" className="btn" style={{ height: 24, fontSize: '0.84rem', padding: '0 8px' }} onClick={() => loadAudit(sessionId)} disabled={loading}>
            {loading ? <LoaderCircle size={11} className="spin-slow" /> : <RefreshCw size={11} />} 重新体检
          </button>
        </div>

        {audit ? (
          <>
            <div className="glass-inset row gap-10" style={{ padding: '10px 12px' }}>
              <Ring
                value={(auditPct ?? 0) / 100}
                size={62}
                strokeWidth={7}
                color={auditPct !== null && auditPct >= 75 ? 'rgb(var(--coral-rgb))' : auditPct !== null && auditPct >= 50 ? 'rgb(var(--amber-rgb))' : 'rgb(var(--jade-rgb))'}
              >
                <span className="mono" style={{ fontSize: '0.8rem', fontWeight: 700 }}>{auditPct !== null ? pct(auditPct, 0) : '—'}</span>
              </Ring>
              <div className="grow" style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 700, fontSize: '0.9rem' }}>
                  共 {fmtInt(audit.total_tokens)} tokens
                  {auditPct !== null && auditPct >= 75 && <span className="chip chip-coral" style={{ height: 18, marginLeft: 6, fontSize: '0.66rem' }}>建议压缩</span>}
                </div>
                <div className="tiny t-muted" style={{ marginTop: 3 }}>
                  会话 <span className="mono">{audit.session_id}</span> · agent <span className="mono">{audit.agent_id}</span>
                </div>
                <div className="row gap-8 tiny t-muted" style={{ marginTop: 4 }}>
                  <span>死循环 {audit.loops}</span>
                  <span>报错 {audit.errors}</span>
                  <span>压缩 {audit.compacts}</span>
                </div>
              </div>
            </div>

            {auditPct !== null && auditPct >= 75 && (
              <div className="glass-inset row gap-6" style={{ padding: '7px 9px', borderColor: 'rgb(var(--coral-rgb) / 0.35)', background: 'rgb(var(--coral-rgb) / 0.06)' }}>
                <CircleAlert size={13} className="t-coral" style={{ flex: 'none' }} />
                <span className="tiny" style={{ color: 'rgb(var(--secondary-rgb))', lineHeight: 1.5 }}>
                  上下文已达 <b>{pct(auditPct, 1)}</b>，继续增长将触发压缩或降智。建议先处理下方前 3 大元凶：压缩工具输出、归档早期轮次或新开会话。
                </span>
              </div>
            )}

            <div>
              <div className="row-between" style={{ marginBottom: 6 }}>
                <span style={{ fontWeight: 700, fontSize: '0.88rem' }}>上下文占用元凶</span>
                <span className="tiny t-muted">共 {audit.suspects.length} 项</span>
              </div>
              {audit.suspects.length === 0 ? (
                <div className="tiny t-muted" style={{ padding: '10px 0' }}>暂无元凶项，上下文结构健康。</div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                  {audit.suspects.map((sp, i) => {
                    const maxT = Math.max(...audit.suspects.map((x) => x.tokens), 1);
                    return (
                      <div key={`${sp.kind}-${sp.label}-${i}`} className="glass-inset" style={{ padding: '7px 9px' }}>
                        <div className="row-between gap-8">
                          <span className="row gap-5" style={{ minWidth: 0, flex: 1 }}>
                            <span className="mono tiny t-muted" style={{ width: 12, flex: 'none' }}>{i + 1}</span>
                            <span className="chip" style={{ height: 17, fontSize: '0.84rem', padding: '0 5px', flex: 'none' }}>{kindName[sp.kind] ?? sp.kind}</span>
                            <span className="truncate" style={{ fontWeight: 600, fontSize: '0.9rem', flex: 1, minWidth: 0 }} title={sp.label}>{sp.label}</span>
                          </span>
                          <span className="mono tiny" style={{ flex: 'none', fontWeight: 700, whiteSpace: 'nowrap' }}>
                            {compactTok(sp.tokens)} <span className="t-muted" style={{ fontWeight: 400 }}>· {pct(sp.pct, 1)}</span>
                          </span>
                        </div>
                        {sp.detail && <div className="tiny t-muted truncate" style={{ margin: '3px 0 0 17px' }} title={sp.detail}>{sp.detail}</div>}
                        <div style={{ height: 4, borderRadius: 2, background: 'rgb(var(--ink-rgb) / 0.07)', marginTop: 4, overflow: 'hidden' }}>
                          <div style={{ width: `${Math.max(3, (sp.tokens / maxT) * 100)}%`, height: '100%', borderRadius: 2, background: i === 0 ? 'rgb(var(--coral-rgb))' : i === 1 ? 'rgb(var(--amber-rgb))' : 'rgb(var(--accent-rgb) / 0.7)' }} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {audit.suggestions.length > 0 && (
              <div>
                <div style={{ fontWeight: 700, fontSize: '0.88rem', marginBottom: 5 }}>优化建议</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  {audit.suggestions.map((sg, i) => (
                    <div key={i} className="row gap-5 tiny" style={{ alignItems: 'flex-start', color: 'rgb(var(--secondary-rgb))', lineHeight: 1.55 }}>
                      <span style={{ color: 'rgb(var(--accent-rgb))', fontWeight: 700, flex: 'none' }}>{i + 1}.</span>
                      <span>{sg}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        ) : (
          <div className="tiny t-muted" style={{ padding: '26px 0', textAlign: 'center' }}>
            {loading ? '正在体检…' : '该会话暂无上下文体检数据'}
          </div>
        )}

        <div className="row gap-6 tiny t-muted" style={{ marginTop: 'auto' }}>
          <ScanEye size={12} />
          体检数据来自官方上下文缓存 + 本地 trajectory 估算，仅对本机生效。
        </div>
      </div>
    </div>
  );
}

/* ========================================================================== */
/* 趋势与比价                                                                   */
/* ========================================================================== */

function TrendsView({ snapshot }: { snapshot: SnapshotPayload }) {
  const { trend, pricing, cost, settings } = snapshot;
  const rate = settings.points_per_cny > 0 ? settings.points_per_cny : 100;
  const monthPts = pointsOf(cost.month_cny, rate);
  const planQuota = settings.plan_quota_points > 0 ? settings.plan_quota_points : 0;
  const planPct = planQuota > 0 ? (monthPts / planQuota) * 100 : null;
  const planRemain = Math.max(0, planQuota - monthPts);
  const planColor = planPct === null ? 'rgb(var(--accent-rgb))' : planPct >= 100 ? 'rgb(var(--coral-rgb))' : planPct >= 80 ? 'rgb(var(--amber-rgb))' : 'rgb(var(--jade-rgb))';
  const h5Pts = pointsOf(cost.h5_cny, rate);
  const d7Cost = trend.windows?.d7?.cost_cny ?? cost.week_cny;
  const d7Pts = pointsOf(d7Cost, rate);
  const dailyBars = useMemo(
    () => trend.daily.slice(-30).map((d) => ({ label: d.day.slice(5), tip: d.day, inTok: d.in_tok, outTok: d.out_tok, turns: d.turns })),
    [trend.daily]
  );
  const maxTop = Math.max(...trend.top_sessions.map((s) => s.cost_cny), 1e-9);
  const ctx = snapshot.session?.context;
  const ctxPct = ctx?.pct ?? null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 10 }}>
        <Kpi icon={<Activity size={15} />} label="近 30 天轮次" value={fmtInt(trend.totals.turns)} sub={`活跃 ${trend.totals.active_days} 天`} />
        <Kpi icon={<ArrowDownRight size={15} />} label="近 30 天输入 tok" value={compactTok(trend.totals.in_tok)} tone="jade" sub={`今日 ${compactTok(cost.today_in)}`} />
        <Kpi icon={<TrendingUp size={15} />} label="近 30 天输出 tok" value={compactTok(trend.totals.out_tok)} tone="amber" sub={`今日 ${compactTok(cost.today_out)}`} />
        <Kpi icon={<Flame size={15} />} label="当前模型倍率" value={fmtMultiplier(snapshot.multiplier)} tone="accent" sub={`${modelShort(snapshot)} · ${snapshot.cost.billing_mode} 模式`} />
      </div>

      <div className="glass-card" style={{ padding: '13px 14px 10px' }}>
        <div className="row-between" style={{ marginBottom: 4 }}>
          <div className="row gap-6">
            <ChartColumn size={14} className="t-accent" />
            <span style={{ fontWeight: 700, fontSize: '1.06rem' }}>近 30 天用量趋势</span>
            <span className="row gap-4 tiny t-muted" style={{ marginLeft: 6 }}>
              <i style={{ width: 8, height: 8, borderRadius: 2, background: 'rgb(var(--accent-rgb))', display: 'inline-block' }} /> 输入 tok
              <i style={{ width: 8, height: 8, borderRadius: 2, background: 'var(--seg-skills)', display: 'inline-block', marginLeft: 6 }} /> 输出 tok
            </span>
          </div>
          <span className="tiny t-muted">悬停柱子查看当日输入 / 输出 / 轮次</span>
        </div>
        <BarChart data={dailyBars} height={190} viewWidth={820} />
      </div>

      {/* 热力图与压缩事件并排：各自铺满半栏，套餐额度块纵向分行避免大字号下挤压换行 */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
        <div className="glass-card" style={{ padding: '13px 14px' }}>
          <div className="row-between" style={{ marginBottom: 8 }}>
            <div className="row gap-6">
              <Layers size={14} className="t-accent" />
              <span style={{ fontWeight: 700, fontSize: '1.06rem' }}>12 周活动热力图</span>
            </div>
            <span className="tiny t-muted">每日 Token 消耗（1:1 格阵）</span>
          </div>
          <Heatmap cells={trend.heatmap} fluid gap={5} />
        </div>

        <div className="glass-card" style={{ padding: '13px 14px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="row-between" style={{ marginBottom: 0 }}>
            <div className="row gap-6">
              <Wrench size={15} className="t-accent" />
              <span style={{ fontWeight: 700, fontSize: '1.06rem' }}>上下文压缩事件</span>
            </div>
            <span className="tiny t-muted">{trend.compact_events.length} 次</span>
          </div>
          {trend.compact_events.length === 0 ? (
            <div className="glass-inset" style={{ display: 'flex', alignItems: 'center', gap: 14, padding: '16px 16px', flex: 1, minHeight: 108 }}>
              <div
                style={{
                  width: 48,
                  height: 48,
                  borderRadius: 14,
                  display: 'grid',
                  placeItems: 'center',
                  background: 'rgb(var(--jade-rgb) / 0.14)',
                  color: 'rgb(var(--jade-rgb))',
                  flex: 'none',
                }}
              >
                <CircleCheck size={26} />
              </div>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 700, fontSize: '1rem' }}>暂无压缩事件</div>
                <div className="tiny t-muted" style={{ marginTop: 4, lineHeight: 1.55 }}>
                  上下文未出现回落 · 当前占用 {ctxPct !== null ? pct(ctxPct, 0) : '—'}
                  {ctx && ctx.total > 0 ? `（${compactTok(ctx.used)} / ${compactTok(ctx.total)} tok）` : ''}
                </div>
              </div>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 7, flex: 1 }}>
              {trend.compact_events.map((e) => (
                <div key={`${e.id}-${e.ts}`} className="glass-inset row-between gap-8" style={{ padding: '9px 11px' }}>
                  <span className="mono tiny t-muted">{fmtDateTime(e.ts)}</span>
                  <span className="mono" style={{ fontSize: '0.86rem' }}>
                    {compactTok(e.from_tokens)} <span className="t-muted">→</span> <b>{compactTok(e.to_tokens)}</b>
                    <span className="t-coral" style={{ marginLeft: 8 }}>丢弃 {compactTok(e.drop_tokens)}</span>
                  </span>
                </div>
              ))}
            </div>
          )}
          <div className="glass-inset" style={{ display: 'flex', flexDirection: 'column', gap: 9, padding: '12px 14px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
              <Ring
                value={planQuota > 0 && planPct !== null ? Math.min(1, planPct / 100) : snapshot.settings.daily_budget > 0 ? Math.min(1, cost.today_cny / snapshot.settings.daily_budget) : 0}
                size={62}
                strokeWidth={6}
                color={planQuota > 0 ? planColor : 'rgb(var(--accent-rgb))'}
              >
                <span className="mono" style={{ fontSize: '0.78rem', fontWeight: 700 }}>
                  {planQuota > 0 && planPct !== null
                    ? pct(planPct, planPct < 10 ? 1 : 0)
                    : cost.budget_pct !== null
                      ? pct(cost.budget_pct, 0)
                      : '—'}
                </span>
              </Ring>
              <div className="grow" style={{ minWidth: 0 }}>
                <div className="row gap-6" style={{ fontWeight: 700, fontSize: '0.95rem', flexWrap: 'wrap' }}>
                  <span style={{ whiteSpace: 'nowrap' }}>{planQuota > 0 ? '套餐额度' : '今日预算'}</span>
                  <span className="chip" style={{ height: 20, fontSize: '0.72rem', whiteSpace: 'nowrap' }}>
                    今日消耗 {fmtPoints(pointsOf(cost.today_cny, rate))} 点
                  </span>
                </div>
                <div className="tiny t-muted" style={{ marginTop: 4, lineHeight: 1.5 }}>
                  {planQuota > 0 && planPct !== null ? (
                    <>
                      <span style={{ whiteSpace: 'nowrap' }}>本月已消耗 {fmtPoints(monthPts)} / {fmtPoints(planQuota, 0)} 点</span>
                      <span style={{ whiteSpace: 'nowrap' }}> · 剩余 {fmtPoints(planRemain)} 点</span>
                      <span style={{ whiteSpace: 'nowrap' }}> · 每月 1 日重置</span>
                    </>
                  ) : snapshot.settings.daily_budget > 0
                      ? `¥${cost.today_cny.toFixed(2)} / ¥${snapshot.settings.daily_budget.toFixed(0)} · 今日 ${fmtPoints(pointsOf(cost.today_cny, rate))} 点 · 剩余 ${money(cost.remaining_cny, pricing)}`
                      : `未设套餐额度 · 今日 ${fmtPoints(pointsOf(cost.today_cny, rate))} 点`}
                </div>
              </div>
            </div>
            <div className="row-between" style={{ paddingTop: 8, borderTop: '1px dashed rgb(var(--ink-rgb) / 0.1)' }}>
              <span className="tiny t-muted">近 5h 与近 7 天消耗</span>
              <div style={{ display: 'flex', gap: 18, flex: 'none', textAlign: 'right' }}>
                <div>
                  <div className="tiny t-muted" style={{ display: 'inline' }}>近 5h </div>
                  <span className="mono" style={{ fontWeight: 700, fontSize: '0.88rem' }}>
                    {fmtPoints(h5Pts)}<span className="tiny t-muted" style={{ fontWeight: 400 }}> 点</span>
                  </span>
                </div>
                <div>
                  <div className="tiny t-muted" style={{ display: 'inline' }}>近 7 天 </div>
                  <span className="mono" style={{ fontWeight: 700, fontSize: '0.88rem' }}>
                    {fmtPoints(d7Pts)}<span className="tiny t-muted" style={{ fontWeight: 400 }}> 点</span>
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="glass-card" style={{ padding: '13px 14px', minWidth: 0 }}>
        <div className="row-between" style={{ marginBottom: 8 }}>
          <div className="row gap-6">
            <Wallet size={14} className="t-accent" />
            <span style={{ fontWeight: 700, fontSize: '1.06rem' }}>会话消耗排行</span>
          </div>
          <span className="tiny t-muted">近 30 天 · 共 {trend.top_sessions.length} 个会话</span>
        </div>
        <table className="tbl">
          <thead>
            <tr>
              <th style={{ width: 28 }}>#</th>
              <th>会话</th>
              <th style={{ textAlign: 'right' }}>轮次</th>
              <th style={{ textAlign: 'right' }}>输入 tok</th>
              <th style={{ textAlign: 'right' }}>输出 tok</th>
              <th style={{ textAlign: 'right' }}>消耗（点）</th>
              <th style={{ width: 180 }}>占比</th>
            </tr>
          </thead>
          <tbody>
            {trend.top_sessions.map((s, i) => (
              <tr key={s.session}>
                <td className="mono t-muted">{i + 1}</td>
                <td>
                  <div className="truncate" style={{ fontWeight: 600, maxWidth: 320 }}>{sessionLabel(s)}</div>
                  <div className="mono tiny t-muted">{s.session}</div>
                </td>
                <td className="mono" style={{ textAlign: 'right' }}>{s.turns}</td>
                <td className="mono" style={{ textAlign: 'right' }}>{compactTok(s.in_tok)}</td>
                <td className="mono" style={{ textAlign: 'right' }}>{compactTok(s.out_tok)}</td>
                <td className="mono" style={{ textAlign: 'right', fontWeight: 700 }} title={`≈ ${money(s.cost_cny, pricing)}`}>
                  {fmtPoints(pointsOf(s.cost_cny, rate))}
                </td>
                <td>
                  <div style={{ height: 5, borderRadius: 3, background: 'rgb(var(--ink-rgb) / 0.07)', overflow: 'hidden' }}>
                    <div style={{ width: `${Math.max(3, (s.cost_cny / maxTop) * 100)}%`, height: '100%', borderRadius: 3, background: i === 0 ? 'rgb(var(--accent-rgb))' : 'rgb(var(--accent-rgb) / 0.6)' }} />
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <ModelCompareCard compare={snapshot.compare} pricing={pricing} wide inTok={cost.today_in} outTok={cost.today_out} />
    </div>
  );
}

/* ========================================================================== */
/* DashboardWindow 主体                                                         */
/* ========================================================================== */

export function DashboardWindow() {
  const snapshot = usePowertoolsStore((s) => s.snapshot);
  const error = usePowertoolsStore((s) => s.error);
  const dashView = usePowertoolsStore((s) => s.dashView);
  const dashSession = usePowertoolsStore((s) => s.dashSession);
  const setDashView = usePowertoolsStore((s) => s.setDashView);
  const setDashSession = usePowertoolsStore((s) => s.setDashSession);
  const updateSettings = usePowertoolsStore((s) => s.updateSettings);
  const refresh = usePowertoolsStore((s) => s.refresh);
  const [agent, setAgent] = useState<AgentInfo | null>(null);
  const [agentLoading, setAgentLoading] = useState(false);
  const mainRef = useRef<HTMLElement | null>(null);
  // 切换看板视图时回到顶部，避免长页面的旧滚动位置带到新页面
  useEffect(() => {
    mainRef.current?.scrollTo({ top: 0 });
  }, [dashView]);

  const selectedId = dashboardSessionIdOf({ snapshot, dashSession });
  const pet = derivePetState(snapshot);

  useEffect(() => {
    let alive = true;
    if (!selectedId) {
      setAgent(null);
      return;
    }
    setAgentLoading(true);
    getAgentDetail(selectedId)
      .then((info) => {
        if (alive) setAgent(info);
      })
      .catch(() => {
        if (alive) setAgent(null);
      })
      .finally(() => {
        if (alive) setAgentLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [selectedId, snapshot?.ts]);

  if (!snapshot) {
    return (
      <div className={isTauri ? undefined : 'stage'} style={{ width: '100vw', height: '100vh', padding: isTauri ? 0 : 14, boxSizing: 'border-box' }}>
        <div className="glass-shell" style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 10, borderRadius: 20 }}>
          {error ? (
            <>
              <CircleAlert size={24} className="t-coral" />
              <div style={{ fontWeight: 600 }}>读取失败</div>
              <div className="tiny t-muted">{error}</div>
              <button type="button" className="btn btn-primary" onClick={() => void refresh()}>
                <RefreshCw size={12} /> 重试
              </button>
            </>
          ) : (
            <>
              <LoaderCircle size={24} className="spin-slow t-accent" />
              <div className="tiny t-muted">正在载入宽屏分析台…</div>
            </>
          )}
        </div>
      </div>
    );
  }

  const themeOrder: ThemeName[] = ['warm', 'porcelain', 'obsidian'];
  const themeLabel: Record<string, string> = { warm: '暖瓷奶雾', porcelain: '冰瓷浅雾', obsidian: '暗曜磨砂' };
  const nextTheme = themeOrder[(themeOrder.indexOf(snapshot.settings.theme as ThemeName) + 1) % themeOrder.length];
  const cur = snapshot.sessions.find((s) => s.session === selectedId);
  const src = sourceChip(snapshot);
  const ptsRate = snapshot.settings.points_per_cny > 0 ? snapshot.settings.points_per_cny : 100;

  return (
    <div className={isTauri ? undefined : 'stage'} style={{ width: '100vw', height: '100vh', padding: isTauri ? 0 : 12, boxSizing: 'border-box' }}>
      <div className="glass-shell" style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', borderRadius: 20 }}>
        {/* 顶栏 */}
        <header
          className="row gap-10"
          style={{ height: 52, padding: '0 14px', flex: 'none', borderBottom: '1px solid rgb(var(--ink-rgb) / 0.07)' }}
          data-tauri-drag-region
        >
          <div className="row gap-8" style={{ flex: 'none' }}>
            <PetAvatar mood={pet.mood} eyes={pet.mood === 'sleep' ? 'closed' : 'open'} size={26} />
            <span style={{ fontWeight: 700, fontSize: '1.1rem', letterSpacing: '-0.01em' }}>dounai Powertools</span>
            <span className="mono-pill" style={{ height: 19, fontSize: '0.72rem' }}>v{snapshot.version}</span>
            <span className="chip chip-jade" style={{ height: 19, fontSize: '0.72rem' }}>
              <i style={{ width: 5, height: 5, borderRadius: 3, background: 'rgb(var(--jade-rgb))', display: 'inline-block' }} /> 本地 · 不上传
            </span>
          </div>

          {/* 会话选择器 */}
          <div className="row gap-6" style={{ marginLeft: 10, minWidth: 0 }}>
            <Timer size={13} className="t-muted" style={{ flex: 'none' }} />
            <select
              className="select"
              style={{ height: 34, fontSize: '0.9rem', maxWidth: 340, minWidth: 200 }}
              value={selectedId ?? ''}
              onChange={(e) => setDashSession(e.target.value || null)}
              aria-label="选择会话"
              title="切换当前查看的会话"
            >
              {snapshot.sessions.map((s) => (
                <option key={s.session} value={s.session}>
                  {(sessionLabel(s)).slice(0, 34)} · {s.turns} 轮
                </option>
              ))}
              {selectedId && !snapshot.sessions.some((x) => x.session === selectedId) && snapshot.session && (
                <option value={selectedId}>{(snapshot.session.title || sessionLabel(snapshot.session)).slice(0, 34)}</option>
              )}
            </select>
            <span className={`chip ${src.cls}`} style={{ height: 19, fontSize: '0.72rem', flex: 'none' }}>{src.text}</span>
          </div>

          <div className="grow" />

          <div className="row gap-6" style={{ flex: 'none' }}>
            <span className="mono tiny" style={{ color: 'rgb(var(--secondary-rgb))', fontWeight: 600 }} title={`今日估算消耗 ≈ ${money(snapshot.cost.today_cny, snapshot.pricing)}`}>
              今日 {fmtPoints(pointsOf(snapshot.cost.today_cny, ptsRate))} 点
            </span>
            <button type="button" className="btn" style={{ height: 30, fontSize: '0.86rem', padding: '0 9px' }} onClick={() => void refresh()} title="重新读取本机会话">
              <RefreshCw size={13} /> 刷新
            </button>
            <button type="button" className="btn" style={{ height: 30, fontSize: '0.86rem', padding: '0 9px' }} onClick={() => void updateSettings({ theme: nextTheme })} title={`切换主题（当前：${themeLabel[snapshot.settings.theme] || snapshot.settings.theme}）`}>
              <Palette size={13} /> {themeLabel[snapshot.settings.theme] || snapshot.settings.theme}
            </button>
            <button type="button" className="btn btn-primary" style={{ height: 30, fontSize: '0.86rem', padding: '0 10px' }} onClick={() => void setWindowMode('panel')} title="回到 420×640 悬浮面板">
              <ExternalLink size={13} /> 打开面板
            </button>
            {isTauri && (
              <>
                <span style={{ width: 1, height: 20, background: 'rgb(var(--ink-rgb) / 0.12)', margin: '0 2px' }} />
                <button
                  type="button"
                  className="btn"
                  style={{ height: 30, width: 32, padding: 0, justifyContent: 'center' }}
                  onClick={() => void getCurrentWindow().minimize()}
                  title="最小化到任务栏"
                  aria-label="最小化"
                >
                  <Minus size={14} />
                </button>
                <button
                  type="button"
                  className="btn"
                  style={{ height: 30, width: 32, padding: 0, justifyContent: 'center' }}
                  onClick={() => void getCurrentWindow().close()}
                  title="关闭到系统托盘（后台继续监控）"
                  aria-label="关闭到系统托盘"
                >
                  <X size={14} />
                </button>
              </>
            )}
          </div>
        </header>

        <div style={{ display: 'flex', flex: 1, minHeight: 0 }}>
          {/* 左侧栏 */}
          <aside
            style={{
              width: 264,
              flex: 'none',
              display: 'flex',
              flexDirection: 'column',
              borderRight: '1px solid rgb(var(--ink-rgb) / 0.07)',
              padding: '10px 8px 10px',
              gap: 10,
              minHeight: 0,
            }}
          >
            {/* 导航 */}
            <nav style={{ display: 'flex', flexDirection: 'column', gap: 2, flex: 'none' }}>
              {NAV.map((n) => {
                const Icon = n.icon;
                const active = dashView === n.key;
                const badge = n.key === 'anomalies' ? snapshot.anomalies.length : n.key === 'sessions' ? snapshot.sessions.length : null;
                return (
                  <button key={n.key} type="button" className="nav-item" data-active={active} onClick={() => setDashView(n.key)}>
                    <Icon size={16} />
                    <span className="grow" style={{ textAlign: 'left' }}>{n.label}</span>
                    {badge !== null && badge > 0 && (
                      <span className="chip" style={{ height: 19, fontSize: '0.84rem', padding: '0 6px' }}>{badge}</span>
                    )}
                  </button>
                );
              })}
            </nav>

            {/* 会话列表 */}
            <div style={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: 1 }}>
              <div className="row-between" style={{ padding: '2px 6px 5px' }}>
                <span className="tiny t-muted" style={{ fontWeight: 700, letterSpacing: '.03em' }}>
                  会话列表
                </span>
                <span className="tiny t-muted">{snapshot.sessions.length}</span>
              </div>
              <div className="scroll-y" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 2, paddingRight: 2 }}>
                {snapshot.sessions.map((s) => {
                  const active = s.session === selectedId;
                  const pinned = snapshot.settings.pinned_session === s.session;
                  return (
                    <button
                      key={s.session}
                      type="button"
                      className="sess-item"
                      data-active={active}
                      onClick={() => {
                        setDashSession(s.session);
                        if (dashView !== 'sessions' && dashView !== 'anomalies') setDashView('overview');
                      }}
                      title={s.title || s.session}
                    >
                      <i
                        className={s.running ? 'dot dot--running' : 'dot'}
                        style={{ background: s.running ? undefined : s.active ? 'rgb(var(--accent-rgb))' : 'rgb(var(--muted-rgb) / 0.55)', flex: 'none' }}
                      />
                      <span className="grow" style={{ minWidth: 0, textAlign: 'left' }}>
                        <span className="row gap-4" style={{ minWidth: 0 }}>
                          <span className="truncate" style={{ fontSize: '0.94rem', fontWeight: active ? 700 : 500 }}>
                            {sessionLabel(s)}
                          </span>
                          {pinned && <Pin size={9} className="t-accent" style={{ flex: 'none' }} />}
                        </span>
                        <span className="row gap-4 tiny t-muted" style={{ marginTop: 1 }}>
                          <span className="mono">{s.turns} 轮</span>
                          <span>·</span>
                          <span className="mono" title={`估算 ≈ ${money(s.cost_cny, snapshot.pricing)}`}>{fmtPoints(pointsOf(s.cost_cny, ptsRate))} 点</span>
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 桌宠状态 */}
            <div className="glass-inset row gap-6" style={{ padding: '6px 8px', flex: 'none' }}>
              <PetAvatar mood={pet.mood} eyes={pet.mood === 'sleep' ? 'closed' : 'open'} size={24} />
              <div style={{ minWidth: 0 }}>
                <div className="tiny truncate" style={{ fontWeight: 600 }} title={pet.title}>
                  {pet.title}
                </div>
                <div className="tiny t-muted truncate">dounai v{snapshot.version} · {cur?.model || snapshot.model || '—'}</div>
              </div>
            </div>
          </aside>

          {/* 右侧内容区 */}
          <main ref={mainRef} className="scroll-y" style={{ flex: 1, minWidth: 0, padding: '14px 16px 18px' }}>
            {dashView === 'overview' && (
              <>
                <div className="row-between" style={{ marginBottom: 10 }}>
                  <div className="row gap-8" style={{ minWidth: 0 }}>
                    <h2 style={{ margin: 0, fontSize: '1.22rem', fontWeight: 700, letterSpacing: '-0.01em' }} className="truncate">
                      {cur?.title || snapshot.session?.title || '总览'}
                    </h2>
                    <span className="tiny t-muted mono">{selectedId}</span>
                    {agentLoading && <LoaderCircle size={13} className="spin-slow t-accent" />}
                  </div>
                  <span className="tiny t-muted">会话详情 · {snapshot.generated_at}</span>
                </div>
                <OverviewView snapshot={snapshot} agent={agent} />
              </>
            )}
            {dashView === 'sessions' && <SessionsView snapshot={snapshot} selectedId={selectedId} />}
            {dashView === 'search' && <SearchView snapshot={snapshot} />}
            {dashView === 'anomalies' && <AnomaliesView snapshot={snapshot} selectedId={selectedId} />}
            {dashView === 'trends' && <TrendsView snapshot={snapshot} />}
            {dashView === 'settings' && (
              <div style={{ maxWidth: 980 }}>
                <div className="row gap-8" style={{ marginBottom: 10 }}>
                  <h2 style={{ margin: 0, fontSize: '1.22rem', fontWeight: 700, letterSpacing: '-0.01em' }}>价目与设置</h2>
                  <span className="tiny t-muted">搜索实时过滤所有设置项 · 修改即时生效并保存在本机</span>
                </div>
                <SettingsSearch snapshot={snapshot} wide />
              </div>
            )}
          </main>
        </div>
        <ToastHost />
      </div>
    </div>
  );
}