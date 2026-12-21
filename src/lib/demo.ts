// 浏览器演示模式数据（非 Tauri 环境 / ?demo=1 时使用）：
// 与真实 SnapshotPayload 完全同构，用于 Playwright 视觉验收与离线预览。
import type {
  AgentInfo,
  AgentSummary,
  AnomalyEvent,
  AuditSuspect,
  CatalogItem,
  ContextAuditReport,
  CostSummary,
  DailyRow,
  DaySessionRow,
  ExportResult,
  HeatCell,
  MdExportOptions,
  ModelCostComparison,
  PricingConfig,
  PricingModel,
  SearchHit,
  SessionSummary,
  StepPoint,
  TurnRow,
  UserSettings,
  SnapshotPayload,
} from '../types';

export const DEMO_NOW = Math.floor(Date.now() / 1000);

const H = 3600;

/** 演示费用估算：与 DeepSeek V4.1 Flash 0.01x + 68% 缓存命中口径接近 */
function demoCostOf(inTok: number, outTok: number): number {
  return ((inTok * (0.32 * 1 + 0.68 * 0.02) + outTok * 4) / 1e6) * 0.01;
}

/** 演示 daily：把每天用量拆到 3 个模型，展示「模型占比」维度 */
function demoDailyRows(daily: { day: string; in_tok: number; out_tok: number; turns: number }[]): DailyRow[] {
  const parts: [string, number][] = [
    ['DeepSeek V4.1 Flash', 0.72],
    ['Doubao Seed 2.0 Pro', 0.19],
    ['GLM-5 Air', 0.09],
  ];
  const rows: DailyRow[] = [];
  for (const d of daily) {
    for (const [model, share] of parts) {
      const inTok = Math.round(d.in_tok * share);
      const outTok = Math.round(d.out_tok * share);
      rows.push({
        day: d.day,
        model,
        in_tok: inTok,
        out_tok: outTok,
        turns: Math.round(d.turns * share),
        cost_cny: demoCostOf(inTok, outTok),
      });
    }
  }
  return rows;
}

/** 演示 day_sessions：12 周热力图每一天的当日会话（便于验证点击筛选） */
function demoDaySessions(heat: HeatCell[]): DaySessionRow[] {
  const titles: [string, string][] = [
    ['cal-261217-ht4041', 'HT4041 标定工具链与浓度拟合'],
    ['obsidian-tokens-261216', '生成 Optic Frost 三主题 Token 与组件'],
    ['fit-line-check-261211', '多组浓度-AD 值线性拟合校验'],
    ['weekly-report-261215', '周报：传感器标定进展汇总'],
  ];
  const out: DaySessionRow[] = [];
  heat.forEach((c, i) => {
    if (c.turns <= 0 || c.tokens <= 0) return;
    const inTok = Math.round(c.tokens * 0.9);
    const outTok = c.tokens - inTok;
    const t1 = Math.max(1, Math.round(c.turns * 0.62));
    const t2 = c.turns - t1;
    const in1 = Math.round(inTok * 0.62);
    const out1 = Math.round(outTok * 0.62);
    const a = titles[i % titles.length];
    out.push({ day: c.day, session: a[0], title: a[1], in_tok: in1, out_tok: out1, turns: t1, cost_cny: demoCostOf(in1, out1) });
    if (t2 > 0) {
      const b = titles[(i + 1) % titles.length];
      const in2 = inTok - in1;
      const out2 = outTok - out1;
      out.push({ day: c.day, session: b[0], title: b[1], in_tok: in2, out_tok: out2, turns: t2, cost_cny: demoCostOf(in2, out2) });
    }
  });
  return out;
}

const CATALOG_DEFS: [string, number | null, string, number][] = [
  ['自动', null, '小额免费', 256000],
  ['豆包 2.2 Turbo', 0.05, '轻量快速', 256000],
  ['DeepSeek V4.1 Flash', 0.01, '1214 更新 0.01x', 300000],
  ['豆包 2.1 Lite', 0.01, '超低价', 256000],
  ['豆包 2.1 Pro', 0.65, '综合旗舰', 256000],
  ['Qwen 4 Max', 0.47, '长文本', 300000],
  ['GLM 5.4', 0.8, '旗舰', 256000],
  ['Kimi K3.1 Pro', 0.95, '长上下文', 300000],
  ['Kimi K3.1 Pro 高速', 1.44, '极速', 300000],
  ['Kimi K3', 1.48, '旗舰', 300000],
  ['GLM 5.3', 0.8, '通用', 256000],
  ['GLM 5.3 Flash', 0.08, '高性价比', 256000],
  ['DeepSeek V4 Pro', 0.46, '推理增强', 300000],
  ['Qwen 3.8 Max', 0.74, '旗舰', 300000],
  ['Qwen 3.8 Flash', 0.05, '快速', 256000],
  ['MiniMax M4', 0.38, '通用', 300000],
  ['MiniMax M4 高速', 0.76, '极速', 300000],
  ['Step 5', 0.38, '多模态', 256000],
  ['MiMo V2.6 Pro', 0.07, '高性价比', 256000],
  ['MiMo V2.6 Flash', 0.03, '轻量', 256000],
];

export function demoCatalog(): CatalogItem[] {
  return CATALOG_DEFS.map(([name, mult, note, cw], i) => ({
    key: i === 0 ? 'auto' : `model-${i}`,
    name,
    multiplier: mult,
    tags: ['office'],
    note,
    memory_profile: null,
    context_window: cw,
    default: name === 'DeepSeek V4.1 Flash',
    active: name === 'DeepSeek V4.1 Flash',
  }));
}

