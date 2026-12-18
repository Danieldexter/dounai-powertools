// 3D 盲盒风豆奶动作资产（路线 B：统一机位透明 PNG，逐动作静态姿态 + 60fps 物理/粒子/挤压叠加）
import idle from '../../assets/pet/3d/idle.png';
import walk from '../../assets/pet/3d/walk.png';
import run from '../../assets/pet/3d/run.png';
import sleep from '../../assets/pet/3d/sleep.png';
import drag from '../../assets/pet/3d/drag.png';
import blush from '../../assets/pet/3d/blush.png';
import pout from '../../assets/pet/3d/pout.png';
import think from '../../assets/pet/3d/think.png';
import work from '../../assets/pet/3d/work.png';
import thumb from '../../assets/pet/3d/thumb.png';
import panic from '../../assets/pet/3d/panic.png';

export type PetAction =
  | 'idle'
  | 'walk'
  | 'run'
  | 'skid'
  | 'jump'
  | 'sit'
  | 'sleep'
  | 'wake'
  | 'drag'
  | 'dizzy'
  | 'blush'
  | 'pout'
  | 'think'
  | 'work'
  | 'thumb'
  | 'panic';

export const PET_ART: Record<PetAction, string> = {
  idle,
  walk,
  run,
  skid: run,
  jump: idle,
  sit: sleep,
  sleep,
  wake: blush,
  drag,
  dizzy: sleep,
  blush,
  pout,
  think,
  work,
  thumb,
  panic,
};

/** 朝右绘制、可按移动方向镜像的动作；正面姿态保持不镜像 */
export const FLIPPABLE: ReadonlySet<PetAction> = new Set<PetAction>(['walk', 'run', 'skid']);

export const PET_ACTIONS_META: Record<PetAction, { label: string; tip?: string }> = {
  idle: { label: '待机呼吸' },
  walk: { label: '悠闲漫步' },
  run: { label: '全速冲刺' },
  skid: { label: '急刹滑行' },
  jump: { label: '欢快跳跃' },
  sit: { label: '乖巧坐下' },
  sleep: { label: '打盹呼呼睡' },
  wake: { label: '伸懒腰打哈欠' },
  drag: { label: '悬空挣扎 / 被抛飞' },
  dizzy: { label: '重摔晕眩冒金星' },
  blush: { label: '被摸头害羞' },
  pout: { label: '连戳肚皮气鼓鼓' },
  think: { label: '托腮思考' },
  work: { label: '戴眼镜认真干活' },
  thumb: { label: '竖大拇指点赞' },
  panic: { label: '抱头惊慌告警' },
};

export const PET_SIZE = 196;
/** 命中圆按实际绘制内容取中心（约 localY=100）并覆盖全身，避免点头顶/身体边缘点不到 */
export const PET_HIT_R = 84;
export const PET_HIT_OFFSET_Y = 96;
export const PET_HALF_W = 62;