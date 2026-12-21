// 豆奶 60fps 行为/物理内核（纯 TS，无 React 依赖）：
// 自主漫游（walk/run/skid/jump/sit/sleep/wake/think/work）、拖拽抛掷抛物线撞墙回弹、重摔晕眩、
// 摸头累计位移害羞、连戳 4 次肚皮气鼓鼓、捧腹大笑、分身术、唱跳篮球、豆包工作状态联动（failed alert -> panic）、挤压弹簧与粒子。
import type { PetMood } from '../lib/pet';
import { PET_BOX_H, PET_HALF_W, PET_HIT_OFFSET_Y, type PetAction } from './assets';
import type { PetSound } from './audio';

export type StageMode = 'free' | 'quiet' | 'perch';

export interface StagePerch {
  x0: number;
  x1: number;
  groundY: number;
}

export interface StageInput {
  cursorX: number;
  cursorY: number;
  mood: PetMood;
  shaking: boolean;
  roam: boolean;
  mode: StageMode;
  perch: StagePerch | null;
}

export type ParticleKind = 'dust' | 'heart' | 'zzz' | 'star' | 'sweat' | 'note' | 'sparkle' | 'haha' | 'puff';

export interface PetParticle {
  id: number;
  kind: ParticleKind;
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
  size: number;
  rot: number;
  vr: number;
  color?: string;
}

export interface PetFrame {
  action: PetAction;
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** 物理像素？不，CSS px 舞台坐标；y 为脚底基线 */
  facing: 1 | -1;
  tilt: number;
  /** 步态相位（walk / run 累加），驱动 SVG 骨架四肢交替摆动 */
  phase: number;
  /** 视线水平偏移 -1..1（光标相对桌宠） */
  look: number;
  /** 视线垂直偏移 -1..1（光标相对桌宠头部） */
  lookY: number;
  /** 挤压弹簧标量 q：scaleX = 1+q，scaleY = 1-q */
  squash: number;
  bob: number;
  airborne: boolean;
  dragging: boolean;
  particles: PetParticle[];
  groundY: number;
  simTime: number;
  /** 当前动作已持续秒数（分身术 / 捧腹大笑等分阶段动作按它编排） */
  actT: number;
  /** 分身术：镜像分身的相对偏移 / 透明度 / 缩放；不在分身动作时为 null */
  clone: PetCloneFx | null;
  /** 唱跳篮球：篮球道具的相对位置 / 显隐 / 自转角度 / 缩放；不在篮球动作时为 null */
  ball: PetBallFx | null;
}

export interface PetCloneFx {
  /** 相对本体脚底的偏移（CSS px，已含体型缩放） */
  dx: number;
  dy: number;
  /** 0..1 显隐 */
  alpha: number;
  /** 相对本体尺寸的缩放 */
  scale: number;
}

export interface PetBallFx {
  /** 球心相对本体脚底 (x, y) 的偏移（CSS px，已含体型缩放） */
  dx: number;
  dy: number;
  /** 0..1 显隐 */
  alpha: number;
  /** 自转角（deg），顺时针为正 */
  spin: number;
  /** 相对基础球径的缩放 */
  scale: number;
}

/** 唱跳篮球总时长（秒）：接球 → 运球 → 换手 → 转球 → 抛接 → 铁山靠/抖肩 → 举球定格 */
export const BASKETBALL_DUR = 7.0;
/** 影分身（连点召唤）基准存活时长（秒）：只有 1 个分身时生效；数量越多存活越短，无数量上限 */
export const CLONE_TTL_S = 180;
/** 影分身最短存活时长（秒）：分身数量非常多时保底，避免瞬间蒸发 */
export const CLONE_MIN_TTL_S = 3;
/** 同时存在 count 个分身时每个分身的有效存活时长（秒）：1 个 180s → 2 个 90s → 3 个 60s → …，下限 3s；数量无限、越多消失越快 */
export function cloneTtlForCount(count: number): number {
  const n = Math.max(1, Math.floor(count));
  return Math.max(CLONE_MIN_TTL_S, CLONE_TTL_S / n);
}
/** 唱跳篮球时间轴点缀事件：与 rigPose 姿态 / audio 音效共用同一套节拍（运球球拍周期 0.56s，落地在下压 42% 处） */
const BBALL_EVENTS: { t: number; kind: 'catch' | 'bounce' | 'spin' | 'toss' | 'shove' | 'shimmy' | 'lift' | 'note' }[] = [
  { t: 0.62, kind: 'catch' },
  { t: 0.62 + 0.42 * 0.56, kind: 'bounce' },
  { t: 0.62 + 0.56 + 0.42 * 0.56, kind: 'bounce' },
  { t: 1.74 + 0.5 * 0.62, kind: 'bounce' },
  { t: 2.36 + 0.42 * 0.56, kind: 'bounce' },
  { t: 3.34, kind: 'spin' },
  { t: 3.8, kind: 'spin' },
  { t: 4.12, kind: 'toss' },
  { t: 4.6, kind: 'catch' },
  { t: 5.3, kind: 'shove' },
  { t: 5.68, kind: 'shimmy' },
  { t: 5.86, kind: 'note' },
  { t: 6.05, kind: 'lift' },
  { t: 6.24, kind: 'note' },
  { t: 6.45, kind: 'note' },
];

interface DragSample {
  t: number;
  x: number;
  y: number;
}

const GRAVITY = 2200;
const MAX_THROW = 2500;
const DIZZY_IMPACT = 950;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function rand(a: number, b: number): number {
  return a + Math.random() * (b - a);
}

export class PetEngine {
  w = 1200;
  h = 800;
  x = 900;
  y = 790;
  vx = 0;
  vy = 0;
  facing: 1 | -1 = 1;
  action: PetAction = 'idle';
  until = 1.2;
  decisionAt = 1.2;
  targetX = 900;
  moveSpeed = 80;
  airborne = false;
  dragging = false;
  tilt = 0;
  bob = 0;
  look = 0;
  lookY = 0;
  squash = 0;
  squashVel = 0;
  simTime = 0;
  groundY = 790;
  xMin = 40;
  xMax = 1160;
  /** 角色显示缩放倍数（Ctrl+滚轮调整，默认 1）：仅影响命中点 / 活动边距 / 粒子位置，不改变物理坐标系 */
  scale = 1;
  /** 是否允许引擎自主触发「分身术 / 唱跳篮球」等带专属道具的动作；独立影分身实例关闭，只做漫步/奔跑/小憩等日常行为 */
  specials = true;
  patrolDir: 1 | -1 = 1;
  anchorX = 900;
  particles: PetParticle[] = [];
  private partSeq = 1;
  private phase = 0;
  private stepTimer = 0;
  private zzzTimer = 0;
  private fxTimer = 0;
  private sweatTimer = 0;
  private patDist = 0;
  private pokeTimes: number[] = [];
  /** 当前动作开始时刻（simTime） */
  private actStart = 0;
  /** 分身术：分身滑向哪一侧 / 滑出距离 / 当前帧 */
  private cloneDir: 1 | -1 = 1;
  private cloneDist = 90;
  private cloneFx: PetCloneFx | null = null;
  private cloneSpawned = false;
  private cloneMerged = false;
  /** 唱跳篮球：篮球道具当前帧 / 已触发的时间轴事件下标 */
  private ballFx: PetBallFx | null = null;
  private bballCue = 0;
  private dragSamples: DragSample[] = [];
  private sounds: { kind: PetSound; pan: number; strength: number }[] = [];
  private decides = 0;
  /** 自由漫步时原地不动的累计时长，用作防卡死看门狗 */
  private roamStill = 0;
  private lastInput: StageInput = { cursorX: 0, cursorY: 0, mood: 'neutral', shaking: false, roam: true, mode: 'free', perch: null };