export function defaultDemoSettings(): UserSettings {
  return {
    theme: 'warm',
    collapsed_form: 'pet',
    daily_budget: 20,
    monthly_budget: 200,
    quota_h5_budget: 0,
    quota_week_budget: 0,
    plan_quota_points: 9000,
    points_per_cny: 100,
    budget_notify: true,
    follow_doubao: true,
    acrylic: true,
    pinned_session: null,
    billing_mode: 'auto',
    billing_multiplier: 1,
    estimate_cache_hit: true,
    cache_hit_rate: 0.68,
    model_override: null,
    pet_roam: true,
    pet_window_mode: 'stage',
    pet_stage_mode: 'free',
    pet_click_through: false,
    pet_click_open: true,
    always_on_top: true,
    density: 'comfortable',
    ui_scale: 115,
    auto_start: false,
    hotkey_panel: 'Alt+Shift+P',
    hotkey_pet_click_through: 'Alt+Shift+W',
    dock_edge: 'right',
    context_limit: 300000,
    display: 'primary',
  };
}

export function demoPricing(): PricingConfig {
  return {
    currency: 'CNY',
    fx_rate: 7.2,
    note: '单价单位：元 / 百万 token（内部按 CNY 存储，USD 仅展示换算）。估算值，非官方账单。',
    models: {
      'DeepSeek V4.1 Flash': { input: 1.0, cache_input: 0.02, output: 4.0, peak_multiplier: 2, estimated_base: false },
      '豆包 2.1 Pro': { input: 4.0, cache_input: 0.4, output: 16.0, peak_multiplier: 2, estimated_base: false },
      'Kimi K3.1 Pro': { input: 2.0, cache_input: 0.2, output: 8.0, peak_multiplier: 2, estimated_base: true },
      '*': { input: 1.0, cache_input: 0.02, output: 4.0, peak_multiplier: 2, estimated_base: true },
    },
  };
}

/** 与后端 billing::engine 相同的计费公式（用于演示数据自洽） */
export function calcTurnCost(inTok: number, cacheTok: number, outTok: number, pricing: PricingConfig, mult: number) {
  const e = pricing.models['DeepSeek V4.1 Flash'] ?? { input: 1, cache_input: 0.02, output: 4 };
  const uncached = Math.max(0, inTok - cacheTok);
  const cost = ((uncached * e.input + cacheTok * e.cache_input + outTok * e.output) / 1e6) * mult;
  const saved = ((cacheTok * Math.max(0, e.input - e.cache_input)) / 1e6) * mult;
  return { cost, saved };
}

const TURN_DEFS: [number, number, number, string[], string, boolean?][] = [
  // seq, in_tok, out_tok, toolNames, summary
  [29, 22100, 860, ['read_file'], '读取项目结构：src-tauri/core、src 与 docs，定位标定模块入口'],
  [30, 28600, 1420, ['read_file', 'grep'], '检索 adc_to_conc 与 offset 系数在固件与上位机中的全部引用'],
  [31, 36200, 1180, ['run_terminal'], '运行 cargo test 基线：31 项通过，2 项 Snappy 用例失败待修'],
  [32, 41800, 1650, ['read_file'], '核对 HT4041 标定表格：零点 offset=512，斜率 0.0123 %RH/AD'],
  [33, 48700, 2240, ['read_file', 'apply_patch'], '修复 parse_block 中 restart 数组越界，补齐块尾校验'],
  [34, 52300, 980, ['run_terminal'], '重新编译并运行单测：make test_ht4041 链接失败（adc_to_conc 未定义）'],
  [35, 54900, 1360, ['grep', 'read_file'], '定位 adc_to_conc 定义在 cal_ht4041.cpp 第 184 行，补充头文件声明'],
  [36, 59200, 1720, ['read_file', 'read_file', 'read_file'], '连续三次读取 cal_ht4041.cpp 的同一区段，参数完全相同'],
  [37, 62100, 2080, ['run_terminal', 'apply_patch'], '修复链接错误后全量单测通过；补充回归用例 test_calibration_curve'],
  [38, 64800, 1890, ['write_file'], '生成 HT4041 标定说明文档：采样窗口、滤波与线性拟合步骤'],
  [39, 67800, 1540, ['read_file', 'grep'], '比对 v1 monitor.py 的 est_tokens 与 v2 Rust 版本口径'],
  [40, 71200, 2260, ['run_terminal'], '构建 release 二进制并核对体积：7.8MB，满足 <8MB 目标'],
  [41, 74600, 1980, ['read_file', 'run_terminal'], '整理环境验收记录：三主题对比度、字体子集 35.8KB<45KB'],
  [42, 78100, 1420, ['write_file'], '输出最终交付清单与回传步骤，等待确认'],
];

const SUMMARY_TURNS: [number, number, number, number, string, string[]][] = [
  // seq, in, out, tools, summary, flags
  [14, 148200, 1640, 2, '梳理现有 panel.py 的 build_payload 字段与缓存策略', []],
  [15, 151900, 1320, 1, '分析 v1 历史库表结构，规划 v2 增量迁移', []],
  [16, 154600, 1880, 2, '读取 idb_reader.py 的 Snappy 解压与 CWU 正则', []],
  [17, 158300, 1460, 1, '设计 SQLite v2 新增表：agents / anomaly_events / messages_fts', []],
  [18, 193400, 1520, 3, '上下文逼近上限：批量读取 trajectory 日志片段', []],
  [19, 196400, 1180, 0, '上下文压缩触发：摘要旧轮次，system 保留', ['compress']],
  [20, 48200, 1620, 1, '压缩后继续：确认 4 段拆解口径 system/tools/skills/messages', []],
];

