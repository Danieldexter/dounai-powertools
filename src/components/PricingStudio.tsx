import { useEffect, useState } from 'react';
import { Plus, RotateCcw, Save, Trash2, BadgeDollarSign, CircleAlert } from 'lucide-react';
import type { PricingConfig, PricingModel, SnapshotPayload } from '../types';
import { usePowertoolsStore } from '../store/usePowertoolsStore';

type ModelsMap = Record<string, PricingModel>;

const EMPTY_MODEL: PricingModel = { input: 1, cache_input: 0.02, output: 4, peak_multiplier: 2, estimated_base: false };

function cloneModels(m: ModelsMap): ModelsMap {
  const out: ModelsMap = {};
  for (const [k, v] of Object.entries(m)) out[k] = { ...v };
  return out;
}

/** 可视化编辑 pricing.json：CNY/USD 汇率 + 未定价模型高亮一键补录 */
export function PricingStudio({ snapshot, wide = false }: { snapshot: SnapshotPayload; wide?: boolean }) {
  const savePricing = usePowertoolsStore((s) => s.savePricing);
  const toast = usePowertoolsStore((s) => s.toast);
  const p0 = snapshot.pricing;
  const [models, setModels] = useState<ModelsMap>(() => cloneModels(p0.models));
  const [currency, setCurrency] = useState<string>(p0.currency || 'CNY');
  const [fx, setFx] = useState<string>(String(p0.fx_rate ?? 7.2));
  const [newName, setNewName] = useState('');
  const [dirty, setDirty] = useState(false);

  // 后端快照更新（保存后/导入后）时同步
  useEffect(() => {
    setModels(cloneModels(p0.models));
    setCurrency(p0.currency || 'CNY');
    setFx(String(p0.fx_rate ?? 7.2));
    setDirty(false);
  }, [JSON.stringify(p0)]);

  const touch = (next: ModelsMap) => {
    setModels(next);
    setDirty(true);
  };
  const patchModel = (name: string, field: keyof PricingModel, value: number | boolean) => {
    const next = cloneModels(models);
    if (!next[name]) return;
    (next[name] as unknown as Record<string, number | boolean>)[field] = value;
    touch(next);
  };
  const markPriced = (name: string) => {
    const next = cloneModels(models);
    if (!next[name]) return;
    next[name].estimated_base = false;
    touch(next);
    toast('info', `已按基准价补录「${name}」，请核对单价后点击保存`);
  };
  const removeModel = (name: string) => {
    if (name === '*') {
      toast('warn', '「*」是兜底基准价，不能删除');
      return;
    }
    const next = cloneModels(models);
    delete next[name];
    touch(next);
  };
  const addModel = () => {
    const n = newName.trim();
    if (!n) return;
    if (models[n]) {
      toast('warn', `模型「${n}」已存在`);
      return;
    }
    const next = cloneModels(models);
    const fallback = models['*'];
    next[n] = { ...(fallback ?? EMPTY_MODEL), estimated_base: false };
    touch(next);
    setNewName('');
  };
  const reset = () => {
    setModels(cloneModels(p0.models));
    setCurrency(p0.currency || 'CNY');
    setFx(String(p0.fx_rate ?? 7.2));
    setDirty(false);
  };
  const save = () => {
    const fxNum = parseFloat(fx);
    if (!Number.isFinite(fxNum) || fxNum <= 0) {
      toast('error', '汇率必须为正数');
      return;
    }
    void savePricing(models, currency, fxNum);
    setDirty(false);
  };

  const names = Object.keys(models).sort((a, b) => {
    const ea = models[a].estimated_base ? 1 : 0;
    const eb = models[b].estimated_base ? 1 : 0;
    if (ea !== eb) return ea - eb;
    if (a === '*') return 1;
    if (b === '*') return -1;
    return a.localeCompare(b, 'zh-CN');
  });
  const unpriced = names.filter((n) => models[n].estimated_base);
  const symbol = currency === 'USD' ? '$' : '¥';

  return (
    <div className="glass-card" style={{ padding: wide ? '14px 16px' : '10px 12px' }}>
      <div className="row-between gap-8" style={{ marginBottom: 8, flexWrap: 'wrap' }}>
        <div className="row gap-6">
          <BadgeDollarSign size={14} className="t-accent" />
          <span style={{ fontWeight: 700, fontSize: wide ? '1rem' : '0.92rem' }}>模型价目表</span>
          <span className="chip" style={{ height: 17, fontSize: '0.68rem' }} title="单价单位：元 / 百万 token（内部按 CNY 存储）">
            {symbol} / 百万 tok
          </span>
          {dirty && (
            <span className="chip chip-amber" style={{ height: 17, fontSize: '0.68rem' }}>
              未保存
            </span>
          )}
        </div>
        <div className="row gap-5">
          <button type="button" className="btn" style={{ height: 24, fontSize: '0.78rem', padding: '0 7px' }} onClick={reset} disabled={!dirty} title="还原为已保存的价目">
            <RotateCcw size={11} /> 还原
          </button>
          <button type="button" className="btn btn-primary" style={{ height: 24, fontSize: '0.78rem', padding: '0 9px' }} onClick={save} disabled={!dirty}>
            <Save size={11} /> 保存价目
          </button>
        </div>
      </div>

      {/* 币种与汇率 */}
      <div className="row gap-8" style={{ flexWrap: 'wrap', marginBottom: 8 }}>
        <div className="seg" title="展示币种">
          <button type="button" data-active={currency === 'CNY'} onClick={() => { setCurrency('CNY'); setDirty(true); }}>
            CNY ¥
          </button>
          <button type="button" data-active={currency === 'USD'} onClick={() => { setCurrency('USD'); setDirty(true); }}>
            USD $
          </button>
        </div>
        <label className="row gap-4 tiny t-muted">
          1 USD =
          <input className="input input--num input--sm" style={{ width: 56 }} value={fx} onChange={(e) => { setFx(e.target.value); setDirty(true); }} inputMode="decimal" aria-label="汇率" />
          CNY
        </label>
        <span className="tiny t-muted" style={{ marginLeft: 'auto' }}>
          单价按 CNY 录入，切换 USD 仅影响展示换算
        </span>
      </div>

      {unpriced.length > 0 && (
        <div className="glass-inset row gap-6" style={{ padding: '6px 8px', marginBottom: 8, borderColor: 'rgb(var(--amber-rgb) / 0.35)' }}>
          <CircleAlert size={13} className="t-amber" style={{ flex: 'none' }} />
          <span className="tiny" style={{ color: 'rgb(var(--secondary-rgb))', lineHeight: 1.45 }}>
            <b>{unpriced.length}</b> 个模型尚无独立定价（当前按基准价占位估算）：{unpriced.slice(0, 3).map((n) => `「${n}」`).join('')}
            {unpriced.length > 3 ? ' 等' : ''}。点击对应行的「补录」确认单价。
          </span>
        </div>
      )}

      {/* 模型列表 */}
      {wide ? (
        <table className="tbl">
          <thead>
            <tr>
              <th>模型</th>
              <th style={{ textAlign: 'right' }}>输入</th>
              <th style={{ textAlign: 'right' }}>缓存读</th>
              <th style={{ textAlign: 'right' }}>输出</th>
              <th style={{ textAlign: 'right' }}>峰时倍率</th>
              <th>状态</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {names.map((name) => {
              const m = models[name];
              return (
                <tr key={name} className="row-hover" style={m.estimated_base ? { background: 'rgb(var(--amber-rgb) / 0.06)' } : undefined}>
                  <td style={{ fontWeight: 600 }}>{name}</td>
                  <td><NumCell value={m.input} onChange={(v) => patchModel(name, 'input', v)} /></td>
                  <td><NumCell value={m.cache_input} onChange={(v) => patchModel(name, 'cache_input', v)} /></td>
                  <td><NumCell value={m.output} onChange={(v) => patchModel(name, 'output', v)} /></td>
                  <td><NumCell value={m.peak_multiplier} onChange={(v) => patchModel(name, 'peak_multiplier', v)} /></td>
                  <td>
                    {m.estimated_base ? (
                      <button type="button" className="chip chip-amber" style={{ cursor: 'pointer', height: 20 }} onClick={() => markPriced(name)} title="按当前基准占位价确认定价">
                        未定价 · 点击补录
                      </button>
                    ) : (
                      <span className="chip chip-jade" style={{ height: 20 }}>已定价</span>
                    )}
                  </td>
                  <td style={{ textAlign: 'right' }}>
                    <button type="button" className="icon-btn icon-btn--sm" onClick={() => removeModel(name)} aria-label={`删除 ${name}`} title="删除该模型价目">
                      <Trash2 size={12} />
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          {names.map((name) => {
            const m = models[name];
            return (
              <div key={name} className="glass-inset" style={{ padding: '6px 7px', borderColor: m.estimated_base ? 'rgb(var(--amber-rgb) / 0.4)' : undefined }}>
                <div className="row-between gap-6">
                  <span className="truncate" style={{ fontWeight: 600, fontSize: '0.82rem' }} title={name}>
                    {name}
                  </span>
                  {m.estimated_base ? (
                    <button type="button" className="chip chip-amber" style={{ cursor: 'pointer', height: 18, fontSize: '0.66rem', flex: 'none' }} onClick={() => markPriced(name)}>
                      未定价 · 补录
                    </button>
                  ) : (
                    <button type="button" className="icon-btn icon-btn--sm" onClick={() => removeModel(name)} aria-label={`删除 ${name}`} style={{ flex: 'none' }}>
                      <Trash2 size={11} />
                    </button>
                  )}
                </div>
                <div className="row gap-5" style={{ marginTop: 4 }}>
                  <label className="tiny t-muted row gap-3">
                    入
                    <NumCell value={m.input} onChange={(v) => patchModel(name, 'input', v)} narrow />
                  </label>
                  <label className="tiny t-muted row gap-3">
                    缓
                    <NumCell value={m.cache_input} onChange={(v) => patchModel(name, 'cache_input', v)} narrow />
                  </label>
                  <label className="tiny t-muted row gap-3">
                    出
                    <NumCell value={m.output} onChange={(v) => patchModel(name, 'output', v)} narrow />
                  </label>
                  {wide && (
                    <label className="tiny t-muted row gap-3">
                      峰
                      <NumCell value={m.peak_multiplier} onChange={(v) => patchModel(name, 'peak_multiplier', v)} narrow />
                    </label>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* 新增模型 */}
      <div className="row gap-5" style={{ marginTop: 8 }}>
        <input className="input input--sm grow" placeholder="新增模型名（如 豆包 2.2 Turbo），默认沿用基准价" value={newName} onChange={(e) => setNewName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') addModel(); }} />
        <button type="button" className="btn" style={{ height: 24, fontSize: '0.78rem', padding: '0 8px' }} onClick={addModel}>
          <Plus size={12} /> 添加
        </button>
      </div>
      <div className="tiny t-muted" style={{ marginTop: 6, lineHeight: 1.45 }}>
        {snapshot.pricing.note || '单价单位：元 / 百万 token。估算值，非官方账单。'}
      </div>
    </div>
  );
}

function NumCell({ value, onChange, narrow = false }: { value: number; onChange: (v: number) => void; narrow?: boolean }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = () => {
    const v = parseFloat(text);
    if (Number.isFinite(v) && v >= 0) {
      onChange(v);
      if (v !== value) setText(String(v));
    } else {
      setText(String(value));
    }
  };
  return (
    <input
      className="input input--num input--sm"
      style={{ width: narrow ? 50 : 66, height: 22, fontSize: '0.76rem', padding: '0 4px' }}
      value={text}
      inputMode="decimal"
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
      }}
      aria-label="单价"
    />
  );
}