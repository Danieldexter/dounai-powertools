// Doubao Powertools v2 — 与 src-tauri/core/src/types.rs 一一对应的 IPC 数据类型（serde snake_case）

export type ThemeName = 'warm' | 'porcelain' | 'obsidian';
export type PanelTab = 'overview' | 'turns' | 'trends' | 'settings';
export type WindowMode = 'pet' | 'pet_corner' | 'pill' | 'dock' | 'panel' | 'dashboard';
export type RangeKey = 'today' | '7d' | '30d' | 'all';

export interface ContextWindow {
  system_prompt: number;
  messages: number;
  skills: number;
  tools: number;
  total_window_size: number;
  used: number;
  pct: number | null;
  cached: boolean;
}

export interface ModelInfo {
  name: string;
  count: number;
  last_seq: number;
}

export interface CatalogItem {
  key: string;
  name: string;
  multiplier: number | null;
  tags: string[];
  note: string;
  memory_profile: string | null;
  context_window: number | null;
  default: boolean;
  active: boolean;
}

export interface PricingModel {
  input: number;
  cache_input: number;
  output: number;
  peak_multiplier: number;
  estimated_base: boolean;
}

export interface PricingConfig {
  currency: 'CNY' | 'USD' | string;
  fx_rate: number;
  note: string;
  models: Record<string, PricingModel>;
}

export interface UserSettings {
  theme: ThemeName | string;
  collapsed_form: 'pet' | 'pill' | 'dock' | string;
  daily_budget: number;
  monthly_budget: number;
  quota_h5_budget: number;
  quota_week_budget: number;
  /** 豆包套餐额度（点）；0 = 未设置，按自然月统计消耗 */
  plan_quota_points: number;
  /** 人民币 → 点数换算（1 元 = points_per_cny 点，默认 100） */
  points_per_cny: number;
  budget_notify: boolean;
  follow_doubao: boolean;
  /** 随豆包工作启动：检测到 DoubaoWork.exe 时自动唤出面板，未运行时托盘待命 */
  follow_doubao_start?: boolean;
  /** 豆包工作退出时一并退出本程序（false = 仅隐藏悬浮窗，留在托盘） */
  follow_doubao_exit?: boolean;
  acrylic: boolean;
  pinned_session: string | null;
  billing_mode: 'auto' | 'peak' | 'custom' | 'free' | string;
  billing_multiplier: number;
  estimate_cache_hit: boolean;
  cache_hit_rate: number;
  model_override: string | null;
  pet_roam: boolean;
  pet_click_through: boolean;
  pet_click_open: boolean;
  pet_muted?: boolean;
  /** 桌宠本地意图互动开关（默认开启） */
  pet_intent_enabled?: boolean;
  /** 桌宠窗口形态：stage 全屏舞台 / corner 角落小窗 */
  pet_window_mode?: 'stage' | 'corner' | string;
  /** 桌宠舞台模式：free 自由漫步 / perch 停靠豆包顶栏 / quiet 安静陪伴 */
  pet_stage_mode?: 'free' | 'perch' | 'quiet' | string;
  /** 桌宠缩放 ≥ 0.4（默认 1.0，放大不设上限） */
  pet_scale?: number;
  always_on_top: boolean;
  /** 全局 UI 缩放百分比：90 / 100 / 115 / 130，默认 115 */
  ui_scale: number;
  density: 'comfortable' | 'compact' | string;
  auto_start: boolean;
  hotkey_panel: string;
  hotkey_pet_click_through: string;
  dock_edge: 'left' | 'right' | string;
  context_limit: number;
  display: string;
}

export interface ToolStat {
  name: string;
  calls: number;
  arg_tokens: number;
  result_tokens: number;
  errors?: number;
}

export interface CompactDiffItem {
  label: string;
  tokens: number;
  preview: string;
}

export interface CompactDiff {
  before_turns: number;
  after_turns: number;
  dropped_items: CompactDiffItem[];
  dropped_tool_files: CompactDiffItem[];
  note: string;
}

export interface ToolHealthRow {
  name: string;
  calls: number;
  errors: number;
  error_rate: number;
  avg_result_tokens: number;
  result_tokens: number;
  arg_tokens: number;
  context_share: number;
  agents: number;
}

export interface ZombieSkillRow {
  skill: string;
  est_tokens: number;
  agents: number;
  last_seen: string;
  last_seen_ts: number;
  sample_file: string;
}

export interface ProjectHealthRow {
  project: string;
  calls: number;
  errors: number;
  error_rate: number;
  cost_cny: number;
  top_tool: string;
  top_tool_calls: number;
  agents: number;
  last_active_ts: number;
}

export interface ProjectLedgerSession {
  session: string;
  title: string | null;
  agent: string;
  cost_cny: number;
  turns: number;
  tool_calls: number;
  project_calls: number;
  errors: number;
  last_active: string;
  last_active_ts: number;
  model: string | null;
}

