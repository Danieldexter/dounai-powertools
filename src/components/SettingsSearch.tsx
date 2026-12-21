import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import {
  Search,
  Palette,
  Wallet,
  Coins,
  AppWindow,
  Database,
  Settings2,
  BadgeDollarSign,
  Download,
  Upload,
  FileSpreadsheet,
  FileJson,
  X,
  RotateCcw,
  Keyboard,
} from 'lucide-react';
import type { RangeKey, SnapshotPayload, ThemeName, UserSettings } from '../types';
import { pct } from '../lib/format';
import { Switch } from './common';
import { usePowertoolsStore } from '../store/usePowertoolsStore';
import { PricingStudio } from './PricingStudio';

const THEME_DOT: Record<string, string> = { warm: '#FBF7F1', porcelain: '#F4F7FC', obsidian: '#101622' };
const THEME_NAME: Record<string, string> = { warm: '暖瓷奶雾', porcelain: '冰瓷浅雾', obsidian: '暗曜磨砂' };

type RowDef = { key: string; label: string; hint?: string; kws: string; ctrl: ReactNode };
type SectionDef = { title: string; icon: ReactNode; rows: RowDef[] };

/** 滑块：拖动过程只更新本地显示，松手（或键盘调节结束）才提交一次，避免每滑一格就发一轮 save_settings + get_snapshot */
function RateRange({ value, onCommit }: { value: number; onCommit: (v: number) => void }) {
  const [draft, setDraft] = useState(value);
  const draftRef = useRef(value);
  const draggingRef = useRef(false);
  useEffect(() => {
    if (!draggingRef.current) {
      setDraft(value);
      draftRef.current = value;
    }
  }, [value]);
  const commit = () => {
    draggingRef.current = false;
    const v = draftRef.current;
    if (v !== value) onCommit(v / 100);
  };
  return (
    <span className="row gap-5">
      <input
        type="range"
        min={0}
        max={95}
        step={1}
        value={draft}
        onChange={(e) => {
          const v = parseInt(e.target.value, 10);
          draftRef.current = v;
          setDraft(v);
        }}
        onPointerDown={() => {
          draggingRef.current = true;
        }}
        onPointerUp={commit}
        onKeyUp={commit}
        onBlur={commit}
        style={{ width: 92, accentColor: 'rgb(var(--jade-rgb))' }}
        aria-label="参考缓存命中率"
      />
      <span className="mono tiny" style={{ width: 30, textAlign: 'right' }}>
        {pct(draft, 0)}
      </span>
    </span>
  );
}

function NumInput({
  value,
  onCommit,
  step = 1,
  min = 0,
  width = 74,
  suffix,
  disabled,
}: {
  value: number;
  onCommit: (v: number) => void;
  step?: number;
  min?: number;
  width?: number;
  suffix?: string;
  disabled?: boolean;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = () => {
    const v = parseFloat(text);
    if (Number.isFinite(v)) {
      const c = Math.max(min, v);
      if (c !== value) onCommit(c);
      if (c !== v) setText(String(c));
    } else {
      setText(String(value));
    }
  };
  return (
    <span className="row gap-3">
      <input
        className="input input--num input--sm"
        style={{ width }}
        value={text}
        inputMode="decimal"
        step={step}
        disabled={disabled}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        }}
      />
      {suffix && <span className="tiny t-muted">{suffix}</span>}
    </span>
  );
}

function SetRow({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="set-row">
      <div style={{ minWidth: 0 }}>
        <div className="set-label" title={hint}>{label}</div>
      </div>
      <div style={{ flex: 'none' }}>{children}</div>
    </div>
  );
}

