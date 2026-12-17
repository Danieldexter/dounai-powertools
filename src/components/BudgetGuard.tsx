import { ChevronRight, ChevronDown, Timer, RefreshCw, Layers } from 'lucide-react';
import type { SnapshotPayload } from '../types';
import { Ring } from './common';
import { fmtPoints, money, pct, pointsOf, untilNextMonday } from '../lib/format';
import { usePowertoolsStore } from '../store/usePowertoolsStore';

/** 5h + 7天滚动消耗（点）与套餐额度微环（概览页底部可折叠单行胶囊） */
export function BudgetGuard({ snapshot }: { snapshot: SnapshotPayload }) {
  const quotaOpen = usePowertoolsStore((s) => s.quotaOpen);
  const setQuotaOpen = usePowertoolsStore((s) => s.setQuotaOpen);
  const pricing = snapshot.pricing;
  const st = snapshot.settings;
  const rate = st.points_per_cny > 0 ? st.points_per_cny : 100;
  const h5 = snapshot.trend.windows.h5;
  const d7 = snapshot.trend.windows.d7;
  const compacts = snapshot.context_audit?.compacts ?? snapshot.trend.compact_events.length;
  const h5Cost = h5?.cost_cny ?? snapshot.cost.h5_cny;
  const d7Cost = d7?.cost_cny ?? snapshot.cost.week_cny;
  const h5Pts = pointsOf(h5Cost, rate);
  const d7Pts = pointsOf(d7Cost, rate);
  const monthPts = pointsOf(snapshot.cost.month_cny, rate);
  const planQuota = st.plan_quota_points > 0 ? st.plan_quota_points : 0;
  const planPct = planQuota > 0 ? (monthPts / planQuota) * 100 : null;
  const planRemain = Math.max(0, planQuota - monthPts);
  const reset = untilNextMonday(new Date());

  const h5Budget = st.quota_h5_budget > 0 ? st.quota_h5_budget : st.daily_budget > 0 ? st.daily_budget : 0;
  const d7Budget = st.quota_week_budget > 0 ? st.quota_week_budget : st.monthly_budget > 0 ? st.monthly_budget / 4.3 : st.daily_budget > 0 ? st.daily_budget * 7 : 0;
  const h5Frac = planQuota > 0 ? h5Pts / planQuota : h5Budget > 0 ? h5Cost / h5Budget : 0;
  const d7Frac = planQuota > 0 ? d7Pts / planQuota : d7Budget > 0 ? d7Cost / d7Budget : 0;

  const colorFor = (frac: number, normal: string) => (frac >= 1 ? 'rgb(var(--coral-rgb))' : frac >= 0.8 ? 'rgb(var(--amber-rgb))' : normal);
  const fracLabel = (frac: number) => {
    const p = frac * 100;
    return p > 0 && p < 1 ? `${p.toFixed(1)}%` : `${Math.round(p)}%`;
  };

  if (!quotaOpen) {
    return (
      <button
        type="button"
        className="glass-inset row-between"
        style={{ padding: '6px 10px', width: '100%', cursor: 'pointer', height: 28 }}
        onClick={() => setQuotaOpen(true)}
        title="展开 5h / 7天滚动消耗与套餐额度"
      >
        <span className="row gap-8 tiny" style={{ color: 'rgb(var(--secondary-rgb))', whiteSpace: 'nowrap' }}>
          <span className="row gap-4">
            <Timer size={11} className="t-muted" />
            5h <b className="mono">{fmtPoints(h5Pts)} 点</b>
          </span>
          <span className="t-muted">·</span>
          <span>
            7天 <b className="mono">{fmtPoints(d7Pts)} 点</b>
          </span>
          <span className="t-muted">·</span>
          <span>
            压缩 <b className="mono">{compacts}</b> 次
          </span>
        </span>
        <ChevronRight size={13} className="t-muted" style={{ flex: 'none' }} />
      </button>
    );
  }

  return (
    <div className="glass-card fade-up" style={{ padding: '9px 11px 10px' }}>
      <div className="row-between" style={{ marginBottom: 8 }}>
        <span className="row gap-5" style={{ fontWeight: 700, fontSize: '0.86rem' }}>
          <Timer size={13} className="t-accent" />
          周期消耗与套餐额度
        </span>
        <button type="button" className="icon-btn icon-btn--sm" onClick={() => setQuotaOpen(false)} aria-label="收起">
          <ChevronDown size={13} />
        </button>
      </div>
      <div className="row gap-12">
        <div className="row gap-8 grow" style={{ minWidth: 0 }}>
          <Ring value={h5Frac} size={46} color={colorFor(h5Frac, 'rgb(var(--accent-rgb))')} title="近 5 小时消耗">
            {h5Frac > 0 || planQuota > 0 || h5Budget > 0 ? fracLabel(h5Frac) : '—'}
          </Ring>
          <div style={{ minWidth: 0 }}>
            <div className="tiny t-muted">近 5 小时</div>
            <div className="mono" style={{ fontWeight: 700, fontSize: '0.95rem' }}>
              {fmtPoints(h5Pts)} <span className="tiny t-muted" style={{ fontWeight: 400 }}>点</span>
            </div>
            <div className="tiny t-muted truncate" title={planQuota > 0 ? '占套餐额度比例 · 5 小时滚动窗口' : st.quota_h5_budget > 0 ? '5h 配额' : '未设 5h 配额时按日预算参考'}>
              {planQuota > 0
                ? `占套餐 ${pct((h5Pts / planQuota) * 100, 1)} · 5h 滚动`
                : st.quota_h5_budget > 0
                  ? `配额 ${money(st.quota_h5_budget, pricing)} · 已用 ${pct(h5Frac * 100, 0)}`
                  : st.daily_budget > 0
                    ? `未设配额 · 占日预算 ${pct(h5Frac * 100, 1)}`
                    : '未设配额'}
            </div>
          </div>
        </div>
        <div style={{ width: 1, alignSelf: 'stretch', background: 'rgb(var(--ink-rgb) / 0.08)' }} />
        <div className="row gap-8 grow" style={{ minWidth: 0 }}>
          <Ring value={d7Frac} size={46} color={colorFor(d7Frac, 'rgb(var(--jade-rgb))')} title="近 7 天消耗">
            {d7Frac > 0 || planQuota > 0 || d7Budget > 0 ? fracLabel(d7Frac) : '—'}
          </Ring>
          <div style={{ minWidth: 0 }}>
            <div className="tiny t-muted">近 7 天</div>
            <div className="mono" style={{ fontWeight: 700, fontSize: '0.95rem' }}>
              {fmtPoints(d7Pts)} <span className="tiny t-muted" style={{ fontWeight: 400 }}>点</span>
            </div>
            <div className="tiny t-muted truncate" title={planQuota > 0 ? '占套餐额度比例 · 7 天滚动窗口' : st.quota_week_budget > 0 ? '周配额' : '未设周配额时按参考预算'}>
              {planQuota > 0
                ? `占套餐 ${pct((d7Pts / planQuota) * 100, 1)} · 7 天滚动`
                : st.quota_week_budget > 0
                  ? `配额 ${money(st.quota_week_budget, pricing)} · 已用 ${pct(d7Frac * 100, 0)}`
                  : d7Budget > 0
                    ? `未设配额 · 占参考 ${pct(d7Frac * 100, 1)}`
                    : '未设配额'}
            </div>
          </div>
        </div>
      </div>
      <div className="row-between" style={{ marginTop: 8, paddingTop: 6, borderTop: '1px dashed rgb(var(--ink-rgb) / 0.1)' }}>
        {planQuota > 0 && planPct !== null ? (
          <span className="row gap-4 tiny t-muted" title={`套餐额度 ${fmtPoints(monthPts)} / ${fmtPoints(planQuota, 0)} 点 · 每月 1 日重置`}>
            <RefreshCw size={11} />
            套餐额度 <b className="mono t-sec">{pct(planPct, 1)}</b> · 余 <b className="mono t-sec">{fmtPoints(planRemain)} 点</b>
          </span>
        ) : (
          <span className="row gap-4 tiny t-muted">
            <RefreshCw size={11} />
            距周一 00:00 重置还有 <b className="mono t-sec">{reset.text}</b>
          </span>
        )}
        <span className="row gap-4 tiny t-muted">
          <Layers size={11} />
          压缩 <b className="mono t-sec">{compacts}</b> 次
        </span>
      </div>
    </div>
  );
}