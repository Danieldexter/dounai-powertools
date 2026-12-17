import type { CSSProperties } from 'react';
import { usePowertoolsStore } from '../store/usePowertoolsStore';
import { isTauri, setWindowMode } from '../lib/api';
import { PrismBar } from '../components/common';
import { PetAvatar, derivePetState, useBlink } from '../components/PetRig';
import { modelShort } from '../components/SpineHeader';
import { fmtMultiplier, fmtPoints, pointsOf, pct } from '../lib/format';

/** 胶囊悬浮窗 340×52：迷你情绪头像 + 模型倍率 + 4 色棱镜条 + 上下文百分比 / 今日花费 */
export function PillWindow() {
  const snapshot = usePowertoolsStore((s) => s.snapshot);
  const pet = derivePetState(snapshot);
  const blink = useBlink(pet.mood !== 'sleep');
  const shellStyle: CSSProperties = isTauri
    ? { width: '100vw', height: '100vh', borderRadius: 16 }
    : { width: '100%', height: '100%', borderRadius: 18 };
  const ctx = snapshot?.session?.context ?? null;
  const pctVal = ctx?.pct ?? null;
  const pctColor = pctVal === null ? 'rgb(var(--muted-rgb))' : pctVal >= 75 ? 'rgb(var(--coral-rgb))' : pctVal >= 50 ? 'rgb(var(--amber-rgb))' : 'rgb(var(--jade-rgb))';

  const body = (
    <div className="glass-shell" style={{ ...shellStyle, display: 'flex', alignItems: 'center', gap: 8, padding: '0 10px' }}>
      <div style={{ flex: 'none', position: 'relative', display: 'flex' }} className={pet.shaking ? 'pet-shake' : undefined}>
        <PetAvatar mood={pet.mood} eyes={pet.mood === 'sleep' ? 'closed' : blink} size={28} />
      </div>
      <div className="grow" style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 3 }}>
        <div className="row gap-5" style={{ minWidth: 0 }}>
          <span className="truncate" style={{ fontWeight: 700, fontSize: '0.78rem', lineHeight: 1.1 }}>
            {snapshot ? modelShort(snapshot) : '等待会话'}
          </span>
          {snapshot && (
            <span className="mono-pill" style={{ height: 15, fontSize: '0.64rem', padding: '0 5px', flex: 'none' }}>
              {fmtMultiplier(snapshot.multiplier)}
            </span>
          )}
          <span className="grow" />
          <span className="mono" style={{ fontSize: '0.74rem', fontWeight: 700, color: pctColor, flex: 'none' }} title="上下文占用">
            {pctVal === null ? '—' : pct(pctVal, 0)}
          </span>
        </div>
        {snapshot?.session ? (
          <PrismBar segments={snapshot.session.context.segments} total={snapshot.session.context.total} height={4} />
        ) : (
          <div style={{ height: 4, borderRadius: 2, background: 'rgb(var(--ink-rgb) / 0.08)' }} />
        )}
      </div>
      <div style={{ flex: 'none', textAlign: 'right', lineHeight: 1.12, paddingLeft: 2 }}>
        <div className="mono" style={{ fontSize: '0.78rem', fontWeight: 700 }}>
          {snapshot ? fmtPoints(pointsOf(snapshot.cost.today_cny, snapshot.settings.points_per_cny)) : '—'}
        </div>
        <div className="tiny t-muted" style={{ fontSize: '0.62rem' }}>
          点 · 今日
        </div>
      </div>
    </div>
  );

  const clickable = (
    <div
      style={{ width: '100%', height: '100%', cursor: 'pointer' }}
      role="button"
      tabIndex={0}
      title={pet.title + ' · 点击展开面板'}
      onClick={(e) => {
        e.stopPropagation();
        void setWindowMode('panel');
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') void setWindowMode('panel');
      }}
    >
      {body}
    </div>
  );

  if (isTauri) return clickable;
  return (
    <div className="stage" style={{ width: '100vw', height: '100vh', padding: 4, boxSizing: 'border-box' }}>
      {clickable}
    </div>
  );
}