import { useEffect, useMemo, useState } from 'react';
import { ArrowDownRight, ArrowUpRight, Minus, Sparkles, ChevronDown, ChevronUp } from 'lucide-react';
import type { ModelCostComparison, PricingConfig, ProjectLedgerRow, SessionSummary } from '../types';
import { fmtInt, fmtMultiplier, money } from '../lib/format';
import { simulateModelCostsScoped } from '../lib/api';

type CompareScope = 'today' | 'project' | 'session';

const projectShort = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() || p;

/** 20 模型倍率横向比价模拟器（面板紧凑模式 / 看板宽屏网格 + 今日·项目·对话范围） */
export function ModelCompareCard({
  compare,
  pricing,
  wide = false,
  inTok,
  outTok,
  projects,
  sessions,
  activeSession,
}: {
  compare: ModelCostComparison[];
  pricing: PricingConfig;
  wide?: boolean;
  inTok?: number;
  outTok?: number;
  projects?: ProjectLedgerRow[];
  sessions?: SessionSummary[];
  activeSession?: string | null;
}) {
  const [expanded, setExpanded] = useState(false);
  const [scope, setScope] = useState<CompareScope>('today');
  const [projectPick, setProjectPick] = useState('');
  const [sessionPick, setSessionPick] = useState('');

  const projectOptions = useMemo(
    () => [...(projects ?? [])].filter((p) => p.cost_cny > 0).sort((a, b) => b.cost_cny - a.cost_cny),
    [projects],
  );
  const sessionOptions = useMemo(
    () => [...(sessions ?? [])].filter((s) => s.cost_cny > 0).sort((a, b) => b.cost_cny - a.cost_cny),
    [sessions],
  );

  const activeProject = projectOptions.find((p) => p.project === projectPick) ?? projectOptions[0] ?? null;
  const activeSess =
    sessionOptions.find((s) => s.session === sessionPick) ??
    sessionOptions.find((s) => s.session === activeSession) ??
    sessionOptions[0] ??
    null;

  // 「按项目 / 按对话」：让后端用该范围自身的真实 token 量 × 基准价 × 各模型倍率重新试算，
  // 与「今日用的哪个模型」彻底解耦（历史 0.65x、今天 0.01x 也不会整体偏差 65 倍）
  const [scoped, setScoped] = useState<ModelCostComparison[] | null>(null);
  const [scopeLoading, setScopeLoading] = useState(false);
  const scopedSessionId = wide && scope === 'session' ? activeSess?.session ?? null : null;
  const scopedProject = wide && scope === 'project' ? activeProject?.project ?? null : null;
  useEffect(() => {
    if (!wide || scope === 'today' || (!scopedSessionId && !scopedProject)) {
      setScoped(null);
      setScopeLoading(false);
      return;
    }
    let alive = true;
    setScopeLoading(true);
    simulateModelCostsScoped({ sessionId: scopedSessionId, project: scopedProject })
      .then((rows) => {
        if (alive) {
          setScoped(rows);
          setScopeLoading(false);
        }
      })
      .catch(() => {
        if (alive) {
          setScoped([]);
          setScopeLoading(false);
        }
      });
    return () => {
      alive = false;
    };
  }, [wide, scope, scopedSessionId, scopedProject, compare]);

  if (!compare.length) return null;
  const current = compare.find((c) => c.is_current) ?? null;
  const cheaper = compare.filter((c) => !c.is_current && c.cost_cny < (current?.cost_cny ?? Infinity) && c.cost_cny > 0).slice(0, 3);
  const compactRows = expanded ? compare : [current, ...cheaper].filter((x): x is ModelCostComparison => Boolean(x));

  const usingScoped = wide && scope !== 'today';
  const scopedRows: ModelCostComparison[] = usingScoped ? scoped ?? [] : compare;
  const maxCost = Math.max(...scopedRows.map((c) => c.cost_cny), 1e-9);
  // 仅用于文案展示该范围「当前花费」，不再参与任何模型金额换算
  const targetCost = wide && scope === 'project' && activeProject ? activeProject.cost_cny : wide && scope === 'session' && activeSess ? activeSess.cost_cny : current?.cost_cny ?? 0;
  const sessionLabel = activeSess ? activeSess.title || activeSess.session : '';
  const todayCaption = `按今日真实 Token 量试算：输入 ${(inTok ?? 0) > 0 ? `${((inTok ?? 0) / 1e6).toFixed(2)}M` : '—'} · 输出 ${(outTok ?? 0) > 1e3 ? `${((outTok ?? 0) / 1e3).toFixed(1)}k` : '—'}，假设缓存命中率与当前一致；估算值，非官方报价。`;
  const scopeCaption = !wide
    ? todayCaption
    : scope === 'project' && activeProject
      ? `按项目「${projectShort(activeProject.project)}」下全部会话的真实 Token 量 × 基准价 × 各模型倍率重新试算（该范围当前花费 ${money(targetCost, pricing)}，${fmtInt(activeProject.turns)} 轮）；与今日所用模型无关，估算值，非官方报价。`
      : scope === 'session' && activeSess
        ? `按对话「${sessionLabel}」的真实 Token 量 × 基准价 × 各模型倍率重新试算（该对话当前花费 ${money(targetCost, pricing)}，${fmtInt(activeSess.turns)} 轮）；与今日所用模型无关，估算值，非官方报价。`
        : todayCaption;

  return (
    <div className={`glass-card compare-card${wide ? ' compare-card--wide' : ''}`} style={{ padding: wide ? '14px 16px' : '10px 12px' }}>
      <div className="row-between" style={{ marginBottom: 8, gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
        <div className="row gap-8" style={{ flexWrap: 'wrap', minWidth: 0 }}>
          <div className="row gap-6">
            <Sparkles size={13} className="t-accent" />
            <span style={{ fontWeight: 700, fontSize: wide ? '1rem' : '0.92rem', whiteSpace: 'nowrap' }}>换模型比价</span>
            <span className="chip" style={{ height: 17, fontSize: '0.68rem' }} title="以当前价目基准价 × 各模型倍率试算">
              {compare.length} 个模型
            </span>
          </div>
          {wide && (
            <div className="seg compare-scope-seg" role="group" aria-label="比价范围">
              <button type="button" data-active={scope === 'today'} onClick={() => setScope('today')}>
                今日
              </button>
              <button type="button" data-active={scope === 'project'} disabled={!projectOptions.length} onClick={() => setScope('project')} title={projectOptions.length ? '按项目历史消耗试算' : '暂无项目消耗数据'}>
                按项目
              </button>
              <button type="button" data-active={scope === 'session'} disabled={!sessionOptions.length} onClick={() => setScope('session')} title={sessionOptions.length ? '按对话消耗试算' : '暂无对话消耗数据'}>
                按对话
              </button>
            </div>
          )}
        </div>

        <div className="row gap-8" style={{ flexWrap: 'wrap', minWidth: 0 }}>
          {wide && scope === 'project' && activeProject && (
            <select
              className="select select--sm compare-target-select"
              value={activeProject.project}
              onChange={(e) => setProjectPick(e.target.value)}
              aria-label="选择要比价的项目"
            >
              {projectOptions.map((p) => (
                <option key={p.project} value={p.project}>
                  {projectShort(p.project)} · {money(p.cost_cny, pricing)}
                </option>
              ))}
            </select>
          )}
          {wide && scope === 'session' && activeSess && (
            <select
              className="select select--sm compare-target-select"
              value={activeSess.session}
              onChange={(e) => setSessionPick(e.target.value)}
              aria-label="选择要比价的对话"
            >
              {sessionOptions.map((s) => (
                <option key={s.session} value={s.session}>
                  {s.title || s.session} · {money(s.cost_cny, pricing)}
                </option>
              ))}
            </select>
          )}
          {(!wide || scope === 'today') && inTok !== undefined && outTok !== undefined && (
            <span className="mono tiny t-muted">
              in {(inTok / 1e6).toFixed(2)}M · out {(outTok / 1e3).toFixed(0)}k
            </span>
          )}
        </div>
      </div>

      {wide ? (
        usingScoped && scopedRows.length === 0 ? (
          <div className="tiny t-muted" style={{ padding: '10px 2px', textAlign: 'center' }}>
            {scopeLoading ? '正在按该范围真实 Token 量试算…' : '该范围暂无可试算的 Token 数据'}
          </div>
        ) : (
          <div className="cmp-grid">
          {scopedRows.map((c, idx) => {
            const w = Math.max(2, (c.cost_cny / maxCost) * 100);
            const saving = c.delta_cny < -1e-9;
            const extra = c.delta_cny > 1e-9;
            return (
              <div key={c.key} className="cmp-cell" data-current={c.is_current} title={`${c.name} · ${fmtMultiplier(c.multiplier)} · ${money(c.cost_cny, pricing)}`}>
                <div className="cmp-cell-head">
                  <span className="cmp-rank mono">{idx + 1}</span>
                  <span className="cmp-name truncate">{c.name}</span>
                  <span className="cmp-mult mono">{fmtMultiplier(c.multiplier)}</span>
                </div>
                <div className="cmp-bar">
                  <i style={{ width: `${w}%`, background: c.is_current ? 'rgb(var(--accent-rgb))' : 'rgb(var(--jade-rgb) / 0.65)' }} />
                </div>
                <div className="cmp-cell-foot">
                  <span className="cmp-cost mono">{money(c.cost_cny, pricing)}</span>
                  {c.is_current ? (
                    <span className="cmp-current">当前</span>
                  ) : saving ? (
                    <span className="cmp-delta cmp-save" title="相对当前模型节省">
                      <ArrowDownRight size={11} /> 省 {money(Math.abs(c.delta_cny), pricing)}
                    </span>
                  ) : extra ? (
                    <span className="cmp-delta cmp-extra" title="相对当前模型多花">
                      <ArrowUpRight size={11} /> 多 {money(c.delta_cny, pricing)}
                    </span>
                  ) : (
                    <span className="cmp-delta cmp-flat">
                      <Minus size={10} /> 持平
                    </span>
                  )}
                </div>
              </div>
            );
          })}
          </div>
        )
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          {compactRows.map((c) => {
            const w = Math.max(2, (c.cost_cny / maxCost) * 100);
            const saving = c.delta_cny < 0;
            return (
              <div key={c.key} className="row gap-6" style={{ padding: '4px 0' }}>
                <div style={{ width: 118, flex: 'none', minWidth: 0 }}>
                  <div className="truncate" style={{ fontSize: '0.8rem', fontWeight: c.is_current ? 700 : 500 }} title={c.name}>
                    {c.name}
                  </div>
                  <div style={{ height: 3, borderRadius: 2, background: 'rgb(var(--ink-rgb) / 0.07)', marginTop: 3, overflow: 'hidden' }}>
                    <div style={{ width: `${w}%`, height: '100%', borderRadius: 2, background: c.is_current ? 'rgb(var(--accent-rgb))' : 'rgb(var(--jade-rgb) / 0.65)' }} />
                  </div>
                </div>
                <span className="mono tiny" style={{ width: 42, flex: 'none', color: 'rgb(var(--muted-rgb))' }}>
                  {fmtMultiplier(c.multiplier)}
                </span>
                <span className="mono" style={{ width: 66, flex: 'none', textAlign: 'right', fontWeight: 600, fontSize: '0.8rem' }}>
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
      )}

      {!wide && compare.length > compactRows.length && (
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
      <div className="tiny t-muted" style={{ marginTop: 8 }}>
        {scopeCaption}
      </div>
    </div>
  );
}