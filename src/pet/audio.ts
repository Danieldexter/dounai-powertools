// Web Audio 纯合成桌宠轻音效（零音频资源）：脚步 / 急刹 / 落地 / 摸头呼噜 / 戳肚皮 / 抛掷 / 晕眩 / 欢呼 / 大笑 / 分身 / 唱跳篮球，按 X 坐标声像平移。

let ctx: AudioContext | null = null;
/** 复用同一份白噪声缓冲（1.0s），避免每次播放脚步/落地都重新生成数万个随机采样并制造 GC 压力 */
let noiseBuf: AudioBuffer | null = null;

function ac(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  try {
    if (!ctx) {
      const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return null;
      ctx = new Ctor();
    }
    return ctx;
  } catch {
    return null;
  }
}

/** 在首次用户手势（pointerdown）时显式解锁 AudioContext：无焦点 WebView2 窗口的自动播放策略要求用户激活 */
export function unlockPetAudio(): void {
  const c = ac();
  if (c && c.state === 'suspended') void c.resume().catch(() => {});
}

function panner(c: AudioContext, pan: number): StereoPannerNode {
  const p = c.createStereoPanner();
  p.pan.value = Math.max(-1, Math.min(1, pan));
  p.connect(c.destination);
  return p;
}

function sharedNoiseBuffer(c: AudioContext): AudioBuffer {
  if (noiseBuf && noiseBuf.sampleRate === c.sampleRate && noiseBuf.length >= Math.floor(c.sampleRate * 1.0)) {
    return noiseBuf;
  }
  const len = Math.max(1, Math.floor(c.sampleRate * 1.0));
  const buf = c.createBuffer(1, len, c.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
  noiseBuf = buf;
  return buf;
}

function blip(c: AudioContext, out: AudioNode, freq: number, endFreq: number, dur: number, gain: number, type: OscillatorType = 'sine', delay = 0) {
  const t0 = c.currentTime + delay;
  const osc = c.createOscillator();
  const g = c.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(Math.max(20, freq), t0);
  osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), t0 + dur);
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t0 + Math.min(0.015, dur * 0.2));
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(g);
  g.connect(out);
  osc.start(t0);
  osc.stop(t0 + dur + 0.02);
}

function noise(c: AudioContext, out: AudioNode, dur: number, gain: number, filterType: BiquadFilterType, f0: number, f1: number, q = 0.8, delay = 0) {
  const t0 = c.currentTime + delay;
  const src = c.createBufferSource();
  const len = Math.min(0.6, dur + 0.05);
  const buf = sharedNoiseBuffer(c);
  src.buffer = buf;
  const flt = c.createBiquadFilter();
  flt.type = filterType;
  flt.Q.value = q;
  flt.frequency.setValueAtTime(f0, t0);
  flt.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t0 + dur);
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t0 + 0.012);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  src.connect(flt);
  flt.connect(g);
  g.connect(out);
  // 同一份 1.0s 噪声缓冲里随机选起点，播放 len 秒
  const offset = Math.random() * Math.max(0, buf.duration - len - 0.01);
  src.start(t0, offset, len);
}

export type PetSound = 'step' | 'run' | 'skid' | 'land' | 'pat' | 'poke' | 'pout' | 'throw' | 'dizzy' | 'snore' | 'cheer' | 'jump' | 'laugh' | 'clone' | 'basketball';

export class PetAudio {
  muted = false;

  constructor(muted = false) {
    this.muted = muted;
  }

