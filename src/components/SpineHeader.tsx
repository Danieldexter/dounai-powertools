import { LayoutDashboard, ChevronsDown, Palette, Pin, Monitor, History, Sparkles } from 'lucide-react';
import type { SnapshotPayload } from '../types';
import { PetAvatar, derivePetState, useBlink } from './PetRig';
import { fmtMultiplier } from '../lib/format';
import { usePowertoolsStore } from '../store/usePowertoolsStore';

export function sourceChip(s: SnapshotPayload): { text: string; cls: string } {
  switch (s.active.source) {
    case 'pinned':
      return { text: '固定', cls: 'chip-accent' };
    case 'window':
      return { text: '窗口跟随', cls: 'chip-jade' };
    case 'latest':
      return { text: '最近活跃', cls: '' };
    case 'new_chat':
      return { text: '新对话', cls: 'chip-amber' };
    default:
      return { text: '无会话', cls: '' };
  }
}

export function modelShort(s: SnapshotPayload): string {
  if (s.settings.model_override) return s.settings.model_override;
  return s.model ?? '未知模型';
}

/** 面板顶部脊梁：迷你 dounai 情绪圆章 + 模型/倍率胶囊 + 当前会话标题 + 动作按钮 */
export function SpineHeader({ snapshot, onDashboard, onCollapse }: { snapshot: SnapshotPayload; onDashboard?: () => void; onCollapse?: () => void }) {
  const updateSettings = usePowertoolsStore((st) => st.updateSettings);
  const pet = derivePetState(snapshot);
  const blink = useBlink(pet.mood !== 'sleep');
  const src = sourceChip(snapshot);
  const title = snapshot.session?.title || snapshot.active.title || (snapshot.active.is_new ? '新对话' : snapshot.session ? `会话 ${snapshot.session.session.slice(0, 10)}…` : '等待豆包工作会话');
  const theme = snapshot.settings.theme;
  const nextTheme = theme === 'warm' ? 'porcelain' : theme === 'porcelain' ? 'obsidian' : 'warm';
  const themeLabel: Record<string, string> = { warm: '暖瓷奶雾', porcelain: '冰瓷浅雾', obsidian: '暗曜磨砂' };
  return (
    <div className="row gap-9" style={{ padding: '11px 13px 8px', flex: 'none' }} data-tauri-drag-region>
      <div style={{ display: 'flex', position: 'relative' }}>
        <PetAvatar mood={pet.mood} eyes={pet.mood === 'sleep' ? 'closed' : blink} size={32} />
      </div>
      <div className="grow" style={{ minWidth: 0 }}>
        <div className="row gap-6">
          <span className="truncate" style={{ fontWeight: 700, fontSize: '0.98rem', letterSpacing: '-0.01em' }} title={modelShort(snapshot)}>
            {modelShort(snapshot)}
          </span>
          <span className="mono-pill" title={`计费倍率（${snapshot.cost.billing_mode} 模式）`}>
            {fmtMultiplier(snapshot.multiplier)}
          </span>
          {!snapshot.cost.priced && (
            <span className="chip chip-amber" title="该模型尚无独立价目，当前按基准占位价估算">
              未定价
            </span>
          )}
        </div>
        <div className="row gap-5" style={{ marginTop: 2, minWidth: 0 }}>
          {snapshot.active.source === 'pinned' ? <Pin size={10} className="t-accent" style={{ flex: 'none' }} /> : snapshot.active.source === 'window' ? <Monitor size={10} className="t-muted" style={{ flex: 'none' }} /> : snapshot.active.source === 'latest' ? <History size={10} className="t-muted" style={{ flex: 'none' }} /> : <Sparkles size={10} className="t-amber" style={{ flex: 'none' }} />}
          <span className="truncate tiny" style={{ color: 'rgb(var(--secondary-rgb))', flex: '0 1 auto' }} title={title}>
            {title}
          </span>
          <span className={`chip ${src.cls}`} style={{ height: 16, fontSize: '0.68rem', padding: '0 5px', flex: 'none' }}>
            {src.text}
          </span>
        </div>
      </div>
      <div className="row gap-1" style={{ flex: 'none' }}>
        <button
          type="button"
          className="icon-btn"
          title={`主题：${themeLabel[theme] ?? theme}（点击切换到 ${themeLabel[nextTheme]}）`}
          onClick={() => void updateSettings({ theme: nextTheme })}
        >
          <Palette size={15} />
        </button>
        {onDashboard && (
          <button type="button" className="icon-btn" title="宽屏分析看板" onClick={onDashboard}>
            <LayoutDashboard size={15} />
          </button>
        )}
        {onCollapse && (
          <button type="button" className="icon-btn" title={`收起为${snapshot.settings.collapsed_form === 'pill' ? '胶囊' : snapshot.settings.collapsed_form === 'dock' ? '边缘光刃' : '桌宠'}（Alt+Shift+P 再次唤出）`} onClick={onCollapse}>
            <ChevronsDown size={15} />
          </button>
        )}
      </div>
    </div>
  );
}