import rawRig from '../../assets/pet/svg/pet_rig.svg?raw';

export type PetMood = 'neutral' | 'happy' | 'sleep' | 'focus' | 'think' | 'question' | 'warn' | 'alert' | 'shy';
export type PetEyes = 'open' | 'half' | 'closed';

/** 为同一页面内多个内联实例生成唯一作用域的 pet_rig SVG 字符串（重写 #petSvg 选择器与 id） */
export function buildPetSvg(scopeId: string): string {
  return rawRig.replace(/id="petSvg"/g, `id="${scopeId}"`).replace(/#petSvg/g, `#${scopeId}`);
}