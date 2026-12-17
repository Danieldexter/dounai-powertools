import { useState } from 'react';
import { ArrowDownRight, ArrowUpRight, Minus, Sparkles, ChevronDown, ChevronUp } from 'lucide-react';
import type { ModelCostComparison, PricingConfig } from '../types';
import { fmtMultiplier, money } from '../lib/format';

/** 20 模型倍率横向比价模拟器（面板紧凑模式 / 看板宽表模式） */
export function ModelCompareCard({
  compare,
  pricing,
  wide = false,
  inTok,
  outTok,
}: {
  compare: ModelCostComparison[];
  pricing: PricingConfig;
  wide?: boolean;
  inTok?: number;
  outTok?: number;
}) {
  const [expanded, setExpanded] = useState(false);
  if (!compare.length) return null;
  const current = compare.find((c) => c.is_current) ?? null;
  const maxCost = Math.max(...compare.map((c) => c.cost_cny), 1e-9);
  const cheaper = compare.filter((c) => !c.is_current && c.cost_cny < (current?.cost_cny ?? Infinity) && c.cost_cny > 0).slice(0, 3);
  const rows = wide || expanded ? compare : [current, ...cheaper].filter((x): x is ModelCostComparison => Boolean(x));

  return (
    <div className="glass-card" style={{ padding: wide ? '14px 16px' : '10px 12px' }}>
      <div className="row-between" style={{ marginBottom: 8 }}>
        <div className="row gap-6">
          <Sparkles size={13} className="t-accent" />
          <span style={{ fontWeight: 700, fontSize: wide ? '1rem' : '0.92rem' }}>换模型比价</span>
          <span className="chip" style={{ height: 17, fontSize: '0.68rem' }} title="以当前价目基准价 × 各模型倍率试算">
            {compare.length} 个模型
          </span>
        </div>
        {inTok !== undefined && outTok !== undefined && (
          <span className="mono tiny t-muted">
            in {(inTok / 1e6).toFixed(2)}M · out {(outTok / 1e3).toFixed(0)}k
          </span>
        )}
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        {rows.map((c) => {
          const w = Math.max(2, (c.cost_cny / maxCost) * 100);
          const saving = c.delta_cny < 0;
          return (
            <div key={c.key} className="row gap-6" style={{ padding: '4px 0' }}>
              <div style={{ width: wide ? 170 : 118, flex: 'none', minWidth: 0 }}>
                <div className="truncate" style={{ fontSize: wide ? '0.88rem' : '0.8rem', fontWeight: c.is_current ? 700 : 500 }} title={c.name}>
                  {c.name}
                </div>
                <div style={{ height: 3, borderRadius: 2, background: 'rgb(var(--ink-rgb) / 0.07)', marginTop: 3, overflow: 'hidden' }}>
                  <div style={{ width: `${w}%`, height: '100%', borderRadius: 2, background: c.is_current ? 'rgb(var(--accent-rgb))' : 'rgb(var(--jade-rgb) / 0.65)' }} />
                </div>
              </div>
              <span className="mono tiny" style={{ width: 42, flex: 'none', color: 'rgb(var(--muted-rgb))' }}>
                {fmtMultiplier(c.multiplier)}
              </span>
              <span className="mono" style={{ width: wide ? 84 : 66, flex: 'none', textAlign: 'right', fontWeight: 600, fontSize: '0.8rem' }}>
                {money(c.cost_cny, pricing)}
              </span>
              <span className="grow row gap-2" style={{ justifyContent: 'flex-end', fontSize: '0.72rem', whiteSpace: 'nowrap' }}>
                {c.is_current ? (
                  <span className="chip chip-accent" style={{ height: 17, fontSize: '0.66rem', padding: '0 5px' }}>
                    当前
                  </span>
                ) : Math.abs(c.delta_cny) < 1e-9 ? (
                  <span className="t-muted row gap-2">
                    <Minus size={10} /> 持平
                  </span>
                ) : saving ? (
                  <span className="t-jade row gap-2" title="相对当前模型节省">
                    <ArrowDownRight size={11} />
                    {money(Math.abs(c.delta_cny), pricing)}
                  </span>
                ) : (
                  <span className="t-coral row gap-2" title="相对当前模型多花">
                    <ArrowUpRight size={11} />+{money(c.delta_cny, pricing)}
                  </span>
                )}
              </span>
            </div>
          );
        })}
      </div>

      {!wide && compare.length > rows.length && (
        <button type="button" className="btn btn-ghost" style={{ width: '100%', height: 22, marginTop: 4, fontSize: '0.76rem', color: 'rgb(var(--accent-rgb))' }} onClick={() => setExpanded((v) => !v)}>
          {expanded ? (
            <>
              收起 <ChevronUp size={12} />
            </>
          ) : (
            <>
              展开全部 {compare.length} 个模型 <ChevronDown size={12} />
            </>
          )}
        </button>
      )}
      <div className="tiny t-muted" style={{ marginTop: 6 }}>
        按今日真实 Token 量试算：输入 {(inTok ?? 0) > 0 ? `${((inTok ?? 0) / 1e6).toFixed(2)}M` : '—'} · 输出 {(outTok ?? 0) > 1e3 ? `${((outTok ?? 0) / 1e3).toFixed(1)}k` : '—'}，假设缓存命中率与当前一致；估算值，非官方报价。
      </div>
    </div>
  );
}