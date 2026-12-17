import { useState } from 'react';
import { motion } from 'motion/react';
import { Check, CheckCircle2, Loader2, ShieldAlert, ShieldCheck, X, XCircle } from 'lucide-react';
import type { ApprovalRecord, NodeRecord } from '@agenthub/shared';
import { api } from '../api';
import { useAppStore } from '../store';
import { Badge, Button, Input } from './ui/primitives';

export function ApprovalCard({
  approval,
  nodes,
}: {
  approval: ApprovalRecord;
  nodes: NodeRecord[];
}) {
  const { upsertApprovalLocal, showToast } = useAppStore();
  const [submitting, setSubmitting] = useState<'allow_once' | 'allow_always' | 'deny' | null>(null);
  const [denyReason, setDenyReason] = useState('');
  const [showDenyNote, setShowDenyNote] = useState(false);

  const node = nodes.find((n) => n.id === approval.nodeId);

  const handleDecide = async (decision: 'allow_once' | 'allow_always' | 'deny') => {
    if (submitting) return;
    setSubmitting(decision);
    try {
      const res = await api.decideApproval(
        approval.id,
        decision,
        decision === 'deny' ? denyReason.trim() || undefined : undefined,
      );
      if (res.approval) upsertApprovalLocal(res.approval);
      if (decision === 'allow_always') {
        showToast('已批准并切换当前对话为自动执行模式');
      } else if (decision === 'allow_once') {
        showToast(`已允许本次 ${approval.toolName} 操作`);
      } else {
        showToast(`已拒绝 ${approval.toolName} 权限请求`);
      }
    } catch (err) {
      showToast(`提交审批失败: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSubmitting(null);
    }
  };

  if (approval.status !== 'pending') {
    const approved = approval.status === 'approved';
    return (
      <div className="flex items-center justify-between gap-2 rounded-xl border border-white/[0.07] bg-white/[0.02] px-3.5 py-2 text-xs text-zinc-400">
        <div className="flex min-w-0 items-center gap-2">
          {approved ? (
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
          ) : (
            <XCircle className="h-3.5 w-3.5 shrink-0 text-red-400" />
          )}
          <span className="font-medium text-zinc-200">{approved ? '已允许' : '已拒绝'}</span>
          <span className="font-mono-code rounded border border-white/[0.08] bg-white/[0.03] px-1.5 py-0.5 text-[10.5px]">
            {approval.toolName}
          </span>
          <span className="truncate text-zinc-500">{approval.title}</span>
        </div>
        {approval.decisionNote && (
          <span className="shrink-0 truncate text-[11px] text-zinc-500">{approval.decisionNote}</span>
        )}
      </div>
    );
  }

  const riskTone =
    approval.riskLevel === 'high' ? 'offline' : approval.riskLevel === 'low' ? 'online' : 'warn';
  const riskLabel =
    approval.riskLevel === 'high' ? '高风险' : approval.riskLevel === 'low' ? '低风险' : '需确认';

  return (
    <motion.div
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      className="overflow-hidden rounded-2xl border border-amber-400/35 bg-amber-400/[0.06] shadow-[0_12px_36px_rgba(0,0,0,0.28)]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-400/20 px-4 py-2.5">
        <div className="flex items-center gap-2 text-xs">
          <span className="flex h-6 w-6 items-center justify-center rounded-lg border border-amber-400/30 bg-amber-400/15 text-amber-300">
            <ShieldAlert className="h-3.5 w-3.5" />
          </span>
          <span className="font-semibold text-zinc-100">Agent 请求执行权限</span>
          <span className="font-mono-code rounded border border-white/[0.1] bg-white/[0.04] px-1.5 py-0.5 text-[10.5px] text-zinc-300">
            {node?.name || approval.nodeId} · {approval.agent}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <Badge tone="accent" className="font-mono-code">
            {approval.toolName}
          </Badge>
          <Badge tone={riskTone}>{riskLabel}</Badge>
        </div>
      </div>

      <div className="space-y-2.5 px-4 py-3">
        <div className="text-[13px] font-medium text-zinc-100">{approval.title}</div>

        {approval.detail && (
          <pre className="font-mono-code max-h-44 overflow-auto whitespace-pre-wrap break-words rounded-xl border border-white/[0.08] bg-[#0b0b0f] p-3 text-[11.5px] leading-relaxed text-zinc-200">
            {approval.detail}
          </pre>
        )}

        {showDenyNote && (
          <div className="flex items-center gap-2">
            <Input
              value={denyReason}
              onChange={(e) => setDenyReason(e.target.value)}
              placeholder="可选：说明拒绝原因或替代要求，将反馈给 Agent..."
              className="h-8 min-w-0 flex-1 text-xs"
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleDecide('deny');
              }}
            />
            <Button
              size="sm"
              variant="danger"
              disabled={submitting !== null}
              onClick={() => void handleDecide('deny')}
            >
              {submitting === 'deny' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <X className="h-3.5 w-3.5" />}
              确认拒绝
            </Button>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <span className="text-[11px] text-zinc-400">Agent 当前已暂停，等待你的选择后继续执行</span>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="primary"
              disabled={submitting !== null}
              onClick={() => void handleDecide('allow_once')}
            >
              {submitting === 'allow_once' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Check className="h-3.5 w-3.5" />
              )}
              允许本次
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={submitting !== null}
              onClick={() => void handleDecide('allow_always')}
            >
              {submitting === 'allow_always' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
              )}
              本对话始终允许
            </Button>
            {!showDenyNote ? (
              <Button
                size="sm"
                variant="danger"
                disabled={submitting !== null}
                onClick={() => setShowDenyNote(true)}
              >
                <X className="h-3.5 w-3.5" />
                拒绝
              </Button>
            ) : (
              <Button size="sm" variant="ghost" onClick={() => setShowDenyNote(false)}>
                取消
              </Button>
            )}
          </div>
        </div>
      </div>
    </motion.div>
  );
}
