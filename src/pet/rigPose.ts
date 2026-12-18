// 桌宠 2.5D 贴图骨架姿态驱动：把行为引擎的 action / phase / 视线映射为 pet_rig.svg 的 CSS 变量，
// 让舞台上的豆奶（3D 盲盒贴图切件 + 可动眼眉嘴）迈腿摆臂、前倾冲刺、眼睛跟随光标并自然眨眼。
// 纯计算部分（moodForAction / computeRigPose）与 DOM 写入（PetRigDriver）分离，便于单测与复用。
import type { PetEyes, PetMood } from '../lib/pet';
import type { PetAction } from './assets';
import type { PetFrame } from './engine';

type RigVarName =
  | '--arm-l'
  | '--arm-r'
  | '--leg-l'
  | '--leg-r'
  | '--head-x'
  | '--head-y'
  | '--head-rot'
  | '--root-x'
  | '--root-y'
  | '--root-sx'
  | '--root-sy'
  | '--root-rot'
  | '--gaze-x'
  | '--gaze-y';

export interface RigPose {
  mood: PetMood;
  eyes: PetEyes;
  vars: Record<RigVarName, string>;
}

const deg = (v: number) => `${v.toFixed(1)}deg`;
// 位移量写在 512 坐标系里（旧 200 宽骨架 → 新 310 宽 viewBox，且想让眼神/歪头更明显一些），统一放大 1.6 倍
const px = (v: number) => `${(v * 1.6).toFixed(1)}px`;
const scale = (v: number) => v.toFixed(3);

/** 动作决定表情基调：睡眠/思考/干活/生气/惊慌各自有专属嘴型与眉毛，其余沿用快照情绪 */
export function moodForAction(action: PetAction, base: PetMood): PetMood {
  switch (action) {
    case 'sleep':
    case 'wake':
      return 'sleep';
    case 'think':
      return 'think';
    case 'work':
      return 'focus';
    case 'pout':
    case 'drag':
      return 'warn';
    case 'dizzy':
      return 'question';
    case 'panic':
      return 'alert';
    case 'shy':
      return 'shy';
    case 'skid':
      return base === 'alert' ? 'alert' : 'focus';
    case 'run':
    case 'jump':
    case 'thumb':
    case 'blush':
      // 跑跳/被摸头/欢呼时都带笑；只有告警态保留严肃表情
      return base === 'alert' ? 'alert' : 'happy';
    default:
      return base === 'sleep' ? 'neutral' : base;
  }
}

/**
 * 把一帧动作换算成骨架姿态：
 *  - arm-l / leg-l 正值向外（左）抬起，arm-r / leg-r 负值向外（右）抬起；
 *  - 跑/走时同侧腿抬起、对侧手臂外摆，跑步整体随 facing 前倾（倾斜由外层 tilt 负责）；
 *  - 眼睛 gaze 跟随光标（frame.look / frame.lookY），动作自带视线焦点时覆盖（如干活看手、思考抬眼）。
 */
