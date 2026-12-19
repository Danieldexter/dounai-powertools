import rawRig from '../../assets/pet/svg/pet_rig.svg?raw';

export type PetMood = 'neutral' | 'happy' | 'sleep' | 'focus' | 'think' | 'question' | 'warn' | 'alert' | 'shy';
export type PetEyes = 'open' | 'half' | 'closed';

/** pet_rig.svg 内部除根节点 petSvg 外的全部 id（defs 渐变 / clipPath / 眼睑 / 分组） */
const INNER_IDS: string[] = Array.from(new Set(Array.from(rawRig.matchAll(/\bid="([^"]+)"/g), (m) => m[1])))
  .filter((id) => id !== 'petSvg')
  // 长 id 优先替换，避免短 id 作为前缀误伤
  .sort((a, b) => b.length - a.length);

/**
 * 为同一页面内多个内联实例生成唯一作用域的 pet_rig SVG 字符串：
 * 重写根节点 `#petSvg` 选择器/id，并给全部内部 `<defs>` id（petClipHappy / petClipAlert / petLidHalfL/R /
 * petLidClosedL/R / petBlushGrad / eyesOpen 等）及其 `url(#...)` 引用、`#id` 选择器统一加 `${scopeId}_` 前缀，
 * 解决同页多个头像/骨架同时挂载时 SVG id 冲突（渐变/裁剪路径互相串用）。
 */
export function buildPetSvg(scopeId: string): string {
  let out = rawRig.replace(/id="petSvg"/g, `id="${scopeId}"`).replace(/#petSvg/g, `#${scopeId}`);
  for (const id of INNER_IDS) {
    const scoped = `${scopeId}_${id}`;
    out = out.split(`id="${id}"`).join(`id="${scoped}"`).split(`#${id}`).join(`#${scoped}`);
  }
  return out;
}