  constructor(w: number, h: number) {
    this.setBounds(w, h, true);
  }

  setBounds(w: number, h: number, initial = false) {
    const prevW = this.w;
    const prevH = this.h;
    this.w = Math.max(320, w);
    this.h = Math.max(240, h);
    if (initial) {
      this.x = this.w * 0.7;
      this.y = this.h - 6;
      this.groundY = this.y;
      this.targetX = this.x;
    } else {
      const sx = this.w / Math.max(1, prevW);
      const sy = this.h / Math.max(1, prevH);
      if (sx !== 1) this.x *= sx;
      if (sy !== 1) {
        this.y *= sy;
        this.targetX *= sx;
      }
    }
    this.x = clamp(this.x, 30, this.w - 30);
    this.y = Math.min(this.y, this.h + 40);
  }

  frame(): PetFrame {
    return {
      action: this.action,
      x: this.x,
      y: this.y,
      vx: this.vx,
      vy: this.vy,
      facing: this.facing,
      tilt: this.tilt,
      phase: this.phase,
      look: this.look,
      lookY: this.lookY,
      squash: this.squash,
      bob: this.bob,
      airborne: this.airborne,
      dragging: this.dragging,
      particles: this.particles,
      groundY: this.groundY,
      simTime: this.simTime,
      actT: Math.max(0, this.simTime - this.actStart),
      clone: this.action === 'clone' ? this.cloneFx : null,
      ball: this.action === 'basketball' ? this.ballFx : null,
    };
  }

  setScale(value: number) {
    const k = Number(value);
    if (!Number.isFinite(k)) return;
    // 放大不设上限（只保留最小 0.4 倍下限）
    this.scale = Math.max(0.4, Math.round(k * 100) / 100);
  }

  hitCenter(): { x: number; y: number } {
    return { x: this.x, y: this.y - PET_HIT_OFFSET_Y * this.scale };
  }

  drainSounds(): { kind: PetSound; pan: number; strength: number }[] {
    if (!this.sounds.length) return [];
    const out = this.sounds;
    this.sounds = [];
    return out;
  }

  private sound(kind: PetSound, strength = 1) {
    const pan = (this.x / Math.max(1, this.w)) * 2 - 1;
    this.sounds.push({ kind, pan: clamp(pan, -1, 1) * 0.75, strength });
  }

  private spawn(kind: ParticleKind, x: number, y: number, opts: Partial<PetParticle> = {}) {
    if (this.particles.length > 90) this.particles.shift();
    const life = opts.life ?? 0.7;
    this.particles.push({
      id: this.partSeq++,
      kind,
      x,
      y,
      vx: opts.vx ?? 0,
      vy: opts.vy ?? 0,
      life,
      max: life,
      size: opts.size ?? 14,
      rot: opts.rot ?? rand(-18, 18),
      vr: opts.vr ?? rand(-40, 40),
      color: opts.color,
    });
  }

  private dust(count = 1, power = 1, dirBias = 0) {
    const k = this.scale;
    for (let i = 0; i < count; i++) {
      this.spawn('dust', this.x + rand(-26, 26) * k, this.groundY - rand(0, 6) * k, {
        vx: dirBias + rand(-55, 55) * power * Math.sqrt(k),
        vy: rand(-65, -18) * power * Math.sqrt(k),
        life: rand(0.4, 0.75),
        size: rand(9, 19) * (0.8 + power * 0.3) * k,
      });
    }
  }

  private hearts(count = 1) {
    const k = this.scale;
    for (let i = 0; i < count; i++) {
      this.spawn('heart', this.x + rand(-58, 58) * k, this.y - rand(140, 180) * k, {
        vx: rand(-24, 24) * k,
        vy: rand(-62, -34) * k,
        life: rand(0.9, 1.4),
        size: rand(15, 24) * k,
        color: Math.random() < 0.5 ? '#ff7d9d' : '#ff9bb2',
      });
    }
  }

  private impulse(amount: number) {
    this.squash = clamp(this.squash + amount, -0.32, 0.32);
    this.squashVel = 0;
  }

  private start(action: PetAction, duration: number) {
    this.action = action;
    this.until = this.simTime + duration;
    this.actStart = this.simTime;
    this.cloneFx = null;
    this.ballFx = null;
    this.vx = 0;
    this.phase = 0;
    this.stepTimer = 0;
    this.zzzTimer = 0.25;
    this.fxTimer = 0;
    this.sweatTimer = 0;
    if (action === 'work') this.sound('step', 0.4);
  }

  private startWalk() {
    this.action = 'walk';
    const span = this.xMax - this.xMin;
    // 倾向走到对侧一段距离，避免原地打转
    const dir = Math.random() < 0.62 ? this.patrolDir : (this.patrolDir = (this.patrolDir === 1 ? -1 : 1) as 1 | -1);
    let tx = this.x + dir * rand(Math.min(160, span * 0.25), Math.min(520, span * 0.7));
    if (tx < this.xMin || tx > this.xMax) {
      this.patrolDir = (this.patrolDir === 1 ? -1 : 1) as 1 | -1;
      tx = clamp(this.x + this.patrolDir * rand(160, 420), this.xMin, this.xMax);
    }
    this.targetX = tx;
    this.moveSpeed = rand(62, 92);
    this.facing = tx >= this.x ? 1 : -1;
  }

  private startRun() {
    this.action = 'run';
    const span = this.xMax - this.xMin;
    const dir = Math.random() < 0.5 ? 1 : -1;
    let tx = this.x + dir * rand(Math.min(360, span * 0.45), span);
    if (tx < this.xMin || tx > this.xMax) tx = clamp(this.x - dir * rand(320, Math.max(360, span * 0.8)), this.xMin, this.xMax);
    if (Math.abs(tx - this.x) < 160) tx = tx > this.x ? this.xMin : this.xMax;
    this.targetX = clamp(tx, this.xMin, this.xMax);
    this.facing = this.targetX >= this.x ? 1 : -1;
    this.patrolDir = this.facing;
    this.moveSpeed = rand(420, 520);
    this.sound('jump', 0.5);
  }

  private startJump(strong = true) {
    this.airborne = true;
    this.action = 'jump';
    this.until = Infinity;
    this.vy = strong ? rand(-900, -760) : -430;
    this.vx = this.facing * rand(40, 130);
    this.sound('jump', strong ? 1 : 0.6);
    this.dust(2, 0.8);
  }

