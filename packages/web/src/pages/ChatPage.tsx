import { lazy, memo, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowUp,
  AtSign,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  FileCode2,
  FileText,
  GitFork,
  History,
  Loader2,
  Network,
  PanelLeftOpen,
  Paperclip,
  Pencil,
  Play,
  RefreshCw,
  RotateCcw,
  Shield,
  ShieldCheck,
  Sigma,
  Slash,
  Square,
  TerminalSquare,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import type { AgentType, ApprovalRecord, ChatAttachment, ChatMessageRecord, DelegationRecord, MentionRef, NodeRecord, PastedTextBlock, PermissionMode, SlashCommandOption } from '@agenthub/shared';
import { api } from '../api';
import { EMPTY_DRAFT, useAppStore } from '../store';
import { AgentActivityFeed } from '../components/AgentActivityFeed';
import { AgentIcon } from '../components/AgentIcon';
import { ApprovalCard } from '../components/ApprovalCard';
import { AgentPickerPopover } from '../components/AgentPickerPopover';
import { ModelPickerPopover } from '../components/ModelPickerPopover';
import { AgyQuotaPopover } from '../components/AgyQuotaPopover';
import { FolderPickerPopover } from '../components/FolderPickerPopover';
import { MarkdownView } from '../components/MarkdownView';
import { ArtifactPreviewModal, type PreviewArtifact } from '../components/ArtifactPreviewModal';
import { ProjectConfigModal } from '../components/ProjectConfigModal';

const TerminalPanel = lazy(() =>
  import('../components/TerminalPanel').then((m) => ({ default: m.TerminalPanel })),
);
import { ChatTurnNavigator, type ChatTurnItem } from '../components/ChatTurnNavigator';
import { MentionCascadeMenu, type MentionSelection } from '../components/MentionCascadeMenu';
import { SlashCommandMenu } from '../components/SlashCommandMenu';
import { SheepLogo } from '../components/SheepLogo';
import { Button, Modal, useBackdropClose, useEscapeKey } from '../components/ui/primitives';
import { copyToClipboard } from '../lib/clipboard';

const PASTE_CHIP_MIN_CHARS = 600;
const PASTE_CHIP_MIN_LINES = 12;
const MAX_ATTACHMENTS = 10;
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
const IMAGE_FILE_EXT_RE = /\.(png|jpg|jpeg|webp|gif)$/i;
const EMPTY_DELEGATIONS: DelegationRecord[] = [];
const EMPTY_APPROVALS: ApprovalRecord[] = [];

function isImageAttachment(att: ChatAttachment): boolean {
  if (att.kind === 'image') return true;
  if (att.kind === 'file') return false;
  return att.mimeType.startsWith('image/') || IMAGE_FILE_EXT_RE.test(att.name || att.url);
}

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatCharCount(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k` : `${n}`;
}

function composeOutgoingContent(typedText: string, blocks?: PastedTextBlock[]): string {
  const parts: string[] = [];
  if (blocks && blocks.length > 0) {
    for (const b of blocks) {
      if (b.text) parts.push(b.text);
    }
  }
  const cleanTyped = typedText.trim();
  if (cleanTyped) parts.push(cleanTyped);
  return parts.join('\n\n');
}

function formatCompactTokens(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n >= 1_000_000) {
    const v = n / 1_000_000;
    return `${v >= 10 || Number.isInteger(v) ? v.toFixed(0) : v.toFixed(1).replace(/\.0$/, '')}M`;
  }
  if (n >= 10_000) return `${(n / 1000).toFixed(0)}k`;
  if (n >= 1_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  return `${Math.round(n)}`;
}

function inferClientContextWindow(agent: AgentType, model: string): number {
  const m = (model || '').toLowerCase();
  if (m.includes('gemini')) return 1_000_000;
  if (m.includes('claude')) return 200_000;
  if (m.includes('gpt-5') || m.includes('codex')) return 200_000;
  if (m.includes('gpt-4.1')) return 1_000_000;
  if (m.includes('o1') || m.includes('o3') || m.includes('o4')) return 200_000;
  if (agent === 'agy') return 1_000_000;
  if (agent === 'claude') return 200_000;
  if (agent === 'codex') return 200_000;
  return 128_000;
}

function estimateClientTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0x4e00 && code <= 0x9fff) cjk++;
  }
  const rest = text.length - cjk;
  return Math.max(1, Math.round(cjk * 1.45 + rest / 3.7));
}

function hasRichMarkdown(text: string): boolean {
  if (/```/.test(text)) return true;
  if (/\|.+\|\s*\n\s*\|[\s:|-]+\|/.test(text)) return true;
  if (/(?:^|\n)[^\n]*\t[^\n]*\n[^\n]*\t/.test(text)) return true;
  if (/\\\(|\\\[|\$\$/.test(text)) return true;
  if (/^#{1,3}\s/m.test(text)) return true;
  return false;
}

function htmlTableToMarkdown(table: Element): string {
  const trs = Array.from(table.querySelectorAll('tr'));
  if (trs.length === 0) return '';
  const rows = trs.map((tr) =>
    Array.from(tr.querySelectorAll('th, td')).map((cell) =>
      (cell.textContent || '').replace(/\s+/g, ' ').trim().replace(/\|/g, '\\|'),
    ),
  );
  const maxCols = Math.max(...rows.map((r) => r.length));
  if (maxCols === 0) return '';
  const normalized = rows.map((r, idx) => {
    if (idx === 0 && r.length === maxCols - 1) return ['', ...r];
    while (r.length < maxCols) r.push('');
    return r;
  });
  const header = `| ${normalized[0].join(' | ')} |`;
  const sep = `| ${Array(maxCols).fill('---').join(' | ')} |`;
  const body = normalized.slice(1).map((r) => `| ${r.join(' | ')} |`);
  return `\n${[header, sep, ...body].join('\n')}\n`;
}

function convertPastedHtmlWithTables(html: string): string | null {
  if (!/<table[\s>]/i.test(html)) return null;
  try {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const tables = Array.from(doc.body.querySelectorAll('table'));
    if (tables.length === 0) return null;
    for (const t of tables) {
      const mdTable = htmlTableToMarkdown(t);
      const pre = doc.createTextNode(`\n${mdTable}\n`);
      t.replaceWith(pre);
    }
    const blockTags = new Set(['P', 'DIV', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE']);
    const walk = (node: Node): string => {
      if (node.nodeType === Node.TEXT_NODE) return node.textContent || '';
      if (node.nodeType !== Node.ELEMENT_NODE) return '';
      const el = node as Element;
      if (el.tagName === 'BR') return '\n';
      const inner = Array.from(el.childNodes).map(walk).join('');
      return blockTags.has(el.tagName) ? `${inner}\n\n` : inner;
    };
    return walk(doc.body)
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  } catch {
    return null;
  }
}

function renderUserTextWithMentions(text: string) {
  // Match leading slash commands only (never absolute paths like /home/user/foo)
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

function ActionIconBtn({
  icon,
  label,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
}) {
  return (
    <div className="group/tip relative inline-flex">
      <button
        type="button"
        aria-label={label}
        onClick={onClick}
        className="flex h-7 w-7 items-center justify-center rounded-lg text-zinc-500 transition-colors hover:bg-white/[0.07] hover:text-zinc-200 cursor-pointer active:scale-95"
      >
        {icon}
      </button>
      <span className="pointer-events-none absolute bottom-full left-1/2 z-30 mb-1.5 -translate-x-1/2 whitespace-nowrap rounded-md border border-white/[0.1] bg-[#141418]/95 px-2 py-0.5 text-[11px] font-medium text-zinc-200 opacity-0 shadow-lg backdrop-blur-md transition-opacity duration-150 group-hover/tip:opacity-100">
        {label}
      </span>
    </div>
  );
}

const DelegationSummaryCard = memo(function DelegationSummaryCard({
  delegations,
  nodes,
  onOpen,
}: {
  delegations: DelegationRecord[];
  nodes: NodeRecord[];
  onOpen: (focusId: string) => void;
}) {
  const sorted = useMemo(
    () => delegations.slice().sort((a, b) => a.startedAt - b.startedAt),
    [delegations],
  );
  const agentSorted = useMemo(() => sorted.filter((d) => !d.prompt.startsWith('[SSH] ')), [sorted]);
  const sshSorted = useMemo(() => sorted.filter((d) => d.prompt.startsWith('[SSH] ')), [sorted]);
  const runningList = sorted.filter((d) => d.status === 'running');
  const errorCount = sorted.filter((d) => d.status === 'error').length;
  const runningCount = runningList.length;
  const totalCount = sorted.length;

  // Prefer real delegated Agents for peer badges; fall back to SSH target nodes when only SSH ran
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

  const focusId =
    runningList.find((d) => !d.prompt.startsWith('[SSH] '))?.id ||
    agentSorted[0]?.id ||
    runningList[0]?.id ||
    sorted[0]?.id ||
    '';
  const visiblePeers = peers.slice(0, 3);
  const extraPeerCount = Math.max(0, peers.length - visiblePeers.length);

  const summaryTitle =
    runningCount > 0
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
      className={`ovis-tonal-card group/del flex w-full items-center justify-between gap-3 rounded-2xl px-3.5 py-2.5 text-left transition-colors cursor-pointer active:scale-[0.995] ${
        runningCount > 0 ? 'ring-1 ring-sky-400/35' : ''
      }`}
    >
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-1.5">
        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-sky-400/12 text-sky-400">
          {runningCount > 0 ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : errorCount > 0 && errorCount === totalCount ? (
            <XCircle className="h-3.5 w-3.5 text-red-400" />
          ) : (
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
          )}
        </span>

        <div className="flex min-w-0 items-center gap-2 text-xs">
          <span className="shrink-0 font-medium text-zinc-100">{summaryTitle}</span>
          {errorCount > 0 && runningCount === 0 && (
            <span className="shrink-0 text-[11px] text-red-400">· {errorCount} 失败</span>
          )}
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
        <span className="shrink-0 whitespace-nowrap font-medium text-[11.5px] text-sky-400">
          协同脉络
        </span>
        <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-500 transition-transform group-hover/del:translate-x-0.5 group-hover/del:text-sky-400" />
      </div>
    </button>
  );
});

const AssistantMessageBlock = memo(function AssistantMessageBlock({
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
  relatedDelegations: DelegationRecord[];
  relatedApprovals: ApprovalRecord[];
  onOpenDelegation: (id: string) => void;
  onCopy: (content: string) => void;
  onRegenerate: (msgId: string) => void;
  onBranch: (msgId: string) => void;
  onRollback: (msgId: string) => void;
  onAbort?: () => void;
  onRetryStalled?: (msg: ChatMessageRecord) => void;
  onOpenArtifact: (artifact: PreviewArtifact) => void;
  onPreviewImage?: (att: ChatAttachment) => void;
}) {
  const [copied, setCopied] = useState(false);
  const node = nodes.find((n) => n.id === msg.nodeId);

  const handleCopy = () => {
    onCopy(msg.content);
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
      <div className="flex items-center gap-2 text-[13px]">
        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-white/[0.05]">
          <AgentIcon agent={msg.agent} className="h-4 w-4" />
        </div>
        <span className="font-medium text-zinc-100">{node?.name || msg.agent}</span>
        <span className="rounded-md bg-white/[0.05] px-1.5 py-0.5 text-[11px] font-medium text-zinc-400">
          {msg.agent}
        </span>
        {msg.status === 'streaming' && (
          <span className="inline-flex items-center gap-1 text-[11.5px] text-sky-400">
            <Loader2 className="h-3 w-3 animate-spin" /> 执行中
          </span>
        )}
      </div>

      <AgentActivityFeed
        steps={msg.steps}
        isStreaming={msg.status === 'streaming'}
        totalDurationMs={msg.durationMs}
        contentLength={msg.content.length}
        onAbort={onAbort}
        onRetryStalled={onRetryStalled ? () => onRetryStalled(msg) : undefined}
      />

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

      <div className="ml-8">
        {msg.content ? (
          <MarkdownView
            content={msg.content}
            nodeId={msg.nodeId}
            streaming={msg.status === 'streaming'}
            onOpenArtifact={onOpenArtifact}
            onPreviewImage={onPreviewImage}
          />
        ) : msg.status === 'streaming' ? (
          <div className="flex items-center gap-2.5 py-1 text-xs text-zinc-400">
            <span className="ovis-think-dots" aria-hidden="true"><i /><i /><i /></span>
            <span>正在等待远端 Agent 返回内容...</span>
          </div>
        ) : null}

        {msg.error && (
          <div className="mt-2 rounded-xl border border-red-500/25 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-300">
            {msg.error}
          </div>
        )}

        {/* Assistant Action Toolbar */}
        {msg.status !== 'streaming' && (
          <div className="mt-2 flex flex-wrap items-center gap-1 opacity-70 transition-opacity group-hover:opacity-100">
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

const UserMessageBlock = memo(function UserMessageBlock({
  msg,
  isStreaming,
  highlighted,
  onCopy,
  onEditRerun,
  onBranch,
  onRollback,
  onPreviewImage,
}: {
  msg: ChatMessageRecord;
  isStreaming: boolean;
  highlighted?: boolean;
  onCopy: (content: string) => void;
  onEditRerun: (msgId: string, nextText: string) => Promise<void>;
  onBranch: (msgId: string) => void;
  onRollback: (msgId: string) => void;
  onPreviewImage?: (att: ChatAttachment) => void;
}) {
  const [editing, setEditing] = useState(false);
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

      {/* User Action Toolbar */}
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

export function ChatPage({
  onOpenConnect,
  onOpenHistory,
  onOpenSkills,
  onOpenMobileMenu,
}: {
  onOpenConnect: () => void;
  onOpenHistory?: (nodeId?: string, agent?: AgentType) => void;
  onOpenSkills?: () => void;
  onOpenMobileMenu?: () => void;
}) {
  const {
    bootstrapped,
    nodes,
    workspaces,
    conversations,
    activeChatId,
    messagesByChat,
    queuedByChat,
    queuePausedByChat,
    draftsByChat,
    setChatDraft,
    clearChatDraft,
    delegations,
    approvals,
    commandsCache,
    loadNodeCommands,
    meshDrawerOpen,
    setMeshDrawerOpen,
    openDelegationDrawer,
    createNewChat,
    setActiveChatId,
    setMessagesLocal,
    upsertMessageLocal,
    enqueueMessage,
    shiftQueuedMessage,
    removeQueuedMessage,
    setQueuePaused,
    upsertConversationLocal,
    showToast,
  } = useAppStore();

  const activeConv = conversations.find((c) => c.id === activeChatId) || null;
  const draftKey = activeChatId || '__new__';
  const activeDraft = draftsByChat[draftKey] || EMPTY_DRAFT;
  const input = activeDraft.text;
  const pendingAttachments = activeDraft.attachments;
  const pastedBlocks = activeDraft.pastedBlocks;

  const setInput = useCallback(
    (val: string | ((prev: string) => string), targetKey: string = draftKey) => {
      setChatDraft(targetKey, (prev) => ({
        ...prev,
        text: typeof val === 'function' ? val(prev.text) : val,
      }));
    },
    [draftKey, setChatDraft],
  );
  const setPendingAttachments = useCallback(
    (
      val: ChatAttachment[] | ((prev: ChatAttachment[]) => ChatAttachment[]),
      targetKey: string = draftKey,
    ) => {
      setChatDraft(targetKey, (prev) => ({
        ...prev,
        attachments: typeof val === 'function' ? val(prev.attachments) : val,
      }));
    },
    [draftKey, setChatDraft],
  );
  const setPastedBlocks = useCallback(
    (
      val: PastedTextBlock[] | ((prev: PastedTextBlock[]) => PastedTextBlock[]),
      targetKey: string = draftKey,
    ) => {
      setChatDraft(targetKey, (prev) => ({
        ...prev,
        pastedBlocks: typeof val === 'function' ? val(prev.pastedBlocks) : val,
      }));
    },
    [draftKey, setChatDraft],
  );

  const hasLoadedChatMessages = !activeChatId || Object.prototype.hasOwnProperty.call(messagesByChat, activeChatId);
  const isLoadingInitialView = !bootstrapped || (Boolean(activeChatId) && !hasLoadedChatMessages);
  const messages = activeChatId ? messagesByChat[activeChatId] || [] : [];
  const chatQueue = activeChatId ? queuedByChat[activeChatId] || [] : [];
  const queuePaused = activeChatId ? Boolean(queuePausedByChat[activeChatId]) : false;
  const streamingMsg = messages.find((m) => m.status === 'streaming') || null;
  const isStreaming = Boolean(streamingMsg);

  const defaultNode =
    nodes.find((n) => n.status === 'online' && n.agents.includes('agy')) ||
    nodes.find((n) => n.status === 'online') ||
    nodes[0];

  const [draftNodeId, setDraftNodeId] = useState(defaultNode?.id || '');
  const [draftAgent, setDraftAgent] = useState<AgentType>((defaultNode?.agents[0] as AgentType) || 'agy');
  const [draftModel, setDraftModel] = useState('');
  const [draftCwd, setDraftCwd] = useState('~');
  const [draftWorkspaceId, setDraftWorkspaceId] = useState<string | null>(null);
  const [draftPermissionMode, setDraftPermissionMode] = useState<PermissionMode>('auto');
  const [previewArtifact, setPreviewArtifact] = useState<PreviewArtifact | null>(null);
  const [projectConfigOpen, setProjectConfigOpen] = useState(false);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [runningTerminals, setRunningTerminals] = useState(0);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && !e.altKey && !e.shiftKey && e.code === 'Backquote') {
        e.preventDefault();
        setTerminalOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const [lightboxImage, setLightboxImage] = useState<ChatAttachment | null>(null);
  const lightboxBackdropClose = useBackdropClose(() => setLightboxImage(null));
  const [editingPasteId, setEditingPasteId] = useState<string | null>(null);
  const [editingPasteDraft, setEditingPasteDraft] = useState('');
  const [confirmAction, setConfirmAction] = useState<{
    kind: 'rollback' | 'regenerate';
    messageId: string;
  } | null>(null);
  const [uploadingFiles, setUploadingFiles] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [showScrollDown, setShowScrollDown] = useState(false);
  const [highlightedMsgId, setHighlightedMsgId] = useState<string | null>(null);
  const highlightTimerRef = useRef<number | null>(null);
  const messageRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const dragDepthRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const slashToggleBtnRef = useRef<HTMLButtonElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);
  const lastSnappedChatRef = useRef<string | null>(null);
  const dispatchingQueueRef = useRef(false);

  useEscapeKey(Boolean(lightboxImage), () => setLightboxImage(null));

  const selectedNodeId = activeConv?.nodeId || draftNodeId || defaultNode?.id || '';
  const selectedAgent = activeConv?.agent || draftAgent;
  const selectedModel = activeConv ? activeConv.model : draftModel;
  const selectedCwd = activeConv?.cwd || draftCwd;
  const selectedWorkspaceId = activeConv ? activeConv.workspaceId : draftWorkspaceId;
  const selectedPermissionMode: PermissionMode = activeConv?.permissionMode || draftPermissionMode;

  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [slashQuery, setSlashQuery] = useState<string | null>(null);
  const [slashIndex, setSlashIndex] = useState(0);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);

  const cmdCacheKey = `${selectedNodeId}:${selectedAgent}:${selectedCwd || '~'}`;
  const cmdCacheEntry = commandsCache[cmdCacheKey];
  const filteredSlashCommands = useMemo<SlashCommandOption[]>(() => {
    const all = cmdCacheEntry?.commands || [];
    if (slashQuery === null) return all;
    const q = slashQuery.trim().toLowerCase();
    if (!q) return all;
    return all.filter(
      (c) => c.name.toLowerCase().includes(q) || c.label.toLowerCase().includes(q),
    );
  }, [cmdCacheEntry?.commands, slashQuery]);

  useEffect(() => {
    if (slashQuery !== null && selectedNodeId) {
      void loadNodeCommands(selectedNodeId, selectedAgent, selectedCwd || '~');
    }
  }, [slashQuery, selectedNodeId, selectedAgent, selectedCwd, loadNodeCommands]);

  useEffect(() => {
    setSlashIndex(0);
  }, [slashQuery, selectedNodeId, selectedAgent]);

  const chatApprovals = useMemo(
    () => (activeChatId ? approvals.filter((a) => a.conversationId === activeChatId) : EMPTY_APPROVALS),
    [activeChatId, approvals],
  );

  const delegationsByMsgId = useMemo(() => {
    const map = new Map<string, DelegationRecord[]>();
    for (const d of delegations) {
      if (!d.parentMessageId) continue;
      const arr = map.get(d.parentMessageId);
      if (arr) arr.push(d);
      else map.set(d.parentMessageId, [d]);
    }
    return map;
  }, [delegations]);

  const approvalsByMsgId = useMemo(() => {
    const map = new Map<string, ApprovalRecord[]>();
    for (const a of chatApprovals) {
      if (!a.messageId) continue;
      const arr = map.get(a.messageId);
      if (arr) arr.push(a);
      else map.set(a.messageId, [a]);
    }
    return map;
  }, [chatApprovals]);

  const prevTurnsRef = useRef<{ sig: string; items: ChatTurnItem[] }>({ sig: '', items: [] });
  const turnItems = useMemo<ChatTurnItem[]>(() => {
    let sig = '';
    for (let i = 0; i < messages.length; i++) {
      const m = messages[i];
      if (m.role === 'user') {
        sig += `${m.id}:${m.content.length}:${m.attachments?.length || 0}|`;
      }
    }
    if (sig === prevTurnsRef.current.sig) return prevTurnsRef.current.items;
    const items: ChatTurnItem[] = [];
    for (let i = 0; i < messages.length; i++) {
      const m = messages[i];
      if (m.role !== 'user') continue;
      const cleaned = m.content.replace(/\s+/g, ' ').trim();
      let label = cleaned.slice(0, 72);
      if (!label && m.attachments && m.attachments.length > 0) {
        const first = m.attachments[0];
        label = isImageAttachment(first) ? '[图片]' : `[附件] ${first.name}`;
      }
      items.push({ id: m.id, label: label || '未命名提问', createdAt: m.createdAt });
    }
    prevTurnsRef.current = { sig, items };
    return items;
  }, [messages]);

  const handleJumpToTurn = useCallback((id: string, isLast: boolean) => {
    const container = scrollContainerRef.current;
    const el = messageRefs.current.get(id);
    if (!container || !el) return;
    stickToBottomRef.current = isLast;
    const cRect = container.getBoundingClientRect();
    const eRect = el.getBoundingClientRect();
    const targetTop = Math.max(0, container.scrollTop + (eRect.top - cRect.top) - 24);
    container.scrollTo({ top: targetTop, behavior: 'smooth' });
    setHighlightedMsgId(id);
    if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = window.setTimeout(() => {
      setHighlightedMsgId((cur) => (cur === id ? null : cur));
    }, 1150);
  }, []);

  useEffect(
    () => () => {
      if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
    },
    [],
  );

  // Reset transient overlays & resize textarea whenever switching conversations
  useLayoutEffect(() => {
    stickToBottomRef.current = true;
    lastSnappedChatRef.current = null;
    setShowScrollDown(false);
    setHighlightedMsgId(null);
    setMentionQuery(null);
    setSlashQuery(null);
    setEditingPasteId(null);
    setConfirmAction(null);
    const el = scrollContainerRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
      if (messages.length > 0) {
        lastSnappedChatRef.current = activeChatId;
      }
    }
    const ta = textareaRef.current;
    if (ta) {
      ta.style.height = 'auto';
      ta.style.height = `${Math.min(ta.scrollHeight, 220)}px`;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeChatId]);

  // Initial snap on conversation switch stays synchronous in useLayoutEffect for 0px jump
  useLayoutEffect(() => {
    if (!stickToBottomRef.current || messages.length === 0 || !activeChatId) return;
    if (lastSnappedChatRef.current === activeChatId) return;
    const el = scrollContainerRef.current;
    if (!el) return;
    lastSnappedChatRef.current = activeChatId;
    el.scrollTop = el.scrollHeight;
  }, [activeChatId, messages.length]);

  // Streaming auto-scroll coalesced via rAF to prevent forced layout thrashing during rapid tool bursts
  const lastMsg = messages[messages.length - 1];
  const lastMsgContentLen = lastMsg?.content?.length || 0;
  const lastMsgStepsLen = lastMsg?.steps?.length || 0;
  useEffect(() => {
    if (!stickToBottomRef.current || messages.length === 0) return;
    const raf = requestAnimationFrame(() => {
      const el = scrollContainerRef.current;
      if (el && stickToBottomRef.current) {
        el.scrollTop = el.scrollHeight;
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [activeChatId, messages.length, lastMsgContentLen, lastMsgStepsLen, chatApprovals.length, isStreaming]);

  const handleSelectAgent = async (nodeId: string, agent: AgentType) => {
    const switchingNode = nodeId !== selectedNodeId;
    const nodeWs = workspaces.find((w) => w.nodeId === nodeId);
    const nextCwd = switchingNode ? nodeWs?.path || '~' : selectedCwd;
    const nextWsId = switchingNode ? nodeWs?.id || null : selectedWorkspaceId;

    setDraftNodeId(nodeId);
    setDraftAgent(agent);
    setDraftModel('');
    setDraftCwd(nextCwd);
    setDraftWorkspaceId(nextWsId);

    if (activeConv) {
      try {
        const { conversation } = await api.updateChat(activeConv.id, {
          nodeId,
          agent,
          model: '',
          ...(switchingNode ? { cwd: nextCwd, workspaceId: nextWsId } : {}),
        });
        upsertConversationLocal(conversation);
        showToast(`已切换 -> ${nodeId} / ${agent}（目录：${nextCwd}）`);
      } catch (err) {
        showToast(`切换失败: ${(err as Error).message}`);
      }
    }
  };

  const handleSelectModel = async (model: string) => {
    setDraftModel(model);
    if (activeConv) {
      try {
        const { conversation } = await api.updateChat(activeConv.id, { model });
        upsertConversationLocal(conversation);
        showToast(model ? `已切换模型：${model}` : '已恢复远端默认模型');
      } catch (err) {
        showToast(`模型切换失败: ${(err as Error).message}`);
      }
      return;
    }
    showToast(model ? `已切换模型：${model}` : '已恢复远端默认模型');
  };

  const handleTogglePermissionMode = async () => {
    const next: PermissionMode = selectedPermissionMode === 'ask' ? 'auto' : 'ask';
    setDraftPermissionMode(next);
    if (activeConv) {
      try {
        const { conversation } = await api.updateChat(activeConv.id, { permissionMode: next });
        upsertConversationLocal(conversation);
      } catch (err) {
        showToast(`权限模式切换失败: ${(err as Error).message}`);
        return;
      }
    }
    showToast(
      next === 'ask'
        ? '已开启审批确认模式：Agent 执行敏感命令或跨机操作时会在网页端弹窗等待你批准'
        : '已切换为自动执行模式：Agent 将自动放行常规工具操作',
    );
  };

  const handleSaveCwd = async (nextCwd: string) => {
    const clean = nextCwd.trim() || '~';
    setDraftCwd(clean);
    setDraftWorkspaceId(null);
    if (activeConv) {
      try {
        const { conversation } = await api.updateChat(activeConv.id, { cwd: clean, workspaceId: null });
        upsertConversationLocal(conversation);
      } catch (err) {
        showToast(`目录更新失败: ${(err as Error).message}`);
        return;
      }
    }
    showToast(`工作目录已更新为 ${clean}`);
  };

  const handleSelectWorkspace = async (ws: (typeof workspaces)[number]) => {
    setDraftWorkspaceId(ws.id);
    setDraftNodeId(ws.nodeId);
    setDraftAgent(ws.defaultAgent);
    setDraftCwd(ws.path);
    setDraftModel('');
    if (activeConv) {
      try {
        const { conversation } = await api.updateChat(activeConv.id, {
          workspaceId: ws.id,
          nodeId: ws.nodeId,
          agent: ws.defaultAgent,
          cwd: ws.path,
          model: '',
        });
        upsertConversationLocal(conversation);
      } catch (err) {
        showToast(`切换工作区失败: ${(err as Error).message}`);
        return;
      }
    }
    showToast(`已切换工作区：${ws.name} (${ws.path})`);
  };

  const handleRollback = async (messageId: string, keepTarget = true) => {
    if (!activeConv) return;
    try {
      const res = await api.rollbackChat(activeConv.id, messageId, keepTarget);
      upsertConversationLocal(res.conversation);
      setMessagesLocal(activeConv.id, res.messages);
      showToast('已回滚历史对话到此处（后续对话将基于此上下文继续）');
    } catch (err) {
      showToast(`回滚失败: ${(err as Error).message}`);
    }
  };

  const handleBranch = async (messageId: string) => {
    if (!activeConv) return;
    try {
      const res = await api.branchChat(activeConv.id, messageId);
      upsertConversationLocal(res.conversation);
      setMessagesLocal(res.conversation.id, res.messages);
      await setActiveChatId(res.conversation.id);
      showToast(`已创建新对话分支：${res.conversation.title}`);
    } catch (err) {
      showToast(`分支创建失败: ${(err as Error).message}`);
    }
  };

  const handleEditRerun = async (messageId: string, nextContent: string) => {
    if (!activeConv) return;
    try {
      const res = await api.editRerunMessage(activeConv.id, messageId, nextContent);
      upsertConversationLocal(res.conversation);
      setMessagesLocal(activeConv.id, res.messages);
      showToast('已更新该条消息并重新运行');
    } catch (err) {
      showToast(`重跑失败: ${(err as Error).message}`);
      throw err;
    }
  };

  const handleRegenerate = async (messageId: string) => {
    if (!activeConv) return;
    try {
      const res = await api.regenerateMessage(activeConv.id, messageId);
      upsertConversationLocal(res.conversation);
      setMessagesLocal(activeConv.id, res.messages);
      showToast('正在重新生成回复...');
    } catch (err) {
      showToast(`重新生成失败: ${(err as Error).message}`);
    }
  };

  const handleInputChange = (val: string) => {
    setInput(val);
    const cursor = textareaRef.current?.selectionStart ?? val.length;
    const before = val.slice(0, cursor);
    const leadingSlashM = before.match(/^\/([^\s]*)$/);
    if (leadingSlashM) {
      setSlashQuery(leadingSlashM[1]);
      setMentionQuery(null);
      return;
    }
    const inlineSlashM = before.match(/\s\/([a-zA-Z0-9._-]*)$/);
    if (inlineSlashM) {
      setSlashQuery(inlineSlashM[1]);
      setMentionQuery(null);
      return;
    }
    setSlashQuery(null);

    const m = before.match(/(?:^|\s)@([^\s]*)$/);
    if (m) {
      setMentionQuery(m[1]);
    } else {
      setMentionQuery(null);
    }
  };

  const tryExecuteOvisSlashCommand = async (rawText: string): Promise<boolean> => {
    const match = rawText.trim().match(/^(\/[a-zA-Z0-9._-]+)(?:\s+([\s\S]*))?$/);
    if (!match) return false;
    const cmd = match[1].toLowerCase();
    const arg = (match[2] || '').trim();

    if (cmd === '/clear') {
      if (!activeConv) {
        showToast('当前尚无已建立的远端会话');
        return true;
      }
      try {
        const { conversation } = await api.updateChat(activeConv.id, { clearSession: true });
        upsertConversationLocal(conversation);
        showToast('已重置远端上下文记忆，下条消息将以新会话开始');
      } catch (err) {
        showToast(`重置失败: ${(err as Error).message}`);
      }
      return true;
    }

    if (cmd === '/rename') {
      if (!activeConv) {
        showToast('请先发起对话后再重命名');
        return true;
      }
      if (!arg) {
        showToast('用法：/rename <新标题>');
        return true;
      }
      try {
        const { conversation } = await api.updateChat(activeConv.id, { title: arg.slice(0, 60) });
        upsertConversationLocal(conversation);
        showToast(`已重命名为：${conversation.title}`);
      } catch (err) {
        showToast(`重命名失败: ${(err as Error).message}`);
      }
      return true;
    }

    if (cmd === '/cwd') {
      if (!arg) {
        showToast('用法：/cwd <目录路径>');
        return true;
      }
      await handleSaveCwd(arg);
      return true;
    }

    if (cmd === '/model') {
      await handleSelectModel(arg);
      return true;
    }

    if (cmd === '/mode') {
      await handleTogglePermissionMode();
      return true;
    }

    if (cmd === '/history') {
      onOpenHistory?.(selectedNodeId, selectedAgent);
      return true;
    }

    if (cmd === '/export') {
      if (!activeConv || messages.length === 0) {
        showToast('当前对话暂无可导出的消息');
        return true;
      }
      const lines: string[] = [
        `# ${activeConv.title}`,
        '',
        `- 设备：${nodes.find((n) => n.id === activeConv.nodeId)?.name || activeConv.nodeId}`,
        `- Agent：${activeConv.agent}${activeConv.model ? ` (${activeConv.model})` : ''}`,
        `- 目录：${activeConv.cwd}`,
        '',
        '---',
        '',
      ];
      for (const m of messages) {
        const who = m.role === 'user' ? 'User' : `Assistant (${m.agent})`;
        lines.push(`### ${who}`, '', m.content, '');
      }
      const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const safeFile = activeConv.title.replace(/[\\/:*?"<>|]+/g, '_').slice(0, 48) || 'conversation';
      a.download = `${safeFile}.md`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast(`已导出 ${safeFile}.md`);
      return true;
    }

    return false;
  };

  const selectSlashCommand = (cmd: SlashCommandOption) => {
    setSlashQuery(null);
    const el = textareaRef.current;
    const cursor = el?.selectionStart ?? input.length;
    const before = input.slice(0, cursor);
    const after = input.slice(cursor);
    const isStartOfInput = /^\/[^\s]*$/.test(before);
    // Standalone Ovis built-in commands without required args execute immediately at start of input
    if (isStartOfInput && cmd.category === 'ovis' && !cmd.insertOnly) {
      setInput('');
      if (el) el.style.height = 'auto';
      void tryExecuteOvisSlashCommand(cmd.name);
      return;
    }
    const replaced = before.replace(/(^|\s)\/[^\s]*$/, `$1${cmd.name} `);
    const next = replaced + after;
    setInput(next);
    setTimeout(() => {
      if (el) {
        el.focus();
        el.setSelectionRange(replaced.length, replaced.length);
      }
    }, 0);
  };

  const triggerSlashButton = () => {
    if (slashQuery !== null) {
      setSlashQuery(null);
      return;
    }
    const needsSpace = input.length > 0 && !/\s$/.test(input);
    const next = `${input}${needsSpace ? ' ' : ''}/`;
    setInput(next);
    setSlashQuery('');
    setMentionQuery(null);
    if (selectedNodeId) {
      void loadNodeCommands(selectedNodeId, selectedAgent, selectedCwd || '~', true);
    }
    setTimeout(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(next.length, next.length);
      }
    }, 0);
  };

  const insertMention = (sel: MentionSelection) => {
    const el = textareaRef.current;
    const cursor = el?.selectionStart ?? input.length;
    const before = input.slice(0, cursor);
    const after = input.slice(cursor);
    const replaced = before.replace(/@([^\s]*)$/, `${sel.token} `);
    setInput(replaced + after);
    setMentionQuery(null);
    setTimeout(() => {
      if (el) {
        el.focus();
        el.setSelectionRange(replaced.length, replaced.length);
      }
    }, 0);
  };

  const triggerAtButton = () => {
    const needsSpace = input.length > 0 && !input.endsWith(' ');
    const next = `${input}${needsSpace ? ' ' : ''}@`;
    setInput(next);
    setMentionQuery('');
    setTimeout(() => textareaRef.current?.focus(), 0);
  };

  const addPastedTextBlock = (rawText: string) => {
    const lineCount = rawText.split(/\r?\n/).length;
    const block: PastedTextBlock = {
      id: `paste-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      text: rawText,
      lines: lineCount,
      chars: rawText.length,
      createdAt: Date.now(),
    };
    setPastedBlocks((prev) => [...prev, block]);
  };

  const uploadFiles = async (files: File[]) => {
    if (files.length === 0) return;
    const targetKey = draftKey;
    const curAtts = draftsByChat[targetKey]?.attachments || [];
    const room = Math.max(0, MAX_ATTACHMENTS - curAtts.length);
    if (files.length > room) {
      showToast(`单条消息最多附带 ${MAX_ATTACHMENTS} 个附件`);
    }
    const batch = files.slice(0, room);
    if (batch.length === 0) return;

    setUploadingFiles(true);
    try {
      for (const file of batch) {
        if (file.size > MAX_UPLOAD_BYTES) {
          showToast(`文件 ${file.name} 超过 50 MB 限制`);
          continue;
        }
        if (file.size === 0) {
          showToast(`文件 ${file.name} 为空文件`);
          continue;
        }
        const { attachment } = await api.uploadFile(file);
        setPendingAttachments((prev) => [...prev, attachment], targetKey);
      }
    } catch (err) {
      showToast(`上传附件失败: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setUploadingFiles(false);
    }
  };

  // Auto-dispatch next queued follow-up message as soon as the active turn finishes
  useEffect(() => {
    if (!activeChatId || isStreaming || queuePaused || chatQueue.length === 0 || dispatchingQueueRef.current) {
      return;
    }
    const head = chatQueue[0];
    if (!head) return;
    dispatchingQueueRef.current = true;
    const composed = composeOutgoingContent(head.content, head.pastedBlocks);
    void api
      .sendMessage(activeChatId, {
        content: composed,
        attachments: head.attachments,
        mentions: head.mentions,
        nodeId: head.nodeId,
        agent: head.agent,
        model: head.model,
        cwd: head.cwd,
      })
      .then((res) => {
        shiftQueuedMessage(activeChatId);
        upsertMessageLocal(res.userMessage);
        upsertMessageLocal(res.assistantMessage);
        stickToBottomRef.current = true;
      })
      .catch((err) => {
        setQueuePaused(activeChatId, true);
        showToast(`排队消息发送失败，已暂停队列: ${(err as Error).message}`);
      })
      .finally(() => {
        dispatchingQueueRef.current = false;
      });
  }, [
    activeChatId,
    isStreaming,
    queuePaused,
    chatQueue,
    shiftQueuedMessage,
    upsertMessageLocal,
    setQueuePaused,
    showToast,
  ]);

  const handleSend = async () => {
    const typedText = input.trim();
    const composedText = composeOutgoingContent(typedText, pastedBlocks);
    if ((!composedText && pendingAttachments.length === 0) || uploadingFiles) return;
    setSlashQuery(null);
    if (typedText.startsWith('/') && pendingAttachments.length === 0 && pastedBlocks.length === 0) {
      const handled = await tryExecuteOvisSlashCommand(typedText);
      if (handled) {
        setInput('');
        if (textareaRef.current) textareaRef.current.style.height = 'auto';
        return;
      }
    }
    if (nodes.length === 0) {
      onOpenConnect();
      return;
    }

    let chatId = activeConv?.id;
    if (!chatId) {
      const created = await createNewChat({
        workspaceId: selectedWorkspaceId,
        nodeId: selectedNodeId,
        agent: selectedAgent,
        model: selectedModel,
        cwd: selectedCwd,
        permissionMode: selectedPermissionMode,
      });
      if (!created) return;
      chatId = created.id;
    }

    const attachmentsToSend = [...pendingAttachments];
    const blocksToSend = [...pastedBlocks];
    const mentions: MentionRef[] = [];
    const mentionRegex = /@([a-zA-Z0-9._-]+)(?:\/(agy|claude|codex|penguin))?(?:#([^\s，。！？,]+))?/g;
    for (const m of composedText.matchAll(mentionRegex)) {
      const found = nodes.find((n) => n.id === m[1] || n.name === m[1]);
      if (found) {
        const ag = (m[2] as AgentType | undefined) || (found.agents[0] as AgentType) || 'agy';
        const mod = m[3]?.trim() || undefined;
        if (!mentions.some((x) => x.nodeId === found.id && x.agent === ag && (x.model || '') === (mod || ''))) {
          mentions.push({
            nodeId: found.id,
            nodeName: found.name,
            agent: ag,
            ...(mod ? { model: mod } : {}),
            token: m[0],
          });
        }
      }
    }

    const originDraftKey = draftKey;
    clearChatDraft(originDraftKey);
    if (textareaRef.current) textareaRef.current.style.height = 'auto';
    setMentionQuery(null);
    setQueuePaused(chatId, false);
    stickToBottomRef.current = true;

    // If Agent is currently running, append to per-conversation queue for automatic FIFO execution
    if (isStreaming) {
      enqueueMessage(chatId, {
        id: `q-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        content: typedText,
        attachments: attachmentsToSend,
        pastedBlocks: blocksToSend,
        mentions,
        nodeId: selectedNodeId,
        agent: selectedAgent,
        model: selectedModel,
        cwd: selectedCwd,
        createdAt: Date.now(),
      });
      showToast('已加入发送队列，将在当前回复完成后自动执行');
      return;
    }

    try {
      const res = await api.sendMessage(chatId, {
        content: composedText,
        attachments: attachmentsToSend,
        mentions,
        nodeId: selectedNodeId,
        agent: selectedAgent,
        model: selectedModel,
        cwd: selectedCwd,
      });
      upsertMessageLocal(res.userMessage);
      upsertMessageLocal(res.assistantMessage);
    } catch (err) {
      setChatDraft(chatId, {
        text: typedText,
        attachments: attachmentsToSend,
        pastedBlocks: blocksToSend,
      });
      showToast(`发送失败: ${(err as Error).message}`);
    }
  };

  const handleAbort = async () => {
    if (!activeConv) return;
    if (chatQueue.length > 0) setQueuePaused(activeConv.id, true);
    const prevMsgs = messagesByChat[activeConv.id] || [];
    // Optimistically stop spinner immediately before server roundtrip returns
    setMessagesLocal(
      activeConv.id,
      prevMsgs.map((m) =>
        m.status === 'streaming'
          ? {
              ...m,
              status: 'error',
              error: m.content ? null : '已手动停止运行',
              steps: m.steps.map((st) => (st.status === 'running' ? { ...st, status: 'error' } : st)),
            }
          : m,
      ),
    );
    try {
      await api.abortChat(activeConv.id);
      const { messages: fresh } = await api.getChatMessages(activeConv.id);
      setMessagesLocal(activeConv.id, fresh);
      showToast('已停止当前 Agent 及远端派发任务');
    } catch (err) {
      setMessagesLocal(activeConv.id, prevMsgs);
      showToast(`停止失败: ${(err as Error).message}`);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (slashQuery !== null) {
      if (e.key === 'Escape') {
        e.preventDefault();
        setSlashQuery(null);
        return;
      }
      if (filteredSlashCommands.length > 0) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          setSlashIndex((i) => (i + 1) % filteredSlashCommands.length);
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          setSlashIndex((i) => (i - 1 + filteredSlashCommands.length) % filteredSlashCommands.length);
          return;
        }
        if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
          e.preventDefault();
          selectSlashCommand(filteredSlashCommands[slashIndex] || filteredSlashCommands[0]);
          return;
        }
      }
    }
    if (mentionQuery !== null && e.key === 'Escape') {
      e.preventDefault();
      setMentionQuery(null);
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSend();
    }
  };

  const peerNode = nodes.find((n) => n.id !== selectedNodeId) || nodes[0];
  const peerMention = peerNode ? `@${peerNode.id}/${peerNode.agents[0] || 'agy'}` : '@node/agy';
  const starterCards = [
    {
      icon: Network,
      title: '跨设备联合巡检',
      desc: `让当前 Agent 派发任务给 ${peerMention} 并汇总对比表`,
      prompt: `请先检查当前服务器状态，再通过 SSH 分派给 ${peerMention} 检查它的内存与系统负载，最后输出一张 Markdown 对比表。`,
    },
    {
      icon: FileCode2,
      title: '交互式 SVG / HTML',
      desc: '输出纯 SVG 动画或 HTML 并在对话中实时预览',
      prompt: '请用纯 SVG+CSS 动画写一段优雅的太阳系行星公转动画代码（直接用 ```svg 代码块输出），让我实时预览。',
    },
    {
      icon: Sigma,
      title: '公式推导与代码',
      desc: '支持 KaTeX 行内/块级公式、表格与高亮',
      prompt: '请推导标准 Attention 公式 $$\\text{Attention}(Q,K,V)=\\text{softmax}\\left(\\frac{QK^T}{\\sqrt{d_k}}\\right)V$$ 中除以 $\\sqrt{d_k}$ 的方差原因，并给一段 Python 示例。',
    },
  ];

  const chatDelegations = activeChatId ? delegations.filter((d) => d.conversationId === activeChatId) : [];
  const runningChatDelegations = chatDelegations.filter((d) => d.status === 'running').length;
  const hasChatDelegation = chatDelegations.length > 0;
  const pendingChatApprovals = chatApprovals.filter((a) => a.status === 'pending');

  const contextStats = useMemo(() => {
    const defaultLimit = inferClientContextWindow(selectedAgent, selectedModel);
    // Find latest SUCCEEDED /compact boundary so failed compacts never wipe context stats
    let startIdx = 0;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'user' && /^\/compact(?:\s|$)/i.test(messages[i].content.trim())) {
        const nextAssistant = messages.slice(i + 1).find((m) => m.role === 'assistant');
        if (nextAssistant && nextAssistant.status !== 'error') {
          startIdx = i + 1;
          break;
        }
      }
    }
    for (let i = messages.length - 1; i >= startIdx; i--) {
      const u = messages[i].usage;
      if (u && u.contextTokens && u.contextTokens > 0) {
        const limit = u.contextWindow && u.contextWindow > 0 ? u.contextWindow : defaultLimit;
        // Guard against legacy Codex cumulative total_token_usage rows (> 1.5x context window)
        if (u.contextTokens > limit * 1.5) continue;
        const pct = Math.min(100, Math.round((u.contextTokens / Math.max(1, limit)) * 100));
        return {
          used: u.contextTokens,
          limit,
          pct,
          estimated: Boolean(u.estimated),
          barClass: pct >= 88 ? 'bg-red-500' : pct >= 70 ? 'bg-amber-500' : 'bg-sky-500',
          textClass: pct >= 88 ? 'text-red-400' : pct >= 70 ? 'text-amber-400' : 'text-zinc-300',
        };
      }
    }
    const activeSlice = messages.slice(startIdx);
    if (activeSlice.length > 0) {
      let est = 0;
      for (const m of activeSlice) est += estimateClientTokens(m.content);
      if (est > 0) {
        const pct = Math.min(100, Math.round((est / Math.max(1, defaultLimit)) * 100));
        return {
          used: est,
          limit: defaultLimit,
          pct,
          estimated: true,
          barClass: pct >= 88 ? 'bg-red-500' : pct >= 70 ? 'bg-amber-500' : 'bg-sky-500',
          textClass: pct >= 88 ? 'text-red-400' : pct >= 70 ? 'text-amber-400' : 'text-zinc-400',
        };
      }
    }
    return null;
  }, [messages, selectedAgent, selectedModel]);

  const telemetryStats = useMemo(() => {
    const defaultLimit = inferClientContextWindow(selectedAgent, selectedModel);
    let totalInput = 0;
    let totalOutput = 0;
    let totalCached = 0;
    let totalThinking = 0;
    let hasExact = false;
    let speed: number | null = null;
    let speedEstimated = false;

    for (const m of messages) {
      if (m.role !== 'assistant' || !m.usage) continue;
      const u = m.usage;
      const limit = u.contextWindow && u.contextWindow > 0 ? u.contextWindow : defaultLimit;
      // Guard against legacy Codex cumulative thread totals saved before the fix
      if (u.inputTokens <= limit * 3) totalInput += Math.max(0, u.inputTokens || 0);
      if (u.outputTokens <= limit) totalOutput += Math.max(0, u.outputTokens || 0);
      if (u.cachedTokens && u.cachedTokens <= limit * 3) totalCached += Math.max(0, u.cachedTokens);
      if (u.thinkingTokens && u.thinkingTokens <= limit) totalThinking += Math.max(0, u.thinkingTokens);
      if (!u.estimated && (u.inputTokens > 0 || u.outputTokens > 0)) hasExact = true;
    }

    if (streamingMsg?.usage?.tokensPerSec && streamingMsg.usage.tokensPerSec > 0 && streamingMsg.usage.tokensPerSec < 5000) {
      speed = streamingMsg.usage.tokensPerSec;
      speedEstimated = Boolean(streamingMsg.usage.estimated);
    } else {
      for (let i = messages.length - 1; i >= 0; i--) {
        const u = messages[i].usage;
        if (messages[i].role === 'assistant' && u?.tokensPerSec && u.tokensPerSec > 0 && u.tokensPerSec < 5000) {
          speed = u.tokensPerSec;
          speedEstimated = Boolean(u.estimated);
          break;
        }
      }
    }

    const totalTokens = totalInput + totalOutput;
    return {
      totalInput,
      totalOutput,
      totalCached,
      totalThinking,
      totalTokens,
      hasEstimatedOnly: !hasExact && totalTokens > 0,
      speed,
      speedEstimated,
      hasData: (speed != null && speed > 0) || totalTokens > 0,
    };
  }, [messages, streamingMsg, selectedAgent, selectedModel]);

  const handleCopyUserMsg = useCallback(
    (text: string) => {
      void copyToClipboard(text).then((ok) =>
        showToast(ok ? '已复制该条消息' : '复制失败，请手动选中复制'),
      );
    },
    [showToast],
  );

  const handleCopyAssistantMsg = useCallback(
    (text: string) => {
      void copyToClipboard(text).then((ok) =>
        showToast(ok ? '已复制完整 Markdown 输出' : '复制失败，请手动选中复制'),
      );
    },
    [showToast],
  );

  const handleEditRerunStable = useCallback(
    (msgId: string, nextText: string) => handleEditRerun(msgId, nextText),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeConv?.id],
  );

  const handleBranchStable = useCallback(
    (msgId: string) => {
      void handleBranch(msgId);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeConv?.id],
  );

  const handleRollbackConfirm = useCallback((msgId: string) => {
    setConfirmAction({ kind: 'rollback', messageId: msgId });
  }, []);

  const handleRegenerateConfirm = useCallback((msgId: string) => {
    setConfirmAction({ kind: 'regenerate', messageId: msgId });
  }, []);

  const handleAbortStable = useCallback(() => {
    void handleAbort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeConv?.id, chatQueue.length]);

  const handleRetryStalledStable = useCallback(
    (msg: ChatMessageRecord) => {
      const hasTools = msg.steps.some((st) => st.kind === 'tool' || st.kind === 'delegation');
      void (async () => {
        await handleAbort();
        if (hasTools && activeConv) {
          await api.sendMessage(activeConv.id, {
            content: '上一轮响应超时中断，请确认刚才执行的结果并直接给出最终回复。',
            nodeId: selectedNodeId,
            agent: selectedAgent,
            model: selectedModel,
            cwd: selectedCwd,
          });
        } else {
          await handleRegenerate(msg.id);
        }
      })();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeConv?.id, selectedNodeId, selectedAgent, selectedModel, selectedCwd],
  );

  const handleOpenDelegationStable = useCallback(
    (id: string) => openDelegationDrawer(id),
    [openDelegationDrawer],
  );

  const handleOpenArtifactStable = useCallback((art: PreviewArtifact) => {
    setPreviewArtifact(art);
  }, []);

  const handlePreviewImageStable = useCallback((att: ChatAttachment) => {
    setLightboxImage(att);
  }, []);

  const editingPasteBlock = editingPasteId ? pastedBlocks.find((b) => b.id === editingPasteId) || null : null;
  const hasOutgoingContent = Boolean(input.trim() || pendingAttachments.length > 0 || pastedBlocks.length > 0);

  return (
    <div
      className="relative flex h-full flex-col"
      onDragEnter={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        dragDepthRef.current += 1;
        setDragActive(true);
      }}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
      }}
      onDragLeave={() => {
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (dragDepthRef.current === 0) setDragActive(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        dragDepthRef.current = 0;
        setDragActive(false);
        const dropped = Array.from(e.dataTransfer.files || []);
        if (dropped.length > 0) void uploadFiles(dropped);
      }}
    >
      <AnimatePresence>
        {dragActive && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.12 }}
            className="pointer-events-none absolute inset-4 z-40 flex items-center justify-center rounded-2xl border-2 border-dashed border-sky-400/60 bg-sky-400/10 backdrop-blur-[2px]"
          >
            <div className="flex items-center gap-2 rounded-xl border border-sky-400/35 bg-[#111114]/90 px-4 py-2.5 text-sm font-medium text-sky-200 shadow-lg">
              <Paperclip className="h-4 w-4 text-sky-400" />
              <span>松开上传文件或图片</span>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Top Control Strip */}
      <div className="ovis-header relative z-20 flex min-h-14 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] px-3 py-2 sm:px-6">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5 sm:gap-2">
          {onOpenMobileMenu && (
            <button
              type="button"
              aria-label="打开导航菜单"
              onClick={onOpenMobileMenu}
              className="ovis-pill-surface flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-zinc-300 md:hidden cursor-pointer"
            >
              <PanelLeftOpen className="h-4 w-4" />
            </button>
          )}
          <AgentPickerPopover
            nodes={nodes}
            selectedNodeId={selectedNodeId}
            selectedAgent={selectedAgent}
            onSelect={(nid, ag) => void handleSelectAgent(nid, ag)}
          />

          <ModelPickerPopover
            nodeId={selectedNodeId}
            agent={selectedAgent}
            selectedModel={selectedModel}
            onSelect={(m) => void handleSelectModel(m)}
          />

          {selectedAgent === 'agy' && selectedNodeId && (
            <AgyQuotaPopover nodeId={selectedNodeId} selectedModel={selectedModel} />
          )}

          <FolderPickerPopover
            nodes={nodes}
            workspaces={workspaces}
            nodeId={selectedNodeId}
            agent={selectedAgent}
            cwd={selectedCwd}
            workspaceId={selectedWorkspaceId}
            onApplyDir={(dir) => void handleSaveCwd(dir)}
            onSelectWorkspace={(ws) => void handleSelectWorkspace(ws)}
          />
        </div>

        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
          <button
            type="button"
            onClick={() => void handleTogglePermissionMode()}
            title={
              selectedPermissionMode === 'ask'
                ? '当前为审批确认模式：点击切换回自动执行'
                : '当前为自动执行模式：点击开启网页端权限审批'
            }
            className={`inline-flex h-8 shrink-0 whitespace-nowrap items-center gap-1.5 rounded-xl px-2.5 sm:px-3 text-xs transition-colors cursor-pointer active:scale-[0.97] ${
              selectedPermissionMode === 'ask'
                ? 'bg-amber-400/15 text-amber-300'
                : 'ovis-pill-surface text-zinc-400 hover:text-zinc-100'
            }`}
          >
            {selectedPermissionMode === 'ask' ? (
              <ShieldCheck className="h-3.5 w-3.5 text-amber-400" />
            ) : (
              <Shield className="h-3.5 w-3.5" />
            )}
            <span className="hidden sm:inline">{selectedPermissionMode === 'ask' ? '需要审批' : '自动执行'}</span>
            {pendingChatApprovals.length > 0 && (
              <span className="font-mono-code rounded-full bg-amber-400/20 px-1.5 text-[11px] font-semibold text-amber-300 tabular-nums animate-pulse">
                {pendingChatApprovals.length}
              </span>
            )}
          </button>

          {selectedNodeId && (
            <button
              type="button"
              aria-label="项目规则与 Skills"
              onClick={() => setProjectConfigOpen(true)}
              title="管理当前项目的 AGENTS.md 与可用 Skills"
              className="ovis-pill-surface inline-flex h-8 shrink-0 whitespace-nowrap items-center gap-1.5 rounded-xl px-2.5 sm:px-3 text-xs text-zinc-300 hover:text-zinc-100 cursor-pointer"
            >
              <BookOpen className="h-3.5 w-3.5 text-sky-400" />
              <span className="hidden sm:inline">项目规则</span>
            </button>
          )}

          {nodes.length > 0 && (
            <button
              type="button"
              aria-label="终端"
              onClick={() => setTerminalOpen((v) => !v)}
              title="切换远程终端面板 (Ctrl + `)"
              className={`inline-flex h-8 shrink-0 whitespace-nowrap items-center gap-1.5 rounded-xl px-2.5 sm:px-3 text-xs transition-colors cursor-pointer active:scale-[0.97] ${
                terminalOpen
                  ? 'bg-sky-400/15 text-sky-300'
                  : 'ovis-pill-surface text-zinc-300 hover:text-zinc-100'
              }`}
            >
              <TerminalSquare className={`h-3.5 w-3.5 ${terminalOpen || runningTerminals > 0 ? 'text-sky-400' : 'text-zinc-400'}`} />
              <span className="hidden sm:inline">终端</span>
              {runningTerminals > 0 && (
                <span className="inline-flex items-center gap-1 font-mono-code text-[11px] text-emerald-400 tabular-nums">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                  {runningTerminals}
                </span>
              )}
            </button>
          )}

          {onOpenHistory && nodes.length > 0 && (
            <button
              type="button"
              aria-label="历史对话"
              onClick={() => onOpenHistory(selectedNodeId, selectedAgent)}
              title="历史对话"
              className="ovis-pill-surface inline-flex h-8 shrink-0 whitespace-nowrap items-center gap-1.5 rounded-xl px-2.5 sm:px-3 text-xs text-zinc-300 hover:text-zinc-100 cursor-pointer"
            >
              <History className="h-3.5 w-3.5 text-zinc-400" />
              <span className="hidden sm:inline">历史对话</span>
            </button>
          )}

          {hasChatDelegation && (
            <button
              type="button"
              aria-label="协同脉络"
              onClick={() => setMeshDrawerOpen(!meshDrawerOpen)}
              className={`inline-flex h-8 shrink-0 whitespace-nowrap items-center gap-1.5 sm:gap-2 rounded-xl px-2.5 sm:px-3 text-xs transition-colors cursor-pointer active:scale-[0.97] ${
                meshDrawerOpen
                  ? 'bg-sky-400/15 text-sky-200'
                  : 'ovis-pill-surface text-zinc-300 hover:text-zinc-100'
              }`}
            >
              <Network className={`h-3.5 w-3.5 ${runningChatDelegations > 0 ? 'text-sky-400' : 'text-zinc-400'}`} />
              <span>协同脉络</span>
              {runningChatDelegations > 0 ? (
                <span className="inline-flex items-center gap-1 font-mono-code text-[11px] text-sky-300">
                  <span className="h-1.5 w-1.5 rounded-full bg-sky-400 animate-pulse" />
                  {runningChatDelegations}
                </span>
              ) : (
                <span className="font-mono-code text-[11px] text-zinc-500">{chatDelegations.length}</span>
              )}
            </button>
          )}
        </div>
      </div>

      {/* Centered Editorial Chat Stream + Right-Edge Turn Navigator */}
      <div className="relative flex min-h-0 flex-1 flex-col">
        <ChatTurnNavigator
          key={activeChatId || 'empty'}
          turns={turnItems}
          scrollContainerRef={scrollContainerRef}
          messageRefs={messageRefs}
          onJump={handleJumpToTurn}
        />
      <div
        ref={scrollContainerRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
          stickToBottomRef.current = dist < 120;
          setShowScrollDown((prev) => {
            const next = dist > 220;
            return prev === next ? prev : next;
          });
        }}
        className="flex-1 overflow-y-auto px-3.5 pt-6 pb-8 sm:px-6 sm:pt-8 sm:pb-10"
      >
        <div className="mx-auto max-w-[780px]">
          {isLoadingInitialView ? (
            <div className="flex items-center justify-center py-24 text-xs text-zinc-500">
              <Loader2 className="mr-2 h-4 w-4 animate-spin text-zinc-400" />
              <span>加载对话...</span>
            </div>
          ) : messages.length === 0 ? (
            <motion.div
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
              className="flex flex-col items-center pt-14 pb-8 text-center"
            >
              <div className="ovis-welcome-crest mb-5 flex h-14 w-14 items-center justify-center rounded-2xl border border-white/[0.1] bg-white/[0.04]">
                <SheepLogo className="h-9 w-9 text-zinc-100" />
              </div>
              <h1 className="text-[28px] font-semibold tracking-[-0.035em] text-zinc-100">
                Ovis
              </h1>
              {nodes.length > 0 && (
                <div className="mt-4 flex flex-wrap items-center justify-center gap-1.5">
                  {nodes.map((n) => (
                    <span
                      key={n.id}
                      className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.08] bg-white/[0.03] px-2.5 py-1 text-[11px] text-zinc-400"
                    >
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          n.status === 'online'
                            ? 'bg-emerald-400'
                            : n.status === 'degraded'
                              ? 'bg-amber-400'
                              : 'bg-zinc-500'
                        }`}
                      />
                      <span className="max-w-[130px] truncate">{n.name}</span>
                    </span>
                  ))}
                </div>
              )}

              <div className="mt-10 grid w-full grid-cols-1 gap-3 text-left sm:grid-cols-3">
                {starterCards.map((card, i) => {
                  const Icon = card.icon;
                  return (
                    <motion.button
                      key={card.title}
                      type="button"
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ duration: 0.24, delay: i * 0.05 }}
                      onClick={() => {
                        setInput(card.prompt);
                        textareaRef.current?.focus();
                      }}
                      className="ovis-surface-card ovis-surface-card-interactive group flex flex-col gap-3 rounded-2xl p-4 text-left cursor-pointer"
                    >
                      <div className="flex h-8 w-8 items-center justify-center rounded-xl border border-white/[0.08] bg-white/[0.035] text-sky-400 transition-transform duration-150 group-hover:scale-105">
                        <Icon className="h-4 w-4" />
                      </div>
                      <div>
                        <div className="text-[13px] font-semibold tracking-tight text-zinc-100">
                          {card.title}
                        </div>
                        <p className="mt-1 text-[11.5px] leading-relaxed text-zinc-500">
                          {card.desc}
                        </p>
                      </div>
                    </motion.button>
                  );
                })}
              </div>
            </motion.div>
          ) : (
            <div className="space-y-8 pb-6">
              {messages.map((msg) =>
                msg.role === 'user' ? (
                  <div
                    key={msg.id}
                    ref={(node) => {
                      if (node) messageRefs.current.set(msg.id, node);
                      else messageRefs.current.delete(msg.id);
                    }}
                  >
                    <UserMessageBlock
                      msg={msg}
                      isStreaming={isStreaming}
                      highlighted={highlightedMsgId === msg.id}
                      onCopy={handleCopyUserMsg}
                      onEditRerun={handleEditRerunStable}
                      onBranch={handleBranchStable}
                      onRollback={handleRollbackConfirm}
                      onPreviewImage={handlePreviewImageStable}
                    />
                  </div>
                ) : (
                  <AssistantMessageBlock
                    key={msg.id}
                    msg={msg}
                    nodes={nodes}
                    relatedDelegations={delegationsByMsgId.get(msg.id) || EMPTY_DELEGATIONS}
                    relatedApprovals={approvalsByMsgId.get(msg.id) || EMPTY_APPROVALS}
                    onOpenDelegation={handleOpenDelegationStable}
                    onCopy={handleCopyAssistantMsg}
                    onRegenerate={handleRegenerateConfirm}
                    onBranch={handleBranchStable}
                    onRollback={handleRollbackConfirm}
                    onAbort={handleAbortStable}
                    onRetryStalled={handleRetryStalledStable}
                    onOpenArtifact={handleOpenArtifactStable}
                    onPreviewImage={handlePreviewImageStable}
                  />
                ),
              )}
              <div ref={scrollEndRef} />
            </div>
          )}
        </div>
      </div>

      </div>

      {/* Bottom Floating Glass Composer */}
      <div className="relative shrink-0 px-3 pb-3 pt-2 sm:px-6 sm:pb-3.5">
        <div className="ovis-scroll-fade pointer-events-none absolute -top-14 left-0 right-0 h-14" aria-hidden="true" />
        <AnimatePresence>
          {showScrollDown && messages.length > 0 && (
            <motion.button
              type="button"
              initial={{ opacity: 0, y: 6, scale: 0.92 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 6, scale: 0.92 }}
              transition={{ duration: 0.14 }}
              onClick={() => {
                stickToBottomRef.current = true;
                setShowScrollDown(false);
                scrollEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
              }}
              aria-label="回到底部"
              title="回到底部"
              className="ovis-surface-card absolute -top-12 left-1/2 z-30 flex h-8 w-8 -translate-x-1/2 items-center justify-center rounded-full text-zinc-300 transition-colors hover:text-zinc-100 cursor-pointer"
            >
              <ChevronDown className="h-4 w-4" />
            </motion.button>
          )}
        </AnimatePresence>
        <div className="relative mx-auto max-w-[780px]">
          <AnimatePresence>
            {slashQuery !== null &&
              nodes.length > 0 &&
              (input.trimStart().startsWith('/') || filteredSlashCommands.length > 0) && (
              <SlashCommandMenu
                agent={selectedAgent}
                commands={filteredSlashCommands}
                loading={Boolean(cmdCacheEntry?.loading)}
                activeIndex={slashIndex}
                onHoverIndex={setSlashIndex}
                onSelect={selectSlashCommand}
                onRefresh={() => {
                  if (selectedNodeId) {
                    void loadNodeCommands(selectedNodeId, selectedAgent, selectedCwd || '~', true);
                  }
                }}
                onClose={() => setSlashQuery(null)}
                toggleButtonRef={slashToggleBtnRef}
              />
            )}
            {mentionQuery !== null && nodes.length > 0 && (
              <MentionCascadeMenu
                nodes={nodes}
                query={mentionQuery}
                onSelect={insertMention}
                onClose={() => setMentionQuery(null)}
              />
            )}
          </AnimatePresence>

          <div
            className={`ovis-composer overflow-hidden rounded-[22px] p-3.5 ${
              dragActive ? 'border-sky-400/60 ring-2 ring-sky-400/25' : ''
            }`}
          >
            {chatQueue.length > 0 && activeChatId && (
              <div className="mb-2.5 space-y-1 rounded-xl border border-white/[0.08] bg-white/[0.025] p-2">
                <div className="flex items-center justify-between px-1 text-[11px] text-zinc-400">
                  <span>
                    排队中 ({chatQueue.length}){queuePaused ? ' · 已暂停' : ''}
                  </span>
                  {queuePaused && !isStreaming && (
                    <button
                      type="button"
                      onClick={() => setQueuePaused(activeChatId, false)}
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-sky-400 hover:bg-white/[0.06] cursor-pointer"
                    >
                      <Play className="h-3 w-3" /> 继续发送
                    </button>
                  )}
                </div>
                {chatQueue.map((item, idx) => {
                  const pasteCount = item.pastedBlocks?.length || 0;
                  const attCount = item.attachments.length;
                  return (
                    <div
                      key={item.id}
                      className="flex items-center justify-between gap-2 rounded-lg bg-black/25 px-2.5 py-1.5 text-xs text-zinc-200"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          removeQueuedMessage(activeChatId, item.id);
                          setInput((prev) => (prev ? `${prev}\n${item.content}` : item.content));
                          if (item.pastedBlocks && item.pastedBlocks.length > 0) {
                            setPastedBlocks((prev) => [...prev, ...item.pastedBlocks!]);
                          }
                          if (attCount > 0) {
                            setPendingAttachments((prev) => [...prev, ...item.attachments].slice(0, MAX_ATTACHMENTS));
                          }
                          textareaRef.current?.focus();
                        }}
                        title="点击撤回至输入框编辑"
                        className="flex min-w-0 flex-1 items-center gap-2 text-left cursor-pointer"
                      >
                        <span className="font-mono-code shrink-0 text-[11px] text-zinc-500">#{idx + 1}</span>
                        <span className="truncate">
                          {item.content ||
                            (pasteCount > 0
                              ? `[${pasteCount} 段粘贴文本]`
                              : attCount > 0
                                ? `[${attCount} 个附件]`
                                : '')}
                        </span>
                        {pasteCount > 0 && item.content && (
                          <span className="shrink-0 text-[11px] text-sky-400">+{pasteCount}文本</span>
                        )}
                        {attCount > 0 && (item.content || pasteCount > 0) && (
                          <span className="shrink-0 text-[11px] text-zinc-500">+{attCount}附件</span>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => removeQueuedMessage(activeChatId, item.id)}
                        title="移出队列"
                        className="shrink-0 rounded p-0.5 text-zinc-500 hover:bg-white/[0.08] hover:text-zinc-200 cursor-pointer"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Codex-style Large Pasted Text Chips (Top of Composer) */}
            {pastedBlocks.length > 0 && (
              <div className="mb-2 flex flex-wrap items-center gap-1.5 px-1">
                {pastedBlocks.map((block, idx) => (
                  <div
                    key={block.id}
                    className="group/paste inline-flex max-w-[260px] items-center gap-1.5 rounded-xl border border-sky-400/25 bg-sky-400/10 pl-2.5 pr-1.5 py-1.5 text-xs text-sky-200 transition-colors hover:border-sky-400/45 hover:bg-sky-400/15"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setEditingPasteId(block.id);
                        setEditingPasteDraft(block.text);
                      }}
                      className="flex min-w-0 items-center gap-1.5 text-left cursor-pointer"
                    >
                      <FileText className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                      <span className="min-w-0">
                        <span className="block truncate font-medium leading-tight">
                          已粘贴文本 #{idx + 1}
                        </span>
                        <span className="font-mono-code block text-[11px] text-sky-300/80 leading-tight">
                          {block.lines} 行 · {formatCharCount(block.chars)} 字符
                        </span>
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setPastedBlocks((prev) => prev.filter((x) => x.id !== block.id))}
                      title="移除粘贴文本"
                      className="shrink-0 rounded-md p-1 text-zinc-400 transition-colors hover:bg-white/[0.1] hover:text-red-400 cursor-pointer"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            {(pendingAttachments.length > 0 || uploadingFiles) && (
              <div className="mb-2.5 flex flex-wrap items-center gap-2 px-1">
                {pendingAttachments.map((att) =>
                  isImageAttachment(att) ? (
                    <div
                      key={att.id}
                      className="group/thumb relative overflow-hidden rounded-xl border border-white/[0.12] bg-black/25"
                    >
                      <img
                        src={att.url}
                        alt={att.name}
                        onClick={() => setLightboxImage(att)}
                        className="h-14 w-14 object-cover cursor-pointer"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setPendingAttachments((prev) => prev.filter((x) => x.id !== att.id))
                        }
                        title="移除附件"
                        className="absolute right-1 top-1 flex h-4 w-4 items-center justify-center rounded-full bg-black/75 text-zinc-100 opacity-85 transition-opacity hover:bg-red-500 hover:opacity-100 cursor-pointer"
                      >
                        <X className="h-2.5 w-2.5" />
                      </button>
                    </div>
                  ) : (
                    <div
                      key={att.id}
                      className="inline-flex max-w-[240px] items-center gap-2 rounded-xl border border-white/[0.12] bg-black/25 pl-2.5 pr-1.5 py-1.5 text-xs text-zinc-200"
                    >
                      <FileText className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium leading-tight">{att.name}</div>
                        <div className="font-mono-code text-[11px] text-zinc-500 leading-tight">
                          {formatFileSize(att.size)}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setPendingAttachments((prev) => prev.filter((x) => x.id !== att.id))
                        }
                        title="移除附件"
                        className="shrink-0 rounded-md p-1 text-zinc-500 hover:bg-white/[0.08] hover:text-red-400 cursor-pointer"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  ),
                )}
                {uploadingFiles && (
                  <div className="flex h-12 items-center gap-1.5 rounded-xl border border-dashed border-white/[0.15] bg-white/[0.03] px-3 text-xs text-zinc-400">
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
                    <span>上传中...</span>
                  </div>
                )}
              </div>
            )}

            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                const picked = Array.from(e.target.files || []);
                e.target.value = '';
                if (picked.length > 0) void uploadFiles(picked);
              }}
            />

            <textarea
              ref={textareaRef}
              rows={2}
              value={input}
              onChange={(e) => {
                handleInputChange(e.target.value);
                const el = e.target;
                el.style.height = 'auto';
                el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
              }}
              onPaste={(e) => {
                // 1. Check clipboard for pasted file(s) / image(s) first (e.g. screenshots Ctrl+V)
                const pastedFiles: File[] = [];
                for (const item of Array.from(e.clipboardData.items || [])) {
                  if (item.kind === 'file') {
                    const f = item.getAsFile();
                    if (f) pastedFiles.push(f);
                  }
                }
                if (pastedFiles.length > 0) {
                  e.preventDefault();
                  void uploadFiles(pastedFiles);
                  return;
                }

                // 2. Auto-convert pasted HTML tables into GFM Markdown tables (read live el.value!)
                const html = e.clipboardData.getData('text/html');
                const converted = html ? convertPastedHtmlWithTables(html) : null;
                if (converted) {
                  e.preventDefault();
                  const el = e.currentTarget;
                  const curVal = el.value;
                  const start = el.selectionStart ?? curVal.length;
                  const end = el.selectionEnd ?? curVal.length;
                  const next = `${curVal.slice(0, start)}${converted}${curVal.slice(end)}`;
                  handleInputChange(next);
                  setTimeout(() => {
                    el.style.height = 'auto';
                    el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
                    const pos = start + converted.length;
                    el.setSelectionRange(pos, pos);
                  }, 0);
                  return;
                }

                // 3. Codex-style large plain text paste -> collapse into removable chip at top of composer
                const plain = e.clipboardData.getData('text/plain');
                if (plain) {
                  const lineCount = plain.split(/\r?\n/).length;
                  if (plain.length >= PASTE_CHIP_MIN_CHARS || lineCount >= PASTE_CHIP_MIN_LINES) {
                    e.preventDefault();
                    addPastedTextBlock(plain);
                  }
                }
              }}
              onKeyDown={handleKeyDown}
              placeholder={isStreaming ? '继续输入，发送后自动排队...' : '输入消息，/ 命令，@ 协同派发，支持拖拽文件...'}
              className="max-h-56 w-full resize-none bg-transparent px-1.5 py-1 text-[16px] md:text-[14.5px] leading-relaxed text-zinc-100 placeholder:text-zinc-500 outline-none"
            />

            <div className="mt-2 flex items-center justify-between gap-2 border-t border-white/[0.06] pt-2.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  ref={slashToggleBtnRef}
                  type="button"
                  onClick={triggerSlashButton}
                  className="ovis-pill-surface inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded-lg px-2.5 py-1 text-[11.5px] text-zinc-300 hover:text-sky-200 cursor-pointer"
                >
                  <Slash className="h-3 w-3" /> 命令
                </button>
                <button
                  type="button"
                  onClick={triggerAtButton}
                  className="ovis-pill-surface inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded-lg px-2.5 py-1 text-[11.5px] text-zinc-300 hover:text-sky-200 cursor-pointer"
                >
                  <AtSign className="h-3.5 w-3.5" /> 协同派发
                </button>
                <button
                  type="button"
                  disabled={uploadingFiles}
                  onClick={() => fileInputRef.current?.click()}
                  title="上传文件或图片（支持拖拽，单个最大 50 MB）"
                  className="ovis-pill-surface inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded-lg px-2.5 py-1 text-[11.5px] text-zinc-300 hover:text-sky-200 disabled:opacity-40 cursor-pointer"
                >
                  <Paperclip className="h-3.5 w-3.5" /> 附件
                </button>
              </div>

              <div className="flex min-h-8 items-center">
                {isStreaming ? (
                  <div className="flex items-center gap-1.5">
                    <Button size="sm" variant="danger" className="h-8" onClick={() => void handleAbort()}>
                      <Square className="h-3 w-3" /> 停止
                    </Button>
                    <button
                      type="button"
                      disabled={!hasOutgoingContent || uploadingFiles}
                      onClick={() => void handleSend()}
                      title="追加到队列，当前回复完成后自动发送"
                      className="inline-flex h-8 shrink-0 whitespace-nowrap items-center gap-1 rounded-lg bg-zinc-100 px-2.5 text-xs font-medium text-zinc-950 transition-all hover:bg-white disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer active:scale-95"
                    >
                      <ArrowUp className="h-3.5 w-3.5" /> 追加
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    aria-label="发送消息"
                    disabled={!hasOutgoingContent || uploadingFiles}
                    onClick={() => void handleSend()}
                    className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-zinc-100 text-zinc-950 transition-all hover:bg-white disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer active:scale-95"
                  >
                    <ArrowUp className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>
          </div>

          <div
            className={`font-mono-code mt-2 flex min-h-[24px] flex-wrap items-center justify-between gap-x-4 gap-y-1 px-1.5 text-[11px] text-zinc-500 tabular-nums transition-opacity duration-150 ${
              telemetryStats.hasData || (contextStats && contextStats.used > 0)
                ? 'opacity-100'
                : 'pointer-events-none opacity-0'
            }`}
          >
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              {telemetryStats.speed != null && telemetryStats.speed > 0 && (
                <span className={`inline-flex items-center gap-1 ${isStreaming ? 'text-sky-400' : 'text-zinc-400'}`}>
                  <Zap className={`h-3 w-3 ${isStreaming ? 'animate-pulse' : ''}`} />
                  <span>
                    {telemetryStats.speedEstimated ? '~' : ''}
                    {telemetryStats.speed.toFixed(1)} tok/s
                  </span>
                </span>
              )}
              {telemetryStats.totalTokens > 0 && (
                <span
                  title={`累计输入 ${telemetryStats.totalInput.toLocaleString()} · 输出 ${telemetryStats.totalOutput.toLocaleString()}${
                    telemetryStats.totalCached > 0 ? ` · 缓存 ${telemetryStats.totalCached.toLocaleString()}` : ''
                  }${telemetryStats.totalThinking > 0 ? ` · 思考 ${telemetryStats.totalThinking.toLocaleString()}` : ''}`}
                  className="inline-flex items-center gap-1.5 text-zinc-500"
                >
                  <span>↑{formatCompactTokens(telemetryStats.totalInput)}</span>
                  <span>
                    ↓{telemetryStats.hasEstimatedOnly ? '~' : ''}
                    {formatCompactTokens(telemetryStats.totalOutput)}
                  </span>
                  <span className="text-zinc-400">总 {formatCompactTokens(telemetryStats.totalTokens)}</span>
                </span>
              )}
            </div>

            {contextStats && contextStats.used > 0 && (
              <button
                type="button"
                onClick={() => {
                  setInput('/compact ');
                  textareaRef.current?.focus();
                }}
                title={`上下文 ${contextStats.estimated ? '约 ' : ''}${contextStats.used.toLocaleString()} / ${contextStats.limit.toLocaleString()} tokens (${contextStats.pct}%) · 点击输入 /compact`}
                className="inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 rounded-md px-1.5 py-0.5 text-[11px] transition-colors hover:bg-white/[0.06] hover:text-zinc-200 cursor-pointer"
              >
                <span className="meter-track h-1.5 w-10 overflow-hidden rounded-full">
                  <span
                    className={`block h-full rounded-full transition-all duration-300 ${contextStats.barClass}`}
                    style={{ width: `${Math.max(4, contextStats.pct)}%` }}
                  />
                </span>
                <span className={contextStats.textClass}>
                  {contextStats.estimated ? '~' : ''}
                  {formatCompactTokens(contextStats.used)} / {formatCompactTokens(contextStats.limit)}
                </span>
                <span className="text-[11px] text-zinc-500">{contextStats.pct}%</span>
              </button>
            )}
          </div>
        </div>
      </div>

      <Suspense fallback={null}>
        <TerminalPanel
          open={terminalOpen}
          nodes={nodes}
          defaultNodeId={selectedNodeId}
          defaultCwd={selectedCwd}
          onClose={() => setTerminalOpen(false)}
          onCountChange={setRunningTerminals}
        />
      </Suspense>

      <ArtifactPreviewModal artifact={previewArtifact} onClose={() => setPreviewArtifact(null)} />

      <ProjectConfigModal
        open={projectConfigOpen}
        node={nodes.find((n) => n.id === selectedNodeId) || null}
        cwd={selectedCwd}
        onClose={() => setProjectConfigOpen(false)}
        onOpenSkillLibrary={() => onOpenSkills?.()}
      />

      {/* Pasted Text Block Inspector / Editor Modal */}
      <Modal
        open={Boolean(editingPasteBlock)}
        onClose={() => setEditingPasteId(null)}
        title={
          editingPasteBlock
            ? `已粘贴文本 (${editingPasteBlock.lines} 行 · ${formatCharCount(editingPasteBlock.chars)} 字符)`
            : ''
        }
        maxWidth="max-w-3xl"
      >
        {editingPasteBlock && (
          <div className="space-y-3">
            <textarea
              rows={14}
              value={editingPasteDraft}
              onChange={(e) => setEditingPasteDraft(e.target.value)}
              className="font-mono-code w-full resize-y rounded-xl border border-white/[0.08] bg-black/40 p-3 text-xs leading-relaxed text-zinc-100 outline-none focus:border-sky-400/50 select-text"
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    const txt = editingPasteDraft;
                    setPastedBlocks((prev) => prev.filter((x) => x.id !== editingPasteBlock.id));
                    setInput((prev) => (prev ? `${prev}\n${txt}` : txt));
                    setEditingPasteId(null);
                    setTimeout(() => textareaRef.current?.focus(), 0);
                  }}
                >
                  展开到输入框
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  onClick={() => {
                    setPastedBlocks((prev) => prev.filter((x) => x.id !== editingPasteBlock.id));
                    setEditingPasteId(null);
                  }}
                >
                  移除
                </Button>
              </div>
              <div className="flex items-center gap-1.5">
                <Button size="sm" variant="secondary" onClick={() => setEditingPasteId(null)}>
                  取消
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => {
                    const nextText = editingPasteDraft;
                    if (!nextText.trim()) {
                      setPastedBlocks((prev) => prev.filter((x) => x.id !== editingPasteBlock.id));
                    } else {
                      setPastedBlocks((prev) =>
                        prev.map((x) =>
                          x.id === editingPasteBlock.id
                            ? {
                                ...x,
                                text: nextText,
                                lines: nextText.split(/\r?\n/).length,
                                chars: nextText.length,
                              }
                            : x,
                        ),
                      );
                    }
                    setEditingPasteId(null);
                  }}
                >
                  保存
                </Button>
              </div>
            </div>
          </div>
        )}
      </Modal>

      {/* Destructive Action Confirmation Modal (Rollback / Regenerate) */}
      <Modal
        open={Boolean(confirmAction)}
        onClose={() => setConfirmAction(null)}
        title={confirmAction?.kind === 'rollback' ? '确认回滚到此消息' : '确认重新生成回复'}
        maxWidth="max-w-sm"
      >
        {confirmAction && (
          <div className="space-y-4">
            <div className="text-xs leading-relaxed text-zinc-400">
              {confirmAction.kind === 'rollback'
                ? '该操作将截断此消息之后的全部对话记录，且不可撤销。'
                : '该操作将清除此回复及后续记录并重新运行。'}
            </div>
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="secondary" onClick={() => setConfirmAction(null)}>
                取消
              </Button>
              <Button
                size="sm"
                variant="danger"
                onClick={() => {
                  const action = confirmAction;
                  setConfirmAction(null);
                  if (action.kind === 'rollback') {
                    void handleRollback(action.messageId, true);
                  } else {
                    void handleRegenerate(action.messageId);
                  }
                }}
              >
                {confirmAction.kind === 'rollback' ? '确认回滚' : '确认重新生成'}
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Image Lightbox Modal */}
      <AnimatePresence>
        {lightboxImage && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
            {...lightboxBackdropClose}
            className="ovis-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-6"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="relative max-h-[90vh] max-w-[90vw] overflow-hidden rounded-2xl border border-white/[0.12] bg-[#111114] p-2 shadow-2xl"
            >
              <button
                type="button"
                onClick={() => setLightboxImage(null)}
                className="absolute right-3 top-3 flex h-8 w-8 items-center justify-center rounded-full bg-black/70 text-zinc-100 hover:bg-black cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
              <img
                src={lightboxImage.url}
                alt={lightboxImage.name}
                className="max-h-[82vh] max-w-[84vw] rounded-xl object-contain"
              />
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
