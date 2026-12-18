// Web Audio 纯合成桌宠轻音效（零音频资源）：脚步 / 急刹 / 落地 / 摸头呼噜 / 戳肚皮 / 抛掷 / 晕眩 / 欢呼，按 X 坐标声像平移。

let ctx: AudioContext | null = null;

function ac(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  try {
    if (!ctx) {
      const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return null;
      ctx = new Ctor();
    }
    if (ctx.state === 'suspended') void ctx.resume();
    return ctx;
  } catch {
    return null;
  }
}

function panner(c: AudioContext, pan: number): StereoPannerNode {
  const p = c.createStereoPanner();
  p.pan.value = Math.max(-1, Math.min(1, pan));
  p.connect(c.destination);
  return p;
}

function noiseBuffer(c: AudioContext, seconds: number): AudioBuffer {
  const len = Math.max(1, Math.floor(c.sampleRate * seconds));
  const buf = c.createBuffer(1, len, c.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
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
  src.buffer = noiseBuffer(c, dur + 0.05);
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
  src.start(t0);
  src.stop(t0 + dur + 0.05);
}

export type PetSound = 'step' | 'run' | 'skid' | 'land' | 'pat' | 'poke' | 'pout' | 'throw' | 'dizzy' | 'snore' | 'cheer' | 'jump';

export class PetAudio {
  muted = false;

  constructor(muted = false) {
    this.muted = muted;
  }

  play(kind: PetSound, pan = 0, strength = 1) {
    if (this.muted) return;
    const c = ac();
    if (!c) return;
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
    }
  }
}