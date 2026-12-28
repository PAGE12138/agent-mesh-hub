import { isComposing } from '../lib/keyboard';
import { lazy, memo, useMemo, useRef, useState, type ReactNode } from 'react';
import { hasMath } from '../lib/math-markdown';
import { messageMathHTML } from '../lib/math-clipboard';
import { motion } from 'motion/react';
import {
  Check,
  CheckCircle2,
  ChevronRight,
  Copy,
  Download,
  FileText,
  GitFork,
  GraduationCap,
  Hourglass,
  Loader2,
  Pencil,
  RefreshCw,
  RotateCcw,
  Square,
  XCircle,
} from 'lucide-react';
import type {
  AgentType,
  ApprovalRecord,
  ChatAttachment,
  ChatMessageRecord,
  DelegationSummary,
  NodeRecord,
} from '@agenthub/shared';
import type { PreviewArtifact } from '../lib/preview-doc';
import { isSshCommandDelegation, meshFocus, meshStatus } from '../lib/mesh';
import { useAppStore } from '../store';
import { AgentActivityFeed } from './AgentActivityFeed';
import { AgentIcon } from './AgentIcon';
import { ApprovalCard } from './ApprovalCard';
import { Button } from './ui/primitives';

const PlainMessage = memo(function PlainMessage({ content }: { content: string }) {
  const text = content.replace(/<(?:thinking|think)>[\s\S]*?(?:<\/(?:thinking|think)>|$)/gi, '');
  return <div className="whitespace-pre-wrap break-words">{text}</div>;
});

// A tab can outlive the hashed chunks of a previous web deployment.
// Keep messages readable and the composer usable if that import fails.
const MarkdownView = lazy(() => import('./MarkdownView')
  .then(m => ({ default: m.MarkdownView }))
  .catch(() => {
    useAppStore.getState().showToast('富文本加载失败，已显示纯文本，刷新页面可重试');
    return { default: PlainMessage };
  }));

const IMAGE_FILE_EXT_RE = /\.(png|jpg|jpeg|webp|gif)$/i;

