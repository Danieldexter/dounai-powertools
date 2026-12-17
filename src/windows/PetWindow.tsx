import { useEffect, useRef } from 'react';
import type { PointerEvent } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { PhysicalPosition } from '@tauri-apps/api/dpi';
import { usePowertoolsStore } from '../store/usePowertoolsStore';
import { isTauri, setWindowMode } from '../lib/api';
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

  interface PetDragState {
    win: ReturnType<typeof getCurrentWindow>;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    origin: { x: number; y: number } | null;
    moved: boolean;
  }
  const dragRef = useRef<PetDragState | null>(null);
  const posRef = useRef<{ x: number; y: number } | null>(null);
  const roamTargetRef = useRef<{ x: number; y: number } | null>(null);
  const roamResumeAtRef = useRef(0);
  const hoverRef = useRef(false);
  const moodRef = useRef(pet.mood);
  moodRef.current = pet.mood;
  const openPanel = () => {
    if (snapshot && snapshot.settings.pet_click_open === false) return;
    void setWindowMode('panel');
  };

  const applyDrag = (d: PetDragState) => {
    if (!d.origin) return;
    const scale = window.devicePixelRatio || 1;
    const nx = Math.round(d.origin.x + (d.lastX - d.startX) * scale);
    const ny = Math.round(d.origin.y + (d.lastY - d.startY) * scale);
    posRef.current = { x: nx, y: ny };
    roamTargetRef.current = null;
    roamResumeAtRef.current = Date.now() + 5000;
    void d.win.setPosition(new PhysicalPosition(nx, ny)).catch(() => {});
  };

  /** 桌宠自动漫步：仅在 pet 窗可见、未拖拽/悬停时，在屏幕右下安全区缓慢走动 */
  useEffect(() => {
    if (!isTauri || !snapshot?.settings.pet_roam) return;
    const win = getCurrentWindow();
    let cancelled = false;
    let timer = 0;
    let lastMove = performance.now();
    let lastVisCheck = 0;

    const schedule = (ms = 50) => {
      if (!cancelled) timer = window.setTimeout(() => void tick(), ms);
    };

    const pickTarget = async () => {
      const p = await win.outerPosition().catch(() => null);
      if (!p || cancelled) {
        schedule(1200);
        return;
      }
      posRef.current = { x: p.x, y: p.y };
      const scale = window.devicePixelRatio || 1;
      const sw = Math.round((window.screen.width || 1920) * scale);
      const sh = Math.round((window.screen.height || 1080) * scale);
      const pw = 150 * scale;
      const ph = 200 * scale;
      const minX = Math.max(24 * scale, Math.round(sw * 0.55));
      const maxX = Math.max(minX, Math.round(sw - pw - 24 * scale));
      const minY = Math.max(24 * scale, Math.round(sh * 0.62));
      const maxY = Math.max(minY, Math.round(sh - ph - 48 * scale));
      let tx = minX + Math.random() * (maxX - minX);
      let ty = minY + Math.random() * (maxY - minY);
      // 至少走出 70px，避免原地小幅抖动
      for (let i = 0; i < 4 && Math.hypot(tx - p.x, ty - p.y) < 70 * scale; i++) {
        tx = minX + Math.random() * (maxX - minX);
        ty = minY + Math.random() * (maxY - minY);
      }
      roamTargetRef.current = { x: tx, y: ty };
      lastMove = performance.now();
      schedule();
    };

    const tick = async () => {
      if (cancelled) return;
      const now = performance.now();
      const dt = Math.min(0.12, (now - lastMove) / 1000);
      lastMove = now;

      if (dragRef.current || hoverRef.current || moodRef.current === 'alert') {
        schedule();
        return;
      }
      if (Date.now() < roamResumeAtRef.current) {
        schedule();
        return;
      }
      if (now - lastVisCheck > 1000) {
        lastVisCheck = now;
        const visible = await win.isVisible().catch(() => true);
        if (cancelled) return;
        if (!visible) {
          roamTargetRef.current = null;
          posRef.current = null;
          schedule(1200);
          return;
        }
      }
      const tgt = roamTargetRef.current;
      if (!tgt) {
        await pickTarget();
        return;
      }
      const pos = posRef.current;
      if (!pos) {
        schedule(500);
        return;
      }
      const dx = tgt.x - pos.x;
      const dy = tgt.y - pos.y;
      const dist = Math.hypot(dx, dy);
      const step = 55 * dt * (window.devicePixelRatio || 1);
      if (dist <= Math.max(2, step)) {
        posRef.current = { x: tgt.x, y: tgt.y };
        void win.setPosition(new PhysicalPosition(Math.round(tgt.x), Math.round(tgt.y))).catch(() => {});
        roamTargetRef.current = null;
        roamResumeAtRef.current = Date.now() + 6500 + Math.random() * 8000;
        schedule();
        return;
      }
      const nx = pos.x + (dx / dist) * step;
      const ny = pos.y + (dy / dist) * step;
      posRef.current = { x: nx, y: ny };
      void win.setPosition(new PhysicalPosition(Math.round(nx), Math.round(ny))).catch(() => {});
      schedule(50);
    };

    roamResumeAtRef.current = Math.max(roamResumeAtRef.current, Date.now() + 2500);
    schedule(600);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapshot?.settings.pet_roam]);

  /** 整个桌宠可拖动：按下后移动超 4px 才移动窗口，松开时未移动则视为点击打开面板 */
  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if (!isTauri) return;
    const win = getCurrentWindow();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    const d: PetDragState = {
      win,
      startX: e.screenX,
      startY: e.screenY,
      lastX: e.screenX,
      lastY: e.screenY,
      origin: null,
      moved: false,
    };
    dragRef.current = d;
    void win
      .outerPosition()
      .then((p) => {
        d.origin = { x: p.x, y: p.y };
        if (d.moved) applyDrag(d);
      })
      .catch(() => {});
  };

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d) return;
    d.lastX = e.screenX;
    d.lastY = e.screenY;
    if (!d.moved && Math.hypot(e.screenX - d.startX, e.screenY - d.startY) >= 4) d.moved = true;
    if (d.moved) applyDrag(d);
  };

  const handlePointerUp = (e: PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d) return;
    dragRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    if (d.moved) {
      applyDrag(d);
      roamTargetRef.current = null;
      roamResumeAtRef.current = Date.now() + 6000;
      return;
    }
    openPanel();
  };

  return (
    <div
      style={{
        position: 'relative',
        width: '100vw',
        height: '100vh',
        background: 'transparent',
        overflow: 'hidden',
        cursor: 'grab',
        userSelect: 'none',
      }}
      title={pet.title + ' · 拖动移动 · 点击打开面板'}
      onPointerDown={handlePointerDown}
      onPointerEnter={() => {
        hoverRef.current = true;
      }}
      onPointerLeave={() => {
        hoverRef.current = false;
      }}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={() => {
        dragRef.current = null;
      }}
      onClick={() => {
        if (!isTauri) openPanel();
      }}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter') openPanel();
      }}
    >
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
        <PetRig scopeId="petWindowRig" mood={pet.mood} eyes={pet.mood === 'sleep' ? 'closed' : blink} className="pet-idle-bob" style={{ width: 150, height: 196 }} />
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