  play(kind: PetSound, pan = 0, strength = 1) {
    if (this.muted) return;
    const c = ac();
    if (!c) return;
    // AudioContext 尚未被用户手势解锁时直接跳过：避免在 suspended 状态下囤积大量未播放节点，首次点击时瞬时爆音
    if (c.state !== 'running') return;
    const out = panner(c, pan);
    const s = Math.max(0.2, Math.min(1.5, strength));
    switch (kind) {
      case 'step':
        noise(c, out, 0.07, 0.035 * s, 'bandpass', 900, 420, 1.2);
        blip(c, out, 160, 110, 0.06, 0.03 * s, 'sine');
        break;
      case 'run':
        noise(c, out, 0.06, 0.075 * s, 'bandpass', 1500, 520, 1.1);
        blip(c, out, 190, 95, 0.07, 0.065 * s, 'sine');
        break;
      case 'skid':
        noise(c, out, 0.42, 0.12 * s, 'bandpass', 2600, 320, 1.8);
        break;
      case 'land':
        blip(c, out, 150, 52, 0.2, 0.22 * s, 'sine');
        noise(c, out, 0.11, 0.09 * s, 'lowpass', 900, 200);
        break;
      case 'pat':
        // 软糯呼噜：低频三角波 + 颤音包络
        blip(c, out, 185, 165, 0.55, 0.07, 'triangle');
        blip(c, out, 92, 88, 0.55, 0.06, 'sine', 0.05);
        noise(c, out, 0.45, 0.025, 'lowpass', 420, 260);
        break;
      case 'poke':
        blip(c, out, 430, 780, 0.13, 0.15, 'sine');
        blip(c, out, 860, 1160, 0.09, 0.05, 'triangle', 0.02);
        break;
      case 'pout':
        blip(c, out, 360, 230, 0.16, 0.12, 'square');
        blip(c, out, 300, 180, 0.2, 0.09, 'triangle', 0.14);
        break;
      case 'throw':
        noise(c, out, 0.26, 0.09, 'bandpass', 500, 2100, 1.4);
        break;
      case 'dizzy':
        blip(c, out, 740, 520, 0.12, 0.09, 'triangle', 0);
        blip(c, out, 620, 430, 0.12, 0.09, 'triangle', 0.13);
        blip(c, out, 500, 330, 0.16, 0.09, 'triangle', 0.26);
        break;
      case 'snore':
        noise(c, out, 0.5, 0.035, 'lowpass', 330, 180, 0.7);
        blip(c, out, 110, 88, 0.45, 0.045, 'sine');
        break;
      case 'cheer':
        blip(c, out, 660, 660, 0.16, 0.09, 'triangle', 0);
        blip(c, out, 880, 880, 0.18, 0.09, 'triangle', 0.12);
        blip(c, out, 1320, 1320, 0.25, 0.07, 'sine', 0.24);
        break;
      case 'jump':
        blip(c, out, 280, 620, 0.18, 0.09, 'sine');
        break;
      case 'laugh':
        // 捧腹大笑：一连串由高到低、越来越放的「哈-哈-哈-哈」
        for (let i = 0; i < 5; i++) {
          const f = 560 - i * 30;
          blip(c, out, f * 1.55, f, 0.095, 0.075, 'triangle', i * 0.165);
          blip(c, out, f * 2.2, f * 1.3, 0.07, 0.032, 'sine', i * 0.165 + 0.012);
        }
        break;
      case 'clone':
        // 分身术：结印嗡鸣 → 「噗」地分出 → 收回时一声轻烟
        blip(c, out, 300, 520, 0.24, 0.06, 'triangle', 0);
        noise(c, out, 0.2, 0.06, 'bandpass', 700, 2600, 1.2, 0.42);
        blip(c, out, 420, 960, 0.18, 0.075, 'sine', 0.44);
        blip(c, out, 960, 1440, 0.22, 0.065, 'triangle', 0.52);
        blip(c, out, 1440, 1800, 0.16, 0.045, 'sine', 0.62);
        noise(c, out, 0.26, 0.055, 'bandpass', 2400, 700, 1.0, 2.82);
        blip(c, out, 880, 330, 0.2, 0.055, 'sine', 2.86);
        break;
      case 'basketball':
        // 唱跳篮球：107BPM 小鼓点打底 + 与引擎时间轴对齐的运球「啪嗒」/ 转球亮音 / 抛接 / 铁山靠闷响 / 举球和弦（全程约 7s）
        {
          const beat = 0.56;
          blip(c, out, 190, 68, 0.16, 0.14 * s, 'sine', 0.62);
          noise(c, out, 0.08, 0.05 * s, 'lowpass', 900, 240, 0.8, 0.62);
          // 底鼓 + 踩镲 + 反拍军鼓 + 贝斯，从接球开始一直铺到举球
          for (let i = 0; i < 11; i++) {
            const t0 = 0.62 + i * beat;
            blip(c, out, 150, 52, 0.14, 0.085 * s, 'sine', t0);
            noise(c, out, 0.045, 0.02 * s, 'highpass', 7000, 8000, 0.7, t0 + beat / 2);
            if (i % 2 === 1) noise(c, out, 0.09, 0.035 * s, 'bandpass', 1800, 1200, 0.9, t0);
            if (i % 4 === 0) blip(c, out, 110, 82, 0.22, 0.07 * s, 'triangle', t0);
          }
          // 运球落地：右手两下 + 胯下变向 + 左手一下
          for (const bt of [0.62 + 0.235, 0.62 + beat + 0.235, 1.74 + 0.31, 2.36 + 0.235]) {
            blip(c, out, 220, 90, 0.09, 0.11 * s, 'sine', bt);
            noise(c, out, 0.05, 0.06 * s, 'bandpass', 1400, 600, 1.0, bt);
          }
          // 指尖转球：两串上扬亮音
          blip(c, out, 520, 1040, 0.22, 0.05 * s, 'triangle', 3.34);
          blip(c, out, 780, 1320, 0.18, 0.04 * s, 'sine', 3.52);
          // 抛球「咻」+ 接球「咚」
          noise(c, out, 0.24, 0.055 * s, 'bandpass', 600, 2200, 1.4, 4.12);
          blip(c, out, 190, 68, 0.16, 0.13 * s, 'sine', 4.6);
          // 铁山靠两下闷响
          blip(c, out, 130, 60, 0.12, 0.13 * s, 'sine', 5.3);
          blip(c, out, 130, 60, 0.12, 0.11 * s, 'sine', 5.49);
          // 举球庆祝和弦
          blip(c, out, 660, 660, 0.14, 0.07 * s, 'triangle', 6.05);
          blip(c, out, 880, 880, 0.16, 0.07 * s, 'triangle', 6.13);
          blip(c, out, 1320, 1320, 0.24, 0.055 * s, 'sine', 6.22);
        }
        break;
    }
  }
}