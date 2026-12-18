import { create } from 'zustand';
import * as api from '../lib/api';
import type {
  ExportResult,
  MdExportOptions,
  PanelTab,
  PricingModel,
  RangeKey,
  SearchHit,
  SnapshotPayload,
  Toast,
} from '../types';

export type DashView = 'overview' | 'sessions' | 'projects' | 'search' | 'anomalies' | 'trends' | 'settings';
export type TurnFilter = 'all' | 'anomaly' | 'loop' | 'compress';

let toastSeq = 1;
/** 设置保存序号：连续快速点击时只采用最后一次请求的回包，避免旧快照覆盖新状态 */
let settingsSeq = 0;

interface PowertoolsState {
  snapshot: SnapshotPayload | null;
  loading: boolean;
  error: string | null;
  ready: boolean;

  // 面板 UI
  tab: PanelTab;
  expandedTurns: number[]; // 保持展开的轮次（Set<seq> 语义，推流不收起）
  turnFilter: TurnFilter;
  searchQuery: string;
  searchScope: 'session' | 'global';
  searchResults: SearchHit[] | null;
  searching: boolean;
  auditOpen: boolean;
  quotaOpen: boolean;

  // 看板 UI
  dashView: DashView;
  dashSession: string | null;

  toasts: Toast[];

  init: () => Promise<void>;
  applySnapshot: (s: SnapshotPayload) => void;
  refresh: () => Promise<void>;
  setTab: (t: PanelTab) => void;
  toggleTurn: (seq: number) => void;
  setTurnFilter: (f: TurnFilter) => void;
  setSearchQuery: (q: string) => void;
  setSearchScope: (s: 'session' | 'global') => void;
  runSearch: () => Promise<void>;
  clearSearch: () => void;
  setAuditOpen: (v: boolean) => void;
  setQuotaOpen: (v: boolean) => void;
  setDashView: (v: DashView) => void;
  setDashSession: (s: string | null) => void;

  updateSettings: (patch: Record<string, unknown>) => Promise<void>;
  savePricing: (models: Record<string, PricingModel>, currency: string, fxRate: number) => Promise<void>;
  exportMd: (sessionId: string, opts: MdExportOptions) => Promise<void>;
  exportBundle: () => Promise<void>;
  importBundle: (raw: string) => Promise<void>;
  exportReport: (format: 'csv' | 'json', range: RangeKey) => Promise<void>;
  toast: (kind: Toast['kind'], text: string) => void;
  dismissToast: (id: number) => void;
}

function applyRootAttrs(s: SnapshotPayload) {
  const root = document.documentElement;
  const theme = s.settings.theme === 'porcelain' || s.settings.theme === 'obsidian' ? s.settings.theme : 'warm';
  root.dataset.theme = theme;
  root.dataset.density = s.settings.density === 'compact' ? 'compact' : 'comfortable';
  root.dataset.solid = s.settings.acrylic ? 'false' : 'true';
  const scale = [90, 100, 115, 130].includes(Number(s.settings.ui_scale)) ? Number(s.settings.ui_scale) : 115;
  root.style.setProperty('--ui-scale', String(scale / 100));
  root.style.colorScheme = theme === 'obsidian' ? 'dark' : 'light';
}

export function activeSessionIdOf(s: SnapshotPayload | null): string | null {
  if (!s) return null;
  return s.session?.session ?? s.active.session ?? s.sessions[0]?.session ?? null;
}

export function dashboardSessionIdOf(state: Pick<PowertoolsState, 'snapshot' | 'dashSession'>): string | null {
  const s = state.snapshot;
  if (!s) return null;
  if (state.dashSession && s.sessions.some((x) => x.session === state.dashSession)) return state.dashSession;
  return activeSessionIdOf(s);
}