  private decide(input: StageInput) {
    const r = Math.random();
    const early = this.decides < 2;
    this.decides += 1;
    // 安静陪伴 / 关闭自动漫步：只坐着发呆、打盹或小憩
    if (!input.roam || input.mode === 'quiet') {
      if (r < 0.42) return this.start('sit', rand(4, 7));
      if (r < 0.72) return this.start('sleep', rand(8, 16));
      return this.start('idle', rand(2.5, 5));
    }
    // 工作情绪只占一小部分时间，不能永远停在“思考/睡觉”而完全不漫步
    if (input.mood === 'alert') return this.start('panic', Infinity);
    if (input.mood === 'focus' && r < 0.24) return this.start('work', rand(3.2, 6.0));
    if (input.mood === 'happy' && r < 0.2) {
      if (r < 0.09) this.cheer();
      else if (r < 0.17) this.laugh(rand(2.8, 3.4));
      else this.playBasketball();
      return;
    }
    if (input.mood === 'think' && r < 0.1) return this.start('think', rand(2.6, 4.2));
    if (input.mood === 'warn' && r < 0.14) return this.start('think', rand(2.2, 3.8));
    if (input.mood === 'sleep' && !early && r < 0.06) return this.start('sleep', rand(7, 12));
    // 自由漫步主导：大部分时间都在走动/小跑，静止动作更短更少
    if (r < 0.52) return this.startWalk();
    if (r < 0.8) return this.startRun();
    if (r < 0.86) return this.start('sit', rand(2.4, 4.0));
    if (r < 0.91) return this.startJump(true);
    if (r < 0.96) return this.start('think', rand(1.8, 2.8));
    if (r < 0.978) return this.start('thumb', rand(1.6, 2.2));
    if (r < 0.99) return this.laugh(rand(2.6, 3.2));
    if (!this.specials) return this.start('idle', rand(0.8, 1.4));
    if (r < 0.994) return this.cloneSelf();
    if (r < 0.998) return this.playBasketball();
    return this.start('idle', rand(0.8, 1.4));
  }

  /** 切到自由漫步 / 重新显示舞台时立刻起步（漫步或小跑），不用等当前坐着/发呆计时结束 */
  kickRoam() {
    if (this.dragging || this.airborne) return;
    if (this.action === 'panic' || this.action === 'blush' || this.action === 'shy' || this.action === 'pout' || this.action === 'dizzy' || this.action === 'wake' || this.action === 'skid' || this.action === 'drag' || this.action === 'laugh' || this.action === 'clone' || this.action === 'basketball') return;
    this.roamStill = 0;
    if (Math.random() < 0.6) this.startWalk();
    else this.startRun();
  }

  cheer() {
    if (this.dragging || this.airborne) return;
    this.start('thumb', rand(2.2, 2.8));
    this.impulse(0.1);
    this.sound('cheer');
    const k = this.scale;
    for (let i = 0; i < 3; i++) {
      this.spawn('note', this.x + rand(-46, 46) * k, this.y - rand(150, 190) * k, { vx: rand(-26, 26) * k, vy: rand(-70, -40) * k, life: rand(0.9, 1.4), size: rand(15, 21) * k, color: '#f0a23a' });
    }
  }

  /** 久坐提醒：起身伸懒腰（复用 wake 姿态 + 音符/爱心粒子），不打断专注态判定 */
  stretch() {
    if (this.dragging || this.airborne) return;
    this.start('wake', 3.4);
    this.impulse(0.14);
    this.sound('pat', 0.85);
    this.hearts(2);
    const k = this.scale;
    for (let i = 0; i < 2; i++) {
      this.spawn('note', this.x + rand(-42, 42) * k, this.y - rand(150, 188) * k, { vx: rand(-22, 22) * k, vy: rand(-64, -38) * k, life: rand(1.0, 1.5), size: rand(16, 21) * k, color: '#f0a23a' });
    }
  }

  /** 捧腹大笑：捂肚眯眼、笑得前仰后合，连续飘出「哈」字与眼角笑泪；可打断小跳与普通待机 */
  laugh(duration = 3.0) {
    if (this.dragging) return;
    if (this.action === 'panic' || this.action === 'dizzy' || this.action === 'drag') return;
    if (this.airborne && this.action !== 'jump') return;
    this.airborne = false;
    this.vy = 0;
    this.vx = 0;
    this.y = this.groundY;
    this.pokeTimes = [];
    this.start('laugh', duration);
    this.impulse(0.12);
    this.sound('laugh');
    const k = this.scale;
    for (let i = 0; i < 2; i++) {
      this.spawn('haha', this.x + rand(-52, 52) * k, this.y - rand(168, 196) * k, {
        vx: rand(-16, 16) * k,
        vy: rand(-58, -36) * k,
        life: rand(0.8, 1.1),
        size: rand(18, 23) * k,
        color: i === 0 ? '#E8794A' : '#E2585A',
      });
    }
  }

  /** 分身术：双手结印蓄力 → 身侧滑出一个镜像分身同步摇摆 → 化烟收回。优先选屏幕内空间更大的一侧。 */
  cloneSelf() {
    if (this.dragging || this.airborne) return;
    if (this.action === 'panic' || this.action === 'dizzy' || this.action === 'drag') return;
    const k = this.scale;
    const off = 112 * k;
    const roomR = Math.max(0, this.w - 12 - this.x);
    const roomL = Math.max(0, this.x - 12);
    let dir: 1 | -1;
    if (roomR >= off && roomL >= off) dir = Math.random() < 0.5 ? 1 : -1;
    else if (roomR >= off) dir = 1;
    else if (roomL >= off) dir = -1;
    else dir = roomR >= roomL ? 1 : -1;
    this.cloneDir = dir;
    this.cloneDist = Math.max(36 * k, Math.min(off, dir > 0 ? roomR : roomL));
    this.cloneFx = null;
    this.cloneSpawned = false;
    this.cloneMerged = false;
    this.pokeTimes = [];
    this.start('clone', 3.45);
    this.sound('clone');
  }

  /** 召唤影分身的起手特效：在分身出现的位置炸开烟雾 + 蓝色查克拉闪光，并清掉连戳计数（避免连点召唤后误触气鼓鼓） */
  summonFx(x: number, y: number, dir: 1 | -1) {
    const k = this.scale;
    this.pokeTimes = [];
    this.impulse(0.14);
    this.sound('cheer', 0.7);
    this.sound('pat', 0.5);
    for (let i = 0; i < 6; i++) {
      this.spawn('puff', x + rand(-28, 28) * k, y - rand(16, 116) * k, {
        vx: dir * rand(6, 54) * k + rand(-18, 18) * k,
        vy: rand(-36, 4) * k,
        life: rand(0.5, 0.92),
        size: rand(24, 42) * k,
        rot: rand(-20, 20),
        vr: rand(-30, 30),
      });
    }
    for (let i = 0; i < 4; i++) {
      this.spawn('sparkle', x + rand(-44, 44) * k, y - rand(56, 184) * k, {
        vx: rand(-26, 26) * k,
        vy: rand(-64, -22) * k,
        life: 0.62,
        size: rand(12, 18) * k,
        color: '#8fd8ff',
      });
    }
  }

  /** 影分身在时化烟消失：粒子归主引擎统一绘制，分身 DOM 随即卸载 */
  poofAt(x: number, y: number) {
    const k = this.scale;
    this.sound('pat', 0.35);
    for (let i = 0; i < 6; i++) {
      this.spawn('puff', x + rand(-36, 36) * k, y - rand(20, 126) * k, {
        vx: rand(-40, 40) * k,
        vy: rand(-38, 6) * k,
        life: rand(0.55, 0.95),
        size: rand(26, 44) * k,
        rot: rand(-20, 20),
        vr: rand(-30, 30),
      });
    }
    this.spawn('sparkle', x, y - 140 * k, { vx: 0, vy: -44 * k, life: 0.65, size: 18 * k, color: '#8fd8ff' });
  }

  /** 唱跳篮球（ikun 名场面致敬）：接球 → 右手运球×2 → 胯下变向 → 左手运球 → 指尖转球 → 抛起接住 → 铁山靠 + 抖肩 → 举球定格。
   *  全程约 7s，篮球由引擎 ballFx 逐帧给出球心位置，舞台层按帧直写 DOM。 */
  playBasketball(duration = BASKETBALL_DUR) {
    if (this.dragging || this.airborne) return;
    if (this.action === 'panic' || this.action === 'dizzy' || this.action === 'drag') return;
    this.y = this.groundY;
    this.pokeTimes = [];
    this.bballCue = 0;
    this.start('basketball', duration);
    this.sound('basketball');
  }

