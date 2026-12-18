// 全屏桌宠舞台（#/pet-stage）：60fps 物理/行为引擎 + 3D 盲盒姿态资产 + 粒子/合成音效 +
// 动态穿透命中圆上报 + 磨砂右键菜单。窗口本身由 Rust pet_stage.rs 维护为无焦点全屏透明层。
import { useCallback, useEffect, useRef, useState } from 'react';
import type { CSSProperties, PointerEvent as ReactPointerEvent } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { isTauri, setWindowMode } from '../lib/api';
import { derivePetState } from '../components/PetRig';
import type { PetMood } from '../lib/pet';
import { usePowertoolsStore } from '../store/usePowertoolsStore';
import { FLIPPABLE, PET_ACTIONS_META, PET_ART, PET_HIT_R, PET_SIZE } from '../pet/assets';
import { PetAudio } from '../pet/audio';
import { PetEngine, type PetFrame, type StageInput, type StageMode } from '../pet/engine';

interface StageEventPayload {
  cursor_x: number;
  cursor_y: number;
  work_x: number;
  work_y: number;
  work_w: number;
  work_h: number;
  doubao: [number, number, number, number] | null;
  yielded: boolean;
  manual_through: boolean;
  granted: boolean;
}

const LS_MODE = 'dounai:pet-stage-mode';
const LS_MUTED = 'dounai:pet-muted';

function loadMode(): StageMode {
  try {
    const v = localStorage.getItem(LS_MODE);
    if (v === 'free' || v === 'quiet' || v === 'perch') return v;
  } catch {
    /* ignore */
  }
  return 'free';
}

function loadMuted(): boolean {
  try {
    return localStorage.getItem(LS_MUTED) === '1';
  } catch {
    return false;
  }
}

interface GrabInfo {
  pointerId: number;
  startX: number;
  startY: number;
  lastX: number;
  grabDX: number;
  grabDY: number;
  region: 'head' | 'belly' | 'body';
  /** 身体拖拽已超过 4px 阈值并开始拎起 */
  dragging: boolean;
  /** 头部抚摸发生过位移（抬手时不触发单击） */
  stroked: boolean;
}

