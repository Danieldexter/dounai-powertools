//! v2.0 IPC / 存储 / 导出 共享数据类型（serde snake_case，与前端 src/types.ts 一一对应）。

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

// ---------------------------------------------------------------------------
// 豆包客户端数据（只读）
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct ContextWindow {
    #[serde(default)]
    pub system_prompt: i64,
    #[serde(default)]
    pub messages: i64,
    #[serde(default)]
    pub skills: i64,
    #[serde(default)]
    pub tools: i64,
    #[serde(default)]
    pub total_window_size: i64,
    #[serde(default)]
    pub used: i64,
    #[serde(default)]
    pub pct: Option<f64>,
    /// 是否为 2 小时内的快照回退值
    #[serde(default)]
    pub cached: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct ModelInfo {
    pub name: String,
    #[serde(default)]
    pub count: i64,
    #[serde(default)]
    pub last_seq: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct IdbScan {
    pub context_window: Option<ContextWindow>,
    pub models: Vec<ModelInfo>,
    /// conversation_id → 会话标题（来自 chat IndexedDB 的 conversation-list 记录）
    #[serde(default)]
    pub titles: std::collections::HashMap<String, String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default, PartialEq)]
pub struct CatalogItem {
    pub key: String,
    pub name: String,
    #[serde(default)]
    pub multiplier: Option<f64>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub memory_profile: Option<String>,
    #[serde(default)]
    pub context_window: Option<i64>,
    #[serde(default)]
    pub default: bool,
    #[serde(default)]
    pub active: bool,
}

// ---------------------------------------------------------------------------
// 价目 / 设置
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct PricingModel {
    #[serde(default)]
    pub input: f64,
    #[serde(default)]
    pub cache_input: f64,
    #[serde(default)]
    pub output: f64,
    #[serde(default = "default_peak_multiplier")]
    pub peak_multiplier: f64,
    #[serde(default)]
    pub estimated_base: bool,
}

fn default_peak_multiplier() -> f64 {
    2.0
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct PricingConfig {
    #[serde(default = "default_currency")]
    pub currency: String,
    #[serde(default = "default_fx_rate")]
    pub fx_rate: f64,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub models: BTreeMap<String, PricingModel>,
}

fn default_currency() -> String {
    "CNY".to_string()
}

fn default_fx_rate() -> f64 {
    7.2
}

impl PricingConfig {
    pub fn currency_symbol(&self) -> &'static str {
        if self.currency.eq_ignore_ascii_case("USD") {
            "$"
        } else {
            "¥"
        }
    }
    /// 把内部 CNY 金额换算为展示币种
    pub fn display(&self, cny: f64) -> f64 {
        if self.currency.eq_ignore_ascii_case("USD") && self.fx_rate > 0.0 {
            cny / self.fx_rate
        } else {
            cny
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct UserSettings {
    /// warm | porcelain | obsidian
    pub theme: String,
    /// 收起形态：pet | pill | dock
    pub collapsed_form: String,
    pub daily_budget: f64,
    pub monthly_budget: f64,
    pub quota_h5_budget: f64,
    pub quota_week_budget: f64,
    /// 豆包套餐额度（点）；0 = 未设置。按自然月统计消耗进度。
    #[serde(default = "default_plan_quota_points")]
    pub plan_quota_points: f64,
    /// 人民币 → 点数换算（1 元 = points_per_cny 点，默认 100，对应客户端「消耗」点数）
    #[serde(default = "default_points_per_cny")]
    pub points_per_cny: f64,
    pub budget_notify: bool,
    pub follow_doubao: bool,
    /// 随豆包工作启动：检测到 DoubaoWork.exe 运行时自动拉起面板；未运行时留在托盘待命
    #[serde(default)]
    pub follow_doubao_start: bool,
    /// 豆包工作退出时一并退出本程序（false = 仅隐藏悬浮窗，留在托盘等待豆包工作再次启动）
    #[serde(default)]
    pub follow_doubao_exit: bool,
    pub acrylic: bool,
    pub pinned_session: Option<String>,
    /// auto | peak | custom | free
    pub billing_mode: String,
    pub billing_multiplier: f64,
    /// 参考缓存命中率估算（trajectory 无显式缓存字段时）
    pub estimate_cache_hit: bool,
    pub cache_hit_rate: f64,
    /// 手动指定模型（留空 = 自动跟随客户端）
    pub model_override: Option<String>,
    pub pet_roam: bool,
    pub pet_click_through: bool,
    pub pet_click_open: bool,
    #[serde(default)]
    pub pet_muted: bool,
    /// 桌宠本地意图互动（夸奖 / 感谢 / 道歉 等触发桌宠表情）
    #[serde(default = "default_true")]
    pub pet_intent_enabled: bool,
    /// 桌宠窗口形态：stage（全屏舞台）| corner（角落小窗）
    #[serde(default = "default_pet_window_mode")]
    pub pet_window_mode: String,
    /// 桌宠舞台模式：free（自由漫步）| perch（停靠豆包顶栏）| quiet（安静陪伴）
    #[serde(default = "default_pet_stage_mode")]
    pub pet_stage_mode: String,
    /// 桌宠缩放倍数（0.4–4.0，默认 1.0）
    #[serde(default = "default_pet_scale")]
    pub pet_scale: f64,
    pub always_on_top: bool,
    /// comfortable | compact
    pub density: String,
    /// 全局 UI 缩放百分比：90 / 100 / 115 / 130（默认 115）
    #[serde(default = "default_ui_scale")]
    pub ui_scale: f64,
    pub auto_start: bool,
    pub hotkey_panel: String,
    pub hotkey_pet_click_through: String,
    /// left | right
    pub dock_edge: String,
    /// 本地估算兜底上限
    pub context_limit: i64,
    /// 桌宠 / 胶囊所在显示器（"primary" 或显示器 name）
    pub display: String,
    /// 历史保留天数（0 = 永不自动删除；默认 90）
    #[serde(default = "default_history_retention_days")]
    pub history_retention_days: i64,
    /// samples 采样最小间隔（秒；默认 45，可配置 15–3600）
    #[serde(default = "default_sample_interval_secs")]
    pub sample_interval_secs: i64,
    /// FTS 索引正文上限（字符，普通消息；默认 2000）
    #[serde(default = "default_fts_content_chars")]
    pub fts_content_chars: i64,
    /// FTS 索引正文上限（字符，tool 结果；默认 800）
    #[serde(default = "default_fts_tool_content_chars")]
    pub fts_tool_content_chars: i64,
}

fn default_history_retention_days() -> i64 {
    90
}

fn default_sample_interval_secs() -> i64 {
    45
}

fn default_fts_content_chars() -> i64 {
    2000
}

fn default_fts_tool_content_chars() -> i64 {
    800
}

fn default_plan_quota_points() -> f64 {
    9000.0
}

fn default_points_per_cny() -> f64 {
    100.0
}

fn default_ui_scale() -> f64 {
    115.0
}

impl Default for UserSettings {
    fn default() -> Self {
        Self {
            theme: "warm".into(),
            collapsed_form: "pet".into(),
            daily_budget: 20.0,
            monthly_budget: 0.0,
            quota_h5_budget: 0.0,
            quota_week_budget: 0.0,
            // 默认按豆包个人订阅「标准套餐」月度额度 9,000 点，可在设置中切档位 / 自定义
            plan_quota_points: default_plan_quota_points(),
            points_per_cny: default_points_per_cny(),
            budget_notify: true,
            follow_doubao: true,
            follow_doubao_start: false,
            follow_doubao_exit: false,
            acrylic: true,
            pinned_session: None,
            billing_mode: "auto".into(),
            billing_multiplier: 1.0,
            estimate_cache_hit: true,
            cache_hit_rate: 0.68,
            model_override: None,
            pet_roam: true,
            pet_click_through: false,
            pet_click_open: true,
            pet_muted: false,
            pet_intent_enabled: true,
            pet_window_mode: default_pet_window_mode(),
            pet_stage_mode: default_pet_stage_mode(),
            pet_scale: default_pet_scale(),
            always_on_top: true,
            density: "comfortable".into(),
            ui_scale: default_ui_scale(),
            auto_start: false,
            hotkey_panel: "Alt+Shift+P".into(),
            hotkey_pet_click_through: "Alt+Shift+W".into(),
            dock_edge: "right".into(),
            context_limit: 300000,
            display: "primary".into(),
            history_retention_days: default_history_retention_days(),
            sample_interval_secs: default_sample_interval_secs(),
            fts_content_chars: default_fts_content_chars(),
            fts_tool_content_chars: default_fts_tool_content_chars(),
        }
    }
}

// ---------------------------------------------------------------------------
// 会话解析（collector/sessions）
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct ToolStat {
    pub name: String,
    #[serde(default)]
    pub calls: i64,
    #[serde(default)]
    pub arg_tokens: i64,
    #[serde(default)]
    pub result_tokens: i64,
    /// 工具结果被判定为报错的次数（用于报错率 / Token 黑洞榜）
    #[serde(default)]
    pub errors: i64,
}

/// 单 Agent 内按项目/工作区聚合的工具调用、报错与工具分布（由工具参数中的绝对路径提取）
#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct ProjectStat {
    pub project: String,
    #[serde(default)]
    pub calls: i64,
    #[serde(default)]
    pub errors: i64,
    #[serde(default)]
    pub tools: BTreeMap<String, i64>,
}

/// 近 30 天工具健康 / Token 黑洞榜行（engine 聚合，供看板展示）
#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct ToolHealthRow {
    pub name: String,
    #[serde(default)]
    pub calls: i64,
    #[serde(default)]
    pub errors: i64,
    #[serde(default)]
    pub error_rate: f64,
    #[serde(default)]
    pub avg_result_tokens: f64,
    #[serde(default)]
    pub result_tokens: i64,
    #[serde(default)]
    pub arg_tokens: i64,
    /// 结果 Token 占全部工具结果的比例（%），即上下文污染占比
    #[serde(default)]
    pub context_share: f64,
    #[serde(default)]
    pub agents: i64,
}

/// 僵尸 Skill：近 30 天被加载进上下文却从未在工具调用参数/技能调用中出现过的技能说明
#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct ZombieSkillRow {
    pub skill: String,
    #[serde(default)]
    pub est_tokens: i64,
    #[serde(default)]
    pub agents: i64,
    #[serde(default)]
    pub last_seen: String,
    #[serde(default)]
    pub last_seen_ts: f64,
    #[serde(default)]
    pub sample_file: String,
}

/// 近 30 天项目 / 工作区维度聚合行
#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct ProjectHealthRow {
    pub project: String,
    #[serde(default)]
    pub calls: i64,
    #[serde(default)]
    pub errors: i64,
    #[serde(default)]
    pub error_rate: f64,
    #[serde(default)]
    pub cost_cny: f64,
    #[serde(default)]
    pub top_tool: String,
    #[serde(default)]
    pub top_tool_calls: i64,
    #[serde(default)]
    pub agents: i64,
    #[serde(default)]
    pub last_active_ts: f64,
}

