import { backdropMotion, dialogMotion } from '../lib/motion';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { readMeshDraft, saveMeshDraft } from '../lib/mesh-drafts';
import { useShallow } from 'zustand/react/shallow';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowRight,
  ArrowLeft,
  ArrowDown,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  CornerUpLeft,
  GitBranch,
  ListFilter,
  Reply,
  Loader2,
  MessageSquare,
  Network,
  RotateCcw,
  Square,
  Terminal,
  User,
  Wrench,
  Workflow,
  X,
  XCircle,
} from 'lucide-react';
import type { ChatStep, DelegationRecord } from '@agenthub/shared';
import { api } from '../api';
import { useAppStore } from '../store';
import { copyToClipboard } from '../lib/clipboard';
import { messageMathHTML } from '../lib/math-clipboard';
import { AgentIcon } from './AgentIcon';
import { MarkdownView } from './MarkdownView';
import { ArtifactPreviewModal, type PreviewArtifact } from './ArtifactPreviewModal';
import { useBackdropClose, useEscapeKey } from './ui/primitives';
import {
  editMeshDraft, emptyFilters, isSshCommandDelegation, manualChildren, meshStatus, meshTargets,
  type MeshDraft, type MeshEdit, type MeshFilters, type MeshTarget,
} from '../lib/mesh';
import { useTimelineWindow } from '../lib/use-timeline-window';
import { useMeshHistory } from '../lib/use-mesh-history';
import { MeshIndex, MeshPageButton, MeshStatusLabel, MeshTopology } from './MeshNavigation';
import { MeshComposer } from './MeshComposer';
import { TaskGraphPanel } from './TaskGraphPanel';
import { CodexChildList, collectCodexChildren } from './CodexChildList';

function RunningElapsed({
  startedAt,
  durationMs,
  status,
}: {
  startedAt: number;
  durationMs: number | null;
  status: string;
}) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (durationMs != null || status !== 'running') return;
    setNowMs(Date.now());
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [durationMs, status, startedAt]);

  if (durationMs != null) return <>{(durationMs / 1000).toFixed(1)}s</>;
  if (status === 'running') return <>{Math.max(0, Math.floor((nowMs - startedAt) / 1000))}s</>;
  return <>--</>;
}