  /** 用户消息意图触发：夸/谢/打招呼 → 欢呼点赞，大笑 → 捧腹大笑，唱跳篮球 → 篮球舞，被骂 → 害羞脸红，提问 → 托腮思考。
   *  告警惊慌 / 拖拽 / 晕眩优先级更高，不抢戏。 */
  react(kind: string) {
    if (this.dragging || this.airborne) return;
    if (this.action === 'panic' || this.action === 'dizzy' || this.action === 'drag') return;
    switch (kind) {
      case 'praise':
      case 'thanks':
        this.cheer();
        this.hearts(2);
        break;
      case 'laugh':
        this.laugh(3.2);
        break;
      case 'basketball':
        this.playBasketball();
        break;
      case 'greet':
        this.start('thumb', 2.0);
        this.impulse(0.1);
        this.sound('cheer', 0.8);
        break;
      case 'scold':
        this.start('shy', 3.4);
        this.impulse(-0.07);
        this.sound('pout', 0.7);
        break;
      case 'question':
        this.start('think', 3.0);
        this.sound('poke', 0.35);
        break;
      default:
        break;
    }
  }

  // ---------------- 交互 ----------------

  poke() {
    if (this.dragging) return;
    const now = this.simTime;
    this.pokeTimes = this.pokeTimes.filter((t) => now - t < 2.0);
    this.pokeTimes.push(now);
    if (this.pokeTimes.length >= 4) {
      this.pokeTimes = [];
      this.start('pout', 2.8);
      this.impulse(0.12);
      this.sound('pout');
      const k = this.scale;
      for (let i = 0; i < 3; i++) this.spawn('sparkle', this.x + rand(-40, 40) * k, this.y - rand(130, 180) * k, { vx: rand(-30, 30) * k, vy: rand(-50, -20) * k, life: 0.7, size: rand(12, 18) * k, color: '#f08a7a' });
      return;
    }
    this.impulse(0.22);
    this.sound('poke');
    this.spawn('sparkle', this.x + rand(-30, 30) * this.scale, this.y - 104 * this.scale, { vx: rand(-22, 22) * this.scale, vy: rand(-55, -25) * this.scale, life: 0.55, size: 14 * this.scale, color: '#ffd27a' });
    if (!this.airborne && Math.random() < 0.4) {
      this.startJump(false);
    } else if (!this.airborne && this.action !== 'panic' && this.action !== 'dizzy') {
      // 被戳后呆萌回神
      this.start('idle', rand(0.9, 1.6));
    }
  }

  addPat(dx: number) {
    if (this.dragging || this.airborne) return;
    this.patDist += Math.abs(dx);
    if (this.patDist >= 300) {
      this.patDist = 0;
      this.start('blush', 3.0);
      this.sound('pat');
      this.hearts(2);
    }
  }

  startDrag() {
    this.dragging = true;
    this.airborne = false;
    this.action = 'drag';
    this.until = Infinity;
    this.vx = 0;
    this.vy = 0;
    this.dragSamples = [{ t: performance.now() / 1000, x: this.x, y: this.y }];
    this.sound('jump', 0.7);
  }

  dragTo(x: number, y: number) {
    if (!this.dragging) return;
    const k = this.scale;
    // 拖拽边界随角色缩放（放大后脑袋不被拖出屏幕上沿 / 侧边）
    this.x = clamp(x, -10 * k, this.w + 10 * k);
    this.y = clamp(y, 56 * k, this.h + 26);
    const t = performance.now() / 1000;
    this.dragSamples.push({ t, x: this.x, y: this.y });
    while (this.dragSamples.length > 2 && t - this.dragSamples[0].t > 0.16) this.dragSamples.shift();
    if (t - this.sweatTimer > 0.22) {
      this.sweatTimer = t;
      const k = this.scale;
      this.spawn('sweat', this.x + (Math.random() < 0.5 ? -58 : 58) * k, this.y - rand(120, 170) * k, { vx: rand(-70, 70) * k, vy: rand(-100, -40) * k, life: 0.7, size: rand(7, 11) * k });
    }
  }

  releaseDrag() {
    if (!this.dragging) return;
    this.dragging = false;
    const now = performance.now() / 1000;
    const s = this.dragSamples;
    let vx = 0;
    let vy = 0;
    if (s.length >= 2) {
      const last = s[s.length - 1];
      const first = s.find((p) => last.t - p.t <= 0.12) ?? s[0];
      const dt = Math.max(0.016, last.t - first.t);
      vx = (last.x - first.x) / dt;
      vy = (last.y - first.y) / dt;
    }
    const speed = Math.hypot(vx, vy);
    if (speed > 70) {
      const k = Math.min(1, MAX_THROW / speed);
      this.vx = clamp(vx * k, -MAX_THROW, MAX_THROW);
      this.vy = clamp(vy * k, -MAX_THROW, MAX_THROW);
      this.sound('throw');
      if (Math.abs(this.vx) > 160) this.facing = this.vx >= 0 ? 1 : -1;
    } else {
      this.vx = 0;
      this.vy = 0;
    }
    this.airborne = true;
    this.action = 'drag';
    this.until = Infinity;
    this.sweatTimer = 0;
  }

  // ---------------- 主循环 ----------------