function turnRow(seq: number, ts: number, inTok: number, outTok: number, tools: number, toolList: [string, number][], summary: string, flags: string[], errored: boolean, pricing: PricingConfig): TurnRow {
  const cacheIn = Math.round(inTok * 0.68);
  const { cost, saved } = calcTurnCost(inTok, cacheIn, outTok, pricing, 0.01);
  return {
    seq,
    ts,
    in_tok: inTok,
    out_tok: outTok,
    cache_in_tok: cacheIn,
    cache_hit_pct: 68,
    tools,
    tool_list: toolList,
    summary,
    flags,
    errored,
    cost_cny: cost,
    saved_cny: saved,
    estimated_cache: true,
    model: 'DeepSeek V4.1 Flash',
    multiplier: 0.01,
    input_price: 1.0,
    cache_price: 0.02,
    output_price: 4.0,
  };
}

function buildTurns(pricing: PricingConfig): TurnRow[] {
  const rows: TurnRow[] = [];
  // 更早的压缩前轮次
  SUMMARY_TURNS.forEach(([seq, inTok, outTok, tools, summary, flags], i) => {
    const list: [string, number][] = tools === 2 ? [['read_file', 1], ['grep', 1]] : tools === 3 ? [['read_file', 2], ['grep', 1]] : tools === 1 ? [['read_file', 1]] : [];
    rows.push(turnRow(seq, DEMO_NOW - 3 * H - (SUMMARY_TURNS.length - i) * 420, inTok, outTok, tools, list, summary, flags, false, pricing));
  });
  TURN_DEFS.forEach(([seq, inTok, outTok, toolNames, summary], i) => {
    const counts = new Map<string, number>();
    for (const n of toolNames) counts.set(n, (counts.get(n) ?? 0) + 1);
    const list = Array.from(counts.entries()) as [string, number][];
    const flags: string[] = [];
    let errored = false;
    if (seq === 34) {
      flags.push('error');
      errored = true;
    }
    if (seq === 36) flags.push('loop');
    const ts = DEMO_NOW - (TURN_DEFS.length - i) * 370 + 300;
    rows.push(turnRow(seq, ts, inTok, outTok, toolNames.length, list, summary, flags, errored, pricing));
  });
  return rows;
}

function dailySeries(): { day: string; in_tok: number; out_tok: number; turns: number }[] {
  const out: { day: string; in_tok: number; out_tok: number; turns: number }[] = [];
  const base = new Date(DEMO_NOW * 1000);
  for (let i = 29; i >= 0; i--) {
    const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() - i);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const dow = d.getDay();
    const weekend = dow === 0 || dow === 6;
    const wave = 0.55 + 0.45 * Math.sin((29 - i) / 4.2);
    const noise = ((i * 7919) % 23) / 23;
    const turns = Math.round((weekend ? 4 : 18) * wave + noise * (weekend ? 3 : 9));
    const inTok = Math.round(turns * (38000 + noise * 16000));
    const outTok = Math.round(turns * (1100 + noise * 400));
    out.push({ day: key, in_tok: inTok, out_tok: outTok, turns });
  }
  return out;
}

function heatCells(daily: { day: string; in_tok: number; out_tok: number; turns: number }[]): HeatCell[] {
  const map = new Map(daily.map((d) => [d.day, d]));
  const out: HeatCell[] = [];
  const base = new Date(DEMO_NOW * 1000);
  for (let i = 83; i >= 0; i--) {
    const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() - i);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const hit = map.get(key);
    if (hit) {
      const tokens = hit.in_tok + hit.out_tok;
      out.push({ day: key, tokens, cost_cny: demoCostOf(hit.in_tok, hit.out_tok), turns: hit.turns });
    } else {
      // 历史 12 周内的早期活动（伪随机但确定）
      const seed = (i * 2654435761) >>> 0;
      const r = (seed % 100) / 100;
      const dow = d.getDay();
      if (dow === 0 || dow === 6 ? r > 0.72 : r > 0.32) {
        const turns = Math.round(4 + r * 16);
        const tokens = Math.round(turns * (30000 + r * 25000));
        out.push({ day: key, tokens, cost_cny: demoCostOf(tokens * 0.9, tokens * 0.1), turns });
      } else {
        out.push({ day: key, tokens: 0, cost_cny: 0, turns: 0 });
      }
    }
  }
  return out;
}

function hourlySeries(): { h: number; in_tok: number; out_tok: number; turns: number }[] {
  const out: { h: number; in_tok: number; out_tok: number; turns: number }[] = [];
  for (let h = 0; h < 24; h++) {
    let f = 0;
    if (h >= 9 && h <= 12) f = 0.85;
    else if (h >= 13 && h <= 18) f = 1.0;
    else if (h >= 20 && h <= 23) f = 0.45;
    else if (h >= 7 && h <= 8) f = 0.25;
    const turns = Math.round(f * (h === 11 || h === 15 ? 6 : 4));
    out.push({ h, in_tok: turns * 42000, out_tok: turns * 1300, turns });
  }
  return out;
}

export function demoCompare(catalog: CatalogItem[]): ModelCostComparison[] {
  const inTok = 1_842_300;
  const outTok = 128_400;
  const r = 0.68;
  const base = (inTok * ((1 - r) * 1.0 + r * 0.02) + outTok * 4.0) / 1e6;
  const curMult = 0.01;
  const curCost = base * curMult;
  const multOf = (c: CatalogItem) => (c.multiplier !== null ? c.multiplier : c.name.includes('自动') || c.note.includes('免费') ? 0 : 1);
  return catalog
    .map((c) => {
      const cost = base * multOf(c);
      return {
        key: c.key,
        name: c.name,
        multiplier: c.multiplier,
        cost_cny: Math.round(cost * 10000) / 10000,
        delta_cny: Math.round((cost - curCost) * 10000) / 10000,
        is_current: c.name === 'DeepSeek V4.1 Flash',
        note: c.note,
      };
    })
    .sort((a, b) => a.cost_cny - b.cost_cny || a.name.localeCompare(b.name));
}

