import { ChevronRight, ChevronDown, Timer, RefreshCw, Layers } from 'lucide-react';
import type { SnapshotPayload } from '../types';
import { Ring } from './common';
import { money, pct, untilNextMonday } from '../lib/format';
import { usePowertoolsStore } from '../store/usePowertoolsStore';

/** 5h + 周双微环配额（概览页底部可折叠单行胶囊） */
export function BudgetGuard({ snapshot }: { snapshot: SnapshotPayload }) {
  const quotaOpen = usePowertoolsStore((s) => s.quotaOpen);
  const setQuotaOpen = usePowertoolsStore((s) => s.setQuotaOpen);
  const pricing = snapshot.pricing;
  const st = snapshot.settings;
  const h5 = snapshot.trend.windows.h5;
  const week = snapshot.trend.windows.week;
  const compacts = snapshot.context_audit?.compacts ?? snapshot.trend.compact_events.length;
  const h5Cost = h5?.cost_cny ?? snapshot.cost.h5_cny;
  const weekCost = week?.cost_cny ?? snapshot.cost.week_cny;
  const reset = untilNextMonday(new Date());

  const h5Quota = st.quota_h5_budget > 0 ? st.quota_h5_budget : st.daily_budget > 0 ? st.daily_budget : 0;
  const h5Frac = h5Quota > 0 ? h5Cost / h5Quota : 0;
  const weekQuota = st.quota_week_budget > 0 ? st.quota_week_budget : st.monthly_budget > 0 ? st.monthly_budget / 4.3 : st.daily_budget > 0 ? st.daily_budget * 7 : 0;
  const weekFrac = weekQuota > 0 ? weekCost / weekQuota : 0;

  const colorFor = (frac: number, normal: string) => (frac >= 1 ? 'rgb(var(--coral-rgb))' : frac >= 0.8 ? 'rgb(var(--amber-rgb))' : normal);

  if (!quotaOpen) {
    return (
      <button
        type="button"
        className="glass-inset row-between"
        style={{ padding: '6px 10px', width: '100%', cursor: 'pointer', height: 28 }}
        onClick={() => setQuotaOpen(true)}
        title="展开 5h / 周双微环与重置倒计时"
      >
        <span className="row gap-8 tiny" style={{ color: 'rgb(var(--secondary-rgb))', whiteSpace: 'nowrap' }}>
          <span className="row gap-4">
            <Timer size={11} className="t-muted" />
            5h <b className="mono">{money(h5Cost, pricing)}</b>
          </span>
          <span className="t-muted">·</span>
          <span>
            本周 <b className="mono">{money(weekCost, pricing)}</b>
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
          周期配额与压缩监测
        </span>
        <button type="button" className="icon-btn icon-btn--sm" onClick={() => setQuotaOpen(false)} aria-label="收起">
          <ChevronDown size={13} />
        </button>
      </div>
      <div className="row gap-12">
        <div className="row gap-8 grow" style={{ minWidth: 0 }}>
          <Ring value={h5Frac} size={46} color={colorFor(h5Frac, 'rgb(var(--accent-rgb))')} title="近 5 小时消耗">
            {h5Quota > 0 ? `${Math.round(h5Frac * 100)}%` : '—'}
          </Ring>
          <div style={{ minWidth: 0 }}>
            <div className="tiny t-muted">近 5 小时</div>
            <div className="mono" style={{ fontWeight: 700, fontSize: '0.95rem' }}>
              {money(h5Cost, pricing)}
            </div>
            <div className="tiny t-muted truncate" title={st.quota_h5_budget > 0 ? '5h 配额' : '未设 5h 配额时按日预算参考'}>
              {st.quota_h5_budget > 0 ? `配额 ${money(st.quota_h5_budget, pricing)} · 已用 ${pct(h5Frac * 100, 0)}` : st.daily_budget > 0 ? `未设配额 · 占日预算 ${pct(h5Frac * 100, 1)}` : '未设配额'}
            </div>
          </div>
        </div>
        <div style={{ width: 1, alignSelf: 'stretch', background: 'rgb(var(--ink-rgb) / 0.08)' }} />
        <div className="row gap-8 grow" style={{ minWidth: 0 }}>
          <Ring value={weekFrac} size={46} color={colorFor(weekFrac, 'rgb(var(--jade-rgb))')} title="本周消耗">
            {weekQuota > 0 ? `${Math.round(weekFrac * 100)}%` : '—'}
          </Ring>
          <div style={{ minWidth: 0 }}>
            <div className="tiny t-muted">本周</div>
            <div className="mono" style={{ fontWeight: 700, fontSize: '0.95rem' }}>
              {money(weekCost, pricing)}
            </div>
            <div className="tiny t-muted truncate" title={st.quota_week_budget > 0 ? '周配额' : '未设周配额时按参考预算'}>
              {st.quota_week_budget > 0 ? `配额 ${money(st.quota_week_budget, pricing)} · 已用 ${pct(weekFrac * 100, 0)}` : weekQuota > 0 ? `未设配额 · 占参考 ${pct(weekFrac * 100, 1)}` : '未设配额'}
            </div>
          </div>
        </div>
      </div>
      <div className="row-between" style={{ marginTop: 8, paddingTop: 6, borderTop: '1px dashed rgb(var(--ink-rgb) / 0.1)' }}>
        <span className="row gap-4 tiny t-muted">
          <RefreshCw size={11} />
          距周一 00:00 重置还有 <b className="mono t-sec">{reset.text}</b>
        </span>
        <span className="row gap-4 tiny t-muted">
          <Layers size={11} />
          压缩 <b className="mono t-sec">{compacts}</b> 次
        </span>
      </div>
    </div>
  );
}