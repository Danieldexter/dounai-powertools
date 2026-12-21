import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bot,
  ChartColumn,
  CornerDownLeft,
  ExternalLink,
  FolderTree,
  LayoutGrid,
  MessageSquare,
  RefreshCw,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  Swords,
  X,
} from 'lucide-react';
import type { SnapshotPayload } from '../types';
import type { DashView } from '../store/usePowertoolsStore';
import { usePowertoolsStore } from '../store/usePowertoolsStore';
import { isTauri, searchHistory, setWindowMode } from '../lib/api';
import { fmtDateTime, sessionLabel } from '../lib/format';

const NAV_ITEMS: { key: DashView; label: string; icon: typeof LayoutGrid }[] = [
  { key: 'overview', label: '总览', icon: LayoutGrid },
  { key: 'sessions', label: '会话与子智能体', icon: Bot },
  { key: 'projects', label: '项目统计', icon: FolderTree },
  { key: 'search', label: '全文搜索与归档', icon: Search },
  { key: 'anomalies', label: '异常与上下文体检', icon: ShieldCheck },
  { key: 'trends', label: '趋势与比价', icon: ChartColumn },
  { key: 'settings', label: '价目与设置', icon: Settings },
];

interface PaletteItem {
  id: string;
  group: string;
  label: string;
  sub?: string;
  icon: typeof LayoutGrid;
  run: () => void;
}

