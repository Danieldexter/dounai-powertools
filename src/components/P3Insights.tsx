import { invoke } from '@tauri-apps/api/core';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeftRight, ArrowUpRight, Check, ChevronDown, ChevronRight, Copy, Download, Flame, FolderOpen, FolderTree, Layers, Lightbulb, ShieldAlert, Sparkles, Swords, X } from 'lucide-react';
import type { AgentInfo, SnapshotPayload } from '../types';
import { getAgentDetail, isTauri } from '../lib/api';
import { compactTok, fmtInt, fmtPoints, money, pointsOf, sessionLabel } from '../lib/format';
import { usePowertoolsStore } from '../store/usePowertoolsStore';
import idleArt from '../../assets/pet/2d5/source/idle.png';

function EmptyHint({ text }: { text: string }) {
  return (
    <div className="glass-inset tiny t-muted" style={{ padding: '14px 12px', lineHeight: 1.6 }}>
      {text}
    </div>
  );
}

/** 近 30 天工具健康 / Token 黑洞榜 */
export function ToolHealthCard({ snapshot }: { snapshot: SnapshotPayload }) {
  const rows = snapshot.tool_health ?? [];
  const maxRes = Math.max(...rows.map((r) => r.result_tokens), 1);
  const totalErrors = rows.reduce((a, r) => a + r.errors, 0);
  return (
    <div className="glass-card" style={{ padding: '12px 14px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 9 }}>
      <div className="row-between" style={{ marginBottom: 0, gap: 8, flexWrap: 'wrap', rowGap: 2 }}>
        <div className="row gap-6">
          <Flame size={14} className="t-coral" />
          <span style={{ fontWeight: 700, fontSize: '1.06rem', whiteSpace: 'nowrap' }}>工具健康 · Token 黑洞榜</span>
        </div>
        <span className="tiny t-muted">近 30 天 · 报错 {fmtInt(totalErrors)} 次</span>
      </div>
      {rows.length === 0 ? (
        <EmptyHint text="暂无工具调用统计数据；触发几次对话或工具调用后再来查看。" />
      ) : (
        <div className="th-list">
          {rows.slice(0, 6).map((r, i) => (
            <div key={r.name} className="glass-inset" style={{ padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div className="row-between gap-8">
                <span className="row gap-6" style={{ minWidth: 0 }}>
                  <span className="mono tiny t-muted" style={{ width: 14, flex: 'none' }}>{i + 1}</span>
                  <span style={{ fontWeight: 700, fontSize: '0.92rem' }} className="truncate" title={r.name}>{r.name}</span>
                  {r.errors > 0 && (
                    <span className="chip" style={{ height: 18, fontSize: '0.78rem', color: 'rgb(var(--coral-rgb))', background: 'rgb(var(--coral-rgb) / 0.12)', flex: 'none' }} title={`${r.errors} 次报错 / ${r.calls} 次调用`}>
                      报错率 {r.error_rate.toFixed(1)}%
                    </span>
                  )}
                </span>
                <span className="mono tiny" style={{ fontWeight: 700, flex: 'none' }} title={`共 ${fmtInt(r.result_tokens)} tok`}>
                  {compactTok(r.result_tokens)} <span className="t-muted" style={{ fontWeight: 500 }}>tok</span>
                </span>
              </div>
              <div style={{ height: 4, borderRadius: 2, background: 'rgb(var(--ink-rgb) / 0.07)', overflow: 'hidden' }}>
                <div style={{ width: `${Math.max(3, (r.result_tokens / maxRes) * 100)}%`, height: '100%', borderRadius: 2, background: i === 0 ? 'rgb(var(--coral-rgb))' : 'rgb(var(--coral-rgb) / 0.45)' }} />
              </div>
              <div className="row-between tiny t-muted">
                <span>{r.calls} 次调用 · 均 {fmtInt(r.avg_result_tokens)} tok/次</span>
                <span>占工具结果 {r.context_share.toFixed(1)}% · {r.agents} 个 Agent</span>
              </div>
            </div>
          ))}
        </div>
      )}
      <div className="tiny t-muted">按工具结果 Token 排序 · 本机轨迹统计</div>
    </div>
  );
}

/** 僵尸 Skill 体检：被加载进上下文却从未触发 */
export function ZombieSkillCard({ snapshot }: { snapshot: SnapshotPayload }) {
  const rows = snapshot.zombie_skills ?? [];
  const totalTok = rows.reduce((a, r) => a + r.est_tokens, 0);
  return (
    <div className="glass-card" style={{ padding: '12px 14px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 9 }}>
      <div className="row-between" style={{ marginBottom: 0, gap: 8, flexWrap: 'wrap', rowGap: 2 }}>
        <div className="row gap-6">
          <ShieldAlert size={14} className="t-amber" />
          <span style={{ fontWeight: 700, fontSize: '1.06rem', whiteSpace: 'nowrap' }}>僵尸 Skill 体检</span>
        </div>
        <span className="tiny t-muted">近 30 天 · {rows.length} 个未触发</span>
      </div>
      {rows.length === 0 ? (
        <div className="glass-inset row gap-8" style={{ padding: '10px 12px', alignItems: 'center', flex: 1 }}>
          <span
            style={{
              width: 28,
              height: 28,
              borderRadius: 9,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: 'rgb(var(--jade-rgb) / 0.13)',
              color: 'rgb(var(--jade-rgb))',
              flex: 'none',
            }}
          >
            <Check size={14} />
          </span>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontWeight: 600, fontSize: '0.92rem' }}>没有僵尸 Skill</div>
            <div className="tiny t-muted" style={{ marginTop: 2, lineHeight: 1.45 }}>
              近 30 天加载进上下文的 Skill 都实际触发过；未加载 Skill 文件时暂无统计。
            </div>
          </div>
        </div>
      ) : (
        <>
          <div className="glass-inset row-between gap-8" style={{ padding: '9px 11px' }}>
            <span className="tiny t-muted">关闭后每轮可立刻省下约</span>
            <span className="mono" style={{ fontWeight: 700, color: 'rgb(var(--amber-rgb))' }}>{fmtInt(totalTok)} tok</span>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 7, flex: 1, justifyContent: 'space-between' }}>
            {rows.slice(0, 4).map((r) => (
              <div key={r.skill} className="glass-inset row-between gap-8" style={{ padding: '8px 10px' }}>
                <div style={{ minWidth: 0 }}>
                  <div className="truncate" style={{ fontWeight: 700, fontSize: '0.92rem' }} title={r.sample_file || r.skill}>{r.skill}</div>
                  <div className="tiny t-muted truncate" style={{ marginTop: 2 }}>
                    {r.agents} 个会话加载 · 最近 {r.last_seen || '—'}
                  </div>
                </div>
                <span className="mono tiny" style={{ fontWeight: 700, flex: 'none' }}>{fmtInt(r.est_tokens)} tok</span>
              </div>
            ))}
            {rows.length > 4 && <div className="tiny t-muted">另有 {rows.length - 4} 个未触发 Skill</div>}
          </div>
          <div className="tiny t-muted">近 30 天已加载但未出现在工具调用中的 Skill</div>
        </>
      )}
    </div>
  );
}

function folderBase(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).slice(-1)[0] || path;
}

/** 总览页：全部会话的项目 / 工作区账单（项目消耗 = 项目下全部会话消耗之和） */
export function ProjectsCard({ snapshot }: { snapshot: SnapshotPayload }) {
  const rows = snapshot.project_ledger ?? [];
  const rate = snapshot.settings.points_per_cny > 0 ? snapshot.settings.points_per_cny : 100;
  const maxCost = Math.max(...rows.map((r) => r.cost_cny), 0);
  const totalCost = rows.reduce((a, r) => a + r.cost_cny, 0);
  const setDashView = usePowertoolsStore((s) => s.setDashView);
  const visible = rows.slice(0, 4);
  return (
    <div className="glass-card" style={{ padding: '12px 14px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 9 }}>
      <div className="row-between" style={{ marginBottom: 0, gap: 8, flexWrap: 'wrap', rowGap: 4 }}>
        <div className="row gap-6">
          <FolderTree size={14} className="t-accent" />
          <span style={{ fontWeight: 700, fontSize: '1.06rem', whiteSpace: 'nowrap' }}>项目 / 工作区账单</span>
        </div>
        <div className="row gap-6" style={{ flexWrap: 'wrap', rowGap: 4 }}>
          <span className="tiny t-muted">全部会话 · {rows.length} 个项目{rows.length > 0 ? ` · 合计 ${fmtPoints(pointsOf(totalCost, rate))} 点` : ''}</span>
          <button type="button" className="btn" style={{ height: 24, fontSize: '0.82rem', padding: '0 8px' }} onClick={() => setDashView('projects')} title="查看每个项目下的全部会话与费用明细">
            查看全部 <ArrowUpRight size={12} />
          </button>
        </div>
      </div>
      {rows.length === 0 ? (
        <EmptyHint text="工具调用参数里尚未发现工作区绝对路径（读写文件、执行命令带项目路径后会自动归户）。" />
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 7, flex: 1, justifyContent: 'space-between' }}>
          {visible.map((r, i) => {
            const base = folderBase(r.project);
            const share = maxCost > 0 ? Math.max(3, (r.cost_cny / maxCost) * 100) : 0;
            return (
              <div key={r.project} className="glass-inset" style={{ padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div className="row-between gap-8">
                  <span className="row gap-6" style={{ minWidth: 0 }}>
                    <span className="mono tiny t-muted" style={{ width: 14, flex: 'none' }}>{i + 1}</span>
                    <span style={{ fontWeight: 700, fontSize: '0.92rem' }} className="truncate" title={r.project}>{base}</span>
                    <span className="chip" style={{ height: 18, fontSize: '0.78rem', flex: 'none' }} title={`最常调用：${r.top_tool || '—'}`}>
                      {r.top_tool || '—'} ×{r.top_tool_calls}
                    </span>
                  </span>
                  <span className="mono tiny" style={{ fontWeight: 700, flex: 'none' }} title={money(r.cost_cny, snapshot.pricing)}>
                    {fmtPoints(pointsOf(r.cost_cny, rate))} <span className="t-muted" style={{ fontWeight: 500 }}>点</span>
                  </span>
                </div>
                {share > 0 && (
                  <div style={{ height: 4, borderRadius: 2, background: 'rgb(var(--ink-rgb) / 0.07)', overflow: 'hidden' }}>
                    <div style={{ width: `${share}%`, height: '100%', borderRadius: 2, background: 'rgb(var(--accent-rgb) / 0.75)' }} />
                  </div>
                )}
                <div className="row-between tiny t-muted">
                  <span className="truncate" title={r.project}>{r.project}</span>
                  <span style={{ flex: 'none' }}>
                    {r.session_count} 个会话 · {fmtInt(r.tool_calls)} 次调用{r.errors > 0 ? ` · 报错 ${r.errors}` : ' · 无报错'}
                  </span>
                </div>
              </div>
            );
          })}
          {rows.length > visible.length && (
            <button
              type="button"
              className="btn"
              style={{ height: 26, fontSize: '0.84rem', alignSelf: 'flex-start', padding: '0 9px' }}
              onClick={() => setDashView('projects')}
            >
              另有 {rows.length - visible.length} 个项目 · 查看全部 <ArrowUpRight size={12} />
            </button>
          )}
        </div>
      )}
      <div className="tiny t-muted">按工作区路径归入主项目 · 项目消耗 = 会话消耗之和</div>
    </div>
  );
}

type InsightItem = {
  tone: 'coral' | 'amber' | 'accent' | 'jade';
  icon: ReactNode;
  title: string;
  detail: string;
  onClick?: () => void;
};

/** 一眼洞察：把近 30 天工具 / 项目数据提炼成两条关键结论，填满右侧信息栏并可直接跳转排查 */
export function InsightsCard({ snapshot }: { snapshot: SnapshotPayload }) {
  const setDashView = usePowertoolsStore((s) => s.setDashView);
  const rate = snapshot.settings.points_per_cny > 0 ? snapshot.settings.points_per_cny : 100;
  const tools = snapshot.tool_health ?? [];
  const projects = [...(snapshot.project_ledger ?? [])].sort((a, b) => b.cost_cny - a.cost_cny);
  const topTool = tools[0];
  const errorTool = [...tools].filter((t) => t.errors > 0).sort((a, b) => b.errors - a.errors || b.error_rate - a.error_rate)[0];
  const topProject = projects[0];
  const totalProjectCost = projects.reduce((a, r) => a + r.cost_cny, 0);
  const items: InsightItem[] = [];
  if (topTool && topTool.result_tokens > 0) {
    items.push({
      tone: topTool.context_share >= 40 ? 'coral' : 'accent',
      icon: <Flame size={14} />,
      title: `${topTool.name} 占工具结果 ${topTool.context_share.toFixed(1)}%`,
      detail: `均 ${fmtInt(topTool.avg_result_tokens)} tok/次 · ${fmtInt(topTool.calls)} 次调用`,
    });
  }
  if (errorTool) {
    items.push({
      tone: 'amber',
      icon: <ShieldAlert size={14} />,
      title: `${errorTool.name} 报错 ${fmtInt(errorTool.errors)} 次，工具中最多`,
      detail: `报错率 ${errorTool.error_rate.toFixed(1)}% · 点击查看异常记录`,
      onClick: () => setDashView('anomalies'),
    });
  }
  if (items.length < 2 && topProject && totalProjectCost > 0) {
    items.push({
      tone: 'accent',
      icon: <FolderTree size={14} />,
      title: `${folderBase(topProject.project)} 占项目消耗 ${((topProject.cost_cny / totalProjectCost) * 100).toFixed(0)}%`,
      detail: `${fmtPoints(pointsOf(topProject.cost_cny, rate))} 点 · ${topProject.session_count} 个会话 · ${fmtInt(topProject.tool_calls)} 次调用`,
      onClick: () => setDashView('projects'),
    });
  }
  if (items.length === 0) {
    items.push({
      tone: 'jade',
      icon: <Check size={14} />,
      title: '近 30 天样本还不够',
      detail: '产生工具调用和项目花费后，这里会自动提炼关键结论。',
    });
  }
  const shown = items.slice(0, 2);
  return (
    <div className="glass-card" style={{ padding: '12px 14px', minWidth: 0, flex: '1 1 auto', display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div className="row-between" style={{ marginBottom: 0, gap: 8, flexWrap: 'wrap', rowGap: 2 }}>
        <div className="row gap-6">
          <Lightbulb size={14} className="t-amber" />
          <span style={{ fontWeight: 700, fontSize: '1.06rem', whiteSpace: 'nowrap' }}>一眼洞察</span>
        </div>
        <span className="tiny t-muted">近 30 天数据自动提炼</span>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 7, flex: 1, justifyContent: 'space-between' }}>
        {shown.map((it, idx) => (
          <button
            key={idx}
            type="button"
            disabled={!it.onClick}
            onClick={it.onClick}
            className={it.onClick ? 'row-hover' : undefined}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 9,
              padding: '8px 10px',
              borderRadius: 10,
              border: '1px solid rgb(var(--ink-rgb) / 0.07)',
              background: 'rgb(var(--ink-rgb) / 0.025)',
              textAlign: 'left',
              color: 'inherit',
              width: '100%',
              cursor: it.onClick ? 'pointer' : 'default',
              font: 'inherit',
              opacity: 1,
            }}
          >
            <span
              style={{
                width: 26,
                height: 26,
                borderRadius: 8,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                background: `rgb(var(--${it.tone}-rgb) / 0.13)`,
                color: `rgb(var(--${it.tone}-rgb))`,
                flex: 'none',
              }}
            >
              {it.icon}
            </span>
            <span style={{ minWidth: 0, flex: 1, display: 'block' }}>
              <span style={{ display: 'block', fontWeight: 600, fontSize: '0.9rem', lineHeight: 1.35, color: 'rgb(var(--ink-rgb))' }} className="truncate">
                {it.title}
              </span>
              <span className="tiny t-muted truncate" style={{ display: 'block', marginTop: 1, fontSize: '0.82rem' }}>
                {it.detail}
              </span>
            </span>
            {it.onClick && <ArrowUpRight size={13} className="t-muted" style={{ flex: 'none' }} />}
          </button>
        ))}
      </div>
    </div>
  );
}

/** 独立「项目统计」视图：按项目文件夹汇总全部会话费用，并可展开查看每个会话 */
export function ProjectsView({ snapshot }: { snapshot: SnapshotPayload }) {
  const rate = snapshot.settings.points_per_cny > 0 ? snapshot.settings.points_per_cny : 100;
  const setDashSession = usePowertoolsStore((s) => s.setDashSession);
  const setDashView = usePowertoolsStore((s) => s.setDashView);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const rows = useMemo(
    () => [...(snapshot.project_ledger ?? [])].sort((a, b) => b.cost_cny - a.cost_cny || b.session_count - a.session_count),
    [snapshot.project_ledger],
  );
  const classifiedIds = useMemo(() => new Set(rows.flatMap((r) => r.sessions.map((s) => s.session))), [rows]);
  const unclassified = useMemo(
    () => snapshot.sessions.filter((s) => !classifiedIds.has(s.session)).sort((a, b) => b.cost_cny - a.cost_cny || b.last_active_ts - a.last_active_ts),
    [snapshot.sessions, classifiedIds],
  );
  const classifiedCost = useMemo(() => rows.reduce((a, r) => a + r.cost_cny, 0), [rows]);
  const unclassifiedCost = useMemo(() => unclassified.reduce((a, s) => a + s.cost_cny, 0), [unclassified]);
  const maxCost = Math.max(...rows.map((r) => r.cost_cny), 0);

  const toggle = (project: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(project)) next.delete(project);
      else next.add(project);
      return next;
    });
  };
  const openSession = (sid: string) => {
    setDashSession(sid);
    setDashView('overview');
  };

  return (
    <div className="dash-view" style={{ width: '100%', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="row-between gap-8" style={{ alignItems: 'flex-end' }}>
        <div style={{ minWidth: 0 }}>
          <div className="row gap-8">
            <h2 style={{ margin: 0, fontSize: '1.22rem', fontWeight: 700, letterSpacing: '-0.01em' }}>项目统计</h2>
            <span className="chip chip-accent" style={{ height: 20, fontSize: '0.82rem' }}>全部会话</span>
          </div>
          <div className="tiny t-muted" style={{ marginTop: 4 }}>
            每个会话按主项目文件夹归户 · 项目消耗 = 项目下全部会话消耗之和
          </div>
        </div>
        <span className="tiny t-muted" style={{ flex: 'none' }}>最近刷新 {snapshot.generated_at}</span>
      </div>

      <div className="proj-kpi">
        <div className="glass-card" style={{ padding: '12px 14px', minWidth: 0 }}>
          <div className="row gap-6 tiny t-muted"><FolderOpen size={13} className="t-accent" /> 项目数</div>
          <div style={{ marginTop: 6, display: 'flex', alignItems: 'baseline', gap: 6 }}>
            <span className="mono" style={{ fontSize: '1.55rem', fontWeight: 800, letterSpacing: '-0.02em' }}>{rows.length}</span>
            <span className="tiny t-muted">个文件夹</span>
          </div>
        </div>
        <div className="glass-card" style={{ padding: '12px 14px', minWidth: 0 }}>
          <div className="row gap-6 tiny t-muted"><Layers size={13} className="t-accent" /> 已归类会话</div>
          <div style={{ marginTop: 6, display: 'flex', alignItems: 'baseline', gap: 6 }}>
            <span className="mono" style={{ fontSize: '1.55rem', fontWeight: 800, letterSpacing: '-0.02em' }}>{classifiedIds.size}</span>
            <span className="tiny t-muted">/ {snapshot.sessions.length} 个会话</span>
          </div>
        </div>
        <div className="glass-card" style={{ padding: '12px 14px', minWidth: 0 }}>
          <div className="row gap-6 tiny t-muted"><Flame size={13} className="t-coral" /> 已归类会话总消耗</div>
          <div style={{ marginTop: 6, display: 'flex', alignItems: 'baseline', gap: 6, flexWrap: 'wrap' }}>
            <span className="mono" style={{ fontSize: '1.55rem', fontWeight: 800, letterSpacing: '-0.02em', color: 'rgb(var(--accent-rgb))' }}>{fmtPoints(pointsOf(classifiedCost, rate))}</span>
            <span className="tiny t-muted">点 · ≈ {money(classifiedCost, snapshot.pricing)}</span>
          </div>
        </div>
        <div className="glass-card" style={{ padding: '12px 14px', minWidth: 0 }}>
          <div className="row gap-6 tiny t-muted"><FolderTree size={13} /> 未归类会话</div>
          <div style={{ marginTop: 6, display: 'flex', alignItems: 'baseline', gap: 6, flexWrap: 'wrap' }}>
            <span className="mono" style={{ fontSize: '1.55rem', fontWeight: 800, letterSpacing: '-0.02em' }}>{unclassified.length}</span>
            <span className="tiny t-muted">个 · {fmtPoints(pointsOf(unclassifiedCost, rate))} 点</span>
          </div>
        </div>
      </div>

      {rows.length === 0 && unclassified.length === 0 && (
        <EmptyHint text="还没有会话数据；开始对话并调用工具后，这里会按项目文件夹汇总全部会话的费用。" />
      )}

      {rows.map((r, idx) => {
        const base = folderBase(r.project);
        const isCollapsed = collapsed.has(r.project);
        const sharePct = classifiedCost > 0 ? (r.cost_cny / classifiedCost) * 100 : 0;
        const barW = maxCost > 0 ? Math.max(3, (r.cost_cny / maxCost) * 100) : 0;
        const errorRate = r.tool_calls > 0 ? (r.errors / r.tool_calls) * 100 : 0;
        return (
          <div key={r.project} className="glass-card" style={{ padding: '14px 16px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 11 }}>
            <div className="row-between gap-10" style={{ alignItems: 'flex-start' }}>
              <div className="row gap-8" style={{ minWidth: 0, alignItems: 'flex-start' }}>
                <span className="mono tiny t-muted" style={{ width: 18, flex: 'none', marginTop: 4 }}>{idx + 1}</span>
                <div style={{ minWidth: 0 }}>
                  <div className="row gap-6" style={{ flexWrap: 'wrap' }}>
                    <FolderOpen size={17} className="t-accent" style={{ flex: 'none', marginTop: 1 }} />
                    <span style={{ fontWeight: 800, fontSize: '1.08rem' }} className="truncate" title={r.project}>{base}</span>
                    <span className="chip" style={{ height: 19, fontSize: '0.8rem' }} title={r.project}>{r.session_count} 个会话</span>
                    <span className="chip" style={{ height: 19, fontSize: '0.8rem' }}>占比 {sharePct.toFixed(1)}%</span>
                  </div>
                  <div className="mono tiny t-muted truncate" style={{ marginTop: 3 }} title={r.project}>{r.project}</div>
                </div>
              </div>
              <div style={{ textAlign: 'right', flex: 'none' }}>
                <div className="mono" style={{ fontSize: '1.42rem', fontWeight: 800, letterSpacing: '-0.02em', color: 'rgb(var(--accent-rgb))', lineHeight: 1.15 }}>
                  {fmtPoints(pointsOf(r.cost_cny, rate))} <span className="tiny t-muted" style={{ fontWeight: 500 }}>点</span>
                </div>
                <div className="tiny t-muted mono" style={{ marginTop: 2 }}>≈ {money(r.cost_cny, snapshot.pricing)}</div>
              </div>
            </div>

            {barW > 0 && (
              <div style={{ height: 6, borderRadius: 3, background: 'rgb(var(--ink-rgb) / 0.07)', overflow: 'hidden' }}>
                <div style={{ width: `${barW}%`, height: '100%', borderRadius: 3, background: 'rgb(var(--accent-rgb) / 0.78)' }} />
              </div>
            )}

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 8 }}>
              <div className="glass-inset" style={{ padding: '7px 10px', minWidth: 0 }}>
                <div className="tiny t-muted">会话 / 轮次</div>
                <div style={{ fontWeight: 700, fontSize: '0.94rem', marginTop: 2 }}>{r.session_count} 个 · {fmtInt(r.turns)} 轮</div>
              </div>
              <div className="glass-inset" style={{ padding: '7px 10px', minWidth: 0 }}>
                <div className="tiny t-muted">工具调用 / 报错</div>
                <div style={{ fontWeight: 700, fontSize: '0.94rem', marginTop: 2 }}>
                  {fmtInt(r.tool_calls)} 次{r.errors > 0 ? ` · ${errorRate.toFixed(1)}%` : ' · 无报错'}
                </div>
              </div>
              <div className="glass-inset" style={{ padding: '7px 10px', minWidth: 0 }}>
                <div className="tiny t-muted">最常工具</div>
                <div style={{ fontWeight: 700, fontSize: '0.94rem', marginTop: 2 }} className="truncate" title={`${r.top_tool} × ${r.top_tool_calls}`}>
                  {r.top_tool || '—'} <span className="t-muted" style={{ fontWeight: 500 }}>×{r.top_tool_calls}</span>
                </div>
              </div>
              <div className="glass-inset" style={{ padding: '7px 10px', minWidth: 0 }}>
                <div className="tiny t-muted">最近活跃</div>
                <div style={{ fontWeight: 700, fontSize: '0.94rem', marginTop: 2 }} className="truncate" title={r.last_active}>
                  {r.last_active || '—'}
                </div>
              </div>
            </div>

            <div className="row-between gap-8">
              <button
                type="button"
                className="btn"
                style={{ height: 26, fontSize: '0.82rem', padding: '0 9px' }}
                onClick={() => toggle(r.project)}
                aria-expanded={!isCollapsed}
              >
                {isCollapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                {isCollapsed ? `展开会话（${r.session_count}）` : `收起会话（${r.session_count}）`}
              </button>
              <span className="tiny t-muted">项目内调用 {fmtInt(r.project_calls)} 次 · 费用按完整会话归集</span>
            </div>

            {!isCollapsed && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {r.sessions.map((s) => (
                  <button
                    key={`${s.session}-${s.agent}`}
                    type="button"
                    className="glass-inset"
                    onClick={() => openSession(s.session)}
                    title="打开该会话的总览"
                    style={{ display: 'flex', flexDirection: 'column', gap: 4, width: '100%', textAlign: 'left', color: 'inherit', font: 'inherit', cursor: 'pointer', padding: '8px 10px' }}
                  >
                    <div className="row-between gap-8">
                      <span className="row gap-6" style={{ minWidth: 0 }}>
                        <span style={{ fontWeight: 700, fontSize: '0.92rem' }} className="truncate">{sessionLabel(s)}</span>
                        <span className="mono tiny t-muted" style={{ flex: 'none' }}>{s.session}</span>
                        {s.model && <span className="chip" style={{ height: 17, fontSize: '0.76rem', flex: 'none' }}>{s.model}</span>}
                      </span>
                      <span className="mono tiny" style={{ fontWeight: 700, flex: 'none' }}>
                        {fmtPoints(pointsOf(s.cost_cny, rate))} <span className="t-muted" style={{ fontWeight: 500 }}>点</span>
                        <span className="t-muted" style={{ fontWeight: 500 }}> · ≈ {money(s.cost_cny, snapshot.pricing)}</span>
                      </span>
                    </div>
                    <div className="row-between gap-8 tiny t-muted">
                      <span className="truncate">
                        {fmtInt(s.turns)} 轮 · {fmtInt(s.tool_calls)} 次调用（本项目 {fmtInt(s.project_calls)} 次）{s.errors > 0 ? ` · 报错 ${s.errors}` : ''} · 最近 {s.last_active || '—'}
                      </span>
                      <span style={{ flex: 'none', color: 'rgb(var(--accent-rgb))', fontWeight: 600 }}>查看会话 →</span>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        );
      })}

      {unclassified.length > 0 && (
        <div className="glass-card" style={{ padding: '14px 16px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 9 }}>
          <div className="row-between gap-8">
            <div className="row gap-6" style={{ minWidth: 0 }}>
              <FolderTree size={15} className="t-muted" />
              <span style={{ fontWeight: 700, fontSize: '1rem' }}>未归类会话</span>
              <span className="chip" style={{ height: 19, fontSize: '0.8rem' }}>{unclassified.length} 个</span>
            </div>
            <span className="mono tiny" style={{ fontWeight: 700, flex: 'none' }}>
              {fmtPoints(pointsOf(unclassifiedCost, rate))} <span className="t-muted" style={{ fontWeight: 500 }}>点</span>
            </span>
          </div>
          <div className="tiny t-muted">
            这些会话的工具参数里没有可识别的绝对项目路径（纯对话、网页查询或只用相对路径），费用单独列出，不摊进任何项目。
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {unclassified.map((s) => (
              <button
                key={s.session}
                type="button"
                className="glass-inset"
                onClick={() => openSession(s.session)}
                title="打开该会话的总览"
                style={{ display: 'flex', flexDirection: 'column', gap: 4, width: '100%', textAlign: 'left', color: 'inherit', font: 'inherit', cursor: 'pointer', padding: '8px 10px' }}
              >
                <div className="row-between gap-8">
                  <span className="row gap-6" style={{ minWidth: 0 }}>
                    <span style={{ fontWeight: 700, fontSize: '0.92rem' }} className="truncate">{sessionLabel(s)}</span>
                    <span className="mono tiny t-muted" style={{ flex: 'none' }}>{s.session}</span>
                    {s.model && <span className="chip" style={{ height: 17, fontSize: '0.76rem', flex: 'none' }}>{s.model}</span>}
                  </span>
                  <span className="mono tiny" style={{ fontWeight: 700, flex: 'none' }}>
                    {fmtPoints(pointsOf(s.cost_cny, rate))} <span className="t-muted" style={{ fontWeight: 500 }}>点</span>
                    <span className="t-muted" style={{ fontWeight: 500 }}> · ≈ {money(s.cost_cny, snapshot.pricing)}</span>
                  </span>
                </div>
                <div className="row-between gap-8 tiny t-muted">
                  <span className="truncate">{fmtInt(s.turns)} 轮 · {fmtInt(s.tool_calls)} 次调用 · 最近 {s.last_active || '—'}</span>
                  <span style={{ flex: 'none', color: 'rgb(var(--accent-rgb))', fontWeight: 600 }}>查看会话 →</span>
                </div>
              </button>
            ))}
          </div>
        </div>
      )}

      {rows.length > 0 && (
        <div className="tiny t-muted" style={{ lineHeight: 1.7 }}>
          口径：按工具参数中的工作区路径归入主项目；一个会话只计一次，未归类会话单独列出。
        </div>
      )}
    </div>
  );
}

/* ========================================================================== */
/* 今日豆包工作战报卡                                                          */
/* ========================================================================== */

function localDayKey(ts: number): string {
  const d = new Date(ts * 1000);
  const m = `${d.getMonth() + 1}`.padStart(2, '0');
  const day = `${d.getDate()}`.padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

interface BattleStats {
  day: string;
  pts: number;
  savedPts: number;
  turns: number;
  inTok: number;
  outTok: number;
  cacheHit: number | null;
  costCny: number;
  /** 按当前价目币种（CNY / USD 等）格式化后的今日花费，如 ¥1.23 / $0.17 */
  costText: string;
  topSession: string;
  topTool: string;
  anomalies: number;
  totalSessions: number;
  activeDays: number;
}

function buildBattleStats(snapshot: SnapshotPayload): BattleStats {
  const { cost, session, trend, settings, active } = snapshot;
  const rate = settings.points_per_cny > 0 ? settings.points_per_cny : 100;
  const day = localDayKey(snapshot.ts);
  const todayDaySessions = (trend.day_sessions ?? [])
    .filter((d) => d.day === day)
    .sort((a, b) => (b.cost_cny ?? 0) - (a.cost_cny ?? 0) || b.turns - a.turns);
  const topSession =
    todayDaySessions[0]?.title ||
    todayDaySessions[0]?.session ||
    (session && session.session === active.session ? session.title : null) ||
    active.title ||
    (session ? sessionLabel(session) : active.session || '—');
  // 今日最常工具：优先汇总当日全部会话（trend.day_sessions）的 tool_stats，避免只看当前选中会话导致口径错位；
  // 没有当日明细时回退近 30 天 tool_health，再回退当前会话
  const dayIds = new Set(todayDaySessions.map((d) => d.session));
  const agg = new Map<string, { result: number; calls: number }>();
  for (const s of snapshot.sessions) {
    if (!dayIds.has(s.session)) continue;
    for (const t of s.tool_stats ?? []) {
      const cur = agg.get(t.name) ?? { result: 0, calls: 0 };
      cur.result += t.result_tokens;
      cur.calls += t.calls;
      agg.set(t.name, cur);
    }
  }
  let topTool = '—';
  if (agg.size) {
    topTool = [...agg.entries()].sort((a, b) => b[1].result - a[1].result || b[1].calls - a[1].calls)[0][0];
  } else {
    const th = snapshot.tool_health ?? [];
    if (th.length) {
      topTool = [...th].sort((a, b) => b.result_tokens - a.result_tokens || b.calls - a.calls)[0].name;
    } else {
      const toolStats = session?.tool_stats ?? [];
      topTool = [...toolStats].sort((a, b) => b.result_tokens - a.result_tokens || b.calls - a.calls)[0]?.name || '—';
    }
  }
  const anomalies = snapshot.anomalies.filter((a) => Math.abs(a.ts - snapshot.ts) < 86400 * 1.5 && localDayKey(a.ts) === day).length;
  return {
    day,
    pts: pointsOf(cost.today_cny, rate),
    savedPts: pointsOf(cost.today_saved_cny, rate),
    turns: cost.today_turns,
    inTok: cost.today_in,
    outTok: cost.today_out,
    cacheHit: cost.cache_hit_pct,
    costCny: cost.today_cny,
    costText: money(cost.today_cny, snapshot.pricing),
    topSession,
    topTool,
    anomalies,
    totalSessions: snapshot.sessions.length,
    activeDays: trend.totals.active_days,
  };
}

function battleShareText(st: BattleStats, version: string): string {
  const lines = [
    `📋 今日豆包工作战报 · ${st.day}`,
    `消耗 ${fmtPoints(st.pts)} 点（≈ ${st.costText}） · ${st.turns} 轮对话`,
    `输入 ${compactTok(st.inTok)} tok / 输出 ${compactTok(st.outTok)} tok · 缓存命中 ${st.cacheHit !== null ? `${st.cacheHit.toFixed(0)}%` : '—'}`,
    `缓存省下 ${fmtPoints(st.savedPts)} 点 · 异常 ${st.anomalies} 条 · 最常工具 ${st.topTool}`,
    `主力会话：${st.topSession}`,
    `—— dounai Powertools v${version} · 本地生成 · 数据不出本机`,
  ];
  return lines.join('\n');
}

async function renderBattlePng(st: BattleStats, version: string, petUrl: string): Promise<Blob> {
  const W = 900;
  const H = 1200;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas unavailable');
  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#fdf7ef');
  bg.addColorStop(0.55, '#f6eadb');
  bg.addColorStop(1, '#efdcc8');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);
  // 柔和光斑
  const blob = (x: number, y: number, r: number, color: string) => {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, color);
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  };
  blob(760, 170, 300, 'rgba(244, 176, 108, 0.35)');
  blob(150, 1010, 320, 'rgba(129, 190, 170, 0.25)');
  const rr = (x: number, y: number, w: number, h: number, r: number) => {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  };
  const card = (x: number, y: number, w: number, h: number, r = 34) => {
    ctx.save();
    ctx.shadowColor = 'rgba(120, 84, 48, 0.16)';
    ctx.shadowBlur = 32;
    ctx.shadowOffsetY = 12;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.66)';
    rr(x, y, w, h, r);
    ctx.fill();
    ctx.restore();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
    ctx.lineWidth = 2;
    rr(x, y, w, h, r);
    ctx.stroke();
  };
  const font = (size: number, weight = 600) => `${weight} ${size}px "Microsoft YaHei", "PingFang SC", "Segoe UI", sans-serif`;
  /** 按实际像素宽度截断文本（中文宽字符不再靠固定 19 字截断而溢出内卡片右缘），超出时以 … 收尾 */
  const fitText = (text: string, maxW: number): string => {
    if (ctx.measureText(text).width <= maxW) return text;
    let lo = 0;
    let hi = text.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (ctx.measureText(`${text.slice(0, mid)}…`).width <= maxW) lo = mid;
      else hi = mid - 1;
    }
    return `${text.slice(0, Math.max(1, lo))}…`;
  };
  // 头部
  card(52, 48, 796, 1040, 48);
  ctx.fillStyle = '#6b4a2f';
  ctx.textBaseline = 'alphabetic';
  ctx.font = font(24, 600);
  ctx.fillText('DAILY REPORT · 本地生成', 100, 118);
  ctx.font = font(64, 800);
  ctx.fillStyle = '#3d2a1c';
  ctx.fillText('今日豆包工作战报', 100, 204);
  ctx.font = font(26, 500);
  ctx.fillStyle = '#9a785d';
  ctx.fillText(st.day, 102, 252);
  // 豆奶立绘
  try {
    const img = new Image();
    img.src = petUrl;
    await new Promise<void>((resolve) => {
      if (img.complete) return resolve();
      img.onload = () => resolve();
      img.onerror = () => resolve();
    });
    if (img.naturalWidth > 0) ctx.drawImage(img, 618, 102, 210, 210);
  } catch {
    /* 忽略立绘加载失败 */
  }
  // 四格数据
  const stats: [string, string][] = [
    ['今日消耗', `${fmtPoints(st.pts)} 点`],
    ['对话轮次', `${st.turns} 轮`],
    ['缓存省下', `${fmtPoints(st.savedPts)} 点`],
    ['缓存命中', st.cacheHit !== null ? `${st.cacheHit.toFixed(0)}%` : '—'],
  ];
  stats.forEach(([label, val], i) => {
    const x = 92 + (i % 2) * 362;
    const y = 330 + Math.floor(i / 2) * 190;
    card(x, y, 338, 164, 28);
    ctx.fillStyle = '#a07c5f';
    ctx.font = font(24, 600);
    ctx.fillText(label, x + 28, y + 56);
    ctx.fillStyle = '#3d2a1c';
    ctx.font = font(48, 800);
    const statMaxW = 338 - 48;
    ctx.fillText(fitText(val, statMaxW), x + 28, y + 124, statMaxW);
  });
  // 详情
  card(92, 726, 700, 280, 30);
  const rows: [string, string][] = [
    ['输入 / 输出', `${compactTok(st.inTok)} / ${compactTok(st.outTok)} tok`],
    ['最常工具', st.topTool],
    ['主力会话', st.topSession],
    ['异常事件', `${st.anomalies} 条 · 调用均来自本机轨迹`],
  ];
  ctx.font = font(26, 600);
  rows.forEach(([k, v], i) => {
    const y = 790 + i * 58;
    ctx.fillStyle = '#9a785d';
    ctx.fillText(k, 126, y);
    ctx.fillStyle = '#4c3625';
    ctx.font = font(26, 700);
    // 内卡片右缘 x=792，留 14px 内边距：按 measureText 动态截断，按需再传 maxWidth 双保险
    const maxTextW = 792 - 14 - 336;
    ctx.fillText(fitText(v, maxTextW), 336, y, maxTextW);
    ctx.font = font(26, 600);
  });
  // 底部
  ctx.fillStyle = '#8f6d52';
  ctx.font = font(23, 600);
  ctx.fillText('dounai Powertools v' + version + ' · 数据仅存本机 · 不上传', 100, 1122);
  const blobOut = await new Promise<Blob | null>((resolve) => canvas.toBlob((b) => resolve(b), 'image/png', 0.96));
  if (!blobOut) throw new Error('导出战报图失败');
  return blobOut;
}

export function BattleReportModal({ snapshot, onClose }: { snapshot: SnapshotPayload; onClose: () => void }) {
  const toast = usePowertoolsStore((s) => s.toast);
  const st = useMemo(() => buildBattleStats(snapshot), [snapshot]);
  const text = useMemo(() => battleShareText(st, snapshot.version), [st, snapshot.version]);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const [busy, setBusy] = useState<'copy' | 'download' | null>(null);
  const [copied, setCopied] = useState(false);
  // onClose 每次父组件重渲染（快照推送）都是新函数；用 ref 保存，避免 effect 重跑把焦点反复抢回关闭按钮
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  const copyCard = async () => {
    setBusy('copy');
    try {
      const blob = await renderBattlePng(st, snapshot.version, idleArt);
      const CB: typeof ClipboardItem | undefined = (window as unknown as { ClipboardItem?: typeof ClipboardItem }).ClipboardItem;
      if (navigator.clipboard && 'write' in navigator.clipboard && CB) {
        await navigator.clipboard.write([new CB({ 'image/png': blob })]);
        setCopied(true);
        toast('success', '战报卡图片已复制到剪贴板');
      } else {
        await navigator.clipboard.writeText(text);
        setCopied(true);
        toast('success', '已复制战报文字（当前环境不支持复制图片）');
      }
    } catch {
      try {
        await navigator.clipboard.writeText(text);
        setCopied(true);
        toast('success', '已复制战报文字');
      } catch {
        toast('error', '复制失败：剪贴板不可用');
      }
    } finally {
      setBusy(null);
    }
  };
  const downloadCard = async () => {
    setBusy('download');
    try {
      const blob = await renderBattlePng(st, snapshot.version, idleArt);
      if (isTauri) {
        // 改传 base64 字符串（~530KB 文本），不再把 400KB 字节展开成 40 万个 JSON 数字数组（~1.6MB）
        const bytes = new Uint8Array(await blob.arrayBuffer());
        let bin = '';
        const CHUNK = 0x8000;
        for (let i = 0; i < bytes.length; i += CHUNK) {
          bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
        }
        const pngBase64 = btoa(bin);
        const saved = await invoke<string>('save_battle_card', {
          pngBase64,
          filename: `dounai-report-${st.day}.png`,
        });
        toast('success', `战报卡已保存：${saved}`);
      } else {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `dounai-战报-${st.day}.png`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 3000);
        toast('success', `已生成战报卡 PNG（${st.day}）`);
      }
    } catch (e) {
      toast('error', '生成战报卡失败：' + (e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="chart-modal battle-modal" role="dialog" aria-modal="true" aria-label="今日豆包工作战报卡" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="glass-card battle-panel" style={{ width: 'min(860px, 92vw)', maxHeight: '88vh', overflow: 'auto', padding: '18px 20px', display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div className="row-between gap-8">
          <div className="row gap-6">
            <Sparkles size={16} className="t-accent" />
            <span style={{ fontWeight: 700, fontSize: '1.12rem' }}>今日豆包工作战报卡</span>
            <span className="chip" style={{ height: 20, fontSize: '0.78rem' }}>{st.day}</span>
          </div>
          <button ref={closeRef} type="button" className="icon-btn" onClick={onClose} title="关闭（Esc）" aria-label="关闭战报卡">
            <X size={16} />
          </button>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1.15fr 1fr', gap: 14, alignItems: 'stretch' }}>
          {/* 暖瓷毛玻璃预览卡 */}
          <div
            className="battle-preview"
            style={{
              position: 'relative',
              borderRadius: 22,
              padding: '20px 20px 18px',
              overflow: 'hidden',
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
              minHeight: 430,
            }}
          >
            <div style={{ position: 'absolute', right: -40, top: -40, width: 170, height: 170, borderRadius: '50%', background: 'rgb(var(--accent-rgb) / 0.18)', filter: 'blur(8px)' }} />
            <img src={idleArt} alt="豆奶" style={{ position: 'absolute', right: 10, top: 16, width: 118, height: 118, objectFit: 'contain', pointerEvents: 'none' }} />
            <div className="tiny t-muted" style={{ letterSpacing: '.08em', fontWeight: 700 }}>DAILY REPORT · 本地生成</div>
            <div style={{ fontWeight: 800, fontSize: '1.55rem', lineHeight: 1.2, letterSpacing: '-0.02em', maxWidth: '72%' }}>今日豆包工作战报</div>
            <div className="tiny t-muted">{st.day} · dounai Powertools v{snapshot.version}</div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginTop: 4 }}>
              {[
                ['今日消耗', `${fmtPoints(st.pts)} 点`],
                ['对话轮次', `${st.turns} 轮`],
                ['缓存省下', `${fmtPoints(st.savedPts)} 点`],
                ['缓存命中', st.cacheHit !== null ? `${st.cacheHit.toFixed(0)}%` : '—'],
              ].map(([k, v]) => (
                <div key={k} className="glass-inset" style={{ padding: '10px 11px' }}>
                  <div className="tiny t-muted">{k}</div>
                  <div className="mono" style={{ fontWeight: 800, fontSize: '1.18rem', marginTop: 3 }}>{v}</div>
                </div>
              ))}
            </div>
            <div className="glass-inset" style={{ padding: '10px 11px', display: 'flex', flexDirection: 'column', gap: 5 }}>
              <div className="row-between tiny"><span className="t-muted">输入 / 输出</span><span className="mono">{compactTok(st.inTok)} / {compactTok(st.outTok)} tok</span></div>
              <div className="row-between tiny"><span className="t-muted">最常工具</span><span className="mono">{st.topTool}</span></div>
              <div className="row-between tiny gap-8"><span className="t-muted" style={{ flex: 'none' }}>主力会话</span><span className="truncate" title={st.topSession}>{st.topSession}</span></div>
              <div className="row-between tiny"><span className="t-muted">异常 / 估算花费</span><span className="mono">{st.anomalies} 条 · ≈ {money(st.costCny, snapshot.pricing)}</span></div>
            </div>
            <div className="tiny t-muted" style={{ marginTop: 'auto' }}>数据仅存本机 · 不上传</div>
          </div>
          {/* 操作区 */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0 }}>
            <div style={{ fontWeight: 700, fontSize: '1rem' }}>收工小结</div>
            <div className="glass-inset" style={{ padding: '12px 13px', lineHeight: 1.75, whiteSpace: 'pre-wrap', fontSize: '0.94rem' }}>
              {`今天完成 ${st.turns} 轮对话，消耗 ${fmtPoints(st.pts)} 点，缓存帮你省下 ${fmtPoints(st.savedPts)} 点。\n最常工具：${st.topTool} · 主力会话：${st.topSession}\n异常事件 ${st.anomalies} 条。`}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 'auto' }}>
              <button type="button" className="btn btn-primary" style={{ justifyContent: 'center', height: 38 }} disabled={busy !== null} onClick={() => void copyCard()}>
                {copied ? <Check size={14} /> : <Copy size={14} />} {busy === 'copy' ? '生成中…' : copied ? '已复制战报卡' : '复制战报卡'}
              </button>
              <button type="button" className="btn" style={{ justifyContent: 'center', height: 38 }} disabled={busy !== null} onClick={() => void downloadCard()}>
                <Download size={14} /> {busy === 'download' ? '生成中…' : '下载战报卡 PNG'}
              </button>
              <button
                type="button"
                className="btn"
                style={{ justifyContent: 'center', height: 36 }}
                onClick={() => {
                  void navigator.clipboard?.writeText(text).then(() => toast('success', '已复制战报文字')).catch(() => toast('error', '复制失败'));
                }}
              >
                <Copy size={13} /> 复制文字版
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ========================================================================== */
/* 双会话对比                                                                  */
/* ========================================================================== */

export function CompareSessionsModal({ snapshot, selectedId, onClose }: { snapshot: SnapshotPayload; selectedId: string | null; onClose: () => void }) {
  const sessions = snapshot.sessions;
  const firstId = selectedId && sessions.some((s) => s.session === selectedId) ? selectedId : sessions[0]?.session ?? '';
  const secondId = sessions.find((s) => s.session !== firstId)?.session ?? firstId;
  const [leftId, setLeftId] = useState(firstId);
  const [rightId, setRightId] = useState(secondId);
  const [details, setDetails] = useState<Record<string, AgentInfo | null>>({});
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const left = sessions.find((s) => s.session === leftId) ?? null;
  const right = sessions.find((s) => s.session === rightId) ?? null;
  const dl = details[leftId];
  const dr = details[rightId];
  // 同 BattleReportModal：只挂一次 keydown/初始聚焦，避免快照推送导致父组件重渲染时抢走焦点（打断下拉选择）
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  useEffect(() => {
    let alive = true;
    for (const id of [leftId, rightId]) {
      if (!id) continue;
      getAgentDetail(id)
        .then((info) => {
          if (alive) setDetails((prev) => ({ ...prev, [id]: info }));
        })
        .catch(() => {
          if (alive) setDetails((prev) => ({ ...prev, [id]: null }));
        });
    }
    return () => {
      alive = false;
    };
  }, [leftId, rightId]);
  const rate = snapshot.settings.points_per_cny > 0 ? snapshot.settings.points_per_cny : 100;
  const cacheHit = (d: AgentInfo | null | undefined) =>
    d && d.billed_input_tokens > 0 && (d.cache_read_tokens ?? 0) > 0
      ? `${(((d.cache_read_tokens ?? 0) / d.billed_input_tokens) * 100).toFixed(1)}%`
      : snapshot.settings.estimate_cache_hit && snapshot.settings.cache_hit_rate > 0
        ? `≈ ${(snapshot.settings.cache_hit_rate * 100).toFixed(0)}%（估算）`
        : '—';
  const slope = (d: AgentInfo | null | undefined) => {
    if (!d || !d.steps?.length) return '—';
    const sum = d.steps.reduce((a, s) => a + s.assistant_tokens + s.tool_tokens, 0);
    return `${fmtInt(sum / d.steps.length)} tok/轮`;
  };
  const metrics: { label: string; l: string; r: string; hint?: string }[] = [
    { label: '模型', l: (left?.model || dl?.model || '—').slice(0, 28), r: (right?.model || dr?.model || '—').slice(0, 28) },
    { label: '轮次', l: `${left?.turns ?? 0} 轮`, r: `${right?.turns ?? 0} 轮` },
    { label: '工具调用', l: `${left?.tool_calls ?? 0} 次`, r: `${right?.tool_calls ?? 0} 次` },
    { label: '输出 Token', l: compactTok(left?.out_tokens ?? 0), r: compactTok(right?.out_tokens ?? 0) },
    { label: '计费输入 Token', l: compactTok(left?.billed_input_tokens ?? 0), r: compactTok(right?.billed_input_tokens ?? 0) },
    { label: '上下文占用', l: left?.context_pct !== null && left?.context_pct !== undefined ? `${left.context_pct.toFixed(1)}%` : dl?.context_pct !== null && dl?.context_pct !== undefined ? `${dl.context_pct.toFixed(1)}%` : '—', r: right?.context_pct !== null && right?.context_pct !== undefined ? `${right.context_pct.toFixed(1)}%` : dr?.context_pct !== null && dr?.context_pct !== undefined ? `${dr.context_pct.toFixed(1)}%` : '—' },
    { label: '上下文膨胀斜率', l: slope(dl), r: slope(dr), hint: '平均每轮新增上下文 Token（模型输出 + 工具结果）' },
    { label: '缓存命中（显式）', l: cacheHit(dl), r: cacheHit(dr), hint: '仅统计轨迹里带显式缓存字段的轮次；无显式字段时显示 —' },
    { label: '估算消耗', l: `${fmtPoints(pointsOf(left?.cost_cny ?? 0, rate))} 点`, r: `${fmtPoints(pointsOf(right?.cost_cny ?? 0, rate))} 点`, hint: '按当前价目表估算，非官方账单' },
    { label: '最常工具', l: [...(dl?.tool_stats ?? [])].sort((a, b) => b.calls - a.calls)[0]?.name || '—', r: [...(dr?.tool_stats ?? [])].sort((a, b) => b.calls - a.calls)[0]?.name || '—' },
    { label: '子智能体', l: `${Math.max(0, (left?.agent_count ?? 1) - 1)} 个`, r: `${Math.max(0, (right?.agent_count ?? 1) - 1)} 个` },
    { label: '最近活跃', l: left?.last_active || '—', r: right?.last_active || '—' },
  ];
  const picker = (val: string, set: (v: string) => void, label: string) => (
    <select className="select" style={{ height: 34, fontSize: '0.88rem', minWidth: 0, flex: 1 }} value={val} onChange={(e) => set(e.target.value)} aria-label={label}>
      {sessions.map((s) => (
        <option key={s.session} value={s.session}>
          {(s.title || s.session).slice(0, 32)} · {s.turns} 轮
        </option>
      ))}
    </select>
  );
  return (
    <div className="chart-modal" role="dialog" aria-modal="true" aria-label="双会话对比" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="glass-card" style={{ width: 'min(920px, 92vw)', maxHeight: '88vh', overflow: 'auto', padding: '16px 18px', display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div className="row-between gap-8">
          <div className="row gap-6">
            <Swords size={16} className="t-accent" />
            <span style={{ fontWeight: 700, fontSize: '1.12rem' }}>双会话对比</span>
            <span className="tiny t-muted">并排比较两个会话的成本、上下文与工具使用</span>
          </div>
          <button ref={closeRef} type="button" className="icon-btn" onClick={onClose} title="关闭（Esc）" aria-label="关闭双会话对比">
            <X size={16} />
          </button>
        </div>
        <div className="row gap-8" style={{ alignItems: 'center' }}>
          {picker(leftId, setLeftId, '左侧会话')}
          <button
            type="button"
            className="icon-btn"
            style={{ width: 32, height: 32, flex: 'none' }}
            title="交换左右会话"
            aria-label="交换左右会话"
            onClick={() => {
              setLeftId(rightId);
              setRightId(leftId);
            }}
          >
            <ArrowLeftRight size={14} />
          </button>
          {picker(rightId, setRightId, '右侧会话')}
        </div>
        <div className="glass-inset" style={{ padding: 0, overflow: 'hidden' }}>
          <table className="tbl" style={{ fontSize: '0.9rem' }}>
            <thead>
              <tr>
                <th style={{ width: '36%' }}>指标</th>
                <th style={{ width: '32%', textAlign: 'center' }}>{left ? sessionLabel(left).slice(0, 18) : '会话 A'}</th>
                <th style={{ width: '32%', textAlign: 'center' }}>{right ? sessionLabel(right).slice(0, 18) : '会话 B'}</th>
              </tr>
            </thead>
            <tbody>
              {metrics.map((m) => (
                <tr key={m.label}>
                  <td className="t-muted" title={m.hint}>{m.label}</td>
                  <td className="mono" style={{ textAlign: 'center', fontWeight: 700 }}>{m.l}</td>
                  <td className="mono" style={{ textAlign: 'center', fontWeight: 700 }}>{m.r}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {leftId === rightId && <div className="tiny t-muted">两侧选择了同一个会话；切换右侧下拉框即可开始对比。</div>}
      </div>
    </div>
  );
}