export function demoAudit(): ContextAuditReport {
  const suspects: AuditSuspect[] = [
    { kind: 'tool_result', label: 'tool-results/diff_041.txt', tokens: 41200, pct: 62.8, detail: '第 16~19 轮内联的完整 diff，后续轮次未再引用' },
    { kind: 'memory', label: 'memory/MEMORY.md', tokens: 6800, pct: 10.4, detail: '常驻记忆文件，含已过期的旧项目路径' },
    { kind: 'message', label: '#12 assistant · read_file', tokens: 5400, pct: 8.2, detail: '读取 cal_ht4041.cpp 完整源码，可改为按区段读取' },
    { kind: 'sysfile', label: 'board.md', tokens: 3200, pct: 4.9, detail: '任务看板快照，建议精简为当前里程碑' },
    { kind: 'message', label: '#27 user', tokens: 2940, pct: 4.5, detail: '粘贴的完整报错日志，保留首尾即可' },
  ];
  return {
    session_id: 'cal-261217-ht4041',
    agent_id: 'main',
    total_tokens: 65600,
    context_pct: 21.9,
    suspects,
    suggestions: [
      '当前上下文占用 21.9%，处于健康区间（< 75%）。',
      '最大占用来自工具输出 diff_041.txt（41.2k tok，占 62.8%）：可清理后重跑，或改为只保留变更摘要。',
      'memory/MEMORY.md 常驻 6.8k tok：建议移除过期路径条目。',
      '本会话压缩 1 次，另有 1 条疑似死循环告警（第 36 轮），建议查看该轮并打断重复调用。',
    ],
    loops: 1,
    errors: 2,
    compacts: 1,
  };
}

export function demoAgentDetail(): AgentInfo {
  const steps: StepPoint[] = [];
  let cum = 0;
  for (let i = 0; i < 26; i++) {
    const aTok = 900 + ((i * 37) % 11) * 140;
    // 第 20 步模拟一次异常巨大的工具输出（用于展示 StepChart 的异常标记）
    const tTok = i === 20 ? 26800 : i % 3 === 0 ? 0 : 1200 + ((i * 53) % 13) * 260;
    cum += aTok + tTok;
    steps.push({ step: 17 + i, assistant_tokens: aTok, tool_tokens: tTok, cum: Math.min(300000, Math.round(cum * 1.1)) });
  }
  const cumCurve: number[] = [];
  let c = 12000;
  for (let i = 0; i < 42; i++) {
    if (i === 8) c = 48200;
    c = Math.min(210000, c + 2200 + ((i * 97) % 17) * 160);
    cumCurve.push(c);
  }
  cumCurve.push(65600);
  return {
    agent: 'main',
    session: 'cal-261217-ht4041',
    traj_path: 'C:\\Users\\…\\DoubaoWork\\User Data\\Default\\.sessions\\cal-261217-ht4041\\agents\\main\\system\\trajectory.jsonl',
    last_active: '刚刚',
    last_active_ts: DEMO_NOW - 45,
    traj_bytes: 486_912,
    assistant_turns: 42,
    user_messages: 19,
    tool_result_messages: 61,
    tool_calls: 87,
    images: 3,
    model_out_tokens: 62_480,
    billed_input_tokens: 2_684_500,
    conversation_tokens: 32_800,
    context_tokens: 65_600,
    context_limit: 300000,
    context_pct: 21.9,
    sys_files: [
      { name: 'assignment.md', bytes: 1840, est_tokens: 460 },
      { name: 'board.md', bytes: 12800, est_tokens: 3200 },
      { name: 'memory/MEMORY.md', bytes: 27200, est_tokens: 6800 },
      { name: 'findings.jsonl', bytes: 6400, est_tokens: 1600 },
    ],
    tool_result_files: [
      { name: 'tool-results/diff_041.txt', bytes: 164800, est_tokens: 41200 },
      { name: 'tool-results/test_log_033.txt', bytes: 18400, est_tokens: 4600 },
      { name: 'tool-results/cargo_build.log', bytes: 9200, est_tokens: 2300 },
    ],
    tool_stats: [
      { name: 'read_file', calls: 26, arg_tokens: 4200, result_tokens: 148000 },
      { name: 'run_terminal', calls: 18, arg_tokens: 2600, result_tokens: 62400 },
      { name: 'grep', calls: 14, arg_tokens: 1800, result_tokens: 21800 },
      { name: 'apply_patch', calls: 11, arg_tokens: 3400, result_tokens: 8800 },
      { name: 'write_file', calls: 9, arg_tokens: 2200, result_tokens: 6200 },
      { name: 'web_search', calls: 5, arg_tokens: 900, result_tokens: 7400 },
      { name: 'list_dir', calls: 4, arg_tokens: 400, result_tokens: 3600 },
    ],
    steps,
    cum_curve: cumCurve,
    top_items: [
      { label: '#16 tool · read_file', role: 'tool', tokens: 41200, preview: '--- a/cal_ht4041.cpp +++ b/cal_ht4041.cpp …', index: 16 },
      { label: '#12 assistant · read_file', role: 'assistant', tokens: 5400, preview: 'int adc_to_conc(uint16_t raw) { … }', index: 12 },
      { label: '#27 user', role: 'user', tokens: 2940, preview: '测试日志：Exit code 1 … undefined reference …', index: 27 },
      { label: '#33 assistant · apply_patch', role: 'assistant', tokens: 2320, preview: '修复 parse_block restart 数组越界 …', index: 33 },
      { label: '#40 tool · run_terminal', role: 'tool', tokens: 2180, preview: 'Finished `release` profile [optimized] target(s) …', index: 40 },
    ],
    timeline: [],
    role_hint: '主智能体 · HT4041 标定工具链',
    model: 'DeepSeek V4.1 Flash',
    cost_cny: 0.021,
  };
}