export function CommandPalette({
  snapshot,
  onClose,
  onOpenBattle,
  onOpenCompare,
}: {
  snapshot: SnapshotPayload;
  onClose: () => void;
  onOpenBattle: () => void;
  onOpenCompare: () => void;
}) {
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<{ session_id: string; snippet: string; ts?: number; agent_id?: string; turn_seq?: number }[]>([]);
  const [searching, setSearching] = useState(false);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const store = usePowertoolsStore;

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) {
      setHits([]);
      setSearching(false);
      return;
    }
    let alive = true;
    setSearching(true);
    const timer = window.setTimeout(() => {
      searchHistory(term, undefined, 8)
        .then((r) => {
          if (alive) setHits(r.map((h) => ({ session_id: h.session_id, snippet: h.snippet, agent_id: h.agent_id, turn_seq: h.turn_seq })));
        })
        .catch(() => {
          if (alive) setHits([]);
        })
        .finally(() => {
          if (alive) setSearching(false);
        });
    }, 180);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [q]);

  const items = useMemo<PaletteItem[]>(() => {
    const term = q.trim().toLowerCase();
    const match = (text: string) => !term || text.toLowerCase().includes(term);
    const out: PaletteItem[] = [];
    const push = (it: PaletteItem) => {
      if (match(it.label) || (it.sub && match(it.sub))) out.push(it);
    };

    for (const n of NAV_ITEMS) {
      push({
        id: `nav-${n.key}`,
        group: '跳转',
        label: `前往 · ${n.label}`,
        icon: n.icon,
        run: () => store.getState().setDashView(n.key),
      });
    }
    push({
      id: 'act-battle',
      group: '快捷操作',
      label: '打开今日豆包工作战报卡',
      sub: '一键生成 / 复制暖瓷毛玻璃战报卡',
      icon: Sparkles,
      run: () => {
        onClose();
        onOpenBattle();
      },
    });
    push({
      id: 'act-compare',
      group: '快捷操作',
      label: '双会话对比',
      sub: '并排比较两个会话的成本 / 上下文 / 工具',
      icon: Swords,
      run: () => {
        onClose();
        onOpenCompare();
      },
    });
    push({
      id: 'act-refresh',
      group: '快捷操作',
      label: '刷新快照',
      sub: '重新读取本机会话轨迹',
      icon: RefreshCw,
      run: () => void store.getState().refresh(),
    });
    push({
      id: 'act-panel',
      group: '快捷操作',
      label: '打开悬浮面板',
      sub: '480×740 桌面常驻小面板',
      icon: ExternalLink,
      run: () => void setWindowMode('panel'),
    });
    if (isTauri) {
      push({
        id: 'act-pet',
        group: '快捷操作',
        label: '切到全屏桌宠舞台',
        sub: '3D 豆奶全屏舞台模式',
        icon: Sparkles,
        run: () => void setWindowMode('pet'),
      });
      push({
        id: 'act-pet-corner',
        group: '快捷操作',
        label: '切到桌宠角落小窗',
        sub: '经典角落桌宠形态',
        icon: Bot,
        run: () => void setWindowMode('pet_corner'),
      });
      push({
        id: 'act-pill',
        group: '快捷操作',
        label: '切到胶囊形态',
        sub: '桌面胶囊悬浮窗',
        icon: ExternalLink,
        run: () => void setWindowMode('pill'),
      });
      push({
        id: 'act-dock',
        group: '快捷操作',
        label: '切到边缘光刃',
        sub: '贴边极简光刃形态',
        icon: ExternalLink,
        run: () => void setWindowMode('dock'),
      });
    }
    // 设置快捷项（无需先跳进设置页）
    const set = snapshot.settings;
    const themeOrder = ['warm', 'porcelain', 'obsidian'];
    const themeLabel: Record<string, string> = { warm: '暖瓷奶雾', porcelain: '冰瓷浅雾', obsidian: '暗曜磨砂' };
    const nextTheme = themeOrder[(themeOrder.indexOf(set.theme) + 1) % themeOrder.length];
    push({
      id: 'set-theme',
      group: '设置快捷',
      label: `切换主题 → ${themeLabel[nextTheme]}`,
      sub: `当前：${themeLabel[set.theme] || set.theme}`,
      icon: Settings,
      run: () => void store.getState().updateSettings({ theme: nextTheme }),
    });
    push({
      id: 'set-pet-roam',
      group: '设置快捷',
      label: `角落桌宠自动漫步：${set.pet_roam ? '关闭' : '开启'}`,
      sub: `当前${set.pet_roam ? '已开启' : '已关闭'} · 仅角落小窗生效`,
      icon: Bot,
      run: () => void store.getState().updateSettings({ pet_roam: !set.pet_roam }),
    });
    push({
      id: 'set-pet-muted',
      group: '设置快捷',
      label: `桌宠静音：${set.pet_muted ? '关闭静音' : '开启静音'}`,
      sub: `当前${set.pet_muted ? '已静音' : '音效开启'}`,
      icon: Settings,
      run: () => void store.getState().updateSettings({ pet_muted: !set.pet_muted }),
    });
    push({
      id: 'set-pet-through',
      group: '设置快捷',
      label: `桌宠点击穿透：${set.pet_click_through ? '关闭' : '开启'}`,
      sub: `当前${set.pet_click_through ? '已开启' : '已关闭'} · 也可用托盘或 Alt+Shift+W`,
      icon: Settings,
      run: () => void store.getState().updateSettings({ pet_click_through: !set.pet_click_through }),
    });
    push({
      id: 'set-quota',
      group: '设置快捷',
      label: '打开套餐额度 / 预算设置',
      sub: `当前套餐 ${set.plan_quota_points || 0} 点 · 日预算 ¥${set.daily_budget || 0}`,
      icon: Settings,
      run: () => store.getState().setDashView('settings'),
    });

    // 会话跳转（按最近活跃已排序）
    for (const s of snapshot.sessions.slice(0, 6)) {
      const title = sessionLabel(s);
      if (!match(title) && !match(s.session)) continue;
      out.push({
        id: `sess-${s.session}`,
        group: '会话',
        label: title,
        sub: `${s.session} · ${s.turns} 轮 · ${s.last_active}`,
        icon: Bot,
        run: () => {
          store.getState().setDashSession(s.session);
          store.getState().setDashView('overview');
        },
      });
    }

    // 历史消息全文搜索
    for (const h of hits) {
      const clean = h.snippet.replace(/[\u0001\u0002]/g, '').replace(/\s+/g, ' ').trim();
      const sess = snapshot.sessions.find((s) => s.session === h.session_id);
      out.push({
        id: `hit-${h.session_id}-${h.agent_id || ''}-${h.turn_seq ?? 0}-${clean.slice(0, 24)}`,
        group: `历史消息搜索${searching ? ' · 检索中…' : ''}`,
        label: clean || '(空片段)',
        sub: `${sess ? sessionLabel(sess) : h.session_id} · 第 ${h.turn_seq ?? '?'} 轮`,
        icon: MessageSquare,
        run: () => {
          store.getState().setDashSession(h.session_id);
          store.getState().setSearchQuery(q.trim());
          store.getState().setSearchScope('global');
          store.getState().setDashView('search');
          void store.getState().runSearch();
        },
      });
    }
    return out;
  }, [q, hits, searching, snapshot.sessions, snapshot.settings, onClose, onOpenBattle, onOpenCompare, store]);

  const firstIndexOf = (group: string) => items.findIndex((it) => it.group === group);

  useEffect(() => {
    setActive(0);
  }, [q, hits.length]);

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-idx="${active}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const runAt = (idx: number) => {
    const it = items[idx];
    if (!it) return;
    it.run();
    onClose();
  };

  const shownGroups: string[] = [];
  for (const it of items) if (!shownGroups.includes(it.group)) shownGroups.push(it.group);

  return (
    <div
      className="chart-modal"
      role="dialog"
      aria-modal="true"
      aria-label="命令面板"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="glass-card"
        style={{ width: 'min(720px, 92vw)', maxHeight: '72vh', display: 'flex', flexDirection: 'column', overflow: 'hidden', padding: 0 }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            onClose();
          } else if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActive((a) => (items.length ? (a + 1) % items.length : 0));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActive((a) => (items.length ? (a - 1 + items.length) % items.length : 0));
          } else if (e.key === 'Enter') {
            e.preventDefault();
            runAt(active);
          }
        }}
      >
        <div className="row gap-8" style={{ padding: '12px 14px', borderBottom: '1px solid rgb(var(--ink-rgb) / 0.08)' }}>
          <Search size={16} className="t-accent" style={{ flex: 'none' }} />
          <input
            ref={inputRef}
            className="input"
            style={{ flex: 1, height: 34, fontSize: '0.95rem', background: 'transparent', border: 'none', outline: 'none', padding: 0 }}
            placeholder="搜索会话、历史消息、设置与操作…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            aria-label="命令面板搜索"
          />
          <span className="chip" style={{ height: 20, fontSize: '0.76rem', flex: 'none' }}>Ctrl K</span>
          <button type="button" className="icon-btn" style={{ width: 28, height: 28, flex: 'none' }} onClick={onClose} title="关闭（Esc）" aria-label="关闭命令面板">
            <X size={14} />
          </button>
        </div>
        <div ref={listRef} className="scroll-y" style={{ padding: '6px 8px 10px', flex: 1, minHeight: 0 }}>
          {items.length === 0 ? (
            <div className="tiny t-muted" style={{ padding: '26px 12px', textAlign: 'center' }}>
              {searching ? '正在检索历史消息…' : `没有找到与「${q.trim()}」相关的命令或结果`}
            </div>
          ) : (
            shownGroups.map((g) => {
              const start = firstIndexOf(g);
              const groupItems = items.filter((it) => it.group === g);
              return (
                <div key={g} style={{ marginTop: 4 }}>
                  <div className="tiny t-muted" style={{ padding: '6px 8px 4px', fontWeight: 700, letterSpacing: '.03em' }}>
                    {g}
                    {g === '历史消息搜索' && searching ? ' · 检索中…' : ''}
                  </div>
                  {groupItems.map((it, j) => {
                    const idx = start + j;
                    const Icon = it.icon;
                    const isActive = idx === active;
                    return (
                      <button
                        key={it.id}
                        type="button"
                        data-idx={idx}
                        className="row gap-8"
                        style={{
                          width: '100%',
                          textAlign: 'left',
                          padding: '8px 10px',
                          borderRadius: 10,
                          border: 'none',
                          cursor: 'pointer',
                          background: isActive ? 'rgb(var(--accent-rgb) / 0.14)' : 'transparent',
                          color: 'inherit',
                        }}
                        onMouseEnter={() => setActive(idx)}
                        onClick={() => runAt(idx)}
                      >
                        <Icon size={15} className={isActive ? 't-accent' : 't-muted'} style={{ flex: 'none' }} />
                        <span style={{ minWidth: 0, flex: 1 }}>
                          <span className="truncate" style={{ display: 'block', fontWeight: isActive ? 700 : 600, fontSize: '0.92rem' }}>{it.label}</span>
                          {it.sub && <span className="truncate tiny t-muted" style={{ display: 'block', marginTop: 1 }}>{it.sub}</span>}
                        </span>
                        {isActive && <CornerDownLeft size={13} className="t-muted" style={{ flex: 'none' }} />}
                      </button>
                    );
                  })}
                </div>
              );
            })
          )}
        </div>
        <div className="row-between tiny t-muted" style={{ padding: '7px 14px', borderTop: '1px solid rgb(var(--ink-rgb) / 0.07)', flex: 'none' }}>
          <span>↑↓ 选择 · Enter 执行 · Esc 关闭</span>
          <span>{fmtDateTime(snapshot.ts)} 快照</span>
        </div>
      </div>
    </div>
  );
}