import type { ReactNode } from 'react';
import { Activity, Zap, Users } from 'lucide-react';
import type { AgentInfo, SnapshotPayload } from '../types';
import { Sparkline } from './common';
import { compactTok, fmtInt, fmtPoints, money, pct } from '../lib/format';

function StatRow({ label, value, sub, title }: { label: string; value: ReactNode; sub?: ReactNode; title?: string }) {
  return (
    <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 10, padding: '5px 0', borderBottom: '1px dashed rgb(var(--ink-rgb) / 0.08)' }} title={title}>
      <span className="t-muted" style={{ fontSize: '0.84rem', flex: 'none' }}>{label}</span>
      <span style={{ textAlign: 'right', minWidth: 0 }}>
        <span className="mono" style={{ fontSize: '0.9rem', fontWeight: 700 }}>{value}</span>
        {sub && <span className="tiny t-muted" style={{ display: 'block', lineHeight: 1.35 }}>{sub}</span>}
      </span>
    </div>
  );
}

/** 会话统计卡：轮次/步数、模型、累计 Token、费用、缓存、速度采样、子智能体汇总（均来自本地可读数据） */
export function SessionStatsCard({ snapshot, agent }: { snapshot: SnapshotPayload; agent: AgentInfo | null }) {
  const { session, pricing, settings, speed, cost } = snapshot;
  if (!session) return null;
  const rate = settings.points_per_cny > 0 ? settings.points_per_cny : 100;
  const steps = agent
    ? agent.assistant_turns + agent.tool_result_messages + agent.user_messages
    : session.turns + session.user_messages + session.tool_calls;
  const inTok = session.billed_input_tokens;
  const outTok = session.out_tokens;
  const totalTok = inTok + outTok;
  const sessionPts = (cost.session_cny || 0) * rate;
  const modelLabel = session.model || snapshot.model || '未识别';

  const positives = speed.sparkline.map((p) => p.v).filter((v) => v > 0);
  const lastPositive = positives.length ? positives[positives.length - 1] : 0;
  const recentTps = speed.tok_s > 0 ? speed.tok_s : lastPositive;
  const avgTps = positives.length ? positives.reduce((a, b) => a + b, 0) / positives.length : recentTps;
  const peakTps = Math.max(speed.spark_max, ...positives, 0);

  const sid = session.session;
  const subs = snapshot.active_agents.filter((a) => !a.is_main && a.session_id === sid);
  const subIn = subs.reduce((s, a) => s + (a.in_tokens || 0), 0);
  const subOut = subs.reduce((s, a) => s + (a.out_tokens || 0), 0);
  const subTok = subIn + subOut;
  const subTurns = subs.reduce((s, a) => s + (a.turns || 0), 0);
  const subTools = subs.reduce((s, a) => s + (a.tool_calls || 0), 0);
  const subCost = subs.reduce((s, a) => s + (a.cost_cny || 0), 0);
  const cacheWeighted = subs.reduce((s, a) => s + (a.cache_hit_pct ?? 0) * (a.in_tokens || 0), 0);
  const cacheSub = subIn > 0 && subs.some((a) => a.cache_hit_pct !== null && a.cache_hit_pct !== undefined)
    ? cacheWeighted / subIn
    : (() => {
        const vals = subs.map((a) => a.cache_hit_pct).filter((v): v is number => v !== null && v !== undefined);
        return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
      })();

  return (
    <div className="glass-card" style={{ padding: '12px 14px', minWidth: 0 }}>
      <div className="row-between" style={{ marginBottom: 9 }}>
        <div className="row gap-6">
          <Activity size={15} className="t-accent" />
          <span style={{ fontWeight: 700, fontSize: '1.06rem' }}>会话统计</span>
          <span className="chip" style={{ height: 20, fontSize: '0.72rem' }}>{session.agent ? '当前主 Agent' : '当前会话'}</span>
        </div>
        <span className="tiny t-muted">本地只读解析 · 费用/速度为估算口径</span>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(250px, 1fr))', gap: 10 }}>
        {/* 基础统计 */}
        <div className="glass-inset" style={{ padding: '8px 12px 9px', minWidth: 0 }}>
          <StatRow label="轮次 / 步数" value={`${fmtInt(session.turns)} / ${fmtInt(steps)}`} title="步数 = 助手轮次 + 工具结果消息 + 用户消息" />
          <StatRow label="实际模型" value={<span style={{ fontSize: '0.86rem' }} title={modelLabel}>{modelLabel}</span>} sub="本地客户端识别，隐藏路由以官方为准" />
          <StatRow label="累计 Token" value={compactTok(totalTok)} sub={`入 ${compactTok(inTok)} / 出 ${compactTok(outTok)}`} />
          <StatRow label="参考费用" value={money(cost.session_cny, pricing)} sub={`≈ ${fmtPoints(sessionPts)} 点`} title="按本地价目表估算，不是官方账单" />
          <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 10, paddingTop: 6 }}>
            <span className="t-muted" style={{ fontSize: '0.84rem' }}>缓存命中</span>
            <span className="mono" style={{ fontSize: '0.9rem', fontWeight: 700, color: 'rgb(var(--jade-rgb))' }}>
              {session.context.cache_hit_pct !== null ? pct(session.context.cache_hit_pct, 1) : cost.cache_hit_pct !== null ? pct(cost.cache_hit_pct, 1) : '—'}
            </span>
          </div>
        </div>

        {/* 输出速度采样 */}
        <div className="glass-inset" style={{ padding: '8px 12px 10px', minWidth: 0, display: 'flex', flexDirection: 'column' }}>
          <div className="row-between" style={{ marginBottom: 4 }}>
            <span className="row gap-5" style={{ fontWeight: 700, fontSize: '0.9rem' }}>
              <Zap size={14} className="t-jade" /> 输出速度
            </span>
            <span className="tiny t-muted">近 30 分钟采样</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, marginTop: 2 }}>
            <span className="mono" style={{ fontSize: '1.55rem', fontWeight: 700, color: 'rgb(var(--jade-rgb))' }}>
              {recentTps > 0 ? recentTps.toFixed(1) : '—'}
            </span>
            <span className="t-muted" style={{ fontSize: '0.8rem', fontWeight: 600 }}>TPS · 最近</span>
          </div>
          <div style={{ margin: '8px 0 7px', minHeight: 44, display: 'flex', alignItems: 'center' }}>
            <Sparkline points={speed.sparkline} max={Math.max(peakTps, 1)} width={240} height={44} stroke="rgb(var(--jade-rgb))" />
          </div>
          <div className="row-between" style={{ gap: 8, paddingTop: 7, borderTop: '1px dashed rgb(var(--ink-rgb) / 0.08)' }}>
            <div>
              <div className="tiny t-muted">平均速度</div>
              <div className="mono" style={{ fontWeight: 700, fontSize: '0.92rem' }}>{avgTps > 0 ? `${avgTps.toFixed(1)} tok/s` : '—'}</div>
            </div>
            <div style={{ textAlign: 'right' }}>
              <div className="tiny t-muted">峰值速度</div>
              <div className="mono" style={{ fontWeight: 700, fontSize: '0.92rem' }}>{peakTps > 0 ? `${peakTps.toFixed(1)} tok/s` : '—'}</div>
            </div>
          </div>
          <div className="tiny t-muted" style={{ marginTop: 6, lineHeight: 1.4 }}>基于本地增量采样，非官方逐 token 流式计时</div>
        </div>

        {/* 子智能体汇总 */}
        <div className="glass-inset" style={{ padding: '8px 12px 9px', minWidth: 0 }}>
          <div className="row-between" style={{ marginBottom: 2 }}>
            <span className="row gap-5" style={{ fontWeight: 700, fontSize: '0.9rem' }}>
              <Users size={14} className="t-accent" /> 子智能体汇总
            </span>
            <span className="chip" style={{ height: 20, fontSize: '0.72rem' }}>{subs.length} 个</span>
          </div>
          {subs.length === 0 ? (
            <div className="tiny t-muted" style={{ padding: '14px 0 8px' }}>当前会话没有子智能体记录</div>
          ) : (
            <>
              <StatRow label="子智能体 Token" value={compactTok(subTok)} sub={`入 ${compactTok(subIn)} / 出 ${compactTok(subOut)}`} />
              <StatRow label="含子智能体总计" value={compactTok(totalTok + subTok)} sub={`主 ${compactTok(totalTok)} + 子 ${compactTok(subTok)}`} />
              <StatRow label="请求 / 工具调用" value={`${fmtInt(subTurns)} / ${fmtInt(subTools)}`} />
              <StatRow label="缓存命中" value={cacheSub !== null ? pct(cacheSub, 1) : '—'} />
              <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 10, paddingTop: 6 }}>
                <span className="t-muted" style={{ fontSize: '0.84rem' }}>子智能体费用</span>
                <span className="mono" style={{ fontSize: '0.9rem', fontWeight: 700 }}>{money(subCost, pricing)}</span>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}