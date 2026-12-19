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
    case 'laugh':
    case 'clone':
    case 'basketball':
      // 跑跳/被摸头/欢呼/捧腹大笑/分身术/唱跳篮球都带笑；只有告警态保留严肃表情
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
    case 'laugh': {
      // 捧腹大笑：双手捂在肚皮上、脑袋后仰前合地抖，闭眼弯弧笑眼由 blinkEyes('laugh') + happy 提供
      const at = frame.actT;
      const env = Math.min(1, at * 5) * Math.min(1, Math.max(0, 3.0 - at) * 2.2);
      const beat = sn(t * 13.2);
      armL = -34 + beat * 5 * env;
      armR = 34 + beat * 5 * env;
      legL = 5;
      legR = -5;
      headRot = -5 * env + sn(t * 6.6) * 4.2 * env;
      headY = -1.8 * env + beat * 0.9 * env;
      rootRot = sn(t * 6.6) * 2.4 * env;
      rootSY = 1 + beat * 0.028 * env;
      rootSX = 1 - beat * 0.014 * env;
      gazeX = 0;
      gazeY = 0;
      break;
    }
    case 'clone': {
      const at = frame.actT;
      if (at < 0.55) {
        // 结印蓄力：双手收至胸前交叠、微蹲憋气（高频轻颤由引擎 tilt/bob 负责）
        const k = Math.min(1, at / 0.2);
        armL = -31 * k;
        armR = 31 * k;
        rootSY = 1 - 0.06 * k;
        rootSX = 1 + 0.035 * k;
        headY = 1.6 * k;
        headRot = -1.5 * k;
        gazeX = 0;
        gazeY = 1.4;
      } else if (at < 1.0) {
        // 分裂：双臂向两侧张开、身体舒展弹起
        const p = Math.min(1, Math.max(0, (at - 0.55) / 0.45));
        const burst = sn(p * Math.PI);
        armL = 78 * burst;
        armR = -78 * burst;
        rootSY = 1 + 0.04 * burst;
        rootSX = 1 - 0.02 * burst;
        headRot = 2.5 * burst;
        gazeX = frame.facing * 1.4;
        gazeY = 0;
      } else if (at < 2.8) {
        // 双人镜像同步摇摆：一手叉腰、一手随着节拍轮流举高，搭档镜像对称挥手
        const p = at - 1.0;
        const sw = sn(p * 6.2);
        const up = Math.max(0, sn(p * 6.2 - 1.2));
        armL = 20 + up * 78;
        armR = -20 + sw * 5;
        rootRot = sw * 5.2;
        rootX = sw * 2.2;
        rootSY = 1 + Math.abs(sw) * 0.012;
        headRot = -sw * 5.5;
        legL = 8 + Math.max(0, sw) * 7;
        legR = -8 - Math.max(0, -sw) * 7;
        gazeX = frame.look * 1.2;
        gazeY = 0;
      } else {
        // 收势：分身滑回，本体双手合拢再放下
        const p = Math.min(1, Math.max(0, (at - 2.8) / 0.6));
        const e = 1 - p;
        armL = -26 * e;
        armR = 26 * e;
        rootSY = 0.965 + 0.035 * p;
        headY = 1.2 * e;
        gazeX = 0;
        gazeY = 0.8 * e;
      }
      break;
    }
    case 'basketball': {
      // 唱跳篮球（ikun 名场面致敬）：接球 → 右手运球×2 → 胯下变向 → 左手运球 → 指尖转球 → 抛接 → 铁山靠/抖肩 → 举球定格
      const at = frame.actT;
      if (at < 0.62) {
        // 仰望飞来的篮球，右手高举接球
        const p = Math.min(1, at / 0.62);
        armR = -104 + 34 * p;
        armL = 16;
        headRot = 5 * p;
        gazeX = 1.2;
        gazeY = -2.2 + 1.2 * p;
        rootSY = 1 + 0.012 * p;
        legL = 4;
        legR = -4;
      } else if (at < 1.74) {
        // 右手运球两下：手臂随球起落按压，身体跟着节拍下沉
        const f = (((at - 0.62) / 0.56) % 1 + 1) % 1;
        const down = f < 0.42;
        const press = down ? f / 0.42 : 1 - (f - 0.42) / 0.58;
        armR = -66 + 26 * press;
        armL = 26 + 4 * sn(t * 5.6);
        rootRot = 2.4;
        rootX = 2.2;
        rootSY = 1 - 0.014 * press;
        headRot = 4 + 1.6 * press;
        headY = 0.6 * press;
        gazeX = 1.9;
        gazeY = 1.3;
        legL = 7;
        legR = -7;
      } else if (at < 2.36) {
        // 胯下变向：球从右手拍低、穿过身下弹向左手，身体随球左右倾斜
        const p = Math.min(1, Math.max(0, (at - 1.74) / 0.62));
        const c = Math.cos(Math.PI * p);
        armR = -58 - 14 * Math.sin(Math.PI * p);
        armL = 46 + 16 * p;
        rootRot = 2.6 * c;
        rootX = 2.4 * c;
        headRot = 3.6 * c;
        gazeX = 1.9 * c;
        gazeY = 1.4;
        rootSY = 1 - 0.03 * Math.sin(Math.PI * p);
        legL = 8;
        legR = -8;
      } else if (at < 2.92) {
        // 左手运球一下（镜像）
        const p = Math.min(1, Math.max(0, (at - 2.36) / 0.56));
        const down = p < 0.42;
        const press = down ? p / 0.42 : 1 - (p - 0.42) / 0.58;
        armL = 66 - 26 * press;
        armR = -26 - 4 * sn(t * 5.6);
        rootRot = -2.4;
        rootX = -2.2;
        rootSY = 1 - 0.014 * press;
        headRot = -4 - 1.6 * press;
        headY = 0.6 * press;
        gazeX = -1.9;
        gazeY = 1.3;
        legL = 7;
        legR = -7;
      } else if (at < 3.34) {
        // 左手把球托起
        const p = Math.min(1, Math.max(0, (at - 2.92) / 0.42));
        const e = 1 - (1 - p) * (1 - p);
        armL = 66 + 52 * e;
        armR = -26 + 2 * e;
        rootRot = -2.2 * (1 - e);
        rootX = -2.2 * (1 - e);
        rootSY = 0.99 + 0.02 * e;
        headRot = -4 - 2 * e;
        gazeX = -1.6;
        gazeY = 1.3 - 2.7 * e;
        legL = 7 - 3 * e;
        legR = -7 - 3 * e;
      } else if (at < 4.12) {
        // 指尖转球：左手高举托球，右手叉腰，歪头看球
        const k2 = sn((at - 3.34) * 4.2);
        armL = 118 + k2 * 3;
        armR = 26;
        rootRot = -1.6;
        rootSY = 1.008;
        headRot = -6 + k2 * 1.2;
        gazeX = -1.8;
        gazeY = -1.7;
        legL = 4;
        legR = -11;
      } else if (at < 4.92) {
        // 抛球 → 仰头看球划弧 → 右手高举接球
        const p = Math.min(1, Math.max(0, (at - 4.12) / 0.8));
        const arc = sn(Math.min(1, p * 1.15) * Math.PI);
        gazeX = -1.4 + 3.2 * p;
        gazeY = 0.9 - 3.0 * arc;
        headRot = -4 + 8 * p;
        armL = 14;
        armR = -26 - 70 * Math.min(1, Math.max(0, (p - 0.45) / 0.5));
        rootRot = -1.4 + 3.2 * p;
        rootSY = 1 + 0.02 * sn(p * Math.PI);
        legL = 6;
        legR = -6;
      } else if (at < 6.05) {
        if (at < 5.3) {
          // 双手抱球在胸前、微挺胸亮相
          const p = Math.min(1, Math.max(0, (at - 4.92) / 0.38));
          armL = -28 * p;
          armR = 28 * p;
          rootSX = 1 + 0.018 * p;
          headRot = 3 * p;
          gazeX = 0.4;
          gazeY = 0.7;
          legL = 8;
          legR = -8;
        } else if (at < 5.68) {
          // 铁山靠：左右顶肩两组（身体和肩膀快速对抗式摇摆）
          const p = (at - 5.3) / 0.38;
          const shove = sn(p * Math.PI * 2);
          armL = -28 + shove * 16;
          armR = 28 + shove * 10;
          rootRot = shove * 7;
          rootX = shove * 4.5;
          rootSX = 1 + 0.022 * shove;
          headRot = -shove * 5.5;
          gazeX = 1.4;
          gazeY = 1.4;
          legL = 6 + Math.max(0, shove) * 7;
          legR = -6 - Math.max(0, -shove) * 7;
        } else {
          // 抖肩舞：双肩高频耸动 + 小幅左右扭
          const p = at - 5.68;
          const sh = sn(p * 34);
          armL = -20 + sh * 13;
          armR = 20 + sh * 13;
          rootRot = sn(at * 17) * 3.4;
          rootX = sn(at * 17) * 1.8;
          rootSY = 1 + Math.abs(sh) * 0.02;
          rootSX = 1 - Math.abs(sh) * 0.012;
          headRot = sn(at * 11) * 4;
          gazeX = 0;
          gazeY = 0.4;
          legL = 8;
          legR = -8;
        }
      } else if (at < 6.62) {
        // 右手把球高举到耳侧、左手也扬起来欢呼 + 小跳
        armR = -122 - sn(t * 8) * 3;
        armL = 118 + sn(t * 8) * 4;
        rootRot = -2;
        rootX = -1.6;
        rootSY = 1.03;
        headRot = 6 + sn(t * 8) * 1.5;
        gazeX = 1.4;
        gazeY = -1.2;
        legL = 6;
        legR = -6;
      } else {
        // 收势：把球收回身侧，歪头微笑定格 → 回待机
        const p = Math.min(1, Math.max(0, (at - 6.62) / 0.38));
        const e = 1 - p;
        armL = 118 * e + 22 * (1 - e);
        armR = -122 * e - 30 * (1 - e);
        rootRot = -2 * e - 2.6 * sn(p * Math.PI);
        rootX = -1.6 * e;
        rootSY = 1 - 0.02 * sn(p * Math.PI);
        headRot = (6 + 2 * sn(p * Math.PI)) * e;
        gazeX = 0.8 * e;
        gazeY = 0;
        legL = 4 * e;
        legR = -4 * e;
      }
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
    if (action === 'blush' || action === 'laugh') {
      // 被摸头害羞 / 捧腹大笑：闭眼弯弧笑眼（配合 happy 嘴型），不再是 half 半睁的「得意坏笑」
      this.blinkAt = -1;
      return 'closed';
    }
    if (action === 'shy') {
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