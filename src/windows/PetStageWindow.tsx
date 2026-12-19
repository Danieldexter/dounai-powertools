// 全屏桌宠舞台（#/pet-stage）：60fps 物理/行为引擎 + 内联 SVG 骨架动图 + Canvas 粒子 + 合成音效 +
// 动态穿透命中圆上报。窗口本身由 Rust pet_stage.rs 维护为无焦点全屏透明层。
// 性能：rAF 主循环直接写 DOM（transform / 阴影 / 告警圈 / 粒子 Canvas），React state 只在低频事件（动作、拖拽、缩放、提示）更新。
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { isTauri, saveSettings, setWindowMode } from '../lib/api';
import { buildPetSvg } from '../lib/pet';
import { derivePetState } from '../components/PetRig';
import type { PetMood } from '../lib/pet';
import { usePowertoolsStore } from '../store/usePowertoolsStore';
import { PET_ACTIONS_META, PET_BOX_H, PET_BOX_W, PET_HIT_OFFSET_Y, PET_HIT_RX, PET_HIT_RY, PET_RIG_FEET_INSET } from '../pet/assets';
import type { PetAction } from '../pet/assets';
import { PetAudio, unlockPetAudio } from '../pet/audio';
import { cloneTtlForCount, PetEngine, type PetFrame, type PetParticle, type StageInput, type StageMode } from '../pet/engine';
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

const LS_MUTED = 'dounai:pet-muted';
const LS_PET_SCALE = 'dounai:pet-scale';
/** 角色缩放：40% 起，放大不设上限；按住 Ctrl 滚动滚轮调节（Ctrl+0 还原 100%，设置页也可重置） */
const PET_SCALE_MIN = 0.4;
const PET_SCALE_DEFAULT = 1;

const RIG_FILTER_PANIC = 'drop-shadow(0 0 12px rgba(248,113,113,.38)) drop-shadow(0 8px 8px rgba(40,24,8,.18))';
const RIG_FILTER_NORMAL = 'drop-shadow(0 8px 8px rgba(40,24,8,.20)) saturate(1.03)';
/** 分身残影：淡蓝查克拉辉光 + 略提亮，与本体一眼区分 */
const RIG_FILTER_CLONE = 'drop-shadow(0 0 11px rgba(120,200,255,.62)) drop-shadow(0 8px 8px rgba(40,24,8,.15)) saturate(1.08) brightness(1.03)';
/** 唱跳篮球道具直径（CSS px，随角色缩放同步） */
const BALL_D = 40;

