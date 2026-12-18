// 全屏桌宠舞台（#/pet-stage）：60fps 物理/行为引擎 + 内联 SVG 骨架动图 + 粒子/合成音效 +
// 动态穿透命中圆上报 + 磨砂右键菜单。窗口本身由 Rust pet_stage.rs 维护为无焦点全屏透明层。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, PointerEvent as ReactPointerEvent } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { isTauri, setWindowMode } from '../lib/api';
import { buildPetSvg } from '../lib/pet';
import { derivePetState } from '../components/PetRig';
import type { PetMood } from '../lib/pet';
import { usePowertoolsStore } from '../store/usePowertoolsStore';
import { PET_ACTIONS_META, PET_BOX_H, PET_BOX_W, PET_HIT_OFFSET_Y, PET_HIT_RX, PET_HIT_RY, PET_RIG_FEET_INSET } from '../pet/assets';
import { PetAudio } from '../pet/audio';
import { PetEngine, type PetFrame, type StageInput, type StageMode } from '../pet/engine';
import { PetRigDriver } from '../pet/rigPose';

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
const LS_PET_SCALE = 'dounai:pet-scale';
/** 角色缩放：40%–1000%，按住 Ctrl 滚动滚轮调节（悬停在豆奶身上时窗口才会接收滚轮事件） */
const PET_SCALE_MIN = 0.4;
const PET_SCALE_MAX = 10;
const PET_SCALE_DEFAULT = 1;

function clampPetScale(v: number): number {
  if (!Number.isFinite(v)) return PET_SCALE_DEFAULT;
  return Math.min(PET_SCALE_MAX, Math.max(PET_SCALE_MIN, Math.round(v * 100) / 100));
}

