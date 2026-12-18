// 豆奶 60fps 行为/物理内核（纯 TS，无 React 依赖）：
// 自主漫游（walk/run/skid/jump/sit/sleep/wake/think/work）、拖拽抛掷抛物线撞墙回弹、重摔晕眩、
// 摸头累计位移害羞、连戳 4 次肚皮气鼓鼓、豆包工作状态联动（failed alert -> panic）、挤压弹簧与粒子。
import type { PetMood } from '../lib/pet';
import { PET_HALF_W, PET_HIT_OFFSET_Y, type PetAction } from './assets';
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

export type ParticleKind = 'dust' | 'heart' | 'zzz' | 'star' | 'sweat' | 'note' | 'sparkle';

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
}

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
    };
  }

  setScale(value: number) {
    const k = Number(value);
    if (!Number.isFinite(k)) return;
    this.scale = Math.max(0.4, Math.min(10, Math.round(k * 100) / 100));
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
    if (input.mood === 'happy' && r < 0.18) {
      this.cheer();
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
    if (r < 0.985) return this.start('thumb', rand(1.6, 2.2));
    return this.start('idle', rand(0.8, 1.4));
  }

  /** 切到自由漫步 / 重新显示舞台时立刻起步（漫步或小跑），不用等当前坐着/发呆计时结束 */
  kickRoam() {
    if (this.dragging || this.airborne) return;
    if (this.action === 'panic' || this.action === 'blush' || this.action === 'shy' || this.action === 'pout' || this.action === 'dizzy' || this.action === 'wake' || this.action === 'skid' || this.action === 'drag') return;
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

  /** 用户消息意图触发：夸/谢/打招呼 → 欢呼点赞，被骂 → 害羞脸红，提问 → 托腮思考。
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
    this.pokeTimes = this.pokeTimes.filter((t) => now - t < 1.35);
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
    this.x = clamp(x, -10, this.w + 10);
    this.y = clamp(y, 56, this.h + 26);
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
      const gy = clamp(p.groundY, 90 * k, this.h - 6);
      this.groundY = gy;
      this.xMin = clamp(p.x0 - PET_HALF_W * 0.55 * k, 12, this.w - 12);
      this.xMax = clamp(p.x1 + PET_HALF_W * 0.55 * k, this.xMin + 24, this.w - 12);
    } else {
      this.groundY = baseGround;
      // 体型放大后仍保证角色主体留在屏幕内（超大时居中）
      const edge = Math.min(this.w * 0.5, Math.max(20, 56 * k));
      this.xMin = edge;
      this.xMax = Math.max(edge, this.w - edge);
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
      // 左右屏幕边缘回弹
      const left = 24;
      const right = this.w - 24;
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
        } else {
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
    const lock = this.action === 'blush' || this.action === 'shy' || this.action === 'pout' || this.action === 'dizzy' || this.action === 'wake' || this.action === 'skid';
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
      this.action === 'drag';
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
          p.vx += Math.sin(p.life * 6 + p.id) * 10 * dt;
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