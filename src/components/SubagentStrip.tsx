import { ChevronRight, Bot } from 'lucide-react';
import type { AgentSummary } from '../types';
import { money, pct } from '../lib/format';
import type { PricingConfig } from '../types';

function shortRole(a: AgentSummary): string {
  const h = (a.role_hint || '').trim();
  if (!h) return a.is_main ? '主智能体' : a.agent_id;
  const parts = h.split('·').map((x) => x.trim()).filter(Boolean);
  return parts.length > 1 ? parts[parts.length - 1] : h;
}

/** 多会话活跃态 & 子智能体监控条（概览页） */
export function SubagentStrip({ agents, pricing, onMore }: { agents: AgentSummary[]; pricing?: PricingConfig | null; onMore?: () => void }) {
  if (agents.length === 0) return null;
  const subs = agents.filter((a) => !a.is_main);
  const running = agents.filter((a) => a.status === 'running').length;
  const waiting = agents.filter((a) => a.status === 'waiting').length;
  // 只有一个主智能体且已静止时，不占用概览首屏
  if (subs.length === 0 && running === 0 && waiting === 0) return null;
  return (
    <div className="glass-card" style={{ padding: '8px 10px' }}>
      <div className="row-between" style={{ marginBottom: 6 }}>
        <div className="row gap-5">
          <Bot size={13} className="t-accent" />
          <span style={{ fontWeight: 700, fontSize: '0.86rem' }}>运行中 / 子智能体</span>
          <span className="tiny t-muted">
            {agents.length} 个{agents.length > 1 ? ` · ${running} 运行 · ${waiting} 等待` : ''}
          </span>
        </div>
        {onMore && (
          <button type="button" className="btn btn-ghost" style={{ height: 20, padding: '0 4px', fontSize: '0.74rem', color: 'rgb(var(--accent-rgb))' }} onClick={onMore}>
            详情 <ChevronRight size={12} />
          </button>
        )}
      </div>
      <div className="row gap-6" style={{ overflowX: 'auto', paddingBottom: 1 }}>
        {agents.map((a) => (
          <div key={a.agent_id} className="glass-inset" style={{ padding: '5px 8px', flex: '0 0 auto', minWidth: 116 }}>
            <div className="row gap-5">
              <span className={`dot dot--${a.status === 'running' ? 'running' : a.status === 'waiting' ? 'waiting' : 'idle'}`} />
              <span className="truncate" style={{ fontSize: '0.78rem', fontWeight: 600, maxWidth: 108 }} title={`${a.role_hint || a.agent_id} · ${a.agent_id}`}>
                {shortRole(a)}
              </span>
              {a.is_main && (
                <span className="chip chip-accent" style={{ height: 15, fontSize: '0.62rem', padding: '0 4px' }}>
                  主
                </span>
              )}
            </div>
            <div className="mono tiny t-muted" style={{ marginTop: 2 }}>
              {a.turns} 轮 · {money(a.cost_cny, pricing)} · {a.tool_calls} 工具
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function agentStatusLabel(status: string): string {
  return status === 'running' ? '运行中' : status === 'waiting' ? '等待中' : '已静止';
}

export function subagentShare(a: AgentSummary, total: number): string {
  return total > 0 ? pct((a.out_tokens / total) * 100, 0) : '—';
}