export function computeRigPose(frame: PetFrame, baseMood: PetMood, eyes: PetEyes, t: number): RigPose {
  const act = frame.action;
  const f = frame.facing;
  const ph = frame.phase;
  const sn = Math.sin;

  let armL = 2.5;
  let armR = -2.5;
  let legL = 0;
  let legR = 0;
  let headX = frame.look * 1.4;
  let headY = 0;
  let headRot = frame.look * 2.6;
  let rootX = 0;
  let rootY = 0;
  let rootSX = 1;
  let rootSY = 1;
  let rootRot = 0;
  let gazeX = frame.look * 2.4;
  let gazeY = frame.lookY * 1.8;

  switch (act) {
    case 'idle': {
      const b = sn(t * 2.1);
      rootSY = 1 + b * 0.012;
      armL = 2.5 + b * 1.4;
      armR = -2.5 - b * 1.4;
      headRot += sn(t * 1.3) * 1.1;
      headY = b * 0.6;
      break;
    }
    case 'walk': {
      const sw = sn(ph);
      const liftL = Math.max(0, sw);
      const liftR = Math.max(0, -sw);
      legL = 17 * liftL;
      legR = -17 * liftR;
      armL = 4 + 13 * liftR;
      armR = -4 - 13 * liftL;
      headRot += sw * 1.3;
      rootX = sw * 1.4;
      gazeX = frame.look * 1.4 + f * 1.2;
      break;
    }
    case 'run': {
      const sw = sn(ph);
      const liftL = Math.max(0, sw);
      const liftR = Math.max(0, -sw);
      legL = 32 * liftL;
      legR = -32 * liftR;
      armL = 10 + 28 * liftR;
      armR = -10 - 28 * liftL;
      headRot += f * 3.4 + sw * 2.2;
      rootX = sw * 2;
      gazeX = f * 1.8 + frame.look * 0.6;
      gazeY = 0.2;
      break;
    }
    case 'skid': {
      const j = sn(t * 32);
      legL = 16;
      legR = -16;
      armL = 42 + j * 4;
      armR = -42 - j * 4;
      headRot += f * 2.2;
      gazeX = f * 1.8;
      break;
    }
    case 'sit': {
      const b = sn(t * 1.8);
      rootSY = 0.975 + b * 0.006;
      legL = 10;
      legR = -10;
      armL = -3;
      armR = 3;
      headRot += b * 0.8;
      break;
    }
    case 'sleep': {
      const br = sn(t * 1.5);
      rootSY = 0.972 + br * 0.012;
      headRot = 4.5 + br * 1.0;
      headX = 0;
      headY = 2.2;
      armL = 4;
      armR = -4;
      gazeX = 0;
      gazeY = 0;
      break;
    }
    case 'wake': {
      // 伸懒腰：双臂高举过肩（角度控制在头发两侧露出小手，避免被头部遮住）
      const k = sn(t * 6.5);
      armL = 112 + k * 7;
      armR = -112 - k * 7;
      rootSY = 1.03 + k * 0.012;
      headRot = k * 2.4;
      headY = -1;
      gazeX = 0;
      gazeY = 0;
      break;
    }
    case 'think': {
      // 歪头 + 右手抬到脸旁思考（角度让小手露在脸颊右侧，不被头发挡住），眼球上飘
      const k = sn(t * 1.9);
      armR = -108 + k * 5;
      armL = 4 + sn(t * 1.5) * 2;
      headRot = -4 + k * 2 + frame.look * 1.2;
      headY = 0.6;
      rootRot = 1 + k * 0.5;
      gazeX = frame.look * 1.2 + 1.2;
      gazeY = -2.2 + k * 0.35;
      break;
    }
    case 'work': {
      // 低头敲键盘：两只小手在肚皮前交替轻点
      const typing = sn(t * 17);
      armL = -16 + typing * 6;
      armR = 16 + typing * 6;
      headRot = -2 + typing * 0.7;
      headY = 1;
      rootY = -1;
      gazeX = frame.look * 0.8;
      gazeY = 1.3;
      break;
    }
    case 'thumb': {
      const k = sn(t * 5.5);
      armR = -98 + k * 7;
      armL = 4;
      headRot = k * 2.4 + frame.look * 2;
      gazeX = frame.look * 1.8;
      break;
    }
    case 'blush': {
      // 害羞：小手内收、脑袋左右轻晃、眼神下垂躲闪
      const k = sn(t * 3.4);
      armL = -14 + k * 3;
      armR = 14 + k * 3;
      headRot = frame.look * 1.2 + sn(t * 3.6) * 4;
      headY = 1;
      gazeX = 0;
      gazeY = 1.6;
      break;
    }
    case 'shy': {
      // 被批评后不好意思：比摸头害羞更躲闪，脑袋微低、小手往内缩、眼神垂下
      const k = sn(t * 4.6);
      armL = -17 + k * 2.4;
      armR = 17 + k * 2.4;
      headRot = sn(t * 4.2) * 3.4;
      headY = 1.7;
      rootSY = 0.994 + k * 0.004;
      gazeX = sn(t * 2.8) * 0.7;
      gazeY = 2.1;
      break;
    }
    case 'pout': {
      // 气鼓鼓：叉腰鼓脸快速摇头
      const k = sn(t * 9);
      armL = 22 + k * 1.6;
      armR = -22 - k * 1.6;
      headRot = sn(t * 22) * 2.4;
      rootSX = 1.015;
      gazeX = frame.look * 1.6;
      break;
    }
    case 'panic': {
      // 抱头惊慌：双手抬到耳边乱抖 + 高频摇晃
      const j = sn(t * 36);
      armL = 104 + j * 8;
      armR = -104 - j * 8;
      legL = 20 + j * 5;
      legR = -20 + j * 5;
      headRot = sn(t * 28) * 2.5;
      gazeX = sn(t * 36) * 1.2;
      gazeY = 0;
      break;
    }
    case 'drag': {
      // 被拎起/抛飞：手臂乱摆、双腿蹬踏
      const k = sn(t * 11);
      const s = sn(t * 13);
      armL = 78 + k * 36;
      armR = -78 - k * 36;
      legL = 16 + s * 16;
      legR = -16 + s * 16;
      headRot = sn(t * 7) * 3;
      gazeX = sn(t * 8) * 0.8;
      gazeY = 0;
      break;
    }
    case 'dizzy': {
      // 重摔晕眩：脑袋大幅度打转
      const k = sn(t * 9);
      headRot = k * 10;
      armL = 12 + k * 7;
      armR = -12 - k * 7;
      legL = 8;
      legR = -8;
      gazeX = k * 1.2;
      gazeY = 0;
      break;
    }
    case 'jump': {
      const k = sn(t * 10);
      armL = 112 + k * 4;
      armR = -112 - k * 4;
      legL = 22;
      legR = -22;
      break;
    }
    default:
      break;
  }

  // 眨眼/闭眼时没必要再驱动视线（省 DOM 写入抖动）
  if (eyes === 'closed') {
    gazeX = 0;
    gazeY = 0;
  }

  return {
    mood: moodForAction(act, baseMood),
    eyes,
    vars: {
      '--arm-l': deg(armL),
      '--arm-r': deg(armR),
      '--leg-l': deg(legL),
      '--leg-r': deg(legR),
      '--head-x': px(headX),
      '--head-y': px(headY),
      '--head-rot': deg(headRot),
      '--root-x': px(rootX),
      '--root-y': px(rootY),
      '--root-sx': scale(rootSX),
      '--root-sy': scale(rootSY),
      '--root-rot': deg(rootRot),
      '--gaze-x': px(gazeX),
      '--gaze-y': px(gazeY),
    },
  };
}

