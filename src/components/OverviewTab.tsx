import { AlertTriangle, ArrowDownRight, ChevronRight, Flame, Gauge, Timer, Wrench } from 'lucide-react';
import type { SnapshotPayload } from '../types';
import { compactTok, fmtInt, fmtPoints, money, pct, pointsOf } from '../lib/format';
import { Sparkline } from './common';
import { ContextBreakdownCard } from './ContextBreakdownCard';
import { SubagentStrip } from './SubagentStrip';
import { BudgetGuard } from './BudgetGuard';
import { usePowertoolsStore } from '../store/usePowertoolsStore';
import { setWindowMode } from '../lib/api';

/** 面板 · 概览页：双栏 Bento 主卡 + 4 段拆解 + 子智能体 + 工具 Top + 预算守卫 */
export function OverviewTab({ snapshot }: { snapshot: SnapshotPayload }) {
  const { cost, session, speed, burn, pricing, settings, anomalies, context_audit } = snapshot;
  const setDashView = usePowertoolsStore((s) => s.setDashView);
  const setDashSession = usePowertoolsStore((s) => s.setDashSession);

  const dailyBudget = settings.daily_budget;
  const rate = settings.points_per_cny > 0 ? settings.points_per_cny : 100;
  const todayPts = pointsOf(cost.today_cny, rate);
  const weekPts = pointsOf(cost.week_cny, rate);
  const monthPts = pointsOf(cost.month_cny, rate);
  const planQuota = settings.plan_quota_points > 0 ? settings.plan_quota_points : 0;
  const planPct = planQuota > 0 ? (monthPts / planQuota) * 100 : null;
  const planRemain = Math.max(0, planQuota - monthPts);
  const budgetPct = cost.budget_pct;
  const barPct = planPct !== null ? planPct : budgetPct;
  const budgetColorVar = barPct === null ? 'jade' : barPct >= 100 ? 'coral' : barPct >= 80 ? 'amber' : 'jade';
  const progressCls = budgetColorVar === 'coral' ? 'progress progress--coral' : budgetColorVar === 'amber' ? 'progress progress--amber' : 'progress progress--jade';
  const cacheSavingPct = cost.today_cny + cost.today_saved_cny > 0 ? cost.today_saved_cny / (cost.today_cny + cost.today_saved_cny) : null;
  const lastActiveTps = [...speed.sparkline].reverse().find((p) => p.v > 0)?.v ?? 0;
  const tpsLive = speed.tok_s > 0;
  const tps = tpsLive ? speed.tok_s : lastActiveTps;

  const toolStats = (session?.tool_stats ?? []).slice(0, 5);
  const toolMax = Math.max(...toolStats.map((t) => t.calls), 1);

  const alerts = anomalies.filter((a) => a.kind === 'loop_suspect' || a.kind === 'tool_error');
  const openAnomalies = () => {
    setDashView('anomalies');
    if (snapshot.session?.session) setDashSession(snapshot.session.session);
    void setWindowMode('dashboard');
  };

  const ctxPct = session?.context.pct ?? null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {/* 双栏 Bento 主卡（480×740 面板：卡宽 224px，信息单行不换行） */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
        {/* 左：今日估算 + 套餐额度进度 + 缓存省费 */}
        <div className="glass-card" style={{ padding: '10px 11px', display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
          <div className="row-between">
            <span className="tiny t-muted" style={{ fontWeight: 600, letterSpacing: '.02em' }}>
              今日消耗
            </span>
            <span className="chip" style={{ height: 17, fontSize: '0.65rem' }} title={cost.priced ? '按当前模型价目估算；1 元 = 100 点' : '模型未定价，按基准价占位估算'}>
              {cost.priced ? '估算' : '未定价'}
            </span>
          </div>
          <div className="row gap-5" style={{ alignItems: 'baseline', flexWrap: 'nowrap', minWidth: 0 }}>
            <span className="mono" style={{ fontSize: '1.5rem', fontWeight: 700, letterSpacing: '-0.02em', lineHeight: 1.05, flex: 'none' }}>
              {fmtPoints(todayPts)}
            </span>
            <span className="tiny t-muted" style={{ fontWeight: 600, flex: 'none' }}>点</span>
            <span className="tiny t-muted truncate" style={{ minWidth: 0 }}>
              ≈ {money(cost.today_cny, pricing)} · {cost.today_turns} 轮
            </span>
          </div>
          <div className="mono tiny t-muted" style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {compactTok(cost.today_in)} in · {compactTok(cost.today_out)} out
          </div>

          {/* 套餐额度 / 预算进度：上行左标签右百分比加粗 · 中进度条 · 下行余量单行 */}
          <div style={{ marginTop: 1 }}>
            {planQuota > 0 && planPct !== null ? (
              <>
                <div className="row-between gap-4 tiny" style={{ whiteSpace: 'nowrap', marginBottom: 4 }} title={`本月已消耗 ${fmtPoints(monthPts)} / ${fmtPoints(planQuota, 0)} 点 · 每月 1 日重置`}>
                  <span className="t-muted truncate" style={{ minWidth: 0 }}>套餐额度</span>
                  <b className="mono" style={{ flex: 'none', color: `rgb(var(--${budgetColorVar}-rgb))` }}>{pct(planPct, 1)}</b>
                </div>
                <div className={progressCls} style={{ height: 7 }}>
                  <i style={{ width: `${Math.max(2, Math.min(100, planPct))}%` }} />
                </div>
                <div className="tiny t-muted mono" style={{ marginTop: 4, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  余 <b style={{ color: 'rgb(var(--secondary-rgb))' }}>{fmtPoints(planRemain)}</b> 点
                </div>
              </>
            ) : dailyBudget > 0 && budgetPct !== null ? (
              <>
                <div className="row-between gap-4 tiny" style={{ whiteSpace: 'nowrap', marginBottom: 4 }}>
                  <span className="t-muted truncate" style={{ minWidth: 0 }}>日预算</span>
                  <b className="mono" style={{ flex: 'none', color: `rgb(var(--${budgetColorVar}-rgb))` }}>{pct(budgetPct, budgetPct < 10 ? 1 : 0)}</b>
                </div>
                <div className={progressCls} style={{ height: 7 }}>
                  <i style={{ width: `${Math.max(2, Math.min(100, budgetPct))}%` }} />
                </div>
                <div className="tiny t-muted" style={{ marginTop: 4, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  余 <b style={{ color: 'rgb(var(--secondary-rgb))' }}>{money(cost.remaining_cny >= 0 ? cost.remaining_cny : 0, pricing)}</b>
                </div>
              </>
            ) : (
              <div className="tiny t-muted">未设套餐额度 · 月累计 {fmtPoints(monthPts)} 点</div>
            )}
          </div>

          {/* 缓存省费（窄卡简写为「省费」） */}
          <div className="glass-inset row-between gap-4" style={{ padding: '4px 7px' }}>
            <span className="tiny row gap-3" style={{ color: 'rgb(var(--jade-rgb))', fontWeight: 600, whiteSpace: 'nowrap', flex: 'none' }} title="缓存省费（估算）">
              <ArrowDownRight size={11} /> 省费
            </span>
            <span className="mono tiny truncate" style={{ fontWeight: 700, color: 'rgb(var(--jade-rgb))', whiteSpace: 'nowrap', minWidth: 0 }} title={`缓存省费 ≈ ${money(cost.today_saved_cny, pricing)}`}>
              {fmtPoints(pointsOf(cost.today_saved_cny, rate))} 点
              {cacheSavingPct !== null && <span className="t-muted" style={{ fontWeight: 400 }}> · {pct(cacheSavingPct * 100, 0)}</span>}
            </span>
          </div>

          <div className="row-between tiny t-muted" style={{ marginTop: 'auto', paddingTop: 2, whiteSpace: 'nowrap' }}>
            <span>本周 {fmtPoints(weekPts)} 点</span>
            <span>本月 {fmtPoints(monthPts)} 点</span>
          </div>
        </div>

        {/* 右：当前会话 + 燃烧速率 + TPS（火花线独占下方整行） */}
        <div className="glass-card" style={{ padding: '10px 11px', display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
          <div className="row-between">
            <span className="tiny t-muted" style={{ fontWeight: 600, letterSpacing: '.02em' }}>
              当前会话
            </span>
            <span className="chip chip-accent" style={{ height: 17, fontSize: '0.65rem' }}>
              {ctxPct !== null ? `上下文 ${pct(ctxPct, 0)}` : '上下文 —'}
            </span>
          </div>
          <div className="truncate" style={{ fontWeight: 700, fontSize: '0.9rem', lineHeight: 1.25 }} title={session?.title ?? '暂无会话'}>
            {session?.title || (snapshot.active.is_new ? '新对话（尚未开始）' : '暂无活跃会话')}
          </div>
          <div className="row gap-6 tiny t-muted" style={{ flexWrap: 'nowrap', whiteSpace: 'nowrap', overflow: 'hidden' }}>
            <span className="row gap-2" style={{ flex: 'none' }}>
              <Timer size={11} /> {session?.turns ?? 0} 轮 · {session?.tool_calls ?? 0} 工具
            </span>
            <span className="mono truncate" style={{ fontWeight: 600, color: 'rgb(var(--secondary-rgb))', minWidth: 0 }} title={`≈ ${money(cost.session_cny, pricing)}`}>
              {fmtPoints(pointsOf(cost.session_cny, rate))} 点
            </span>
          </div>

          {/* 燃烧速率 + TPS 行 + 整行火花线 */}
          <div className="glass-inset" style={{ padding: '6px 7px', display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0 }}>
            <div className="row-between gap-5" style={{ whiteSpace: 'nowrap' }}>
              <span className="tiny row gap-3" style={{ color: burn.cny_per_hour > 0 ? 'rgb(var(--coral-rgb))' : 'rgb(var(--muted-rgb))', fontWeight: 600, flex: 'none' }}>
                <Flame size={11} /> 燃烧速率
              </span>
              <span className="mono tiny" style={{ fontWeight: 700, flex: 'none' }} title={`≈ ${money(burn.cny_per_hour, pricing)}/h`}>
                {fmtPoints(pointsOf(burn.cny_per_hour, rate))}<span className="t-muted" style={{ fontWeight: 400 }}> 点/h</span>
              </span>
            </div>
            <div className="row-between gap-5" style={{ whiteSpace: 'nowrap' }}>
              <span
                className="tiny row gap-3"
                style={{ color: 'rgb(var(--jade-rgb))', fontWeight: 600, whiteSpace: 'nowrap', flex: 'none' }}
                title="TPS = tokens per second（输出 tokens/秒）；实时取近 120s，空闲显示最近一次生成速度"
              >
                <Gauge size={11} /> TPS
              </span>
              <span className="mono tiny" style={{ fontWeight: 700, flex: 'none' }} title={tpsLive ? '近 120 秒输出速度' : '最近一次生成速度'}>
                {tps > 0 ? `${tps.toFixed(1)} TPS` : '—'}
              </span>
            </div>
            <Sparkline points={speed.sparkline} max={speed.spark_max} height={26} />
          </div>
          <div className="tiny t-muted truncate" style={{ marginTop: 'auto' }} title={`窗口 ${compactTok(snapshot.context_window?.total_window_size ?? 300000)} · ${snapshot.model ?? '未识别模型'}`}>
            窗口 {compactTok(snapshot.context_window?.total_window_size ?? 300000)} · {snapshot.model ?? '未识别模型'}
          </div>
        </div>
      </div>

      {/* 异常快捷提示 */}
      {alerts.length > 0 && (
        <button
          type="button"
          className="glass-inset row-between gap-6"
          style={{ padding: '6px 9px', cursor: 'pointer', borderColor: 'rgb(var(--coral-rgb) / 0.32)', background: 'rgb(var(--coral-rgb) / 0.06)', width: '100%', textAlign: 'left' }}
          onClick={openAnomalies}
        >
          <span className="row gap-5 tiny" style={{ color: 'rgb(var(--coral-rgb))', fontWeight: 600 }}>
            <AlertTriangle size={12} /> 发现 {alerts.length} 条异常（死循环嫌疑 / 报错）
          </span>
          <ChevronRight size={12} className="t-coral" />
        </button>
      )}

      {/* 官方 4 段拆解 + 上下文体检 */}
      <ContextBreakdownCard snapshot={snapshot} />

      {/* 子智能体监控 */}
      <SubagentStrip
        agents={snapshot.active_agents}
        pricing={pricing}
        onMore={() => {
          setDashView('sessions');
          if (snapshot.session?.session) setDashSession(snapshot.session.session);
          void setWindowMode('dashboard');
        }}
      />

      {/* 工具调用 Top */}
      {toolStats.length > 0 && (
        <div className="glass-card" style={{ padding: '10px 12px' }}>
          <div className="row-between" style={{ marginBottom: 6 }}>
            <div className="row gap-6">
              <Wrench size={13} className="t-accent" />
              <span style={{ fontWeight: 700, fontSize: '0.92rem' }}>工具调用 Top</span>
            </div>
            <span className="tiny t-muted">会话内 {session?.tool_stats.reduce((a, b) => a + b.calls, 0) ?? 0} 次</span>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            {toolStats.map((t, i) => (
              <div key={t.name}>
                <div className="row-between gap-6">
                  <span className="row gap-4 truncate" style={{ minWidth: 0 }}>
                    <span className="mono tiny t-muted" style={{ width: 12, flex: 'none' }}>
                      {i + 1}
                    </span>
                    <span className="mono" style={{ fontSize: '0.78rem', fontWeight: 600 }}>
                      {t.name}
                    </span>
                    <span className="chip" style={{ height: 16, fontSize: '0.64rem', padding: '0 4px', flex: 'none' }}>
                      ×{t.calls}
                    </span>
                  </span>
                  <span className="mono tiny t-muted" style={{ flex: 'none' }}>
                    {compactTok(t.arg_tokens)} → {compactTok(t.result_tokens)} tok
                  </span>
                </div>
                <div style={{ height: 4, borderRadius: 2, background: 'rgb(var(--ink-rgb) / 0.07)', marginTop: 3, overflow: 'hidden' }}>
                  <div style={{ width: `${Math.max(3, (t.calls / toolMax) * 100)}%`, height: '100%', borderRadius: 2, background: i === 0 ? 'rgb(var(--accent-rgb))' : 'rgb(var(--accent-rgb) / 0.55)' }} />
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 上下文体检提示（≥75% 强化） */}
      {context_audit && ctxPct !== null && ctxPct >= 75 && (
        <button
          type="button"
          className="glass-card row-between gap-8"
          style={{ padding: '9px 11px', cursor: 'pointer', textAlign: 'left', width: '100%', borderColor: 'rgb(var(--amber-rgb) / 0.4)' }}
          onClick={openAnomalies}
        >
          <span className="row gap-6">
            <span className="chip chip-amber" style={{ height: 20 }}>体检</span>
            <span className="tiny" style={{ color: 'rgb(var(--secondary-rgb))', lineHeight: 1.4 }}>
              上下文已达 <b>{pct(ctxPct, 0)}</b>，建议压缩或归档：
              {context_audit.suspects[0] ? `${context_audit.suspects[0].label}（${compactTok(context_audit.suspects[0].tokens)} tok）` : '查看完整报告'}
            </span>
          </span>
          <ChevronRight size={12} className="t-muted" style={{ flex: 'none' }} />
        </button>
      )}

      {/* 5h / 周双微环 · 压缩次数（单行轻胶囊，可展开） */}
      <BudgetGuard snapshot={snapshot} />

      <div className="tiny t-muted" style={{ textAlign: 'center', paddingTop: 1 }}>
        上下文上限 {fmtInt(settings.context_limit)} tok · 全部为本地估算，非官方账单
      </div>
    </div>
  );
}