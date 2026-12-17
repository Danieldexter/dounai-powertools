import { useEffect, useRef, useState } from 'react';
import {
  Search,
  Download,
  ChevronRight,
  ChevronDown,
  AlertTriangle,
  Repeat,
  Minimize2,
  Loader2,
  X,
  Globe,
  FileText,
} from 'lucide-react';
import type { MdExportOptions, SearchHit, SnapshotPayload, TurnRow } from '../types';
import { usePowertoolsStore } from '../store/usePowertoolsStore';
import { fmtClock, fmtInt, flagLabel, money, parseHighlight, pct, pricePerM, roleLabel, compactTok } from '../lib/format';

function isAnomaly(t: TurnRow): boolean {
  return t.errored || t.flags.includes('error');
}
function isLoop(t: TurnRow): boolean {
  return t.flags.includes('loop');
}
function isCompress(t: TurnRow): boolean {
  return t.flags.includes('compress');
}

/** 明细页：搜索（当前/全局 FTS5）+ 筛选 + 导出 MD + 轮次抽屉（Set<seq> 保活） */
export function TurnList({ snapshot }: { snapshot: SnapshotPayload }) {
  const expanded = usePowertoolsStore((s) => s.expandedTurns);
  const toggleTurn = usePowertoolsStore((s) => s.toggleTurn);
  const turnFilter = usePowertoolsStore((s) => s.turnFilter);
  const setTurnFilter = usePowertoolsStore((s) => s.setTurnFilter);
  const searchQuery = usePowertoolsStore((s) => s.searchQuery);
  const setSearchQuery = usePowertoolsStore((s) => s.setSearchQuery);
  const searchScope = usePowertoolsStore((s) => s.searchScope);
  const setSearchScope = usePowertoolsStore((s) => s.setSearchScope);
  const searchResults = usePowertoolsStore((s) => s.searchResults);
  const searching = usePowertoolsStore((s) => s.searching);
  const clearSearch = usePowertoolsStore((s) => s.clearSearch);
  const exportMd = usePowertoolsStore((s) => s.exportMd);

  const [exportOpen, setExportOpen] = useState(false);
  const [opts, setOpts] = useState<MdExportOptions>({ include_tools: true, fold_tool_output: true, include_stats: true });
  const exportRef = useRef<HTMLDivElement | null>(null);

  const pricing = snapshot.pricing;
  const sid = snapshot.session?.session ?? null;
  const turns = snapshot.turns;
  const q = searchQuery.trim();

  // 防抖自动搜索（380ms）
  useEffect(() => {
    if (!q) return;
    const t = window.setTimeout(() => {
      void usePowertoolsStore.getState().runSearch();
    }, 380);
    return () => window.clearTimeout(t);
  }, [q, searchScope]);

  // 点击外部关闭导出选项
  useEffect(() => {
    if (!exportOpen) return;
    const onDoc = (e: MouseEvent) => {
      if (exportRef.current && !exportRef.current.contains(e.target as Node)) setExportOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [exportOpen]);

  const counts = {
    all: turns.length,
    anomaly: turns.filter(isAnomaly).length,
    loop: turns.filter(isLoop).length,
    compress: turns.filter(isCompress).length,
  };
  const filtered = turns
    .filter((t) => (turnFilter === 'all' ? true : turnFilter === 'anomaly' ? isAnomaly(t) : turnFilter === 'loop' ? isLoop(t) : isCompress(t)))
    .slice()
    .reverse();

  const filters: { key: typeof turnFilter; label: string; count: number }[] = [
    { key: 'all', label: '全部', count: counts.all },
    { key: 'anomaly', label: '异常与报错', count: counts.anomaly },
    { key: 'loop', label: '死循环嫌疑', count: counts.loop },
    { key: 'compress', label: '压缩', count: counts.compress },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {/* 搜索 + 导出工具栏 */}
      <div className="row gap-6" style={{ position: 'relative' }}>
        <div style={{ position: 'relative', flex: '1 1 auto', minWidth: 0 }}>
          <Search size={13} style={{ position: 'absolute', left: 9, top: '50%', transform: 'translateY(-50%)', color: 'rgb(var(--muted-rgb))', pointerEvents: 'none' }} />
          <input
            className="input"
            style={{ paddingLeft: 26, paddingRight: q ? 26 : 8, height: 30 }}
            placeholder={searchScope === 'session' ? '搜索当前会话…' : '全局全文搜索（FTS5）…'}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void usePowertoolsStore.getState().runSearch();
              if (e.key === 'Escape') clearSearch();
            }}
            aria-label="搜索历史消息"
          />
          {q && (
            <button type="button" className="icon-btn icon-btn--sm" style={{ position: 'absolute', right: 3, top: '50%', transform: 'translateY(-50%)' }} onClick={clearSearch} aria-label="清空搜索">
              <X size={12} />
            </button>
          )}
        </div>
        <div className="seg" title="搜索范围：当前会话 / 全局历史">
          <button type="button" data-active={searchScope === 'session'} onClick={() => setSearchScope('session')}>
            当前
          </button>
          <button type="button" data-active={searchScope === 'global'} onClick={() => setSearchScope('global')}>
            全局
          </button>
        </div>
        <div ref={exportRef} style={{ position: 'relative', flex: 'none' }}>
          <button
            type="button"
            className="btn btn-primary"
            style={{ height: 30, padding: '0 9px', gap: 4 }}
            title="导出当前会话为 Markdown（点击右侧箭头设置选项）"
            onClick={() => {
              if (!exportOpen && sid) {
                // 直接导出默认选项；箭头展开可改选项
                void exportMd(sid, opts);
              }
            }}
          >
            <Download size={13} />
            导出 MD
          </button>
          <button
            type="button"
            className="btn btn-primary"
            style={{ height: 30, width: 20, padding: 0, marginLeft: -5, borderTopLeftRadius: 0, borderBottomLeftRadius: 0 }}
            aria-label="导出选项"
            onClick={() => setExportOpen((v) => !v)}
          >
            <ChevronDown size={12} />
          </button>
          {exportOpen && (
            <div className="pop fade-up" style={{ right: 0, top: 34, width: 206 }}>
              <div style={{ fontWeight: 700, fontSize: '0.84rem', marginBottom: 6 }}>导出 Markdown 选项</div>
              {(
                [
                  ['include_tools', '包含工具调用与结果'],
                  ['fold_tool_output', '工具结果折叠为 <details>'],
                  ['include_stats', '顶部统计头（模型/费用/压缩）'],
                ] as [keyof MdExportOptions, string][]
              ).map(([k, label]) => (
                <label key={k} className="row gap-6" style={{ padding: '3px 0', fontSize: '0.8rem', cursor: 'pointer' }}>
                  <input type="checkbox" checked={Boolean(opts[k])} onChange={(e) => setOpts({ ...opts, [k]: e.target.checked })} />
                  <span>{label}</span>
                </label>
              ))}
              <button
                type="button"
                className="btn btn-primary"
                style={{ width: '100%', height: 26, marginTop: 6 }}
                disabled={!sid}
                onClick={() => {
                  if (sid) {
                    setExportOpen(false);
                    void exportMd(sid, opts);
                  }
                }}
              >
                <FileText size={12} /> 导出当前会话 .md
              </button>
            </div>
          )}
        </div>
      </div>

      {/* 搜索结果显示 */}
      {q ? (
        <div>
          <div className="row-between" style={{ marginBottom: 6 }}>
            <span className="tiny t-muted">
              {searching ? (
                <span className="row gap-4">
                  <Loader2 size={11} className="spin-slow" /> 正在搜索「{q}」…
                </span>
              ) : (
                <>
                  {searchScope === 'global' ? <Globe size={11} style={{ display: 'inline', verticalAlign: -1 }} /> : <Search size={11} style={{ display: 'inline', verticalAlign: -1 }} />} 找到 <b className="t-ink">{searchResults?.length ?? 0}</b> 条包含「{q}」的消息
                </>
              )}
            </span>
            <button type="button" className="btn btn-ghost" style={{ height: 20, fontSize: '0.74rem', padding: '0 6px' }} onClick={clearSearch}>
              返回明细
            </button>
          </div>
          {!searching && searchResults && searchResults.length === 0 && (
            <div className="glass-inset t-muted tiny" style={{ padding: '12px 10px', textAlign: 'center' }}>
              没有匹配「{q}」的历史消息。试试更短的关键词（1~2 个字会自动走模糊匹配）。
            </div>
          )}
          {searchResults?.map((h, i) => <SearchHitItem key={`${h.session_id}-${h.agent_id}-${h.turn_seq}-${i}`} hit={h} showSession={searchScope === 'global'} />)}
        </div>
      ) : (
        <>
          {/* 筛选芯片 */}
          <div className="row gap-5" style={{ flexWrap: 'wrap' }}>
            {filters.map((f) => (
              <button
                key={f.key}
                type="button"
                className={`chip ${turnFilter === f.key ? 'chip-accent' : ''}`}
                style={{ cursor: 'pointer', height: 22, fontWeight: turnFilter === f.key ? 600 : 500 }}
                onClick={() => setTurnFilter(f.key)}
                data-active={turnFilter === f.key}
              >
                {f.label}
                <span className="mono" style={{ opacity: 0.75 }}>
                  {f.count}
                </span>
              </button>
            ))}
          </div>

          {filtered.length === 0 && (
            <div className="glass-inset t-muted tiny" style={{ padding: '16px 10px', textAlign: 'center' }}>
              {turns.length === 0 ? '暂无轮次数据：等待豆包工作产生新的对话记录。' : '当前筛选条件下没有轮次。'}
            </div>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {filtered.map((t) => {
              const open = expanded.includes(t.seq);
              return (
                <div key={t.seq}>
                  <TurnItem turn={t} open={open} pricing={pricing} onToggle={() => toggleTurn(t.seq)} />
                  {open && <TurnDrawer turn={t} pricing={pricing} cacheHitRate={snapshot.settings.cache_hit_rate} />}
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

function barColor(t: TurnRow): string {
  if (t.errored || t.flags.includes('error') || t.flags.includes('compress')) return 'rgb(var(--coral-rgb))';
  if (t.flags.includes('loop')) return 'rgb(var(--amber-rgb))';
  return 'rgb(var(--jade-rgb))';
}

function SearchHitItem({ hit, showSession }: { hit: SearchHit; showSession: boolean }) {
  const parts = parseHighlight(hit.snippet);
  return (
    <div className="hit">
      <div className="row gap-5" style={{ flexWrap: 'wrap' }}>
        <span className={`chip ${hit.role === 'assistant' ? 'chip-accent' : hit.role === 'tool' ? '' : 'chip-jade'}`} style={{ height: 17, fontSize: '0.68rem' }}>
          {roleLabel(hit.role)}
        </span>
        <span className="mono tiny t-muted">#{hit.turn_seq}</span>
        {showSession && (
          <span className="chip" style={{ height: 17, fontSize: '0.68rem', maxWidth: 150 }}>
            <span className="truncate">{hit.session_id}</span>
          </span>
        )}
        {hit.tools && <span className="tool-chip">🔧 {hit.tools}</span>}
      </div>
      <div className="hit-snippet">
        {parts.map((p, i) => (p.hl ? <mark key={i} className="hl">{p.text}</mark> : <span key={i}>{p.text}</span>))}
      </div>
    </div>
  );
}

function TurnItem({ turn: t, open, pricing, onToggle }: { turn: TurnRow; open: boolean; pricing: SnapshotPayload['pricing']; onToggle: () => void }) {
  return (
    <button type="button" className="turn-row" data-open={open} onClick={onToggle} aria-expanded={open}>
      <span className="turn-bar" style={{ background: barColor(t) }} />
      <div className="grow">
        <div className="row gap-5">
          <span className="mono" style={{ fontSize: '0.78rem', fontWeight: 600 }}>
            #{t.seq}
          </span>
          <span className="mono tiny t-muted">{fmtClock(t.ts)}</span>
          {t.flags.includes('compress') && (
            <span className="chip chip-coral" style={{ height: 17, fontSize: '0.66rem', padding: '0 5px' }}>
              <Minimize2 size={9} /> 压缩
            </span>
          )}
          {t.flags.includes('loop') && (
            <span className="chip chip-amber" style={{ height: 17, fontSize: '0.66rem', padding: '0 5px' }}>
              <Repeat size={9} /> 死循环?
            </span>
          )}
          {(t.errored || t.flags.includes('error')) && (
            <span className="chip chip-coral" style={{ height: 17, fontSize: '0.66rem', padding: '0 5px' }}>
              <AlertTriangle size={9} /> 报错
            </span>
          )}
          <span className="grow" />
          <span className="mono" style={{ fontSize: '0.78rem', fontWeight: 600, color: 'rgb(var(--secondary-rgb))' }}>
            {money(t.cost_cny, pricing)}
          </span>
          <ChevronRight size={13} className="t-muted" style={{ transform: open ? 'rotate(90deg)' : 'none', transition: 'transform .15s', flex: 'none' }} />
        </div>
        <div className="clamp-2" style={{ fontSize: '0.84rem', margin: '3px 0 4px', lineHeight: 1.42, color: 'rgb(var(--ink-rgb))' }}>
          {t.summary || '（无文本回复）'}
        </div>
        <div className="row gap-4" style={{ flexWrap: 'wrap' }}>
          {t.tool_list.map(([name, count]) => (
            <span key={name} className="tool-chip">
              {name}
              <b>×{count}</b>
            </span>
          ))}
          <span className="mono tiny t-muted" style={{ marginLeft: 'auto' }}>
            in {compactTok(t.in_tok)} · out {compactTok(t.out_tok)}
          </span>
        </div>
      </div>
    </button>
  );
}

/** 展开抽屉：新增输入 / 缓存命中 / 模型输出 三格 + 真正接入 cache_input 的透明计费算式 */
function TurnDrawer({ turn: t, pricing, cacheHitRate }: { turn: TurnRow; pricing: SnapshotPayload['pricing']; cacheHitRate: number }) {
  const uncached = Math.max(0, t.in_tok - t.cache_in_tok);
  const rate = t.cache_hit_pct ?? (t.in_tok > 0 ? (t.cache_in_tok / t.in_tok) * 100 : null);
  return (
    <div className="turn-drawer">
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 }}>
        <div className="glass-inset" style={{ padding: '6px 7px' }}>
          <div className="tiny t-muted">新增输入</div>
          <div className="mono" style={{ fontWeight: 700, fontSize: '0.9rem' }}>
            {fmtInt(t.in_tok)}
          </div>
          <div className="tiny t-muted" style={{ lineHeight: 1.35 }}>
            未缓存 {fmtInt(uncached)}
            <br />
            缓存读 {fmtInt(t.cache_in_tok)}
          </div>
        </div>
        <div className="glass-inset" style={{ padding: '6px 7px' }}>
          <div className="tiny t-muted">缓存命中</div>
          <div className="mono t-jade" style={{ fontWeight: 700, fontSize: '0.9rem' }}>
            {pct(rate, 0)}
          </div>
          <div className="tiny t-muted" style={{ lineHeight: 1.35 }}>
            省费 <b className="mono t-jade">{money(t.saved_cny, pricing)}</b>
            <br />
            {t.estimated_cache ? `估算值（${Math.round(cacheHitRate * 100)}%）` : '显式缓存字段'}
          </div>
        </div>
        <div className="glass-inset" style={{ padding: '6px 7px' }}>
          <div className="tiny t-muted">模型输出</div>
          <div className="mono" style={{ fontWeight: 700, fontSize: '0.9rem' }}>
            {fmtInt(t.out_tok)}
          </div>
          <div className="tiny t-muted" style={{ lineHeight: 1.35 }}>
            单价 {pricePerM(t.output_price, pricing)}
            <br />
            倍率 {t.multiplier}x
          </div>
        </div>
      </div>

      <div className="glass-inset mono" style={{ marginTop: 7, padding: '6px 8px', fontSize: '0.7rem', lineHeight: 1.6, wordBreak: 'break-word', userSelect: 'text' }}>
        <span className="t-muted">计费 = </span>({fmtInt(uncached)} × {pricePerM(t.input_price, pricing)} + {fmtInt(t.cache_in_tok)} × {pricePerM(t.cache_price, pricing)} + {fmtInt(t.out_tok)} × {pricePerM(t.output_price, pricing)}) ÷ 10⁶ × {t.multiplier}
        <span className="t-muted"> = </span>
        <b style={{ color: 'rgb(var(--accent-rgb))' }}>{money(t.cost_cny, pricing)}</b>
      </div>

      <div className="row gap-5" style={{ marginTop: 6, flexWrap: 'wrap' }}>
        <span className="chip" style={{ height: 18, fontSize: '0.68rem' }}>
          {t.model ?? '未知模型'}
        </span>
        {t.estimated_cache && (
          <span className="chip chip-amber" style={{ height: 18, fontSize: '0.68rem' }} title="trajectory 无显式缓存字段，按设置中的参考命中率估算">
            估算缓存
          </span>
        )}
        {t.flags.map((f) => (
          <span key={f} className={`chip ${f === 'loop' ? 'chip-amber' : f === 'compress' ? 'chip-coral' : 'chip-coral'}`} style={{ height: 18, fontSize: '0.68rem' }}>
            {flagLabel(f)}
          </span>
        ))}
        <span className="tiny t-muted" style={{ marginLeft: 'auto' }}>
          估算值，非官方账单
        </span>
      </div>
    </div>
  );
}