function loadPetScale(): number {
  try {
    const raw = localStorage.getItem(LS_PET_SCALE);
    if (raw != null && raw !== '') return clampPetScale(parseFloat(raw));
  } catch {
    /* ignore */
  }
  return PET_SCALE_DEFAULT;
}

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
  const pet = derivePetState(snapshot);
  const petRoam = snapshot?.settings.pet_roam !== false;
  const clickThrough = snapshot?.settings.pet_click_through === true;

  const [petScale, setPetScale] = useState<number>(loadPetScale);
  const petScaleRef = useRef(petScale);
  petScaleRef.current = petScale;
  const [scaleHud, setScaleHud] = useState<number | null>(null);
  const scaleHudTimerRef = useRef<number | null>(null);

  const engRef = useRef<PetEngine | null>(null);
  if (!engRef.current) {
    engRef.current = new PetEngine(window.innerWidth || 1280, window.innerHeight || 800);
    engRef.current.setScale(petScale);
  }

  const [frame, setFrame] = useState<PetFrame>(() => engRef.current!.frame());
  const [stageMode] = useState<StageMode>(loadMode);
  const [muted, setMuted] = useState<boolean>(() => snapshot?.settings?.pet_muted ?? loadMuted());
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
  const leaseRef = useRef(false);
  const leaseStartRef = useRef(0);
  const dragRef = useRef<GrabInfo | null>(null);
  const lastTapRef = useRef(0);
  const lastMouseRef = useRef({ x: window.innerWidth * 0.7, y: window.innerHeight * 0.6 });
  const lastHitRef = useRef({ cx: -99999, cy: -99999, rx: -1, ry: -1, drag: false, t: 0 });
  /** 缩小豆奶时短时保留缩小前的命中椭圆，避免鼠标还在原位置却因命中区先缩小而收不到后续滚轮事件 */
  const zoomHitBoostRef = useRef<{ until: number; scale: number } | null>(null);
  const lastSizeRef = useRef({ w: window.innerWidth, h: window.innerHeight });

  // SVG 骨架：一次注入，60fps 由 PetRigDriver 直接改 CSS 变量与 data 属性（不重建 DOM）
  const rigHtml = useMemo(() => buildPetSvg('petStageRig'), []);
  const rigHostRef = useRef<HTMLDivElement | null>(null);
  const rigSvgRef = useRef<SVGSVGElement | null>(null);
  const rigDriverRef = useRef<PetRigDriver | null>(null);
  if (!rigDriverRef.current) rigDriverRef.current = new PetRigDriver();

  /** 立即向 Rust 上报命中椭圆/拖拽租约（含工作区原点偏移；心跳由主循环 ≤300ms 刷新一次） */
  const pushHitbox = useCallback((dragging: boolean) => {
    if (!isTauri) return;
    const eng = engRef.current!;
    const k = petScaleRef.current;
    const nowMs = performance.now();
    const boost = zoomHitBoostRef.current;
    const hitK = boost && nowMs <= boost.until ? Math.max(k, boost.scale) : k;
    const hc = { x: eng.x, y: eng.y - PET_HIT_OFFSET_Y * hitK };
    const dpr = window.devicePixelRatio || 1;
    const ev = stageEvRef.current;
    const ox = ev?.work_x ?? 0;
    const oy = ev?.work_y ?? 0;
    const off = clickThroughRef.current;
    void invoke('pet_stage_hitbox', {
      cx: ox + hc.x * dpr,
      cy: oy + hc.y * dpr,
      rx: off ? 0 : PET_HIT_RX * hitK * dpr,
      ry: off ? 0 : PET_HIT_RY * hitK * dpr,
      dragging,
    }).catch(() => {});
  }, []);

  // Ctrl + 滚轮缩放豆奶本体（仅在鼠标悬停在豆奶命中区时舞台窗口才会接收滚轮事件）；持久化到 localStorage
  useEffect(() => {
    let acc = 0;
    let lastStepAt = 0;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      // 阻止 WebView 原生页面缩放：缩放只作用于豆奶角色，不放大任何界面字体
      e.preventDefault();
      e.stopPropagation();
      const unit = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 400 : 1;
      acc += e.deltaY * unit;
      if (Math.abs(acc) < 16) return;
      const now = performance.now();
      if (now - lastStepAt < 50) return;
      const dir = acc < 0 ? 1 : -1; // 向上滚 = 放大，向下滚 = 缩小
      acc = 0;
      lastStepAt = now;
      const cur = petScaleRef.current;
      const step = dir > 0 ? (cur < 2 ? 0.1 : cur < 4 ? 0.25 : 0.5) : cur <= 2 ? 0.1 : cur <= 4 ? 0.25 : 0.5;
      const next = clampPetScale(cur + dir * step);
      if (next === cur) return;
      if (next < cur) {
        const prevBoost = zoomHitBoostRef.current;
        const keep = prevBoost && now <= prevBoost.until ? Math.max(prevBoost.scale, cur) : cur;
        zoomHitBoostRef.current = { until: now + 1600, scale: keep };
      }
      petScaleRef.current = next;
      engRef.current?.setScale(next);
      setPetScale(next);
      setShowHint(false);
      setScaleHud(next);
      if (scaleHudTimerRef.current != null) window.clearTimeout(scaleHudTimerRef.current);
      scaleHudTimerRef.current = window.setTimeout(() => setScaleHud(null), 1100);
    };
    window.addEventListener('wheel', onWheel, { passive: false, capture: true });
    return () => {
      window.removeEventListener('wheel', onWheel, true);
      if (scaleHudTimerRef.current != null) {
        window.clearTimeout(scaleHudTimerRef.current);
        scaleHudTimerRef.current = null;
      }
    };
  }, []);

  // 缩放变化时同步引擎（命中椭圆 / 活动边距 / 粒子尺寸）与本地持久化
  useEffect(() => {
    petScaleRef.current = petScale;
    engRef.current?.setScale(petScale);
    try {
      localStorage.setItem(LS_PET_SCALE, String(petScale));
    } catch {
      /* ignore */
    }
    pushHitbox(false);
  }, [petScale, pushHitbox]);

  moodRef.current = pet.mood;
  shakeRef.current = pet.shaking;
  roamRef.current = petRoam;
  modeRef.current = stageMode;
  clickThroughRef.current = clickThrough;
  if (audioRef.current) audioRef.current.muted = muted;

  // 消费 Rust 意图事件（按递增 id 去重，只触发一次）：夸/谢/打招呼→欢呼，被骂→害羞，提问→思考
  const lastIntentIdRef = useRef<number | null>(null);
  const intentEvent = snapshot?.pet_intent;
  useEffect(() => {
    if (!intentEvent) return;
    if (lastIntentIdRef.current === intentEvent.id) return;
    lastIntentIdRef.current = intentEvent.id;
    const age = Date.now() / 1000 - intentEvent.ts;
    if (age > 8 || age < -5) return;
    engRef.current?.react(intentEvent.kind);
  }, [intentEvent]);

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
      const fr = eng.frame();
      setFrame(fr);
      const rigSvg = rigSvgRef.current ?? (rigSvgRef.current = rigHostRef.current?.querySelector('svg') ?? null);
      if (rigSvg) rigDriverRef.current!.update(rigSvg, fr, moodRef.current, now / 1000);

      // 兜底：租约单次按下最长 30s（正常情况下 Rust 侧会在鼠标左键松开时立即作废租约）
      if (leaseRef.current && now - leaseStartRef.current > 30000) {
        dragRef.current = null;
        leaseRef.current = false;
        leaseStartRef.current = 0;
        eng.releaseDrag();
        pushHitbox(false);
      }

      // 命中椭圆上报（物理屏幕坐标）；随角色缩放同步扩大/缩小（缩小后短时沿用旧大椭圆保证连续滚动）
      const k = petScaleRef.current;
      const boost = zoomHitBoostRef.current;
      let hitK = k;
      if (boost) {
        if (now <= boost.until) hitK = Math.max(k, boost.scale);
        else zoomHitBoostRef.current = null;
      }
      const hc = { x: eng.x, y: eng.y - PET_HIT_OFFSET_Y * hitK };
      const ox = ev?.work_x ?? 0;
      const oy = ev?.work_y ?? 0;
      const off = clickThroughRef.current;
      const phys = { cx: ox + hc.x * dpr, cy: oy + hc.y * dpr, rx: off ? 0 : PET_HIT_RX * hitK * dpr, ry: off ? 0 : PET_HIT_RY * hitK * dpr };
      const dragLease = leaseRef.current;
      const lh = lastHitRef.current;
      const moved = Math.hypot(phys.cx - lh.cx, phys.cy - lh.cy) > 3;
      if (moved || phys.rx !== lh.rx || phys.ry !== lh.ry || dragLease !== lh.drag || now - lh.t > 300) {
        lastHitRef.current = { ...phys, drag: dragLease, t: now };
        if (isTauri) {
          void invoke('pet_stage_hitbox', { cx: phys.cx, cy: phys.cy, rx: phys.rx, ry: phys.ry, dragging: dragLease }).catch(() => {});
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [pushHitbox]);

  // 舞台重新可见时立刻起步，避免切回来第一眼停在原地
  useEffect(() => {
    const onVis = () => {
      if (!document.hidden && modeRef.current === 'free' && roamRef.current) engRef.current?.kickRoam();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  // 兜底释放指针租约：指针抬起漏事件 / 失去捕获 / 移动时按键已松开 / 窗口失焦 / 隐藏时，
  // 绝不让全屏舞台停留在可拦截状态
  useEffect(() => {
    const releaseLease = () => {
      const d = dragRef.current;
      if (!d && !leaseRef.current) return;
      dragRef.current = null;
      leaseRef.current = false;
      leaseStartRef.current = 0;
      if (d?.dragging) engRef.current?.releaseDrag();
      pushHitbox(false);
    };
    const onVis = () => {
      if (document.hidden) releaseLease();
    };
    // 指针捕获被系统夺走（拖到任务栏/其它窗口松手等场景常伴随它）时也要释放
    const onLostCapture = () => releaseLease();
    // 鼠标移到窗口内但按键已全部松开（pointerup 丢失时的补救信号）
    const onMoveCheck = (e: PointerEvent) => {
      if (leaseRef.current && e.buttons === 0) releaseLease();
    };
    // 注意用冒泡阶段：要排在宠物元素上的 React onPointerUp（endGrab）之后，避免抢先把 dragRef 清掉导致点击失效
    window.addEventListener('pointerup', releaseLease);
    window.addEventListener('pointercancel', releaseLease);
    window.addEventListener('blur', releaseLease);
    window.addEventListener('pointermove', onMoveCheck, true);
    document.addEventListener('lostpointercapture', onLostCapture, true);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.removeEventListener('pointerup', releaseLease);
      window.removeEventListener('pointercancel', releaseLease);
      window.removeEventListener('blur', releaseLease);
      window.removeEventListener('pointermove', onMoveCheck, true);
      document.removeEventListener('lostpointercapture', onLostCapture, true);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [pushHitbox]);

  const openPanelOrDashboard = useCallback((dashboard: boolean) => {
    void setWindowMode(dashboard ? 'dashboard' : 'panel');
  }, []);

  const handleTap = useCallback(
    (region: 'head' | 'belly' | 'body') => {
      const eng = engRef.current!;
      const now = performance.now();
      // 双击打开分析台；平时单击只逗豆奶（头部开心 / 身体戳一戳），不再打开面板
      if (now - lastTapRef.current < 300) {
        lastTapRef.current = 0;
        openPanelOrDashboard(true);
        return;
      }
      lastTapRef.current = now;
      if (region === 'head') eng.cheer();
      else eng.poke();
    },
    [openPanelOrDashboard],
  );

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    // 右键直接打开主面板（单击只负责逗豆奶），符合平时使用习惯
    if (e.button === 2) {
      e.preventDefault();
      e.stopPropagation();
      openPanelOrDashboard(false);
      return;
    }
    if (e.button !== 0 || clickThroughRef.current) return;
    const eng = engRef.current!;
    const f = eng.frame();
    const k = petScaleRef.current;
    const localY = (e.clientY - (f.y - PET_BOX_H * k)) / k;
    const localX = Math.abs(e.clientX - f.x) / k;
    let region: GrabInfo['region'] = 'body';
    // 贴合 3D 贴图骨架（盒 148×220）：头部约在盒内 y 13~128px、肚皮约 y 136~194px
    if (localY < 124 && localX < 60) region = 'head';
    else if (localY >= 132 && localY < 198 && localX < 48) region = 'belly';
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
    leaseStartRef.current = performance.now();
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
    leaseStartRef.current = 0;
    pushHitbox(false);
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


  const eng = engRef.current!;
  const scaleX = 1 + frame.squash;
  const scaleY = 1 - frame.squash;
  const airLift = Math.max(0, frame.groundY - frame.y);
  const shadowScale = Math.max(0.45, 1 - Math.min(0.55, airLift / 420));
  const isPanic = frame.action === 'panic';
  const k = petScale;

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
        /* SVG 画布底部有少量留白，整体下移让脚底落在地面基线 y；角色朝右为正方向，走路/跑步不再镜像 */
        #petStageRig { transform: translateY(${PET_RIG_FEET_INSET}px); }
      `}</style>

      {/* 告警珊瑚色脉冲底圈（无文字气泡） */}
      {isPanic && (
        <div
          style={{
            position: 'absolute',
            left: frame.x,
            top: frame.groundY - 12 * k,
            width: 128 * k,
            height: 30 * k,
            marginLeft: -64 * k,
            borderRadius: '50%',
            border: `${Math.max(2, Math.min(8, 2 * k))}px solid rgba(248,113,113,.9)`,
            boxShadow: '0 0 18px rgba(248,113,113,.55)',
            animation: 'pet-alert-ring .85s ease-out infinite',
            pointerEvents: 'none',
          }}
        />
      )}

      {/* 豆奶本体：脚底坐标 (x, y) 对齐任务栏上沿 / 豆包窗口顶缘；Ctrl+滚轮缩放围绕脚底中心放大缩小 */}
      <div
        style={{
          position: 'absolute',
          left: 0,
          top: 0,
          width: PET_BOX_W,
          height: PET_BOX_H,
          transformOrigin: '50% 100%',
          transform: `translate3d(${frame.x}px, ${frame.y}px, 0) translate(-50%, -100%) scale(${k})`,
          pointerEvents: 'none',
          willChange: 'transform',
        }}
      >
        {/* 落地阴影：随腾空高度缩小变淡 */}
        <div
          style={{
            position: 'absolute',
            left: '50%',
            bottom: 0,
            width: 108,
            height: 24,
            transform: `translateX(-50%) scale(${shadowScale})`,
            background: 'radial-gradient(ellipse at center, rgba(46,30,12,.30) 0%, rgba(46,30,12,.14) 42%, rgba(46,30,12,0) 72%)',
            filter: 'blur(2px)',
            opacity: airLift > 4 ? 0 : 1,
            transition: 'opacity .12s',
            pointerEvents: 'none',
          }}
        />
        {/* SVG 骨架动图：骨架摆动由引擎每帧写入 CSS 变量（--arm-l/--leg-l/--gaze-x 等） */}
        <div
          ref={rigHostRef}
          className="pet-host"
          aria-hidden="true"
          style={{
            position: 'absolute',
            left: 0,
            top: 0,
            width: PET_BOX_W,
            height: PET_BOX_H,
            transformOrigin: '50% 97.4%',
            transform: `translateY(${frame.bob}px) rotate(${frame.tilt}deg) scale(${scaleX}, ${scaleY})`,
            filter: isPanic
              ? 'drop-shadow(0 0 12px rgba(248,113,113,.38)) drop-shadow(0 8px 8px rgba(40,24,8,.18))'
              : 'drop-shadow(0 8px 8px rgba(40,24,8,.20)) saturate(1.03)',
            pointerEvents: 'none',
            willChange: 'transform',
          }}
          dangerouslySetInnerHTML={{ __html: rigHtml }}
        />
        {/* 命中椭圆：与 Rust 侧 hitbox 椭圆完全重合（中心 = hitCenter），不再有透明死区或误触框 */}
        <div
          role="button"
          aria-label={`豆奶桌宠 · ${PET_ACTIONS_META[frame.action].label}`}
          title={`${pet.title} · 单击逗豆奶 · 右键打开面板 · 双击打开分析台 · 拖动可抛掷 · Ctrl+滚轮缩放`}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={(e) => endGrab(e)}
          onPointerCancel={(e) => endGrab(e, true)}
          onContextMenu={(e) => e.preventDefault()}
          style={{
            position: 'absolute',
            left: PET_BOX_W / 2,
            top: PET_BOX_H - PET_HIT_OFFSET_Y,
            width: PET_HIT_RX * 2,
            height: PET_HIT_RY * 2,
            transform: 'translate(-50%, -50%)',
            borderRadius: '50%',
            pointerEvents: clickThrough ? 'none' : 'auto',
            cursor: frame.dragging ? 'grabbing' : 'grab',
            touchAction: 'none',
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

      {/* 首次出现提示（5s 后消失，不抢焦点） */}
      {showHint && (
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
          单击逗豆奶 · 右键打开面板 · 拖动可抛掷 · 双击打开分析台 · Ctrl+滚轮缩放豆奶
        </div>
      )}
      {/* Ctrl+滚轮缩放豆奶时的百分比提示 */}
      {scaleHud != null && (
        <div
          data-pet-scale-hud="1"
          style={{
            position: 'absolute',
            top: 16,
            left: '50%',
            transform: 'translateX(-50%)',
            minWidth: 74,
            padding: '5px 12px',
            borderRadius: 999,
            textAlign: 'center',
            fontSize: 12,
            fontWeight: 700,
            color: 'rgb(var(--ink-rgb))',
            background: 'rgb(var(--surface-rgb) / .88)',
            backdropFilter: 'blur(14px)',
            border: '1px solid rgb(var(--ink-rgb) / .12)',
            boxShadow: '0 8px 22px rgba(0,0,0,.16)',
            pointerEvents: 'none',
            whiteSpace: 'nowrap',
          }}
        >
          豆奶 {Math.round(petScale * 100)}%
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