  update(dtRaw: number, input: StageInput) {
    const dt = clamp(dtRaw, 0, 0.05);
    const prevInput = this.lastInput;
    const prevCalm = !prevInput.roam || prevInput.mode === 'quiet';
    const nowCalm = !input.roam || input.mode === 'quiet';
    const roamActivated = (prevCalm || prevInput.mode !== 'free') && input.roam && input.mode === 'free';
    const quietActivated = !prevCalm && nowCalm;
    this.lastInput = input;
    this.simTime += dt;
    // 视线跟随光标（拖拽/腾空分支也持续更新，SVG 眼睛不会僵住）
    const k = this.scale;
    this.look = clamp((input.cursorX - this.x) / (240 * k), -1, 1);
    this.lookY = clamp((input.cursorY - (this.y - 150 * k)) / (220 * k), -1, 1);

    // 舞台地面 / 豆包窗口顶栏栖息范围（全部为 CSS px）
    const baseGround = this.h - 6;
    if (input.mode === 'perch' && input.perch) {
      const p = input.perch;
      // 停靠点 = 豆包窗口顶边；但整只豆奶高 PET_BOX_H*k，豆包窗口顶边贴近屏幕上沿时（最大化 y≈0）
      // 脚底直接落在顶边会把头和上半身裁到屏幕外。脚底下限取「整只高度 + 4px」，保证整只可见；
      // 窗口悬空在屏幕中部时仍按真实顶边站立。
      const minFeetY = Math.min(PET_BOX_H * k + 4, this.h - 6);
      this.groundY = clamp(p.groundY, minFeetY, this.h - 6);
      this.xMin = clamp(p.x0 - PET_HALF_W * 0.55 * k, 12, this.w - 12);
      this.xMax = clamp(p.x1 + PET_HALF_W * 0.55 * k, this.xMin + 24, this.w - 12);
    } else {
      this.groundY = baseGround;
      // 体型放大后仍保证角色主体留在屏幕内（超大时居中）
      const edge = Math.min(this.w * 0.5, Math.max(20, 56 * k));
      this.xMin = edge;
      this.xMax = Math.max(edge, this.w - edge);
    }

    // 从「停靠豆包顶栏」切回自由形态：不瞬移落地，改为腾空自然重力下落，落地有回弹反馈
    if (prevInput.mode === 'perch' && input.mode !== 'perch' && !this.dragging && !this.airborne) {
      this.airborne = true;
      this.vx *= 0.3;
      this.vy = Math.max(0, this.vy);
      this.sound('jump', 0.35);
    }

    // 挤压弹簧阻尼回弹
    this.squashVel += (-260 * this.squash - 15 * this.squashVel) * dt;
    this.squash += this.squashVel * dt;
    this.squash = clamp(this.squash, -0.34, 0.34);

    this.updateParticles(dt);

    if (this.dragging) {
      this.action = 'drag';
      this.tilt = Math.sin(this.simTime * 7) * 4.5;
      this.bob = 0;
      return;
    }

    if (this.airborne) {
      this.x += this.vx * dt;
      this.y += this.vy * dt;
      this.vy += GRAVITY * dt;
      // 左右屏幕边缘回弹（边距随角色缩放）
      const left = 24 * k;
      const right = this.w - 24 * k;
      if (this.x < left) {
        this.x = left;
        this.vx = Math.abs(this.vx) * 0.55;
        this.sound('land', 0.5);
        this.dust(2, 0.9, 60);
      } else if (this.x > right) {
        this.x = right;
        this.vx = -Math.abs(this.vx) * 0.55;
        this.sound('land', 0.5);
        this.dust(2, 0.9, -60);
      }
      this.tilt = this.action === 'drag' ? clamp(this.vx / 38, -22, 22) + Math.sin(this.simTime * 12) * 3 : clamp(this.vx / 50, -10, 10);
      this.bob = 0;
      if (this.y >= this.groundY && this.vy > 0) {
        const impact = this.vy;
        this.y = this.groundY;
        this.vy = 0;
        this.vx = 0;
        this.airborne = false;
        this.impulse(clamp(impact / 1500, 0.08, 0.34));
        this.dust(impact > 500 ? 4 : 2, clamp(impact / 800, 0.6, 1.5));
        this.sound('land', clamp(impact / 900, 0.45, 1.2));
        if (this.action === 'drag' && impact > DIZZY_IMPACT) {
          this.start('dizzy', 2.5);
          this.sound('dizzy');
          this.spawnStars(4);
        } else if (this.action === 'drag' || this.action === 'jump') {
          // 只有被抛飞 / 自己起跳落地才回到待机；若空中被第 4 次连戳改写成 pout 则保留，落地后继续气鼓鼓
          this.start('idle', rand(0.7, 1.5));
          this.squash = clamp(this.squash + 0.08, -0.34, 0.34);
        }
      }
      return;
    }

    // 已落地：若不在拖拽/抛飞则贴地并收进当前活动范围（切到豆包顶栏时自动落到窗口上沿）
    if (this.y !== this.groundY) this.y = this.groundY;
    this.x = clamp(this.x, this.xMin, this.xMax);

    // 豆包告警：抱头惊慌告警（盖过普通自主行为，但让位给摸头/气鼓鼓/晕眩等互动锁定）
    const lock = this.action === 'blush' || this.action === 'shy' || this.action === 'pout' || this.action === 'dizzy' || this.action === 'wake' || this.action === 'skid' || this.action === 'laugh' || this.action === 'clone' || this.action === 'basketball';
    if ((input.mood === 'alert' || input.shaking) && !lock) {
      if (this.action !== 'panic') {
        this.anchorX = clamp(this.x, this.xMin, this.xMax);
        this.start('panic', Infinity);
      }
    } else if (this.action === 'panic') {
      this.start('idle', rand(0.6, 1.2));
    }

    // 从安静/关闭漫步切回自由漫步：立刻起身走起来，不用等打盹计时结束
    if (roamActivated && !lock && this.action !== 'panic' && (this.action === 'idle' || this.action === 'sit' || this.action === 'sleep' || this.action === 'think' || this.action === 'work')) {
      this.startWalk();
    }
    // 切到安静陪伴/关闭漫步：正在走动或小跑时立刻停下坐好，不把剩下的路走完
    if (quietActivated && !lock && (this.action === 'walk' || this.action === 'run')) {
      this.start('sit', rand(4, 7));
    }

    // 防卡死看门狗：自由漫步模式下原地停留超时就强制起步，避免看起来像静止不动
    const roamLocked =
      this.action === 'panic' ||
      this.action === 'blush' ||
      this.action === 'shy' ||
      this.action === 'pout' ||
      this.action === 'dizzy' ||
      this.action === 'wake' ||
      this.action === 'skid' ||
      this.action === 'jump' ||
      this.action === 'drag' ||
      this.action === 'laugh' ||
      this.action === 'clone' ||
      this.action === 'basketball';
    if (input.roam && input.mode === 'free' && !roamLocked) {
      if (this.action === 'walk' || this.action === 'run') {
        this.roamStill = 0;
      } else {
        this.roamStill += dt;
        const cap = this.action === 'sleep' ? 4.2 : this.action === 'work' ? 3.6 : 2.6;
        if (this.roamStill >= cap) {
          this.roamStill = 0;
          if (Math.random() < 0.65) this.startWalk();
          else this.startRun();
        }
      }
    } else {
      this.roamStill = 0;
    }

    const now = this.simTime;
    const look = this.look;
    this.bob = 0;

    switch (this.action) {
      case 'panic': {
        const ax = clamp(this.anchorX, this.xMin, this.xMax);
        this.x = ax + Math.sin(now * 36) * 7;
        this.tilt = Math.sin(now * 28) * 2.5;
        this.sweatTimer -= dt;
        if (this.sweatTimer <= 0) {
          this.sweatTimer = 0.2;
          const k = this.scale;
          this.spawn('sweat', this.x + (Math.random() < 0.5 ? -54 : 54) * k, this.y - rand(130, 175) * k, { vx: rand(-90, 90) * k, vy: rand(-120, -40) * k, life: 0.75, size: rand(7, 12) * k });
        }
        break;
      }
      case 'idle': {
        this.bob = Math.sin(now * 2.1) * 1.4;
        this.tilt = look * 4.5 + Math.sin(now * 1.3) * 1.2;
        if (now >= this.until) this.decide(input);
        break;
      }
      case 'walk': {
        const dx = this.targetX - this.x;
        const step = this.moveSpeed * dt;
        this.vx = this.facing * this.moveSpeed;
        this.x += Math.sign(dx) * Math.min(Math.abs(dx), step);
        this.phase += dt * 8.2;
        this.bob = -Math.abs(Math.sin(this.phase)) * 5.5;
        this.tilt = Math.sin(this.phase) * 2.2;
        this.stepTimer -= dt;
        if (this.stepTimer <= 0) {
          this.stepTimer = 0.34;
          this.sound('step', 0.8);
          if (Math.random() < 0.45) this.dust(1, 0.5, -this.facing * 18);
        }
        if (Math.abs(this.targetX - this.x) < 4) {
          this.x = this.targetX;
          this.start('idle', rand(0.6, 1.6));
        }
        break;
      }
      case 'run': {
        const dx = this.targetX - this.x;
        if (Math.sign(dx) !== this.facing && Math.abs(dx) > 4) this.facing = dx >= 0 ? 1 : -1;
        const step = this.moveSpeed * dt;
        this.vx = this.facing * this.moveSpeed;
        this.x += Math.sign(dx) * Math.min(Math.abs(dx), step);
        this.phase += dt * 16.5;
        this.bob = -Math.abs(Math.sin(this.phase)) * 9;
        // 前倾必须跟随移动方向（向右跑前倾顺时针为正，向左跑要反向）
        this.tilt = this.facing * (7 + Math.sin(this.phase) * 2.5);
        this.stepTimer -= dt;
        if (this.stepTimer <= 0) {
          this.stepTimer = 0.145;
          this.sound('run', 0.95);
          this.dust(1, 0.75, -this.facing * 55);
        }
        if (Math.abs(this.targetX - this.x) < 10 || this.x <= this.xMin || this.x >= this.xMax) {
          this.x = clamp(this.x, this.xMin, this.xMax);
          this.vx = this.facing * this.moveSpeed;
          this.action = 'skid';
          this.until = now + 0.55;
          this.sound('skid');
          this.dust(5, 1.25, -this.facing * 120);
        }
        break;
      }
      case 'skid': {
        this.x = clamp(this.x + this.vx * dt, this.xMin, this.xMax);
        const sign = Math.sign(this.vx);
        this.vx -= sign * 1900 * dt;
        if (Math.sign(this.vx) !== sign) this.vx = 0;
        this.tilt = -11 * sign * clamp(Math.abs(this.vx) / 360, 0.2, 1);
        this.bob = 0;
        this.fxTimer -= dt;
        if (this.fxTimer <= 0 && Math.abs(this.vx) > 80) {
          this.fxTimer = 0.06;
          this.dust(1, 1.1, -sign * 100);
        }
        if (Math.abs(this.vx) < 24 || now >= this.until) {
          this.dust(2, 0.7);
          this.start('idle', rand(0.5, 1.2));
        }
        break;
      }
      case 'jump': {
        // 落地分支已在 airborne 中处理；此处仅兜底
        this.start('idle', 1);
        break;
      }
      case 'sit': {
        this.bob = Math.sin(now * 1.8) * 0.8;
        this.tilt = look * 3.2 + Math.sin(now * 0.9) * 1.5;
        if (now >= this.until) this.decide(input);
        break;
      }
      case 'sleep': {
        const breath = Math.sin(now * 1.5);
        this.bob = breath * 1.8;
        this.tilt = 2 + breath * 1;
        this.zzzTimer -= dt;
        if (this.zzzTimer <= 0) {
          this.zzzTimer = 0.95;
          const k = this.scale;
          this.spawn('zzz', this.x + (42 + Math.sin(now * 1.4) * 10) * k, this.y - 150 * k, { vx: 16 * k, vy: -26 * k, life: 1.9, size: rand(14, 22) * k });
          this.sound('snore', 0.8);
        }
        if (now >= this.until || input.mood === 'focus' || input.mood === 'happy' || input.mood === 'alert') {
          this.start('wake', 1.35);
          this.sound('pat', 0.45);
        }
        break;
      }
      case 'wake': {
        this.bob = Math.sin(now * 6) * 1.2;
        this.tilt = Math.sin(now * 9) * 3.5;
        if (now >= this.until) this.start('idle', rand(0.8, 1.6));
        break;
      }
      case 'think': {
        this.tilt = look * 2.5 + Math.sin(now * 1.2) * 2;
        this.bob = Math.sin(now * 2) * 0.9;
        if (now >= this.until) this.decide(input);
        break;
      }
      case 'work': {
        const typing = Math.sin(now * 17);
        this.bob = -Math.abs(typing) * 2.2;
        this.tilt = 1.6 + look * 1.2 + typing * 0.7;
        this.fxTimer -= dt;
        if (this.fxTimer <= 0) {
          this.fxTimer = 0.55;
          const k = this.scale;
          this.spawn('sparkle', this.x + 62 * k, this.y - 108 * k, { vx: rand(10, 38) * k, vy: rand(-50, -22) * k, life: 0.5, size: rand(8, 12) * k, color: '#f2b05a' });
        }
        if (now >= this.until) this.decide(input);
        break;
      }
      case 'thumb': {
        this.bob = -Math.abs(Math.sin(now * 5.5)) * 4;
        this.tilt = Math.sin(now * 5.5) * 3;
        this.fxTimer -= dt;
        if (this.fxTimer <= 0) {
          this.fxTimer = 0.38;
          const k = this.scale;
          this.spawn('note', this.x + rand(-44, 44) * k, this.y - rand(150, 190) * k, { vx: rand(-24, 24) * k, vy: rand(-72, -40) * k, life: 1.1, size: rand(14, 20) * k, color: '#e89b3c' });
        }
        if (now >= this.until) this.start('idle', rand(0.6, 1.4));
        break;
      }
      case 'blush': {
        this.tilt = Math.sin(now * 3.6) * 4.5;
        this.bob = Math.sin(now * 3.2) * 1.6;
        this.fxTimer -= dt;
        if (this.fxTimer <= 0) {
          this.fxTimer = 0.26;
          this.hearts(1);
          this.squash = clamp(this.squash + (Math.random() < 0.5 ? 0.04 : 0), -0.34, 0.34);
        }
        if (now >= this.until) this.start('idle', rand(0.8, 1.5));
        break;
      }
      case 'shy': {
        // 不好意思：小幅左右扭捏 + 偶尔冒小汗滴
        this.tilt = Math.sin(now * 7.2) * 2.6;
        this.bob = Math.sin(now * 4.4) * 1.1;
        this.fxTimer -= dt;
        if (this.fxTimer <= 0) {
          this.fxTimer = 0.58;
          const k = this.scale;
          this.spawn('sweat', this.x + 50 * k, this.y - 160 * k, { vx: rand(8, 26) * k, vy: rand(-34, -14) * k, life: 0.55, size: rand(5, 8) * k });
        }
        if (now >= this.until) this.start('idle', rand(0.8, 1.4));
        break;
      }
      case 'pout': {
        this.tilt = Math.sin(now * 22) * 1.8;
        this.bob = Math.abs(Math.sin(now * 9)) * 1.5;
        if (now >= this.until) this.start('idle', rand(0.8, 1.4));
        break;
      }
      case 'laugh': {
        // 捧腹大笑：肚子一抽一抽地上下抖（「哈哈哈」三连节拍），飘出「哈」字与笑泪
        const beat = Math.sin(now * 13.2);
        this.bob = -Math.abs(beat) * 3.8;
        this.tilt = Math.sin(now * 6.6) * 2.6;
        this.fxTimer -= dt;
        if (this.fxTimer <= 0) {
          this.fxTimer = 0.22;
          const k = this.scale;
          const side = Math.random() < 0.5 ? -1 : 1;
          this.spawn('haha', this.x + side * rand(34, 62) * k, this.y - rand(166, 198) * k, {
            vx: rand(-18, 18) * k,
            vy: rand(-62, -36) * k,
            life: rand(0.75, 1.05),
            size: rand(17, 23) * k,
            color: Math.random() < 0.5 ? '#E8794A' : '#E2585A',
            rot: rand(-12, 12),
            vr: rand(-14, 14),
          });
          if (Math.random() < 0.42) {
            // 笑出眼泪：眼角泪滴向外飞
            this.spawn('sweat', this.x + side * 46 * k, this.y - 158 * k, {
              vx: side * rand(40, 78) * k,
              vy: rand(-62, -30) * k,
              life: 0.62,
              size: rand(6, 9) * k,
            });
          }
        }
        if (now >= this.until) this.start('idle', rand(0.7, 1.3));
        break;
      }
      case 'clone': {
        // 分身术：0~0.55s 结印蓄力 → 0.55~1.0s 分裂滑出 → 1.0~2.8s 镜像同步摇摆 → 2.8~3.4s 滑回化烟
        const lt = now - this.actStart;
        const k = this.scale;
        const splitP = clamp((lt - 0.55) / 0.42, 0, 1);
        const mergeP = clamp((lt - 2.8) / 0.58, 0, 1);
        const out = 1 - Math.pow(1 - splitP, 3);
        const back = mergeP * mergeP * (3 - 2 * mergeP);
        const pos = out * (1 - back);
        const alphaIn = clamp(splitP * 1.5, 0, 1);
        this.cloneFx =
          lt < 0.5
            ? null
            : {
                dx: this.cloneDir * this.cloneDist * pos,
                dy: 0,
                alpha: alphaIn * (1 - back) * 0.93,
                scale: 0.84 + 0.16 * out - 0.16 * back,
              };
        if (lt < 0.55) {
          // 结印蓄力：微蹲 + 高频抖动
          this.tilt = Math.sin(lt * 52) * 1.4;
          this.bob = 2.2 + Math.sin(lt * 40) * 0.8;
        } else if (lt < 1.0) {
          // 分裂瞬间：轻轻一弹 + 烟雾 + 蓝色查克拉闪光
          const burst = Math.sin(splitP * Math.PI);
          this.tilt = -this.cloneDir * 3.2 * burst;
          this.bob = -5 * burst;
          if (!this.cloneSpawned) {
            this.cloneSpawned = true;
            this.dust(3, 0.9, this.cloneDir * 55);
            for (let i = 0; i < 5; i++) {
              this.spawn('puff', this.x + this.cloneDir * rand(10, 72) * k, this.y - rand(14, 96) * k, {
                vx: this.cloneDir * rand(16, 66) * k,
                vy: rand(-34, 6) * k,
                life: rand(0.5, 0.9),
                size: rand(24, 42) * k,
                rot: rand(-20, 20),
                vr: rand(-30, 30),
              });
            }
            for (let i = 0; i < 3; i++) {
              this.spawn('sparkle', this.x + this.cloneDir * rand(10, 84) * k, this.y - rand(60, 180) * k, {
                vx: this.cloneDir * rand(-10, 40) * k,
                vy: rand(-56, -16) * k,
                life: 0.6,
                size: rand(12, 17) * k,
                color: '#8fd8ff',
              });
            }
            this.sound('cheer', 0.55);
          }
        } else if (lt < 2.8) {
          // 双人镜像同步摇摆：本体与分身一起摇摆、轮流举手
          const p = lt - 1.0;
          const sw = Math.sin(p * 6.2);
          this.bob = -Math.abs(sw) * 3.0;
          this.tilt = sw * 2.2;
          this.fxTimer -= dt;
          if (this.fxTimer <= 0) {
            this.fxTimer = 0.42;
            for (let i = 0; i < 2; i++) {
              const bx = this.x + (i === 0 ? 0 : this.cloneDir * this.cloneDist);
              this.spawn('sparkle', bx + rand(-46, 46) * k, this.y - rand(120, 186) * k, {
                vx: rand(-18, 18) * k,
                vy: rand(-52, -24) * k,
                life: 0.62,
                size: rand(11, 16) * k,
                color: i === 0 ? '#ffd27a' : '#8fd8ff',
              });
            }
          }
        } else if (lt < 3.4) {
          // 收回：分身滑回本体，合并处化烟
          const e = 1 - back;
          this.tilt = this.cloneDir * 2.6 * e * Math.sin(mergeP * Math.PI);
          this.bob = 1.6 * Math.sin(mergeP * Math.PI);
          if (mergeP > 0.86 && !this.cloneMerged) {
            this.cloneMerged = true;
            const gx = this.x + this.cloneDir * this.cloneDist * pos;
            for (let i = 0; i < 5; i++) {
              this.spawn('puff', gx + rand(-44, 44) * k, this.y - rand(14, 120) * k, {
                vx: rand(-46, 46) * k,
                vy: rand(-40, 8) * k,
                life: rand(0.5, 0.9),
                size: rand(24, 42) * k,
                rot: rand(-20, 20),
                vr: rand(-30, 30),
              });
            }
            this.spawn('sparkle', this.x, this.y - 150 * k, { vx: 0, vy: -40 * k, life: 0.7, size: 20 * k, color: '#ffd27a' });
          }
        } else {
          this.cloneFx = null;
        }
        if (lt >= 3.45) {
          this.cloneFx = null;
          this.start('idle', rand(0.7, 1.3));
        }
        break;
      }
      case 'basketball': {
        // 唱跳篮球：接球 → 右手运球×2 → 胯下变向 → 左手运球 → 指尖转球 → 抛起接住 → 铁山靠/抖肩 → 举球定格
        const lt = now - this.actStart;
        const k = this.scale;
        const bR = 56 * k;
        const bL = -56 * k;
        const bHand = -68 * k;
        const bGround = -20 * k;
        let bx = bR;
        let by = bHand;
        let alpha = 1;
        let bscale = 1;
        // 自转：整体匀速 520°/s，转球阶段 +440°/s，空中飞行 +240°/s（分段线性保持连续）
        const spin = lt * 520 + Math.max(0, Math.min(lt, 4.12) - 3.34) * 440 + Math.max(0, Math.min(lt, 4.6) - 4.12) * 240;
        // 时间轴点缀事件（音效在 PetAudio 的 basketball 里按同一时间表排好）
        while (this.bballCue < BBALL_EVENTS.length && lt >= BBALL_EVENTS[this.bballCue].t) {
          const ev = BBALL_EVENTS[this.bballCue++].kind;
          if (ev === 'catch') {
            this.spawn('sparkle', this.x + bR, this.y + bHand, { vx: rand(-22, 22) * k, vy: rand(-64, -30) * k, life: 0.5, size: 14 * k, color: '#ffd27a' });
            this.dust(1, 0.55);
          } else if (ev === 'bounce') {
            this.dust(1, 0.42);
          } else if (ev === 'spin') {
            for (let i = 0; i < 2; i++) {
              this.spawn('sparkle', this.x - 64 * k + rand(-22, 22) * k, this.y - rand(118, 156) * k, { vx: rand(-20, 20) * k, vy: rand(-56, -22) * k, life: 0.6, size: rand(11, 15) * k, color: i === 0 ? '#ffd27a' : '#8fd8ff' });
            }
          } else if (ev === 'toss') {
            this.dust(2, 0.7);
          } else if (ev === 'shove') {
            this.dust(1, 0.55);
          } else if (ev === 'shimmy' || ev === 'note' || ev === 'lift') {
            const count = ev === 'lift' ? 2 : 1;
            for (let i = 0; i < count; i++) {
              this.spawn('note', this.x + rand(-52, 52) * k, this.y - rand(150, 190) * k, { vx: rand(-24, 24) * k, vy: rand(-70, -40) * k, life: 1.05, size: rand(14, 20) * k, color: i === 0 ? '#e89b3c' : '#e2585a' });
            }
            if (ev === 'lift') {
              this.spawn('sparkle', this.x + rand(-40, 40) * k, this.y - rand(170, 205) * k, { vx: rand(-16, 16) * k, vy: rand(-50, -24) * k, life: 0.6, size: 15 * k, color: '#ffd27a' });
            }
          }
        }

        if (lt < 0.62) {
          // 接球：篮球从画面上方落到右手
          const p = clamp(lt / 0.62, 0, 1);
          bx = bR;
          by = -330 * k + (330 * k + bHand) * p * p;
          alpha = clamp(lt / 0.12, 0, 1);
          this.bob = 0;
          this.tilt = -1.2 * p;
        } else if (lt < 1.74) {
          // 右手运球两下：0.56s 一拍，前 42% 下压、后 58% 回弹
          const f = ((lt - 0.62) / 0.56) % 1;
          const down = f < 0.42;
          const q = down ? f / 0.42 : (f - 0.42) / 0.58;
          bx = bR;
          by = down ? bHand + (bGround - bHand) * q * q : bGround + (bHand - bGround) * (1 - (1 - q) * (1 - q));
          this.bob = 2.6 * (down ? q : 1 - q);
          this.tilt = 2.4;
        } else if (lt < 2.36) {
          // 胯下变向：球从右手拍低、穿过身下弹到左手
          const p = clamp((lt - 1.74) / 0.62, 0, 1);
          bx = bR * Math.cos(Math.PI * p);
          const down = p < 0.5;
          const q = down ? p / 0.5 : (p - 0.5) / 0.5;
          by = down ? bHand + (bGround - bHand) * q * q : bGround + (bHand - bGround) * (1 - (1 - q) * (1 - q));
          this.bob = 3.2 * Math.sin(p * Math.PI);
          this.tilt = 2.4 * Math.cos(Math.PI * p);
        } else if (lt < 2.92) {
          // 左手运球一下
          const p = clamp((lt - 2.36) / 0.56, 0, 0.9999);
          const down = p < 0.42;
          const q = down ? p / 0.42 : (p - 0.42) / 0.58;
          bx = bL;
          by = down ? bHand + (bGround - bHand) * q * q : bGround + (bHand - bGround) * (1 - (1 - q) * (1 - q));
          this.bob = 2.6 * (down ? q : 1 - q);
          this.tilt = -2.4;
        } else if (lt < 3.34) {
          // 左手把球托起
          const p = clamp((lt - 2.92) / 0.42, 0, 1);
          const e = 1 - (1 - p) * (1 - p);
          bx = bL - 8 * k * e;
          by = bHand + (-132 * k - bHand) * e;
          this.bob = -2 * e;
          this.tilt = -1.8 * e;
        } else if (lt < 4.12) {
          // 指尖转球：球在左手上方滴溜溜转，轻微画圈找平衡
          const p = lt - 3.34;
          bx = -64 * k + Math.sin(p * 4.2) * 1.5 * k;
          by = -132 * k + Math.cos(p * 4.2) * 1.2 * k;
          this.bob = Math.sin(p * 4.2) * 0.8;
          this.tilt = -2.2;
        } else if (lt < 4.6) {
          // 把球高高抛起，划弧飞向右手上方
          const p = clamp((lt - 4.12) / 0.48, 0, 1);
          bx = -64 * k + 120 * k * p;
          by = -132 * k + (bHand + 132 * k) * p - 4 * 120 * k * p * (1 - p);
          this.bob = -3 * Math.sin(p * Math.PI);
          this.tilt = 1.2 * p;
        } else if (lt < 4.92) {
          // 右手接球：手往下一沉卸力
          const p = clamp((lt - 4.6) / 0.32, 0, 1);
          bx = bR;
          by = bHand + Math.sin(p * Math.PI) * 7 * k;
          this.bob = Math.sin(p * Math.PI) * 2.2;
          this.tilt = 1.4;
        } else if (lt < 6.05) {
          // 抱球在胸前：亮相 → 铁山靠两组 → 抖肩舞
          if (lt < 5.3) {
            const p = clamp((lt - 4.92) / 0.38, 0, 1);
            const e = 1 - (1 - p) * (1 - p);
            bx = bR + (0 - bR) * e;
            by = bHand + (-92 * k - bHand) * e;
            this.bob = 1.2 * Math.sin(p * Math.PI);
            this.tilt = 0.8 * p;
          } else if (lt < 5.68) {
            const p = (lt - 5.3) / 0.38;
            const shove = Math.sin(p * Math.PI * 2);
            bx = shove * 4 * k;
            by = -92 * k + Math.abs(shove) * 2 * k;
            this.bob = 1.5 * Math.abs(shove);
            this.tilt = shove * 5.5;
          } else {
            const p = lt - 5.68;
            const sh = Math.sin(p * 34);
            bx = 0;
            by = -92 * k + Math.abs(sh) * 2.2 * k;
            this.bob = Math.abs(sh) * 1.6;
            this.tilt = Math.sin(lt * 17) * 2.6;
          }
        } else if (lt < 6.62) {
          // 右手把球高高举起，左手也扬起来，开心小跳
          const p = clamp((lt - 6.05) / 0.57, 0, 1);
          bx = 64 * k * p;
          by = -92 * k + (-124 * k + 92 * k) * p + Math.sin(p * Math.PI) * 6 * k;
          this.bob = -Math.sin(Math.min(1, p * 1.25) * Math.PI) * 9;
          this.tilt = Math.sin(p * Math.PI) * 2;
        } else {
          // 收势：把球收回身侧、球渐渐淡出
          const p = clamp((lt - 6.62) / 0.38, 0, 1);
          bx = 64 * k + (bR - 64 * k) * p;
          by = -124 * k + (bHand + 124 * k) * p * p;
          alpha = 1 - p * p;
          bscale = 1 - 0.2 * p;
          this.bob = -1.5 * Math.sin(p * Math.PI);
          this.tilt = -2.2 * Math.sin(p * Math.PI);
        }
        // 身体整体上下浮动（bob）同样作用在球上，保证运球/跳起时球始终贴着身体
        this.ballFx = { dx: bx, dy: by + this.bob, alpha, spin, scale: bscale };
        if (now >= this.until) {
          this.ballFx = null;
          this.start('idle', rand(0.7, 1.3));
        }
        break;
      }
      case 'dizzy': {
        this.tilt = Math.sin(now * 9) * 7;
        this.bob = Math.abs(Math.sin(now * 4.5)) * 1.5;
        this.fxTimer -= dt;
        if (this.fxTimer <= 0) {
          this.fxTimer = 0.14;
          this.spawnStars(1);
        }
        if (now >= this.until) {
          this.start('wake', 1.2);
          this.sound('pat', 0.4);
        }
        break;
      }
      default:
        break;
    }
  }