export interface ProjectLedgerRow {
  project: string;
  cost_cny: number;
  session_count: number;
  turns: number;
  tool_calls: number;
  project_calls: number;
  errors: number;
  top_tool: string;
  top_tool_calls: number;
  last_active: string;
  last_active_ts: number;
  sessions: ProjectLedgerSession[];
}

export interface SysFile {
  name: string;
  bytes: number;
  est_tokens: number;
}

export interface StepPoint {
  step: number;
  assistant_tokens: number;
  tool_tokens: number;
  cum: number;
}

export interface TopItem {
  label: string;
  role: string;
  tokens: number;
  preview: string;
  index: number;
}

export interface TimelineEntry {
  step: number | null;
  index: number;
  role: string;
  tokens: number;
  cum_tokens: number;
  tools: string[];
  preview: string;
}

export interface AgentInfo {
  agent: string;
  session: string;
  traj_path: string;
  last_active: string;
  last_active_ts: number;
  traj_bytes: number;
  assistant_turns: number;
  user_messages: number;
  tool_result_messages: number;
  tool_calls: number;
  images: number;
  model_out_tokens: number;
  billed_input_tokens: number;
  conversation_tokens: number;
  context_tokens: number;
  context_limit: number;
  context_pct: number | null;
  sys_files: SysFile[];
  tool_result_files: SysFile[];
  tool_stats: ToolStat[];
  steps: StepPoint[];
  cum_curve: number[];
  top_items: TopItem[];
  timeline: TimelineEntry[];
  role_hint: string;
  model: string | null;
  cost_cny: number;
  cache_read_tokens?: number;
  skill_hits?: string[];
  project_stats?: { project: string; calls: number; errors: number; tools: Record<string, number> }[];
}

export interface CompactEvent {
  id: number;
  session: string;
  ts: number;
  from_tokens: number;
  to_tokens: number;
  drop_tokens: number;
  diff?: CompactDiff | null;
}

export interface AgentSummary {
  session_id: string;
  agent_id: string;
  role_hint: string;
  status: 'running' | 'waiting' | 'idle' | string;
  last_active_ts: number;
  turns: number;
  tool_calls: number;
  in_tokens: number;
  out_tokens: number;
  cost_cny: number;
  context_tokens?: number;
  context_limit?: number;
  context_pct?: number | null;
  model?: string | null;
  cache_hit_pct?: number | null;
  is_main: boolean;
  active: boolean;
}

export interface AnomalyEvent {
  id: number;
  session_id: string;
  agent_id: string;
  turn_seq: number;
  ts: number;
  kind: 'tool_error' | 'empty_reply' | 'loop_suspect' | 'compact_drop' | 'model_unpriced' | string;
  severity: 'warn' | 'alert' | string;
  summary: string;
}

export interface AuditSuspect {
  kind: 'tool_result' | 'memory' | 'message' | 'sysfile' | string;
  label: string;
  tokens: number;
  pct: number;
  detail: string;
}

export interface ContextAuditReport {
  session_id: string;
  agent_id: string;
  total_tokens: number;
  context_pct: number | null;
  suspects: AuditSuspect[];
  suggestions: string[];
  loops: number;
  errors: number;
  compacts: number;
}

export interface ModelCostComparison {
  key: string;
  name: string;
  multiplier: number | null;
  cost_cny: number;
  delta_cny: number;
  is_current: boolean;
  note: string;
}

export interface SearchHit {
  session_id: string;
  agent_id: string;
  turn_seq: number;
  role: string;
  tools: string;
  /** 片段中 \u0001 为高亮开始、\u0002 为高亮结束 */
  snippet: string;
  score: number;
}

export interface ExportResult {
  ok: boolean;
  path: string;
  bytes: number;
  summary: string;
  content: string | null;
}

export interface MdExportOptions {
  include_tools: boolean;
  fold_tool_output: boolean;
  include_stats: boolean;
  agent?: string | null;
}

export interface Segment {
  key: string;
  name: string;
  tokens: number;
}

export interface ContextView {
  segments: Segment[];
  used: number;
  total: number;
  pct: number | null;
  source: 'official' | 'cached_official' | 'estimate' | string;
  cache_hit_pct: number | null;
}

export interface SessionPayload {
  session: string;
  agent: string;
  title: string | null;
  last_active: string;
  last_active_ts: number;
  turns: number;
  tool_calls: number;
  user_messages: number;
  out_tokens: number;
  billed_input_tokens: number;
  context: ContextView;
  tool_stats: ToolStat[];
  model: string | null;
  cost_cny: number;
}

