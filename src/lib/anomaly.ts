import type { AnomalyEvent, SnapshotPayload } from '../types';

/** 桌宠「正在告警」时间窗（秒）：死循环嫌疑命中后 20 分钟内保持抖动告警，之后自动恢复 */
export const LOOP_ALERT_WINDOW_S = 1200;

/** 概览异常横幅 / 面板红点的时间窗（秒）：只提示当前会话最近 30 分钟内的死循环嫌疑与工具报错 */
export const RECENT_ALERT_WINDOW_S = 1800;

/**
 * 取「当前会话 + 最近 windowSec 秒内」的异常事件。
 * snapshot.anomalies 来自 SQLite 的历史记录（跨会话、最多 60 条，没有时间窗），
 * 告警类 UI（桌宠情绪、异常横幅、概览红点）必须按会话与时间过滤，否则旧记录会一直触发提醒。
 */
export function recentSessionAnomalies(
  s: SnapshotPayload | null | undefined,
  windowSec: number,
  pred?: (a: AnomalyEvent) => boolean,
): AnomalyEvent[] {
  if (!s || !s.session) return [];
  const sid = s.session.session;
  const now = Math.max(s.ts, Date.now() / 1000 - 5);
  return s.anomalies.filter(
    (a) =>
      a.session_id === sid &&
      a.ts > 0 &&
      now - a.ts <= windowSec &&
      a.ts <= now + 60 &&
      (!pred || pred(a)),
  );
}