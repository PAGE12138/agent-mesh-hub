import { randomBytes } from 'node:crypto';
import type { AgentType, ApprovalRecord } from '@agenthub/shared';
import { hubEvents } from '../events.js';

export type ApprovalDecision = 'allow_once' | 'allow_always' | 'deny';

export interface ApprovalOutcome {
  approved: boolean;
  allowAlways?: boolean;
  note?: string;
}

interface PendingWaiter {
  resolve: (outcome: ApprovalOutcome) => void;
  timer: NodeJS.Timeout;
}

class ApprovalRegistry {
  private readonly records = new Map<string, ApprovalRecord>();
  private readonly waiters = new Map<string, PendingWaiter>();

  list(conversationId?: string): ApprovalRecord[] {
    const all = Array.from(this.records.values());
    const filtered = conversationId ? all.filter((r) => r.conversationId === conversationId) : all;
    return filtered.sort((a, b) => b.createdAt - a.createdAt).slice(0, 60);
  }

  get(id: string): ApprovalRecord | null {
    return this.records.get(id) || null;
  }

  request(input: {
    conversationId: string;
    messageId: string;
    nodeId: string;
    agent: AgentType;
    toolName: string;
    title: string;
    detail: string;
    riskLevel?: 'low' | 'medium' | 'high';
    timeoutMs?: number;
  }): Promise<ApprovalOutcome> {
    const id = `apr-${randomBytes(5).toString('hex')}`;
    const record: ApprovalRecord = {
      id,
      conversationId: input.conversationId,
      messageId: input.messageId,
      nodeId: input.nodeId,
      agent: input.agent,
      toolName: input.toolName,
      title: input.title,
      detail: input.detail.slice(0, 2000),
      riskLevel: input.riskLevel || 'medium',
      status: 'pending',
      decisionNote: null,
      createdAt: Date.now(),
      decidedAt: null,
    };

    this.records.set(id, record);
    // Keep non-pending history bounded
    while (this.records.size > 120) {
      const oldest = Array.from(this.records.values())
        .filter((r) => r.status !== 'pending')
        .sort((a, b) => a.createdAt - b.createdAt)[0];
      if (!oldest) break;
      this.records.delete(oldest.id);
    }
    hubEvents.broadcast('approval.updated', record);

    const timeoutMs = input.timeoutMs ?? 10 * 60_000;
    const timeoutLabel =
      timeoutMs >= 60_000
        ? `${Math.round(timeoutMs / 60_000)} 分钟`
        : `${Math.max(1, Math.round(timeoutMs / 1000))} 秒`;
    return new Promise<ApprovalOutcome>((resolve) => {
      const timer = setTimeout(() => {
        this.finish(id, false, false, `等待用户审批超时（${timeoutLabel}）`);
      }, timeoutMs);
      timer.unref?.();
      this.waiters.set(id, { resolve, timer });
    });
  }

  decide(id: string, decision: ApprovalDecision, note?: string): ApprovalRecord | null {
    const rec = this.records.get(id);
    if (!rec) return null;
    if (rec.status !== 'pending') return rec;

    const approved = decision === 'allow_once' || decision === 'allow_always';
    const allowAlways = decision === 'allow_always';
    this.finish(id, approved, allowAlways, note);

    if (allowAlways) {
      // Auto-approve other non-high-risk pending requests in the same conversation
      for (const other of this.records.values()) {
        if (other.conversationId === rec.conversationId && other.status === 'pending' && other.riskLevel !== 'high') {
          this.finish(other.id, true, true, '已开启本对话自动放行');
        }
      }
    }
    return this.records.get(id) || null;
  }

  denyAllForConversation(conversationId: string, reason = '已停止当前运行') {
    for (const rec of this.records.values()) {
      if (rec.conversationId === conversationId && rec.status === 'pending') {
        this.finish(rec.id, false, false, reason);
      }
    }
  }

  denyAllForNode(nodeId: string, reason = '节点已删除') {
    for (const rec of this.records.values()) {
      if (rec.nodeId === nodeId && rec.status === 'pending') {
        this.finish(rec.id, false, false, reason);
      }
    }
  }

  denyAll(reason = '服务正在重启') {
    for (const rec of this.records.values()) {
      if (rec.status === 'pending') {
        this.finish(rec.id, false, false, reason);
      }
    }
  }

  private finish(id: string, approved: boolean, allowAlways: boolean, note?: string) {
    const rec = this.records.get(id);
    if (rec && rec.status === 'pending') {
      const updated: ApprovalRecord = {
        ...rec,
        status: approved ? 'approved' : 'denied',
        decisionNote: note?.trim() || null,
        decidedAt: Date.now(),
      };
      this.records.set(id, updated);
      hubEvents.broadcast('approval.updated', updated);
    }
    const waiter = this.waiters.get(id);
    if (waiter) {
      clearTimeout(waiter.timer);
      this.waiters.delete(id);
      waiter.resolve({ approved, allowAlways, note });
    }
  }
}

export const approvalRegistry = new ApprovalRegistry();
