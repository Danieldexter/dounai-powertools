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
  FolderTree,
  Zap,
  Minus,
  X,
  Info,
  Maximize2,
  Minimize2,
  PanelLeftClose,
  PanelLeftOpen,
  Swords,
} from 'lucide-react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { AgentInfo, AgentSummary, ContextAuditReport, MdExportOptions, RangeKey, SnapshotPayload, ThemeName, TurnRow } from '../types';
import type { DashView } from '../store/usePowertoolsStore';
import { activeSessionIdOf, dashboardSessionIdOf, usePowertoolsStore } from '../store/usePowertoolsStore';
import { getAgentDetail, getContextAudit, getSubagents, isTauri, setWindowMode } from '../lib/api';
import { anomalyLabel, compactTok, flagLabel, fmtClock, fmtDateTime, fmtInt, fmtMultiplier, fmtPoints, money, parseHighlight, pct, pointsOf, relTime, roleLabel, sessionLabel } from '../lib/format';
import { PetAvatar, derivePetState } from '../components/PetRig';
import { PrismBar, Ring, Sparkline, ToastHost } from '../components/common';
import { ContextBreakdownCard } from '../components/ContextBreakdownCard';
import { SessionStatsCard } from '../components/SessionStatsCard';
import { BarChart, Heatmap } from '../components/TrendCharts';
import { CumChart, StepChart, type CumPoint } from '../components/Charts';
import { buildTrendBars, RANGE_LABELS, shortModel, type BarMetric, type BarRange } from '../lib/trendBars';
import { ModelCompareCard } from '../components/ModelCompareCard';
import { SettingsSearch } from '../components/SettingsSearch';
import { modelShort, sourceChip } from '../components/SpineHeader';
import { BattleReportModal, CompareSessionsModal, InsightsCard, ProjectsCard, ProjectsView, ToolHealthCard, ZombieSkillCard } from '../components/P3Insights';
import { CommandPalette } from '../components/CommandPalette';

const NAV: { key: DashView; label: string; icon: typeof LayoutGrid }[] = [
  { key: 'overview', label: '总览', icon: LayoutGrid },
  { key: 'sessions', label: '会话与子智能体', icon: Bot },
  { key: 'projects', label: '项目统计', icon: FolderTree },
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
}: {
  icon: ReactNode;
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  extra?: ReactNode;
  tone?: 'accent' | 'jade' | 'amber' | 'coral';
  hint?: string;
}) {
  return (
    <div
      className="glass-card"
      style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}
    >
      <div className="row gap-6" style={{ minWidth: 0 }}>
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
        <span className="t-muted row gap-4" style={{ fontWeight: 600, fontSize: '0.92rem', minWidth: 0 }}>
          <span className="truncate">{label}</span>
          {hint && (
            <span title={hint} style={{ display: 'inline-flex', flex: 'none', opacity: 0.6, cursor: 'help' }} aria-label={hint}>
              <Info size={12} />
            </span>
          )}
        </span>
      </div>
      <div className="mono" style={{ fontSize: '1.95rem', fontWeight: 700, letterSpacing: '-0.02em', lineHeight: 1.12, whiteSpace: 'nowrap' }}>
        {value}
      </div>
      {sub && <div className="t-muted truncate" style={{ fontSize: '0.86rem', lineHeight: 1.45 }} title={typeof sub === 'string' ? sub : undefined}>{sub}</div>}
      {extra}
    </div>
  );
}

/* CumChart / StepChart 已迁移至 ../components/Charts.tsx（真实像素坐标系 + 交互） */

const FLAG_CHIP: Record<string, { label: string; cls: string }> = {
  compress: { label: '压缩', cls: 'chip-coral' },
  loop_suspect: { label: '死循环?', cls: 'chip-amber' },
  error: { label: '报错', cls: 'chip-coral' },
  errored: { label: '报错', cls: 'chip-coral' },
};