export function buildDemoSnapshot(theme: string): SnapshotPayload {
  const settings = defaultDemoSettings();
  settings.theme = theme;
  const pricing = demoPricing();
  const catalog = demoCatalog();
  const turns = buildTurns(pricing);
  const day = new Date(DEMO_NOW * 1000);
  const today = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
  const daily = dailySeries();
  // 让最后一天（今天）与今日汇总一致
  daily[daily.length - 1] = { day: today, in_tok: 1_842_300, out_tok: 128_400, turns: 42 };

  const todayIn = 1_842_300;
  const todayOut = 128_400;
  const todayCost = (todayIn * 0.3336 + todayOut * 4.0) / 1e6 * 0.01; // 0.0113
  const saved = (todayIn * 0.68 * 0.98) / 1e6 * 0.01; // 0.0123? -> 0.0123
  const todayTurns = 42;

  const cost: CostSummary = {
    today_cny: todayCost,
    today_turns: todayTurns,
    today_in: todayIn,
    today_out: todayOut,
    today_saved_cny: saved,
    week_cny: 0.084,
    month_cny: 0.312,
    h5_cny: 0.0068,
    session_cny: 0.0214,
    daily_budget: 20,
    monthly_budget: 200,
    budget_pct: (todayCost / 20) * 100,
    remaining_cny: 20 - todayCost,
    cache_hit_pct: 68,
    multiplier: 0.01,
    billing_mode: 'auto',
    priced: true,
  };

  const sessions: SessionSummary[] = [
    {
      session: 'cal-261217-ht4041',
      agent: 'main',
      title: 'HT4041 标定工具链与浓度拟合',
      last_active: '刚刚',
      last_active_ts: DEMO_NOW - 45,
      turns: 42,
      tool_calls: 87,
      out_tokens: 62_480,
      billed_input_tokens: 2_684_500,
      context_pct: 21.9,
      model: 'DeepSeek V4.1 Flash',
      cost_cny: 0.0214,
      agent_count: 3,
      running: true,
      active: true,
    },
    {
      session: 'obsidian-tokens-261216',
      agent: 'main',
      title: '生成 Optic Frost 三主题 Token 与组件',
      last_active: '2 小时前',
      last_active_ts: DEMO_NOW - 2 * H - 900,
      turns: 19,
      tool_calls: 34,
      out_tokens: 28_600,
      billed_input_tokens: 986_400,
      context_pct: 14.2,
      model: 'DeepSeek V4.1 Flash',
      cost_cny: 0.0082,
      agent_count: 1,
      running: false,
      active: false,
    },
    {
      session: 'weekly-report-261215',
      agent: 'main',
      title: '周报：传感器标定进展汇总',
      last_active: '昨天 18:20',
      last_active_ts: DEMO_NOW - 26 * H,
      turns: 12,
      tool_calls: 15,
      out_tokens: 14_200,
      billed_input_tokens: 512_000,
      context_pct: 9.6,
      model: '豆包 2.1 Pro',
      cost_cny: 0.0061,
      agent_count: 2,
      running: false,
      active: false,
    },
    {
      session: 'ota-proto-261213',
      agent: 'main',
      title: '固件 OTA 协议字段核对',
      last_active: '12-15 10:05',
      last_active_ts: DEMO_NOW - 52 * H,
      turns: 8,
      tool_calls: 11,
      out_tokens: 8_900,
      billed_input_tokens: 286_000,
      context_pct: 6.4,
      model: 'DeepSeek V4.1 Flash',
      cost_cny: 0.0023,
      agent_count: 1,
      running: false,
      active: false,
    },
    {
      session: 'fit-line-check-261211',
      agent: 'main',
      title: '多组浓度-AD 值线性拟合校验',
      last_active: '12-11 16:40',
      last_active_ts: DEMO_NOW - 140 * H,
      turns: 16,
      tool_calls: 22,
      out_tokens: 19_800,
      billed_input_tokens: 740_000,
      context_pct: 11.8,
      model: '豆包 2.1 Pro',
      cost_cny: 0.0094,
      agent_count: 1,
      running: false,
      active: false,
    },
  ];

  const activeAgents: AgentSummary[] = [
    {
      session_id: 'cal-261217-ht4041',
      agent_id: 'main',
      role_hint: '主智能体 · HT4041 标定工具链',
      status: 'running',
      last_active_ts: DEMO_NOW - 45,
      turns: 42,
      tool_calls: 87,
      in_tokens: 2_684_500,
      out_tokens: 62_480,
      cost_cny: 0.0214,
      context_tokens: 65_600,
      context_limit: 300_000,
      context_pct: 21.9,
      model: 'DeepSeek V4.1 Flash',
      cache_hit_pct: 68.0,
      is_main: true,
      active: true,
    },
    {
      session_id: 'cal-261217-ht4041',
      agent_id: 'sub-test-review',
      role_hint: '子智能体 · 回归测试用例审查',
      status: 'running',
      last_active_ts: DEMO_NOW - 20,
      turns: 6,
      tool_calls: 14,
      in_tokens: 218_000,
      out_tokens: 9_400,
      cost_cny: 0.0018,
      context_tokens: 112_500,
      context_limit: 300_000,
      context_pct: 37.5,
      model: 'DeepSeek V4.1 Flash',
      cache_hit_pct: 72.4,
      is_main: false,
      active: true,
    },
    {
      session_id: 'cal-261217-ht4041',
      agent_id: 'sub-docs',
      role_hint: '子智能体 · 标定说明文档整理',
      status: 'waiting',
      last_active_ts: DEMO_NOW - 380,
      turns: 3,
      tool_calls: 5,
      in_tokens: 64_000,
      out_tokens: 3_100,
      cost_cny: 0.0005,
      context_tokens: 18_200,
      context_limit: 300_000,
      context_pct: 6.1,
      model: 'DeepSeek V4.1 Flash',
      cache_hit_pct: 61.2,
      is_main: false,
      active: true,
    },
  ];

  const anomalies: AnomalyEvent[] = [
    {
      id: 101,
      session_id: 'cal-261217-ht4041',
      agent_id: 'main',
      turn_seq: 36,
      ts: DEMO_NOW - 1500,
      kind: 'loop_suspect',
      severity: 'alert',
      summary: '连续 3 次调用 read_file(cal_ht4041.cpp) 参数相同，疑似死循环烧 Token',
    },
    {
      id: 102,
      session_id: 'cal-261217-ht4041',
      agent_id: 'main',
      turn_seq: 34,
      ts: DEMO_NOW - 1980,
      kind: 'tool_error',
      severity: 'warn',
      summary: '工具报错：Exit code 1 · undefined reference to adc_to_conc',
    },
    {
      id: 103,
      session_id: 'cal-261217-ht4041',
      agent_id: 'main',
      turn_seq: 29,
      ts: DEMO_NOW - 3100,
      kind: 'compact_drop',
      severity: 'warn',
      summary: '上下文压缩：从 196.4k 回落到 48.2k（丢弃 148.2k tokens）',
    },
    {
      id: 104,
      session_id: 'cal-261217-ht4041',
      agent_id: 'sub-test-review',
      turn_seq: 2,
      ts: DEMO_NOW - 3200,
      kind: 'tool_error',
      severity: 'warn',
      summary: '工具报错：Command failed: pnpm test -- --runInBand',
    },
    {
      id: 105,
      session_id: 'cal-261217-ht4041',
      agent_id: 'main',
      turn_seq: 28,
      ts: DEMO_NOW - 3450,
      kind: 'empty_reply',
      severity: 'warn',
      summary: '第 28 轮模型返回空回复',
    },
  ];

  const totalIn = daily.reduce((a, b) => a + b.in_tok, 0);
  const totalOut = daily.reduce((a, b) => a + b.out_tok, 0);
  const totalTurns = daily.reduce((a, b) => a + b.turns, 0);
  const demoHeat = heatCells(daily);

  const spark = Array.from({ length: 14 }, (_, i) => ({
    t: -((14 - i) * 2.1),
    v: Math.round((6 + 22 * Math.abs(Math.sin(i / 2.3)) + (i % 3) * 4) * 10) / 10,
  }));

  return {
    generated_at: `${today} ${String(day.getHours()).padStart(2, '0')}:${String(day.getMinutes()).padStart(2, '0')}:${String(day.getSeconds()).padStart(2, '0')}`,
    ts: DEMO_NOW,
    model: 'DeepSeek V4.1 Flash',
    model_match: catalog[2],
    multiplier: 0.01,
    model_catalog: catalog,
    model_catalog_source: 'live',
    context_window: { system_prompt: 2400, messages: 38400, skills: 6200, tools: 18600, total_window_size: 300000, used: 65600, pct: 21.9, cached: false },
    session: {
      session: 'cal-261217-ht4041',
      agent: 'main',
      title: 'HT4041 标定工具链与浓度拟合',
      last_active: '刚刚',
      last_active_ts: DEMO_NOW - 45,
      turns: 42,
      tool_calls: 87,
      user_messages: 19,
      out_tokens: 62_480,
      billed_input_tokens: 2_684_500,
      context: {
        segments: [
          { key: 'system', name: '系统指令', tokens: 2400 },
          { key: 'tools', name: '工具定义', tokens: 18600 },
          { key: 'skills', name: '技能说明', tokens: 6200 },
          { key: 'history', name: '对话历史', tokens: 38400 },
        ],
        used: 65600,
        total: 300000,
        pct: 21.9,
        source: 'official',
        cache_hit_pct: 68,
      },
      tool_stats: demoAgentDetail().tool_stats,
      model: 'DeepSeek V4.1 Flash',
      cost_cny: 0.0214,
    },
    sessions,
    turns,
    active: { source: 'window', session: 'cal-261217-ht4041', title: 'HT4041 标定工具链与浓度拟合', is_new: false },
    settings,
    pricing,
    totals: { sessions: 5, agents: 7, est_tokens: 65_600, turns: totalTurns, tool_calls: 174 },
    trend: {
      daily: demoDailyRows(daily),
      hourly: hourlySeries().map((h) => ({ ...h, cost_cny: demoCostOf(h.in_tok, h.out_tok) })),
      top_sessions: [
        { session: 'cal-261217-ht4041', title: 'HT4041 标定工具链与浓度拟合', in_tok: 2_684_500, out_tok: 62_480, turns: 42, cost_cny: 0.0214 },
        { session: 'obsidian-tokens-261216', title: '生成 Optic Frost 三主题 Token 与组件', in_tok: 986_400, out_tok: 28_600, turns: 19, cost_cny: 0.0082 },
        { session: 'fit-line-check-261211', title: '多组浓度-AD 值线性拟合校验', in_tok: 740_000, out_tok: 19_800, turns: 16, cost_cny: 0.0094 },
        { session: 'weekly-report-261215', title: '周报：传感器标定进展汇总', in_tok: 512_000, out_tok: 14_200, turns: 12, cost_cny: 0.0061 },
      ],
      totals: { turns: totalTurns, in_tok: totalIn, out_tok: totalOut, active_days: daily.filter((d) => d.turns > 0).length },
      windows: {
        h5: { since: DEMO_NOW - 5 * H, since_label: '今天 10:32', in_tok: 1_082_000, out_tok: 72_600, turns: 17, cost_cny: 0.0068 },
        d7: { since: DEMO_NOW - 7 * 86400, since_label: '近 7 天', in_tok: 8_640_000, out_tok: 612_000, turns: 196, cost_cny: 0.142 },
        week: { since: DEMO_NOW - 4 * 86400, since_label: '周一 00:00', in_tok: 5_420_000, out_tok: 386_000, turns: 118, cost_cny: 0.084 },
      },
      compact_events: [
        {
          id: 2,
          session: 'cal-261217-ht4041',
          ts: DEMO_NOW - 3100,
          from_tokens: 196_400,
          to_tokens: 48_200,
          drop_tokens: 148_200,
          diff: {
            before_turns: 42,
            after_turns: 5,
            dropped_items: [
              { label: '工具结果 · Read TSI 8530 标定手册', tokens: 41_200, preview: 'TSI 8530 浓度标定曲线与 AD 值采样说明…' },
              { label: '工具结果 · PowerShell 导出 CSV', tokens: 28_600, preview: 'AD,浓度(ppm)\\n812,0\\n1024,10\\n…' },
            ],
            dropped_tool_files: [{ label: 'tool-results/03f2.json', tokens: 32_800, preview: 'tool-results/03f2.json · 128 KB' }],
            note: '压缩前 42 轮 → 压缩后 5 轮；丢弃 2 条历史大上下文条目 / 1 个 tool-results 文件',
          },
        },
        { id: 1, session: 'cal-261217-ht4041', ts: DEMO_NOW - 26 * H, from_tokens: 182_800, to_tokens: 46_500, drop_tokens: 136_300 },
      ],
      heatmap: demoHeat,
      day_sessions: demoDaySessions(demoHeat),
    },
    speed: { tok_s: 24.6, window_s: 95, out_tokens: 2337, sparkline: spark, spark_max: Math.max(...spark.map((p) => p.v)) },
    burn: { span_min: 28.4, d_in: 96_500, d_out: 8_200, cny_per_hour: 0.84 },
    cost,
    active_agents: activeAgents,
    anomalies,
    context_audit: demoAudit(),
    compare: demoCompare(catalog),
    tool_health: [
      { name: 'Read', calls: 76, errors: 2, error_rate: 2.6, avg_result_tokens: 2072, result_tokens: 157_515, arg_tokens: 1652, context_share: 66.8, agents: 3 },
      { name: 'PowerShell', calls: 36, errors: 4, error_rate: 11.1, avg_result_tokens: 289, result_tokens: 10_420, arg_tokens: 3693, context_share: 4.4, agents: 2 },
      { name: 'Edit', calls: 39, errors: 1, error_rate: 2.6, avg_result_tokens: 24, result_tokens: 936, arg_tokens: 27_156, context_share: 0.4, agents: 2 },
    ],
    zombie_skills: [
      { skill: 'lark-doc', est_tokens: 1840, agents: 2, last_seen: '2026-12-17 21:08', last_seen_ts: DEMO_NOW - 3600, sample_file: 'system/skills/lark-doc/SKILL.md' },
      { skill: 'pdf', est_tokens: 960, agents: 1, last_seen: '2026-12-15 14:22', last_seen_ts: DEMO_NOW - 3 * 86400, sample_file: 'system/skills/pdf/SKILL.md' },
    ],
    projects: [
      { project: 'E:\\CodeX\\dounai-powertools', calls: 142, errors: 5, error_rate: 3.5, cost_cny: 0.42, top_tool: 'Edit', top_tool_calls: 58, agents: 3, last_active_ts: DEMO_NOW },
      { project: 'E:\\CodeX\\tsi-8530-calib', calls: 36, errors: 2, error_rate: 5.6, cost_cny: 0.11, top_tool: 'Read', top_tool_calls: 19, agents: 1, last_active_ts: DEMO_NOW - 7200 },
    ],
    project_ledger: [
      {
        project: 'E:\\CodeX\\tsi-8530-calib',
        cost_cny: 0.0331,
        session_count: 3,
        turns: 66,
        tool_calls: 120,
        project_calls: 108,
        errors: 2,
        top_tool: 'Read',
        top_tool_calls: 43,
        last_active: '刚刚',
        last_active_ts: DEMO_NOW - 45,
        sessions: [
          { session: 'cal-261217-ht4041', title: 'HT4041 标定工具链与浓度拟合', agent: 'main', cost_cny: 0.0214, turns: 42, tool_calls: 87, project_calls: 81, errors: 1, last_active: '刚刚', last_active_ts: DEMO_NOW - 45, model: 'DeepSeek V4.1 Flash' },
          { session: 'fit-line-check-261211', title: '多组浓度-AD 值线性拟合校验', agent: 'main', cost_cny: 0.0094, turns: 16, tool_calls: 22, project_calls: 19, errors: 1, last_active: '12-11 16:40', last_active_ts: DEMO_NOW - 140 * H, model: '豆包 2.1 Pro' },
          { session: 'ota-proto-261213', title: '固件 OTA 协议字段核对', agent: 'main', cost_cny: 0.0023, turns: 8, tool_calls: 11, project_calls: 8, errors: 0, last_active: '12-15 10:05', last_active_ts: DEMO_NOW - 52 * H, model: 'DeepSeek V4.1 Flash' },
        ],
      },
      {
        project: 'E:\\CodeX\\dounai-powertools',
        cost_cny: 0.0082,
        session_count: 1,
        turns: 19,
        tool_calls: 34,
        project_calls: 30,
        errors: 0,
        top_tool: 'Edit',
        top_tool_calls: 12,
        last_active: '2 小时前',
        last_active_ts: DEMO_NOW - 2 * H - 900,
        sessions: [
          { session: 'obsidian-tokens-261216', title: '生成 Optic Frost 三主题 Token 与组件', agent: 'main', cost_cny: 0.0082, turns: 19, tool_calls: 34, project_calls: 30, errors: 0, last_active: '2 小时前', last_active_ts: DEMO_NOW - 2 * H - 900, model: 'DeepSeek V4.1 Flash' },
        ],
      },
    ],
    sessions_dir: 'C:\\Users\\…\\DoubaoWork\\User Data\\Default\\.sessions',
    version: '2.3.0',
    pet_intent: null,
  };
}

