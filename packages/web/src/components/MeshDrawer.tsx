import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowRight,
  ArrowUp,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  CornerUpLeft,
  GitBranch,
  Hourglass,
  Loader2,
  MessageSquare,
  Network,
  RotateCcw,
  Square,
  Terminal,
  User,
  Wrench,
  X,
  XCircle,
} from 'lucide-react';
import type { AgentType, DelegationRecord, NodeRecord } from '@agenthub/shared';
import { api } from '../api';
import { useAppStore } from '../store';
import { copyToClipboard } from '../lib/clipboard';
import { AgentIcon } from './AgentIcon';
import { MarkdownView } from './MarkdownView';
import { ArtifactPreviewModal, type PreviewArtifact } from './ArtifactPreviewModal';
import { Badge, useBackdropClose, useEscapeKey } from './ui/primitives';

export function isSshCommandDelegation(d: DelegationRecord): boolean {
  return d.prompt.startsWith('[SSH] ');
}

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
  if (status === 'running') return <>运行中 {Math.max(0, Math.floor((nowMs - startedAt) / 1000))}s</>;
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
  onCopyResult,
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
  onCopyResult: (text: string) => void;
  onOpenArtifact: (art: PreviewArtifact) => void;
}) {
  const waiting = useAppStore(s => d.status === 'running' && s.waitingPeers[d.id]);
  const isLongPrompt = d.prompt.length > 320 || d.prompt.split('\n').length > 7;
  const [promptExpanded, setPromptExpanded] = useState(false);
  const [stepsToggled, setStepsToggled] = useState<boolean | null>(null);
  const [copied, setCopied] = useState(false);
  const stepsOpen = stepsToggled !== null ? stepsToggled : d.status === 'running';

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

  const handleCopy = () => {
    if (!d.resultText) return;
    onCopyResult(d.resultText);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div
      className={`space-y-4 rounded-2xl transition-colors ${
        highlighted ? 'ovis-turn-flash p-2.5 -mx-2.5' : ''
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

        </div>

        <div
          className={`max-w-[84%] rounded-2xl px-4 py-3 text-[13px] leading-relaxed text-zinc-100 ${
            fromIsPrimary || fromIsUser
              ? 'ovis-user-bubble rounded-tr-md'
              : 'ovis-tonal-well rounded-tl-md'
          }`}
        >
          <div
            className={`whitespace-pre-wrap break-words ${
              isLongPrompt && !promptExpanded ? 'line-clamp-6' : ''
            }`}
          >
            {d.prompt}
          </div>
          {isLongPrompt && (
            <button
              type="button"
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
          className={`flex max-w-[88%] flex-wrap items-center gap-2 px-1 text-[11.5px] ${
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
            {waiting ? (
              <Hourglass className="h-3 w-3 shrink-0 text-amber-400" />
            ) : d.status === 'running' ? (
              <Loader2 className="h-3 w-3 shrink-0 animate-spin text-sky-400" />
            ) : d.status === 'done' ? (
              <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-400" />
            ) : (
              <XCircle className="h-3 w-3 shrink-0 text-red-400" />
            )}
            <span className="font-mono-code shrink-0 text-zinc-500 tabular-nums">
              {waiting ? '排队中' : <RunningElapsed startedAt={d.startedAt} durationMs={d.durationMs} status={d.status} />}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1">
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
            {d.resultText && d.status !== 'running' && (
              <button
                type="button"
                onClick={handleCopy}
                aria-label="复制回复"
                title={copied ? '已复制' : '复制回复'}
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg text-zinc-500 transition-colors hover:bg-white/[0.07] hover:text-zinc-200 cursor-pointer"
              >
                {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
              </button>
            )}
          </div>
        </div>

        {/* Collapsible Remote Execution Steps */}
        {visibleSteps.length > 0 && (
          <div className={`w-full max-w-[88%] space-y-1.5 flex flex-col ${toIsPrimary ? 'items-end' : 'items-start'}`}>
            <button
              type="button"
              onClick={() => setStepsToggled(!stepsOpen)}
              className={`inline-flex max-w-full items-center gap-1.5 rounded-xl px-2.5 py-1 text-[11.5px] transition-colors cursor-pointer ${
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

            {stepsOpen && (
              <div className="ovis-tonal-well w-full max-h-52 space-y-1.5 overflow-y-auto rounded-xl p-3 text-[11.5px] text-left">
                {(d.status === 'running' ? visibleSteps.slice(-12) : visibleSteps).map((st) => {
                  const offsetSec = Math.max(0, (st.ts - d.startedAt) / 1000).toFixed(1);
                  return (
                    <div key={st.id} className="space-y-0.5">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-1.5">
                          {d.status === 'running' && st.status === 'running' ? (
                            <Loader2 className="h-3 w-3 shrink-0 animate-spin text-sky-400" />
                          ) : st.status === 'error' || (d.status === 'error' && st.status === 'running') ? (
                            <XCircle className="h-3 w-3 shrink-0 text-red-400" />
                          ) : (
                            <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-400" />
                          )}
                          <span className="truncate font-medium text-zinc-200">{st.title}</span>
                        </div>
                        <span className="font-mono-code shrink-0 text-zinc-500 tabular-nums">+{offsetSec}s</span>
                      </div>
                      {st.detail && (
                        <div className="font-mono-code ml-4.5 truncate text-zinc-400">
                          {st.detail.replace(/\s+/g, ' ').slice(0, 160)}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Agent Reply Bubble */}
        <div
          className={`w-full max-w-[88%] rounded-2xl px-4 py-3 text-[13px] ${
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
            <div className={`${d.resultText ? 'mt-2' : ''} rounded-xl bg-red-500/10 px-3 py-2 text-xs text-red-300 break-words`}>
              {d.error}
            </div>
          )}
        </div>
      </div>
    </div>
  );
});

const SshCommandRow = memo(function SshCommandRow({
  delegation: d,
  fromName,
  toName,
  onCopy,
}: {
  delegation: DelegationRecord;
  fromName: string;
  toName: string;
  onCopy: (text: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);
  const cleanCmd = d.prompt.replace(/^\[SSH\]\s*/, '');
  const singleLine = cleanCmd.replace(/\s+/g, ' ');

  return (
    <div className="ovis-tonal-well rounded-xl transition-colors hover:bg-white/[0.04]">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-xs cursor-pointer"
      >
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-white/[0.04]">
          {d.status === 'running' ? (
            <Loader2 className="h-3 w-3 animate-spin text-sky-400" />
          ) : d.status === 'done' ? (
            <CheckCircle2 className="h-3 w-3 text-emerald-400" />
          ) : (
            <XCircle className="h-3 w-3 text-red-400" />
          )}
        </span>

        <span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-zinc-300">
          <span className="max-w-[92px] truncate font-medium">{fromName}</span>
          <ArrowRight className="h-2.5 w-2.5 text-zinc-500" />
          <span className="max-w-[92px] truncate font-medium text-sky-400">{toName}</span>
        </span>

        <span className="font-mono-code min-w-0 flex-1 truncate text-[11.5px] text-zinc-400">
          {singleLine}
        </span>

        <div className="flex shrink-0 items-center gap-2 text-[11px] text-zinc-500">
          <span className="font-mono-code tabular-nums">
            <RunningElapsed startedAt={d.startedAt} durationMs={d.durationMs} status={d.status} />
          </span>
          {expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
        </div>
      </button>

      {expanded && (
        <div className="space-y-2 border-t border-white/[0.06] px-3 py-2.5">
          <div>
            <div className="mb-1 flex items-center justify-between text-[11px] text-zinc-500">
              <span>SSH 命令</span>
              <button
                type="button"
                onClick={() => {
                  onCopy(cleanCmd);
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1400);
                }}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-100 cursor-pointer"
              >
                {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                <span>{copied ? '已复制' : '复制命令'}</span>
              </button>
            </div>
            <pre className="font-mono-code max-h-36 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-[#0b0b0f] p-2.5 text-[11.5px] leading-relaxed text-zinc-300">
              {cleanCmd}
            </pre>
          </div>
          {d.resultText && (
            <div>
              <div className="mb-1 text-[11px] text-zinc-500">输出</div>
              <pre className="font-mono-code max-h-52 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-[#0b0b0f] p-2.5 text-[11.5px] leading-relaxed text-zinc-300">
                {d.resultText}
              </pre>
            </div>
          )}
          {d.error && (
            <div className="rounded-lg bg-red-500/10 px-2.5 py-2 text-xs text-red-300 break-words">
              {d.error}
            </div>
          )}
        </div>
      )}
    </div>
  );
});

export function MeshDrawer() {
  const {
    theme,
    nodes,
    conversations,
    activeChatId,
    delegations,
    selectedDelegationId,
    setSelectedDelegationId,
    meshDrawerOpen,
    setMeshDrawerOpen,
    upsertDelegationLocal,
    showToast,
  } = useAppStore();

  const [stoppingIds, setStoppingIds] = useState<Record<string, boolean>>({});
  const [handoffIds, setHandoffIds] = useState<Record<string, boolean>>({});
  const [resettingSessions, setResettingSessions] = useState(false);
  const [autoNotifyPrimary, setAutoNotifyPrimary] = useState(true);
  const [previewArtifact, setPreviewArtifact] = useState<PreviewArtifact | null>(null);
  const [showGraph, setShowGraph] = useState(false);
  const [activeTab, setActiveTab] = useState<'chat' | 'ssh'>('chat');
  const [filterNodeId, setFilterNodeId] = useState<string | null>(null);
  const [selectedTargetKey, setSelectedTargetKey] = useState<string>('');
  const [followUpText, setFollowUpText] = useState('');
  const [sendingFollowUp, setSendingFollowUp] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const followUpInputRef = useRef<HTMLTextAreaElement | null>(null);
  const exchangeRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const stickBottomRef = useRef(true);
  const wasOpenRef = useRef(false);
  const backdropClose = useBackdropClose(() => setMeshDrawerOpen(false));

  const activeConv = useMemo(
    () => conversations.find((c) => c.id === activeChatId) || null,
    [conversations, activeChatId],
  );

  const nodeNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const n of nodes) map.set(n.id, n.name);
    return map;
  }, [nodes]);

  const chatDelegations = useMemo(() => {
    if (!activeChatId) return [];
    return delegations
      .filter((d) => d.conversationId === activeChatId)
      .slice()
      .sort((a, b) => a.startedAt - b.startedAt);
  }, [delegations, activeChatId]);

  const agentDelegations = useMemo(
    () => chatDelegations.filter((d) => !isSshCommandDelegation(d)),
    [chatDelegations],
  );

  const sshDelegations = useMemo(
    () => chatDelegations.filter((d) => isSshCommandDelegation(d)),
    [chatDelegations],
  );

  // Anchor RIGHT side strictly to the conversation's primary Agent so sides NEVER flip!
  const primaryKey = useMemo(() => {
    if (activeConv) return `${activeConv.nodeId}:${activeConv.agent}`;
    if (agentDelegations[0]) return `${agentDelegations[0].fromNodeId}:${agentDelegations[0].fromAgent}`;
    return '';
  }, [activeConv, agentDelegations]);

  const shouldShow = meshDrawerOpen && chatDelegations.length > 0;
  const waitingPeers = useAppStore(s => s.waitingPeers);
  const queuedCount = chatDelegations.filter(d => d.status === 'running' && waitingPeers[d.id]).length;
  const runningCount = chatDelegations.filter((d) => d.status === 'running').length;

  useEscapeKey(shouldShow && !previewArtifact, () => setMeshDrawerOpen(false));

  // Auto-select tab ONLY when opening the modal or switching conversations (never override user tab on SSE ticks!)
  useEffect(() => {
    const justOpened = shouldShow && !wasOpenRef.current;
    wasOpenRef.current = shouldShow;
    if (!shouldShow || !justOpened) return;
    if (selectedDelegationId) {
      const target = chatDelegations.find((d) => d.id === selectedDelegationId);
      if (target) {
        setActiveTab(isSshCommandDelegation(target) ? 'ssh' : 'chat');
        return;
      }
    }
    setActiveTab(agentDelegations.length > 0 ? 'chat' : 'ssh');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shouldShow, activeChatId]);

  useEffect(() => {
    setFilterNodeId(null);
    stickBottomRef.current = true;
  }, [activeChatId]);

  useEffect(() => {
    if (meshDrawerOpen && chatDelegations.length === 0) {
      setMeshDrawerOpen(false);
    }
  }, [meshDrawerOpen, chatDelegations.length, setMeshDrawerOpen]);

  const activeList = activeTab === 'chat' ? agentDelegations : sshDelegations;

  const participantNodes = useMemo(() => {
    const ids = new Set<string>();
    for (const d of activeList) {
      if (d.fromNodeId && d.fromNodeId !== '__user__') ids.add(d.fromNodeId);
      if (d.toNodeId && d.toNodeId !== '__user__') ids.add(d.toNodeId);
    }
    return Array.from(ids).map((id) => ({
      id,
      name: nodeNameMap.get(id) || id,
    }));
  }, [activeList, nodeNameMap]);

  // Peer targets available for direct follow-up (most recently active peer first)
  const peerTargets = useMemo(() => {
    const out: { key: string; nodeId: string; nodeName: string; agent: AgentType }[] = [];
    const seen = new Set<string>();
    const addTarget = (nodeId: string, agent: AgentType) => {
      if (!nodeId || nodeId === '__user__') return;
      const key = `${nodeId}:${agent}`;
      if (seen.has(key)) return;
      const n = nodes.find((x) => x.id === nodeId);
      if (!n) return;
      seen.add(key);
      out.push({ key, nodeId, nodeName: n.name, agent });
    };
    for (let i = agentDelegations.length - 1; i >= 0; i--) {
      const d = agentDelegations[i];
      if (`${d.toNodeId}:${d.toAgent}` !== primaryKey) {
        addTarget(d.toNodeId, d.toAgent);
      }
      if (d.fromNodeId !== '__user__' && `${d.fromNodeId}:${d.fromAgent}` !== primaryKey) {
        addTarget(d.fromNodeId, d.fromAgent);
      }
    }
    if (out.length === 0) {
      for (let i = chatDelegations.length - 1; i >= 0; i--) {
        const d = chatDelegations[i];
        if (`${d.toNodeId}:${d.toAgent}` !== primaryKey) {
          addTarget(d.toNodeId, d.toAgent);
        }
      }
    }
    if (out.length === 0) {
      for (const n of nodes) {
        const ag = (n.agents[0] as AgentType | undefined) || 'agy';
        if (`${n.id}:${ag}` !== primaryKey) addTarget(n.id, ag);
      }
    }
    return out;
  }, [agentDelegations, chatDelegations, nodes, primaryKey]);

  const activeTarget = useMemo(() => {
    if (filterNodeId) {
      const byFilter = peerTargets.find((p) => p.nodeId === filterNodeId);
      if (byFilter) return byFilter;
    }
    const picked = peerTargets.find((p) => p.key === selectedTargetKey);
    return picked || peerTargets[0] || null;
  }, [peerTargets, selectedTargetKey, filterNodeId]);

  const targetIsRunning = useMemo(() => {
    if (!activeTarget) return false;
    return agentDelegations.some(
      (d) =>
        d.status === 'running' &&
        d.toNodeId === activeTarget.nodeId &&
        d.toAgent === activeTarget.agent,
    );
  }, [agentDelegations, activeTarget]);

  const filteredList = useMemo(() => {
    if (!filterNodeId) return activeList;
    return activeList.filter((d) => d.fromNodeId === filterNodeId || d.toNodeId === filterNodeId);
  }, [activeList, filterNodeId]);

  // Keep latest message visible or jump to selected delegation
  const lastItem = filteredList[filteredList.length - 1];
  useEffect(() => {
    if (!shouldShow) return;
    const raf = requestAnimationFrame(() => {
      if (selectedDelegationId) {
        const el = exchangeRefs.current.get(selectedDelegationId);
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          return;
        }
      }
      const sc = scrollRef.current;
      if (sc && stickBottomRef.current) {
        sc.scrollTop = sc.scrollHeight;
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [
    shouldShow,
    activeTab,
    selectedDelegationId,
    filteredList.length,
    lastItem?.resultText?.length,
    lastItem?.steps?.length,
    lastItem?.status,
  ]);

  const handleStop = async (id: string) => {
    setStoppingIds((s) => ({ ...s, [id]: true }));
    try {
      const { delegation } = await api.stopDelegation(id);
      upsertDelegationLocal(delegation);
      showToast(waitingPeers[id] ? '已取消排队' : '已发送停止信号');
    } catch (e) {
      showToast(`停止失败: ${(e as Error).message}`);
    } finally {
      setStoppingIds((s) => {
        const next = { ...s };
        delete next[id];
        return next;
      });
    }
  };

  const handleResetPeerSessions = async () => {
    if (!activeChatId || resettingSessions) return;
    setResettingSessions(true);
    try {
      await api.resetDelegationSessions(activeChatId);
      showToast('已重置协同智能体会话，下次 @ 将开启全新上下文');
    } catch (e) {
      showToast(`重置失败: ${(e as Error).message}`);
    } finally {
      setResettingSessions(false);
    }
  };

  const handleSendFollowUp = async () => {
    const clean = followUpText.trim();
    if (!clean || !activeChatId || !activeTarget || sendingFollowUp) return;
    setSendingFollowUp(true);
    setFollowUpText('');
    if (followUpInputRef.current) followUpInputRef.current.style.height = 'auto';
    stickBottomRef.current = true;
    setSelectedDelegationId(null);
    setActiveTab('chat');
    setSelectedTargetKey(activeTarget.key);
    try {
      const { delegation } = await api.sendDelegationMessage(activeChatId, {
        targetNodeId: activeTarget.nodeId,
        targetAgent: activeTarget.agent,
        prompt: clean,
        notifyPrimary: autoNotifyPrimary,
      });
      upsertDelegationLocal(delegation);
      requestAnimationFrame(() => {
        const sc = scrollRef.current;
        if (sc) sc.scrollTop = sc.scrollHeight;
      });
    } catch (e) {
      setFollowUpText(clean);
      showToast(`发送失败: ${(e as Error).message}`);
    } finally {
      setSendingFollowUp(false);
    }
  };

  const handleHandoffToPrimary = async (delegationId: string) => {
    if (!activeChatId || handoffIds[delegationId]) return;
    setHandoffIds((s) => ({ ...s, [delegationId]: true }));
    try {
      const res = await api.handoffDelegationToPrimary(activeChatId, delegationId);
      showToast(
        res.queued
          ? '主控 Agent 正忙，将在当前回复完成后自动回传结果'
          : '已将协同结果回传给主控 Agent 查看',
      );
      if (!res.queued) setMeshDrawerOpen(false);
    } catch (e) {
      showToast(`回传失败: ${(e as Error).message}`);
    } finally {
      setHandoffIds((s) => {
        const next = { ...s };
        delete next[delegationId];
        return next;
      });
    }
  };

  const handleCopyText = (text: string) => {
    void copyToClipboard(text).then((ok) =>
      showToast(ok ? '已复制到剪贴板' : '复制失败，请手动选中复制'),
    );
  };

  // Optional topology graph data
  const graphNodes = useMemo<NodeRecord[]>(() => {
    const ids = new Set<string>();
    for (const d of chatDelegations) {
      if (d.fromNodeId !== '__user__') ids.add(d.fromNodeId);
      if (d.toNodeId !== '__user__') ids.add(d.toNodeId);
    }
    const subset = nodes.filter((n) => ids.has(n.id));
    return subset.length > 0 ? subset : nodes;
  }, [nodes, chatDelegations]);

  const miniPositions = useMemo(() => {
    const map = new Map<string, { x: number; y: number }>();
    const count = graphNodes.length;
    if (count === 0) return map;
    if (count === 1) {
      map.set(graphNodes[0].id, { x: 260, y: 58 });
      return map;
    }
    if (count === 2) {
      map.set(graphNodes[0].id, { x: 140, y: 58 });
      map.set(graphNodes[1].id, { x: 380, y: 58 });
      return map;
    }
    const cx = 260;
    const cy = 58;
    const rx = 175;
    const ry = 34;
    graphNodes.forEach((n, i) => {
      const angle = (i / count) * Math.PI * 2 - Math.PI / 2;
      map.set(n.id, {
        x: Math.round(cx + rx * Math.cos(angle)),
        y: Math.round(cy + ry * Math.sin(angle)),
      });
    });
    return map;
  }, [graphNodes]);

  const edges = useMemo(() => {
    const edgeMap = new Map<string, { from: string; to: string; running: boolean }>();
    for (const d of chatDelegations) {
      if (waitingPeers[d.id]) continue;
      if (d.fromNodeId === '__user__' || d.toNodeId === '__user__' || d.fromNodeId === d.toNodeId) continue;
      const key = `${d.fromNodeId}->${d.toNodeId}`;
      const existing = edgeMap.get(key);
      if (!existing) edgeMap.set(key, { from: d.fromNodeId, to: d.toNodeId, running: d.status === 'running' });
      else if (d.status === 'running') existing.running = true;
    }
    return Array.from(edgeMap.values());
  }, [chatDelegations, waitingPeers]);

  const activeNodeIds = useMemo(() => {
    const set = new Set<string>();
    for (const d of chatDelegations) {
      if (d.status === 'running' && !waitingPeers[d.id]) {
        set.add(d.fromNodeId);
        set.add(d.toNodeId);
      }
    }
    return set;
  }, [chatDelegations, waitingPeers]);

  return (
    <>
      <AnimatePresence>
        {shouldShow && (
          <motion.div
            key="mesh-modal-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.13, ease: [0.2, 0.9, 0.2, 1] }}
            {...backdropClose}
            className="ovis-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6"
          >
            <motion.div
              key="mesh-modal-panel"
              role="dialog"
              aria-modal="true"
              aria-label="协同脉络"
              initial={{ opacity: 0, scale: 0.97, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.98, y: 6 }}
              transition={{ duration: 0.14, ease: [0.2, 0.9, 0.2, 1] }}
              onClick={(e) => e.stopPropagation()}
              className="ovis-modal-surface flex h-[min(86vh,780px)] w-full max-w-4xl flex-col overflow-hidden rounded-2xl"
            >
              {/* Modal Header */}
              <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-white/[0.07] px-4 py-3 sm:px-5">
                <div className="flex min-w-0 flex-wrap items-center gap-2.5">
                  <div className="flex items-center gap-2">
                    <Network className="h-4 w-4 shrink-0 text-sky-400" />
                    <span className="text-[14px] font-semibold tracking-tight text-zinc-100">
                      协同脉络
                    </span>
                    {runningCount > 0 && (
                      <Badge tone="accent" className="font-mono-code text-[11px] shrink-0">
                        {runningCount > queuedCount && `${runningCount - queuedCount} 运行中`}
                        {queuedCount > 0 && ` 排队 ${queuedCount}`}
                      </Badge>
                    )}
                  </div>

                  {/* Clean 2-tab Switcher: Agent Dialogue vs Raw Cross-Device SSH Commands */}
                  <div className="ovis-tonal-well inline-flex items-center gap-1 rounded-xl p-1">
                    <button
                      type="button"
                      onClick={() => {
                        setActiveTab('chat');
                        setFilterNodeId(null);
                      }}
                      className={`inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11.5px] transition-colors cursor-pointer ${
                        activeTab === 'chat'
                          ? 'ovis-active-chip font-medium'
                          : 'text-zinc-400 hover:text-zinc-100'
                      }`}
                    >
                      <MessageSquare className="h-3 w-3" />
                      <span>Agent 对话</span>
                      <span className="font-mono-code text-[11px] opacity-75 tabular-nums">
                        {agentDelegations.length}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setActiveTab('ssh');
                        setFilterNodeId(null);
                      }}
                      className={`inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11.5px] transition-colors cursor-pointer ${
                        activeTab === 'ssh'
                          ? 'ovis-active-chip font-medium'
                          : 'text-zinc-400 hover:text-zinc-100'
                      }`}
                    >
                      <Terminal className="h-3 w-3" />
                      <span>跨机命令</span>
                      <span className="font-mono-code text-[11px] opacity-75 tabular-nums">
                        {sshDelegations.length}
                      </span>
                    </button>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  {agentDelegations.length > 0 && (
                    <button
                      type="button"
                      disabled={resettingSessions || runningCount > 0}
                      onClick={() => void handleResetPeerSessions()}
                      title="默认同对话自动续聊保留上下文；点击后下次 @ 协同智能体将开启全新会话"
                      className="ovis-pill-surface inline-flex h-7 shrink-0 whitespace-nowrap items-center gap-1 rounded-lg px-2.5 text-[11.5px] text-zinc-400 transition-colors hover:text-zinc-100 disabled:opacity-45 cursor-pointer"
                    >
                      <RotateCcw className="h-3 w-3" />
                      <span>新会话</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowGraph((v) => !v)}
                    title={showGraph ? '隐藏节点拓扑' : '显示节点拓扑'}
                    className={`inline-flex h-7 shrink-0 whitespace-nowrap items-center gap-1 rounded-lg px-2.5 text-[11.5px] transition-colors cursor-pointer ${
                      showGraph
                        ? 'ovis-active-chip font-medium'
                        : 'ovis-pill-surface text-zinc-400 hover:text-zinc-100'
                    }`}
                  >
                    <GitBranch className="h-3 w-3" />
                    <span>拓扑</span>
                  </button>
                  <button
                    type="button"
                    aria-label="关闭协同脉络"
                    onClick={() => setMeshDrawerOpen(false)}
                    className="ovis-pill-surface flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-zinc-400 transition-colors hover:text-zinc-100 cursor-pointer"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>

              {/* Optional Collapsible Compact Topology Graph */}
              {showGraph && (
                <div className="dot-canvas relative h-[122px] shrink-0 border-b border-white/[0.06] overflow-hidden">
                  <svg viewBox="0 0 520 116" className="pointer-events-none absolute inset-0 h-full w-full">
                    <defs>
                      <linearGradient id="mesh-modal-beam" x1="0%" y1="0%" x2="100%" y2="0%">
                        <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.25" />
                        <stop offset="50%" stopColor="#38bdf8" stopOpacity="0.95" />
                        <stop offset="100%" stopColor="#38bdf8" stopOpacity="0.25" />
                      </linearGradient>
                    </defs>
                    {graphNodes.map((a, i) =>
                      graphNodes.slice(i + 1).map((b) => {
                        const pa = miniPositions.get(a.id);
                        const pb = miniPositions.get(b.id);
                        if (!pa || !pb) return null;
                        return (
                          <line
                            key={`mb-${a.id}-${b.id}`}
                            x1={pa.x}
                            y1={pa.y}
                            x2={pb.x}
                            y2={pb.y}
                            stroke={theme === 'light' ? 'rgba(15,23,42,0.12)' : 'rgba(255,255,255,0.08)'}
                            strokeWidth="1"
                            strokeDasharray="3 5"
                          />
                        );
                      }),
                    )}
                    {edges.map((e, idx) => {
                      const p1 = miniPositions.get(e.from);
                      const p2 = miniPositions.get(e.to);
                      if (!p1 || !p2) return null;
                      const mx = (p1.x + p2.x) / 2;
                      const my = (p1.y + p2.y) / 2 - (idx % 2 === 0 ? 22 : -22);
                      const d = `M ${p1.x} ${p1.y} Q ${mx} ${my} ${p2.x} ${p2.y}`;
                      return (
                        <g key={`${e.from}-${e.to}`}>
                          <path
                            d={d}
                            fill="none"
                            stroke={
                              e.running
                                ? 'url(#mesh-modal-beam)'
                                : theme === 'light'
                                  ? 'rgba(15,23,42,0.32)'
                                  : 'rgba(255,255,255,0.26)'
                            }
                            strokeWidth={e.running ? 2 : 1.35}
                          />
                          {e.running && (
                            <circle r="3.2" fill="#38bdf8">
                              <animateMotion dur="1.6s" repeatCount="indefinite" path={d} />
                            </circle>
                          )}
                        </g>
                      );
                    })}
                  </svg>

                  {graphNodes.map((n) => {
                    const pos = miniPositions.get(n.id);
                    if (!pos) return null;
                    const isAct = activeNodeIds.has(n.id);
                    const isFiltered = filterNodeId === n.id;
                    return (
                      <button
                        key={n.id}
                        type="button"
                        onClick={() => setFilterNodeId((cur) => (cur === n.id ? null : n.id))}
                        style={{ left: `${(pos.x / 520) * 100}%`, top: `${(pos.y / 116) * 100}%` }}
                        className={`absolute -translate-x-1/2 -translate-y-1/2 rounded-xl px-3 py-1 text-[11.5px] transition-colors cursor-pointer ${
                          isFiltered
                            ? 'ovis-active-chip font-medium'
                            : isAct
                              ? 'bg-sky-400/15 text-sky-300 font-medium'
                              : 'ovis-pill-surface text-zinc-300 hover:text-zinc-100'
                        }`}
                      >
                        <span className="flex items-center gap-1.5 whitespace-nowrap">
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${
                              isAct ? 'bg-sky-400 animate-pulse' : n.status === 'online' ? 'bg-emerald-400' : 'bg-zinc-500'
                            }`}
                          />
                          <span className="max-w-[128px] truncate">{n.name}</span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Participant Filter Strip (only when 3+ devices participate) */}
              {participantNodes.length > 2 && (
                <div className="flex shrink-0 items-center gap-1.5 overflow-x-auto border-b border-white/[0.06] px-5 py-2">
                  <button
                    type="button"
                    onClick={() => setFilterNodeId(null)}
                    className={`shrink-0 whitespace-nowrap rounded-lg px-2.5 py-1 text-[11px] transition-colors cursor-pointer ${
                      filterNodeId === null
                        ? 'ovis-active-chip font-medium'
                        : 'ovis-pill-surface text-zinc-400 hover:text-zinc-100'
                    }`}
                  >
                    全部 ({activeList.length})
                  </button>
                  {participantNodes.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => setFilterNodeId((cur) => (cur === p.id ? null : p.id))}
                      className={`shrink-0 whitespace-nowrap rounded-lg px-2.5 py-1 text-[11px] transition-colors cursor-pointer ${
                        filterNodeId === p.id
                          ? 'ovis-active-chip font-medium'
                          : 'ovis-pill-surface text-zinc-400 hover:text-zinc-100'
                      }`}
                    >
                      {p.name}
                    </button>
                  ))}
                </div>
              )}

              {/* Main Scrollable Content */}
              <div
                ref={scrollRef}
                onScroll={(e) => {
                  const el = e.currentTarget;
                  stickBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 100;
                  if (selectedDelegationId) setSelectedDelegationId(null);
                }}
                className="flex-1 overflow-y-auto px-4 py-5 sm:px-6 select-text caret-auto"
              >
                {activeTab === 'chat' ? (
                  filteredList.length === 0 ? (
                    <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-xs text-zinc-500">
                      <MessageSquare className="h-6 w-6 opacity-40" />
                      <div>暂无 Agent 间对话记录</div>
                      {sshDelegations.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setActiveTab('ssh')}
                          className="ovis-pill-surface mt-1 rounded-lg px-3 py-1.5 text-xs text-sky-400 hover:text-sky-300 cursor-pointer"
                        >
                          查看 {sshDelegations.length} 条跨机 SSH 命令
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="mx-auto max-w-3xl space-y-7">
                      {filteredList.map((d) => {
                        const fromIsUser = d.fromNodeId === '__user__';
                        const fromIsPrimary = !fromIsUser && `${d.fromNodeId}:${d.fromAgent}` === primaryKey;
                        const toIsPrimary = `${d.toNodeId}:${d.toAgent}` === primaryKey;
                        return (
                          <div
                            key={d.id}
                            ref={(node) => {
                              if (node) exchangeRefs.current.set(d.id, node);
                              else exchangeRefs.current.delete(d.id);
                            }}
                          >
                            <AgentExchangeBlock
                              delegation={d}
                              fromName={fromIsUser ? '你' : nodeNameMap.get(d.fromNodeId) || d.fromNodeId}
                              toName={nodeNameMap.get(d.toNodeId) || d.toNodeId}
                              fromIsUser={fromIsUser}
                              fromIsPrimary={fromIsPrimary}
                              toIsPrimary={toIsPrimary}
                              highlighted={selectedDelegationId === d.id}
                              stopping={Boolean(stoppingIds[d.id])}
                              handingOff={Boolean(handoffIds[d.id])}
                              onStop={(id) => void handleStop(id)}
                              onHandoff={(id) => void handleHandoffToPrimary(id)}
                              onCopyResult={handleCopyText}
                              onOpenArtifact={setPreviewArtifact}
                            />
                          </div>
                        );
                      })}
                    </div>
                  )
                ) : filteredList.length === 0 ? (
                  <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-xs text-zinc-500">
                    <Terminal className="h-6 w-6 opacity-40" />
                    <div>暂无跨机 SSH 命令记录</div>
                  </div>
                ) : (
                  <div className="mx-auto max-w-3xl space-y-2">
                    {filteredList.map((d) => (
                      <div
                        key={d.id}
                        ref={(node) => {
                          if (node) exchangeRefs.current.set(d.id, node);
                          else exchangeRefs.current.delete(d.id);
                        }}
                      >
                        <SshCommandRow
                          delegation={d}
                          fromName={nodeNameMap.get(d.fromNodeId) || d.fromNodeId}
                          toName={nodeNameMap.get(d.toNodeId) || d.toNodeId}
                          onCopy={handleCopyText}
                        />
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Direct Peer Agent Follow-Up Composer (Agent Dialogue tab) */}
              {activeTab === 'chat' && activeTarget && (
                <div className="shrink-0 border-t border-white/[0.07] px-4 py-3 sm:px-6">
                  <div className="mx-auto max-w-3xl space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                        <span className="shrink-0 text-[11px] text-zinc-500">发送给</span>
                        {peerTargets.map((p) => {
                          const selected = activeTarget.key === p.key;
                          return (
                            <button
                              key={p.key}
                              type="button"
                              onClick={() => setSelectedTargetKey(p.key)}
                              className={`inline-flex max-w-[200px] shrink-0 items-center gap-1.5 rounded-lg px-2 py-1 text-[11.5px] transition-colors cursor-pointer ${
                                selected
                                  ? 'ovis-active-chip font-medium'
                                  : 'ovis-pill-surface text-zinc-400 hover:text-zinc-100'
                              }`}
                            >
                              <AgentIcon agent={p.agent} className="h-3 w-3 shrink-0" />
                              <span className="truncate">{p.nodeName}</span>
                              <span className="font-mono-code shrink-0 text-[11px] opacity-75">
                                {p.agent}
                              </span>
                            </button>
                          );
                        })}
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        {targetIsRunning && (
                          <span className="inline-flex shrink-0 items-center gap-1.5 text-[11px] text-sky-400">
                            <Loader2 className="h-3 w-3 animate-spin" />
                            <span>发送后自动顺延</span>
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => setAutoNotifyPrimary((v) => !v)}
                          title="开启后，远端协同 Agent 执行完成会自动把结果回传给主控 Agent 查看核对"
                          className={`inline-flex h-7 shrink-0 whitespace-nowrap items-center gap-1.5 rounded-lg px-2.5 text-[11px] transition-colors cursor-pointer ${
                            autoNotifyPrimary
                              ? 'ovis-active-chip font-medium'
                              : 'ovis-pill-surface text-zinc-400 hover:text-zinc-100'
                          }`}
                        >
                          <CornerUpLeft className="h-3 w-3" />
                          <span>完成后回传主控</span>
                        </button>
                      </div>
                    </div>

                    <div className="ovis-composer flex items-end gap-2 rounded-2xl px-3 py-2">
                      <textarea
                        ref={followUpInputRef}
                        rows={1}
                        value={followUpText}
                        onChange={(e) => {
                          setFollowUpText(e.target.value);
                          const el = e.currentTarget;
                          el.style.height = 'auto';
                          el.style.height = `${Math.min(el.scrollHeight, 128)}px`;
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                            e.preventDefault();
                            void handleSendFollowUp();
                          }
                        }}
                        placeholder={`给 ${activeTarget.nodeName} (${activeTarget.agent}) 追加对话（自动复用当前上下文）...`}
                        className="max-h-32 min-h-[28px] flex-1 resize-none bg-transparent py-1 text-[16px] leading-relaxed text-zinc-100 placeholder:text-zinc-500 outline-none md:text-[13.5px]"
                      />
                      <button
                        type="button"
                        aria-label="发送给远端 Agent"
                        disabled={!followUpText.trim() || sendingFollowUp}
                        onClick={() => void handleSendFollowUp()}
                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-zinc-100 text-zinc-950 transition-all hover:bg-white active:scale-95 disabled:cursor-not-allowed disabled:opacity-35 cursor-pointer"
                      >
                        {sendingFollowUp ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <ArrowUp className="h-4 w-4" />
                        )}
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      <ArtifactPreviewModal artifact={previewArtifact} onClose={() => setPreviewArtifact(null)} />
    </>
  );
}