function clampPetScale(v: number): number {
  if (!Number.isFinite(v)) return PET_SCALE_DEFAULT;
  return Math.max(PET_SCALE_MIN, Math.round(v * 100) / 100);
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

function loadMuted(): boolean {
  try {
    return localStorage.getItem(LS_MUTED) === '1';
  } catch {
    return false;
  }
}

function stageModeOf(raw: unknown): StageMode {
  return raw === 'perch' || raw === 'quiet' ? raw : 'free';
}

interface GrabInfo {
  pointerId: number;
  startX: number;
  startY: number;
  grabDX: number;
  grabDY: number;
  region: 'head' | 'belly' | 'legs' | 'body';
  /** 左键按下拖动已超过阈值并开始拎起（任意部位均可） */
  dragging: boolean;
  /** 按下时刻（长按判定） */
  downAt: number;
  /** 长按已触发（头部=分身术 / 肚皮=捧腹大笑 / 脚边=唱跳篮球），松手时不再当作普通点击 */
  longFired: boolean;
}

/** 在独立 Canvas 上直绘粒子（扬尘 / 爱心 / Zzz / 金星 / 汗滴 / 音符 / 闪光），不再每帧触发 React 重渲染 */
function drawParticles(canvas: HTMLCanvasElement, particles: PetParticle[]) {
  const cw = window.innerWidth || 1280;
  const ch = window.innerHeight || 800;
  const dpr = window.devicePixelRatio || 1;
  const pw = Math.max(1, Math.round(cw * dpr));
  const ph = Math.max(1, Math.round(ch * dpr));
  if (canvas.width !== pw || canvas.height !== ph) {
    canvas.width = pw;
    canvas.height = ph;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cw, ch);
  if (!particles.length) return;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const p of particles) {
    const fade = Math.min(1, p.life / (p.max * 0.42));
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate((p.rot * Math.PI) / 180);
    switch (p.kind) {
      case 'dust': {
        ctx.globalAlpha = fade * 0.85;
        const r = Math.max(1, p.size / 2);
        const gr = ctx.createRadialGradient(0, 0, 0, 0, 0, r);
        gr.addColorStop(0, 'rgba(255,250,238,.95)');
        gr.addColorStop(0.55, 'rgba(255,240,214,.5)');
        gr.addColorStop(1, 'rgba(255,240,214,0)');
        ctx.fillStyle = gr;
        ctx.beginPath();
        ctx.ellipse(0, 0, r, r * 0.8, 0, 0, Math.PI * 2);
        ctx.fill();
        break;
      }
      case 'heart':
        ctx.globalAlpha = fade;
        ctx.fillStyle = p.color || '#ff7d9d';
        ctx.shadowColor = 'rgba(255,110,150,.35)';
        ctx.shadowBlur = 6;
        ctx.font = `700 ${p.size}px system-ui, sans-serif`;
        ctx.fillText('♥', 0, 0);
        break;
      case 'zzz':
        ctx.globalAlpha = fade * 0.8;
        ctx.fillStyle = 'rgb(120,108,96)';
        ctx.font = `800 ${p.size}px ui-rounded, system-ui, sans-serif`;
        ctx.fillText('z', 0, 0);
        break;
      case 'star':
        ctx.globalAlpha = fade;
        ctx.fillStyle = p.color || '#f4b63f';
        ctx.shadowColor = 'rgba(244,182,63,.7)';
        ctx.shadowBlur = 8;
        ctx.font = `${p.size}px system-ui, sans-serif`;
        ctx.fillText('★', 0, 0);
        break;
      case 'sweat': {
        ctx.globalAlpha = fade;
        const w = p.size * 0.36;
        const h = p.size * 0.5;
        const grad = ctx.createLinearGradient(-w, -h, w, h);
        grad.addColorStop(0, 'rgba(199,235,255,.95)');
        grad.addColorStop(1, 'rgba(112,184,240,.85)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.ellipse(0, 0, w, h, 0, 0, Math.PI * 2);
        ctx.fill();
        break;
      }
      case 'note':
        ctx.globalAlpha = fade;
        ctx.fillStyle = p.color || '#e89b3c';
        ctx.font = `800 ${p.size}px system-ui, sans-serif`;
        ctx.fillText('♪', 0, 0);
        break;
      case 'haha':
        ctx.globalAlpha = fade;
        ctx.fillStyle = p.color || '#e8794a';
        ctx.shadowColor = 'rgba(226,110,80,.38)';
        ctx.shadowBlur = 6;
        ctx.font = `800 ${p.size}px ui-rounded, "Microsoft YaHei", system-ui, sans-serif`;
        ctx.fillText('哈', 0, 0);
        break;
      case 'puff': {
        // 分身烟雾：向外膨胀并淡出的暖白烟团
        ctx.globalAlpha = fade * 0.78;
        const prog = 1 - p.life / p.max;
        const r = Math.max(1, (p.size / 2) * (1 + prog * 0.9));
        const gr = ctx.createRadialGradient(0, 0, 0, 0, 0, r);
        gr.addColorStop(0, 'rgba(255,253,247,.95)');
        gr.addColorStop(0.55, 'rgba(226,234,244,.6)');
        gr.addColorStop(1, 'rgba(226,234,244,0)');
        ctx.fillStyle = gr;
        ctx.beginPath();
        ctx.ellipse(0, 0, r, r * 0.88, 0, 0, Math.PI * 2);
        ctx.fill();
        break;
      }
      default:
        ctx.globalAlpha = fade;
        ctx.fillStyle = p.color || '#ffd27a';
        ctx.shadowColor = 'rgba(255,210,122,.65)';
        ctx.shadowBlur = 8;
        ctx.font = `${p.size}px system-ui, sans-serif`;
        ctx.fillText('✦', 0, 0);
        break;
    }
    ctx.restore();
  }
}

/** 影分身消失前淡出 + 微缩的时长（秒） */
const CLONE_FADE_S = 0.8;
/** 连点召唤影分身：滚动窗口内累计 CLONE_TAP_NEED 次点击即出 1 个分身（窗口放宽到 3 秒，从容连点也能触发） */
const CLONE_TAP_NEED = 3;
const CLONE_TAP_WINDOW_MS = 3000;
/** 连点期间（每点一下后 3.2 秒内）临时放大命中椭圆，追着走动的豆奶点也能点中 */
const TAP_HIT_BOOST = 1.4;
const TAP_BOOST_HOLD_MS = 3200;
/** 双击头部打开分析台的确认延迟：给第 3 下连点留出取消窗口 */
const DBL_CONFIRM_MS = 600;
const DBL_INTERVAL_MS = 320;

interface CloneDom {
  box: HTMLDivElement;
  host: HTMLDivElement | null;
  shadow: HTMLDivElement | null;
}

interface CloneRuntime {
  eng: PetEngine;
  driver: PetRigDriver;
  /** 出生时刻（秒，performance.now()/1000 时间轴；页面隐藏时也按真实时间计时） */
  bornAt: number;
  ttl: number;
  svg: SVGSVGElement | null;
  mood: PetMood;
}

/** 独立影分身演员：自带一份 2.5D 骨架 SVG，位置 / 姿态 / 透明度由主循环 rAF 直写 DOM；memo 避免新增/移除分身时重复重渲染已有分身 */
const CloneActor = memo(function CloneActor({
  id,
  html,
  register,
}: {
  id: number;
  html: string;
  register: (id: number, dom: CloneDom | null) => void;
}) {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const shadowRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!boxRef.current) return;
    register(id, { box: boxRef.current, host: hostRef.current, shadow: shadowRef.current });
    return () => register(id, null);
  }, [id, register]);
  return (
    <div
      ref={boxRef}
      style={{
        position: 'absolute',
        left: 0,
        top: 0,
        width: PET_BOX_W,
        height: PET_BOX_H,
        transformOrigin: '50% 100%',
        opacity: 0,
        pointerEvents: 'none',
        willChange: 'transform, opacity',
      }}
    >
      <div
        ref={shadowRef}
        style={{
          position: 'absolute',
          left: '50%',
          bottom: 0,
          width: 108,
          height: 24,
          background: 'radial-gradient(ellipse at center, rgba(46,30,12,.24) 0%, rgba(46,30,12,.11) 42%, rgba(46,30,12,0) 72%)',
          filter: 'blur(2px)',
          pointerEvents: 'none',
        }}
      />
      <div
        ref={hostRef}
        className="pet-host"
        aria-hidden="true"
        style={{
          position: 'absolute',
          left: 0,
          top: 0,
          width: PET_BOX_W,
          height: PET_BOX_H,
          transformOrigin: '50% 97.4%',
          filter: RIG_FILTER_CLONE,
          pointerEvents: 'none',
          willChange: 'transform',
        }}
        dangerouslySetInnerHTML={{ __html: html }}
      />
    </div>
  );
});

