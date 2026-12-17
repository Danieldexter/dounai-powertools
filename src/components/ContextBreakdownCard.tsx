import { Stethoscope, X, ArrowUpRight } from 'lucide-react';
import type { SnapshotPayload } from '../types';
import { PrismBar, segColorVar } from './common';
import { compactTok, fmtInt, pct } from '../lib/format';
import { usePowertoolsStore } from '../store/usePowertoolsStore';
import { setWindowMode } from '../lib/api';

/** 官方上下文 4 段拆解卡：10px 棱镜条 + 图例 + 缓存命中 + 体检入口 */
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
  const used = Math.max(1, cv.used);

  return (
    <div className="glass-card" style={{ padding: '10px 12px 11px', position: 'relative' }}>
      <div className="row-between" style={{ marginBottom: 8 }}>
        <div className="row gap-6">
          <span style={{ fontWeight: 700, fontSize: '0.92rem' }}>上下文 4 段拆解</span>
          <span className={`chip ${sourceCls}`} style={{ height: 17, fontSize: '0.68rem' }} title={cv.source === 'cached_official' ? '官方数值来自 2 小时内的缓存快照' : cv.source === 'estimate' ? '尚未捕获到官方上下文窗口数值，按本地估算' : '来自豆包工作 IndexedDB 的官方上下文窗口拆解'}>
            {sourceLabel}
          </span>
        </div>
        <div className="row gap-5">
          {audit && (
            <button
              type="button"
              className={`chip ${nearLimit ? 'chip-coral' : 'chip-amber'}`}
              style={{ cursor: 'pointer', height: 20, fontWeight: 600 }}
              onClick={() => setAuditOpen(!auditOpen)}
              title="上下文体检：查看占用大头与瘦身建议"
            >
              <Stethoscope size={11} />
              体检
            </button>
          )}
          <span className="mono" style={{ fontWeight: 700, fontSize: '0.98rem', color: nearLimit ? 'rgb(var(--coral-rgb))' : 'rgb(var(--ink-rgb))' }}>
            {pct(cv.pct)}
          </span>
        </div>
      </div>

      <PrismBar segments={cv.segments} total={cv.total} height={10} />

      <div style={{ display: 'grid', gridTemplateColumns: cv.segments.length >= 4 ? 'repeat(4, 1fr)' : `repeat(${cv.segments.length}, 1fr)`, gap: 6, marginTop: 9 }}>
        {cv.segments.map((seg) => (
          <div key={seg.key} style={{ minWidth: 0 }}>
            <div className="row gap-4">
              <span className="seg-dot" style={{ background: segColorVar(seg.key) }} />
              <span className="truncate" style={{ fontSize: '0.74rem', color: 'rgb(var(--muted-rgb))' }}>
                {seg.name}
              </span>
            </div>
            <div className="mono" style={{ fontSize: '0.86rem', fontWeight: 600, marginTop: 2 }}>
              {compactTok(seg.tokens)}
              <span style={{ fontWeight: 400, fontSize: '0.7rem', color: 'rgb(var(--muted-rgb))', marginLeft: 3 }}>tok</span>
            </div>
            <div style={{ fontSize: '0.68rem', color: 'rgb(var(--muted-rgb))' }}>占 {((seg.tokens / used) * 100).toFixed(1)}%</div>
          </div>
        ))}
      </div>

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