/// 项目账单里的单个会话行（按会话主项目归并后保留完整会话费用）
#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct ProjectLedgerSession {
    pub session: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub agent: String,
    #[serde(default)]
    pub cost_cny: f64,
    #[serde(default)]
    pub turns: i64,
    #[serde(default)]
    pub tool_calls: i64,
    #[serde(default)]
    pub project_calls: i64,
    #[serde(default)]
    pub errors: i64,
    #[serde(default)]
    pub last_active: String,
    #[serde(default)]
    pub last_active_ts: f64,
    #[serde(default)]
    pub model: Option<String>,
}

/// 全部会话的项目 / 文件夹账单：项目消耗 = 该项目下所有会话消耗之和
#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct ProjectLedgerRow {
    pub project: String,
    #[serde(default)]
    pub cost_cny: f64,
    #[serde(default)]
    pub session_count: i64,
    #[serde(default)]
    pub turns: i64,
    #[serde(default)]
    pub tool_calls: i64,
    #[serde(default)]
    pub project_calls: i64,
    #[serde(default)]
    pub errors: i64,
    #[serde(default)]
    pub top_tool: String,
    #[serde(default)]
    pub top_tool_calls: i64,
    #[serde(default)]
    pub last_active: String,
    #[serde(default)]
    pub last_active_ts: f64,
    #[serde(default)]
    pub sessions: Vec<ProjectLedgerSession>,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct SysFile {
    pub name: String,
    #[serde(default)]
    pub bytes: i64,
    #[serde(default)]
    pub est_tokens: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct StepPoint {
    pub step: i64,
    #[serde(default)]
    pub assistant_tokens: i64,
    #[serde(default)]
    pub tool_tokens: i64,
    #[serde(default)]
    pub cum: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct TopItem {
    pub label: String,
    #[serde(default)]
    pub role: String,
    #[serde(default)]
    pub tokens: i64,
    #[serde(default)]
    pub preview: String,
    #[serde(default)]
    pub index: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct TimelineEntry {
    #[serde(default)]
    pub step: Option<i64>,
    #[serde(default)]
    pub index: i64,
    #[serde(default)]
    pub role: String,
    #[serde(default)]
    pub tokens: i64,
    #[serde(default)]
    pub cum_tokens: i64,
    #[serde(default)]
    pub tools: Vec<String>,
    #[serde(default)]
    pub preview: String,
}

/// 单个 Agent 的解析结果（会话目录下 `agents/<aid>/`）
#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct AgentInfo {
    pub agent: String,
    pub session: String,
    #[serde(default)]
    pub traj_path: String,
    #[serde(default)]
    pub last_active: String,
    #[serde(default)]
    pub last_active_ts: f64,
    #[serde(default)]
    pub traj_bytes: i64,
    #[serde(default)]
    pub assistant_turns: i64,
    #[serde(default)]
    pub user_messages: i64,
    #[serde(default)]
    pub tool_result_messages: i64,
    #[serde(default)]
    pub tool_calls: i64,
    #[serde(default)]
    pub images: i64,
    #[serde(default)]
    pub model_out_tokens: i64,
    #[serde(default)]
    pub billed_input_tokens: i64,
    #[serde(default)]
    pub cache_read_tokens: i64,
    #[serde(default)]
    pub conversation_tokens: i64,
    #[serde(default)]
    pub context_tokens: i64,
    #[serde(default)]
    pub context_limit: i64,
    #[serde(default)]
    pub context_pct: Option<f64>,
    #[serde(default)]
    pub sys_files: Vec<SysFile>,
    #[serde(default)]
    pub tool_result_files: Vec<SysFile>,
    #[serde(default)]
    pub tool_stats: Vec<ToolStat>,
    #[serde(default)]
    pub steps: Vec<StepPoint>,
    #[serde(default)]
    pub cum_curve: Vec<i64>,
    #[serde(default)]
    pub top_items: Vec<TopItem>,
    #[serde(default)]
    pub timeline: Vec<TimelineEntry>,
    #[serde(default)]
    pub role_hint: String,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub cost_cny: f64,
    /// 扫描中记录到疑似“调用 Skill / 读取 SKILL.md”的参数特征（供僵尸 Skill 交叉比对）
    #[serde(default)]
    pub skill_hits: Vec<String>,
    /// 按项目/工作区聚合的工具调用与报错
    #[serde(default)]
    pub project_stats: Vec<ProjectStat>,
}

// ---------------------------------------------------------------------------
// SQLite 增量索引
// ---------------------------------------------------------------------------

/// 压缩前被裁掉的大上下文条目（来自旧状态的 top_items / tool-results 文件）
#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct CompactDiffItem {
    pub label: String,
    #[serde(default)]
    pub tokens: i64,
    #[serde(default)]
    pub preview: String,
}

/// 压缩前后 Diff 摘要：帮助复盘“失忆”丢了什么
#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct CompactDiff {
    #[serde(default)]
    pub before_turns: i64,
    #[serde(default)]
    pub after_turns: i64,
    #[serde(default)]
    pub dropped_items: Vec<CompactDiffItem>,
    #[serde(default)]
    pub dropped_tool_files: Vec<CompactDiffItem>,
    #[serde(default)]
    pub note: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct CompactEvent {
    #[serde(default)]
    pub id: i64,
    pub session: String,
    pub ts: f64,
    pub from_tokens: i64,
    pub to_tokens: i64,
    pub drop_tokens: i64,
    #[serde(default)]
    pub diff: Option<CompactDiff>,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct TurnDbRow {
    pub session_id: String,
    #[serde(default)]
    pub agent: String,
    pub seq: i64,
    pub ts: f64,
    #[serde(default)]
    pub in_tok: i64,
    #[serde(default)]
    pub out_tok: i64,
    #[serde(default)]
    pub cache_in_tok: i64,
    #[serde(default)]
    pub cache_explicit: bool,
    #[serde(default)]
    pub tools: i64,
    #[serde(default)]
    pub tool_list: Vec<(String, i64)>,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub flags: Vec<String>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub errored: bool,
}

/// 写入 turns_v2 的新轮次（解析产物）
#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct NewTurn {
    pub seq: i64,
    pub ts: f64,
    pub in_tok: i64,
    pub out_tok: i64,
    pub cache_in_tok: i64,
    pub cache_explicit: bool,
    pub tools: i64,
    pub tool_list: Vec<(String, i64)>,
    pub summary: String,
    pub flags: Vec<String>,
    pub model: Option<String>,
    pub errored: bool,
}

/// 待写入 FTS5 的消息
#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct FtsMessage {
    pub session_id: String,
    pub agent_id: String,
    pub turn_seq: i64,
    pub role: String,
    pub tools: String,
    pub content: String,
    /// 消息时间戳（unix 秒，用于历史保留策略按天清理；0 = 未知/永不自动清理）
    #[serde(default)]
    pub ts: f64,
}