// ---------------------------------------------------------------------------
// 演示模式下的交互模拟（搜索 / 导出 / 保存设置 / 保存价目）
// ---------------------------------------------------------------------------

const DEMO_CORPUS: { session_id: string; agent_id: string; turn_seq: number; role: string; tools: string; content: string }[] = [
  { session_id: 'cal-261217-ht4041', agent_id: 'main', turn_seq: 32, role: 'assistant', tools: 'read_file', content: '核对 HT4041 标定表格：零点 offset=512，斜率 0.0123 %RH/AD。浓度换算 adc_to_conc 使用线性拟合 y = kx + b。' },
  { session_id: 'cal-261217-ht4041', agent_id: 'main', turn_seq: 37, role: 'assistant', tools: 'run_terminal,apply_patch', content: '修复链接错误后全量单测通过；补充回归用例 test_calibration_curve，覆盖 0%、35%、75% 三点标定。' },
  { session_id: 'obsidian-tokens-261216', agent_id: 'main', turn_seq: 11, role: 'assistant', tools: 'write_file', content: '已生成 Optic Frost 三主题 token：warm 暖瓷奶雾 / porcelain 冰瓷浅雾 / obsidian 暗曜磨砂，全部使用 RGB 三元组变量。' },
  { session_id: 'weekly-report-261215', agent_id: 'main', turn_seq: 4, role: 'assistant', tools: 'write_file', content: '本周完成 HT4041 标定工具链重构，单测 33 项全部通过；下周计划评审多组浓度-AD 值线性拟合残差。' },
  { session_id: 'ota-proto-261213', agent_id: 'main', turn_seq: 2, role: 'assistant', tools: 'read_file', content: 'OTA 协议字段核对：magic 0x48 54 34 30，版本号大端，payload 采用 CRC16-CCITT 校验。' },
  { session_id: 'fit-line-check-261211', agent_id: 'main', turn_seq: 7, role: 'assistant', tools: 'run_terminal', content: '最小二乘拟合结果：k = 0.01231，b = -6.29，R² = 0.9993，残差最大值出现在 75% 浓度点。' },
];

