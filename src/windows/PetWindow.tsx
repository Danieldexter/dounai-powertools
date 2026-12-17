import { usePowertoolsStore } from '../store/usePowertoolsStore';
import { setWindowMode } from '../lib/api';
import { PetRig, derivePetState, useBlink } from '../components/PetRig';
import { pct } from '../lib/format';

/** 桌宠悬浮窗 150×200：纯透明无 Acrylic，情绪随会话状态变化，发现死循环时发抖告警 */
export function PetWindow() {
  const snapshot = usePowertoolsStore((s) => s.snapshot);
  const pet = derivePetState(snapshot);
  const blink = useBlink(pet.mood !== 'sleep');

  const ctxPct = snapshot?.session?.context.pct ?? null;
  const runningSubs = snapshot ? snapshot.active_agents.filter((a) => a.status === 'running' && !a.is_main).length : 0;
  const waitingSubs = snapshot ? snapshot.active_agents.filter((a) => a.status === 'waiting').length : 0;

  let bubble: { text: string; tone: 'coral' | 'amber' | 'jade' | 'muted' } | null = null;
  if (pet.alert) {
    bubble = { text: pet.alert, tone: pet.shaking ? 'coral' : 'amber' };
  } else if (ctxPct !== null && ctxPct >= 75) {
    bubble = { text: `上下文 ${pct(ctxPct, 0)} · 建议体检`, tone: 'amber' };
  } else if (runningSubs > 0) {
    bubble = { text: `子智能体运行中 ×${runningSubs}`, tone: 'jade' };
  } else if (waitingSubs > 0) {
    bubble = { text: `子智能体等待 ×${waitingSubs}`, tone: 'muted' };
  }

  const toneColor: Record<string, string> = {
    coral: 'rgb(var(--coral-rgb))',
    amber: 'rgb(var(--amber-rgb))',
    jade: 'rgb(var(--jade-rgb))',
    muted: 'rgb(var(--muted-rgb))',
  };

  const openPanel = () => {
    if (snapshot && snapshot.settings.pet_click_open === false) return;
    void setWindowMode('panel');
  };

  return (
    <div
      style={{
        position: 'relative',
        width: '100vw',
        height: '100vh',
        background: 'transparent',
        overflow: 'hidden',
        cursor: 'pointer',
        userSelect: 'none',
      }}
      title={pet.title + ' · 点击打开面板'}
      onClick={openPanel}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter') openPanel();
      }}
    >
      {/* 顶部透明拖拽条（在 Tauri 下可拖动桌宠窗口） */}
      <div data-tauri-drag-region style={{ position: 'absolute', left: 0, right: 0, top: 0, height: 26, zIndex: 5 }} />

      {/* 告警顶部脉冲点 */}
      {pet.shaking && (
        <span
          className="pulse-alert"
          style={{
            position: 'absolute',
            top: 10,
            right: 16,
            width: 11,
            height: 11,
            borderRadius: '50%',
            background: 'rgb(var(--coral-rgb))',
            zIndex: 6,
            pointerEvents: 'none',
          }}
        />
      )}

      {/* 状态气泡 */}
      {bubble && (
        <div
          style={{
            position: 'absolute',
            top: pet.shaking ? 26 : 6,
            left: '50%',
            transform: 'translateX(-50%)',
            maxWidth: 140,
            padding: '3px 8px',
            borderRadius: 11,
            background: 'rgb(var(--card-rgb) / 0.9)',
            border: `1px solid ${toneColor[bubble.tone]}`,
            boxShadow: 'inset 0 1px 0 rgb(255 255 255 / var(--card-sheen)), 0 4px 14px -6px rgb(var(--shadow-rgb) / 0.35)',
            color: toneColor[bubble.tone],
            fontSize: '0.68rem',
            fontWeight: 700,
            lineHeight: 1.3,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            pointerEvents: 'none',
            zIndex: 4,
          }}
          title={bubble.text}
        >
          {pet.shaking && '⚠ '}
          {bubble.text}
        </div>
      )}

      {/* 桌宠本体 */}
      <div
        className={pet.shaking ? 'pet-shake' : undefined}
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          bottom: -4,
          height: 196,
          display: 'flex',
          alignItems: 'flex-end',
          justifyContent: 'center',
        }}
      >
        <PetRig scopeId="petWindowRig" mood={pet.mood} eyes={pet.mood === 'sleep' ? 'closed' : blink} style={{ width: 150, height: 196 }} />
      </div>

      {/* 睡眠小 zzz */}
      {pet.mood === 'sleep' && (
        <div
          className="float-y"
          style={{ position: 'absolute', top: 18, right: 20, fontSize: '0.72rem', fontWeight: 700, color: 'rgb(var(--muted-rgb))', opacity: 0.8, pointerEvents: 'none', letterSpacing: 1 }}
        >
          z z
        </div>
      )}
    </div>
  );
}