export function isImageAttachment(att: ChatAttachment): boolean {
  if (att.kind === 'image') return true;
  if (att.kind === 'file') return false;
  return att.mimeType.startsWith('image/') || IMAGE_FILE_EXT_RE.test(att.name || att.url);
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatCharCount(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k` : `${n}`;
}

export function hasRichMarkdown(text: string): boolean {
  if (/```/.test(text)) return true;
  if (/\|.+\|\s*\n\s*\|[\s:|-]+\|/.test(text)) return true;
  if (/(?:^|\n)[^\n]*\t[^\n]*\n[^\n]*\t/.test(text)) return true;
  if (hasMath(text)) return true;
  if (/^#{1,3}\s/m.test(text)) return true;
  return false;
}

export function renderUserTextWithMentions(text: string) {
  const slashMatch = text.match(/^(\/[a-zA-Z0-9._-]+)(?=\s|$)([\s\S]*)$/);
  const leadingSlash = slashMatch ? slashMatch[1] : null;
  const body = slashMatch ? slashMatch[2] : text;
  const parts = body.split(/(@[a-zA-Z0-9._-]+(?:\/(?:agy|claude|codex|penguin))?(?:#[^\s，。！？,]+)?)/g);
  return (
    <>
      {leadingSlash && (
        <span className="font-mono-code mr-1 inline-flex items-center rounded-md border border-sky-400/30 bg-sky-400/15 px-1.5 py-0.5 text-[12px] font-medium text-sky-200">
          {leadingSlash}
        </span>
      )}
      {parts.map((part, i) => {
        if (part.startsWith('@') && part.length > 1) {
          return (
            <span
              key={i}
              className="font-mono-code mx-0.5 inline-flex items-center rounded-md border border-sky-400/30 bg-sky-400/15 px-1.5 py-0.5 text-[12px] font-medium text-sky-200"
            >
              {part}
            </span>
          );
        }
        return <span key={i}>{part}</span>;
      })}
    </>
  );
}

export function ActionIconBtn({
  icon,
  label,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  onClick: () => void;
}) {
  return (
    <div className="group/tip relative inline-flex">
      <button
        type="button"
        aria-label={label}
        onClick={onClick}
        className="flex size-7 shrink-0 items-center justify-center whitespace-nowrap rounded-lg text-zinc-500 [&>svg]:size-3.5 transition-colors hover:bg-white/[0.07] hover:text-zinc-200 cursor-pointer active:scale-95"
      >
        {icon}
      </button>
      <span aria-hidden="true" className="pointer-events-none absolute bottom-full left-1/2 z-30 mb-1.5 -translate-x-1/2 whitespace-nowrap rounded-md border border-white/[0.1] bg-[#141418]/95 px-2 py-0.5 text-[11px] font-medium text-zinc-200 opacity-0 shadow-lg backdrop-blur-md transition-opacity duration-150 group-hover/tip:opacity-100 group-has-[:focus-visible]/tip:opacity-100">
        {label}
      </span>
    </div>
  );
}

export const DelegationSummaryCard = memo(function DelegationSummaryCard({
  delegations,
  nodes,
  onOpen,
}: {
  delegations: DelegationSummary[];
  nodes: NodeRecord[];
  onOpen: (focusId: string) => void;
}) {
  const sorted = useMemo(
    () => delegations.slice().sort((a, b) => a.startedAt - b.startedAt),
    [delegations],
  );
  const agentSorted = useMemo(() => sorted.filter((d) => !isSshCommandDelegation(d)), [sorted]);
  const sshSorted = useMemo(() => sorted.filter(isSshCommandDelegation), [sorted]);
  const runningList = sorted.filter((d) => d.status === 'running');
  const stopped = sorted.filter(d => meshStatus(d) === 'stopped').length;
  const errorCount = sorted.filter(d => d.status === 'error').length - stopped;
  const runningCount = runningList.length;
  const queued = useAppStore(s => runningList.filter(d => s.waitingPeers[d.id]).length);

  const peers = useMemo(() => {
    const source = agentSorted.length > 0 ? agentSorted : sshSorted;
    const seen = new Set<string>();
    const out: { key: string; name: string; agent: AgentType }[] = [];
    for (const d of source) {
      const k = `${d.toNodeId}:${d.toAgent}`;
      if (seen.has(k)) continue;
      seen.add(k);
      const n = nodes.find((x) => x.id === d.toNodeId);
      out.push({ key: k, name: n?.name || d.toNodeId, agent: d.toAgent });
    }
    return out;
  }, [agentSorted, sshSorted, nodes]);

  const totalSpanMs = useMemo(() => {
    if (sorted.length === 0) return null;
    const minStart = sorted[0].startedAt;
    let maxEnd = 0;
    for (const d of sorted) {
      const end = d.finishedAt ?? (d.durationMs != null ? d.startedAt + d.durationMs : 0);
      if (end > maxEnd) maxEnd = end;
    }
    return maxEnd > minStart ? maxEnd - minStart : sorted.reduce((acc, d) => acc + (d.durationMs || 0), 0) || null;
  }, [sorted]);

  const focusId = meshFocus(sorted)?.id || '';
  const visiblePeers = peers.slice(0, 3);
  const extraPeerCount = Math.max(0, peers.length - visiblePeers.length);

  const summaryTitle = queued > 0
    ? `跨设备协同 · 排队 ${queued}${runningCount > queued ? ' · 执行中 ' + (runningCount - queued) : ''}`
    : runningCount > 0
      ? agentSorted.length > 0
        ? `跨设备协同中 · ${agentSorted.length} 轮对话${sshSorted.length > 0 ? ` · ${sshSorted.length} 条命令` : ''}`
        : `跨机命令执行中 · ${runningCount}/${sshSorted.length}`
      : agentSorted.length > 0
        ? `跨设备协同 · ${agentSorted.length} 轮对话${sshSorted.length > 0 ? ` · ${sshSorted.length} 条命令` : ''}`
        : `跨机 SSH 操作 · ${sshSorted.length} 条命令`;

  return (
    <button
      type="button"
      onClick={() => onOpen(focusId)}
      className={`ovis-tonal-card group/del flex w-full shrink-0 whitespace-nowrap items-center justify-between gap-2 rounded-2xl px-3.5 py-2.5 text-left transition-colors cursor-pointer active:scale-[0.995] ${
        runningCount > 0 ? 'ring-1 ring-sky-400/35' : ''
      }`}
    >
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-1.5">
        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-sky-400/12 text-sky-400">
          {queued && queued === runningCount ? (
            <Hourglass className="h-3.5 w-3.5 text-amber-400" />
          ) : runningCount > 0 ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : errorCount > 0 ? (
            <XCircle className="h-3.5 w-3.5 text-red-400" />
          ) : stopped ? (
            <Square className="h-3 w-3 text-zinc-400" />
          ) : (
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
          )}
        </span>

        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs">
          <span className="whitespace-normal font-medium text-zinc-100">{summaryTitle}</span>
          {errorCount > 0 && (
            <span className="shrink-0 text-[11px] text-red-400">{errorCount} 失败</span>
          )}
          {stopped > 0 && <span className="text-[11px] text-zinc-400">{stopped} 已停止</span>}
        </div>

        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {visiblePeers.map((p) => (
            <span
              key={p.key}
              className="ovis-pill-surface inline-flex max-w-[165px] items-center gap-1 rounded-lg px-2 py-0.5 text-[11px] text-zinc-300"
            >
              <AgentIcon agent={p.agent} className="h-3 w-3 shrink-0" />
              <span className="truncate">{p.name}</span>
            </span>
          ))}
          {extraPeerCount > 0 && (
            <span className="font-mono-code text-[11px] text-zinc-500">+{extraPeerCount}</span>
          )}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-2 text-xs text-zinc-400 transition-colors group-hover/del:text-zinc-100">
        {totalSpanMs != null && runningCount === 0 && (
          <span className="font-mono-code hidden sm:inline text-[11px] text-zinc-500 tabular-nums">
            {(totalSpanMs / 1000).toFixed(1)}s
          </span>
        )}
        <span className="sr-only shrink-0 whitespace-nowrap font-medium text-[11.5px] text-sky-400 sm:not-sr-only">
          协同脉络
        </span>
        <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-500 transition-transform group-hover/del:translate-x-0.5 group-hover/del:text-sky-400" />
      </div>
    </button>
  );
});

export const AssistantMessageBlock = memo(function AssistantMessageBlock({
  msg,
  nodes,
  relatedDelegations,
  relatedApprovals,
  onOpenDelegation,
  onCopy,
  onRegenerate,
  onBranch,
  onRollback,
  onAbort,
  onRetryStalled,
  onOpenArtifact,
  onPreviewImage,
}: {
  msg: ChatMessageRecord;
  nodes: NodeRecord[];
  relatedDelegations: DelegationSummary[];
  relatedApprovals: ApprovalRecord[];
  onOpenDelegation: (id: string) => void;
  onCopy: (content: string, html?: string) => Promise<boolean>;
  onRegenerate: (msgId: string) => void;
  onBranch: (msgId: string) => void;
  onRollback: (msgId: string) => void;
  onAbort?: () => void;
  onRetryStalled?: (msg: ChatMessageRecord) => void;
  onOpenArtifact: (artifact: PreviewArtifact) => void;
  onPreviewImage?: (att: ChatAttachment) => void;
}) {
  const [copied, setCopied] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const node = nodes.find((n) => n.id === msg.nodeId);
  const study = msg.steps.some(step => step.id === 'study');
  const childCount = msg.steps.filter(step => step.codexChild).length;
  const waiting = useAppStore(s => {
    const task = s.waitingChats[msg.conversationId];
    return msg.status === 'streaming' && task?.messageId === msg.id ? task.reason : undefined;
  });

  const handleCopy = async () => {
    const ok = await onCopy(msg.content, messageMathHTML(body.current));
    if (!ok) return;
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <motion.div
      initial={msg.status === 'streaming' ? { opacity: 0, y: 6 } : false}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.16 }}
      className="group space-y-2.5"
    >
      <div className="flex flex-wrap items-center gap-2 text-[13px]">
        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-white/[0.05]">
          {study ? <GraduationCap className="h-4 w-4 text-sky-400" /> : <AgentIcon agent={msg.agent} className="h-4 w-4" />}
        </div>
        <span className="font-medium text-zinc-100">{study ? '学习陪练' : node?.name || msg.agent}</span>
        <span className="rounded-md bg-white/[0.05] px-1.5 py-0.5 text-[11px] font-medium text-zinc-400">
          {study ? msg.model : msg.agent}
        </span>
        {waiting ? (
          <span role="status" className="inline-flex shrink-0 items-center gap-1 text-[11.5px] text-amber-400">
            <Hourglass className="h-3 w-3" /> {waiting === 'session' ? '等待会话' : '等待设备资源'}
          </span>
        ) : msg.status === 'streaming' && (
          <span className="inline-flex items-center gap-1 text-[11.5px] text-sky-400">
            <Loader2 className="h-3 w-3 animate-spin" /> 执行中
          </span>
        )}
        {childCount > 0 && (
          <button type="button" onClick={() => useAppStore.getState().setMeshDrawerOpen(true, 'children')}
            className="ovis-pill-surface inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-lg px-2 text-xs text-zinc-300">
            <GitFork className="h-3.5 w-3.5" />子对话 {childCount}<ChevronRight className="h-3 w-3" />
          </button>
        )}
      </div>

      {!waiting && <AgentActivityFeed
        steps={msg.steps}
        isStreaming={msg.status === 'streaming'}
        totalDurationMs={msg.durationMs}
        contentLength={msg.content.length}
        onAbort={onAbort}
        onRetryStalled={onRetryStalled ? () => onRetryStalled(msg) : undefined}
      />}

      {relatedDelegations.length > 0 && (
        <div className="ml-8">
          <DelegationSummaryCard
            delegations={relatedDelegations}
            nodes={nodes}
            onOpen={onOpenDelegation}
          />
        </div>
      )}

      {relatedApprovals.length > 0 && (
        <div className="ml-8 space-y-2">
          {relatedApprovals.map((a) => (
            <ApprovalCard key={a.id} approval={a} nodes={nodes} />
          ))}
        </div>
      )}

      <div className="ml-8" ref={body}>
        {msg.content ? (
          <MarkdownView
            content={msg.content}
            localStudy={study}
            nodeId={study ? undefined : msg.nodeId}
            streaming={msg.status === 'streaming'}
            onOpenArtifact={study ? undefined : onOpenArtifact}
            onPreviewImage={onPreviewImage}
          />
        ) : !waiting && msg.status === 'streaming' ? (
          <div className="flex items-center gap-2.5 py-1 text-xs text-zinc-400">
            <span className="ovis-think-dots" aria-hidden="true"><i /><i /><i /></span>
            <span>{study ? '正在核对学习资料…' : '正在等待远端 Agent 返回内容...'}</span>
          </div>
        ) : null}

        {msg.error && (
          <div className="mt-2 rounded-xl border border-red-500/25 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-300">
            {msg.error}
          </div>
        )}

        {msg.status !== 'streaming' && (
          <div className="mt-2 flex flex-wrap items-center gap-1 opacity-80 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
            {msg.content && (
              <ActionIconBtn
                icon={copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                label={copied ? '已复制' : '复制输出'}
                onClick={handleCopy}
              />
            )}
            <ActionIconBtn
              icon={<RefreshCw className="h-3 w-3" />}
              label="重新生成"
              onClick={() => onRegenerate(msg.id)}
            />
            <ActionIconBtn
              icon={<GitFork className="h-3 w-3" />}
              label="新建分支"
              onClick={() => onBranch(msg.id)}
            />
            <ActionIconBtn
              icon={<RotateCcw className="h-3 w-3" />}
              label="回滚到此"
              onClick={() => onRollback(msg.id)}
            />
          </div>
        )}
      </div>
    </motion.div>
  );
});

export const UserMessageBlock = memo(function UserMessageBlock({
  msg,
  isStreaming,
  highlighted,
  onEditingChange,
  onCopy,
  onEditRerun,
  onBranch,
  onRollback,
  onPreviewImage,
}: {
  msg: ChatMessageRecord;
  isStreaming: boolean;
  highlighted?: boolean;
  onEditingChange: (id: string, editing: boolean) => void;
  onCopy: (content: string) => void;
  onEditRerun: (msgId: string, nextText: string) => Promise<void>;
  onBranch: (msgId: string) => void;
  onRollback: (msgId: string) => void;
  onPreviewImage?: (att: ChatAttachment) => void;
}) {
  const [editing, setEditingState] = useState(false);
  const setEditing = (value: boolean) => {
    setEditingState(value);
    onEditingChange(msg.id, value);
  };
  const [draft, setDraft] = useState(msg.content);
  const [copied, setCopied] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const handleCopy = () => {
    onCopy(msg.content);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  const handleSave = async () => {
    if (!draft.trim()) return;
    setSubmitting(true);
    try {
      await onEditRerun(msg.id, draft.trim());
      setEditing(false);
    } catch {
      // Keep editor open so user never loses edited text
    } finally {
      setSubmitting(false);
    }
  };

  if (editing) {
    return (
      <div className="flex justify-end">
        <div className="w-full max-w-[90%] rounded-2xl border border-sky-400/35 bg-[#13141a]/95 p-3 shadow-[0_12px_40px_rgba(0,0,0,0.45)] space-y-2.5">
          <textarea
            autoFocus
            rows={4}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (isComposing(e.nativeEvent)) return;
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                void handleSave();
              }
              if (e.key === 'Escape') setEditing(false);
            }}
            className="w-full resize-y rounded-lg border border-white/[0.08] bg-black/40 p-2.5 text-[13.5px] leading-relaxed text-zinc-100 outline-none focus:border-sky-400/50"
          />
          <div className="flex items-center justify-between text-[11px] text-zinc-500">
            <span>保存后将从此处截断后续回复并重新运行</span>
            <div className="flex items-center gap-1.5">
              <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
                取消
              </Button>
              <Button size="sm" variant="primary" disabled={submitting || !draft.trim()} onClick={() => void handleSave()}>
                保存并重跑
              </Button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="group flex flex-col items-end gap-1">
      <div className={`ovis-user-bubble max-w-[85%] rounded-2xl px-4 py-2.5 text-[14.5px] leading-[1.7] text-zinc-100 ${highlighted ? 'ovis-turn-flash' : ''}`}>
        {msg.attachments && msg.attachments.length > 0 && (
          <div className="mb-2.5 flex flex-wrap gap-2">
            {msg.attachments.map((att) =>
              isImageAttachment(att) ? (
                <button
                  key={att.id}
                  type="button"
                  onClick={() => onPreviewImage?.(att)}
                  title={att.name}
                  className="group/img relative overflow-hidden rounded-xl border border-white/[0.12] bg-black/20 cursor-pointer"
                >
                  <img
                    src={att.url}
                    alt={att.name}
                    className="h-24 max-w-[200px] object-cover transition-transform duration-150 group-hover/img:scale-[1.03]"
                  />
                </button>
              ) : (
                <a
                  key={att.id}
                  href={`${att.url}?download=1&name=${encodeURIComponent(att.name)}`}
                  download={att.name}
                  className="inline-flex max-w-[260px] items-center gap-2 rounded-xl border border-white/[0.12] bg-black/25 px-3 py-2 text-xs text-zinc-200 no-underline transition-colors hover:border-sky-400/35 hover:bg-white/[0.06]"
                >
                  <FileText className="h-4 w-4 shrink-0 text-sky-400" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{att.name}</span>
                    <span className="font-mono-code block text-[11px] text-zinc-500">
                      {formatFileSize(att.size)}
                    </span>
                  </span>
                  <Download className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                </a>
              ),
            )}
          </div>
        )}
        {hasRichMarkdown(msg.content) ? (
          <MarkdownView content={msg.content} />
        ) : (
          <div className="whitespace-pre-wrap break-words">{renderUserTextWithMentions(msg.content)}</div>
        )}
      </div>

      <div className="flex items-center">
        <div className="ovis-hover-actions flex items-center gap-0.5 opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100 focus-within:opacity-100">
          <ActionIconBtn
            icon={copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
            label={copied ? '已复制' : '复制'}
            onClick={handleCopy}
          />
          {!isStreaming && (
            <>
              <ActionIconBtn
                icon={<Pencil className="h-3 w-3" />}
                label="编辑重跑"
                onClick={() => {
                  setDraft(msg.content);
                  setEditing(true);
                }}
              />
              <ActionIconBtn
                icon={<GitFork className="h-3 w-3" />}
                label="分支"
                onClick={() => onBranch(msg.id)}
              />
              <ActionIconBtn
                icon={<RotateCcw className="h-3 w-3" />}
                label="回滚到此"
                onClick={() => onRollback(msg.id)}
              />
            </>
          )}
        </div>
      </div>
    </div>
  );
});
