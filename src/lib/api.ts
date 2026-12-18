// 统一 API 层：Tauri 桌面端走 invoke / event；浏览器或 ?demo=1 走同构演示数据。
import type {
  AgentInfo,
  AgentSummary,
  ContextAuditReport,
  ExportResult,
  MdExportOptions,
  ModelCostComparison,
  PricingConfig,
  PricingModel,
  RangeKey,
  SearchHit,
  SnapshotPayload,
  UserSettings,
  WindowMode,
} from '../types';
import {
  buildDemoSnapshot,
  DEMO_NOW,
  demoAgentDetail,
  demoAudit,
  demoCatalog,
  demoCompare,
  demoExportResult,
  demoPricing,
  demoSearch,
  demoTurnCostAfterPricingChange,
} from './demo';

const hasTauri = (): boolean =>
  typeof window !== 'undefined' && ('__TAURI_INTERNALS__' in window || '__TAURI__' in window) && !new URLSearchParams(window.location.search).has('demo');

export const isTauri = hasTauri();

async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const mod = await import('@tauri-apps/api/core');
  return mod.invoke<T>(cmd, args);
}

// ---------------------------------------------------------------------------
// 演示模式内部状态
// ---------------------------------------------------------------------------
let demoSnap: SnapshotPayload | null = null;

function demoTheme(): string {
  try {
    const u = new URLSearchParams(window.location.search).get('theme');
    if (u === 'warm' || u === 'porcelain' || u === 'obsidian') return u;
    return window.localStorage.getItem('dounai-demo-theme') || 'warm';
  } catch {
    return 'warm';
  }
}

function getDemo(): SnapshotPayload {
  if (!demoSnap) demoSnap = buildDemoSnapshot(demoTheme());
  return demoSnap;
}

/** 演示模式下本地重算预算相关字段（修改设置后保持 UI 自洽） */
function refreshDemoDerived(s: SnapshotPayload) {
  const c = s.cost;
  const st = s.settings;
  c.daily_budget = st.daily_budget;
  c.monthly_budget = st.monthly_budget;
  c.budget_pct = st.daily_budget > 0 ? (c.today_cny / st.daily_budget) * 100 : null;
  c.remaining_cny = st.daily_budget > 0 ? Math.max(0, st.daily_budget - c.today_cny) : 0;
  c.billing_mode = st.billing_mode;
  s.context_window = s.context_window ?? null;
}

// ---------------------------------------------------------------------------
// 对外 API
// ---------------------------------------------------------------------------

export async function getSnapshot(opts?: { force?: boolean; chatTitle?: string | null }): Promise<SnapshotPayload> {
  if (isTauri) {
    return invoke<SnapshotPayload>('get_snapshot', { opts: opts ?? null });
  }
  return getDemo();
}