const AgentExchangeBlock = memo(function AgentExchangeBlock({
  delegation: d,
  fromName,
  toName,
  fromIsUser,
  fromIsPrimary,
  toIsPrimary,
  highlighted,
  stopping,
  handingOff,
  onStop,
  onHandoff,
  onReply,
  onOpenArtifact,
}: {
  delegation: DelegationRecord;
  fromName: string;
  toName: string;
  fromIsUser: boolean;
  fromIsPrimary: boolean;
  toIsPrimary: boolean;
  highlighted: boolean;
  stopping: boolean;
  handingOff: boolean;
  onStop: (id: string) => void;
  onHandoff: (id: string) => void;
  onReply?: (key: string) => void;
  onOpenArtifact: (art: PreviewArtifact) => void;
}) {
  const waiting = useAppStore(s => d.status === 'running' && s.waitingPeers[d.id]);
  const status = useAppStore(s => meshStatus(d, s.waitingPeers));
  const isLongPrompt = d.prompt.length > 320 || d.prompt.split('\n').length > 7;
  const [promptExpanded, setPromptExpanded] = useState(false);
  const replyBody = useRef<HTMLDivElement>(null);
  const [stepsToggled, setStepsToggled] = useState<boolean | null>(null);
  const stepsOpen = stepsToggled ?? status === 'running';

  const visibleSteps = useMemo(
    () => (d.steps || []).filter((s) => s.id !== 'stall-warn'),
    [d.steps],
  );
  const activeStep = useMemo(() => {
    for (let i = visibleSteps.length - 1; i >= 0; i--) {
      if (visibleSteps[i].status === 'running') return visibleSteps[i];
    }
    return visibleSteps[visibleSteps.length - 1];
  }, [visibleSteps]);

  return (
    <div
      className={`space-y-4 rounded-2xl transition-colors ${
        highlighted ? 'ovis-turn-flash' : ''
      }`}
    >
      {/* 1. Initiator Message — User & primary agent ALWAYS on right, peer agents ALWAYS on left */}
      <div className={`flex flex-col gap-1.5 ${fromIsPrimary || fromIsUser ? 'items-end' : 'items-start'}`}>
        <div
          className={`flex max-w-full flex-wrap items-center gap-1.5 px-1 text-[11.5px] text-zinc-400 ${
            fromIsPrimary || fromIsUser ? 'justify-end' : 'justify-start'
          }`}
        >
          {fromIsUser ? (
            <>
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-sky-400/15 text-sky-400">
                <User className="h-3 w-3" />
              </span>
              <span className="font-medium text-zinc-100">你</span>
              <span className="ovis-pill-surface shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-sky-400">
                追加
              </span>
            </>
          ) : (
            <>
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-white/[0.05]">
                <AgentIcon agent={d.fromAgent} className="h-3.5 w-3.5" />
              </span>
              <span className="max-w-[160px] truncate font-medium text-zinc-200">{fromName}</span>
              <span className="font-mono-code shrink-0 text-zinc-500">{d.fromAgent}</span>
              {fromIsPrimary && (
                <span className="ovis-pill-surface shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-sky-400">
                  主控
                </span>
              )}
            </>
          )}
          <ArrowRight className="h-3 w-3 shrink-0 text-zinc-500" />
          <span className="font-mono-code max-w-[160px] truncate text-sky-400">
            @{toName}/{d.toAgent}
          </span>
          <CopyButton text={d.prompt} label="复制指令" />
        </div>

        <div
          className={`max-w-[95%] sm:max-w-[84%] rounded-2xl px-4 py-3 text-[13px] leading-relaxed text-zinc-100 ${
            fromIsPrimary || fromIsUser
              ? 'ovis-user-bubble rounded-tr-md'
              : 'ovis-tonal-well rounded-tl-md'
          }`}
        >
          <div
            className={`whitespace-pre-wrap [overflow-wrap:anywhere] ${
              isLongPrompt && !promptExpanded ? 'line-clamp-6' : ''
            }`}
          >
            {d.prompt}
          </div>
          {isLongPrompt && (
            <button
              type="button"
              aria-expanded={promptExpanded}
              onClick={() => setPromptExpanded((v) => !v)}
              className="mt-1.5 inline-flex items-center gap-1 text-[11.5px] font-medium text-sky-400 hover:text-sky-300 cursor-pointer shrink-0 whitespace-nowrap"
            >
              {promptExpanded ? '收起指令' : '展开全部'}
            </button>
          )}
        </div>
      </div>

      {/* 2. Target Agent Reply — primary agent ALWAYS on right, peer agents ALWAYS on left */}
      <div className={`flex flex-col gap-1.5 ${toIsPrimary ? 'items-end' : 'items-start'}`}>
        <div
          className={`flex max-w-full sm:max-w-[92%] flex-wrap items-center gap-2 px-1 text-[11.5px] ${
            toIsPrimary ? 'justify-end' : 'justify-start'
          }`}
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-white/[0.05]">
              <AgentIcon agent={d.toAgent} className="h-3.5 w-3.5" />
            </span>
            <span className="max-w-[160px] truncate font-medium text-zinc-200">{toName}</span>
            <span className="font-mono-code shrink-0 text-zinc-500">{d.toAgent}</span>
            {toIsPrimary && (
              <span className="ovis-pill-surface shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-sky-400">
                主控
              </span>
            )}
          </div>
          <MeshStatusLabel status={status} />
          {(d.model || d.reasoningEffort) && <span className="max-w-[200px] truncate text-zinc-500">
            {[d.model, d.reasoningEffort].filter(Boolean).join(' · ')}
          </span>}
          <span className="shrink-0 text-zinc-500 tabular-nums">
            <RunningElapsed startedAt={d.startedAt} durationMs={d.durationMs} status={d.status} />
          </span>
          <div className="flex shrink-0 items-center gap-1">
            {onReply && !toIsPrimary && (
              <button type="button" onClick={() => onReply(d.toNodeId + ':' + d.toAgent)}
                title={'追问 ' + toName + ' / ' + d.toAgent}
                className="ovis-ghost-pill inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-lg px-2 text-[11.5px] text-sky-400">
                <Reply className="h-3.5 w-3.5" />追问
              </button>
            )}
            {d.status === 'running' && (
              <button
                type="button"
                disabled={stopping}
                onClick={() => onStop(d.id)}
                className="inline-flex h-6 shrink-0 whitespace-nowrap items-center gap-1 rounded-lg bg-red-500/15 px-2 text-[11px] font-medium text-red-300 transition-colors hover:bg-red-500/25 cursor-pointer"
              >
                <Square className="h-2.5 w-2.5 fill-current" />
                <span>{stopping ? '停止中' : waiting ? '取消排队' : '停止'}</span>
              </button>
            )}
            {d.resultText && d.status === 'done' && !toIsPrimary && (
              <button
                type="button"
                disabled={handingOff}
                onClick={() => onHandoff(d.id)}
                title="把该协同结果直接回传给主控 Agent 查看并继续"
                className="ovis-pill-surface inline-flex h-6 shrink-0 whitespace-nowrap items-center gap-1 rounded-lg px-2 text-[11px] text-sky-400 transition-colors hover:text-sky-300 disabled:opacity-45 cursor-pointer"
              >
                {handingOff ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <CornerUpLeft className="h-3 w-3" />
                )}
                <span>回传主控</span>
              </button>
            )}
            {d.resultText && d.status !== 'running' && <CopyButton label="复制回复" text={d.resultText} body={replyBody} />}
          </div>
        </div>

        {/* Collapsible Remote Execution Steps */}
        {visibleSteps.length > 0 && (
          <div className={`w-full max-w-full sm:max-w-[92%] space-y-1.5 flex flex-col ${toIsPrimary ? 'items-end' : 'items-start'}`}>
            <button
              type="button"
              onClick={() => setStepsToggled(!stepsOpen)}
              aria-expanded={stepsOpen}
              className={`inline-flex max-w-full shrink-0 whitespace-nowrap items-center gap-1.5 rounded-xl px-2.5 py-1 text-[11.5px] transition-colors cursor-pointer ${
                d.status === 'running'
                  ? 'bg-sky-400/10 text-zinc-200'
                  : 'ovis-pill-surface text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {d.status === 'running' ? (
                <Loader2 className="h-3 w-3 shrink-0 animate-spin text-sky-400" />
              ) : (
                <Wrench className="h-3 w-3 shrink-0 text-zinc-400" />
              )}
              <span className="truncate">
                {d.status === 'running' && activeStep
                  ? `${activeStep.title}${activeStep.detail ? ` · ${activeStep.detail.slice(0, 44)}` : ''}`
                  : `执行轨迹 · ${visibleSteps.length} 步`}
              </span>
              {stepsOpen ? (
                <ChevronDown className="h-3 w-3 shrink-0 opacity-65" />
              ) : (
                <ChevronRight className="h-3 w-3 shrink-0 opacity-65" />
              )}
            </button>

            {stepsOpen && <MeshSteps steps={visibleSteps} startedAt={d.startedAt} status={d.status} />}
          </div>
        )}

        {/* Agent Reply Bubble */}
        <div
          ref={replyBody}
          className={`w-full min-w-0 max-w-full sm:max-w-[92%] rounded-2xl px-4 py-3 text-[13px] [overflow-wrap:anywhere] ${
            toIsPrimary
              ? 'ovis-user-bubble rounded-tr-md'
              : 'ovis-tonal-card rounded-tl-md'
          }`}
        >
          {d.resultText ? (
            <MarkdownView
              content={d.resultText}
              nodeId={d.toNodeId}
              streaming={d.status === 'running'}
              onOpenArtifact={onOpenArtifact}
            />
          ) : waiting ? (
            <span className="text-xs text-amber-400">{waiting.reason === 'session' ? '等待会话' : '等待设备资源'}</span>
          ) : d.status === 'running' ? (
            <div className="flex items-center gap-2 py-0.5 text-xs text-zinc-400">
              <span className="ovis-think-dots" aria-hidden="true">
                <i />
                <i />
                <i />
              </span>
              <span>正在等待 {toName} 回复...</span>
            </div>
          ) : d.error ? null : (
            <div className="text-xs text-zinc-500">已执行完成（无文本输出）</div>
          )}

          {d.error && (
            <div className={`${d.resultText ? 'mt-2' : ''} rounded-xl px-3 py-2 text-xs [overflow-wrap:anywhere] ${
              status === 'stopped' ? 'ovis-tonal-well text-zinc-400' : 'bg-red-500/10 text-red-300'
            }`}>
              {d.error}
            </div>
          )}
        </div>
      </div>
    </div>
  );
});

function MeshSteps({ steps, startedAt, status }: {
  steps: ChatStep[];
  startedAt: number;
  status: DelegationRecord['status'];
}) {
  const [all, setAll] = useState(false);
  const [expanded, setExpanded] = useState<string>();
  const panel = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const hidden = all ? 0 : Math.max(0, steps.length - 12);
  useLayoutEffect(() => {
    const el = panel.current;
    if (el && status === 'running' && follow.current && !expanded && !all) el.scrollTop = el.scrollHeight;
  }, [steps, expanded, all, status]);

  return (
    <div ref={panel} className="ovis-tonal-well max-h-56 w-full space-y-1 overflow-y-auto rounded-xl p-2 text-left text-[11.5px]"
      onScroll={e => {
        const el = e.currentTarget;
        follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 8;
      }}>
      {hidden > 0 && (
        <button type="button" onClick={() => setAll(true)}
          className="ovis-ghost-pill shrink-0 cursor-pointer whitespace-nowrap rounded-lg px-2 py-1.5 text-sky-400">
          展开更早 {hidden} 步
        </button>
      )}
      {steps.slice(hidden).map(step => {
        const open = expanded === step.id;
        const detail = Boolean(step.detail || step.inputPreview || step.outputPreview);
        const offset = Math.max(0, (step.ts - startedAt) / 1000).toFixed(1);
        return (
          <div key={step.id}>
            <button type="button" disabled={!detail} aria-expanded={detail ? open : undefined}
              onClick={() => setExpanded(open ? undefined : step.id)}
              className="flex w-full shrink-0 items-center gap-1.5 rounded-lg px-2 py-1.5 text-left whitespace-nowrap enabled:cursor-pointer enabled:hover:bg-white/[0.06]">
              {status === 'running' && step.status === 'running' ? (
                <Loader2 className="h-3 w-3 shrink-0 animate-spin text-sky-400" />
              ) : step.status === 'error' || (status === 'error' && step.status === 'running') ? (
                <XCircle className="h-3 w-3 shrink-0 text-red-400" />
              ) : (
                <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-400" />
              )}
              <span className="truncate font-medium text-zinc-200">{step.title}</span>
              <span className="min-w-0 flex-1 truncate text-zinc-400">{step.detail}</span>
              <span className="shrink-0 text-zinc-500 tabular-nums">+{offset}s</span>
              {detail && <ChevronDown className={`h-3 w-3 shrink-0 text-zinc-500 ${open ? '' : '-rotate-90'}`} />}
            </button>
            {open && (
              <div className="space-y-1.5 px-3 py-2 text-zinc-300 [overflow-wrap:anywhere]">
                {step.detail && <div className="whitespace-pre-wrap">{step.detail}</div>}
                {[[step.inputPreview, '输入'], [step.outputPreview, '输出']].map(([text, label]) => text && (
                  <div key={label}>
                    <div className="mb-1 text-zinc-500">{label}</div>
                    <pre className="font-mono-code whitespace-pre-wrap">{text}</pre>
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

function CopyButton({ text, label, body }: { text: string; label: string; body?: React.RefObject<HTMLDivElement | null> }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);
  async function copy() {
    const ok = await copyToClipboard(text, messageMathHTML(body?.current));
    setCopied(ok);
    if (!ok) useAppStore.getState().showToast('复制失败，请手动选中复制');
  }
  return (
    <button type="button" aria-label={label} title={copied ? '已复制' : label}
      onClick={() => void copy()}
      className="ovis-ghost-pill inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center whitespace-nowrap rounded-lg text-zinc-400 hover:text-zinc-100">
      {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
    </button>
  );
}

const SshCommandRow = memo(function SshCommandRow({
  delegation: d, fromName, toName, expanded, onToggle,
}: {
  delegation: DelegationRecord;
  fromName: string;
  toName: string;
  expanded: boolean;
  onToggle: (id: string) => void;
}) {
  const command = d.prompt.slice(6);
  return (
    <div className="ovis-tonal-card rounded-xl">
      <button type="button" aria-expanded={expanded} onClick={() => onToggle(d.id)}
        className="block w-full shrink-0 cursor-pointer whitespace-nowrap rounded-xl px-3.5 py-3 text-left text-xs">
        <span className="flex items-center gap-1.5">
          <span className="max-w-[25%] truncate font-medium text-zinc-300">{fromName}</span>
          <ArrowRight className="h-3 w-3 shrink-0 text-zinc-500" />
          <span className="min-w-0 flex-1 truncate font-medium text-sky-400">{toName}</span>
          <MeshStatusLabel status={meshStatus(d)} />
          <span className="shrink-0 text-[11px] text-zinc-400 tabular-nums">
            <RunningElapsed startedAt={d.startedAt} durationMs={d.durationMs} status={d.status} />
          </span>
          <ChevronDown className={`h-3.5 w-3.5 shrink-0 text-zinc-400 ${expanded ? '' : '-rotate-90'}`} />
        </span>
        {!expanded && <span className="font-mono-code mt-2 block truncate text-zinc-300">{command}</span>}
      </button>
      {expanded && (
        <div className="space-y-2 border-t border-white/[0.07] p-3 text-xs">
          {[[command, '命令'], [d.resultText, '输出']].map(([text, label]) => text && (
            <div key={label}>
              <div className="mb-1 flex items-center justify-between text-zinc-400">
                {label}<CopyButton label={'复制' + label} text={text} />
              </div>
              <pre className="ovis-tonal-well font-mono-code max-h-64 overflow-auto rounded-lg p-3 leading-relaxed whitespace-pre-wrap text-zinc-200 [overflow-wrap:anywhere]">{text}</pre>
            </div>
          ))}
          {d.error && <div className="rounded-lg bg-red-500/10 p-2.5 text-red-300 [overflow-wrap:anywhere]">{d.error}</div>}
        </div>
      )}
    </div>
  );
});

function estimateHeight(row: DelegationRecord) {
  return isSshCommandDelegation(row) ? 84 : 255;
}

export const MeshDrawer = memo(function MeshDrawer() {
  const chatId = useAppStore(s => s.meshDrawerOpen ? s.activeChatId : null);
  const selected = useAppStore(s => s.selectedDelegationId);
  const initial = useMemo(() => chatId ? useAppStore.getState().meshDraftsByChat[chatId] ?? readMeshDraft(chatId) : undefined, [chatId]);
  const draft = useAppStore(s => chatId ? s.meshDraftsByChat[chatId] : undefined) ?? initial;
  const edit = useCallback((action: MeshEdit) => {
    if (!chatId) return;
    const { conversations, meshDraftsByChat } = useAppStore.getState();
    if (!conversations.some(c => c.id === chatId)) return;
    const current = initial && !meshDraftsByChat[chatId]
      ? { ...meshDraftsByChat, [chatId]: initial } : meshDraftsByChat;
    const next = editMeshDraft(current, { ...action, chatId });
    saveMeshDraft(chatId, next[chatId]);
    useAppStore.setState({ meshDraftsByChat: next });
  }, [chatId, initial]);

  return (
    <AnimatePresence>
      {chatId && <MeshDialog key={chatId} chatId={chatId} selected={selected} draft={draft} edit={edit} />}
    </AnimatePresence>
  );
});

function MeshDialog({ chatId, selected, draft, edit }: {
  chatId: string;
  selected: string | null;
  draft?: MeshDraft;
  edit: (action: MeshEdit) => void;
}) {
  const nodes = useAppStore(s => s.nodes);
  const conv = useAppStore(s => s.conversations.find(c => c.id === chatId));
  const primary = conv ? conv.nodeId + ':' + conv.agent : '';
  const delegations = useAppStore(useShallow(s => s.delegations.filter(d => d.conversationId === chatId)));
  const directory = useAppStore(s => s.activeChatId === chatId ? s.delegationIndex : null);
  const waiting = useAppStore(useShallow(s => Object.fromEntries(
    Object.entries(s.waitingPeers).filter(([, task]) => task.conversationId === chatId),
  )));
  const { setMeshDrawerOpen, upsertDelegationLocal, showToast } = useAppStore.getState();
  const rows = useMemo(() => directory ?? delegations.slice().sort((a, b) => a.startedAt - b.startedAt), [directory, delegations]);
  const agents = useMemo(() => rows.filter(d => !d.childId && !isSshCommandDelegation(d)), [rows]);
  const commands = useMemo(() => rows.filter(isSshCommandDelegation), [rows]);
  const names = useMemo(() => new Map(nodes.map(n => [n.id, n.name])).set('__user__', '你'), [nodes]);
  const targets = useMemo(() => {
    const origin = nodes.find(node => node.id === conv?.nodeId);
    return meshTargets(rows, nodes, primary, !!origin && !origin.isolated);
  }, [rows, nodes, primary, conv?.nodeId]);
  const [opening] = useState(() => rows.find(d => d.id === selected));
  const [tab, setTab] = useState<'chat' | 'ssh'>(() =>
    (opening ? isSshCommandDelegation(opening) : !agents.length && commands.length) ? 'ssh' : 'chat');
  const [filter, setFilter] = useState(emptyFilters);
  const [mobileIndex, setMobileIndex] = useState(false);
  const [graph, setGraph] = useState(false);
  const [taskGraph, setTaskGraph] = useState(false);
  const messages = useAppStore(state => state.messagesByChat[chatId]);
  const page = useAppStore(state => state.messagePagesByChat[chatId]);
  const children = useMemo(() => collectCodexChildren(messages, page?.nativeChildIndex), [messages, page?.nativeChildIndex]);
  const nativeById = useMemo(() => new Map(children.map(child => [child.key, child])), [children]);
  const manual = useMemo(() => manualChildren(rows, draft).map(item => {
    const original = nativeById.get(item.id);
    return original ? { ...item, title: original.prompt || original.path || item.title } : item;
  }), [rows, draft, nativeById]);
  const remaining = useMemo(() => {
    const continued = new Set(manual.map(item => item.id));
    return children.filter(child => !continued.has(child.key));
  }, [children, manual]);
  const [showChildren, setShowChildren] = useState(() => !!opening?.childId || useAppStore.getState().meshOpenChildren ||
    (!selected && !agents.length && !commands.length && (children.length > 0 || manual.length > 0 || !targets.length)));
  const [childId, setChildId] = useState(opening?.childId ?? undefined);
  const child = manual.find(item => item.id === childId);
  const childRows = useMemo(() => childId ? rows.filter(row => row.childId === childId) : [], [rows, childId]);
  const [expanded, setExpanded] = useState(() => new Set(opening && isSshCommandDelegation(opening) ? [opening.id] : []));
  const [highlight, setHighlight] = useState(opening?.id);
  const [preview, setPreview] = useState<PreviewArtifact | null>(null);
  const [stopping, setStopping] = useState<Record<string, boolean>>({});
  const [handingOff, setHandingOff] = useState<Record<string, boolean>>({});
  const [resetting, setResetting] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setMeshDrawerOpen(false), [setMeshDrawerOpen]);
  const prepareParallel = () => {
    const state = useAppStore.getState();
    if (state.activeChatId !== chatId) return;
    const text = state.draftsByChat[chatId]?.text ?? '';
    if (text.trimStart().startsWith('/') && !/^\/parallel(?:\s|$)/i.test(text.trimStart())) {
      showToast('请先处理主对话草稿中的其他命令');
      return;
    }
    if (!text.trimStart().startsWith('/')) state.setChatDraft(chatId, { text: `/parallel ${text}` });
    close();
  };
  const backdrop = useBackdropClose(close);
  const active = childId ? childRows : tab === 'chat' ? agents : commands;
  const focus = opening && (opening.childId ?? undefined) === childId && isSshCommandDelegation(opening) === (tab === 'ssh') ? opening.id : undefined;
  const history = useMeshHistory(chatId, tab, filter, focus, active, delegations, names, waiting, childId);
  const { results, counts, loading, failed } = history;
  const summary = childId ? nativeById.get(childId) : undefined;
  const report = history.nativeChild ?? (summary?.archived ? undefined : summary);
  const original = report ?? summary;
  const { container, list, items, trailing, activeIndex, anchor, onScroll, scrollTo } =
    useTimelineWindow(results, estimateHeight, { initialId: opening?.id });
  const initialJump = useRef(opening?.id);
  useLayoutEffect(() => {
    const id = initialJump.current;
    if (!id || !results.some(d => d.id === id)) return;
    initialJump.current = undefined;
    scrollTo(id);
    setHighlight(id);
  }, [results, scrollTo]);
  const running = rows.filter(d => d.status === 'running');
  const queued = running.filter(d => waiting[d.id]).length;
  const filtered = Boolean(filter.query || filter.nodeId || filter.status !== 'all');

  // Pin the recipient on entry. Streaming records can reorder the participants,
  // but only explicit recipient changes should switch drafts.
  const preferred = draft?.target ?? (opening && opening.toNodeId + ':' + opening.toAgent);
  const remoteTarget = targets.find(t => t.key === preferred) ?? targets[0];
  const target: MeshTarget | undefined = childId && conv ? {
    key: `child:${childId}`, childId, nodeId: conv.nodeId, agent: conv.agent,
    nodeName: names.get(conv.nodeId) ?? conv.nodeId,
    model: child?.latest?.model ?? original?.model ?? conv.model, reasoningEffort: child?.latest?.reasoningEffort ?? conv.reasoningEffort,
  } : remoteTarget;
  const busy = target && active.some(d => d.status === 'running' && d.toNodeId === target.nodeId && d.toAgent === target.agent);
  useLayoutEffect(() => {
    if (remoteTarget && remoteTarget.key !== draft?.target) edit({ kind: 'select', key: remoteTarget.key });
  }, [remoteTarget?.key, draft?.target, edit]);

  useEffect(() => {
    if (!highlight) return;
    const timer = window.setTimeout(() => setHighlight(undefined), 1150);
    return () => window.clearTimeout(timer);
  }, [highlight]);
  useLayoutEffect(() => {
    const trigger = document.activeElement;
    dialog.current?.focus({ preventScroll: true });
    return () => {
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, []);
  useEscapeKey(!preview, () => {
    if (dialog.current?.querySelector('.ovis-composer [aria-expanded="true"]')) return;
    if (confirmReset) setConfirmReset(false);
    else if (mobileIndex) setMobileIndex(false);
    else if (childId) setChildId(undefined);
    else close();
  });

  const applyFilter = useCallback((next: MeshFilters) => {
    initialJump.current = undefined;
    setFilter(next);
    setHighlight(undefined);
    scrollTo(null);
  }, [scrollTo]);
  function openChild(id?: string) {
    setTab('chat');
    setChildId(id ?? Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-'));
    applyFilter(emptyFilters);
  }
  useLayoutEffect(() => {
    if (childId && !childRows.length) input.current?.focus({ preventScroll: true });
  }, [childId, childRows.length]);
  const jump = useCallback((id: string) => {
    initialJump.current = undefined;
    if (tab === 'ssh') setExpanded(prev => new Set(prev).add(id));
    setMobileIndex(false);
    scrollTo(id);
    setHighlight(id);
  }, [scrollTo, tab]);
  const toggleCommand = useCallback((id: string) => setExpanded(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  }), []);
  const reply = useCallback((key: string) => {
    edit({ kind: 'select', key });
    input.current?.focus({ preventScroll: true });
  }, [edit]);

  const stop = useCallback(async (id: string) => {
    const queued = Boolean(useAppStore.getState().waitingPeers[id]);
    setStopping(s => ({ ...s, [id]: true }));
    try {
      const { delegation } = await api.stopDelegation(id);
      upsertDelegationLocal(delegation);
      showToast(queued ? '已取消排队' : '已发送停止信号');
    } catch (e) {
      showToast(`停止失败 · ${(e as Error).message}`);
    } finally {
      setStopping(s => ({ ...s, [id]: false }));
    }
  }, [showToast, upsertDelegationLocal]);

  const handoff = useCallback(async (id: string) => {
    setHandingOff(s => ({ ...s, [id]: true }));
    try {
      const result = await api.handoffDelegationToPrimary(chatId, id);
      if (result.alreadyHandedOff) {
        showToast('该结果此前已回传主控');
        return;
      }
      showToast(result.queued ? '主控忙碌，完成后自动回传' : '已回传主控');
      if (!result.queued && dialog.current && useAppStore.getState().activeChatId === chatId) close();
    } catch (e) {
      showToast(`回传失败 · ${(e as Error).message}`);
    } finally {
      setHandingOff(s => ({ ...s, [id]: false }));
    }
  }, [chatId, close, showToast]);

  async function resetSessions() {
    if (running.length || resetting) return;
    setConfirmReset(false);
    setResetting(true);
    try {
      await api.resetDelegationSessions(chatId);
      showToast('已重置协同会话');
    } catch (e) {
      showToast(`重置失败 · ${(e as Error).message}`);
    } finally {
      setResetting(false);
    }
  }

  const tabs = [
    { id: 'chat', label: 'Agent 对话', Icon: MessageSquare, count: agents.length },
    { id: 'children', label: '子对话', Icon: GitBranch, count: remaining.length + manual.length },
    { id: 'ssh', label: '跨机命令', Icon: Terminal, count: commands.length },
  ] as const;

  return (
    <>
      <motion.div {...backdrop} {...backdropMotion}
        className="ovis-modal-backdrop fixed inset-0 z-50 flex items-center justify-center sm:p-4">
        <motion.div ref={dialog} role="dialog" aria-modal="true" aria-label="协同脉络" tabIndex={-1}
          {...dialogMotion}
          onKeyDown={e => {
            if (e.key !== 'Tab') return;
            const controls = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('button:enabled, input, textarea, a[href], summary'))
              .filter(el => el.getClientRects().length);
            const edge = e.shiftKey ? controls[0] : controls.at(-1);
            if (document.activeElement === edge || (e.shiftKey && document.activeElement === e.currentTarget)) {
              e.preventDefault();
              (e.shiftKey ? controls.at(-1) : controls[0])?.focus();
            }
          }}
          className="ovis-modal-surface flex h-dvh w-full max-w-[1100px] min-w-0 flex-col overflow-hidden outline-none sm:h-[min(90dvh,850px)] sm:rounded-2xl">
          {taskGraph ? <TaskGraphPanel chatId={chatId} onClose={() => setTaskGraph(false)} /> : <>
          <header className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-white/[0.07] px-3 py-2.5 sm:px-5 sm:py-3">
            <h2 className="flex min-w-0 flex-1 items-center gap-2 text-sm font-semibold whitespace-nowrap text-zinc-100 md:flex-none">
              <Network className="h-4 w-4 shrink-0 text-sky-400" />协同脉络
              {running.length > queued && <span className="text-[11px] font-medium text-sky-400">{running.length - queued} 运行中</span>}
              {queued > 0 && <span className="text-[11px] font-medium text-amber-400">排队 {queued}</span>}
            </h2>
            <div className="order-last flex w-full min-w-0 items-center justify-between gap-1 lg:order-none lg:w-auto">
              <div className="ovis-tonal-well inline-flex min-w-0 items-center gap-1 overflow-x-auto rounded-xl p-1">
                {tabs.map(({ id, Icon, label, count }) => (
                  <button key={id} type="button" aria-pressed={(showChildren ? 'children' : tab) === id}
                    onClick={() => {
                      setChildId(undefined);
                      setShowChildren(id === 'children');
                      setMobileIndex(false);
                      setConfirmReset(false);
                      if (id === 'children' || (id === tab && !childId)) return;
                      setTab(id);
                      applyFilter(emptyFilters);
                    }}
                    className={`inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg px-1.5 text-xs sm:px-2.5 ${
                      (showChildren ? 'children' : tab) === id ? 'ovis-active-chip font-medium' : 'text-zinc-400 hover:text-zinc-100'
                    }`}>
                    <Icon className="hidden h-3.5 w-3.5 sm:block" />{label}
                    <span className="hidden text-[11px] tabular-nums min-[400px]:inline">{count}</span>
                  </button>
                ))}
              </div>
              {!showChildren && <button type="button" aria-expanded={mobileIndex} onClick={() => setMobileIndex(v => !v)}
                className={`inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-lg px-2 text-xs md:hidden ${
                  mobileIndex || filtered ? 'ovis-active-chip' : 'ovis-pill-surface text-zinc-300'
                }`}>
                <ListFilter className="h-3.5 w-3.5" />{mobileIndex ? '返回' : '目录'}
              </button>}
            </div>
            <div className="ml-auto flex shrink-0 items-center gap-1">
              {!showChildren && <>
              {agents.length > 0 && (
                <button type="button" disabled={resetting || !!running.length} aria-label="新会话"
                  onClick={() => setConfirmReset(v => !v)}
                  title="重置本对话的所有协同会话"
                  className="ovis-ghost-pill inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-lg px-2 text-xs text-zinc-400 hover:text-zinc-100 disabled:cursor-default disabled:opacity-45">
                  <RotateCcw className="h-3.5 w-3.5" /><span className="hidden lg:inline">新会话</span>
                </button>
              )}
              <button type="button" aria-pressed={graph} aria-label="拓扑" onClick={() => setGraph(v => !v)}
                title={graph ? '隐藏节点拓扑' : '显示节点拓扑'}
                className={`inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-lg px-2 text-xs ${
                  graph ? 'ovis-active-chip' : 'ovis-ghost-pill text-zinc-300'
                }`}>
                <GitBranch className="h-3.5 w-3.5" /><span className="hidden sm:inline">拓扑</span>
              </button>
              <button type="button" aria-pressed={taskGraph} aria-label="任务依赖图" title="任务依赖图" onClick={() => setTaskGraph(true)}
                className="ovis-ghost-pill inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-lg px-2 text-xs text-zinc-300">
                <Workflow className="h-3.5 w-3.5" /><span className="hidden sm:inline">任务图</span>
              </button>
              </>}
              <button type="button" aria-label="关闭协同脉络" onClick={close}
                className="ovis-ghost-pill flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center whitespace-nowrap rounded-lg text-zinc-400 hover:text-zinc-100">
                <X className="h-4 w-4" />
              </button>
            </div>
          </header>

          {showChildren && !childId && <CodexChildList chatId={chatId} rows={remaining} manual={manual} waiting={waiting}
            codexNodeId={conv?.agent === 'codex' ? conv.nodeId : undefined}
            onOpen={conv ? openChild : undefined}
            onPrepare={primary.endsWith(':codex') ? prepareParallel : undefined}
            onOlder={page?.hasMore && !page.nativeChildIndex ? () => void useAppStore.getState().loadOlderMessages(chatId) : undefined}
            loading={page?.loading} />}
          {childId && <div className="flex shrink-0 items-center gap-3 border-b border-white/[0.07] px-3 py-2 sm:px-5">
            <button type="button" onClick={() => setChildId(undefined)}
              className="ovis-ghost-pill inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-lg px-2 text-xs text-zinc-300">
              <ArrowLeft className="h-3.5 w-3.5" />子对话列表
            </button>
            <span className="truncate text-sm text-zinc-200">{original?.prompt || original?.path || (child?.latest ? child.title : original ? 'Codex 子对话' : '新建子对话')}</span>
          </div>}
          <div className={showChildren && !childId ? 'hidden' : 'contents'}>
          {confirmReset && (
            <div className="ovis-tonal-well flex shrink-0 flex-wrap items-center justify-end gap-2 px-4 py-2 text-xs">
              <span className="mr-auto text-zinc-200">重置本对话的所有协同会话？</span>
              <button type="button" onClick={() => setConfirmReset(false)}
                className="ovis-ghost-pill h-8 shrink-0 cursor-pointer whitespace-nowrap rounded-lg px-2">取消</button>
              <button type="button" disabled={!!running.length} onClick={() => void resetSessions()}
                className="ovis-pill-surface h-8 shrink-0 cursor-pointer whitespace-nowrap rounded-lg px-2 text-red-400 disabled:opacity-45">确认重置</button>
            </div>
          )}
          {graph && !childId && <MeshTopology rows={active} names={names} nodes={nodes} waiting={waiting} nodeId={filter.nodeId}
            onPick={nodeId => applyFilter({ ...filter, nodeId })} />}
          {filtered && (
            <div className="flex shrink-0 items-center gap-2 border-b border-white/[0.07] px-3 py-1.5 text-xs text-zinc-400 sm:px-5">
              {filter.status !== 'all' && <MeshStatusLabel status={filter.status} />}
              <span className="min-w-0 flex-1 truncate">
                {filter.nodeId && (names.get(filter.nodeId) || filter.nodeId) + ' · '}
                {filter.query && '“' + filter.query + '” · '}
                {loading && !results.length ? '检索中' : counts[filter.status] + ' 条记录'}
              </span>
              <button type="button" onClick={() => applyFilter(emptyFilters)}
                className="ovis-ghost-pill flex h-7 shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-lg px-2 text-sky-400">
                <X className="h-3 w-3" />清除筛选
              </button>
            </div>
          )}

          <div className="flex min-h-0 flex-1">
            {!childId && <MeshIndex rows={results} counts={counts} names={names} waiting={waiting} filter={filter} onFilter={applyFilter} history={history}
              activeId={highlight || results[activeIndex]?.id} onJump={jump} mobileOpen={mobileIndex} />}
            <div className={`min-w-0 flex-1 flex-col md:flex ${mobileIndex ? 'hidden' : 'flex'}`}>
              <div className="relative flex min-h-0 flex-1 flex-col">
                <div ref={container} onScroll={onScroll} role="region" aria-label="协同记录" style={{ overflowAnchor: 'none' }}
                  className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-4 caret-auto select-text sm:px-5 sm:py-5">
                  {(history.more || failed) && <MeshPageButton history={history} />}
                  {report && !history.more && <div className="mx-auto mb-5 max-w-3xl space-y-3 border-b border-zinc-500/15 pb-5 text-sm leading-6 whitespace-pre-wrap text-zinc-300 [overflow-wrap:anywhere]">
                    {report.prompt && <p className="ovis-user-bubble ml-auto w-fit max-w-[95%] rounded-2xl px-4 py-3">{report.prompt}</p>}
                    <p className="text-xs text-zinc-500">Codex · 原始记录</p>
                    <p>{report.result || '暂无回传内容'}</p>
                  </div>}
                  <div ref={list} className="mx-auto flow-root max-w-3xl">
                    {items.map(({ row: d, gap }) => {
                      const fromName = names.get(d.fromNodeId) || d.fromNodeId;
                      const toName = names.get(d.toNodeId) || d.toNodeId;
                      const isUser = d.fromNodeId === '__user__';
                      return (
                        <div key={d.id} data-row={d.id} className={tab === 'chat' ? 'flow-root pb-6' : 'flow-root pb-2.5'}
                          style={{ marginTop: gap }}>
                          {tab === 'chat' ? (
                            <AgentExchangeBlock delegation={d} fromName={fromName} toName={toName} fromIsUser={isUser}
                              fromIsPrimary={!isUser && d.fromNodeId + ':' + d.fromAgent === primary}
                              toIsPrimary={!d.childId && d.toNodeId + ':' + d.toAgent === primary}
                              highlighted={highlight === d.id} stopping={!!stopping[d.id]} handingOff={!!handingOff[d.id]}
                              onStop={stop} onHandoff={handoff} onOpenArtifact={setPreview}
                              onReply={!childId && names.has(d.toNodeId) ? reply : undefined} />
                          ) : (
                            <div className={highlight === d.id ? 'ovis-turn-flash rounded-xl' : ''}>
                              <SshCommandRow delegation={d} fromName={fromName} toName={toName}
                                expanded={expanded.has(d.id)} onToggle={toggleCommand} />
                            </div>
                          )}
                        </div>
                      );
                    })}
                    <div aria-hidden style={{ height: trailing }} />
                  </div>
                  {!results.length && !failed && !report && (
                    <div className="flex h-full flex-col items-center justify-center gap-3 text-xs text-zinc-500">
                      {loading ? <Loader2 className="h-5 w-5 animate-spin" /> : filtered ? <ListFilter className="h-6 w-6" /> : tab === 'chat' ? <MessageSquare className="h-6 w-6" /> : <Terminal className="h-6 w-6" />}
                      {loading ? '正在加载' : filtered ? '没有匹配的记录' : childId ? '尚无消息' : tab === 'chat' ? '暂无 Agent 对话' : '暂无跨机命令'}
                    </div>
                  )}
                </div>
                {anchor && (
                  <button type="button" onClick={() => { scrollTo(null); setHighlight(undefined); }}
                    className="ovis-pop-panel absolute right-4 bottom-3 inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-xs text-zinc-200">
                    <ArrowDown className="h-3.5 w-3.5" />回到最新
                  </button>
                )}
              </div>
              {tab === 'chat' && target && (!showChildren || childId) && (
                <MeshComposer chatId={chatId} targets={targets} target={target} busy={busy} draft={draft}
                  edit={edit} input={input} onSend={() => applyFilter(emptyFilters)} />
              )}
            </div>
          </div>
          </div>
          </>}
        </motion.div>
      </motion.div>
      <ArtifactPreviewModal artifact={preview} onClose={() => setPreview(null)} />
    </>
  );
}