export interface SessionSummary {
  session: string;
  agent: string;
  title: string | null;
  last_active: string;
  last_active_ts: number;
  turns: number;
  tool_calls: number;
  out_tokens: number;
  billed_input_tokens: number;
  context_pct: number | null;
  model: string | null;
  cost_cny: number;
  agent_count: number;
  running: boolean;
  active: boolean;
  /** 该会话全部 Agent（含子智能体）合并后的工具统计（按 result_tokens 降序取前 12） */
  tool_stats?: ToolStat[];
}

export interface ActiveSession {
  source: 'pinned' | 'window' | 'latest' | 'new_chat' | 'none' | string;
  session: string | null;
  title: string | null;
  is_new: boolean;
}

export interface TurnRow {
  seq: number;
  ts: number;
  in_tok: number;
  out_tok: number;
  cache_in_tok: number;
  cache_hit_pct: number | null;
  tools: number;
  tool_list: [string, number][];
  summary: string;
  flags: string[];
  errored: boolean;
  cost_cny: number;
  saved_cny: number;
  estimated_cache: boolean;
  model: string | null;
  multiplier: number;
  input_price: number;
  cache_price: number;
  output_price: number;
}

export interface DailyRow {
  day: string;
  model: string;
  in_tok: number;
  out_tok: number;
  turns: number;
  cost_cny?: number;
}

export interface HourlyRow {
  h: number;
  in_tok: number;
  out_tok: number;
  turns: number;
  cost_cny?: number;
}

export interface DaySessionRow {
  day: string;
  session: string;
  title?: string | null;
  in_tok: number;
  out_tok: number;
  turns: number;
  cost_cny?: number;
}

export interface TopSessionRow {
  session: string;
  title: string | null;
  in_tok: number;
  out_tok: number;
  turns: number;
  cost_cny: number;
}

export interface TrendTotals {
  turns: number;
  in_tok: number;
  out_tok: number;
  active_days: number;
}

export interface WindowInfo {
  since: number;
  since_label: string;
  in_tok: number;
  out_tok: number;
  turns: number;
  cost_cny: number;
}

export interface HeatCell {
  day: string;
  tokens: number;
  cost_cny: number;
  turns: number;
}

export interface TrendData {
  daily: DailyRow[];
  hourly: HourlyRow[];
  top_sessions: TopSessionRow[];
  totals: TrendTotals;
  windows: Record<string, WindowInfo>;
  compact_events: CompactEvent[];
  heatmap: HeatCell[];
  day_sessions?: DaySessionRow[];
}

export interface SpeedPoint {
  t: number;
  v: number;
}

export interface SpeedInfo {
  tok_s: number;
  window_s: number;
  out_tokens: number;
  sparkline: SpeedPoint[];
  spark_max: number;
}

export interface BurnInfo {
  span_min: number;
  d_in: number;
  d_out: number;
  cny_per_hour: number;
}

export interface CostSummary {
  today_cny: number;
  today_turns: number;
  today_in: number;
  today_out: number;
  today_saved_cny: number;
  week_cny: number;
  month_cny: number;
  h5_cny: number;
  session_cny: number;
  daily_budget: number;
  monthly_budget: number;
  budget_pct: number | null;
  remaining_cny: number;
  cache_hit_pct: number | null;
  multiplier: number;
  billing_mode: string;
  priced: boolean;
}

export interface Totals {
  sessions: number;
  agents: number;
  est_tokens: number;
  turns: number;
  tool_calls: number;
}

export interface SnapshotPayload {
  generated_at: string;
  ts: number;
  model: string | null;
  model_match: CatalogItem | null;
  multiplier: number;
  model_catalog: CatalogItem[];
  model_catalog_source: string;
  context_window: ContextWindow | null;
  session: SessionPayload | null;
  sessions: SessionSummary[];
  turns: TurnRow[];
  active: ActiveSession;
  settings: UserSettings;
  pricing: PricingConfig;
  totals: Totals;
  trend: TrendData;
  speed: SpeedInfo;
  burn: BurnInfo;
  cost: CostSummary;
  active_agents: AgentSummary[];
  anomalies: AnomalyEvent[];
  context_audit: ContextAuditReport | null;
  compare: ModelCostComparison[];
  tool_health?: ToolHealthRow[];
  zombie_skills?: ZombieSkillRow[];
  projects?: ProjectHealthRow[];
  project_ledger?: ProjectLedgerRow[];
  sessions_dir: string;
  version: string;
  /** 本地规则检测到的用户意图（仅类型+置信度，不含原文；id 递增用于去重） */
  pet_intent?: PetIntentEvent | null;
}

export interface PetIntentEvent {
  id: number;
  ts: number;
  kind: 'praise' | 'thanks' | 'greet' | 'scold' | 'question' | string;
  confidence: number;
}

export interface Toast {
  id: number;
  kind: 'info' | 'success' | 'warn' | 'error';
  text: string;
}