function TurnAuditRow({ t, pricing, highlight = false }: { t: TurnRow; pricing: SnapshotPayload['pricing']; highlight?: boolean }) {
  const baseStyle = t.errored ? { background: 'rgb(var(--coral-rgb) / 0.05)' } : undefined;
  const hlStyle = highlight
    ? { background: 'rgb(var(--accent-rgb) / 0.13)', boxShadow: 'inset 3px 0 0 rgb(var(--accent-rgb))' }
    : undefined;
  return (
    <tr className="row-hover" data-audit-seq={t.seq} style={hlStyle ?? baseStyle}>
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
  const planQuota = settings.plan_quota_points > 0 ? settings.plan_quota_points : 0;
  const planPct = planQuota > 0 ? (monthPts / planQuota) * 100 : null;
  const planTone: 'accent' | 'jade' | 'amber' | 'coral' =
    planPct === null ? 'accent' : planPct >= 100 ? 'coral' : planPct >= 80 ? 'amber' : 'jade';
  const planRemain = Math.max(0, planQuota - monthPts);
  // 套餐额度按自然月 1 日重置：续航只在「本月剩余天数」内有意义，超出则显示「本月充裕」，绝不输出跨月/跨年的无年份日期
  const runway = useMemo(() => {
    if (planQuota <= 0) return null;
    const nowDate = new Date(snapshot.ts * 1000);
    const monthEnd = new Date(nowDate.getFullYear(), nowDate.getMonth() + 1, 1);
    const daysLeftInMonth = Math.max(1, Math.ceil((monthEnd.getTime() - nowDate.getTime()) / 86400000));
    const byDay = new Map<string, number>();
    for (const row of trend.daily ?? []) {
      byDay.set(row.day, (byDay.get(row.day) ?? 0) + (row.cost_cny ?? 0));
    }
    const days = [...byDay.entries()]
      .filter(([, v]) => v > 0)
      .sort((a, b) => a[0].localeCompare(b[0]))
      .slice(-7);
    if (days.length === 0) return { days: null as number | null, avgPts: 0, dateText: '近 7 天暂无消耗', sufficient: false, daysLeftInMonth };
    const avgCny = days.reduce((a, [, v]) => a + v, 0) / days.length;
    const avgPts = pointsOf(avgCny, rate);
    if (avgPts <= 0) return { days: null as number | null, avgPts: 0, dateText: '近 7 天暂无消耗', sufficient: false, daysLeftInMonth };
    const left = Math.max(0, planQuota - monthPts);
    if (left <= 0) return { days: 0 as number | null, avgPts, dateText: '本月额度已用完', sufficient: false, daysLeftInMonth };
    const n = left / avgPts;
    if (n > daysLeftInMonth) {
      // 日均消耗撑不到月底 → 本月都不会耗尽：不展示具体天数/日期
      return {
        days: null as number | null,
        avgPts,
        dateText: n > 365 ? '日均可用 > 365 天' : `按日均够用 > 本月剩余 ${daysLeftInMonth} 天`,
        sufficient: true,
        daysLeftInMonth,
      };
    }
    const d = new Date((snapshot.ts + n * 86400) * 1000);
    return {
      days: n as number | null,
      avgPts,
      dateText: `预计 ${d.getMonth() + 1}月${d.getDate()}日耗尽`,
      sufficient: false,
      daysLeftInMonth,
    };
  }, [planQuota, monthPts, trend.daily, rate, snapshot.ts]);
  const runwayTone = runway === null || runway.days === null ? (runway?.sufficient ? 'jade' : 'muted') : runway.days < 5 ? 'coral' : runway.days < 12 ? 'amber' : 'jade';
  const rateText = Number.isInteger(rate) ? String(rate) : String(Number(rate.toFixed(2)));
  const lastActiveTps = [...snapshot.speed.sparkline].reverse().find((p) => p.v > 0)?.v ?? 0;
  const tpsLive = snapshot.speed.tok_s > 0;
  const tps = tpsLive ? snapshot.speed.tok_s : lastActiveTps;
  const tpsPeak = snapshot.speed.spark_max;
  const tpsWindow = snapshot.speed.window_s;
  const ctx = session?.context ?? null;
  const limit = agent?.context_limit ?? settings.context_limit ?? 300000;
  // 压缩次数按当前会话统计（snapshot.anomalies 是跨会话历史，不能直接计总数）
  const curSid = session?.session ?? '';
  const compacts = snapshot.anomalies.filter((a) => a.kind === 'compact_drop' && a.session_id === curSid).length;
  // 累计曲线优先用逐轮 steps（带轮次号，drop 在压缩轮可见）；退化到 cum_curve / 当前上下文
  const cumPoints: CumPoint[] = useMemo(() => {
    if (agent && agent.steps.length > 0) {
      // 省略 delta，由 CumChart 按相邻点差值自动计算（压缩轮回落时浮标显示真实负增量）
      return agent.steps.map((s) => ({ v: s.cum, step: s.step }));
    }
    if (agent && agent.cum_curve.length > 0) {
      return agent.cum_curve.map((v) => ({ v }));
    }
    return ctx ? [{ v: 0 }, { v: ctx.used }] : [];
  }, [agent, ctx]);
  const compressSeqs = useMemo(
    () => snapshot.turns.filter((t) => t.flags.includes('compress')).map((t) => t.seq),
    [snapshot.turns]
  );
  const [selectedStep, setSelectedStep] = useState<number | null>(null);
  const auditScrollRef = useRef<HTMLDivElement | null>(null);
  const activeStep = selectedStep !== null && !!agent?.steps.some((s) => s.step === selectedStep) ? selectedStep : null;
  // 点击步级柱后，把对应轮次审计行滚动到可见位置（限定在审计表容器内 nearest 滚动）
  useEffect(() => {
    if (activeStep === null) return;
    const el = auditScrollRef.current?.querySelector(`[data-audit-seq="${activeStep}"]`);
    el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [activeStep]);
  const ovBars = useMemo(() => buildTrendBars(trend, { range: '30d', metric: 'tokens', rate }), [trend, rate]);

  return (
    <div className="dash-view" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {/* 4 卡等宽 KPI：今日消耗 / 套餐额度 / 实时输出 TPS / 上下文占用；窄容器自动折成 2×2 */}
      <div className="ov-kpi">
        <Kpi
          icon={<Wallet size={15} />}
          label="今日消耗"
          value={
            <>
              {fmtPoints(todayPts)} <span style={{ fontSize: '0.9rem', fontWeight: 600 }} className="t-muted">点</span>
            </>
          }
          sub={
            <>
              ≈ {money(cost.today_cny, pricing)} · {cost.today_turns} 轮 · 入{compactTok(cost.today_in)}/出{compactTok(cost.today_out)}
            </>
          }
          extra={
            <span className="row gap-4 tiny" style={{ color: 'rgb(var(--jade-rgb))', fontWeight: 600, whiteSpace: 'nowrap' }} title={`≈ ${money(cost.today_saved_cny, pricing)}`}>
              <ArrowDownRight size={12} /> 缓存省 {fmtPoints(todaySavedPts)} 点
            </span>
          }
        />
        <Kpi
          icon={<Gauge size={15} />}
          label="套餐额度"
          value={planQuota > 0 && planPct !== null ? pct(planPct, 1) : '未设置'}
          tone={planTone}
          hint={`套餐额度按自然月统计；当前按 1 元 = ${rateText} 点换算（默认 100 点），可在设置中调整`}
          sub={planQuota > 0 ? <>本月 {fmtPoints(monthPts)} / {fmtPoints(planQuota, 0)} 点</> : <>本月已消耗 {fmtPoints(monthPts)} 点 · 本周 {fmtPoints(weekPts)} 点</>}
          extra={
            planQuota > 0 ? (
              <div>
                <div className={`progress progress--${planTone === 'jade' ? 'jade' : planTone === 'amber' ? 'amber' : planTone === 'coral' ? 'coral' : ''}`} style={{ height: 5, marginTop: 2 }}>
                  <i style={{ width: `${Math.min(100, Math.max(2, planPct ?? 0))}%` }} />
                </div>
                <div className="row-between tiny t-muted" style={{ marginTop: 4, gap: 6 }}>
                  <span style={{ whiteSpace: 'nowrap' }}>余 <b className="mono" style={{ color: `rgb(var(--${planTone}-rgb))` }}>{fmtPoints(planRemain)}</b> 点</span>
                  <span className="truncate" style={{ whiteSpace: 'nowrap' }}>1元={rateText}点</span>
                </div>
                {runway && (
                  <div
                    className="row-between tiny"
                    style={{ marginTop: 3, gap: 6 }}
                    title={`套餐续航：剩余 ${fmtPoints(planRemain)} 点 ÷ 近 7 天日均 ${fmtPoints(runway.avgPts)} 点${runway.days !== null ? ` ≈ ${runway.days.toFixed(1)} 天` : ''} · 距下月 1 日重置还有 ${runway.daysLeftInMonth} 天`}
                  >
                    <span className="t-muted" style={{ whiteSpace: 'nowrap', flex: 'none' }}>
                      续航{' '}
                      <b className="mono" style={{ color: `rgb(var(--${runwayTone}-rgb))` }}>
                        {runway.sufficient ? '本月充裕' : runway.days !== null ? `${runway.days.toFixed(1)} 天` : '—'}
                      </b>
                    </span>
                    <span className="t-muted truncate" title={runway.dateText}>{runway.dateText}</span>
                  </div>
                )}
              </div>
            ) : (
              <span className="tiny t-muted truncate">在「价目与设置 → 套餐额度」选择档位</span>
            )
          }
        />
        <Kpi
          icon={<Zap size={15} />}
          label="实时输出 TPS"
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
              <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                <Sparkline points={snapshot.speed.sparkline} max={Math.max(tpsPeak, 1)} height={32} />
                <span className="tiny t-muted truncate" style={{ whiteSpace: 'nowrap' }} title={`峰值 ${tpsPeak.toFixed(1)} TPS · 近 30 分钟采样`}>峰值 {tpsPeak.toFixed(1)} TPS · 近 30 分钟采样</span>
              </div>
            ) : (
              <span className="tiny t-muted">暂无速度采样</span>
            )
          }
        />
        <Kpi
          icon={<Gauge size={15} />}
          label="上下文占用"
          value={ctx?.pct !== null && ctx?.pct !== undefined ? pct(ctx.pct, 1) : '—'}
          tone={ctx?.pct !== null && ctx?.pct !== undefined && ctx.pct >= 75 ? 'coral' : ctx?.pct !== null && ctx?.pct !== undefined && ctx.pct >= 50 ? 'amber' : 'accent'}
          sub={
            ctx ? (
              <>
                {compactTok(ctx.used)}/{compactTok(ctx.total)} · 缓存命中 {ctx.cache_hit_pct !== null ? pct(ctx.cache_hit_pct, 0) : '—'}
              </>
            ) : (
              '暂无上下文数据'
            )
          }
          extra={ctx ? <PrismBar segments={ctx.segments} total={ctx.total} height={6} /> : undefined}
        />
      </div>

      {/* 第一屏下半区：上下文累计曲线 + 4 段拆解（等高对齐：右卡拉伸，下半区贴底） */}
      <div className="ov-split">
        <div className="glass-card" style={{ padding: '12px 14px 10px', minWidth: 0, display: 'flex', flexDirection: 'column' }}>
          <div className="row-between" style={{ marginBottom: 4, gap: 6, flexWrap: 'wrap', rowGap: 2 }}>
            <div className="row gap-6">
              <Activity size={14} className="t-accent" />
              <span style={{ fontWeight: 700, fontSize: '1.06rem', whiteSpace: 'nowrap' }}>上下文累计曲线</span>
              <span className="chip" style={{ height: 20, fontSize: '0.78rem', flex: 'none' }}>{session?.agent ? '主 Agent' : '会话'}</span>
            </div>
            <div className="row gap-8 tiny t-muted" style={{ whiteSpace: 'nowrap' }}>
              <span>
                {session?.turns ?? 0} 轮 · 压缩 <b style={{ color: 'rgb(var(--secondary-rgb))' }}>{compacts}</b> 次 · 上限 <b className="mono" style={{ color: 'rgb(var(--coral-rgb))' }}>{compactTok(limit)}</b>
              </span>
            </div>
          </div>
          <CumChart points={cumPoints} limit={limit} height={270} fill compressSeqs={compressSeqs} />
        </div>
        <ContextBreakdownCard snapshot={snapshot} />
      </div>

      {/* 会话统计：基础统计 + 子智能体汇总（速度块已合并至顶部 KPI） */}
      <SessionStatsCard snapshot={snapshot} agent={agent} />

      {/* P3：近 30 天工具健康 / 僵尸 Skill / 项目维度聚合 / 一眼洞察 */}
      <div className="p3-grid">
        <ToolHealthCard snapshot={snapshot} />
        <div className="p3-rail">
          <ZombieSkillCard snapshot={snapshot} />
          <ProjectsCard snapshot={snapshot} />
          <InsightsCard snapshot={snapshot} />
        </div>
      </div>

      {/* 每步堆叠图 + 工具占用 Top */}
      <div className="ov-split">
        <div className="glass-card" style={{ padding: '12px 14px 10px', minWidth: 0 }}>
          <div className="row-between" style={{ marginBottom: 4 }}>
            <div className="row gap-6">
              <Layers size={14} className="t-accent" />
              <span style={{ fontWeight: 700, fontSize: '1.06rem' }}>每步模型输出 / 工具结果</span>
            </div>
          </div>
          {agent && agent.steps.length > 0 ? (
            <StepChart
              steps={agent.steps}
              height={300}
              selectedStep={activeStep}
              onSelect={(step) => setSelectedStep((prev) => (prev === step ? null : step))}
            />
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
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 10 }}>
        <div className="glass-card" style={{ padding: '12px 14px', minWidth: 0 }}>
          <div className="row-between" style={{ marginBottom: 8, gap: 8, flexWrap: 'wrap', rowGap: 2 }}>
            <div className="row gap-6">
              <ListTree size={14} className="t-accent" />
              <span style={{ fontWeight: 700, fontSize: '1.06rem', whiteSpace: 'nowrap' }}>轮次审计表</span>
              <span className="chip" style={{ height: 18, fontSize: '0.86rem', flex: 'none' }}>{snapshot.turns.length} 轮</span>
            </div>
            <span className="tiny t-muted">按时间正序 · 估算值，非官方账单</span>
          </div>
          <div ref={auditScrollRef} className="audit-scroll">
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
                  <TurnAuditRow key={t.seq} t={t} pricing={pricing} highlight={activeStep === t.seq} />
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="ov-trio">
          <div className="glass-card" style={{ padding: '12px 14px', minWidth: 0 }}>
            <div className="row-between" style={{ marginBottom: 6, gap: 8, flexWrap: 'wrap', rowGap: 2 }}>
              <div className="row gap-6">
                <FileText size={13} className="t-accent" />
                <span style={{ fontWeight: 700, fontSize: '0.9rem', whiteSpace: 'nowrap' }}>系统 / 技能说明文件</span>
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
                      <td className="mono t-muted" style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>{fmtBytes(f.bytes)}</td>
                      <td className="mono" style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>{compactTok(f.est_tokens)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div className="glass-card" style={{ padding: '12px 14px', minWidth: 0, display: 'flex', flexDirection: 'column' }}>
            <div className="row-between" style={{ marginBottom: 6, gap: 8, flexWrap: 'wrap', rowGap: 2 }}>
              <div className="row gap-6">
                <FolderOpen size={13} className="t-accent" />
                <span style={{ fontWeight: 700, fontSize: '0.9rem', whiteSpace: 'nowrap' }}>工具结果落盘文件</span>
              </div>
              <span className="tiny t-muted">{agent?.tool_result_files.length ?? 0} 个</span>
            </div>
            {(agent?.tool_result_files ?? []).length === 0 ? (
              <div
                style={{
                  flex: 1,
                  minHeight: 88,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 3,
                  borderRadius: 10,
                  border: '1px dashed rgb(var(--ink-rgb) / 0.11)',
                  background: 'rgb(var(--ink-rgb) / 0.018)',
                  padding: '10px 8px',
                  textAlign: 'center',
                }}
              >
                <span
                  style={{
                    width: 28,
                    height: 28,
                    borderRadius: 9,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    background: 'rgb(var(--accent-rgb) / 0.1)',
                    color: 'rgb(var(--accent-rgb))',
                    marginBottom: 2,
                  }}
                >
                  <FolderOpen size={14} />
                </span>
                <span style={{ fontSize: '0.88rem', fontWeight: 600 }} className="t-muted">暂无落盘文件</span>
                <span className="tiny t-muted">工具结果过大时会自动保存到这里</span>
              </div>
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
                      <td className="mono t-muted" style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>{fmtBytes(f.bytes)}</td>
                      <td className="mono" style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>{compactTok(f.est_tokens)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div className="glass-card" style={{ padding: '12px 14px', minWidth: 0 }}>
            <div className="row-between" style={{ marginBottom: 6, gap: 8, flexWrap: 'wrap', rowGap: 2 }}>
              <div className="row gap-6">
                <Bot size={13} className="t-accent" />
                <span style={{ fontWeight: 700, fontSize: '0.9rem', whiteSpace: 'nowrap' }}>子智能体</span>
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

      {/* 近 30 天用量概览（紧凑） + 会话消耗 Top：等宽两栏，1280 下右侧表格也能整表显示 */}
      <div className="ov-split ov-split--even">
        <div className="glass-card" style={{ padding: '12px 14px 8px', display: 'flex', flexDirection: 'column', minWidth: 0 }}>
          <div className="row-between" style={{ marginBottom: 4, gap: 8, flexWrap: 'wrap', rowGap: 2 }}>
            <div className="row gap-6">
              <ChartColumn size={14} className="t-accent" />
              <span style={{ fontWeight: 700, fontSize: '1.06rem', whiteSpace: 'nowrap' }}>近 30 天用量</span>
            </div>
            <span className="tiny t-muted">活跃 {trend.totals.active_days} 天 · {fmtInt(trend.totals.turns)} 轮</span>
          </div>
          <div style={{ position: 'relative', flex: 1, minHeight: 190 }}>
            <BarChart data={ovBars.data} series={ovBars.series} fill formatValue={ovBars.formatValue} unit={ovBars.unit} />
          </div>
        </div>
        <div className="glass-card" style={{ padding: '12px 14px', minWidth: 0 }}>
          <div className="row-between" style={{ marginBottom: 6, gap: 8 }}>
            <div className="row gap-6">
              <Sparkles size={14} className="t-accent" />
              <span style={{ fontWeight: 700, fontSize: '1.06rem', whiteSpace: 'nowrap' }}>会话消耗 Top</span>
            </div>
            <span className="tiny t-muted">近 30 天</span>
          </div>
          {trend.top_sessions.length === 0 ? (
            <div className="tiny t-muted" style={{ padding: '12px 0' }}>暂无会话消耗数据</div>
          ) : (
            <div className="tbl-wrap">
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
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/* ========================================================================== */
/* 会话与子智能体                                                               */
/* ========================================================================== */

function SessionsView({ snapshot, selectedId, onCompare }: { snapshot: SnapshotPayload; selectedId: string | null; onCompare?: () => void }) {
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
    <div className="dash-view" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="glass-card" style={{ padding: '12px 14px', minWidth: 0 }}>
        <div className="row-between" style={{ marginBottom: 8, gap: 8, flexWrap: 'wrap', rowGap: 4 }}>
          <div className="row gap-6">
            <ListTree size={14} className="t-accent" />
            <span style={{ fontWeight: 700, fontSize: '1.06rem', whiteSpace: 'nowrap' }}>会话列表</span>
            <span className="chip" style={{ height: 20, fontSize: '0.78rem', flex: 'none' }}>{snapshot.sessions.length} 个</span>
          </div>
          {onCompare && (
            <button type="button" className="btn" style={{ height: 28, fontSize: '0.82rem', padding: '0 9px' }} onClick={onCompare} title="并排对比两个会话的成本 / 上下文 / 工具">
              <Swords size={12} /> 双会话对比
            </button>
          )}
        </div>
        <div className="tbl-wrap">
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
                  <td style={{ minWidth: 140 }}>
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
      </div>

      {sel && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0 }}>
          {/* 选中会话概要（全宽：6 列统计一行 + 上下文环 + 操作；窄容器折成 3 列） */}
          <div className="glass-card" style={{ padding: '13px 14px', display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0 }}>
            <div className="row-between gap-8" style={{ flexWrap: 'wrap', rowGap: 4 }}>
              <div className="row gap-6" style={{ minWidth: 0 }}>
                <Bot size={14} className="t-accent" style={{ flex: 'none' }} />
                <span className="truncate" style={{ fontWeight: 700, fontSize: '1.06rem' }} title={sel.title || sel.session}>
                  {sessionLabel(sel)}
                </span>
                <span className="chip chip-accent" style={{ height: 18, flex: 'none' }}>当前选中</span>
              </div>
              <span className="mono tiny t-muted" style={{ whiteSpace: 'nowrap', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '100%' }}>{sel.session} · agent {sel.agent}</span>
            </div>
            <div className="sess-kpi-grid">
              {[
                ['花费', money(sel.cost_cny, snapshot.pricing)],
                ['轮次', String(sel.turns)],
                ['工具调用', String(sel.tool_calls)],
                ['输出 tok', compactTok(sel.out_tokens)],
                ['计费输入', compactTok(sel.billed_input_tokens)],
                ['模型', sel.model || '—'],
              ].map(([k, v]) => (
                <div key={k} className="glass-inset" style={{ padding: '7px 10px', minWidth: 0 }}>
                  <div className="tiny t-muted">{k}</div>
                  <div className="mono truncate" style={{ fontWeight: 700, fontSize: '0.9rem', marginTop: 1 }} title={v}>{v}</div>
                </div>
              ))}
            </div>
            <div className="row gap-8" style={{ whiteSpace: 'nowrap', flexWrap: 'wrap' }}>
              <Ring value={(sel.context_pct ?? 0) / 100} size={40} strokeWidth={5} color={sel.context_pct !== null && sel.context_pct >= 75 ? 'rgb(var(--coral-rgb))' : sel.context_pct !== null && sel.context_pct >= 50 ? 'rgb(var(--amber-rgb))' : 'rgb(var(--jade-rgb))'}>
                <span className="mono" style={{ fontSize: '0.8rem' }}>{sel.context_pct !== null ? pct(sel.context_pct, 0) : '—'}</span>
              </Ring>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 600, fontSize: '0.9rem' }}>上下文占用</div>
                <div className="tiny t-muted" style={{ marginTop: 1 }}>
                  {sel.last_active ? `最近活跃 ${sel.last_active}` : relTime(sel.last_active_ts)}
                </div>
              </div>
              <span className="grow" />
              <button type="button" className="btn" style={{ height: 28, fontSize: '0.82rem', flex: 'none' }} onClick={() => setDashView('anomalies')}>
                <Stethoscope size={12} /> 上下文体检
              </button>
              <button
                type="button"
                className={'btn ' + (pinned === sel.session ? '' : 'btn-primary')}
                style={{ height: 28, fontSize: '0.82rem', flex: 'none' }}
                onClick={() => void updateSettings({ pinned_session: pinned === sel.session ? null : sel.session })}
              >
                {pinned === sel.session ? <PinOff size={12} /> : <Pin size={12} />}
                {pinned === sel.session ? '取消固定（恢复自动跟随）' : '固定为当前会话'}
              </button>
              <button type="button" className="btn" style={{ height: 28, fontSize: '0.82rem', flex: 'none' }} onClick={() => setDashView('overview')}>
                查看总览 <ChevronRight size={12} />
              </button>
            </div>
          </div>

          {/* 子智能体分组（全宽 7 列宽表，列间距 12px） */}
          <div className="glass-card" style={{ padding: '13px 14px', minWidth: 0 }}>
            <div className="row-between" style={{ marginBottom: 8, gap: 10, flexWrap: 'wrap', rowGap: 4 }}>
              <div className="row gap-6" style={{ whiteSpace: 'nowrap', minWidth: 0, flexWrap: 'wrap', rowGap: 4 }}>
                <Sparkles size={14} className="t-accent" style={{ flex: 'none' }} />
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
              <div className="tbl-wrap">
                <table className="tbl" style={{ fontSize: '0.88rem', whiteSpace: 'nowrap' }}>
                  <thead>
                    <tr>
                      <th style={{ width: '26%' }}>智能体 / 角色</th>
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
                                <span className="mono tiny t-muted truncate" style={{ maxWidth: 180 }} title={a.agent_id}>
                                  {a.agent_id}
                                </span>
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
  // 搜索状态统一托管到 Zustand store：命令面板（Ctrl+K）点击历史命中后写入同一份 query/scope/results，跳转过来即可直接看到结果
  const q = usePowertoolsStore((s) => s.searchQuery);
  const setQ = usePowertoolsStore((s) => s.setSearchQuery);
  const scope = usePowertoolsStore((s) => s.searchScope);
  const setScope = usePowertoolsStore((s) => s.setSearchScope);
  const results = usePowertoolsStore((s) => s.searchResults);
  const searching = usePowertoolsStore((s) => s.searching);
  const runSearch = usePowertoolsStore((s) => s.runSearch);
  const clearSearch = usePowertoolsStore((s) => s.clearSearch);
  const [opts, setOpts] = useState<MdExportOptions>({ include_tools: true, fold_tool_output: true, include_stats: true });
  const [reportRange, setReportRange] = useState<RangeKey>('7d');

  // 从导航直接进入且没有待执行查询时，默认全局范围（与旧版一致）
  useEffect(() => {
    if (!usePowertoolsStore.getState().searchQuery.trim()) setScope('global');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const run = () => {
    if (!q.trim()) return;
    void runSearch();
  };

  const quick = ['标定', '拟合', 'error', '压缩', '死循环', '预算'];
  const session = snapshot.session;

  return (
    <div className="dash-view" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="glass-card" style={{ padding: '13px 14px' }}>
        <div className="row gap-6" style={{ marginBottom: 8, flexWrap: 'wrap', rowGap: 2 }}>
          <Search size={14} className="t-accent" />
          <span style={{ fontWeight: 700, fontSize: '1.06rem' }}>历史全文搜索</span>
          <span className="tiny t-muted">SQLite FTS5 trigram 索引 · 支持中英文子串与多关键词 AND</span>
        </div>
        <div className="row gap-6" style={{ flexWrap: 'wrap', rowGap: 6 }}>
          <div style={{ position: 'relative', flex: 1, display: 'flex', alignItems: 'center' }}>
            <Search size={14} style={{ position: 'absolute', left: 10, color: 'rgb(var(--muted-rgb))', pointerEvents: 'none' }} />
            <input
              className="input"
              style={{ paddingLeft: 30, height: 34, fontSize: '0.86rem' }}
              placeholder="搜索对话内容 / 工具调用 / 报错…（Enter 搜索）"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') run();
              }}
              aria-label="全文搜索"
            />
            {q && (
              <button type="button" className="icon-btn icon-btn--sm" style={{ position: 'absolute', right: 4 }} onClick={() => { clearSearch(); }} aria-label="清空">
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
          <button type="button" className="btn btn-primary" style={{ height: 34, padding: '0 14px' }} onClick={() => run()} disabled={searching || !q.trim()}>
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
            <button type="button" className="btn btn-ghost" style={{ height: 22, fontSize: '0.84rem' }} onClick={() => usePowertoolsStore.setState({ searchResults: null })}>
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

      <div className="ov-split ov-split--even">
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
  const [kindFilter, setKindFilter] = useState<'all' | 'loop_suspect' | 'tool_error' | 'compact_drop' | 'empty_reply'>('all');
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
  const shown = kindFilter === 'all' ? anomalies : anomalies.filter((a) => a.kind === kindFilter);
  const STAT_CARDS: { key: 'loop_suspect' | 'tool_error' | 'compact_drop' | 'empty_reply'; label: string; count: number; tone: string }[] = [
    { key: 'loop_suspect', label: '死循环嫌疑', count: loops.length, tone: 'coral' },
    { key: 'tool_error', label: '工具报错', count: errors.length, tone: 'coral' },
    { key: 'compact_drop', label: '上下文压缩', count: compacts.length, tone: 'amber' },
    { key: 'empty_reply', label: '空回复', count: empty.length, tone: 'muted' },
  ];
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
    <div className="dash-view">
    <div className="anom-layout">
      {/* 左：异常中心 */}
      <div className="anom-left">
        <div className="glass-card" style={{ padding: '13px 14px', flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          <div className="row-between gap-8" style={{ marginBottom: 10 }}>
            <div className="row gap-6" style={{ minWidth: 0 }}>
              <ShieldCheck size={14} className="t-accent" />
              <span style={{ fontWeight: 700, fontSize: '1.06rem' }}>异常中心</span>
              <span className="chip chip-coral" style={{ height: 20, fontSize: '0.8rem' }}>
                {kindFilter === 'all' ? `${anomalies.length} 条` : `${shown.length} / ${anomalies.length} 条`}
              </span>
            </div>
            {kindFilter !== 'all' ? (
              <button type="button" className="btn" style={{ height: 24, fontSize: '0.82rem', padding: '0 8px' }} onClick={() => setKindFilter('all')}>
                清除筛选
              </button>
            ) : (
              <span className="tiny t-muted" style={{ flex: 'none' }}>点击卡片筛选</span>
            )}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 8, marginBottom: 10 }}>
            {STAT_CARDS.map((st) => (
              <button
                key={st.key}
                type="button"
                className="glass-inset anom-card-btn"
                data-active={kindFilter === st.key}
                style={{ padding: '8px 10px' }}
                onClick={() => setKindFilter((prev) => (prev === st.key ? 'all' : st.key))}
                aria-pressed={kindFilter === st.key}
                title={`只看${st.label}`}
              >
                <div className="mono" style={{ fontSize: '1.2rem', fontWeight: 700, color: `rgb(var(--${st.tone}-rgb))` }}>{st.count}</div>
                <div className="tiny t-muted">{st.label}</div>
              </button>
            ))}
          </div>
          {anomalies.length === 0 ? (
            <div className="row gap-6" style={{ padding: '20px 0', justifyContent: 'center', color: 'rgb(var(--jade-rgb))' }}>
              <CircleCheck size={15} /> 当前没有检测到异常事件
            </div>
          ) : shown.length === 0 ? (
            <div className="tiny t-muted" style={{ padding: '22px 0', textAlign: 'center' }}>
              当前筛选下没有事件
            </div>
          ) : (
            <div className="anom-scroll">
              {shown.map((a) => {
                const tone = kindTone[a.kind] ?? 'amber';
                return (
                  <div
                    key={a.id}
                    className="anom-item"
                    data-severity={a.severity}
                    style={{ display: 'block', padding: '8px 10px', borderLeft: `3px solid rgb(var(--${tone}-rgb))` }}
                    title={`${a.summary}\n会话 ${a.session_id} · ${a.agent_id} · ${a.severity === 'alert' ? '告警' : '提醒'}`}
                  >
                    <div className="row-between gap-8">
                      <div className="row gap-6" style={{ minWidth: 0 }}>
                        <span className={`chip chip-${tone === 'muted' ? '' : tone}`} style={{ height: 20, fontSize: '0.76rem', flex: 'none' }}>
                          {anomalyLabel(a.kind)}
                        </span>
                        <span className="mono tiny t-muted" style={{ flex: 'none' }}>#{a.turn_seq}</span>
                        <span className="truncate" style={{ fontWeight: 600, fontSize: '0.92rem' }}>{a.summary}</span>
                      </div>
                      <span className="mono tiny t-muted" style={{ flex: 'none' }}>{fmtDateTime(a.ts)}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* 右：上下文体检 */}
      <div className="glass-card anom-audit" style={{ padding: '13px 14px', minWidth: 0, minHeight: 0, overflowY: 'auto' }}>
        <div className="row-between">
          <div className="row gap-6">
            <Stethoscope size={14} className="t-accent" />
            <span style={{ fontWeight: 700, fontSize: '1.06rem' }}>上下文体检</span>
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
  const [range, setRange] = useState<BarRange>('30d');
  const [metric, setMetric] = useState<BarMetric>('tokens');
  const [zoom, setZoom] = useState(false);
  const [openCompact, setOpenCompact] = useState<string | null>(null);
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const zoomTriggerRef = useRef<HTMLButtonElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const dialogCloseRef = useRef<HTMLButtonElement | null>(null);
  // 数据刷新/跨天/窗口滑动后，所选日期若已不存在则自动清除
  useEffect(() => {
    if (selectedDay && !trend.heatmap.some((c) => c.day === selectedDay)) setSelectedDay(null);
  }, [selectedDay, trend.heatmap]);
  const bars = useMemo(() => buildTrendBars(trend, { range, metric, rate }), [trend, range, metric, rate]);
  const daySessions = trend.day_sessions ?? [];
  const filteredDay = useMemo(() => (selectedDay ? daySessions.filter((d) => d.day === selectedDay) : []), [daySessions, selectedDay]);
  const rankRows = selectedDay
    ? filteredDay.map((d) => ({ session: d.session, title: d.title ?? null, turns: d.turns, in_tok: d.in_tok, out_tok: d.out_tok, cost_cny: d.cost_cny ?? 0 }))
    : trend.top_sessions;
  const maxTop = Math.max(...rankRows.map((s) => s.cost_cny), 1e-9);
  // 全屏放大检视：Esc 关闭 + 焦点圈定在弹层内 + 打开时锁定背景滚动，关闭后焦点归还触发按钮
  useEffect(() => {
    if (!zoom) return;
    const main = document.querySelector('main.scroll-y') as HTMLElement | null;
    const prevOverflow = main ? main.style.overflow : '';
    if (main) main.style.overflow = 'hidden';
    const focusTimer = window.setTimeout(() => dialogCloseRef.current?.focus(), 0);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setZoom(false);
        return;
      }
      if (e.key !== 'Tab') return;
      const root = dialogRef.current;
      if (!root) return;
      const focusables = Array.from(
        root.querySelectorAll<HTMLElement>('button:not([disabled]), [href], input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])')
      ).filter((el) => el.offsetParent !== null);
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (e.shiftKey) {
        if (active === first || !root.contains(active)) {
          e.preventDefault();
          last.focus();
        }
      } else if (active === last || !root.contains(active)) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener('keydown', onKey);
      if (main) main.style.overflow = prevOverflow;
      zoomTriggerRef.current?.focus();
    };
  }, [zoom]);
  const ctx = snapshot.session?.context;
  const ctxPct = ctx?.pct ?? null;
  const RANGES: BarRange[] = ['24h', '7d', '14d', '30d'];
  const METRICS: { key: BarMetric; label: string }[] = [
    { key: 'tokens', label: 'Token 堆叠' },
    { key: 'points', label: '消耗点数' },
    { key: 'models', label: '模型占比' },
  ];

  const metricSeg = (
    <div className="seg">
      {METRICS.map((m) => (
        <button key={m.key} type="button" data-active={metric === m.key} onClick={() => setMetric(m.key)}>
          {m.label}
        </button>
      ))}
    </div>
  );
  const rangeSeg = (
    <div className="seg">
      {RANGES.map((r) => (
        <button key={r} type="button" data-active={range === r} onClick={() => setRange(r)}>
          {RANGE_LABELS[r]}
        </button>
      ))}
    </div>
  );
  const legendRow = (
    <div className="row gap-8 tiny t-muted" style={{ flexWrap: 'wrap', marginBottom: 6 }}>
      {bars.series.map((s) => {
        const share = bars.shares.find((x) => x.key === s.key);
        return (
          <span key={s.key} className="row gap-4">
            <i style={{ width: 8, height: 8, borderRadius: 2, background: s.color, display: 'inline-block' }} />
            {metric === 'models' ? shortModel(s.name) : s.name}
            {share && <span className="mono"> {share.share.toFixed(1)}%</span>}
          </span>
        );
      })}
      {metric !== 'models' && <span style={{ marginLeft: 'auto' }}>柱上悬停看明细</span>}
    </div>
  );
  const totalsRow = (
    <div className="row-between tiny t-muted" style={{ marginTop: 6, gap: 8, flexWrap: 'wrap' }}>
      <span>
        合计 <b className="mono t-sec">{bars.totals.turns}</b> 轮 · 输入 {compactTok(bars.totals.inTok)} · 输出 {compactTok(bars.totals.outTok)} tok
      </span>
      <span className="mono">消耗 {fmtPoints(bars.totals.points)} 点</span>
    </div>
  );

  return (
    <div className="dash-view" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="ov-kpi">
        <Kpi icon={<Activity size={15} />} label="近 30 天轮次" value={fmtInt(trend.totals.turns)} sub={`活跃 ${trend.totals.active_days} 天`} />
        <Kpi icon={<ArrowDownRight size={15} />} label="近 30 天输入 tok" value={compactTok(trend.totals.in_tok)} tone="jade" sub={`今日 ${compactTok(cost.today_in)}`} />
        <Kpi icon={<TrendingUp size={15} />} label="近 30 天输出 tok" value={compactTok(trend.totals.out_tok)} tone="amber" sub={`今日 ${compactTok(cost.today_out)}`} />
        <Kpi icon={<Flame size={15} />} label="当前模型倍率" value={fmtMultiplier(snapshot.multiplier)} tone="accent" sub={`${modelShort(snapshot)} · ${snapshot.cost.billing_mode} 模式`} />
      </div>

      <div className="glass-card" style={{ padding: '13px 14px 10px', minWidth: 0 }}>
        <div className="row-between" style={{ marginBottom: 8, gap: 10, flexWrap: 'wrap' }}>
          <div className="row gap-8" style={{ flexWrap: 'wrap' }}>
            <span className="row gap-6">
              <ChartColumn size={14} className="t-accent" />
              <span style={{ fontWeight: 700, fontSize: '1.06rem', whiteSpace: 'nowrap' }}>用量趋势</span>
            </span>
            {metricSeg}
            {rangeSeg}
          </div>
          <button ref={zoomTriggerRef} type="button" className="icon-btn" onClick={() => setZoom(true)} title="全屏放大检视" aria-label="全屏放大检视">
            <Maximize2 size={15} />
          </button>
        </div>
        {legendRow}
        <BarChart data={bars.data} series={bars.series} height={300} formatValue={bars.formatValue} unit={bars.unit} ariaLabel="用量趋势堆叠柱状图" />
        {totalsRow}
      </div>

      {/* 热力图与压缩事件并排：两侧等高自适应，右栏内容撑满不留空白 */}
      <div className="trends-mid">
        <div className="glass-card" style={{ padding: '13px 16px 12px', minWidth: 0, display: 'flex', flexDirection: 'column' }}>
          <div className="row-between" style={{ marginBottom: 10, gap: 8, flexWrap: 'wrap' }}>
            <div className="row gap-8">
              <span className="row gap-6">
                <Layers size={15} className="t-accent" />
                <span style={{ fontWeight: 700, fontSize: '1.06rem' }}>12 周活力图</span>
              </span>
              <span className="chip chip-jade" style={{ height: 20, fontSize: '0.78rem' }}>活跃 {trend.totals.active_days} 天</span>
            </div>
            <span className="tiny t-muted">{selectedDay ? `已筛选 ${selectedDay}` : `${fmtInt(trend.totals.turns)} 轮`}</span>
          </div>
          <Heatmap cells={trend.heatmap} gap={4} rate={rate} selectedDay={selectedDay} onSelectDay={setSelectedDay} />
          {selectedDay && (
            <div className="glass-inset" style={{ marginTop: 10, padding: '9px 11px', display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div className="row-between gap-8">
                <span style={{ fontWeight: 700, fontSize: '0.9rem' }}>
                  {selectedDay} · 当日会话
                  <span className="t-muted" style={{ fontWeight: 400 }}> {filteredDay.length} 个 / {filteredDay.reduce((a, b) => a + b.turns, 0)} 轮</span>
                </span>
                <button type="button" className="chip" style={{ cursor: 'pointer', border: 'none' }} onClick={() => setSelectedDay(null)}>
                  清除筛选 ✕
                </button>
              </div>
              {filteredDay.length === 0 ? (
                <div className="tiny t-muted">当日无会话记录（更早的日期未在本地聚合范围内）</div>
              ) : (
                filteredDay.slice(0, 4).map((d) => (
                  <div key={d.session} className="row-between gap-8 tiny">
                    <span className="truncate" style={{ fontWeight: 600 }} title={d.title ?? d.session}>
                      {sessionLabel(d)}
                    </span>
                    <span className="mono t-muted" style={{ flex: 'none' }}>
                      {d.turns} 轮 · {compactTok(d.in_tok + d.out_tok)} tok · <b className="t-sec">{fmtPoints(pointsOf(d.cost_cny ?? 0, rate))} 点</b>
                    </span>
                  </div>
                ))
              )}
            </div>
          )}
        </div>

        <div className="glass-card" style={{ padding: '13px 14px', minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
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
            <div className="compact-scroll" style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
              {trend.compact_events.map((e) => {
                const key = `${e.id}-${e.ts}`;
                const opened = openCompact === key;
                const diff = e.diff;
                return (
                  <div key={key} className="glass-inset" style={{ padding: '0', overflow: 'hidden' }}>
                    <button
                      type="button"
                      className="row-between gap-8"
                      style={{ width: '100%', padding: '9px 11px', border: 'none', background: 'transparent', color: 'inherit', cursor: diff ? 'pointer' : 'default', textAlign: 'left', flexWrap: 'nowrap' }}
                      onClick={() => diff && setOpenCompact(opened ? null : key)}
                      aria-expanded={diff ? opened : undefined}
                      title={diff ? '点击查看压缩前后 Diff 摘要' : undefined}
                    >
                      <span className="mono tiny t-muted">{fmtDateTime(e.ts)}</span>
                      <span className="mono" style={{ fontSize: '0.86rem', flex: 'none', whiteSpace: 'nowrap' }}>
                        {compactTok(e.from_tokens)} <span className="t-muted">→</span> <b>{compactTok(e.to_tokens)}</b>
                        <span className="t-coral" style={{ marginLeft: 8 }}>丢弃 {compactTok(e.drop_tokens)}</span>
                        {diff && <ChevronRight size={12} style={{ marginLeft: 6, verticalAlign: -1, display: 'inline-block', transform: opened ? 'rotate(90deg)' : undefined, transition: 'transform .15s ease' }} />}
                      </span>
                    </button>
                    {diff && opened && (
                      <div style={{ borderTop: '1px solid rgb(var(--ink-rgb) / 0.07)', padding: '9px 11px', display: 'flex', flexDirection: 'column', gap: 7 }}>
                        <div className="tiny" style={{ fontWeight: 600 }}>{diff.note || '压缩前后 Diff 摘要'}</div>
                        {diff.dropped_items.length > 0 && (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                            <div className="tiny t-muted">被裁掉的大上下文条目</div>
                            {diff.dropped_items.map((it, idx) => (
                              <div key={`${it.label}-${idx}`} className="row-between gap-8 tiny" title={it.preview}>
                                <span className="truncate">{it.label}</span>
                                <span className="mono" style={{ flex: 'none' }}>{compactTok(it.tokens)}</span>
                              </div>
                            ))}
                          </div>
                        )}
                        {diff.dropped_tool_files.length > 0 && (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                            <div className="tiny t-muted">tool-results 大文件</div>
                            {diff.dropped_tool_files.map((it, idx) => (
                              <div key={`${it.label}-${idx}`} className="row-between gap-8 tiny" title={it.preview}>
                                <span className="truncate">{it.preview || it.label}</span>
                                <span className="mono" style={{ flex: 'none' }}>{compactTok(it.tokens)}</span>
                              </div>
                            ))}
                          </div>
                        )}
                        {diff.dropped_items.length === 0 && diff.dropped_tool_files.length === 0 && (
                          <div className="tiny t-muted">该次压缩未保留可展开的条目快照（旧版本记录或压缩时无大条目）。</div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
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
                      <span>本月已消耗 {fmtPoints(monthPts)} / {fmtPoints(planQuota, 0)} 点</span>
                      <span> · 剩余 {fmtPoints(planRemain)} 点</span>
                      <span> · 每月 1 日重置</span>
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
            {selectedDay && (
              <button type="button" className="chip chip-coral" style={{ cursor: 'pointer', border: 'none' }} onClick={() => setSelectedDay(null)} title="清除热力图日期筛选">
                筛选：{selectedDay} ✕
              </button>
            )}
          </div>
          <span className="tiny t-muted">
            {selectedDay ? `${selectedDay} · 当日 ${rankRows.length} 个会话` : `近 30 天 · 共 ${trend.top_sessions.length} 个会话`}
          </span>
        </div>
        {rankRows.length === 0 ? (
          <div className="tiny t-muted" style={{ padding: '14px 0', textAlign: 'center' }}>
            {selectedDay ? `${selectedDay} 暂无会话记录（更早日期未在本地聚合范围内）` : '暂无会话消耗数据'}
          </div>
        ) : (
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
            {rankRows.map((s, i) => (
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
        )}
      </div>

      <ModelCompareCard
        compare={snapshot.compare}
        pricing={pricing}
        wide
        inTok={cost.today_in}
        outTok={cost.today_out}
        projects={snapshot.project_ledger}
        sessions={snapshot.sessions}
        activeSession={snapshot.active.session}
      />

      {/* 全屏放大检视弹层：92vw × 88vh，图表按容器真实像素重绘；portal 到 body，避免被 .dash-view 容器包含块限制 */}
      {zoom && createPortal(
        <div
          className="chart-modal"
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-label="用量趋势全屏放大检视"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setZoom(false);
          }}
        >
          <div className="glass-card chart-modal__panel">
            <div className="row-between" style={{ marginBottom: 8, gap: 10, flexWrap: 'wrap' }}>
              <div className="row gap-8" style={{ flexWrap: 'wrap' }}>
                <span className="row gap-6">
                  <ChartColumn size={16} className="t-accent" />
                  <span style={{ fontWeight: 700, fontSize: '1.15rem', whiteSpace: 'nowrap' }}>用量趋势 · 全屏检视</span>
                </span>
                {metricSeg}
                {rangeSeg}
              </div>
              <button ref={dialogCloseRef} type="button" className="icon-btn" onClick={() => setZoom(false)} title="关闭（Esc）" aria-label="关闭全屏检视">
                <X size={16} />
              </button>
            </div>
            {legendRow}
            <div style={{ position: 'relative', flex: 1, minHeight: 0 }}>
              <BarChart fill data={bars.data} series={bars.series} formatValue={bars.formatValue} unit={bars.unit} ariaLabel="用量趋势全屏柱状图" />
            </div>
            {totalsRow}
          </div>
        </div>,
        document.body
      )}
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
  // agent 详情带上所属会话 id：切换会话后旧会话数据立即失效（不等新请求返回，避免旧图/旧步数闪现）
  const [agentEntry, setAgentEntry] = useState<{ sid: string; info: AgentInfo } | null>(null);
  const [agentLoading, setAgentLoading] = useState(false);
  const agent = agentEntry && agentEntry.sid === dashboardSessionIdOf({ snapshot, dashSession }) ? agentEntry.info : null;
  const mainRef = useRef<HTMLElement | null>(null);
  // 切换看板视图时回到顶部，避免长页面的旧滚动位置带到新页面
  useEffect(() => {
    mainRef.current?.scrollTo({ top: 0 });
  }, [dashView]);

  const selectedId = dashboardSessionIdOf({ snapshot, dashSession });
  const pet = derivePetState(snapshot);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('dounai.dashboard.sidebarCollapsed') === '1';
    } catch {
      return false;
    }
  });
  const toggleSidebar = () =>
    setSidebarCollapsed((v) => {
      const next = !v;
      try {
        localStorage.setItem('dounai.dashboard.sidebarCollapsed', next ? '1' : '0');
      } catch {
        /* ignore */
      }
      return next;
    });
  const [maximized, setMaximized] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [battleOpen, setBattleOpen] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  // Ctrl+K / ⌘K 打开命令面板
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => {
    if (!isTauri) return;
    let alive = true;
    const win = getCurrentWindow();
    const sync = () => {
      win
        .isMaximized()
        .then((m) => {
          if (!alive) return;
          setMaximized(m);
          // 最大化时把玻璃壳圆角置 0（Rust 侧同步清除 SetWindowRgn），避免四角透出桌面
          document.documentElement.classList.toggle('win-maximized', m);
        })
        .catch(() => {});
    };
    sync();
    const un = win.onResized(sync);
    return () => {
      alive = false;
      void un.then((f) => f());
    };
  }, []);
  const toggleMaximize = async () => {
    if (!isTauri) return;
    const win = getCurrentWindow();
    try {
      if (await win.isMaximized()) await win.unmaximize();
      else await win.maximize();
    } catch {
      /* ignore */
    }
  };
  const winAction = async (act: 'minimize' | 'close') => {
    if (!isTauri) return;
    try {
      const win = getCurrentWindow();
      if (act === 'minimize') await win.minimize();
      else await win.close();
    } catch {
      /* ignore */
    }
  };

  useEffect(() => {
    let alive = true;
    if (!selectedId) {
      setAgentEntry(null);
      setAgentLoading(false);
      return;
    }
    setAgentLoading(true);
    getAgentDetail(selectedId)
      .then((info) => {
        if (alive) setAgentEntry(info && info.session === selectedId ? { sid: selectedId, info } : null);
      })
      .catch(() => {
        if (alive) setAgentEntry((prev) => (prev && prev.sid === selectedId ? null : prev));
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
        <div className="glass-shell" style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 10, borderRadius: maximized ? 0 : 20 }}>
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
      <div className="glass-shell" style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', borderRadius: maximized ? 0 : 20 }}>
        {/* 顶栏：侧栏折叠键 + 会话选择器 + 刷新/主题/悬浮面板 + 最小化/最大化还原/关闭到托盘 */}
        <header
          className="row gap-8"
          style={{ height: 54, padding: '0 12px 0 10px', flex: 'none', borderBottom: '1px solid rgb(var(--ink-rgb) / 0.07)' }}
          data-tauri-drag-region
        >
          <button
            type="button"
            className="icon-btn"
            style={{ flex: 'none', width: 32, height: 32 }}
            onClick={toggleSidebar}
            title={sidebarCollapsed ? '展开侧栏' : '折叠侧栏'}
            aria-label={sidebarCollapsed ? '展开侧栏' : '折叠侧栏'}
          >
            {sidebarCollapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
          </button>
          <div className="row gap-7" style={{ flex: 'none' }}>
            <PetAvatar mood={pet.mood} eyes={pet.mood === 'sleep' ? 'closed' : 'open'} size={26} />
            <span style={{ fontWeight: 700, fontSize: '1.06rem', letterSpacing: '-0.01em', whiteSpace: 'nowrap' }}>dounai Powertools</span>
          </div>

          {/* 会话选择器 */}
          <div className="row gap-6" style={{ marginLeft: 8, minWidth: 0 }}>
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

          <div className="row gap-5" style={{ flex: 'none' }}>
            <button type="button" className="icon-btn" style={{ width: 32, height: 32 }} onClick={() => void refresh()} title="刷新（重新读取本机会话）" aria-label="刷新">
              <RefreshCw size={15} />
            </button>
            <button type="button" className="icon-btn" style={{ width: 32, height: 32 }} onClick={() => setPaletteOpen(true)} title="命令面板（Ctrl+K）" aria-label="打开命令面板">
              <Search size={15} />
            </button>
            <button type="button" className="btn" style={{ height: 30, fontSize: '0.84rem', padding: '0 9px' }} onClick={() => setBattleOpen(true)} title="生成 / 复制今日豆包工作战报卡">
              <Sparkles size={13} /> 战报
            </button>
            <button
              type="button"
              className="icon-btn"
              style={{ width: 32, height: 32 }}
              onClick={() => void updateSettings({ theme: nextTheme })}
              title={`切换主题（当前：${themeLabel[snapshot.settings.theme] || snapshot.settings.theme}，点击切换到${themeLabel[nextTheme]}）`}
              aria-label="切换主题"
            >
              <Palette size={15} />
            </button>
            <button type="button" className="btn btn-primary" style={{ height: 30, fontSize: '0.84rem', padding: '0 10px' }} onClick={() => void setWindowMode('panel')} title="打开 480×740 悬浮面板">
              <ExternalLink size={13} /> 面板
            </button>
            {isTauri && (
              <>
                <span style={{ width: 1, height: 20, background: 'rgb(var(--ink-rgb) / 0.12)', margin: '0 3px' }} />
                <button
                  type="button"
                  className="icon-btn"
                  style={{ width: 32, height: 32 }}
                  onClick={() => void winAction('minimize')}
                  title="最小化到任务栏"
                  aria-label="最小化"
                >
                  <Minus size={15} />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  style={{ width: 32, height: 32 }}
                  onClick={() => void toggleMaximize()}
                  title={maximized ? '还原窗口' : '最大化'}
                  aria-label={maximized ? '还原窗口' : '最大化'}
                >
                  {maximized ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  style={{ width: 32, height: 32 }}
                  onClick={() => void winAction('close')}
                  title="关闭到系统托盘（后台继续监控）"
                  aria-label="关闭到系统托盘"
                >
                  <X size={15} />
                </button>
              </>
            )}
          </div>
        </header>

        <div style={{ display: 'flex', flex: 1, minHeight: 0 }}>
          {/* 左侧栏 */}
          <aside
            style={{
              width: sidebarCollapsed ? 64 : 264,
              transition: 'width 0.18s ease',
              flex: 'none',
              display: 'flex',
              flexDirection: 'column',
              borderRight: '1px solid rgb(var(--ink-rgb) / 0.07)',
              padding: sidebarCollapsed ? '10px 6px' : '10px 8px 10px',
              gap: 10,
              minHeight: 0,
              overflow: 'hidden',
            }}
          >
            {/* 导航 */}
            <nav style={{ display: 'flex', flexDirection: 'column', gap: 2, flex: 'none' }}>
              {NAV.map((n) => {
                const Icon = n.icon;
                const active = dashView === n.key;
                const badge = n.key === 'anomalies' ? snapshot.anomalies.length : n.key === 'sessions' ? snapshot.sessions.length : null;
                return (
                  <button
                    key={n.key}
                    type="button"
                    className="nav-item"
                    data-active={active}
                    onClick={() => setDashView(n.key)}
                    title={sidebarCollapsed ? `${n.label}${badge ? ` (${badge})` : ''}` : undefined}
                    style={sidebarCollapsed ? { justifyContent: 'center', padding: 0, gap: 0 } : undefined}
                  >
                    <Icon size={16} style={{ flex: 'none' }} />
                    {!sidebarCollapsed && (
                      <>
                        <span className="grow" style={{ textAlign: 'left' }}>{n.label}</span>
                        {badge !== null && badge > 0 && (
                          <span className="chip" style={{ height: 19, fontSize: '0.84rem', padding: '0 6px' }}>{badge}</span>
                        )}
                      </>
                    )}
                  </button>
                );
              })}
            </nav>

            {/* 会话列表（折叠侧栏时隐藏） */}
            {!sidebarCollapsed && (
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
            )}
            {sidebarCollapsed && <div className="grow" />}

            {/* 底部状态卡：桌宠状态 + 版本 / 本地·不上传 / 今日点数 */}
            <div
              className="glass-inset"
              style={
                sidebarCollapsed
                  ? { padding: '6px 0', display: 'flex', justifyContent: 'center', flex: 'none' }
                  : { padding: '7px 9px', display: 'flex', flexDirection: 'column', gap: 5, flex: 'none', minWidth: 0 }
              }
            >
              {sidebarCollapsed ? (
                <span title={`${pet.title} · dounai v${snapshot.version} · 本地·不上传`}>
                  <PetAvatar mood={pet.mood} eyes={pet.mood === 'sleep' ? 'closed' : 'open'} size={26} />
                </span>
              ) : (
                <>
                  <div className="row gap-6" style={{ minWidth: 0 }}>
                    <PetAvatar mood={pet.mood} eyes={pet.mood === 'sleep' ? 'closed' : 'open'} size={26} />
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div className="tiny truncate" style={{ fontWeight: 600 }} title={pet.title}>
                        {pet.title}
                      </div>
                      <div className="tiny t-muted truncate" title={`${cur?.model || snapshot.model || '—'} · 今日 ${fmtPoints(pointsOf(snapshot.cost.today_cny, ptsRate))} 点`}>
                        今日 {fmtPoints(pointsOf(snapshot.cost.today_cny, ptsRate))} 点 · {cur?.model || snapshot.model || '—'}
                      </div>
                    </div>
                  </div>
                  <div className="row gap-5 tiny t-muted" style={{ whiteSpace: 'nowrap' }}>
                    <span className="mono">v{snapshot.version}</span>
                    <span>·</span>
                    <span className="row gap-3" style={{ color: 'rgb(var(--jade-rgb))', fontWeight: 600 }}>
                      <i style={{ width: 5, height: 5, borderRadius: 3, background: 'rgb(var(--jade-rgb))', display: 'inline-block' }} /> 本地 · 不上传
                    </span>
                  </div>
                </>
              )}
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
                <OverviewView key={selectedId} snapshot={snapshot} agent={agent} />
              </>
            )}
            {dashView === 'sessions' && <SessionsView snapshot={snapshot} selectedId={selectedId} onCompare={() => setCompareOpen(true)} />}
            {dashView === 'projects' && <ProjectsView snapshot={snapshot} />}
            {dashView === 'search' && <SearchView snapshot={snapshot} />}
            {dashView === 'anomalies' && <AnomaliesView snapshot={snapshot} selectedId={selectedId} />}
            {dashView === 'trends' && <TrendsView snapshot={snapshot} />}
            {dashView === 'settings' && (
              <div style={{ width: '100%' }}>
                <div className="row gap-8" style={{ marginBottom: 10 }}>
                  <h2 style={{ margin: 0, fontSize: '1.22rem', fontWeight: 700, letterSpacing: '-0.01em' }}>价目与设置</h2>
                </div>
                <SettingsSearch snapshot={snapshot} wide />
              </div>
            )}
          </main>
        </div>
        <ToastHost />
      </div>
      {paletteOpen && (
        <CommandPalette
          snapshot={snapshot}
          onClose={() => setPaletteOpen(false)}
          onOpenBattle={() => setBattleOpen(true)}
          onOpenCompare={() => setCompareOpen(true)}
        />
      )}
      {battleOpen && <BattleReportModal snapshot={snapshot} onClose={() => setBattleOpen(false)} />}
      {compareOpen && <CompareSessionsModal snapshot={snapshot} selectedId={selectedId} onClose={() => setCompareOpen(false)} />}
    </div>
  );
}