  private spawnStars(count: number) {
    const k = this.scale;
    const cx = this.x;
    const cy = this.y - 168 * k;
    for (let i = 0; i < count; i++) {
      const a = this.simTime * 6.5 + (i * Math.PI * 2) / 3;
      const r = 48 * k;
      this.spawn('star', cx + Math.cos(a) * r, cy + Math.sin(a) * r * 0.38, {
        vx: -Math.sin(a) * 220 * k,
        vy: Math.cos(a) * 85 * k,
        life: 0.5,
        size: rand(13, 18) * k,
        rot: 0,
        vr: 240,
        color: '#f4b63f',
      });
    }
  }

  private updateParticles(dt: number) {
    if (!this.particles.length) return;
    for (const p of this.particles) {
      p.life -= dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.rot += p.vr * dt;
      switch (p.kind) {
        case 'dust':
          p.vx *= 1 - 2.6 * dt;
          p.vy -= 18 * dt;
          break;
        case 'sweat':
          p.vy += 620 * dt;
          break;
        case 'heart':
        case 'zzz':
        case 'haha':
          p.vx += Math.sin(p.life * 6 + p.id) * 10 * dt;
          break;
        case 'puff':
          p.vx *= 1 - 3 * dt;
          p.vy *= 1 - 3 * dt;
          break;
        case 'star':
          p.vx *= 1 - 1.8 * dt;
          p.vy *= 1 - 1.8 * dt;
          break;
        default:
          p.vy += 40 * dt;
          break;
      }
    }
    this.particles = this.particles.filter((p) => p.life > 0);
  }
}