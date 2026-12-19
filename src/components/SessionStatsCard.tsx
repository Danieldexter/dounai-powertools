import type { ReactNode } from 'react';
import { Activity, Info, Users } from 'lucide-react';
import type { AgentInfo, SnapshotPayload } from '../types';
import { compactTok, fmtInt, fmtPoints, money, pct } from '../lib/format';

function StatTile({
  label,
  value,
  sub,
  hint,
  tone,
  valueClass,
}: {
  label: string;
  value: string;
  sub?: string;
  hint?: string;
  tone?: 'jade';
  valueClass?: string;
}) {
  return (
    <div className="glass-inset stat-tile">
      <div className="stat-tile__label">
        <span className="truncate">{label}</span>
        {hint && (
          <span className="stat-tile__hint" title={hint} aria-label={hint}>
            <Info size={11} />
          </span>
        )}
      </div>
      <div
        className={`mono stat-tile__value${valueClass ? ` ${valueClass}` : ''}`}
        style={tone ? { color: `rgb(var(--${tone}-rgb))` } : undefined}
        title={value}
      >
        {value}
      </div>
      {sub && (
        <div className="stat-tile__sub t-muted truncate" title={sub}>
          {sub}
        </div>
      )}
    </div>
  );
}

function SubStat({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="sub-stat">
      <div className="sub-stat__label">{label}</div>
      <div className="sub-stat__line">
        <span className="mono sub-stat__value">{value}</span>
        {sub && <span className="sub-stat__sub">{sub}</span>}
      </div>
    </div>
  );
}

/** 会话统计卡：基础指标瓦片（轮次/步数、模型、累计 Token、参考费用、缓存命中）+ 子智能体汇总条；输出速度已提至顶部 KPI，不再重复展示 */
export function SessionStatsCard({ snapshot, agent }: { snapshot: SnapshotPayload; agent: AgentInfo | null }) {
  const { session, pricing, settings, cost } = snapshot;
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
  const cacheHit = session.context.cache_hit_pct !== null ? session.context.cache_hit_pct : cost.cache_hit_pct;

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
      <div className="row-between" style={{ marginBottom: 9, gap: 8, flexWrap: 'wrap', rowGap: 4 }}>
        <div className="row gap-6" style={{ minWidth: 0 }}>
          <Activity size={15} className="t-accent" style={{ flex: 'none' }} />
          <span style={{ fontWeight: 700, fontSize: '1.06rem', whiteSpace: 'nowrap' }}>会话统计</span>
          <span className="chip" style={{ height: 20, fontSize: '0.72rem', flex: 'none' }}>{session.agent ? '当前主 Agent' : '当前会话'}</span>
        </div>
        <span className="tiny t-muted">本地只读解析 · 费用/速度为估算口径</span>
      </div>

      {/* 基础指标：标签统一在上、数值统一在下，左对齐等宽排布，宽屏一行 5 块、窄屏自动折成 3 列 */}
      <div className="stat-grid">
        <StatTile label="轮次 / 步数" value={`${fmtInt(session.turns)} / ${fmtInt(steps)}`} hint="步数 = 助手轮次 + 工具结果消息 + 用户消息" />
        <StatTile label="实际模型" value={modelLabel} valueClass="stat-tile__value--model" hint="本地客户端识别，隐藏路由以官方为准" />
        <StatTile label="累计 Token" value={compactTok(totalTok)} sub={`入 ${compactTok(inTok)} / 出 ${compactTok(outTok)}`} />
        <StatTile label="参考费用" value={money(cost.session_cny, pricing)} sub={`≈ ${fmtPoints(sessionPts)} 点`} hint="按本地价目表估算，不是官方账单" />
        <StatTile label="缓存命中" value={cacheHit !== null ? pct(cacheHit, 1) : '—'} tone="jade" />
      </div>

      {/* 子智能体汇总：有记录时分项列出；无记录时收成单行提示，不再撑出大片空白 */}
      <div className="glass-inset sub-summary" data-empty={subs.length === 0}>
        <div className="sub-summary__head">
          <span className="row gap-5" style={{ fontWeight: 700, fontSize: '0.9rem' }}>
            <Users size={14} className="t-accent" /> 子智能体汇总
            <span className="chip" style={{ height: 20, fontSize: '0.72rem', marginLeft: 2 }}>{subs.length} 个</span>
          </span>
          {subs.length === 0 && <span className="tiny t-muted">当前会话没有子智能体记录</span>}
        </div>
        {subs.length > 0 && (
          <div className="sub-stats">
            <SubStat label="子智能体 Token" value={compactTok(subTok)} sub={`入 ${compactTok(subIn)} / 出 ${compactTok(subOut)}`} />
            <SubStat label="含子智能体总计" value={compactTok(totalTok + subTok)} sub={`主 ${compactTok(totalTok)} + 子 ${compactTok(subTok)}`} />
            <SubStat label="请求 / 工具调用" value={`${fmtInt(subTurns)} / ${fmtInt(subTools)}`} />
            <SubStat label="缓存命中" value={cacheSub !== null ? pct(cacheSub, 1) : '—'} />
            <SubStat label="子智能体费用" value={money(subCost, pricing)} />
          </div>
        )}
      </div>
    </div>
  );
}