/// FTS 索引正文截断上限（字符）：普通消息默认 2000，tool 结果默认 800，均可通过设置调整。
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct FtsLimits {
    pub msg_chars: usize,
    pub tool_chars: usize,
}

impl Default for FtsLimits {
    fn default() -> Self {
        Self { msg_chars: 2000, tool_chars: 800 }
    }
}

impl FtsLimits {
    pub fn from_chars(msg: i64, tool: i64) -> Self {
        Self {
            msg_chars: msg.clamp(200, 8000) as usize,
            tool_chars: tool.clamp(100, 8000) as usize,
        }
    }

    pub fn cap_for(&self, role: &str) -> usize {
        if role == "tool" {
            self.tool_chars
        } else {
            self.msg_chars
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct AgentSummary {
    pub session_id: String,
    pub agent_id: String,
    #[serde(default)]
    pub role_hint: String,
    /// running | waiting | idle
    pub status: String,
    #[serde(default)]
    pub last_active_ts: f64,
    #[serde(default)]
    pub turns: i64,
    #[serde(default)]
    pub tool_calls: i64,
    #[serde(default)]
    pub in_tokens: i64,
    #[serde(default)]
    pub out_tokens: i64,
    #[serde(default)]
    pub cost_cny: f64,
    #[serde(default)]
    pub context_tokens: i64,
    #[serde(default)]
    pub context_limit: i64,
    #[serde(default)]
    pub context_pct: Option<f64>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub cache_hit_pct: Option<f64>,
    #[serde(default)]
    pub is_main: bool,
    #[serde(default)]
    pub active: bool,
}

// ---------------------------------------------------------------------------
// 异常 / 体检 / 比价 / 搜索 / 导出
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct AnomalyEvent {
    #[serde(default)]
    pub id: i64,
    #[serde(default)]
    pub session_id: String,
    #[serde(default)]
    pub agent_id: String,
    #[serde(default)]
    pub turn_seq: i64,
    #[serde(default)]
    pub ts: f64,
    /// tool_error | empty_reply | loop_suspect | compact_drop | model_unpriced
    pub kind: String,
    /// warn | alert
    pub severity: String,
    #[serde(default)]
    pub summary: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct AuditSuspect {
    /// tool_result | memory | message | sysfile
    pub kind: String,
    pub label: String,
    #[serde(default)]
    pub tokens: i64,
    #[serde(default)]
    pub pct: f64,
    #[serde(default)]
    pub detail: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct ContextAuditReport {
    pub session_id: String,
    #[serde(default)]
    pub agent_id: String,
    #[serde(default)]
    pub total_tokens: i64,
    #[serde(default)]
    pub context_pct: Option<f64>,
    #[serde(default)]
    pub suspects: Vec<AuditSuspect>,
    #[serde(default)]
    pub suggestions: Vec<String>,
    #[serde(default)]
    pub loops: i64,
    #[serde(default)]
    pub errors: i64,
    #[serde(default)]
    pub compacts: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct ModelCostComparison {
    pub key: String,
    pub name: String,
    #[serde(default)]
    pub multiplier: Option<f64>,
    #[serde(default)]
    pub cost_cny: f64,
    #[serde(default)]
    pub delta_cny: f64,
    #[serde(default)]
    pub is_current: bool,
    #[serde(default)]
    pub note: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct SearchHit {
    pub session_id: String,
    pub agent_id: String,
    pub turn_seq: i64,
    pub role: String,
    #[serde(default)]
    pub tools: String,
    /// 片段中 `\u{1}` 为高亮开始、`\u{2}` 为高亮结束
    pub snippet: String,
    #[serde(default)]
    pub score: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct ExportResult {
    pub ok: bool,
    #[serde(default)]
    pub path: String,
    #[serde(default)]
    pub bytes: usize,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub content: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct MdExportOptions {
    #[serde(default = "default_true")]
    pub include_tools: bool,
    #[serde(default = "default_true")]
    pub fold_tool_output: bool,
    #[serde(default = "default_true")]
    pub include_stats: bool,
    #[serde(default)]
    pub agent: Option<String>,
}

impl Default for MdExportOptions {
    fn default() -> Self {
        Self { include_tools: true, fold_tool_output: true, include_stats: true, agent: None }
    }
}

fn default_true() -> bool {
    true
}

fn default_pet_window_mode() -> String {
    "stage".into()
}

fn default_pet_stage_mode() -> String {
    "free".into()
}

fn default_pet_scale() -> f64 {
    1.0
}

// ---------------------------------------------------------------------------
// 快照契约（`dounai://snapshot` / `get_snapshot`）
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct Segment {
    pub key: String,
    pub name: String,
    pub tokens: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct ContextView {
    pub segments: Vec<Segment>,
    pub used: i64,
    pub total: i64,
    pub pct: Option<f64>,
    /// official | cached_official | estimate
    pub source: String,
    #[serde(default)]
    pub cache_hit_pct: Option<f64>,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct SessionPayload {
    pub session: String,
    pub agent: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub last_active: String,
    #[serde(default)]
    pub last_active_ts: f64,
    #[serde(default)]
    pub turns: i64,
    #[serde(default)]
    pub tool_calls: i64,
    #[serde(default)]
    pub user_messages: i64,
    #[serde(default)]
    pub out_tokens: i64,
    #[serde(default)]
    pub billed_input_tokens: i64,
    #[serde(default)]
    pub context: ContextView,
    #[serde(default)]
    pub tool_stats: Vec<ToolStat>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub cost_cny: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct SessionSummary {
    pub session: String,
    #[serde(default)]
    pub agent: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub last_active: String,
    #[serde(default)]
    pub last_active_ts: f64,
    #[serde(default)]
    pub turns: i64,
    #[serde(default)]
    pub tool_calls: i64,
    #[serde(default)]
    pub out_tokens: i64,
    #[serde(default)]
    pub billed_input_tokens: i64,
    #[serde(default)]
    pub context_pct: Option<f64>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub cost_cny: f64,
    #[serde(default)]
    pub agent_count: i64,
    #[serde(default)]
    pub running: bool,
    #[serde(default)]
    pub active: bool,
    /// 该会话下全部 Agent（含子智能体）合并后的工具统计（按 result_tokens 降序取前 12），
    /// 供战报卡「今日最常工具」按当日会话汇总，不再只看当前选中的单个会话
    #[serde(default)]
    pub tool_stats: Vec<ToolStat>,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct ActiveSession {
    /// pinned | window | latest | new_chat | none
    pub source: String,
    #[serde(default)]
    pub session: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub is_new: bool,
}

/// 明细页轮次（含透明计费拆解）
#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct TurnRow {
    pub seq: i64,
    pub ts: f64,
    pub in_tok: i64,
    pub out_tok: i64,
    #[serde(default)]
    pub cache_in_tok: i64,
    #[serde(default)]
    pub cache_hit_pct: Option<f64>,
    #[serde(default)]
    pub tools: i64,
    #[serde(default)]
    pub tool_list: Vec<(String, i64)>,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub flags: Vec<String>,
    #[serde(default)]
    pub errored: bool,
    #[serde(default)]
    pub cost_cny: f64,
    #[serde(default)]
    pub saved_cny: f64,
    #[serde(default)]
    pub estimated_cache: bool,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub multiplier: f64,
    #[serde(default)]
    pub input_price: f64,
    #[serde(default)]
    pub cache_price: f64,
    #[serde(default)]
    pub output_price: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct DailyRow {
    pub day: String,
    #[serde(default)]
    pub model: String,
    pub in_tok: i64,
    pub out_tok: i64,
    pub turns: i64,
    /// 按当前模型价目估算的当日费用（CNY），由 engine 填充
    #[serde(default)]
    pub cost_cny: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct HourlyRow {
    pub h: i64,
    pub in_tok: i64,
    pub out_tok: i64,
    pub turns: i64,
    /// 按当前模型价目估算的该小时费用（CNY），由 engine 填充
    #[serde(default)]
    pub cost_cny: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct TopSessionRow {
    pub session: String,
    #[serde(default)]
    pub title: Option<String>,
    pub in_tok: i64,
    pub out_tok: i64,
    pub turns: i64,
    #[serde(default)]
    pub cost_cny: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct TrendTotals {
    pub turns: i64,
    pub in_tok: i64,
    pub out_tok: i64,
    pub active_days: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct WindowInfo {
    pub since: f64,
    pub since_label: String,
    pub in_tok: i64,
    pub out_tok: i64,
    pub turns: i64,
    pub cost_cny: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct HeatCell {
    pub day: String,
    pub tokens: i64,
    pub cost_cny: f64,
    pub turns: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct TrendData {
    pub daily: Vec<DailyRow>,
    pub hourly: Vec<HourlyRow>,
    pub top_sessions: Vec<TopSessionRow>,
    pub totals: TrendTotals,
    pub windows: BTreeMap<String, WindowInfo>,
    pub compact_events: Vec<CompactEvent>,
    pub heatmap: Vec<HeatCell>,
    /// 近 12 周按「日期 × 会话」聚合，用于热力图点击筛选当日会话
    #[serde(default)]
    pub day_sessions: Vec<DaySessionRow>,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct DaySessionRow {
    pub day: String,
    pub session: String,
    #[serde(default)]
    pub title: Option<String>,
    pub in_tok: i64,
    pub out_tok: i64,
    pub turns: i64,
    #[serde(default)]
    pub cost_cny: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct SpeedPoint {
    pub t: f64,
    pub v: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct SpeedInfo {
    pub tok_s: f64,
    pub window_s: i64,
    pub out_tokens: i64,
    pub sparkline: Vec<SpeedPoint>,
    #[serde(default)]
    pub spark_max: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct BurnInfo {
    pub span_min: f64,
    pub d_in: i64,
    pub d_out: i64,
    pub cny_per_hour: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct CostSummary {
    pub today_cny: f64,
    pub today_turns: i64,
    pub today_in: i64,
    pub today_out: i64,
    pub today_saved_cny: f64,
    pub week_cny: f64,
    pub month_cny: f64,
    pub h5_cny: f64,
    pub session_cny: f64,
    pub daily_budget: f64,
    pub monthly_budget: f64,
    pub budget_pct: Option<f64>,
    pub remaining_cny: f64,
    pub cache_hit_pct: Option<f64>,
    pub multiplier: f64,
    pub billing_mode: String,
    pub priced: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct Totals {
    pub sessions: i64,
    pub agents: i64,
    pub est_tokens: i64,
    pub turns: i64,
    pub tool_calls: i64,
}

/// 桌宠意图事件：由本地规则从新到达的用户短句识别，只携带类型与置信度，不携带原文。
#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct PetIntentEvent {
    /// 引擎内单调递增的序号，前端据此去重（只触发一次）
    #[serde(default)]
    pub id: i64,
    #[serde(default)]
    pub ts: f64,
    /// praise | thanks | greet | scold | question
    pub kind: String,
    #[serde(default)]
    pub confidence: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct SnapshotPayload {
    pub generated_at: String,
    pub ts: f64,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub model_match: Option<CatalogItem>,
    #[serde(default)]
    pub multiplier: f64,
    #[serde(default)]
    pub model_catalog: Vec<CatalogItem>,
    #[serde(default)]
    pub model_catalog_source: String,
    #[serde(default)]
    pub context_window: Option<ContextWindow>,
    #[serde(default)]
    pub session: Option<SessionPayload>,
    #[serde(default)]
    pub sessions: Vec<SessionSummary>,
    #[serde(default)]
    pub turns: Vec<TurnRow>,
    #[serde(default)]
    pub active: ActiveSession,
    pub settings: UserSettings,
    pub pricing: PricingConfig,
    #[serde(default)]
    pub totals: Totals,
    #[serde(default)]
    pub trend: TrendData,
    #[serde(default)]
    pub speed: SpeedInfo,
    #[serde(default)]
    pub burn: BurnInfo,
    #[serde(default)]
    pub cost: CostSummary,
    #[serde(default)]
    pub active_agents: Vec<AgentSummary>,
    #[serde(default)]
    pub anomalies: Vec<AnomalyEvent>,
    #[serde(default)]
    pub context_audit: Option<ContextAuditReport>,
    #[serde(default)]
    pub compare: Vec<ModelCostComparison>,
    /// 近 30 天工具健康 / Token 黑洞榜
    #[serde(default)]
    pub tool_health: Vec<ToolHealthRow>,
    /// 近 30 天僵尸 Skill 体检
    #[serde(default)]
    pub zombie_skills: Vec<ZombieSkillRow>,
    /// 近 30 天项目 / 工作区维度聚合
    #[serde(default)]
    pub projects: Vec<ProjectHealthRow>,
    /// 全部会话的文件夹项目账单（项目消耗 = 该项目下所有会话消耗之和）
    #[serde(default)]
    pub project_ledger: Vec<ProjectLedgerRow>,
    #[serde(default)]
    pub sessions_dir: String,
    #[serde(default)]
    pub version: String,
    /// 最近一次检测到的桌宠意图（同一事件在后续快照中保持不变，由 id 去重）
    #[serde(default)]
    pub pet_intent: Option<PetIntentEvent>,
}