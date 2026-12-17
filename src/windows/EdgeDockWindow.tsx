import { useState } from 'react';
import { usePowertoolsStore } from '../store/usePowertoolsStore';
import { isTauri, setWindowMode } from '../lib/api';
import { modelShort } from '../components/SpineHeader';
import { derivePetState } from '../components/PetRig';
import { fmtMultiplier, fmtPoints, pct, pointsOf } from '../lib/format';

/** 边缘光刃 6×86：吸附屏幕左/右边缘，颜色映射 健康(青玉)/预算预警(琥珀)/超限或死循环(珊瑚) */
export function EdgeDockWindow() {
  const snapshot = usePowertoolsStore((s) => s.snapshot);
  const [hover, setHover] = useState(false);

  const edge: 'left' | 'right' = snapshot?.settings.dock_edge === 'left' ? 'left' : 'right';
  const pet = derivePetState(snapshot);
  const budgetPct = snapshot?.cost.budget_pct ?? null;
  const ctxPct = snapshot?.session?.context.pct ?? null;
  const ptsRate = snapshot && snapshot.settings.points_per_cny > 0 ? snapshot.settings.points_per_cny : 100;
  const planQuota = snapshot?.settings.plan_quota_points ?? 0;
  const planPct = snapshot && planQuota > 0 ? (pointsOf(snapshot.cost.month_cny, ptsRate) / planQuota) * 100 : null;

  let tone: 'jade' | 'amber' | 'coral' = 'jade';
  let label = '状态健康';
  if (pet.shaking) {
    tone = 'coral';
    label = '疑似死循环告警';
  } else if (budgetPct !== null && budgetPct >= 100) {
    tone = 'coral';
    label = `预算超限 ${pct(budgetPct, 0)}`;
  } else if (budgetPct !== null && budgetPct >= 80) {
    tone = 'amber';
    label = `预算预警 ${pct(budgetPct, 0)}`;
  } else if (ctxPct !== null && ctxPct >= 75) {
    tone = 'amber';
    label = `上下文 ${pct(ctxPct, 0)}`;
  }

  const toneRgb = `var(--${tone}-rgb)`;
  const radius = edge === 'right' ? '5px 0 0 5px' : '0 5px 5px 0';

  const blade = (
    <div
      role="button"
      tabIndex={0}
      title={`${label} · 点击展开面板`}
      onClick={() => void setWindowMode('panel')}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') void setWindowMode('panel');
      }}
      style={{
        width: 6,
        height: 86,
        borderRadius: radius,
        cursor: 'pointer',
        background: `linear-gradient(180deg, rgb(${toneRgb} / 0.95), rgb(${toneRgb} / 0.62) 55%, rgb(${toneRgb} / 0.95))`,
        boxShadow: `inset ${edge === 'right' ? '1px' : '-1px'} 0 0 rgb(255 255 255 / 0.35), 0 0 14px rgb(${toneRgb} / 0.45)`,
        position: 'relative',
        transition: 'width .16s ease, box-shadow .16s ease',
        ...(hover ? { width: 8 } : null),
      }}
    >
      {/* 高光中线 */}
      <span
        style={{
          position: 'absolute',
          left: '50%',
          top: 8,
          bottom: 8,
          width: 1,
          transform: 'translateX(-50%)',
          borderRadius: 1,
          background: 'rgb(255 255 255 / 0.42)',
          pointerEvents: 'none',
        }}
      />
      {tone === 'coral' && (
        <span
          className="pulse-alert"
          style={{ position: 'absolute', inset: 0, borderRadius: radius, pointerEvents: 'none' }}
        />
      )}
    </div>
  );

  if (isTauri) {
    return <div style={{ width: '100vw', height: '100vh', display: 'flex', alignItems: 'center', justifyContent: edge === 'right' ? 'flex-end' : 'flex-start', background: 'transparent' }}>{blade}</div>;
  }

  // 浏览器演示：模拟屏幕边缘 + 悬停滑出的信息卡
  return (
    <div
      className="stage"
      style={{ position: 'relative', width: '100vw', height: '100vh', overflow: 'hidden' }}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
    >
      <div style={{ position: 'absolute', top: 0, bottom: 0, [edge]: 0, display: 'flex', alignItems: 'center' }}>{blade}</div>

      {hover && snapshot && (
        <div
          className="pop"
          style={{
            position: 'absolute',
            top: '50%',
            [edge === 'right' ? 'right' : 'left']: 22,
            transform: 'translateY(-50%)',
            width: 196,
            padding: '10px 12px',
            display: 'flex',
            flexDirection: 'column',
            gap: 5,
          }}
        >
          <div className="row-between gap-6">
            <span className="truncate" style={{ fontWeight: 700, fontSize: '0.86rem' }}>
              {modelShort(snapshot)}
            </span>
            <span className="mono-pill" style={{ height: 16, fontSize: '0.66rem', flex: 'none' }}>
              {fmtMultiplier(snapshot.multiplier)}
            </span>
          </div>
          <div className="row-between tiny">
            <span className="t-muted">今日消耗</span>
            <span className="mono" style={{ fontWeight: 700 }}>
              {fmtPoints(pointsOf(snapshot.cost.today_cny, ptsRate))} 点
            </span>
          </div>
          <div className="row-between tiny">
            <span className="t-muted">上下文</span>
            <span className="mono" style={{ fontWeight: 600, color: ctxPct !== null && ctxPct >= 75 ? 'rgb(var(--coral-rgb))' : undefined }}>
              {ctxPct === null ? '—' : pct(ctxPct, 1)}
            </span>
          </div>
          <div className="row-between tiny">
            <span className="t-muted">{planPct !== null ? '套餐额度' : '预算'}</span>
            <span className="mono" style={{ fontWeight: 600, color: (planPct ?? budgetPct) !== null && (planPct ?? budgetPct)! >= 80 ? `rgb(${toneRgb})` : undefined }}>
              {planPct !== null ? pct(planPct, 1) : budgetPct === null ? '未设' : pct(budgetPct, 0)}
            </span>
          </div>
          <div className="glass-inset row gap-5" style={{ padding: '4px 7px', marginTop: 2 }}>
            <span style={{ width: 7, height: 7, borderRadius: 4, background: `rgb(${toneRgb})`, flex: 'none' }} />
            <span className="tiny" style={{ color: 'rgb(var(--secondary-rgb))', fontWeight: 600 }}>
              {label}
            </span>
          </div>
          <div className="tiny t-muted" style={{ textAlign: 'center', marginTop: 1 }}>
            点击光刃展开 420×640 面板
          </div>
        </div>
      )}
    </div>
  );
}