export async function refreshSnapshot(): Promise<SnapshotPayload> {
  if (isTauri) {
    return invoke<SnapshotPayload>('refresh_snapshot', { chatTitle: null });
  }
  const s = getDemo();
  s.generated_at = new Date().toLocaleString('zh-CN', { hour12: false }).replace(/\//g, '-');
  s.ts = Math.floor(Date.now() / 1000);
  return s;
}

export async function getAgentDetail(sessionId: string, agentId?: string): Promise<AgentInfo | null> {
  if (isTauri) {
    return invoke<AgentInfo | null>('get_agent_detail', { sessionId, agentId: agentId ?? null });
  }
  const s = getDemo();
  if (sessionId === 'cal-261217-ht4041' || s.sessions.some((x) => x.session === sessionId)) {
    const info = demoAgentDetail();
    info.session = sessionId;
    info.role_hint = s.sessions.find((x) => x.session === sessionId)?.title ?? info.role_hint;
    return info;
  }
  return null;
}

export async function searchHistory(query: string, sessionId?: string, limit = 30): Promise<SearchHit[]> {
  if (isTauri) {
    // 后端无完整索引时先做一次非强制刷新（增量很快），再检索
    try {
      await invoke<SnapshotPayload>('refresh_snapshot', { chatTitle: null });
    } catch {
      /* ignore */
    }
    return invoke<SearchHit[]>('search_history', { query, sessionId: sessionId ?? null, limit });
  }
  return demoSearch(query, sessionId, limit);
}

export async function getSubagents(sessionId: string): Promise<AgentSummary[]> {
  if (isTauri) {
    return invoke<AgentSummary[]>('get_subagents', { sessionId });
  }
  const s = getDemo();
  return s.active_agents.filter((a) => a.session_id === sessionId || sessionId === 'cal-261217-ht4041');
}

export async function getContextAudit(sessionId: string): Promise<ContextAuditReport | null> {
  if (isTauri) {
    return invoke<ContextAuditReport | null>('get_context_audit', { sessionId });
  }
  const s = getDemo();
  if (sessionId === s.session?.session) return demoAudit();
  const sess = s.sessions.find((x) => x.session === sessionId);
  if (!sess) return null;
  return {
    session_id: sessionId,
    agent_id: sess.agent,
    total_tokens: Math.round((sess.context_pct ?? 8) * 3000),
    context_pct: sess.context_pct,
    suspects: demoAudit().suspects.slice(0, 3).map((x) => ({ ...x, tokens: Math.round(x.tokens * 0.3), pct: Math.round(x.pct * 10) / 10 })),
    suggestions: ['当前上下文占用处于健康区间（< 75%）。', '工具输出占比较高，可考虑只保留关键 diff 摘要。'],
    loops: 0,
    errors: 0,
    compacts: 0,
  };
}

export async function simulateModelCosts(range: RangeKey): Promise<ModelCostComparison[]> {
  if (isTauri) {
    return invoke<ModelCostComparison[]>('simulate_model_costs', { range });
  }
  return demoCompare(demoCatalog());
}

export async function exportSessionMarkdown(sessionId: string, opts: MdExportOptions): Promise<ExportResult> {
  if (isTauri) {
    return invoke<ExportResult>('export_session_markdown', { sessionId, opts });
  }
  const s = getDemo();
  const sess = s.sessions.find((x) => x.session === sessionId);
  const bytes = 8240 + (sess?.turns ?? 10) * 420;
  return demoExportResult('md', `session_${sessionId}_${Date.now()}.md`, bytes);
}

export async function saveSettings(patch: Record<string, unknown>): Promise<UserSettings> {
  if (isTauri) {
    return invoke<UserSettings>('save_settings', { patch });
  }
  const s = getDemo();
  Object.assign(s.settings, patch);
  if (patch.estimate_cache_hit !== undefined || patch.cache_hit_rate !== undefined) {
    // 缓存估算比例变化：重算演示轮次的缓存与费用
    const ratio = s.settings.estimate_cache_hit ? s.settings.cache_hit_rate : 0;
    s.turns = s.turns.map((t) => {
      const cacheIn = Math.round(t.in_tok * ratio);
      return { ...t, cache_in_tok: cacheIn, cache_hit_pct: Math.round(ratio * 100) };
    });
  }
  if (typeof patch.theme === 'string') {
    try {
      window.localStorage.setItem('dounai-demo-theme', patch.theme);
    } catch {
      /* ignore */
    }
  }
  if (patch.billing_mode !== undefined || patch.billing_multiplier !== undefined) {
    const mult = s.settings.billing_mode === 'free' ? 0 : s.settings.billing_mode === 'custom' ? s.settings.billing_multiplier : s.settings.billing_mode === 'peak' ? 2 : 0.01;
    s.turns = demoTurnCostAfterPricingChange(s.pricing, s.turns, mult);
    s.cost.multiplier = mult;
  }
  refreshDemoDerived(s);
  s.generated_at = `${new Date().toLocaleDateString('zh-CN').replace(/\//g, '-')} ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}`;
  return { ...s.settings };
}

export async function savePricing(models: Record<string, PricingModel>, currency: string, fxRate: number): Promise<PricingConfig> {
  if (isTauri) {
    return invoke<PricingConfig>('save_pricing', { models, currency, fxRate });
  }
  const s = getDemo();
  s.pricing = { ...s.pricing, currency: currency === 'USD' ? 'USD' : 'CNY', fx_rate: fxRate, models };
  s.turns = demoTurnCostAfterPricingChange(s.pricing, s.turns, s.cost.multiplier);
  return { ...s.pricing };
}

export async function exportConfigBundle(): Promise<ExportResult> {
  if (isTauri) {
    return invoke<ExportResult>('export_config_bundle');
  }
  const s = getDemo();
  const content = JSON.stringify({ kind: 'dounai-config-bundle', version: 2, exported_at: new Date().toISOString(), settings: s.settings, pricing: s.pricing }, null, 2);
  return demoExportResult('bundle', `dounai_config_bundle_${Date.now()}.json`, content.length, content);
}

export async function importConfigBundle(pathOrJson: string): Promise<string> {
  if (isTauri) {
    return invoke<string>('import_config_bundle', { pathOrJson });
  }
  const s = getDemo();
  try {
    const v = JSON.parse(pathOrJson);
    if (v.kind !== 'dounai-config-bundle') return Promise.reject(new Error('不是 dounai 配置备份文件（缺少 kind=dounai-config-bundle）'));
    if (v.settings) Object.assign(s.settings, v.settings);
    if (v.pricing) s.pricing = v.pricing;
    refreshDemoDerived(s);
    return `将恢复设置（主题 ${s.settings.theme}）与 ${Object.keys(s.pricing.models).length} 条模型价目`;
  } catch (e) {
    return Promise.reject(e instanceof Error ? e : new Error(String(e)));
  }
}

export async function exportReport(format: 'csv' | 'json', range: RangeKey): Promise<ExportResult> {
  if (isTauri) {
    return invoke<ExportResult>('export_report', { format, range });
  }
  return demoExportResult(format, `dounai_report_${range}_${Date.now()}.${format}`, 12480);
}

export async function setWindowMode(mode: WindowMode): Promise<void> {
  if (isTauri) {
    try {
      await invoke<void>('set_window_mode', { mode });
    } catch (e) {
      console.warn('set_window_mode failed', e);
    }
  } else {
    // 浏览器演示：面板里点"宽屏分析"可整页预览 Dashboard
    if (mode === 'dashboard') window.location.hash = '#/dashboard';
    else if (mode === 'pet' || mode === 'pet_corner' || mode === 'pill' || mode === 'dock') window.location.hash = `#/${mode === 'pet_corner' ? 'pet' : mode}`;
    else if (mode === 'panel' && window.location.hash !== '#/panel' && window.location.hash !== '') window.location.hash = '#/panel';
  }
}

export async function setAlwaysOnTop(on: boolean): Promise<void> {
  if (isTauri) {
    try {
      await invoke<void>('set_always_on_top', { on });
    } catch (e) {
      console.warn('set_always_on_top failed', e);
    }
  }
}

/** 订阅后端推送 `dounai://snapshot`，返回取消订阅函数 */
export async function subscribeSnapshot(cb: (snap: SnapshotPayload) => void): Promise<() => void> {
  if (!isTauri) return () => {};
  try {
    const mod = await import('@tauri-apps/api/event');
    const un = await mod.listen<SnapshotPayload>('dounai://snapshot', (e) => cb(e.payload));
    return un;
  } catch (e) {
    console.warn('subscribe snapshot failed', e);
    return () => {};
  }
}

export { demoPricing, demoCatalog, DEMO_NOW };