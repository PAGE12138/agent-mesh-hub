import { useCallback, useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowUpRight,
  Check,
  Clock,
  Copy,
  Download,
  Folder,
  History,
  Loader2,
  MessageSquare,
  RefreshCw,
  Search,
  Server,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  AgentType,
  RemoteSessionMessage,
  RemoteSessionSummary,
} from '@agenthub/shared';
import { api } from '../api';
import { useAppStore } from '../store';
import { MarkdownView } from './MarkdownView';
import { Badge, Button, Input } from './ui/primitives';
import { copyToClipboard } from '../lib/clipboard';

function formatRelativeTime(ts: number): string {
  if (!ts) return '';
  const diff = Date.now() - ts;
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  const d = new Date(ts);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${min}`;
}

function shortPath(p: string): string {
  if (!p || p === '~') return '~';
  const normalized = p.replace(/\\/g, '/').replace(/\/+$/, '');
  const parts = normalized.split('/').filter(Boolean);
  if (parts.length <= 2) return normalized;
  return `.../${parts.slice(-2).join('/')}`;
}

export function RemoteHistoryModal({
  open,
  onClose,
  initialNodeId,
  initialAgent,
}: {
  open: boolean;
  onClose: () => void;
  initialNodeId?: string;
  initialAgent?: AgentType;
}) {
  const {
    nodes,
    upsertConversationLocal,
    setMessagesLocal,
    setActiveChatId,
    setTab,
    showToast,
  } = useAppStore();

  const [nodeId, setNodeId] = useState<string>('');
  const [agent, setAgent] = useState<AgentType>('agy');
  const [query, setQuery] = useState('');

  const [sessions, setSessions] = useState<RemoteSessionSummary[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [listError, setListError] = useState<string | null>(null);

  const [selectedSession, setSelectedSession] = useState<RemoteSessionSummary | null>(null);
  const [previewMessages, setPreviewMessages] = useState<RemoteSessionMessage[]>([]);
  const [previewMeta, setPreviewMeta] = useState<RemoteSessionSummary | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const [importing, setImporting] = useState(false);
  const [copiedId, setCopiedId] = useState(false);

  const currentNode = useMemo(() => nodes.find((n) => n.id === nodeId) || nodes[0] || null, [nodes, nodeId]);
  const availableAgents = useMemo<AgentType[]>(() => {
    const raw = currentNode?.agents || [];
    const valid = raw.filter((a): a is AgentType =>
      a === 'agy' || a === 'claude' || a === 'codex' || a === 'penguin',
    );
    return valid.length > 0 ? valid : ['agy', 'claude', 'codex', 'penguin'];
  }, [currentNode]);

  // Initialize node/agent when modal opens
  useEffect(() => {
    if (!open) return;
    const picked =
      (initialNodeId ? nodes.find((n) => n.id === initialNodeId) : null) ||
      nodes.find((n) => n.status === 'online') ||
      nodes[0];
    if (picked) {
      setNodeId(picked.id);
      const validAgent =
        initialAgent && picked.agents.includes(initialAgent)
          ? initialAgent
          : ((picked.agents[0] as AgentType) || 'agy');
      setAgent(validAgent);
    }
    setQuery('');
    setSelectedSession(null);
    setPreviewMessages([]);
    setPreviewMeta(null);
    setDetailError(null);
  }, [open, initialNodeId, initialAgent, nodes]);

  // Keep agent valid when switching node
  useEffect(() => {
    if (!currentNode) return;
    if (!availableAgents.includes(agent)) {
      setAgent(availableAgents[0] || 'agy');
    }
  }, [currentNode, availableAgents, agent]);

  const fetchList = useCallback(async () => {
    if (!open || !nodeId || !agent) return;
    setLoadingList(true);
    setListError(null);
    setSelectedSession(null);
    setPreviewMessages([]);
    setPreviewMeta(null);
    setDetailError(null);
    try {
      const res = await api.listRemoteHistory(nodeId, agent, 35);
      setSessions(res.sessions);
      if (res.sessions.length > 0) {
        setSelectedSession(res.sessions[0]);
      }
    } catch (err) {
      setSessions([]);
      setListError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingList(false);
    }
  }, [open, nodeId, agent]);

  useEffect(() => {
    void fetchList();
  }, [fetchList]);

  // Load selected session detail
  useEffect(() => {
    if (!open || !selectedSession || !nodeId) return;
    let cancelled = false;
    setLoadingDetail(true);
    setDetailError(null);
    setPreviewMessages([]);
    setPreviewMeta(selectedSession);
    void (async () => {
      try {
        const res = await api.readRemoteHistorySession(
          nodeId,
          selectedSession.agent,
          selectedSession.sessionId,
          selectedSession.sourcePath,
        );
        if (cancelled) return;
        setPreviewMessages(res.messages);
        setPreviewMeta({
          ...selectedSession,
          ...res.session,
          title: selectedSession.title || res.session.title,
          cwd:
            res.session.cwd && res.session.cwd !== '~'
              ? res.session.cwd
              : selectedSession.cwd || '~',
          model: selectedSession.model || res.session.model,
          importedConversationId: res.session.importedConversationId ?? selectedSession.importedConversationId,
        });
      } catch (err) {
        if (!cancelled) {
          setDetailError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (!cancelled) setLoadingDetail(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, selectedSession, nodeId]);

  const filteredSessions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return sessions;
    return sessions.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        s.cwd.toLowerCase().includes(q) ||
        s.sessionId.toLowerCase().includes(q) ||
        (s.model || '').toLowerCase().includes(q),
    );
  }, [sessions, query]);

  const handleImport = async () => {
    const target = previewMeta || selectedSession;
    if (!target || !nodeId || importing) return;
    setImporting(true);
    try {
      const res = await api.importRemoteHistorySession(nodeId, target.sessionId, {
        agent: target.agent,
        title: target.title,
        cwd: target.cwd,
        model: target.model,
        sourcePath: target.sourcePath,
        messages: previewMessages,
      });
      upsertConversationLocal(res.conversation);
      setMessagesLocal(res.conversation.id, res.messages);
      setTab('chat');
      await setActiveChatId(res.conversation.id);
      showToast(
        res.syncedExisting
          ? `已同步远端会话最新记录（${res.messages.length} 条消息）`
          : `已导入远端会话（${res.messages.length} 条消息），可直接继续对话`,
      );
      onClose();
    } catch (err) {
      showToast(`导入失败: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setImporting(false);
    }
  };

  const handleOpenExisting = async () => {
    const existingId = previewMeta?.importedConversationId || selectedSession?.importedConversationId;
    if (!existingId) return;
    setTab('chat');
    await setActiveChatId(existingId);
    onClose();
  };

  const handleCopySessionId = async () => {
    const sid = (previewMeta || selectedSession)?.sessionId;
    if (!sid) return;
    const ok = await copyToClipboard(sid);
    if (ok) {
      setCopiedId(true);
      setTimeout(() => setCopiedId(false), 1500);
    }
  };

  const activeMeta = previewMeta || selectedSession;

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-md"
          onClick={onClose}
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.97, y: 10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.97, y: 6 }}
            transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
            onClick={(e) => e.stopPropagation()}
            className="flex h-[80vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-white/[0.1] bg-[#111114]/96 shadow-[0_28px_90px_rgba(0,0,0,0.75),inset_0_1px_0_rgba(255,255,255,0.06)] backdrop-blur-2xl"
          >
            {/* Header */}
            <div className="flex shrink-0 items-start justify-between gap-4 border-b border-white/[0.07] px-6 py-4">
              <div className="flex items-center gap-3">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-white/[0.1] bg-white/[0.04] text-sky-400">
                  <History className="h-4 w-4" />
                </div>
                <div>
                  <h3 className="text-[15px] font-semibold tracking-tight text-zinc-100">
                    远端 Agent 历史对话
                  </h3>
                  <p className="mt-0.5 text-xs text-zinc-400">
                    实时读取各节点 agy / Claude / Codex / Penguin 的原生会话记录，预览并一键导入续聊
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg p-1.5 text-zinc-500 transition-colors hover:bg-white/[0.06] hover:text-zinc-200 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Filter Toolbar: Device + Agent + Search + Refresh */}
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-white/[0.06] bg-white/[0.015] px-6 py-3">
              <div className="flex flex-wrap items-center gap-3">
                {/* Node selector pills */}
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="mr-1 inline-flex items-center gap-1 text-[11px] text-zinc-500">
                    <Server className="h-3 w-3" /> 设备
                  </span>
                  {nodes.map((n) => {
                    const active = n.id === nodeId;
                    return (
                      <button
                        key={n.id}
                        type="button"
                        onClick={() => setNodeId(n.id)}
                        className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs transition-colors cursor-pointer ${
                          active
                            ? 'border-sky-400/40 bg-sky-400/12 text-zinc-100'
                            : 'border-white/[0.07] bg-white/[0.025] text-zinc-400 hover:border-white/[0.14] hover:text-zinc-200'
                        }`}
                      >
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${
                            n.status === 'online' ? 'bg-emerald-400' : 'bg-zinc-600'
                          }`}
                        />
                        <span className="max-w-[140px] truncate">{n.name}</span>
                      </button>
                    );
                  })}
                </div>

                <div className="h-4 w-px bg-white/[0.08]" />

                {/* Agent selector pills */}
                <div className="flex items-center gap-1">
                  {availableAgents.map((ag) => {
                    const active = ag === agent;
                    return (
                      <button
                        key={ag}
                        type="button"
                        onClick={() => setAgent(ag)}
                        className={`font-mono-code rounded-lg border px-2.5 py-1 text-[11.5px] transition-colors cursor-pointer ${
                          active
                            ? 'border-white/[0.2] bg-white/[0.1] text-zinc-100'
                            : 'border-transparent text-zinc-500 hover:bg-white/[0.05] hover:text-zinc-200'
                        }`}
                      >
                        {ag}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex items-center gap-2">
                <div className="relative w-48">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
                  <Input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="筛选标题或目录..."
                    className="h-8 pl-8 pr-3 text-xs"
                  />
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => void fetchList()}
                  disabled={loadingList}
                  title="重新从远端节点读取会话列表"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loadingList ? 'animate-spin' : ''}`} />
                  刷新
                </Button>
              </div>
            </div>

            {/* Split Pane Body */}
            <div className="flex min-h-0 flex-1 overflow-hidden">
              {/* Left: Remote Session List */}
              <div className="flex w-[320px] shrink-0 flex-col border-r border-white/[0.06] bg-black/25">
                <div className="flex items-center justify-between border-b border-white/[0.05] px-4 py-2 text-[11px] text-zinc-500">
                  <span>共 {filteredSessions.length} 条原生记录</span>
                  <span className="font-mono-code">{currentNode?.id}/{agent}</span>
                </div>
                <div className="flex-1 overflow-y-auto p-2 space-y-1">
                  {loadingList ? (
                    <div className="flex flex-col items-center justify-center py-16 text-xs text-zinc-500 gap-2">
                      <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
                      <span>正在通过 SSH 读取远端历史...</span>
                    </div>
                  ) : listError ? (
                    <div className="m-2 rounded-xl border border-red-500/25 bg-red-500/10 p-3 text-xs text-red-300 leading-relaxed">
                      读取失败：{listError}
                    </div>
                  ) : filteredSessions.length === 0 ? (
                    <div className="flex flex-col items-center justify-center px-4 py-16 text-center text-xs text-zinc-500 gap-2">
                      <MessageSquare className="h-5 w-5 opacity-50" />
                      <span>该节点下未发现 {agent} 历史会话</span>
                    </div>
                  ) : (
                    filteredSessions.map((s) => {
                      const active = selectedSession?.sessionId === s.sessionId;
                      return (
                        <button
                          key={s.sessionId}
                          type="button"
                          onClick={() => setSelectedSession(s)}
                          className={`w-full rounded-xl border px-3 py-2.5 text-left transition-colors cursor-pointer ${
                            active
                              ? 'border-sky-400/35 bg-white/[0.085] text-zinc-100'
                              : 'border-transparent text-zinc-400 hover:bg-white/[0.035] hover:text-zinc-200'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="line-clamp-2 text-[12.5px] font-medium leading-snug text-zinc-100">
                              {s.title}
                            </div>
                            {s.importedConversationId && (
                              <span className="shrink-0 rounded-md border border-emerald-400/25 bg-emerald-400/10 px-1.5 py-0.5 text-[10px] text-emerald-300">
                                已导入
                              </span>
                            )}
                          </div>
                          <div className="mt-1.5 flex items-center justify-between gap-2 text-[10.5px] text-zinc-500">
                            <span className="font-mono-code inline-flex min-w-0 items-center gap-1 truncate">
                              <Folder className="h-3 w-3 shrink-0 opacity-70" />
                              <span className="truncate">{shortPath(s.cwd)}</span>
                            </span>
                            <span className="shrink-0 inline-flex items-center gap-1">
                              <Clock className="h-2.5 w-2.5 opacity-70" />
                              {formatRelativeTime(s.updatedAt)}
                            </span>
                          </div>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>

              {/* Right: Live Preview Pane */}
              <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
                {!activeMeta ? (
                  <div className="flex flex-1 flex-col items-center justify-center gap-2 text-xs text-zinc-500">
                    <Sparkles className="h-5 w-5 opacity-45" />
                    <span>选择左侧任意历史会话以预览对话内容</span>
                  </div>
                ) : (
                  <>
                    {/* Preview Header & Import CTA */}
                    <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-white/[0.06] px-5 py-3.5">
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[13.5px] font-semibold text-zinc-100">
                          {activeMeta.title}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-zinc-500">
                          <span className="font-mono-code inline-flex items-center gap-1" title={activeMeta.cwd}>
                            <Folder className="h-3 w-3" /> {activeMeta.cwd}
                          </span>
                          {activeMeta.model && <Badge tone="accent">{activeMeta.model}</Badge>}
                          <button
                            type="button"
                            onClick={() => void handleCopySessionId()}
                            className="font-mono-code inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] text-zinc-500 hover:bg-white/[0.06] hover:text-zinc-200 cursor-pointer"
                            title="复制原生 Session ID"
                          >
                            {copiedId ? (
                              <Check className="h-3 w-3 text-emerald-400" />
                            ) : (
                              <Copy className="h-3 w-3" />
                            )}
                            {activeMeta.sessionId.slice(0, 12)}
                          </button>
                          {!loadingDetail && (
                            <span>{previewMessages.length} 条消息</span>
                          )}
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        {activeMeta.importedConversationId && (
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => void handleOpenExisting()}
                          >
                            <ArrowUpRight className="h-3.5 w-3.5" />
                            打开已有
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="primary"
                          onClick={() => void handleImport()}
                          disabled={loadingDetail || importing}
                        >
                          {importing ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Download className="h-3.5 w-3.5" />
                          )}
                          {activeMeta.importedConversationId ? '同步并继续对话' : '导入并继续对话'}
                        </Button>
                      </div>
                    </div>

                    {/* Preview Messages Body */}
                    <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
                      {loadingDetail ? (
                        <div className="flex flex-col items-center justify-center py-20 text-xs text-zinc-500 gap-2">
                          <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
                          <span>正在读取会话消息...</span>
                        </div>
                      ) : detailError ? (
                        <div className="rounded-xl border border-red-500/25 bg-red-500/10 p-3.5 text-xs text-red-300">
                          读取消息失败：{detailError}
                        </div>
                      ) : previewMessages.length === 0 ? (
                        <div className="flex flex-col items-center justify-center py-20 text-xs text-zinc-500 gap-1.5">
                          <span>该会话暂未解析出文本对话内容（可能仅包含工具调用或为空会话）</span>
                          <span className="text-[11px] opacity-75">你仍可点击右上角导入并直接绑定该原生 Session ID 续聊</span>
                        </div>
                      ) : (
                        previewMessages.map((m, idx) =>
                          m.role === 'user' ? (
                            <div key={idx} className="flex justify-end">
                              <div className="max-w-[82%] rounded-2xl border border-white/[0.09] bg-white/[0.055] px-4 py-2.5 text-[13px] leading-relaxed text-zinc-100 whitespace-pre-wrap break-words">
                                {m.content}
                              </div>
                            </div>
                          ) : (
                            <div
                              key={idx}
                              className="rounded-2xl border border-white/[0.06] bg-white/[0.02] px-4 py-3 text-[13px] text-zinc-200"
                            >
                              <div className="mb-1.5 flex items-center gap-2 text-[10.5px] text-zinc-500">
                                <span className="font-mono-code font-medium text-zinc-300">
                                  {activeMeta.agent}
                                </span>
                                {m.model && <span className="font-mono-code">{m.model}</span>}
                                {m.createdAt > 0 && <span>{formatRelativeTime(m.createdAt)}</span>}
                              </div>
                              <MarkdownView content={m.content} />
                            </div>
                          ),
                        )
                      )}
                    </div>

                    {/* Footer Hint */}
                    <div className="shrink-0 border-t border-white/[0.05] bg-black/25 px-5 py-2 text-[11px] text-zinc-500">
                      导入后将自动绑定该会话的原生 Session ID，后续发消息会直接通过{' '}
                      <span className="font-mono-code text-zinc-400">
                        {activeMeta.agent === 'agy'
                          ? '--resume'
                          : activeMeta.agent === 'codex'
                            ? 'codex exec resume'
                            : activeMeta.agent === 'claude'
                              ? 'claude -p --resume'
                              : 'penguin run --session'}
                      </span>{' '}
                      无缝延续原上下文。
                    </div>
                  </>
                )}
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