/** 每帧直接写 SVG 的 data-mood / data-eyes 与 CSS 变量；只在值变化时落地，避免 60fps 无谓重排 */
export class PetRigDriver {
  private prevMood = '';
  private prevEyes = '';
  private prevVars: Partial<Record<RigVarName, string>> = {};
  private blinkAt = -1;
  private nextBlink = 0;

  /** 三态眨眼：7% 半闭 → 11% 全闭 → 睁开，间隔 2.2~5.8s 随机 */
  private blinkEyes(action: PetAction, nowSec: number): PetEyes {
    if (action === 'sleep' || action === 'wake' || action === 'dizzy') {
      this.blinkAt = -1;
      return 'closed';
    }
    if (action === 'blush' || action === 'shy') {
      this.blinkAt = -1;
      return 'half';
    }
    if (nowSec >= this.nextBlink) {
      this.nextBlink = nowSec + 2.2 + Math.random() * 3.6;
      this.blinkAt = nowSec;
    }
    if (this.blinkAt >= 0) {
      const d = nowSec - this.blinkAt;
      if (d < 0.07) return 'half';
      if (d < 0.18) return 'closed';
      this.blinkAt = -1;
    }
    return 'open';
  }

  update(svg: SVGSVGElement, frame: PetFrame, baseMood: PetMood, nowSec: number) {
    const eyes = this.blinkEyes(frame.action, nowSec);
    const pose = computeRigPose(frame, baseMood, eyes, nowSec);

    if (pose.mood !== this.prevMood) {
      svg.setAttribute('data-mood', pose.mood);
      this.prevMood = pose.mood;
    }
    if (pose.eyes !== this.prevEyes) {
      svg.setAttribute('data-eyes', pose.eyes);
      this.prevEyes = pose.eyes;
    }
    for (const key of Object.keys(pose.vars) as RigVarName[]) {
      const value = pose.vars[key];
      if (this.prevVars[key] !== value) {
        svg.style.setProperty(key, value);
        this.prevVars[key] = value;
      }
    }
  }

  reset() {
    this.prevMood = '';
    this.prevEyes = '';
    this.prevVars = {};
    this.blinkAt = -1;
    this.nextBlink = 0;
  }
}