export function PetStageWindow() {
  const snapshot = usePowertoolsStore((s) => s.snapshot);
  const updateSettings = usePowertoolsStore((s) => s.updateSettings);
  const pet = derivePetState(snapshot);
  const petRoam = snapshot?.settings.pet_roam !== false;
  const clickThrough = snapshot?.settings.pet_click_through === true;

  const engRef = useRef<PetEngine | null>(null);
  if (!engRef.current) engRef.current = new PetEngine(window.innerWidth || 1280, window.innerHeight || 800);

  const [frame, setFrame] = useState<PetFrame>(() => engRef.current!.frame());
  const [stageMode, setStageMode] = useState<StageMode>(loadMode);
  const [muted, setMuted] = useState<boolean>(() => snapshot?.settings?.pet_muted ?? loadMuted());
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [showHint, setShowHint] = useState(true);
  const [restTip, setRestTip] = useState<string | null>(null);
  const restTipTimerRef = useRef<number | null>(null);

  const audioRef = useRef<PetAudio | null>(null);
  if (!audioRef.current) audioRef.current = new PetAudio(loadMuted());

  const moodRef = useRef<PetMood>(pet.mood);
  const shakeRef = useRef(pet.shaking);
  const roamRef = useRef(petRoam);
  const modeRef = useRef<StageMode>(stageMode);
  const clickThroughRef = useRef(clickThrough);
  const stageEvRef = useRef<StageEventPayload | null>(null);
  const menuRef = useRef<{ x: number; y: number } | null>(null);
  const leaseRef = useRef(false);
  const dragRef = useRef<GrabInfo | null>(null);
  const clickTimerRef = useRef<number | null>(null);
  const lastTapRef = useRef(0);
  const lastMouseRef = useRef({ x: window.innerWidth * 0.7, y: window.innerHeight * 0.6 });
  const lastHitRef = useRef({ cx: -99999, cy: -99999, r: -1, drag: false, t: 0 });
  const lastSizeRef = useRef({ w: window.innerWidth, h: window.innerHeight });

  /** 立即向 Rust 上报命中圆/拖拽租约（含工作区原点偏移；心跳由主循环 ≤300ms 刷新一次） */
  const pushHitbox = useCallback((dragging: boolean) => {
    if (!isTauri) return;
    const hc = engRef.current!.hitCenter();
    const dpr = window.devicePixelRatio || 1;
    const ev = stageEvRef.current;
    const ox = ev?.work_x ?? 0;
    const oy = ev?.work_y ?? 0;
    void invoke('pet_stage_hitbox', {
      cx: ox + hc.x * dpr,
      cy: oy + hc.y * dpr,
      r: clickThroughRef.current ? 0 : PET_HIT_R * dpr,
      dragging,
    }).catch(() => {});
  }, []);

  moodRef.current = pet.mood;
  shakeRef.current = pet.shaking;
  roamRef.current = petRoam;
  modeRef.current = stageMode;
  clickThroughRef.current = clickThrough;
  menuRef.current = menu;
  if (audioRef.current) audioRef.current.muted = muted;

  // 暂态提示 5s 后淡出
  useEffect(() => {
    const t = window.setTimeout(() => setShowHint(false), 5200);
    return () => window.clearTimeout(t);
  }, []);

  // 久坐 / 番茄钟提醒：连续高强度使用 ≥45 分钟（turn 间隔 ≤6 分钟且最近 10 分钟内仍在用）时豆奶伸懒腰提醒休息
  useEffect(() => {
    const turns = snapshot?.turns ?? [];
    if (!turns.length || !snapshot) return;
    const sorted = [...turns].filter((t) => t.ts > 0).sort((a, b) => a.ts - b.ts);
    if (!sorted.length) return;
    const latest = sorted[sorted.length - 1].ts;
    if (snapshot.ts - latest > 10 * 60) return;
    let earliest = latest;
    for (let i = sorted.length - 2; i >= 0; i--) {
      if (earliest - sorted[i].ts <= 6 * 60) earliest = sorted[i].ts;
      else break;
    }
    const streakMin = (latest - earliest) / 60;
    if (streakMin < 45) return;
    const nowMs = Date.now();
    let lastRemind = 0;
    try {
      lastRemind = Number(localStorage.getItem('dounai:pet-rest-remind') || '0');
    } catch {
      /* ignore */
    }
    if (nowMs - lastRemind < 45 * 60 * 1000) return;
    try {
      localStorage.setItem('dounai:pet-rest-remind', String(nowMs));
    } catch {
      /* ignore */
    }
    engRef.current?.stretch();
    setRestTip(`已连续专注 ${Math.round(streakMin)} 分钟啦～起来伸个懒腰、喝口水吧！`);
    if (restTipTimerRef.current) window.clearTimeout(restTipTimerRef.current);
    restTipTimerRef.current = window.setTimeout(() => setRestTip(null), 9000);
  }, [snapshot?.ts, snapshot?.turns, snapshot]);

  useEffect(
    () => () => {
      if (restTipTimerRef.current) window.clearTimeout(restTipTimerRef.current);
    },
    []
  );

  // 订阅 Rust 30Hz 舞台事件（光标物理坐标、工作区、豆包窗口矩形、退让状态）；浏览器演示退化为本地鼠标
  useEffect(() => {
    if (!isTauri) {
      const onMove = (e: MouseEvent) => {
        lastMouseRef.current = { x: e.clientX, y: e.clientY };
        stageEvRef.current = {
          cursor_x: e.clientX,
          cursor_y: e.clientY,
          work_x: 0,
          work_y: 0,
          work_w: window.innerWidth,
          work_h: window.innerHeight,
          doubao: null,
          yielded: false,
          manual_through: false,
          granted: true,
        };
      };
      window.addEventListener('mousemove', onMove);
      return () => window.removeEventListener('mousemove', onMove);
    }
    let alive = true;
    let un: (() => void) | undefined;
    void import('@tauri-apps/api/event')
      .then(({ listen }) => listen<StageEventPayload>('dounai://pet-stage', (e) => (stageEvRef.current = e.payload)))
      .then((f) => {
        if (alive) un = f;
        else f();
      })
      .catch(() => {});
    return () => {
      alive = false;
      un?.();
    };
  }, []);

  // 主循环：60fps 物理/行为 + 粒子 + 音效 + 命中圆上报（移动超 3px 或 300ms 心跳）
  useEffect(() => {
    const eng = engRef.current!;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
      last = now;
      const w = window.innerWidth || 1280;
      const h = window.innerHeight || 800;
      if (lastSizeRef.current.w !== w || lastSizeRef.current.h !== h) {
        lastSizeRef.current = { w, h };
        eng.setBounds(w, h);
      }
      const dpr = window.devicePixelRatio || 1;
      const ev = stageEvRef.current;
      let cursorX = lastMouseRef.current.x;
      let cursorY = lastMouseRef.current.y;
      let perch: StageInput['perch'] = null;
      if (ev) {
        cursorX = (ev.cursor_x - ev.work_x) / dpr;
        cursorY = (ev.cursor_y - ev.work_y) / dpr;
        if (ev.doubao) {
          const [l, t, r, b] = ev.doubao;
          if (r - l > 220 && b - t > 120) {
            perch = {
              x0: (l - ev.work_x) / dpr,
              x1: (r - ev.work_x) / dpr,
              groundY: (t - ev.work_y) / dpr,
            };
          }
        }
      }
      const input: StageInput = {
        cursorX,
        cursorY,
        mood: moodRef.current,
        shaking: shakeRef.current,
        roam: roamRef.current,
        mode: modeRef.current,
        perch,
      };
      eng.update(dt, input);
      for (const s of eng.drainSounds()) audioRef.current?.play(s.kind, s.pan, s.strength);
      setFrame(eng.frame());

      // 命中圆上报（物理屏幕坐标）；菜单展开时复用拖拽租约让整个窗口可点菜单
      const hc = eng.hitCenter();
      const ox = ev?.work_x ?? 0;
      const oy = ev?.work_y ?? 0;
      const phys = { cx: ox + hc.x * dpr, cy: oy + hc.y * dpr, r: clickThroughRef.current ? 0 : PET_HIT_R * dpr };
      const dragLease = leaseRef.current || menuRef.current !== null;
      const lh = lastHitRef.current;
      const moved = Math.hypot(phys.cx - lh.cx, phys.cy - lh.cy) > 3;
      if (moved || phys.r !== lh.r || dragLease !== lh.drag || now - lh.t > 300) {
        lastHitRef.current = { ...phys, drag: dragLease, t: now };
        if (isTauri) {
          void invoke('pet_stage_hitbox', { cx: phys.cx, cy: phys.cy, r: phys.r, dragging: dragLease }).catch(() => {});
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  // 舞台重新可见时立刻起步，避免切回来第一眼停在原地
  useEffect(() => {
    const onVis = () => {
      if (!document.hidden && modeRef.current === 'free' && roamRef.current) engRef.current?.kickRoam();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  // 兜底释放指针租约：指针抬起漏事件 / 窗口失焦 / 隐藏时，绝不让全屏舞台停留在可拦截状态
  useEffect(() => {
    const releaseLease = () => {
      const d = dragRef.current;
      if (!d && !leaseRef.current) return;
      dragRef.current = null;
      leaseRef.current = false;
      if (d?.dragging) engRef.current?.releaseDrag();
      pushHitbox(menuRef.current !== null);
    };
    const onVis = () => {
      if (document.hidden) releaseLease();
    };
    window.addEventListener('pointerup', releaseLease);
    window.addEventListener('pointercancel', releaseLease);
    window.addEventListener('blur', releaseLease);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.removeEventListener('pointerup', releaseLease);
      window.removeEventListener('pointercancel', releaseLease);
      window.removeEventListener('blur', releaseLease);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [pushHitbox]);

  const setModePersist = useCallback(
    (m: StageMode) => {
      setStageMode(m);
      modeRef.current = m;
      try {
        localStorage.setItem(LS_MODE, m);
      } catch {
        /* ignore */
      }
      if (m === 'free') {
        if (!roamRef.current) void updateSettings({ pet_roam: true });
        // 即便是从「自由漫步」再次点选，也立刻起步，避免停在原地像没反应
        engRef.current?.kickRoam();
      }
      if (m === 'perch' && !roamRef.current) void updateSettings({ pet_roam: true });
    },
    [updateSettings],
  );

  const openPanelOrDashboard = useCallback((dashboard: boolean) => {
    setMenu(null);
    void setWindowMode(dashboard ? 'dashboard' : 'panel');
  }, []);

  const handleTap = useCallback(
    (region: 'head' | 'belly' | 'body') => {
      const eng = engRef.current!;
      // 戳肚皮保留互动动画，但单击仍会继续走「打开面板」逻辑，避免点身体中间像没反应
      if (region === 'belly') eng.poke();
      const now = performance.now();
      if (now - lastTapRef.current < 300) {
        lastTapRef.current = 0;
        if (clickTimerRef.current) {
          window.clearTimeout(clickTimerRef.current);
          clickTimerRef.current = null;
        }
        openPanelOrDashboard(true);
        return;
      }
      lastTapRef.current = now;
      if (clickTimerRef.current) window.clearTimeout(clickTimerRef.current);
      clickTimerRef.current = window.setTimeout(() => {
        clickTimerRef.current = null;
        const settings = usePowertoolsStore.getState().snapshot?.settings;
        if (settings?.pet_click_open === false) return;
        openPanelOrDashboard(false);
      }, 280);
    },
    [openPanelOrDashboard],
  );

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button === 2) {
      e.preventDefault();
      e.stopPropagation();
      const x = Math.min(Math.max(8, e.clientX), window.innerWidth - 196);
      const y = Math.min(Math.max(8, e.clientY), window.innerHeight - 286);
      setMenu({ x, y });
      return;
    }
    if (e.button !== 0 || clickThroughRef.current) return;
    const eng = engRef.current!;
    const f = eng.frame();
    const localY = e.clientY - (f.y - PET_SIZE);
    const localX = Math.abs(e.clientX - f.x);
    let region: GrabInfo['region'] = 'body';
    if (localY < 92 && localX < 84) region = 'head';
    else if (localY >= 96 && localY < 176 && localX < 62) region = 'belly';
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      grabDX: f.x - e.clientX,
      grabDY: f.y - e.clientY,
      region,
      dragging: false,
      stroked: false,
    };
    leaseRef.current = true;
    setMenu(null);
    setShowHint(false);
    pushHitbox(true);
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d || e.pointerId !== d.pointerId) return;
    const eng = engRef.current!;
    const dx = e.clientX - d.lastX;
    d.lastX = e.clientX;
    const total = Math.hypot(e.clientX - d.startX, e.clientY - d.startY);
    if (d.region === 'head') {
      if (total >= 3) d.stroked = true;
      eng.addPat(dx);
      return;
    }
    if (!d.dragging && total >= 4) {
      d.dragging = true;
      eng.startDrag();
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
    }
    if (d.dragging) eng.dragTo(e.clientX + d.grabDX, e.clientY + d.grabDY);
  };

  const endGrab = (e: ReactPointerEvent<HTMLDivElement>, cancelled = false) => {
    const d = dragRef.current;
    if (!d || e.pointerId !== d.pointerId) return;
    dragRef.current = null;
    leaseRef.current = false;
    pushHitbox(menuRef.current !== null);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    const eng = engRef.current!;
    if (d.dragging) {
      eng.releaseDrag();
      return;
    }
    if (cancelled) return;
    if (d.region === 'head' && d.stroked) return;
    handleTap(d.region);
  };

  // 托盘 / 设置里的静音开关与舞台本地状态双向同步
  useEffect(() => {
    const v = snapshot?.settings?.pet_muted;
    if (typeof v !== 'boolean') return;
    setMuted(v);
    try {
      localStorage.setItem(LS_MUTED, v ? '1' : '0');
    } catch {
      /* ignore */
    }
    if (audioRef.current) audioRef.current.muted = v;
  }, [snapshot?.settings?.pet_muted]);

  const toggleMute = () => {
    const next = !muted;
    setMuted(next);
    try {
      localStorage.setItem(LS_MUTED, next ? '1' : '0');
    } catch {
      /* ignore */
    }
    if (audioRef.current) audioRef.current.muted = next;
    void updateSettings({ pet_muted: next });
  };

  const eng = engRef.current!;
  const aspectFlip = frame.flip && FLIPPABLE.has(frame.action);
  const scaleX = (1 + frame.squash) * (aspectFlip ? -1 : 1);
  const scaleY = 1 - frame.squash;
  const airLift = Math.max(0, frame.groundY - frame.y);
  const shadowScale = Math.max(0.45, 1 - Math.min(0.55, airLift / 420));
  const isPanic = frame.action === 'panic';

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        overflow: 'hidden',
        background: 'transparent',
        pointerEvents: 'none',
        userSelect: 'none',
        WebkitUserSelect: 'none',
      }}
    >
      <style>{`
        @keyframes pet-alert-ring { 0% { transform: translateX(-50%) scale(.82); opacity: .85 } 100% { transform: translateX(-50%) scale(1.55); opacity: 0 } }
        @keyframes pet-menu-in { from { transform: translateY(6px) scale(.96); opacity: 0 } to { transform: none; opacity: 1 } }
        .pet-stage-menu-btn { display:flex; align-items:center; gap:8px; width:100%; padding:7px 10px; border-radius:10px; border:1px solid transparent; background:transparent; color:rgb(var(--ink-rgb)); font-size:0.92rem; font-weight:600; text-align:left; cursor:pointer; transition: background .12s, border-color .12s; }
        .pet-stage-menu-btn:hover { background: rgb(var(--ink-rgb) / .07); border-color: rgb(var(--ink-rgb) / .10); }
        .pet-stage-menu-btn[data-active="true"] { background: rgb(var(--accent-rgb) / .16); border-color: rgb(var(--accent-rgb) / .35); color: rgb(var(--accent-rgb)); }
        .pet-stage-menu-dot { width: 7px; height: 7px; border-radius: 50%; background: currentColor; opacity: .55; flex: none; }
      `}</style>

      {/* 告警珊瑚色脉冲底圈（无文字气泡） */}
      {isPanic && (
        <div
          style={{
            position: 'absolute',
            left: frame.x,
            top: frame.groundY - 12,
            width: 128,
            height: 30,
            marginLeft: -64,
            borderRadius: '50%',
            border: '2px solid rgba(248,113,113,.9)',
            boxShadow: '0 0 18px rgba(248,113,113,.55)',
            animation: 'pet-alert-ring .85s ease-out infinite',
            pointerEvents: 'none',
          }}
        />
      )}

      {/* 豆奶本体：脚底坐标 (x, y) 对齐任务栏上沿 / 豆包窗口顶缘 */}
      <div
        role="button"
        aria-label={`豆奶桌宠 · ${PET_ACTIONS_META[frame.action].label}`}
        title={`${pet.title} · 拖动可抛掷 · 摸头 · 戳肚皮 · 右键菜单`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(e) => endGrab(e)}
        onPointerCancel={(e) => endGrab(e, true)}
        onContextMenu={(e) => e.preventDefault()}
        style={{
          position: 'absolute',
          left: 0,
          top: 0,
          width: PET_SIZE,
          height: PET_SIZE,
          transform: `translate3d(${frame.x}px, ${frame.y}px, 0) translate(-50%, -100%)`,
          pointerEvents: clickThrough ? 'none' : 'auto',
          cursor: frame.dragging ? 'grabbing' : 'grab',
          touchAction: 'none',
          willChange: 'transform',
        }}
      >
        {/* 落地阴影：随腾空高度缩小变淡 */}
        <div
          style={{
            position: 'absolute',
            left: '50%',
            bottom: -2,
            width: 122,
            height: 26,
            transform: `translateX(-50%) scale(${shadowScale})`,
            background: 'radial-gradient(ellipse at center, rgba(46,30,12,.30) 0%, rgba(46,30,12,.14) 42%, rgba(46,30,12,0) 72%)',
            filter: 'blur(2px)',
            opacity: airLift > 4 ? 0 : 1,
            transition: 'opacity .12s',
            pointerEvents: 'none',
          }}
        />
        <img
          src={PET_ART[frame.action]}
          alt=""
          draggable={false}
          style={{
            position: 'absolute',
            left: 0,
            bottom: 0,
            width: PET_SIZE,
            height: PET_SIZE,
            objectFit: 'contain',
            transformOrigin: '50% 94%',
            transform: `translateY(${frame.bob}px) rotate(${frame.tilt}deg) scale(${scaleX}, ${scaleY})`,
            filter: isPanic ? 'drop-shadow(0 0 12px rgba(248,113,113,.38)) drop-shadow(0 10px 10px rgba(40,24,8,.18))' : 'drop-shadow(0 10px 10px rgba(40,24,8,.22)) saturate(1.04)',
            pointerEvents: 'none',
            willChange: 'transform',
          }}
        />
      </div>

      {/* 粒子层：扬尘 / 爱心 / Zzz / 金星 / 汗滴 / 音符 / 闪光 */}
      {frame.particles.map((p) => {
        const fade = Math.min(1, p.life / (p.max * 0.42));
        const base: CSSProperties = {
          position: 'absolute',
          left: p.x,
          top: p.y,
          transform: `translate(-50%, -50%) rotate(${p.rot}deg)`,
          opacity: fade,
          pointerEvents: 'none',
          willChange: 'transform, opacity',
          lineHeight: 1,
        };
        switch (p.kind) {
          case 'dust':
            return (
              <div
                key={p.id}
                style={{
                  ...base,
                  width: p.size,
                  height: p.size * 0.8,
                  borderRadius: '50%',
                  background: 'radial-gradient(circle at 40% 35%, rgba(255,250,238,.95), rgba(255,240,214,.5) 55%, rgba(255,240,214,0) 75%)',
                  filter: 'blur(.6px)',
                  opacity: fade * 0.85,
                }}
              />
            );
          case 'heart':
            return (
              <div key={p.id} style={{ ...base, color: p.color || '#ff7d9d', fontSize: p.size, fontWeight: 700, textShadow: '0 2px 6px rgba(255,110,150,.35)' }}>
                ♥
              </div>
            );
          case 'zzz':
            return (
              <div key={p.id} style={{ ...base, color: 'rgb(120,108,96)', fontSize: p.size, fontWeight: 800, fontFamily: 'ui-rounded, system-ui, sans-serif', opacity: fade * 0.8 }}>
                z
              </div>
            );
          case 'star':
            return (
              <div key={p.id} style={{ ...base, color: p.color || '#f4b63f', fontSize: p.size, textShadow: '0 0 8px rgba(244,182,63,.7)' }}>
                ★
              </div>
            );
          case 'sweat':
            return (
              <div
                key={p.id}
                style={{
                  ...base,
                  width: p.size * 0.72,
                  height: p.size,
                  borderRadius: '50% 50% 50% 50% / 62% 62% 38% 38%',
                  background: 'linear-gradient(160deg, rgba(199,235,255,.95), rgba(112,184,240,.85))',
                  boxShadow: 'inset 0 1px 2px rgba(255,255,255,.7), 0 2px 4px rgba(70,140,200,.28)',
                }}
              />
            );
          case 'note':
            return (
              <div key={p.id} style={{ ...base, color: p.color || '#e89b3c', fontSize: p.size, fontWeight: 800, textShadow: '0 2px 5px rgba(232,155,60,.3)' }}>
                ♪
              </div>
            );
          default:
            return (
              <div key={p.id} style={{ ...base, color: p.color || '#ffd27a', fontSize: p.size, textShadow: '0 0 8px rgba(255,210,122,.65)' }}>
                ✦
              </div>
            );
        }
      })}

      {/* 右键磨砂菜单（打开时通过拖拽租约保持整个舞台可点，遮罩点击任意处关闭） */}
      {menu && (
        <div
          style={{ position: 'fixed', inset: 0, pointerEvents: 'auto', background: 'transparent' }}
          onPointerDown={(e) => {
            e.stopPropagation();
            setMenu(null);
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            setMenu(null);
          }}
        >
          <div
            onPointerDown={(e) => e.stopPropagation()}
            style={{
              position: 'absolute',
              left: menu.x,
              top: menu.y,
              width: 188,
              padding: 8,
              borderRadius: 16,
              background: 'rgb(var(--surface-rgb) / 0.86)',
              backdropFilter: 'blur(18px) saturate(1.35)',
              WebkitBackdropFilter: 'blur(18px) saturate(1.35)',
              border: '1px solid rgb(var(--ink-rgb) / 0.10)',
              boxShadow: '0 16px 40px rgba(0,0,0,.22), inset 0 1px 0 rgba(255,255,255,.55)',
              animation: 'pet-menu-in .14s ease-out',
              display: 'flex',
              flexDirection: 'column',
              gap: 1,
            }}
          >
            <div style={{ padding: '4px 10px 6px', fontSize: '0.78rem', fontWeight: 700, letterSpacing: '.06em', opacity: 0.55 }}>豆奶 · 快捷菜单</div>
            <button type="button" className="pet-stage-menu-btn" data-active={stageMode === 'free'} onClick={() => { setModePersist('free'); setMenu(null); }}>
              <span className="pet-stage-menu-dot" /> 自由漫步
            </button>
            <button type="button" className="pet-stage-menu-btn" data-active={stageMode === 'quiet'} onClick={() => { setModePersist('quiet'); setMenu(null); }}>
              <span className="pet-stage-menu-dot" /> 安静陪伴
            </button>
            <button type="button" className="pet-stage-menu-btn" data-active={stageMode === 'perch'} onClick={() => { setModePersist('perch'); setMenu(null); }}>
              <span className="pet-stage-menu-dot" /> 停靠豆包顶栏
            </button>
            <button type="button" className="pet-stage-menu-btn" onClick={() => { eng.cheer(); setMenu(null); }}>
              <span className="pet-stage-menu-dot" /> 逗一下
            </button>
            <button type="button" className="pet-stage-menu-btn" onClick={() => { toggleMute(); setMenu(null); }}>
              <span className="pet-stage-menu-dot" /> {muted ? '打开音效' : '静音'}
            </button>
            <button
              type="button"
              className="pet-stage-menu-btn"
              data-active={clickThrough}
              onClick={() => {
                void updateSettings({ pet_click_through: !clickThrough });
                setMenu(null);
              }}
            >
              <span className="pet-stage-menu-dot" /> {clickThrough ? '关闭穿透（Alt+Shift+W）' : '开启穿透'}
            </button>
            <button type="button" className="pet-stage-menu-btn" onClick={() => { setMenu(null); void setWindowMode('pet_corner'); }}>
              <span className="pet-stage-menu-dot" /> 切到角落小窗
            </button>
          </div>
        </div>
      )}

      {/* 首次出现提示（5s 后消失，不抢焦点） */}
      {showHint && !menu && (
        <div
          style={{
            position: 'absolute',
            left: '50%',
            bottom: 20,
            transform: 'translateX(-50%)',
            padding: '7px 14px',
            borderRadius: 999,
            fontSize: '0.86rem',
            fontWeight: 600,
            color: 'rgb(var(--ink-rgb))',
            background: 'rgb(var(--surface-rgb) / .82)',
            backdropFilter: 'blur(14px)',
            border: '1px solid rgb(var(--ink-rgb) / .10)',
            boxShadow: '0 8px 22px rgba(0,0,0,.14)',
            pointerEvents: 'none',
            whiteSpace: 'nowrap',
          }}
        >
          拖动豆奶可抛掷 · 摸摸头 · 戳肚皮 · 右键菜单 · 双击打开分析台
        </div>
      )}
      {/* 久坐提醒气泡 */}
      {restTip && (
        <div
          data-pet-rest-tip="1"
          style={{
            position: 'absolute',
            left: '50%',
            bottom: 62,
            transform: 'translateX(-50%)',
            padding: '9px 16px',
            borderRadius: 16,
            fontSize: '0.9rem',
            fontWeight: 700,
            color: 'rgb(var(--ink-rgb))',
            background: 'rgb(var(--surface-rgb) / .88)',
            backdropFilter: 'blur(16px)',
            border: '1px solid rgb(var(--accent-rgb) / .38)',
            boxShadow: '0 10px 26px rgba(0,0,0,.16)',
            pointerEvents: 'none',
            whiteSpace: 'nowrap',
          }}
        >
          🧘 {restTip}
        </div>
      )}
      {/* 调试辅助：屏幕阅读器可读的当前动作 */}
      <span style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', opacity: 0 }} data-pet-action={frame.action} data-pet-x={Math.round(frame.x)} data-pet-y={Math.round(frame.y)} data-pet-mode={stageMode}>
        {PET_ACTIONS_META[frame.action].label}
      </span>
      </div>
  );
}