export const usePowertoolsStore = create<PowertoolsState>((set, get) => ({
  snapshot: null,
  loading: true,
  error: null,
  ready: false,

  tab: 'overview',
  expandedTurns: [],
  turnFilter: 'all',
  searchQuery: '',
  searchScope: 'session',
  searchResults: null,
  searching: false,
  auditOpen: false,
  quotaOpen: false,

  dashView: 'overview',
  dashSession: null,

  toasts: [],

  init: async () => {
    set({ loading: true, error: null });
    try {
      const snap = await api.getSnapshot({ force: true });
      get().applySnapshot(snap);
      set({ loading: false, ready: true });
      await api.subscribeSnapshot((s) => get().applySnapshot(s));
    } catch (e) {
      console.error('init failed', e);
      set({ loading: false, ready: true, error: e instanceof Error ? e.message : String(e) });
    }
  },

  applySnapshot: (s) => {
    applyRootAttrs(s);
    set({ snapshot: s, error: null });
  },

  refresh: async () => {
    try {
      const snap = await api.refreshSnapshot();
      get().applySnapshot(snap);
    } catch (e) {
      get().toast('error', '刷新失败：' + (e instanceof Error ? e.message : String(e)));
    }
  },

  setTab: (t) => set({ tab: t, auditOpen: false }),
  toggleTurn: (seq) => {
    const cur = get().expandedTurns;
    set({ expandedTurns: cur.includes(seq) ? cur.filter((x) => x !== seq) : [...cur, seq] });
  },
  setTurnFilter: (f) => set({ turnFilter: f }),
  setSearchQuery: (q) => {
    set({ searchQuery: q });
    if (!q.trim()) set({ searchResults: null, searching: false });
  },
  setSearchScope: (scope) => {
    set({ searchScope: scope, searchResults: null });
    if (get().searchQuery.trim()) void get().runSearch();
  },
  runSearch: async () => {
    const { searchQuery, searchScope, snapshot, turnFilter: _tf } = get();
    const q = searchQuery.trim();
    if (!q) {
      set({ searchResults: null });
      return;
    }
    set({ searching: true });
    try {
      const sid = searchScope === 'session' ? activeSessionIdOf(snapshot) ?? undefined : undefined;
      const hits = await api.searchHistory(q, sid, 30);
      set({ searchResults: hits, searching: false });
    } catch (e) {
      set({ searching: false, searchResults: [] });
      get().toast('error', '搜索失败：' + (e instanceof Error ? e.message : String(e)));
    }
  },
  clearSearch: () => set({ searchQuery: '', searchResults: null, searching: false }),
  setAuditOpen: (v) => set({ auditOpen: v }),
  setQuotaOpen: (v) => set({ quotaOpen: v }),
  setDashView: (v) => set({ dashView: v }),
  setDashSession: (s) => set({ dashSession: s }),

  updateSettings: async (patch) => {
    const seq = ++settingsSeq;
    try {
      const settings = await api.saveSettings(patch);
      if (patch.always_on_top !== undefined) {
        await api.setAlwaysOnTop(Boolean(patch.always_on_top));
      }
      if (seq !== settingsSeq) return;
      const snap = get().snapshot;
      if (snap) get().applySnapshot({ ...snap, settings });
      // 拉取最新快照（预算/计费联动字段由后端重算）
      try {
        const fresh = await api.getSnapshot();
        if (seq === settingsSeq) get().applySnapshot(fresh);
      } catch {
        /* ignore */
      }
    } catch (e) {
      if (seq === settingsSeq) get().toast('error', '保存设置失败：' + (e instanceof Error ? e.message : String(e)));
    }
  },

  savePricing: async (models, currency, fxRate) => {
    try {
      const pricing = await api.savePricing(models, currency, fxRate);
      const snap = get().snapshot;
      if (snap) get().applySnapshot({ ...snap, pricing });
      try {
        const fresh = await api.refreshSnapshot();
        get().applySnapshot(fresh);
      } catch {
        /* ignore */
      }
      get().toast('success', '价目已保存并重新计算');
    } catch (e) {
      get().toast('error', '保存价目失败：' + (e instanceof Error ? e.message : String(e)));
    }
  },

  exportMd: async (sessionId, opts) => {
    try {
      const res: ExportResult = await api.exportSessionMarkdown(sessionId, opts);
      if (res.ok) get().toast('success', `${res.summary}${res.path ? ' · ' + res.path : ''}`);
      else get().toast('error', res.summary || '导出失败');
    } catch (e) {
      get().toast('error', '导出失败：' + (e instanceof Error ? e.message : String(e)));
    }
  },

  exportBundle: async () => {
    try {
      const res = await api.exportConfigBundle();
      if (res.ok) get().toast('success', `${res.summary}${res.path ? ' · ' + res.path : ''}`);
      else get().toast('error', res.summary || '备份失败');
    } catch (e) {
      get().toast('error', '备份失败：' + (e instanceof Error ? e.message : String(e)));
    }
  },

  importBundle: async (raw) => {
    try {
      const summary = await api.importConfigBundle(raw);
      get().toast('success', summary);
      try {
        const fresh = await api.getSnapshot();
        get().applySnapshot(fresh);
      } catch {
        /* ignore */
      }
    } catch (e) {
      get().toast('error', '导入失败：' + (e instanceof Error ? e.message : String(e)));
    }
  },

  exportReport: async (format, range) => {
    try {
      const res = await api.exportReport(format, range);
      if (res.ok) get().toast('success', `${res.summary}${res.path ? ' · ' + res.path : ''}`);
      else get().toast('error', res.summary || '导出失败');
    } catch (e) {
      get().toast('error', '导出失败：' + (e instanceof Error ? e.message : String(e)));
    }
  },

  toast: (kind, text) => {
    const id = toastSeq++;
    set({ toasts: [...get().toasts, { id, kind, text }] });
    window.setTimeout(() => get().dismissToast(id), 4200);
  },
  dismissToast: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),
}));