function Section({ title, icon, rows, wide = false }: { title: string; icon: ReactNode; rows: RowDef[]; wide?: boolean }) {
  if (!rows.length) return null;
  return (
    <div className="glass-card" style={{ padding: wide ? '13px 16px' : '10px 12px' }}>
      <div className="row gap-6" style={{ marginBottom: wide ? 5 : 4, fontWeight: 700, fontSize: wide ? '1rem' : '0.92rem' }}>
        <span className="t-accent row" style={{ display: 'inline-flex' }}>{icon}</span>
        {title}
      </div>
      <div className="set-rows">
        {rows.map((r) => (
          <SetRow key={r.key} label={r.label} hint={r.hint}>
            {r.ctrl}
          </SetRow>
        ))}
      </div>
    </div>
  );
}

/** 设置页：设置项搜索 + 偏好设置 + 价目表 + 配置导入导出 */
export function SettingsSearch({ snapshot, wide = false }: { snapshot: SnapshotPayload; wide?: boolean }) {
  const settings: UserSettings = snapshot.settings;
  const updateSettings = usePowertoolsStore((s) => s.updateSettings);
  const exportBundle = usePowertoolsStore((s) => s.exportBundle);
  const importBundle = usePowertoolsStore((s) => s.importBundle);
  const exportReport = usePowertoolsStore((s) => s.exportReport);
  const [q, setQ] = useState('');
  const [sub, setSub] = useState<'settings' | 'pricing'>('settings');
  const [reportRange, setReportRange] = useState<RangeKey>('today');
  const [colCount, setColCount] = useState(3);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!wide) return;
    const updateCols = () => {
      const w = window.innerWidth;
      setColCount(w >= 1600 ? 3 : w >= 1000 ? 2 : 1);
    };
    updateCols();
    window.addEventListener('resize', updateCols);
    return () => window.removeEventListener('resize', updateCols);
  }, [wide]);

  const update = (patch: Record<string, unknown>) => {
    void updateSettings(patch);
  };

  const modelNames = Object.keys(snapshot.pricing.models).filter((n) => n !== '*');
  const overrideVal = settings.model_override ?? '';

  const sections: SectionDef[] = useMemo(() => {
    const s = settings;
    const petWindowMode = s.pet_window_mode === 'corner' ? 'corner' : 'stage';
    const planPreset = [0, 9000, 24000, 60000].includes(s.plan_quota_points) ? String(s.plan_quota_points) : 'custom';
    return [
      {
        title: '外观与主题',
        icon: <Palette size={13} />,
        rows: [
          {
            key: 'theme',
            label: '界面主题',
            hint: '三主题均支持磨砂透明与实色降级',
            kws: '主题 theme 外观 暖瓷 冰瓷 暗曜 warm porcelain obsidian 配色 颜色',
            ctrl: (
              <div className="row gap-4">
                {(['warm', 'porcelain', 'obsidian'] as ThemeName[]).map((t) => (
                  <button key={t} type="button" className="theme-swatch" data-active={s.theme === t} onClick={() => update({ theme: t })} title={THEME_NAME[t]}>
                    <i style={{ background: THEME_DOT[t] }} />
                    {THEME_NAME[t]}
                  </button>
                ))}
              </div>
            ),
          },
          {
            key: 'density',
            label: '显示密度',
            hint: '紧凑模式缩小基础字号与行距',
            kws: '密度 density 紧凑 舒适 字号 缩放',
            ctrl: (
              <div className="seg">
                <button type="button" data-active={s.density !== 'compact'} onClick={() => update({ density: 'comfortable' })}>
                  舒适
                </button>
                <button type="button" data-active={s.density === 'compact'} onClick={() => update({ density: 'compact' })}>
                  紧凑
                </button>
              </div>
            ),
          },
          {
            key: 'ui_scale',
            label: '界面缩放',
            hint: '全局 UI 缩放：看板 / 面板 / 桌宠提示的字号与间距同步缩放（默认 115%）',
            kws: '缩放 scale zoom 字号 大小 字体 ui 界面 放大',
            ctrl: (
              <div className="seg">
                {[90, 100, 115, 130].map((v) => (
                  <button key={v} type="button" data-active={(s.ui_scale ?? 115) === v} onClick={() => update({ ui_scale: v })} title={`界面缩放 ${v}%`}>
                    {v}%
                  </button>
                ))}
              </div>
            ),
          },
          {
            key: 'acrylic',
            label: '毛玻璃透光',
            hint: '关闭后回退为实色磨砂（Windows Acrylic / 降级）',
            kws: '毛玻璃 acrylic 透明 磨砂 透光 模糊 性能',
            ctrl: <Switch on={!!s.acrylic} onChange={(v) => update({ acrylic: v })} label="毛玻璃透光" />,
          },
          {
            key: 'always_on_top',
            label: '窗口始终置顶',
            kws: '置顶 always on top 悬浮 层级 最前',
            ctrl: <Switch on={!!s.always_on_top} onChange={(v) => update({ always_on_top: v })} label="窗口始终置顶" />,
          },
          {
            key: 'collapsed_form',
            label: '收起形态',
            hint: '按热键或点击收起后显示的悬浮挂件',
            kws: '收起 形态 collapsed 桌宠 胶囊 光刃 边缘 dock pet pill',
            ctrl: (
              <div className="seg">
                {(
                  [
                    ['pet', '桌宠'],
                    ['pill', '胶囊'],
                    ['dock', '光刃'],
                  ] as const
                ).map(([k, l]) => (
                  <button key={k} type="button" data-active={s.collapsed_form === k} onClick={() => update({ collapsed_form: k })}>
                    {l}
                  </button>
                ))}
              </div>
            ),
          },
        ],
      },
      {
        title: '预算与额度提醒',
        icon: <Wallet size={13} />,
        rows: [
          {
            key: 'plan_quota_points',
            label: '套餐额度',
            hint: '对标豆包「额度状态」套餐总额度（点/月）：标准 9,000 · 加强 24,000 · 高级 60,000；0 = 不启用',
            kws: '套餐 额度 plan quota 点数 消耗 标准 加强 加强套餐 高级 9000 24000 60000 额度状态',
            ctrl: (
              <span className="row gap-5">
                <select
                  className="select select--sm"
                  style={{ height: 30, fontSize: '0.8rem', width: 130 }}
                  value={planPreset}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (v !== 'custom') update({ plan_quota_points: Number(v) });
                  }}
                  aria-label="套餐档位"
                >
                  <option value="0">未设置</option>
                  <option value="9000">标准 9,000 点</option>
                  <option value="24000">加强 24,000 点</option>
                  <option value="60000">高级 60,000 点</option>
                  <option value="custom">自定义</option>
                </select>
                <NumInput value={s.plan_quota_points} onCommit={(v) => update({ plan_quota_points: v })} min={0} step={100} width={64} suffix="点/月" />
              </span>
            ),
          },
          {
            key: 'points_per_cny',
            label: '点数换算',
            hint: '1 元 = 100 点（本地估算口径，对应客户端「消耗」：46.74 点 ≈ ¥0.4674）',
            kws: '点数 换算 points 消耗 点数 元 100 费率 人民币',
            ctrl: <NumInput value={s.points_per_cny} onCommit={(v) => update({ points_per_cny: v })} min={1} step={10} width={78} suffix="点/元" />,
          },
          {
            key: 'daily_budget',
            label: '每日预算',
            hint: '达 80% 琥珀预警，超限珊瑚告警；0 = 不启用',
            kws: '预算 budget 每日 日 花费 提醒 预警 超限',
            ctrl: <NumInput value={s.daily_budget} onCommit={(v) => update({ daily_budget: v })} suffix="元" />,
          },
          {
            key: 'monthly_budget',
            label: '每月预算',
            kws: '预算 budget 每月 月 花费 提醒 预警',
            ctrl: <NumInput value={s.monthly_budget} onCommit={(v) => update({ monthly_budget: v })} suffix="元" />,
          },
          {
            key: 'quota_h5_budget',
            label: '5 小时滚动配额',
            hint: '双微环左环分母；0 = 未设（参考日预算）',
            kws: '配额 quota 5h 5小时 滚动 h5 微环',
            ctrl: <NumInput value={s.quota_h5_budget} onCommit={(v) => update({ quota_h5_budget: v })} suffix="元" />,
          },
          {
            key: 'quota_week_budget',
            label: '每周配额',
            hint: '双微环右环分母；0 = 未设（参考月预算 ÷ 4.3）',
            kws: '配额 quota 周 week 每周 微环 重置',
            ctrl: <NumInput value={s.quota_week_budget} onCommit={(v) => update({ quota_week_budget: v })} suffix="元" />,
          },
          {
            key: 'budget_notify',
            label: '预算提醒通知',
            kws: '提醒 notify 通知 预算系统通知',
            ctrl: <Switch on={!!s.budget_notify} onChange={(v) => update({ budget_notify: v })} label="预算提醒通知" />,
          },
        ],
      },
      {
        title: '计费与模型',
        icon: <Coins size={13} />,
        rows: [
          {
            key: 'billing_mode',
            label: '计费模式',
            hint: '自动 = 按目录倍率；高峰 = 高峰倍率；自定义 = 自定倍率；免费',
            kws: '计费 billing 模式 倍率 multiplier 高峰 peak 自定义 免费 free',
            ctrl: (
              <select className="select" value={s.billing_mode || 'auto'} onChange={(e) => update({ billing_mode: e.target.value })} aria-label="计费模式">
                <option value="auto">自动（目录倍率）</option>
                <option value="peak">高峰（× 峰时倍率）</option>
                <option value="custom">自定义倍率</option>
                <option value="free">免费（计 0）</option>
              </select>
            ),
          },
          {
            key: 'billing_multiplier',
            label: '自定义倍率',
            hint: '仅「自定义倍率」模式生效',
            kws: '倍率 multiplier 自定义 计费',
            ctrl: <NumInput value={s.billing_multiplier} onCommit={(v) => update({ billing_multiplier: v })} min={0.01} step={0.1} suffix="×" disabled={s.billing_mode !== 'custom'} />,
          },
          {
            key: 'estimate_cache_hit',
            label: '估算缓存命中率',
            hint: '无 cache_input 字段时按此命中率估算省费',
            kws: '缓存 cache 估算 命中率 节省 hidden 省费',
            ctrl: <Switch on={!!s.estimate_cache_hit} onChange={(v) => update({ estimate_cache_hit: v })} label="估算缓存命中率" />,
          },
          {
            key: 'cache_hit_rate',
            label: '参考缓存命中率',
            kws: '缓存 cache 命中率 比例 百分比 hit rate',
            ctrl: <RateRange value={Math.round((s.cache_hit_rate ?? 0.68) * 100)} onCommit={(v) => update({ cache_hit_rate: v })} />,
          },
          {
            key: 'model_override',
            label: '当前模型覆盖',
            hint: '自动 = 从会话/上下文缓存/偏好读取模型名',
            kws: '模型 model 覆盖 override 倍率 当前',
            ctrl: (
              <select className="select" style={{ maxWidth: 150 }} value={overrideVal} onChange={(e) => update({ model_override: e.target.value === '' ? null : e.target.value })} aria-label="当前模型覆盖">
                <option value="">自动跟随</option>
                {overrideVal && !modelNames.includes(overrideVal) && <option value={overrideVal}>{overrideVal}</option>}
                {modelNames.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            ),
          },
        ],
      },
      {
        title: '窗口与桌宠',
        icon: <AppWindow size={13} />,
        rows: [
          {
            key: 'follow_doubao',
            label: '跟随豆包工作窗口',
            hint: '按前台豆包窗口标题匹配当前会话',
            kws: '跟随 豆包 窗口 follow window 标题 会话',
            ctrl: <Switch on={!!s.follow_doubao} onChange={(v) => update({ follow_doubao: v })} label="跟随豆包工作窗口" />,
          },
          {
            key: 'pet_window_mode',
            label: '桌宠窗口',
            hint: '全屏舞台：桌宠铺满整个桌面；角落小窗：只在屏幕右下角显示 150×200 小窗（此处与托盘、命令面板共用同一设置）',
            kws: '桌宠 窗口 形态 全屏 舞台 角落 小窗 corner stage pet 模式 托盘 切换',
            ctrl: (
              <div className="seg">
                <button type="button" data-active={petWindowMode === 'stage'} onClick={() => update({ pet_window_mode: 'stage' })}>
                  全屏舞台
                </button>
                <button type="button" data-active={petWindowMode === 'corner'} onClick={() => update({ pet_window_mode: 'corner' })}>
                  角落小窗
                </button>
              </div>
            ),
          },
          ...(petWindowMode === 'stage'
            ? [
                {
                  key: 'pet_stage_mode',
                  label: '全屏舞台模式',
                  hint: '仅「全屏舞台」生效：自由漫步全屏走动；停靠顶栏在豆包工作窗口顶边活动；安静陪伴原地坐卧打盹',
                  kws: '桌宠 全屏 舞台 模式 mode 漫步 自由 停靠 顶栏 perch quiet 安静 陪伴 走动',
                  ctrl: (
                    <div className="seg">
                      <button type="button" data-active={(s.pet_stage_mode || 'free') === 'free'} onClick={() => update({ pet_stage_mode: 'free' })}>
                        自由漫步
                      </button>
                      <button type="button" data-active={s.pet_stage_mode === 'perch'} onClick={() => update({ pet_stage_mode: 'perch' })}>
                        停靠顶栏
                      </button>
                      <button type="button" data-active={s.pet_stage_mode === 'quiet'} onClick={() => update({ pet_stage_mode: 'quiet' })}>
                        安静陪伴
                      </button>
                    </div>
                  ),
                },
              ]
            : [
                {
                  key: 'pet_roam',
                  label: '角落小窗自动漫步',
                  hint: '仅「角落小窗」生效：在屏幕右下安全区缓慢走动，拖拽 / 悬停 / 告警时暂停',
                  kws: '角落 小窗 桌宠 pet 漫步 roam 走动 自动 安全区',
                  ctrl: <Switch on={!!s.pet_roam} onChange={(v) => update({ pet_roam: v })} label="角落小窗自动漫步" />,
                },
              ]),
          {
            key: 'pet_click_through',
            label: '桌宠点击穿透',
            hint: '穿透后鼠标可点到后方窗口，用热键唤回',
            kws: '桌宠 pet 穿透 click through 鼠标 点击',
            ctrl: <Switch on={!!s.pet_click_through} onChange={(v) => update({ pet_click_through: v })} label="桌宠点击穿透" />,
          },
          {
            key: 'pet_muted',
            label: '桌宠静音',
            hint: '关闭全部合成音效',
            kws: '桌宠 pet 静音 mute 声音 音效 audio 关闭',
            ctrl: <Switch on={!!s.pet_muted} onChange={(v) => update({ pet_muted: v })} label="桌宠静音" />,
          },
          {
            key: 'pet_intent_enabled',
            label: '桌宠意图互动',
            hint: '夸奖 / 感谢 / 吐槽时桌宠回应表情（纯本地规则，零网络）',
            kws: '桌宠 pet 意图 intent 互动 表情 夸奖 吐槽 情绪 开关',
            ctrl: <Switch on={s.pet_intent_enabled !== false} onChange={(v) => update({ pet_intent_enabled: v })} label="桌宠意图互动" />,
          },
          {
            key: 'pet_scale',
            label: '桌宠大小',
            hint: 'Ctrl+滚轮缩放（40% 起，放大不设上限；4 倍后按比例步进），Ctrl+0 还原；也可在这里一键重置',
            kws: '桌宠 pet 缩放 大小 scale 尺寸 重置 还原 100%',
            ctrl: (
              <span className="row gap-4">
                <span style={{ fontSize: '0.78rem', opacity: 0.75, minWidth: 42, textAlign: 'right' }}>{Math.round((s.pet_scale ?? 1) * 100)}%</span>
                <button type="button" className="btn" style={{ height: 24, fontSize: '0.76rem', padding: '0 8px' }} onClick={() => update({ pet_scale: 1 })}>
                  重置 100%
                </button>
              </span>
            ),
          },
          {
            key: 'dock_edge',
            label: '边缘光刃吸附',
            kws: '光刃 dock 边缘 edge 左 右 吸附',
            ctrl: (
              <div className="seg">
                <button type="button" data-active={s.dock_edge !== 'left'} onClick={() => update({ dock_edge: 'right' })}>
                  右侧
                </button>
                <button type="button" data-active={s.dock_edge === 'left'} onClick={() => update({ dock_edge: 'left' })}>
                  左侧
                </button>
              </div>
            ),
          },
        ],
      },
      {
        title: '快捷键与启动',
        icon: <Keyboard size={13} />,
        rows: [
          {
            key: 'hotkey_panel',
            label: '唤出 / 收起面板热键',
            hint: 'Tauri 桌面格式，如 Alt+Shift+P',
            kws: '热键 hotkey 快捷键 面板 唤出 panel 快捷键',
            ctrl: (
              <CommitInput value={s.hotkey_panel} onCommit={(v) => update({ hotkey_panel: v })} width={104} />
            ),
          },
          {
            key: 'hotkey_pet_click_through',
            label: '桌宠穿透切换热键',
            kws: '热键 hotkey 快捷键 桌宠 穿透 click through',
            ctrl: <CommitInput value={s.hotkey_pet_click_through} onCommit={(v) => update({ hotkey_pet_click_through: v })} width={104} />,
          },
          {
            key: 'auto_start',
            label: '开机自动启动',
            kws: '开机 自启 auto start 启动 登录',
            ctrl: <Switch on={!!s.auto_start} onChange={(v) => update({ auto_start: v })} label="开机自动启动" />,
          },
          {
            key: 'follow_doubao_start',
            label: '随豆包工作启动',
            hint: '检测到豆包工作运行时自动唤出面板；最小化时悬浮窗收起至托盘，恢复时重新显示（静默处理，不弹系统通知；开启时同步打开开机自启）',
            kws: '随豆包 启动 跟随 自动 拉起 托盘 守护 doubaowork follow start 开机 自动启动 联动 一键 最小化 收起 隐藏 恢复',
            ctrl: (
              <Switch
                on={!!s.follow_doubao_start}
                onChange={(v) => update(v ? { follow_doubao_start: true, auto_start: true } : { follow_doubao_start: false })}
                label="随豆包工作启动"
              />
            ),
          },
          {
            key: 'follow_doubao_exit',
            label: '豆包工作退出时一并退出',
            hint: '关闭 = 豆包工作退出时仅隐藏悬浮窗，留在托盘等待下次启动',
            kws: '豆包 退出 一并 关闭 隐藏 托盘 exit quit 跟随 联动',
            ctrl: <Switch on={!!s.follow_doubao_exit} onChange={(v) => update({ follow_doubao_exit: v })} label="豆包工作退出时一并退出" />,
          },
        ],
      },
      {
        title: '数据与导出',
        icon: <Database size={13} />,
        rows: [
          {
            key: 'context_limit',
            label: '上下文估算上限',
            hint: '用于计算上下文占用百分比与体检阈值（默认 300000）',
            kws: '上下文 context 上限 limit 窗口 300000 token 体检',
            ctrl: <NumInput value={s.context_limit} onCommit={(v) => update({ context_limit: Math.round(v) })} min={1000} step={10000} width={84} suffix="tok" />,
          },
          {
            key: 'bundle',
            label: '配置备份（设置 + 价目表）',
            hint: 'JSON 文件，可在另一台设备导入还原',
            kws: '备份 bundle 导出 导入 配置 设置 迁移 还原 config',
            ctrl: (
              <span className="row gap-4">
                <button type="button" className="btn" style={{ height: 24, fontSize: '0.76rem', padding: '0 7px' }} onClick={() => void exportBundle()}>
                  <Download size={11} /> 导出
                </button>
                <button type="button" className="btn" style={{ height: 24, fontSize: '0.76rem', padding: '0 7px' }} onClick={() => fileRef.current?.click()}>
                  <Upload size={11} /> 导入
                </button>
                <input
                  ref={fileRef}
                  type="file"
                  accept=".json,application/json"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = '';
                    if (!f) return;
                    const reader = new FileReader();
                    reader.onload = () => {
                      const raw = String(reader.result ?? '');
                      void importBundle(raw);
                    };
                    reader.readAsText(f);
                  }}
                />
              </span>
            ),
          },
          {
            key: 'report',
            label: '用量报表导出',
            hint: 'CSV 含 UTF-8 BOM 可直接用 Excel 打开',
            kws: '报表 report 导出 csv json 明细 数据 分析',
            ctrl: (
              <span className="row gap-4">
                <select className="select select--sm" style={{ height: 24, fontSize: '0.76rem' }} value={reportRange} onChange={(e) => setReportRange(e.target.value as RangeKey)} aria-label="报表时间范围">
                  <option value="today">今日</option>
                  <option value="7d">近 7 天</option>
                  <option value="30d">近 30 天</option>
                  <option value="all">全部</option>
                </select>
                <button type="button" className="btn" style={{ height: 24, fontSize: '0.76rem', padding: '0 6px' }} onClick={() => void exportReport('csv', reportRange)} title="导出 CSV 报表">
                  <FileSpreadsheet size={11} /> CSV
                </button>
                <button type="button" className="btn" style={{ height: 24, fontSize: '0.76rem', padding: '0 6px' }} onClick={() => void exportReport('json', reportRange)} title="导出 JSON 报表">
                  <FileJson size={11} /> JSON
                </button>
              </span>
            ),
          },
        ],
      },
    ];
  }, [JSON.stringify(settings), JSON.stringify(modelNames), reportRange]);

  const query = q.trim().toLowerCase();
  const filtered = useMemo(() => {
    if (!query) return sections;
    const terms = query.split(/\s+/).filter(Boolean);
    return sections
      .map((sec) => ({
        ...sec,
        rows: sec.rows.filter((r) => terms.every((t) => `${r.label} ${r.hint ?? ''} ${r.kws} ${sec.title}`.toLowerCase().includes(t))),
      }))
      .filter((sec) => sec.rows.length > 0);
  }, [sections, query]);

  /** 宽屏设置卡片按实际行数做瀑布流分栏：自动分配到最矮的一列，避免某列底部大片留白 */
  const columns = useMemo(() => {
    if (!wide || query || colCount <= 1) return [filtered];
    const cols: SectionDef[][] = Array.from({ length: colCount }, () => []);
    const heights = Array.from({ length: colCount }, () => 0);
    for (const sec of filtered) {
      let target = 0;
      for (let i = 1; i < colCount; i++) if (heights[i] < heights[target]) target = i;
      cols[target].push(sec);
      heights[target] += sec.rows.length + 1.1;
    }
    return cols.filter((c) => c.length > 0);
  }, [filtered, colCount, wide, query]);

  const pricingKws = `价目 价格 单价 定价 汇率 币种 模型 pricing 补录 高峰 基准 ${modelNames.join(' ')}`.toLowerCase();
  const pricingMatch = !query || pricingKws.includes(query) || termsEvery(query, pricingKws);
  const showPricing = wide ? pricingMatch : query ? pricingMatch : sub === 'pricing';
  const showSettings = wide ? true : query ? true : sub === 'settings';
  const matchCount = filtered.reduce((a, s) => a + s.rows.length, 0);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {/* 设置搜索框 */}
      <div className="glass-card" style={{ padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: 7 }}>
        <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
          <Search size={13} style={{ position: 'absolute', left: 9, color: 'rgb(var(--muted-rgb))', pointerEvents: 'none' }} />
          <input
            className="input"
            style={{ paddingLeft: 27, paddingRight: 26, height: 30 }}
            placeholder="搜索设置项…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            aria-label="搜索设置"
          />
          {q && (
            <button type="button" className="icon-btn icon-btn--sm" style={{ position: 'absolute', right: 3 }} onClick={() => setQ('')} aria-label="清空搜索">
              <X size={12} />
            </button>
          )}
        </div>
        {!wide && !query && (
          <div className="seg" style={{ alignSelf: 'flex-start' }}>
            <button type="button" data-active={sub === 'settings'} onClick={() => setSub('settings')}>
              <Settings2 size={11} style={{ verticalAlign: -1.5, marginRight: 3 }} />
              偏好设置
            </button>
            <button type="button" data-active={sub === 'pricing'} onClick={() => setSub('pricing')}>
              <BadgeDollarSign size={11} style={{ verticalAlign: -1.5, marginRight: 3 }} />
              价目表
            </button>
          </div>
        )}
        {query && (
          <div className="row-between tiny t-muted">
            <span>
              找到 <b className="t-accent">{matchCount}</b> 条匹配设置{pricingMatch && !wide ? '（含价目表）' : ''}
            </span>
            <button type="button" className="btn btn-ghost" style={{ height: 20, fontSize: '0.72rem', padding: '0 4px' }} onClick={() => setQ('')}>
              <RotateCcw size={10} /> 清空
            </button>
          </div>
        )}
      </div>

      {showSettings && filtered.length === 0 && !pricingMatch && (
        <div className="glass-card" style={{ padding: '24px 16px', textAlign: 'center' }}>
          <div style={{ fontWeight: 600 }}>没有找到匹配「{q}」的设置项</div>
        </div>
      )}

      {showSettings && filtered.length > 0 && (
        wide ? (
          query || colCount <= 1 ? (
            <div className="settings-grid">
              {filtered.map((sec) => (
                <Section key={sec.title} title={sec.title} icon={sec.icon} rows={sec.rows} wide />
              ))}
            </div>
          ) : (
            <div className="settings-masonry" style={{ gridTemplateColumns: `repeat(${Math.min(colCount, columns.length)}, minmax(0, 1fr))` }}>
              {columns.map((col, i) => (
                <div key={i} className="settings-col">
                  {col.map((sec) => (
                    <Section key={sec.title} title={sec.title} icon={sec.icon} rows={sec.rows} wide />
                  ))}
                </div>
              ))}
            </div>
          )
        ) : (
          filtered.map((sec) => <Section key={sec.title} title={sec.title} icon={sec.icon} rows={sec.rows} />)
        )
      )}

      {showPricing && <PricingStudio snapshot={snapshot} wide={wide} />}
    </div>
  );
}

function termsEvery(query: string, haystack: string): boolean {
  const terms = query.split(/\s+/).filter(Boolean);
  return terms.every((t) => haystack.includes(t));
}

function CommitInput({ value, onCommit, width = 110 }: { value: string; onCommit: (v: string) => void; width?: number }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return (
    <input
      className="input input--sm mono"
      style={{ width, fontSize: '0.74rem', textAlign: 'center' }}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => {
        const v = text.trim();
        if (v && v !== value) onCommit(v);
        else if (!v) setText(value);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
      }}
      aria-label="快捷键"
    />
  );
}