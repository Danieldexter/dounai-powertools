import { LayoutGrid, ListTree, ChartColumn, Settings, LoaderCircle, RefreshCw, CircleAlert } from 'lucide-react';
import type { PanelTab } from '../types';
import { usePowertoolsStore } from '../store/usePowertoolsStore';
import { isTauri, setWindowMode } from '../lib/api';
import { RECENT_ALERT_WINDOW_S, recentSessionAnomalies } from '../lib/anomaly';
import { SpineHeader } from '../components/SpineHeader';
import { OverviewTab } from '../components/OverviewTab';
import { TurnList } from '../components/TurnList';
import { TrendCharts } from '../components/TrendCharts';
import { SettingsSearch } from '../components/SettingsSearch';
import { ToastHost } from '../components/common';

const TABS: { key: PanelTab; label: string; icon: typeof LayoutGrid }[] = [
  { key: 'overview', label: '概览', icon: LayoutGrid },
  { key: 'turns', label: '明细', icon: ListTree },
  { key: 'trends', label: '趋势', icon: ChartColumn },
  { key: 'settings', label: '设置', icon: Settings },
];

function Shell({ children }: { children: React.ReactNode }) {
  if (isTauri) {
    return (
      <div className="glass-shell" style={{ width: '100vw', height: '100vh', display: 'flex', flexDirection: 'column', borderRadius: 22 }}>
        {children}
      </div>
    );
  }
  return (
    <div className="stage" style={{ width: '100vw', height: '100vh', padding: 14, boxSizing: 'border-box' }}>
      <div className="glass-shell" style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column' }}>
        {children}
      </div>
    </div>
  );
}

/** 主面板窗口 420×640：脊梁头 + 4 Tab（概览 / 明细 / 趋势 / 设置） */
export function PanelWindow() {
  const snapshot = usePowertoolsStore((s) => s.snapshot);
  const error = usePowertoolsStore((s) => s.error);
  const tab = usePowertoolsStore((s) => s.tab);
  const setTab = usePowertoolsStore((s) => s.setTab);
  const refresh = usePowertoolsStore((s) => s.refresh);

  if (!snapshot) {
    return (
      <Shell>
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 10, padding: 24, textAlign: 'center' }}>
          {error ? (
            <>
              <CircleAlert size={22} className="t-coral" />
              <div style={{ fontWeight: 600 }}>读取失败</div>
              <div className="tiny t-muted" style={{ maxWidth: 260, lineHeight: 1.5 }}>
                {error}
              </div>
              <button type="button" className="btn btn-primary" style={{ height: 28, fontSize: '0.8rem' }} onClick={() => void refresh()}>
                <RefreshCw size={12} /> 重试
              </button>
            </>
          ) : (
            <>
              <LoaderCircle size={22} className="spin-slow t-accent" />
              <div className="tiny t-muted">正在读取本机豆包工作会话…</div>
            </>
          )}
        </div>
      </Shell>
    );
  }

  // 与概览横幅同一口径：仅当前会话、最近 30 分钟内的死循环嫌疑 / 工具报错才在「概览」Tab 上亮红点
  const alerts = recentSessionAnomalies(snapshot, RECENT_ALERT_WINDOW_S, (a) => a.kind === 'loop_suspect' || a.kind === 'tool_error').length;

  return (
    <Shell>
      <SpineHeader
        snapshot={snapshot}
        onDashboard={() => void setWindowMode('dashboard')}
        onCollapse={() => void setWindowMode((snapshot.settings.collapsed_form as 'pet' | 'pill' | 'dock') || 'pet')}
      />

      {/* Tab 导航 */}
      <nav
        style={{
          display: 'flex',
          gap: 2,
          margin: '0 12px 9px',
          padding: 3,
          borderRadius: 13,
          background: 'rgb(var(--ink-rgb) / 0.05)',
          border: '1px solid rgb(var(--ink-rgb) / 0.045)',
          flex: 'none',
        }}
        role="tablist"
      >
        {TABS.map((t) => {
          const Icon = t.icon;
          const active = tab === t.key;
          return (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setTab(t.key)}
              style={{
                flex: 1,
                height: 30,
                border: 'none',
                cursor: 'pointer',
                borderRadius: 10,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 5,
                fontSize: '0.82rem',
                fontWeight: active ? 700 : 500,
                color: active ? 'rgb(var(--ink-rgb))' : 'rgb(var(--secondary-rgb))',
                background: active ? 'rgb(var(--card-rgb) / 0.92)' : 'transparent',
                boxShadow: active ? 'inset 0 1px 0 rgb(255 255 255 / var(--card-sheen)), 0 1px 3px rgb(var(--shadow-rgb) / 0.12)' : 'none',
                transition: 'background .15s, color .15s',
                position: 'relative',
              }}
            >
              <Icon size={13.5} style={{ color: active ? 'rgb(var(--accent-rgb))' : 'inherit' }} />
              {t.label}
              {t.key === 'overview' && alerts > 0 && (
                <span style={{ width: 5, height: 5, borderRadius: 3, background: 'rgb(var(--coral-rgb))', marginLeft: -1, boxShadow: '0 0 0 2px rgb(var(--coral-rgb) / 0.18)' }} />
              )}
            </button>
          );
        })}
      </nav>

      {/* 内容区 */}
      <div className="scroll-y" style={{ flex: 1, minHeight: 0, padding: '0 12px 14px' }}>
        {tab === 'overview' && <OverviewTab snapshot={snapshot} />}
        {tab === 'turns' && <TurnList snapshot={snapshot} />}
        {tab === 'trends' && <TrendCharts snapshot={snapshot} />}
        {tab === 'settings' && <SettingsSearch snapshot={snapshot} />}
      </div>
      <ToastHost />
    </Shell>
  );
}