export function PetStageWindow() {
  const snapshot = usePowertoolsStore((s) => s.snapshot);
  const pet = derivePetState(snapshot);
  const petRoam = snapshot?.settings.pet_roam !== false;
  const clickThrough = snapshot?.settings.pet_click_through === true;
  const stageMode = stageModeOf(snapshot?.settings.pet_stage_mode);

  const [petScale, setPetScale] = useState<number>(loadPetScale);
  const petScaleRef = useRef(petScale);
  petScaleRef.current = petScale;
  const [scaleHud, setScaleHud] = useState<number | null>(null);
  const scaleHudTimerRef = useRef<number | null>(null);
  const scaleSaveTimerRef = useRef<number | null>(null);

  const engRef = useRef<PetEngine | null>(null);
  if (!engRef.current) {
    engRef.current = new PetEngine(window.innerWidth || 1280, window.innerHeight || 800);
    engRef.current.setScale(petScale);
  }

  const [ui, setUi] = useState<{ action: PetAction; dragging: boolean }>(() => ({ action: engRef.current!.frame().action, dragging: false }));
  const uiRef = useRef(ui);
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
  const hoverPatRef = useRef<number | null>(null);
  const lastTapRef = useRef(0);
  /** 双击头部打开分析台的延迟定时器：给连点 3 下召唤影分身留出判定窗口（第 3 击命中则取消打开分析台） */
  const dblTimerRef = useRef<number | null>(null);
  const hitRef = useRef<HTMLDivElement | null>(null);
  /** 连点命中放大截止时刻（performance.now()）：期间 DOM 命中椭圆与 Rust 动态穿透上报同步临时放大 */
  const tapBoostUntilRef = useRef(0);
  const lastMouseRef = useRef({ x: window.innerWidth * 0.7, y: window.innerHeight * 0.6 });
  const lastHitRef = useRef({ cx: -99999, cy: -99999, rx: -1, ry: -1, drag: false, t: 0 });
  /** 缩小豆奶时短时保留缩小前的命中椭圆，避免鼠标还在原位置却因命中区先缩小而收不到后续滚轮事件 */
  const zoomHitBoostRef = useRef<{ until: number; scale: number } | null>(null);
  const lastSizeRef = useRef({ w: window.innerWidth, h: window.innerHeight });

  // 直接写 DOM 的节点引用（60fps 不经过 React）
  const petBoxRef = useRef<HTMLDivElement | null>(null);
  const shadowRef = useRef<HTMLDivElement | null>(null);
  const alertRingRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastPanicRef = useRef(false);

  // SVG 骨架：一次注入，60fps 由 PetRigDriver 直接改 CSS 变量与 data 属性（不重建 DOM）
  const rigHtml = useMemo(() => buildPetSvg('petStageRig'), []);
  const rigHostRef = useRef<HTMLDivElement | null>(null);
  const rigSvgRef = useRef<SVGSVGElement | null>(null);
  const rigDriverRef = useRef<PetRigDriver | null>(null);
  if (!rigDriverRef.current) rigDriverRef.current = new PetRigDriver();

  // 分身术镜像分身：独立作用域的第二份骨架，按引擎 clone 帧同步渲染 / 显隐
  const cloneRigHtml = useMemo(() => buildPetSvg('petStageRigClone'), []);
  const cloneBoxRef = useRef<HTMLDivElement | null>(null);
  const cloneHostRef = useRef<HTMLDivElement | null>(null);
  const cloneSvgRef = useRef<SVGSVGElement | null>(null);
  const cloneDriverRef = useRef<PetRigDriver | null>(null);
  if (!cloneDriverRef.current) cloneDriverRef.current = new PetRigDriver();
  const cloneVisibleRef = useRef(false);

  // 连点召唤的独立影分身（数量无上限，每个分身一套独立引擎 + 独立骨架 DOM；数量越多存活越短：180s / 当前数量，下限 3s）
  const [cloneIds, setCloneIds] = useState<number[]>([]);
  const cloneSeqRef = useRef(1);
  const cloneHtmlRef = useRef<Map<number, string>>(new Map());
  const cloneDomRef = useRef<Map<number, CloneDom>>(new Map());
  const cloneRuntimeRef = useRef<Map<number, CloneRuntime>>(new Map());
  /** 连点计数时间戳（performance.now()，1.5s 窗口内累计 3 次触发一次影分身） */
  const tapBurstRef = useRef<number[]>([]);
  const registerCloneDom = useCallback((id: number, dom: CloneDom | null) => {
    if (dom) cloneDomRef.current.set(id, dom);
    else cloneDomRef.current.delete(id);
  }, []);

  // 唱跳篮球道具：独立 DOM（内联 SVG 画球），按引擎 ball 帧直写位置 / 自转 / 显隐
  const ballRef = useRef<HTMLDivElement | null>(null);
  const ballVisibleRef = useRef(false);
  /** 长按手势：头部 620ms = 分身术；肚皮 420ms = 挠痒痒捧腹大笑；脚边 520ms = 唱跳篮球（定时器在松手 / 开始拖动 / 失焦 / 卸载时清除） */
  const longPressTimerRef = useRef<number | null>(null);
  const clearLongPress = useCallback(() => {
    if (longPressTimerRef.current != null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  }, []);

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
    const tapBoost = nowMs < tapBoostUntilRef.current ? TAP_HIT_BOOST : 1;
    void invoke('pet_stage_hitbox', {
      cx: ox + hc.x * dpr,
      cy: oy + hc.y * dpr,
      rx: off ? 0 : PET_HIT_RX * hitK * tapBoost * dpr,
      ry: off ? 0 : PET_HIT_RY * hitK * tapBoost * dpr,
      dragging,
    }).catch(() => {});
  }, []);

  const flashScaleHud = useCallback((v: number) => {
    setScaleHud(v);
    if (scaleHudTimerRef.current != null) window.clearTimeout(scaleHudTimerRef.current);
    scaleHudTimerRef.current = window.setTimeout(() => setScaleHud(null), 1100);
  }, []);

  /** 统一缩放入口：同步引擎 / 本地缓存 / 命中椭圆；persist=true 时防抖写回 settings.pet_scale（跨窗口同步） */
  const applyScale = useCallback(
    (raw: number, persist: boolean): boolean => {
      const next = clampPetScale(raw);
      const cur = petScaleRef.current;
      if (next === cur) return false;
      const now = performance.now();
      if (next < cur) {
        const prevBoost = zoomHitBoostRef.current;
        const keep = prevBoost && now <= prevBoost.until ? Math.max(prevBoost.scale, cur) : cur;
        zoomHitBoostRef.current = { until: now + 1600, scale: keep };
      }
      petScaleRef.current = next;
      engRef.current?.setScale(next);
      for (const rt of cloneRuntimeRef.current.values()) rt.eng.setScale(next);
      setPetScale(next);
      try {
        localStorage.setItem(LS_PET_SCALE, String(next));
      } catch {
        /* ignore */
      }
      pushHitbox(false);
      if (persist && isTauri) {
        if (scaleSaveTimerRef.current != null) window.clearTimeout(scaleSaveTimerRef.current);
        scaleSaveTimerRef.current = window.setTimeout(() => {
          scaleSaveTimerRef.current = null;
          void saveSettings({ pet_scale: clampPetScale(petScaleRef.current) }).catch(() => {});
        }, 320);
      }
      return true;
    },
    [pushHitbox],
  );

  /** 连点召唤影分身：在主宠身旁「噗」地冒出一个独立的豆奶复制体，自带走位引擎，落地即自由漫步/小跑 */
  const spawnClone = useCallback(() => {
    const eng = engRef.current;
    if (!eng) return;
    // 数量无上限：随着分身变多，每个分身的存活时长按 180s / 当前数量 缩短（下限 3s），旧分身的计时也同步收紧
    // 戳跳腾空时也照样允许分身（生成点落在主宠脚下的地面基准线 groundY）
    const k = petScaleRef.current;
    const w = window.innerWidth || 1280;
    const h = window.innerHeight || 800;
    const dir: 1 | -1 = Math.random() < 0.5 ? -1 : 1;
    const edge = 24 * k;
    const cx = Math.max(edge, Math.min(w - edge, eng.x + dir * 26 * k));
    const cy = eng.groundY;
    const ce = new PetEngine(w, h);
    ce.setScale(k);
    ce.specials = false;
    ce.x = cx;
    ce.y = cy;
    ce.groundY = cy;
    ce.targetX = cx;
    ce.xMin = edge;
    ce.xMax = Math.max(edge, w - edge);
    ce.facing = dir;
    ce.patrolDir = dir;
    ce.simTime = Math.random() * 10;
    ce.kickRoam();
    const id = cloneSeqRef.current++;
    const live = cloneRuntimeRef.current.size + 1;
    const ttlNow = cloneTtlForCount(live);
    for (const rt of cloneRuntimeRef.current.values()) {
      if (rt.ttl > ttlNow) rt.ttl = ttlNow;
    }
    cloneHtmlRef.current.set(id, buildPetSvg(`petStageRigClone-${id}`));
    cloneRuntimeRef.current.set(id, {
      eng: ce,
      driver: new PetRigDriver(),
      bornAt: performance.now() / 1000,
      ttl: ttlNow,
      svg: null,
      mood: 'happy',
    });
    setCloneIds((prev) => [...prev, id]);
    setShowHint(false);
    eng.summonFx(cx, cy, dir);
  }, []);

  // 从设置同步缩放（设置页重置 / 其它窗口改动）
  const settingsScale = snapshot?.settings?.pet_scale;
  useEffect(() => {
    if (typeof settingsScale === 'number' && Number.isFinite(settingsScale)) applyScale(settingsScale, false);
  }, [settingsScale, applyScale]);

  // Ctrl + 滚轮缩放豆奶本体（仅在鼠标悬停在豆奶命中区时舞台窗口才会接收滚轮事件）；Ctrl+0 还原 100%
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
      // 4 倍以内按固定步进（0.1 / 0.25 / 0.5）；超过 4 倍后按 20% 比例步进，可以一直滚到任意大（不设上限）
      const step = cur < 2 ? 0.1 : cur < 4 ? 0.25 : cur < 8 ? 0.5 : cur * 0.2;
      const next = clampPetScale(cur + dir * step);
      if (applyScale(next, true)) {
        setShowHint(false);
        flashScaleHud(petScaleRef.current);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && !e.altKey && !e.metaKey && (e.key === '0' || e.code === 'Digit0' || e.code === 'Numpad0')) {
        e.preventDefault();
        if (applyScale(1, true)) flashScaleHud(1);
      }
    };
    window.addEventListener('wheel', onWheel, { passive: false, capture: true });
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('wheel', onWheel, true);
      window.removeEventListener('keydown', onKey);
      if (scaleHudTimerRef.current != null) {
        window.clearTimeout(scaleHudTimerRef.current);
        scaleHudTimerRef.current = null;
      }
      if (scaleSaveTimerRef.current != null) {
        window.clearTimeout(scaleSaveTimerRef.current);
        scaleSaveTimerRef.current = null;
      }
    };
  }, [applyScale, flashScaleHud]);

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
      if (dblTimerRef.current != null) window.clearTimeout(dblTimerRef.current);
      clearLongPress();
    },
    [clearLongPress]
  );

  // 订阅 Rust 舞台事件（定向投递给 pet_stage：光标物理坐标、工作区、豆包窗口矩形、退让状态）；浏览器演示退化为本地鼠标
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

  // 主循环：60fps 物理/行为 + 粒子 + 音效 + 命中圆上报（移动超 3px 或 300ms 心跳）。
  // 定位 transform / 阴影 / 告警圈 / 粒子全部直写 DOM 或 Canvas，不再每帧 setState 触发整棵组件树 diff。
  useEffect(() => {
    const eng = engRef.current!;
    let raf = 0;
    let last = performance.now();
    const applyFrame = (fr: PetFrame, now: number, extraParticles?: PetParticle[] | null) => {
      const k = petScaleRef.current;
      const box = petBoxRef.current;
      if (box) box.style.transform = `translate3d(${fr.x}px, ${fr.y}px, 0) translate(-50%, -100%) scale(${k})`;
      const airLift = Math.max(0, fr.groundY - fr.y);
      const sh = shadowRef.current;
      if (sh) {
        const ss = Math.max(0.45, 1 - Math.min(0.55, airLift / 420));
        sh.style.transform = `translateX(-50%) scale(${ss})`;
        sh.style.opacity = airLift > 4 ? '0' : '1';
      }
      const host = rigHostRef.current;
      if (host) {
        const scaleX = 1 + fr.squash;
        const scaleY = 1 - fr.squash;
        host.style.transform = `translateY(${fr.bob}px) rotate(${fr.tilt}deg) scale(${scaleX}, ${scaleY})`;
        const panic = fr.action === 'panic';
        if (panic !== lastPanicRef.current) {
          lastPanicRef.current = panic;
          host.style.filter = panic ? RIG_FILTER_PANIC : RIG_FILTER_NORMAL;
        }
      }
      const ring = alertRingRef.current;
      if (ring) {
        const panic = fr.action === 'panic';
        ring.style.display = panic ? 'block' : 'none';
        if (panic) {
          ring.style.left = `${fr.x}px`;
          ring.style.top = `${fr.groundY - 12 * k}px`;
          ring.style.width = `${128 * k}px`;
          ring.style.height = `${30 * k}px`;
          ring.style.marginLeft = `${-64 * k}px`;
          ring.style.borderWidth = `${Math.max(2, Math.min(8, 2 * k))}px`;
        }
      }
      // 分身术镜像分身：位置 / 透明度 / 镜像翻转 / 同步骨架姿态全部直写 DOM
      const cb = cloneBoxRef.current;
      if (cb) {
        const cl = fr.clone;
        if (cl && cl.alpha > 0.01) {
          cloneVisibleRef.current = true;
          cb.style.opacity = cl.alpha.toFixed(3);
          cb.style.transform = `translate3d(${fr.x + cl.dx}px, ${fr.y + cl.dy}px, 0) translate(-50%, -100%) scale(${k * cl.scale}) scaleX(-1)`;
          const ch = cloneHostRef.current;
          if (ch) {
            const scaleX = 1 + fr.squash;
            const scaleY = 1 - fr.squash;
            ch.style.transform = `translateY(${fr.bob}px) rotate(${fr.tilt}deg) scale(${scaleX}, ${scaleY})`;
          }
          const csvg = cloneSvgRef.current ?? (cloneSvgRef.current = cloneHostRef.current?.querySelector('svg') ?? null);
          if (csvg) cloneDriverRef.current!.update(csvg, fr, moodRef.current, now / 1000);
        } else if (cloneVisibleRef.current) {
          cloneVisibleRef.current = false;
          cb.style.opacity = '0';
          cloneDriverRef.current!.reset();
        }
      }
      // 唱跳篮球道具：球心定位到脚底坐标 + 引擎给出的相对偏移；自转 + 随角色缩放
      const bb = ballRef.current;
      if (bb) {
        const bl = fr.ball;
        if (bl && bl.alpha > 0.01) {
          ballVisibleRef.current = true;
          bb.style.opacity = bl.alpha.toFixed(3);
          bb.style.transform = `translate3d(${fr.x + bl.dx}px, ${fr.y + bl.dy}px, 0) translate(-50%, -50%) scale(${k * bl.scale}) rotate(${bl.spin.toFixed(1)}deg)`;
        } else if (ballVisibleRef.current) {
          ballVisibleRef.current = false;
          bb.style.opacity = '0';
        }
      }
      const cv = canvasRef.current;
      if (cv) drawParticles(cv, extraParticles && extraParticles.length ? fr.particles.concat(extraParticles) : fr.particles);
      // React state 仅在低频事件（动作切换 / 拖拽开始结束）更新：无障碍标签、光标指针、文案
      if (fr.action !== uiRef.current.action || fr.dragging !== uiRef.current.dragging) {
        uiRef.current = { action: fr.action, dragging: fr.dragging };
        setUi(uiRef.current);
      }
      void now;
    };
    const tick = (now: number) => {
      const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
      last = now;
      const w = window.innerWidth || 1280;
      const h = window.innerHeight || 800;
      if (lastSizeRef.current.w !== w || lastSizeRef.current.h !== h) {
        lastSizeRef.current = { w, h };
        eng.setBounds(w, h);
        for (const rt of cloneRuntimeRef.current.values()) rt.eng.setBounds(w, h);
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

      // 独立影分身：各自推进物理/行为引擎，直写各自 DOM；到点前 0.8s 淡出，到点化烟并卸载
      const k = petScaleRef.current;
      let cloneParticles: PetParticle[] | null = null;
      if (cloneRuntimeRef.current.size) {
        const nowSec = now / 1000;
        // 数量越多存活越短：按当前存活数量收紧每个分身的有效存活上限（只缩不涨：数量回落也不会让幸存分身变长命）
        const ttlCap = cloneTtlForCount(cloneRuntimeRef.current.size);
        for (const [cid, rt] of cloneRuntimeRef.current) {
          const ce = rt.eng;
          if (rt.ttl > ttlCap) rt.ttl = ttlCap;
          ce.update(dt, { cursorX, cursorY, mood: rt.mood, shaking: false, roam: true, mode: 'free', perch: null });
          ce.drainSounds(); // 分身的脚步/动作音不播放，避免多只叠音吵闹；出现/消失音效由主引擎发
          const remaining = rt.ttl - (nowSec - rt.bornAt);
          if (remaining <= 0) {
            eng.poofAt(ce.x, ce.y);
            cloneRuntimeRef.current.delete(cid);
            cloneHtmlRef.current.delete(cid);
            cloneDomRef.current.delete(cid);
            const deadId = cid;
            setCloneIds((prev) => prev.filter((x) => x !== deadId));
            continue;
          }
          const dom = cloneDomRef.current.get(cid);
          const cf = ce.frame();
          if (dom) {
            const fade = remaining < CLONE_FADE_S ? Math.max(0, remaining / CLONE_FADE_S) : 1;
            dom.box.style.opacity = (fade * 0.96).toFixed(3);
            dom.box.style.transform = `translate3d(${cf.x}px, ${cf.y}px, 0) translate(-50%, -100%) scale(${k * (1 - 0.06 * (1 - fade))})`;
            const airLift = Math.max(0, cf.groundY - cf.y);
            if (dom.shadow) {
              const ss = Math.max(0.45, 1 - Math.min(0.55, airLift / 420));
              dom.shadow.style.transform = `translateX(-50%) scale(${ss})`;
              dom.shadow.style.opacity = airLift > 4 ? '0' : '1';
            }
            if (dom.host) {
              dom.host.style.transform = `translateY(${cf.bob}px) rotate(${cf.tilt}deg) scale(${1 + cf.squash}, ${1 - cf.squash})`;
            }
            const csvg = rt.svg ?? (rt.svg = dom.host?.querySelector('svg') ?? null);
            if (csvg) rt.driver.update(csvg, cf, rt.mood, nowSec);
          }
          if (cf.particles.length) {
            if (!cloneParticles) cloneParticles = [];
            for (const p of cf.particles) cloneParticles.push(p);
          }
        }
      }

      const fr = eng.frame();
      applyFrame(fr, now, cloneParticles);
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
      // 连点期间临时放大命中椭圆（DOM 命中层 + Rust 动态穿透上报同步），方便追着移动中的豆奶连续点击
      const tapNow = now < tapBoostUntilRef.current;
      const tapBoost = tapNow ? TAP_HIT_BOOST : 1;
      const hitDiv = hitRef.current;
      if (hitDiv && off === false) {
        const tag = tapNow ? '1' : '0';
        if (hitDiv.dataset.boost !== tag) {
          hitDiv.dataset.boost = tag;
          hitDiv.style.width = `${PET_HIT_RX * 2 * tapBoost}px`;
          hitDiv.style.height = `${PET_HIT_RY * 2 * tapBoost}px`;
        }
      }
      const phys = { cx: ox + hc.x * dpr, cy: oy + hc.y * dpr, rx: off ? 0 : PET_HIT_RX * hitK * tapBoost * dpr, ry: off ? 0 : PET_HIT_RY * hitK * tapBoost * dpr };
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
      clearLongPress();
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
  }, [pushHitbox, clearLongPress]);

  const openPanelOrDashboard = useCallback((dashboard: boolean) => {
    void setWindowMode(dashboard ? 'dashboard' : 'panel');
  }, []);

  const handleTap = useCallback(
    (region: GrabInfo['region'], altKey: boolean) => {
      const eng = engRef.current!;
      const now = performance.now();
      // Alt+点击：立即打开分析台
      if (altKey) {
        if (dblTimerRef.current != null) {
          window.clearTimeout(dblTimerRef.current);
          dblTimerRef.current = null;
        }
        lastTapRef.current = 0;
        tapBurstRef.current = [];
        openPanelOrDashboard(true);
        return;
      }
      // 连点计数（3 秒滚动窗口）：累计 3 下召唤一个影分身（数量无上限，越多存活越短：180s / 当前数量，下限 3s），分身自由漫步/小跑，到时化烟消失
      tapBoostUntilRef.current = now + TAP_BOOST_HOLD_MS;
      const taps = tapBurstRef.current.filter((t) => now - t < CLONE_TAP_WINDOW_MS);
      taps.push(now);
      const wantClone = taps.length >= CLONE_TAP_NEED;
      if (wantClone) {
        if (dblTimerRef.current != null) {
          window.clearTimeout(dblTimerRef.current);
          dblTimerRef.current = null;
        }
        lastTapRef.current = 0;
        tapBurstRef.current = [];
        spawnClone();
        return;
      }
      if (taps.length >= CLONE_TAP_NEED) {
        // 连点已满 3 下但这次没能召唤（分身已满 / 正被拖拽）：结束本次连点，不把它当成双击打开分析台
        tapBurstRef.current = [];
        if (dblTimerRef.current != null) {
          window.clearTimeout(dblTimerRef.current);
          dblTimerRef.current = null;
        }
        lastTapRef.current = 0;
        if (region === 'head') eng.cheer();
        else eng.poke();
        return;
      }
      tapBurstRef.current = taps;
      // 双击头部打开分析台：延迟确认是否三连点（连点第 3 下会取消并改为召唤影分身）
      if (region === 'head' && now - lastTapRef.current < DBL_INTERVAL_MS) {
        lastTapRef.current = now;
        if (dblTimerRef.current != null) window.clearTimeout(dblTimerRef.current);
        dblTimerRef.current = window.setTimeout(() => {
          dblTimerRef.current = null;
          lastTapRef.current = 0;
          tapBurstRef.current = [];
          openPanelOrDashboard(true);
        }, DBL_CONFIRM_MS);
        eng.cheer();
        return;
      }
      lastTapRef.current = now;
      if (region === 'head') eng.cheer();
      else eng.poke();
    },
    [openPanelOrDashboard, spawnClone],
  );

  /** 头部判定：贴合 3D 贴图骨架（盒 148×220），头部约在盒内 y 13~128px */
  const isHeadAt = useCallback((clientX: number, clientY: number): boolean => {
    const eng = engRef.current!;
    const f = eng.frame();
    const k = petScaleRef.current;
    const localY = (clientY - (f.y - PET_BOX_H * k)) / k;
    const localX = Math.abs(clientX - f.x) / k;
    return localY < 124 && localX < 60;
  }, []);

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    unlockPetAudio();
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
    // 贴合 3D 贴图骨架（盒 148×220）：头部约在盒内 y 13~128px、肚皮约 y 132~198px、脚边约 y 198px 以下
    if (localY < 124 && localX < 60) region = 'head';
    else if (localY >= 132 && localY < 198 && localX < 48) region = 'belly';
    else if (localY >= 198 && localX < 56) region = 'legs';
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      grabDX: f.x - e.clientX,
      grabDY: f.y - e.clientY,
      region,
      dragging: false,
      downAt: performance.now(),
      longFired: false,
    };
    // 长按（不动）：头部 620ms = 分身术；肚皮 420ms = 挠痒痒捧腹大笑；脚边 520ms = 唱跳篮球（开始拖动 / 松手 / 失焦都会取消定时器）
    clearLongPress();
    const grab = dragRef.current;
    const holdMs = region === 'head' ? 620 : region === 'belly' ? 420 : region === 'legs' ? 520 : 0;
    if (holdMs > 0) {
      longPressTimerRef.current = window.setTimeout(() => {
        longPressTimerRef.current = null;
        if (dragRef.current !== grab || grab.dragging || grab.longFired) return;
        grab.longFired = true;
        hoverPatRef.current = null;
        setShowHint(false);
        if (grab.region === 'head') engRef.current?.cloneSelf();
        else if (grab.region === 'belly') engRef.current?.laugh();
        else engRef.current?.playBasketball();
      }, holdMs);
    }
    leaseRef.current = true;
    leaseStartRef.current = performance.now();
    hoverPatRef.current = null;
    setShowHint(false);
    pushHitbox(true);
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d) {
      // 悬停头顶不按键水平来回晃动 = 摸头（累计位移达阈值触发 blush）；左键按住拖动则统一走拎起抛掷
      if (e.buttons === 0 && !clickThroughRef.current) {
        if (isHeadAt(e.clientX, e.clientY)) {
          const lastX = hoverPatRef.current;
          if (lastX != null) {
            const dx = e.clientX - lastX;
            if (Math.abs(dx) < 160) engRef.current?.addPat(dx);
          }
          hoverPatRef.current = e.clientX;
        } else {
          hoverPatRef.current = null;
        }
      }
      return;
    }
    if (e.pointerId !== d.pointerId) return;
    const eng = engRef.current!;
    const total = Math.hypot(e.clientX - d.startX, e.clientY - d.startY);
    if (!d.dragging && total >= 4) {
      d.dragging = true;
      clearLongPress();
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
    clearLongPress();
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
    if (cancelled || d.longFired) return;
    handleTap(d.region, e.altKey);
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
        #petStageRig, #petStageRigClone, [id^="petStageRigClone-"] { transform: translateY(${PET_RIG_FEET_INSET}px); }
      `}</style>

      {/* 告警珊瑚色脉冲底圈（无文字气泡）：显隐与位置由 rAF 直接写 ref，不触发重渲染 */}
      <div
        ref={alertRingRef}
        style={{
          position: 'absolute',
          left: 0,
          top: 0,
          width: 128,
          height: 30,
          display: 'none',
          borderRadius: '50%',
          borderStyle: 'solid',
          borderColor: 'rgba(248,113,113,.9)',
          boxShadow: '0 0 18px rgba(248,113,113,.55)',
          animation: 'pet-alert-ring .85s ease-out infinite',
          pointerEvents: 'none',
        }}
      />

      {/* 分身术镜像分身：独立作用域的第二份 2.5D 骨架，水平镜像；排在豆奶本体之前（z 序在下），分裂时从本体身后滑出、收回时滑回本体身后。位置 / 透明度 / 骨架变量由 rAF 直写，平时 opacity:0 */}
      <div
        ref={cloneBoxRef}
        style={{
          position: 'absolute',
          left: 0,
          top: 0,
          width: PET_BOX_W,
          height: PET_BOX_H,
          transformOrigin: '50% 100%',
          opacity: 0,
          pointerEvents: 'none',
          willChange: 'transform, opacity',
        }}
      >
        <div
          style={{
            position: 'absolute',
            left: '50%',
            bottom: 0,
            width: 108,
            height: 24,
            background: 'radial-gradient(ellipse at center, rgba(46,30,12,.26) 0%, rgba(46,30,12,.12) 42%, rgba(46,30,12,0) 72%)',
            filter: 'blur(2px)',
            pointerEvents: 'none',
          }}
        />
        <div
          ref={cloneHostRef}
          className="pet-host"
          aria-hidden="true"
          style={{
            position: 'absolute',
            left: 0,
            top: 0,
            width: PET_BOX_W,
            height: PET_BOX_H,
            transformOrigin: '50% 97.4%',
            filter: RIG_FILTER_CLONE,
            pointerEvents: 'none',
            willChange: 'transform',
          }}
          dangerouslySetInnerHTML={{ __html: cloneRigHtml }}
        />
      </div>

      {/* 连点召唤的独立影分身：每个分身一份独立骨架 SVG + 独立引擎，位置/姿态/透明度由主循环直写，到点化烟消失 */}
      {cloneIds.map((id) => (
        <CloneActor key={id} id={id} html={cloneHtmlRef.current.get(id) ?? ''} register={registerCloneDom} />
      ))}

      {/* 豆奶本体：脚底坐标 (x, y) 对齐任务栏上沿 / 豆包窗口顶缘；transform 由 rAF 直写 */}
      <div
        ref={petBoxRef}
        style={{
          position: 'absolute',
          left: 0,
          top: 0,
          width: PET_BOX_W,
          height: PET_BOX_H,
          transformOrigin: '50% 100%',
          pointerEvents: 'none',
          willChange: 'transform',
        }}
      >
        {/* 落地阴影：随腾空高度缩小变淡（rAF 直写 scale / opacity） */}
        <div
          ref={shadowRef}
          style={{
            position: 'absolute',
            left: '50%',
            bottom: 0,
            width: 108,
            height: 24,
            background: 'radial-gradient(ellipse at center, rgba(46,30,12,.30) 0%, rgba(46,30,12,.14) 42%, rgba(46,30,12,0) 72%)',
            filter: 'blur(2px)',
            transition: 'opacity .12s',
            pointerEvents: 'none',
          }}
        />
        {/* SVG 骨架动图：骨架摆动由引擎每帧写入 transform / CSS 变量（--arm-l/--leg-l/--gaze-x 等） */}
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
            filter: RIG_FILTER_NORMAL,
            pointerEvents: 'none',
            willChange: 'transform',
          }}
          dangerouslySetInnerHTML={{ __html: rigHtml }}
        />
        {/* 命中椭圆：与 Rust 侧 hitbox 椭圆完全重合（中心 = hitCenter），不再有透明死区或误触框 */}
        <div
          ref={hitRef}
          role="button"
          aria-label={`豆奶桌宠 · ${PET_ACTIONS_META[ui.action].label}`}
          title={`${pet.title} · 3 秒内连点 3 下召唤影分身（数量无上限，越多消失越快） · 单击逗豆奶 · 长按：脑袋分身术 / 肚皮捧腹大笑 / 脚边打篮球 · 右键打开面板 · 按住拖动可抛掷 · 头顶悬停晃手摸头 · 双击头部打开分析台 · Ctrl+滚轮缩放（无上限放大） / Ctrl+0 还原`}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={(e) => endGrab(e)}
          onPointerCancel={(e) => endGrab(e, true)}
          onPointerLeave={() => {
            hoverPatRef.current = null;
          }}
          onContextMenu={(e) => e.preventDefault()}
          style={{
            position: 'absolute',
            left: PET_BOX_W / 2,
            top: PET_BOX_H - PET_HIT_OFFSET_Y,
            width: PET_HIT_RX * 2,
            height: PET_HIT_RY * 2,
            transform: 'translate(-50%, -50%)',
            borderRadius: '50%',
            transition: 'width .16s ease, height .16s ease',
            pointerEvents: clickThrough ? 'none' : 'auto',
            cursor: ui.dragging ? 'grabbing' : 'grab',
            touchAction: 'none',
          }}
        />
      </div>

      {/* 唱跳篮球道具：内联 SVG 篮球，位于本体之上、粒子层之下；位置 / 自转 / 显隐由引擎 ball 帧直写，平时 opacity:0 */}
      <div
        ref={ballRef}
        aria-hidden="true"
        style={{
          position: 'absolute',
          left: 0,
          top: 0,
          width: BALL_D,
          height: BALL_D,
          opacity: 0,
          pointerEvents: 'none',
          willChange: 'transform, opacity',
          filter: 'drop-shadow(0 5px 5px rgba(40,24,8,.26))',
        }}
      >
        <svg viewBox="0 0 40 40" width="100%" height="100%" style={{ display: 'block' }}>
          <defs>
            <radialGradient id="petBallGrad" cx="36%" cy="30%" r="78%">
              <stop offset="0" stopColor="#ffc074" />
              <stop offset="0.52" stopColor="#f08a35" />
              <stop offset="1" stopColor="#c95f16" />
            </radialGradient>
          </defs>
          <circle cx="20" cy="20" r="18.4" fill="url(#petBallGrad)" stroke="#7a3a10" strokeWidth="1.7" />
          <path d="M20 1.6 V38.4 M1.6 20 H38.4" stroke="#7a3a10" strokeWidth="1.5" fill="none" />
          <path
            d="M6 7.4 C 13.6 14.2, 13.6 25.8, 6 32.6 M34 7.4 C 26.4 14.2, 26.4 25.8, 34 32.6"
            stroke="#7a3a10"
            strokeWidth="1.5"
            fill="none"
          />
          <ellipse cx="13.5" cy="11.5" rx="6" ry="3.4" fill="rgba(255,255,255,.30)" transform="rotate(-28 13.5 11.5)" />
        </svg>
      </div>

      {/* 粒子层：独立 Canvas 直绘（扬尘 / 爱心 / Zzz / 金星 / 汗滴 / 音符 / 闪光 / 哈字 / 烟雾） */}
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        style={{ position: 'absolute', left: 0, top: 0, width: '100%', height: '100%', pointerEvents: 'none' }}
      />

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
          3 秒内连点 3 下召唤影分身（无限分身 · 越多消失越快） · 单击逗豆奶 · 长按：脑袋分身术 / 肚皮捧腹大笑 / 脚边打篮球 · 右键面板 · 拖动可抛掷 · 摸头晃手 · Ctrl+滚轮缩放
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
      {/* 调试辅助：屏幕阅读器可读的当前动作；data-pet-x/y 供主循环以外的调试读取（低频更新，不参与 60fps） */}
      <span style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', opacity: 0 }} data-pet-action={ui.action} data-pet-mode={stageMode} data-pet-clones={cloneIds.length}>
        {PET_ACTIONS_META[ui.action].label}
      </span>
    </div>
  );
}