export function demoSearch(query: string, sessionId?: string, limit = 20): SearchHit[] {
  const q = query.trim();
  if (!q) return [];
  const lower = q.toLowerCase();
  const hits: SearchHit[] = [];
  for (const m of DEMO_CORPUS) {
    if (sessionId && m.session_id !== sessionId) continue;
    const idx = m.content.toLowerCase().indexOf(lower);
    const inTool = m.tools.toLowerCase().includes(lower);
    if (idx < 0 && !inTool) continue;
    let snippet = m.content;
    if (idx >= 0) {
      const start = Math.max(0, idx - 14);
      const end = Math.min(m.content.length, idx + q.length + 22);
      snippet = (start > 0 ? '…' : '') + m.content.slice(start, idx) + '\u0001' + m.content.slice(idx, idx + q.length) + '\u0002' + m.content.slice(idx + q.length, end) + (end < m.content.length ? '…' : '');
    }
    hits.push({ session_id: m.session_id, agent_id: m.agent_id, turn_seq: m.turn_seq, role: m.role, tools: m.tools, snippet, score: 1 });
    if (hits.length >= limit) break;
  }
  return hits;
}

export function demoExportResult(kind: 'md' | 'csv' | 'json' | 'bundle', name: string, bytes: number, content?: string): ExportResult {
  return {
    ok: true,
    path: `C:\\Users\\…\\AppData\\Local\\dounai-powertools\\exports\\${name}`,
    bytes,
    summary: kind === 'md' ? `已导出 Markdown（${bytes} 字节）` : kind === 'bundle' ? '已备份设置与价目' : `已导出报表（${bytes} 字节）`,
    content: content ?? null,
  };
}

export function demoTurnCostAfterPricingChange(pricing: PricingConfig, turns: TurnRow[], mult: number) {
  // 按最新价目重算演示轮次费用
  return turns.map((t) => {
    const { cost, saved } = calcTurnCost(t.in_tok, t.cache_in_tok, t.out_tok, pricing, mult);
    return { ...t, cost_cny: cost, saved_cny: saved, input_price: pricing.models['DeepSeek V4.1 Flash']?.input ?? 1, cache_price: pricing.models['DeepSeek V4.1 Flash']?.cache_input ?? 0.02, output_price: pricing.models['DeepSeek V4.1 Flash']?.output ?? 4 };
  });
}

export type { PricingModel };