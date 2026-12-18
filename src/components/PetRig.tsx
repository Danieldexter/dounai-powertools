import { useEffect, useId, useMemo, useState } from 'react';
import type { CSSProperties } from 'react';
import { buildPetSvg, type PetEyes, type PetMood } from '../lib/pet';
import type { SnapshotPayload } from '../types';

export function PetRig({
  scopeId,
  mood = 'neutral',
  eyes = 'open',
  className = '',
  style,
}: {
  scopeId: string;
  mood?: PetMood;
  eyes?: PetEyes;
  className?: string;
  style?: CSSProperties;
}) {
  const html = useMemo(() => buildPetSvg(scopeId), [scopeId]);
  useEffect(() => {
    const el = document.getElementById(scopeId);
    if (el) {
      el.setAttribute('data-mood', mood);
      el.setAttribute('data-eyes', eyes);
    }
  }, [scopeId, mood, eyes]);
  return <div className={'pet-host ' + className} style={style} aria-hidden="true" dangerouslySetInnerHTML={{ __html: html }} />;
}

/** 30×30（可缩放）玻璃圆章：裁剪 pet_rig（viewBox 106 34 310 464）头部区域映射当前情绪 */
export function PetAvatar({ mood = 'neutral', eyes = 'open', size = 30 }: { mood?: PetMood; eyes?: PetEyes; size?: number }) {
  const rawId = useId();
  const scopeId = 'petMini' + rawId.replace(/[^a-zA-Z0-9]/g, '');
  // 头部（含头发）在 512 坐标系里约 256 单位宽、中心 (256,176)，让圆章里露出整颗脑袋
  const scale = (size * 0.98) / 256;
  const hostStyle: CSSProperties = {
    position: 'absolute',
    width: 310 * scale,
    height: 464 * scale,
    left: size / 2 - (256 - 106) * scale,
    top: size / 2 - (176 - 34) * scale,
    pointerEvents: 'none',
  };
  return (
    <div
      className="mini-pet"
      style={{ width: size, height: size, borderRadius: '50%', position: 'relative', overflow: 'hidden', flex: 'none' }}
      aria-hidden="true"
    >
      <PetRig scopeId={scopeId} mood={mood} eyes={eyes} style={hostStyle} />
    </div>
  );
}

export interface PetState {
  mood: PetMood;
  /** 告警文本（触发发抖 / 脉冲） */
  alert: string | null;
  shaking: boolean;
  title: string;
}

/** 根据快照推导桌宠情绪：sleep / think / focus / warn / alert / happy / neutral */
export function derivePetState(s: SnapshotPayload | null): PetState {
  if (!s || !s.session) {
    return { mood: 'sleep', alert: null, shaking: false, title: '休息中 · 等待豆包工作新会话' };
  }
  const now = Math.max(s.ts, Date.now() / 1000 - 5);
  const recent = (ts: number, win: number) => ts > 0 && now - ts <= win && ts <= now + 60;
  const loop = s.anomalies.find((a) => a.kind === 'loop_suspect' && recent(a.ts, 1200));
  if (loop) {
    return { mood: 'alert', alert: loop.summary, shaking: true, title: '检测到疑似死循环，正在告警' };
  }
  const warn = s.anomalies.find((a) => a.severity === 'warn' && recent(a.ts, 600));
  if (warn) {
    return { mood: 'warn', alert: warn.summary, shaking: false, title: '最近有工具报错 / 压缩回落' };
  }
  // 本地意图检测：用户夸/谢/打招呼 → 开心，骂/批评 → 害羞脸红，提问 → 思考（约 4.5s 后回工作状态）
  const pi = s.pet_intent;
  if (pi && recent(pi.ts, 4.5)) {
    if (pi.kind === 'scold') {
      return { mood: 'shy', alert: null, shaking: false, title: '被批评了，有点不好意思…' };
    }
    if (pi.kind === 'praise' || pi.kind === 'thanks' || pi.kind === 'greet') {
      return { mood: 'happy', alert: null, shaking: false, title: '被你夸到啦，好开心！' };
    }
    if (pi.kind === 'question') {
      return { mood: 'think', alert: null, shaking: false, title: '在想怎么回答你…' };
    }
  }
  if (s.anomalies.some((a) => a.kind === 'loop_suspect')) {
    // 本会话存在死循环嫌疑（稍早）：保持 warn 提示
    return { mood: 'warn', alert: s.anomalies.find((a) => a.kind === 'loop_suspect')!.summary, shaking: false, title: '本会话存在死循环嫌疑' };
  }
  const activeRunning = s.active_agents.some((a) => a.status === 'running');
  const lastTs = s.session.last_active_ts;
  if (now - lastTs > 900) {
    return { mood: 'sleep', alert: null, shaking: false, title: '会话已静止，打个盹' };
  }
  if (now - lastTs <= 90) {
    return { mood: activeRunning ? 'focus' : 'happy', alert: null, shaking: false, title: '正在全力工作中' };
  }
  if (s.turns.length > 0 && s.turns[s.turns.length - 1].errored) {
    return { mood: 'warn', alert: null, shaking: false, title: '上一轮工具报错，待检查' };
  }
  return { mood: 'think', alert: null, shaking: false, title: '思考中 · 等待新的轮次' };
}

/** 桌宠呼吸眨眼状态机 */
export function useBlink(active = true): PetEyes {
  const [eyes, setEyes] = useState<PetEyes>('open');
  useEffect(() => {
    if (!active) {
      setEyes('open');
      return;
    }
    let cancelled = false;
    let timer = 0;
    const schedule = () => {
      const delay = 2400 + Math.random() * 3600;
      timer = window.setTimeout(() => {
        if (cancelled) return;
        setEyes('half');
        window.setTimeout(() => {
          if (cancelled) return;
          setEyes('closed');
          window.setTimeout(() => {
            if (cancelled) return;
            setEyes('open');
            schedule();
          }, 110);
        }, 90);
      }, delay);
    };
    schedule();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [active]);
  return eyes;
}