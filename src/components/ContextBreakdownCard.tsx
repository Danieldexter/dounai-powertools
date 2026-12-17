import { Stethoscope, X, ArrowUpRight } from 'lucide-react';
import type { SnapshotPayload } from '../types';
import { PrismBar, segColorVar } from './common';
import { compactTok, fmtInt, pct } from '../lib/format';
import { usePowertoolsStore } from '../store/usePowertoolsStore';
import { setWindowMode } from '../lib/api';

/** 上下文窗口卡：官方分段拆解 + 剩余空间 + 最近一轮缓存复用/新增输入 + 子智能体上下文列表 */
export function ContextBreakdownCard({ snapshot }: { snapshot: SnapshotPayload }) {
  const auditOpen = usePowertoolsStore((s) => s.auditOpen);
  const setAuditOpen = usePowertoolsStore((s) => s.setAuditOpen);
  const setDashView = usePowertoolsStore((s) => s.setDashView);
  const sess = snapshot.session;
  const cv = sess?.context;
  const audit = snapshot.context_audit;
  if (!sess || !cv) return null;
  const pctVal = cv.pct ?? 0;
  const nearLimit = pctVal >= 75;
  const sourceLabel = cv.source === 'official' ? '官方' : cv.source === 'cached_official' ? '官方缓存' : '本地估算';
  const sourceCls = cv.source === 'estimate' ? 'chip-amber' : 'chip-jade';
  const total = Math.max(1, cv.total);
  const used = Math.max(0, cv.used);
  const remaining = Math.max(0, cv.total - cv.used);
  const remainingPct = Math.max(0, Math.min(100, (remaining / total) * 100));

  // 最近一轮输入：缓存复用 vs 本步新增
  const lastTurn = snapshot.turns.length ? snapshot.turns[snapshot.turns.length - 1] : null;
  const turnIn = lastTurn?.in_tok ?? 0;
  const reuseTok = lastTurn ? Math.max(0, Math.min(turnIn, lastTurn.cache_in_tok || 0)) : 0;
  const newTok = Math.max(0, turnIn - reuseTok);
  const reusePct = turnIn > 0 ? (reuseTok / turnIn) * 100 : null;
  const newPct = turnIn > 0 ? (newTok / turnIn) * 100 : null;

  // 当前会话子智能体的上下文占用（本地估算/缓存值）
  const subs = snapshot.active_agents
    .filter((a) => !a.is_main && a.session_id === sess.session && (a.context_tokens ?? 0) > 0)
    .sort((a, b) => (b.context_tokens ?? 0) - (a.context_tokens ?? 0));

  return (
    <div className="glass-card" style={{ padding: '10px 12px 11px', position: 'relative' }}>
      <div className="row-between" style={{ marginBottom: 8, gap: 8 }}>
        <div className="row gap-6" style={{ minWidth: 0 }}>
          <span style={{ fontWeight: 700, fontSize: '1.06rem', whiteSpace: 'nowrap' }}>上下文窗口</span>
          <span className={`chip ${sourceCls}`} style={{ height: 19, fontSize: '0.7rem', whiteSpace: 'nowrap' }} title={cv.source === 'cached_official' ? '官方数值来自 2 小时内的缓存快照' : cv.source === 'estimate' ? '尚未捕获到官方上下文窗口数值，按本地估算' : '来自豆包工作 IndexedDB 的官方上下文窗口拆解'}>
            {sourceLabel}
          </span>
        </div>
        <div className="row gap-5" style={{ flex: 'none' }}>
          {audit && (
            <button
              type="button"
              className={`chip ${nearLimit ? 'chip-coral' : 'chip-amber'}`}
              style={{ cursor: 'pointer', height: 22, fontWeight: 600, fontSize: '0.76rem' }}
              onClick={() => setAuditOpen(!auditOpen)}
              title="上下文体检：查看占用大头与瘦身建议"
            >
              <Stethoscope size={12} />
              体检
            </button>
          )}
          <span className="mono" style={{ fontWeight: 700, fontSize: '1.05rem', color: nearLimit ? 'rgb(var(--coral-rgb))' : 'rgb(var(--ink-rgb))' }}>
            {pct(cv.pct)}
          </span>
        </div>
      </div>

      <div className="row-between gap-8" style={{ marginBottom: 6 }}>
        <span className="tiny t-muted">
          已使用 <b className="mono" style={{ color: 'rgb(var(--ink-rgb))' }}>{compactTok(cv.used)}</b> / {compactTok(cv.total)}
        </span>
        <span className="tiny t-muted">
          剩余空间 <b className="mono" style={{ color: 'rgb(var(--ink-rgb))' }}>{compactTok(remaining)}</b>（{pct(remainingPct)}）
        </span>
      </div>

      <PrismBar segments={cv.segments} total={cv.total} height={10} />

      <div style={{ display: 'grid', gridTemplateColumns: cv.segments.length >= 4 ? 'repeat(4, 1fr)' : `repeat(${cv.segments.length}, 1fr)`, gap: 6, marginTop: 9 }}>
        {cv.segments.map((seg) => (
          <div key={seg.key} style={{ minWidth: 0 }}>
            <div className="row gap-4">
              <span className="seg-dot" style={{ background: segColorVar(seg.key) }} />
              <span className="truncate" style={{ fontSize: '0.76rem', color: 'rgb(var(--muted-rgb))' }}>
                {seg.name}
              </span>
            </div>
            <div className="mono" style={{ fontSize: '0.88rem', fontWeight: 600, marginTop: 2 }}>
              {compactTok(seg.tokens)}
              <span style={{ fontWeight: 400, fontSize: '0.7rem', color: 'rgb(var(--muted-rgb))', marginLeft: 3 }}>tok</span>
            </div>
            <div style={{ fontSize: '0.7rem', color: 'rgb(var(--muted-rgb))' }}>占窗口 {((seg.tokens / total) * 100).toFixed(1)}%</div>
          </div>
        ))}
      </div>

      {/* 最近一轮输入构成 */}
      {lastTurn && turnIn > 0 && (
        <div style={{ marginTop: 10, paddingTop: 8, borderTop: '1px dashed rgb(var(--ink-rgb) / 0.1)' }}>
          <div className="row-between" style={{ marginBottom: 5 }}>
            <span className="tiny t-muted" style={{ fontWeight: 600 }}>最近一轮输入构成</span>
            <span className="chip" style={{ height: 18, fontSize: '0.68rem' }}>{lastTurn.estimated_cache ? '估算' : '客户端缓存数据'}</span>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <div>
              <div className="row-between" style={{ gap: 4 }}>
                <span className="tiny" style={{ color: 'rgb(var(--jade-rgb))', fontWeight: 600, whiteSpace: 'nowrap' }}>缓存复用</span>
                <span className="mono tiny" style={{ fontWeight: 700, whiteSpace: 'nowrap' }}>{reusePct !== null ? pct(reusePct, 1) : '—'}</span>
              </div>
              <div className="progress progress--jade" style={{ height: 5, marginTop: 4 }}>
                <i style={{ width: `${Math.max(2, reusePct ?? 0)}%` }} />
              </div>
              <div className="mono tiny t-muted" style={{ marginTop: 3 }}>{compactTok(reuseTok)} tok</div>
            </div>
            <div>
              <div className="row-between" style={{ gap: 4 }}>
                <span className="tiny" style={{ color: 'rgb(var(--amber-rgb))', fontWeight: 600, whiteSpace: 'nowrap' }}>本步新增</span>
                <span className="mono tiny" style={{ fontWeight: 700, whiteSpace: 'nowrap' }}>{newPct !== null ? pct(newPct, 1) : '—'}</span>
              </div>
              <div className="progress progress--amber" style={{ height: 5, marginTop: 4 }}>
                <i style={{ width: `${Math.max(2, newPct ?? 0)}%` }} />
              </div>
              <div className="mono tiny t-muted" style={{ marginTop: 3 }}>{compactTok(newTok)} tok</div>
            </div>
          </div>
        </div>
      )}

      {/* 子智能体上下文 */}
      {subs.length > 0 && (
        <div style={{ marginTop: 10, paddingTop: 8, borderTop: '1px dashed rgb(var(--ink-rgb) / 0.1)' }}>
          <div className="row-between" style={{ marginBottom: 6 }}>
            <span className="tiny t-muted" style={{ fontWeight: 600 }}>子智能体上下文</span>
            <span className="chip" style={{ height: 18, fontSize: '0.68rem' }}>{subs.length} 个</span>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {subs.slice(0, 3).map((a) => {
              const ct = a.context_tokens ?? 0;
              const cl = a.context_limit && a.context_limit > 0 ? a.context_limit : cv.total;
              const cp = a.context_pct ?? (cl > 0 ? (ct / cl) * 100 : 0);
              return (
                <div key={`${a.session_id}:${a.agent_id}`} style={{ minWidth: 0 }}>
                  <div className="row-between gap-6">
                    <span className="truncate" style={{ fontSize: '0.8rem', fontWeight: 600, minWidth: 0 }} title={a.role_hint || a.agent_id}>
                      {a.role_hint || a.agent_id}
                    </span>
                    <span className="mono tiny" style={{ flex: 'none', fontWeight: 700, color: cp >= 75 ? 'rgb(var(--coral-rgb))' : cp >= 50 ? 'rgb(var(--amber-rgb))' : 'rgb(var(--ink-rgb))' }}>
                      {pct(cp, 1)}
                    </span>
                  </div>
                  <div className="row-between gap-6" style={{ marginTop: 2 }}>
                    <span className="mono tiny t-muted truncate">{compactTok(ct)} / {compactTok(cl)}</span>
                    {a.model && <span className="tiny t-muted truncate" style={{ maxWidth: 120 }}>{a.model}</span>}
                  </div>
                  <div className="progress" style={{ height: 4, marginTop: 3 }}>
                    <i style={{ width: `${Math.max(2, Math.min(100, cp))}%`, background: cp >= 75 ? 'rgb(var(--coral-rgb))' : cp >= 50 ? 'rgb(var(--amber-rgb))' : 'rgb(var(--accent-rgb))' }} />
                  </div>
                </div>
              );
            })}
            {subs.length > 3 && <span className="tiny t-muted">另有 {subs.length - 3} 个子智能体，见「会话与子智能体」</span>}
          </div>
        </div>
      )}

      <div className="row-between" style={{ marginTop: 9, paddingTop: 7, borderTop: '1px dashed rgb(var(--ink-rgb) / 0.1)' }}>
        <span className="tiny t-muted mono">
          {fmtInt(cv.used)} / {fmtInt(cv.total)} tok
        </span>
        <span className="row gap-4 tiny" style={{ color: 'rgb(var(--jade-rgb))', fontWeight: 600 }} title="按估算缓存命中率折算的缓存省费比例">
          <span className="dot dot--running" style={{ width: 6, height: 6, boxShadow: 'none' }} />
          缓存命中 {cv.cache_hit_pct !== null ? pct(cv.cache_hit_pct, 0) : '—'}
        </span>
      </div>

      {auditOpen && audit && (
        <div className="pop fade-up" style={{ left: 10, right: 10, top: 42, padding: 11 }}>
          <div className="row-between gap-6" style={{ marginBottom: 6 }}>
            <span className="row gap-5" style={{ fontWeight: 700, fontSize: '0.88rem' }}>
              <Stethoscope size={13} className={nearLimit ? 't-coral' : 't-amber'} />
              上下文体检 · 前 3 大占用元凶
            </span>
            <button type="button" className="icon-btn icon-btn--sm" onClick={() => setAuditOpen(false)} aria-label="关闭体检">
              <X size={13} />
            </button>
          </div>
          <div className="row gap-6" style={{ marginBottom: 7 }}>
            <span className="t-muted tiny">当前占用</span>
            <span className="mono" style={{ fontWeight: 700 }}>
              {pct(audit.context_pct ?? pctVal)}
            </span>
            <span className="t-muted tiny">
              · 死循环 {audit.loops} · 报错 {audit.errors} · 压缩 {audit.compacts}
            </span>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            {audit.suspects.slice(0, 3).map((sp, i) => (
              <div key={i} className="glass-inset row gap-6" style={{ padding: '5px 7px' }}>
                <span className="chip" style={{ height: 17, fontSize: '0.68rem', flex: 'none' }}>
                  {sp.kind === 'tool_result' ? '工具输出' : sp.kind === 'memory' ? '记忆' : sp.kind === 'message' ? '消息' : '系统文件'}
                </span>
                <span className="truncate grow" style={{ fontSize: '0.8rem' }} title={`${sp.label} — ${sp.detail}`}>
                  {sp.label}
                </span>
                <span className="mono tiny" style={{ fontWeight: 600, flex: 'none' }}>
                  {compactTok(sp.tokens)} tok
                </span>
              </div>
            ))}
            {audit.suspects.length === 0 && <span className="tiny t-muted">未发现明显可疑的大块占用。</span>}
          </div>
          {audit.suggestions[0] && (
            <div className="tiny t-sec" style={{ marginTop: 7, lineHeight: 1.5 }}>
              💡 {audit.suggestions[0]}
            </div>
          )}
          <div className="row-between" style={{ marginTop: 8 }}>
            <span className="tiny t-muted">{audit.suspects.length > 3 ? `另有 ${audit.suspects.length - 3} 项见完整报告` : '数据来自本地只读解析'}</span>
            <button
              type="button"
              className="btn btn-ghost"
              style={{ height: 22, fontSize: '0.76rem', padding: '0 6px', color: 'rgb(var(--accent-rgb))' }}
              onClick={() => {
                setAuditOpen(false);
                setDashView('anomalies');
                void setWindowMode('dashboard');
              }}
            >
              完整报告 <ArrowUpRight size={12} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}