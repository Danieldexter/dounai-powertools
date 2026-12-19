// 桌宠资产常量：舞台豆奶使用 2.5D 贴图骨架动图（assets/pet/svg/pet_rig.svg 由 build_pet_rig3d.py
// 从 assets/pet/2d5/source/ 底图切件生成，由引擎 60fps 驱动骨骼变量）；战报卡引用 2d5/source/idle.png。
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
  | 'panic'
  | 'shy'
  | 'laugh'
  | 'clone'
  | 'basketball';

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
  work: { label: '认真敲键盘干活' },
  thumb: { label: '举手欢呼点赞' },
  panic: { label: '抱头惊慌告警' },
  shy: { label: '不好意思脸红线线' },
  laugh: { label: '捧腹大笑' },
  clone: { label: '分身术' },
  basketball: { label: '唱跳打篮球' },
};

/** 舞台宠物盒尺寸（px）：pet_rig.svg viewBox 310×464 → 高 220、宽 148（等比 meet 居中） */
export const PET_BOX_H = 220;
export const PET_BOX_W = 148;
/** SVG 画布底部留白（viewBox 底 y=498，脚底 y=486）折算 px：骨架层向下偏移，让脚底正好落在地面基线 y */
export const PET_RIG_FEET_INSET = 5.7;

/** 命中椭圆：贴合可见轮廓（头宽 ~128px、身体 ~100px）的半宽/半高，中心在脚底上方 PET_HIT_OFFSET_Y。
 *  只覆盖真正有像素的豆奶身体，透明区域不吞点击、不挡住下层窗口。 */
export const PET_HIT_RX = 62;
export const PET_HIT_RY = 110;
export const PET_HIT_OFFSET_Y = 104;
/** 半身宽（栖息在豆包顶栏时留边用） */
export const PET_HALF_W = 56;