import { createMessageDecoder, LOCAL_STUDY_NODE, type WorkspaceRecord } from '@agenthub/shared';
import { useShallow } from 'zustand/react/shallow';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderInput,
  FolderMinus,
  FolderPlus,
  GraduationCap,
  History,
  Hourglass,
  Loader2,
  MessageSquare,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Pin,
  PinOff,
  PlugZap,
  Plus,
  Search,
  SlidersHorizontal,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import type { AgentType, ApprovalRecord, ChatMessageRecord, ConversationRecord, DelegationRecord, NodeCapacity, NodeRecord } from '@agenthub/shared';
import { api } from './api';
import { useAppStore, watchQueues, type NavTab } from './store';
import { AgentIcon } from './components/AgentIcon';
import { SheepLogo } from './components/SheepLogo';
import { Button, ToastBanner } from './components/ui/primitives';
import { useDeferredPanel } from './lib/use-deferred-panel';
import { ChatPage } from './pages/ChatPage';

const FleetPage = lazy(() => import('./pages/FleetPage').then((m) => ({ default: m.FleetPage })));
const loadMeshDrawer = () => import('./components/MeshDrawer').then(m => m.MeshDrawer);
const QuickConnectModal = lazy(() =>
  import('./components/QuickConnectModal').then((m) => ({ default: m.QuickConnectModal })),
);
const loadRemoteHistory = () => import('./components/RemoteHistoryModal').then(m => m.RemoteHistoryModal);
const WorkspaceModal = lazy(() => import('./components/WorkspaceModal').then((m) => ({ default: m.WorkspaceModal })));

const NAV_ITEMS: { key: NavTab; label: string; icon: typeof MessageSquare }[] = [
  { key: 'chat', label: '对话', icon: MessageSquare },
  { key: 'fleet', label: '配置', icon: SlidersHorizontal },
];

export function App() {
  // Token updates in background chats must not redraw the entire sidebar.
  const {
    isPreviewInstance, tab, theme, sidebarCollapsed, nodes, workspaces, conversations,
    runningChatIds, waitingChats, waitingPeers, unreadChatIds, approvals, meshDrawerOpen, activeChatId, toast, sseConnected,
  } = useAppStore(useShallow(s => ({
    isPreviewInstance: s.isPreviewInstance, tab: s.tab, theme: s.theme, sidebarCollapsed: s.sidebarCollapsed,
    nodes: s.nodes, workspaces: s.workspaces, conversations: s.conversations, runningChatIds: s.runningChatIds,
    waitingChats: s.waitingChats, waitingPeers: s.waitingPeers, unreadChatIds: s.unreadChatIds, approvals: s.approvals,
    meshDrawerOpen: s.meshDrawerOpen, activeChatId: s.activeChatId, toast: s.toast, sseConnected: s.sseConnected,
  })));
  const {
    setTab, setConfigSubTab, openSkillLibrary, toggleTheme, toggleSidebar, syncCapacity, setMeshDrawerOpen,
    setActiveChatId, createNewChat, refreshAll, upsertNodeLocal, upsertWorkspaceLocal, removeWorkspaceLocal,
    upsertConversationLocal, removeConversationLocal, upsertMessageLocal, upsertMessagesBatchLocal,
    upsertDelegationLocal, upsertApprovalLocal, setSseConnected, showToast,
  } = useAppStore.getState();

  const MeshDrawer = useDeferredPanel(tab === 'chat' && meshDrawerOpen, loadMeshDrawer, setMeshDrawerOpen);
  useEffect(watchQueues, []);

  useEffect(() => {
    let last = '';
    const renew = (force = false) => {
      const { queuedByChat, draftsByChat } = useAppStore.getState();
      const items = [...Object.values(draftsByChat), ...Object.values(queuedByChat).flat()];
      const urls = [...new Set(items.flatMap(item => (item.attachments || []).map(a => a.url)))].sort();
      const key = urls.join('\n');
      if (!force && key === last) return;
      last = key;
      for (let i = 0; i < urls.length; i += 128) {
        void api.renewUploads(urls.slice(i, i + 128)).catch(() => { last = ''; });
      }
    };
    renew();
    const unsubscribe = useAppStore.subscribe((state, prev) => {
      if (state.sseConnected && !prev.sseConnected) renew(true);
      else if (state.queuedByChat !== prev.queuedByChat || state.draftsByChat !== prev.draftsByChat) renew();
    });
    const timer = window.setInterval(() => renew(true), 6 * 60 * 60 * 1000);
    return () => {
      unsubscribe();
      window.clearInterval(timer);
    };
  }, []);

  const [connectOpen, setConnectOpen] = useState(false);
  const [workspaceModalOpen, setWorkspaceModalOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const RemoteHistoryModal = useDeferredPanel(historyOpen, loadRemoteHistory, setHistoryOpen);
  const [historyTarget, setHistoryTarget] = useState<{ nodeId?: string; agent?: AgentType }>({});
  const [collapsedWs, setCollapsedWs] = useState<Record<string, boolean>>(() => {
    try {
      const ids: unknown = JSON.parse(localStorage.getItem('ovis_collapsed_workspaces') || '[]');
      if (Array.isArray(ids)) {
        return Object.fromEntries(ids.filter(id => typeof id === 'string').map(id => [id, true]));
      }
    } catch {}
    return {};
  });
  useEffect(() => {
    try {
      const ids = Object.keys(collapsedWs).filter(id => collapsedWs[id]);
      localStorage.setItem('ovis_collapsed_workspaces', JSON.stringify(ids));
    } catch {}
  }, [collapsedWs]);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [confirmDeleteChatId, setConfirmDeleteChatId] = useState<string | null>(null);
  const [confirmDeleteWsId, setConfirmDeleteWsId] = useState<string | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const openConnect = useCallback(() => setConnectOpen(true), []);
  const openMobileMenu = useCallback(() => setMobileMenuOpen(true), []);
  const [chatSearch, setChatSearch] = useState('');
  const [pinnedCollapsed, setPinnedCollapsed] = useState(false);
  const [draggingChatId, setDraggingChatId] = useState<string | null>(null);
  const [dragOverTarget, setDragOverTarget] = useState<string | null>(null);
  const [moveMenu, setMoveMenu] = useState<{ chatId: string; x: number; y: number } | null>(null);
  const moveMenuRef = useRef<HTMLDivElement | null>(null);
  const hasConnectedOnceRef = useRef(false);

  useEffect(() => {
    if (!moveMenu) return;
    const onDown = (e: MouseEvent) => {
      if (moveMenuRef.current && !moveMenuRef.current.contains(e.target as Node)) {
        setMoveMenu(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMoveMenu(null);
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [moveMenu]);

  const openMoveMenuAt = (chatId: string, clientX: number, clientY: number) => {
    const menuWidth = 208;
    const estHeight = Math.min(320, (workspaces.length + 2) * 36 + 24);
    const x = Math.max(8, Math.min(clientX, window.innerWidth - menuWidth - 8));
    const y = Math.max(8, Math.min(clientY, window.innerHeight - estHeight - 8));
    setMoveMenu({ chatId, x, y });
  };

  const togglePinChat = async (chatId: string) => {
    const conv = conversations.find((x) => x.id === chatId);
    if (!conv) return;
    const nextPinned = !conv.pinned;
    setMoveMenu(null);
    try {
      const { conversation } = await api.updateChat(chatId, { pinned: nextPinned });
      upsertConversationLocal(conversation);
      showToast(nextPinned ? '已置顶对话' : '已取消置顶');
    } catch (err) {
      showToast(`操作失败: ${(err as Error).message}`);
    }
  };

  const moveChatToWorkspace = async (chatId: string, targetWorkspaceId: string | null) => {
    const conv = conversations.find((x) => x.id === chatId);
    if (!conv) return;
    if ((conv.workspaceId || null) === targetWorkspaceId) {
      setMoveMenu(null);
      return;
    }
    setMoveMenu(null);
    try {
      const { conversation } = await api.updateChat(chatId, { workspaceId: targetWorkspaceId });
      upsertConversationLocal(conversation);
      if (targetWorkspaceId) {
        setCollapsedWs((s) => ({ ...s, [targetWorkspaceId]: false }));
        const ws = workspaces.find((w) => w.id === targetWorkspaceId);
        showToast(ws ? `已移入工作区「${ws.name}」` : '已移入工作区');
      } else {
        showToast('已移出工作区');
      }
    } catch (err) {
      showToast(`移动失败: ${(err as Error).message}`);
    }
  };

  const closeMobileMenu = () => setMobileMenuOpen(false);

  const openRemoteHistory = (opts?: { nodeId?: string; agent?: AgentType }) => {
    const activeConv = conversations.find((c) => c.id === activeChatId);
    setHistoryTarget({
      nodeId: opts?.nodeId ?? activeConv?.nodeId,
      agent: opts?.agent ?? activeConv?.agent,
    });
    setHistoryOpen(true);
  };

  useEffect(() => {
    void refreshAll();
    const es = new EventSource('/api/events?delta=1');
    let decode = createMessageDecoder();
    // Merge a burst of background conversations and capacity changes into
    // one render. Keep ordering for short runs that start and finish together.
    const pendingMessages = new Map<string, ChatMessageRecord>();
    const pendingCapacity = new Map<string, NodeCapacity>();
    let flushTimer: number | null = null;

    const flush = () => {
      flushTimer = null;
      for (const capacity of pendingCapacity.values()) syncCapacity(capacity);
      pendingCapacity.clear();
      if (pendingMessages.size) upsertMessagesBatchLocal(Array.from(pendingMessages.values()));
      pendingMessages.clear();
    };
    const scheduleFlush = () => {
      if (flushTimer === null) flushTimer = window.setTimeout(flush, 32);
    };

    es.onopen = () => {
      decode = createMessageDecoder();
      pendingMessages.clear();
      pendingCapacity.clear();
      if (hasConnectedOnceRef.current) {
        void refreshAll();
      } else {
        hasConnectedOnceRef.current = true;
      }
      setSseConnected(true);
    };
    es.onerror = () => {
      setSseConnected(false);
    };
    es.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data) as { type: string; payload: unknown };
        if (msg.type === 'connected') syncCapacity((msg.payload ?? []) as NodeCapacity[]);
        if (msg.type === 'node.capacity') {
          const capacity = msg.payload as NodeCapacity;
          pendingCapacity.set(capacity.nodeId, capacity);
          scheduleFlush();
        }
        if (msg.type === 'node.updated') upsertNodeLocal(msg.payload as NodeRecord);
        if (msg.type === 'workspace.updated') upsertWorkspaceLocal(msg.payload as WorkspaceRecord);
        if (msg.type === 'conversation.updated') upsertConversationLocal(msg.payload as ConversationRecord);
        if (msg.type === 'message.updated') {
          const payload = decode(msg.payload as Parameters<typeof decode>[0]);
          if (!payload) return;
          const state = useAppStore.getState();
          const id = payload.conversationId;
          const foreground = id === state.activeChatId || state.queuedByChat[id]?.length;
          // Mark an active run busy before another tab removes its queue head.
          // Never let a buffered chunk overwrite a terminal event.
          if (foreground && (payload.status !== 'streaming' || !state.runningChatIds[id])) {
            pendingMessages.delete(payload.id);
            upsertMessageLocal(payload);
          } else {
            // Keep the initial busy transition for unread tracking on short turns.
            if (payload.status !== 'streaming' && pendingMessages.has(payload.id)) {
              pendingMessages.set(payload.id + ':end', payload);
            } else {
              pendingMessages.set(payload.id, payload);
            }
            scheduleFlush();
          }
        }
        if (msg.type === 'delegation.updated') upsertDelegationLocal(msg.payload as DelegationRecord);
        if (msg.type === 'approval.updated') upsertApprovalLocal(msg.payload as ApprovalRecord);
      } catch {}
    };
    return () => {
      if (flushTimer !== null) window.clearTimeout(flushTimer);
      es.close();
    };
  }, [
    refreshAll,
    syncCapacity,
    setSseConnected,
    upsertNodeLocal,
    upsertWorkspaceLocal,
    upsertConversationLocal,
    upsertMessageLocal,
    upsertMessagesBatchLocal,
    upsertDelegationLocal,
    upsertApprovalLocal,
  ]);

  const commitRename = async (chatId: string) => {
    const clean = renameDraft.trim();
    setRenamingId(null);
    if (!clean) return;
    try {
      const { conversation } = await api.updateChat(chatId, { title: clean });
      upsertConversationLocal(conversation);
      showToast('已重命名对话');
    } catch (err) {
      showToast(`重命名失败: ${(err as Error).message}`);
    }
  };

  const peerWaits = useMemo(() => new Set(Object.values(waitingPeers).map(task => task.conversationId)), [waitingPeers]);

  const renderConversationRow = (c: ConversationRecord) => {
    const active = tab === 'chat' && activeChatId === c.id;
    const node = nodes.find((n) => n.id === c.nodeId);
    const isRenaming = renamingId === c.id;
    const waiting = waitingChats[c.id];
    const peerQueued = !waiting && !runningChatIds[c.id] && peerWaits.has(c.id);
    const isRunning = Boolean(runningChatIds[c.id] || waiting || peerQueued);
    const isUnread = !active && !isRunning && Boolean(unreadChatIds[c.id]);
    const isDragging = draggingChatId === c.id;
    const pendingApprovals = approvals.filter((a) => a.conversationId === c.id && a.status === 'pending').length;
    const canAssignWorkspace = workspaces.length > 0 || Boolean(c.workspaceId);

    return (
      <div
        key={c.id}
        role="button"
        tabIndex={isRenaming ? -1 : 0}
        draggable={!isRenaming}
        title={node ? `${c.title} · ${node.name}` : c.title}
        onDragStart={(e) => {
          if (isRenaming) {
            e.preventDefault();
            return;
          }
          e.dataTransfer.setData('text/ovis-chat-id', c.id);
          e.dataTransfer.effectAllowed = 'move';
          setDraggingChatId(c.id);
          setMoveMenu(null);
        }}
        onDragEnd={() => {
          setDraggingChatId(null);
          setDragOverTarget(null);
        }}
        onContextMenu={(e) => {
          if (isRenaming) return;
          e.preventDefault();
          openMoveMenuAt(c.id, e.clientX, e.clientY);
        }}
        onClick={() => {
          if (isRenaming) return;
          setTab('chat');
          void setActiveChatId(c.id);
          closeMobileMenu();
        }}
        onKeyDown={(e) => {
          if (isRenaming) return;
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setTab('chat');
            void setActiveChatId(c.id);
            closeMobileMenu();
          }
        }}
        onDoubleClick={() => {
          setRenamingId(c.id);
          setRenameDraft(c.title);
        }}
        className={`group flex cursor-pointer items-center justify-between gap-2 rounded-xl px-2.5 py-2 transition-all duration-150 ${
          isDragging ? 'opacity-45' : ''
        } ${
          isUnread
            ? 'chat-unread-ring text-zinc-100'
            : active
              ? 'ovis-active-rail-pill text-zinc-100'
              : 'text-zinc-300 hover:bg-white/[0.045] hover:text-zinc-100'
        }`}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-white/[0.05]">
            {waiting || peerQueued ? (
              <Hourglass className="h-3.5 w-3.5 text-amber-400" />
            ) : isRunning ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
            ) : (
              <AgentIcon agent={c.agent} className="h-3.5 w-3.5" />
            )}
          </span>
          <div className="min-w-0 flex-1">
            {isRenaming ? (
              <input
                autoFocus
                className="w-full rounded-md border border-sky-400/50 bg-black/60 px-1.5 py-0.5 text-[13px] text-zinc-100 outline-none select-text caret-auto"
                value={renameDraft}
                onClick={(e) => e.stopPropagation()}
                onChange={(e) => setRenameDraft(e.target.value)}
                onBlur={() => void commitRename(c.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void commitRename(c.id);
                  if (e.key === 'Escape') setRenamingId(null);
                }}
              />
            ) : (
              <div className="flex items-center gap-1.5">
                <span className={`truncate text-[13px] leading-snug ${active ? 'font-semibold' : 'font-medium'}`}>
                  {c.title}
                </span>
                {(waiting || peerQueued) && (
                  <span className="shrink-0 whitespace-nowrap text-[11px] text-amber-400">
                    {peerQueued ? '协同排队' : waiting?.reason === 'session' ? '等待会话' : '排队中'}
                  </span>
                )}
                {pendingApprovals > 0 && (
                  <span
                    className="h-2 w-2 shrink-0 rounded-full bg-amber-400 animate-pulse"
                    title={`有 ${pendingApprovals} 项待审批权限请求`}
                  />
                )}
              </div>
            )}
          </div>
        </div>

        {!isRenaming && (
          <div className="ovis-hover-actions flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100 focus-within:opacity-100">
            <button
              type="button"
              aria-label={c.pinned ? '取消置顶' : '置顶对话'}
              onClick={(e) => {
                e.stopPropagation();
                void togglePinChat(c.id);
              }}
              className={`rounded p-1 transition-colors hover:bg-white/[0.08] cursor-pointer ${
                c.pinned ? 'text-sky-400 hover:text-sky-300' : 'text-zinc-500 hover:text-zinc-200'
              }`}
              title={c.pinned ? '取消置顶' : '置顶对话'}
            >
              {c.pinned ? <PinOff className="h-3 w-3" /> : <Pin className="h-3 w-3" />}
            </button>
            {canAssignWorkspace && (
              <button
                type="button"
                aria-label="移入工作区"
                onClick={(e) => {
                  e.stopPropagation();
                  const rect = e.currentTarget.getBoundingClientRect();
                  openMoveMenuAt(c.id, rect.right + 6, rect.top);
                }}
                className="rounded p-1 text-zinc-500 transition-colors hover:bg-white/[0.08] hover:text-zinc-200 cursor-pointer"
                title="移入工作区"
              >
                <FolderInput className="h-3 w-3" />
              </button>
            )}
            <button
              type="button"
              aria-label="重命名对话"
              onClick={(e) => {
                e.stopPropagation();
                setRenamingId(c.id);
                setRenameDraft(c.title);
              }}
              className="rounded p-1 text-zinc-500 transition-colors hover:bg-white/[0.08] hover:text-zinc-200 cursor-pointer"
              title="重命名对话"
            >
              <Pencil className="h-3 w-3" />
            </button>
            <button
              type="button"
              aria-label={confirmDeleteChatId === c.id ? '确认删除对话' : '删除对话'}
              onClick={async (e) => {
                e.stopPropagation();
                if (confirmDeleteChatId !== c.id) {
                  setConfirmDeleteChatId(c.id);
                  setTimeout(() => setConfirmDeleteChatId((cur) => (cur === c.id ? null : cur)), 3200);
                  return;
                }
                setConfirmDeleteChatId(null);
                try {
                  await api.deleteChat(c.id);
                  removeConversationLocal(c.id);
                  showToast('已删除对话');
                } catch (err) {
                  showToast(`删除失败: ${(err as Error).message}`);
                }
              }}
              className={`rounded p-1 transition-colors cursor-pointer ${
                confirmDeleteChatId === c.id
                  ? 'bg-red-500/18 text-red-300 text-[11px] font-medium px-1.5 whitespace-nowrap'
                  : 'text-zinc-500 hover:bg-white/[0.08] hover:text-red-400'
              }`}
              title={confirmDeleteChatId === c.id ? '再次点击确认删除' : '删除对话'}
            >
              {confirmDeleteChatId === c.id ? '确认' : <Trash2 className="h-3 w-3" />}
            </button>
          </div>
        )}
      </div>
    );
  };

  const searchNeedle = chatSearch.trim().toLowerCase();
  const filteredConversations = searchNeedle
    ? conversations.filter((c) => {
        const nodeName = nodes.find((n) => n.id === c.nodeId)?.name || '';
        return (
          c.title.toLowerCase().includes(searchNeedle) ||
          nodeName.toLowerCase().includes(searchNeedle) ||
          c.agent.toLowerCase().includes(searchNeedle) ||
          c.cwd.toLowerCase().includes(searchNeedle)
        );
      })
    : conversations;

  const pinnedChats = filteredConversations.filter((c) => Boolean(c.pinned));
  const nonPinnedChats = filteredConversations.filter((c) => !c.pinned);
  const ungroupedChats = nonPinnedChats.filter(
    (c) => !c.workspaceId || !workspaces.some((w) => w.id === c.workspaceId),
  );

  return (
    <div className="ambient-mesh relative flex h-screen w-screen overflow-hidden bg-[#09090b] text-zinc-100">
      {/* Mobile Sidebar Backdrop */}
      {mobileMenuOpen && (
        <button
          type="button"
          tabIndex={-1}
          aria-label="关闭导航菜单"
          onClick={closeMobileMenu}
          className="ovis-modal-backdrop fixed inset-0 z-30 md:hidden cursor-pointer"
        />
      )}

      {/* Collapsible Frosted Left Rail (slide-over drawer on <768px mobile) */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 flex h-full shrink-0 flex-col border-r border-white/[0.06] bg-[#0c0c0f] transition-[transform,width] duration-200 ease-out select-none caret-transparent md:relative md:z-10 md:translate-x-0 md:bg-[#0c0c0f]/95 ${
          mobileMenuOpen ? 'visible translate-x-0 shadow-[12px_0_40px_rgba(0,0,0,0.45)]' : 'invisible -translate-x-full md:visible'
        } ${
          sidebarCollapsed ? 'w-[276px] px-3 py-4 md:w-[64px] md:items-center md:px-2' : 'w-[276px] px-3 py-4'
        }`}
      >
        {sidebarCollapsed && !mobileMenuOpen ? (
          /* Compact Collapsed Icon Rail (desktop only) */
          <div className="flex h-full w-full flex-col items-center justify-between">
            <div className="flex flex-col items-center gap-2">
              <button
                type="button"
                aria-label="展开侧边栏"
                onClick={toggleSidebar}
                title="展开侧边栏"
                className="ovis-pill-surface flex h-9 w-9 items-center justify-center rounded-xl text-zinc-200 cursor-pointer"
              >
                <PanelLeftOpen className="h-4 w-4" />
              </button>

              <button
                type="button"
                aria-label="新建对话"
                onClick={() => void createNewChat()}
                title="新建对话"
                className="ovis-pill-surface flex h-9 w-9 items-center justify-center rounded-xl text-zinc-300 hover:text-white cursor-pointer"
              >
                <Plus className="h-4 w-4" />
              </button>

              <button
                type="button"
                aria-label="历史对话"
                onClick={() => openRemoteHistory()}
                title="历史对话"
                className="ovis-pill-surface flex h-9 w-9 items-center justify-center rounded-xl text-zinc-300 hover:text-white cursor-pointer"
              >
                <History className="h-4 w-4" />
              </button>

              <div className="my-1.5 h-px w-6 bg-white/[0.08]" />

              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = tab === item.key;
                return (
                  <button
                    key={item.key}
                    type="button"
                    aria-label={item.label}
                    onClick={() => setTab(item.key)}
                    title={item.label}
                    className={`relative flex h-9 w-9 items-center justify-center rounded-xl transition-colors cursor-pointer ${
                      active
                        ? 'bg-white/[0.1] text-zinc-100'
                        : 'text-zinc-500 hover:bg-white/[0.05] hover:text-zinc-200'
                    }`}
                  >
                    <Icon className="h-4 w-4" />
                  </button>
                );
              })}
            </div>

            <div className="flex flex-col items-center gap-2">
              <button
                type="button"
                aria-label={theme === 'dark' ? '切换浅色主题' : '切换深色主题'}
                onClick={toggleTheme}
                title={theme === 'dark' ? '切换浅色主题' : '切换深色主题'}
                className="ovis-pill-surface flex h-9 w-9 items-center justify-center rounded-xl text-zinc-300 cursor-pointer"
              >
                {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
              </button>
              <button
                type="button"
                aria-label="连接新设备"
                onClick={() => setConnectOpen(true)}
                title="连接新设备"
                className="ovis-pill-surface flex h-9 w-9 items-center justify-center rounded-xl text-sky-400 cursor-pointer"
              >
                <PlugZap className="h-4 w-4" />
              </button>
            </div>
          </div>
        ) : (
          <>
            {/* Brand + Minimal Window Controls (De-crowded) */}
            <div className="mb-3.5 flex items-center justify-between px-1.5">
              <div className="flex items-center gap-2">
                <SheepLogo className="h-7 w-7 shrink-0 text-zinc-100" />
                <span className="text-[15.5px] font-semibold tracking-[-0.025em] text-zinc-100">Ovis</span>
                {isPreviewInstance && (
                  <span className="rounded-md bg-amber-400/15 px-1.5 py-0.5 text-[10.5px] font-medium text-amber-300">
                    预览
                  </span>
                )}
                {!sseConnected && (
                  <span
                    className="h-2 w-2 rounded-full bg-amber-400 animate-pulse"
                    title="实时连接断开，正在重连..."
                  />
                )}
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  aria-label={theme === 'dark' ? '切换浅色主题' : '切换深色主题'}
                  onClick={toggleTheme}
                  title={theme === 'dark' ? '切换浅色主题' : '切换深色主题'}
                  className="flex h-7 w-7 items-center justify-center rounded-lg text-zinc-400 transition-colors hover:bg-white/[0.07] hover:text-zinc-100 cursor-pointer"
                >
                  {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
                </button>
                <button
                  type="button"
                  aria-label="收起侧边栏"
                  onClick={() => {
                    if (mobileMenuOpen) closeMobileMenu();
                    else toggleSidebar();
                  }}
                  title="收起侧边栏"
                  className="flex h-7 w-7 items-center justify-center rounded-lg text-zinc-400 transition-colors hover:bg-white/[0.07] hover:text-zinc-100 cursor-pointer"
                >
                  <PanelLeftClose className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

        {/* Segmented Top Navigation (2 Tabs: 对话 / 设备管理) */}
        <div className="ovis-tonal-well mb-2.5 grid grid-cols-2 gap-1 rounded-xl p-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = tab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => {
                  setTab(item.key);
                  closeMobileMenu();
                }}
                className={`relative flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                  active ? 'text-zinc-100' : 'text-zinc-500 hover:text-zinc-300'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="sidebar-seg-pill"
                    transition={{ type: 'spring', stiffness: 460, damping: 36 }}
                    className="ovis-seg-pill absolute inset-0 rounded-lg"
                  />
                )}
                <Icon className="relative z-10 h-3.5 w-3.5" />
                <span className="relative z-10">{item.label}</span>
              </button>
            );
          })}
        </div>

        {/* Quick Primary Actions: New Chat + Remote History */}
        <div className="mb-2.5 flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              void createNewChat();
              closeMobileMenu();
            }}
            className="ovis-pill-surface flex flex-1 items-center justify-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium text-zinc-100 cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>新建对话</span>
          </button>
          <button
            type="button"
            onClick={() => {
              openRemoteHistory();
              closeMobileMenu();
            }}
            title="历史对话"
            className="ovis-pill-surface inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs text-zinc-300 hover:text-zinc-100 cursor-pointer"
          >
            <History className="h-3.5 w-3.5" />
            <span>历史</span>
          </button>
        </div>

        {/* Sidebar Conversation Search */}
        <div className="ovis-tonal-well mb-3.5 flex items-center gap-1.5 rounded-xl px-2.5 py-1.5">
          <Search className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
          <input
            type="text"
            value={chatSearch}
            onChange={(e) => setChatSearch(e.target.value)}
            placeholder="搜索对话..."
            aria-label="搜索对话"
            className="w-full bg-transparent text-xs text-zinc-100 placeholder:text-zinc-500 outline-none select-text caret-auto"
          />
          {chatSearch && (
            <button
              type="button"
              aria-label="清除搜索"
              onClick={() => setChatSearch('')}
              className="shrink-0 rounded p-0.5 text-zinc-500 hover:bg-white/[0.08] hover:text-zinc-200 cursor-pointer"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>

        {/* Workspaces & Grouped Conversations */}
        <div className="flex-1 space-y-4 overflow-y-auto pr-0.5">
          {searchNeedle && filteredConversations.length === 0 && (
            <div className="px-2 py-6 text-center text-xs text-zinc-500">未找到匹配的对话</div>
          )}

          {/* Pinned Conversations Section */}
          {pinnedChats.length > 0 && (
            <div>
              <button
                type="button"
                onClick={() => setPinnedCollapsed((v) => !v)}
                className="mb-1.5 flex w-full items-center gap-1.5 px-2 text-left text-[11.5px] font-medium text-zinc-500 hover:text-zinc-300 cursor-pointer"
              >
                {pinnedCollapsed ? (
                  <ChevronRight className="h-3 w-3 shrink-0" />
                ) : (
                  <ChevronDown className="h-3 w-3 shrink-0" />
                )}
                <span>已置顶</span>
                <span className="tabular-nums opacity-75">{pinnedChats.length}</span>
              </button>
              {!pinnedCollapsed && (
                <div className="space-y-0.5">{pinnedChats.map(renderConversationRow)}</div>
              )}
            </div>
          )}

          {/* Workspaces Section */}
          <div>
            <div className="mb-1.5 flex items-center justify-between px-2">
              <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-zinc-500">
                <span>工作区</span>
                {workspaces.length > 0 && <span className="tabular-nums opacity-75">{workspaces.length}</span>}
              </span>
              <button
                type="button"
                onClick={() => setWorkspaceModalOpen(true)}
                className="text-[11.5px] text-zinc-400 hover:text-zinc-100 cursor-pointer"
              >
                + 添加
              </button>
            </div>

            {workspaces.length === 0 ? (
              <button
                type="button"
                onClick={() => setWorkspaceModalOpen(true)}
                className="flex w-full items-center gap-2 rounded-xl border border-dashed border-white/[0.1] px-3 py-2.5 text-left text-xs text-zinc-500 transition-colors hover:border-white/[0.2] hover:text-zinc-300 cursor-pointer"
              >
                <FolderPlus className="h-3.5 w-3.5" />
                <span>添加工作区</span>
              </button>
            ) : (
              <div className="space-y-1.5">
                {workspaces.map((ws) => {
                  const wsChats = nonPinnedChats.filter((c) => c.workspaceId === ws.id);
                  if (searchNeedle && wsChats.length === 0) return null;
                  const wsNode = nodes.find((n) => n.id === ws.nodeId);
                  const collapsed = Boolean(collapsedWs[ws.id]);
                  const isDropOver = dragOverTarget === ws.id;
                  return (
                    <div
                      key={ws.id}
                      onDragOver={(e) => {
                        if (!draggingChatId && !e.dataTransfer.types.includes('text/ovis-chat-id')) return;
                        e.preventDefault();
                        e.dataTransfer.dropEffect = 'move';
                        if (dragOverTarget !== ws.id) setDragOverTarget(ws.id);
                      }}
                      onDragLeave={(e) => {
                        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
                        if (dragOverTarget === ws.id) setDragOverTarget(null);
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        const cid = e.dataTransfer.getData('text/ovis-chat-id') || draggingChatId;
                        setDragOverTarget(null);
                        setDraggingChatId(null);
                        if (cid) void moveChatToWorkspace(cid, ws.id);
                      }}
                      className={`space-y-0.5 rounded-xl transition-all duration-150 ${
                        isDropOver ? 'ovis-drop-active p-1 -mx-1' : ''
                      }`}
                    >
                      <div
                        className="group flex items-center justify-between gap-1 rounded-xl px-2 py-1.5 text-[12.5px] text-zinc-300 hover:bg-white/[0.045]"
                        title={`${wsNode?.name || ws.name}: ${ws.path}`}
                      >
                        <button
                          type="button"
                          onClick={() => setCollapsedWs((s) => ({ ...s, [ws.id]: !s[ws.id] }))}
                          aria-expanded={!collapsed}
                          className="flex min-w-0 flex-1 items-center gap-1.5 text-left cursor-pointer"
                        >
                          {collapsed ? (
                            <ChevronRight className="h-3 w-3 shrink-0 text-zinc-500" />
                          ) : (
                            <ChevronDown className="h-3 w-3 shrink-0 text-zinc-500" />
                          )}
                          {ws.learning ? <GraduationCap className="h-4 w-4 shrink-0 text-sky-400" /> :
                            <Folder className="h-3.5 w-3.5 shrink-0 text-sky-400/80" />}
                          <span className="truncate font-medium">{ws.name}</span>
                          {wsChats.length > 0 && !isDropOver && (
                            <span className="shrink-0 text-[11px] text-zinc-500 tabular-nums">{wsChats.length}</span>
                          )}
                          {isDropOver && (
                            <span className="ml-auto shrink-0 rounded-md bg-sky-400/20 px-1.5 py-0.5 text-[10.5px] font-medium text-sky-400">
                              松开加入
                            </span>
                          )}
                        </button>
                        <div className="flex shrink-0 items-center gap-0.5">
                          {ws.nodeId !== LOCAL_STUDY_NODE && (
                            <button
                              type="button"
                              aria-label={ws.learning ? '关闭学习模式' : '设为学习工作区'}
                              aria-pressed={!!ws.learning}
                              title={ws.learning ? '关闭学习模式' : '设为学习工作区'}
                              className={`shrink-0 whitespace-nowrap rounded p-1 cursor-pointer hover:bg-white/[0.1] ${ws.learning ? 'bg-sky-400/15 text-sky-400' : 'text-zinc-400 hover:text-zinc-100'}`}
                              onClick={async () => {
                                try {
                                  const { workspace, progress } = await api.setLearning(ws.id, !ws.learning);
                                  upsertWorkspaceLocal(workspace);
                                  showToast(progress ? `已启用陪练 · Week ${progress.week} Day ${progress.day}` : '已关闭学习模式');
                                } catch (err) { showToast((err as Error).message); }
                              }}
                            >
                              {ws.learning ? <Check className="h-3.5 w-3.5" /> : <GraduationCap className="h-3.5 w-3.5" />}
                            </button>
                          )}
                          <button
                            type="button"
                            aria-label={`在 ${ws.name} 新建对话`}
                            onClick={() => {
                              void createNewChat({ workspaceId: ws.id });
                              closeMobileMenu();
                            }}
                            title={`在 ${ws.name} 新建对话`}
                            className="rounded p-1 text-zinc-400 transition-colors hover:bg-white/[0.1] hover:text-zinc-100 cursor-pointer"
                          >
                            <Plus className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            aria-label={confirmDeleteWsId === ws.id ? `确认移除 ${ws.name}` : `移除工作区 ${ws.name}`}
                            onClick={async () => {
                              if (confirmDeleteWsId !== ws.id) {
                                setConfirmDeleteWsId(ws.id);
                                setTimeout(() => setConfirmDeleteWsId((cur) => (cur === ws.id ? null : cur)), 3200);
                                return;
                              }
                              setConfirmDeleteWsId(null);
                              try {
                                await api.deleteWorkspace(ws.id);
                                removeWorkspaceLocal(ws.id);
                                showToast(`已移除工作区 ${ws.name}`);
                              } catch (err) {
                                showToast(`移除失败: ${(err as Error).message}`);
                              }
                            }}
                            title={confirmDeleteWsId === ws.id ? '再次点击确认移除' : '移除工作区'}
                            className={`rounded transition-all cursor-pointer ${
                              confirmDeleteWsId === ws.id
                                ? 'bg-red-500/18 px-1.5 py-0.5 text-[11px] font-medium text-red-300 opacity-100 whitespace-nowrap'
                                : 'ovis-hover-actions p-1 text-zinc-500 opacity-0 hover:text-red-400 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100'
                            }`}
                          >
                            {confirmDeleteWsId === ws.id ? '确认' : <Trash2 className="h-3 w-3" />}
                          </button>
                        </div>
                      </div>

                      {!collapsed && (
                        <div className="ml-2.5 space-y-0.5 border-l border-white/[0.06] pl-2">
                          {wsChats.length === 0 ? (
                            <button
                              type="button"
                              onClick={() => {
                                void createNewChat({ workspaceId: ws.id });
                                closeMobileMenu();
                              }}
                              className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-[12px] text-zinc-500 transition-colors hover:bg-white/[0.045] hover:text-zinc-200 cursor-pointer"
                            >
                              <Plus className="h-3 w-3" />
                              <span>新建对话</span>
                            </button>
                          ) : (
                            wsChats.map(renderConversationRow)
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Ungrouped Conversations (also drop target to detach from workspace) */}
          <div
            onDragOver={(e) => {
              if (!draggingChatId && !e.dataTransfer.types.includes('text/ovis-chat-id')) return;
              const dragged = conversations.find((x) => x.id === draggingChatId);
              if (dragged && !dragged.workspaceId) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
              if (dragOverTarget !== '__ungrouped__') setDragOverTarget('__ungrouped__');
            }}
            onDragLeave={(e) => {
              if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
              if (dragOverTarget === '__ungrouped__') setDragOverTarget(null);
            }}
            onDrop={(e) => {
              e.preventDefault();
              const cid = e.dataTransfer.getData('text/ovis-chat-id') || draggingChatId;
              setDragOverTarget(null);
              setDraggingChatId(null);
              if (cid) void moveChatToWorkspace(cid, null);
            }}
            className={`rounded-xl transition-all duration-150 ${
              dragOverTarget === '__ungrouped__' ? 'ovis-drop-active p-1.5 -mx-1.5' : ''
            }`}
          >
            <div className="mb-1.5 flex items-center justify-between px-2 text-[11.5px] font-medium text-zinc-500">
              <span className="inline-flex items-center gap-1.5">
                <span>对话</span>
                {ungroupedChats.length > 0 && <span className="tabular-nums opacity-75">{ungroupedChats.length}</span>}
              </span>
              {dragOverTarget === '__ungrouped__' && (
                <span className="rounded-md bg-sky-400/20 px-1.5 py-0.5 text-[10.5px] font-medium text-sky-400">
                  松开移出
                </span>
              )}
            </div>
            {ungroupedChats.length === 0 ? (
              !searchNeedle && pinnedChats.length === 0 ? (
                <div className="px-2 py-2 text-xs text-zinc-600">暂无对话</div>
              ) : null
            ) : (
              <div className="space-y-0.5">{ungroupedChats.map(renderConversationRow)}</div>
            )}
          </div>
        </div>

        {/* Bottom Fleet Summary & Quick Connect Action */}
        <div className="mt-3 space-y-2 border-t border-white/[0.06] pt-3">
          {nodes.length > 0 && (
            <button
              type="button"
              aria-label="节点在线状态"
              title="查看节点在线状态"
              onClick={() => {
                setConfigSubTab('nodes');
                setTab('fleet');
                closeMobileMenu();
              }}
              className="flex w-full items-center justify-between rounded-lg px-2 py-1 text-[11px] text-zinc-500 transition-colors hover:bg-white/[0.04] hover:text-zinc-200 cursor-pointer"
            >
              <span className="inline-flex items-center gap-1.5">
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    nodes.some((n) => n.status === 'online') ? 'bg-emerald-400' : 'bg-zinc-500'
                  }`}
                />
              </span>
              <span className="tabular-nums text-zinc-400">
                {nodes.filter((n) => n.status === 'online').length} / {nodes.length}
              </span>
            </button>
          )}
          <Button variant="secondary" size="sm" className="w-full" onClick={() => setConnectOpen(true)} aria-label="连接新设备" title="连接新设备">
            <PlugZap className="h-3.5 w-3.5 text-sky-400" />
          </Button>
        </div>
          </>
        )}
      </aside>

      {/* Main Stage — keep ChatPage mounted across tab switches so drafts & scroll stay intact */}
      <main className="relative z-10 flex min-w-0 flex-1 flex-col overflow-hidden">
        <div className={tab === 'chat' ? 'h-full w-full' : 'hidden'}>
          <ChatPage
            onOpenConnect={() => setConnectOpen(true)}
            onOpenHistory={(nodeId, agent) => openRemoteHistory({ nodeId, agent })}
            onOpenSkills={openSkillLibrary}
            onOpenMobileMenu={() => setMobileMenuOpen(true)}
          />
        </div>
        {tab === 'fleet' && (
          <motion.div
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
            className="h-full w-full"
          >
            <Suspense fallback={null}>
              <FleetPage
                onOpenConnect={openConnect}
                onOpenMobileMenu={openMobileMenu}
              />
            </Suspense>
          </motion.div>
        )}
      </main>

      {tab === 'chat' && MeshDrawer && <MeshDrawer />}
      <Suspense fallback={null}>
        {connectOpen && <QuickConnectModal open={connectOpen} onClose={() => setConnectOpen(false)} />}
        {workspaceModalOpen && <WorkspaceModal open={workspaceModalOpen} onClose={() => setWorkspaceModalOpen(false)} />}
        {historyOpen && RemoteHistoryModal && (
          <RemoteHistoryModal
            open={historyOpen}
            onClose={() => setHistoryOpen(false)}
            initialNodeId={historyTarget.nodeId}
            initialAgent={historyTarget.agent}
          />
        )}
      </Suspense>
      {moveMenu && (() => {
        const targetChat = conversations.find((x) => x.id === moveMenu.chatId);
        if (!targetChat) return null;
        return (
          <div
            ref={moveMenuRef}
            style={{ left: moveMenu.x, top: moveMenu.y }}
            className="ovis-pop-panel fixed z-50 w-52 overflow-hidden rounded-xl p-1.5 select-none"
          >
            <button
              type="button"
              onClick={() => void togglePinChat(targetChat.id)}
              className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-xs text-zinc-200 transition-colors hover:bg-white/[0.06] cursor-pointer"
            >
              {targetChat.pinned ? (
                <>
                  <PinOff className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                  <span>取消置顶</span>
                </>
              ) : (
                <>
                  <Pin className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                  <span>置顶对话</span>
                </>
              )}
            </button>
            {workspaces.length > 0 && <div className="my-1 h-px bg-white/[0.07]" />}
            {workspaces.length > 0 && (
              <div className="px-2 py-1 text-[11px] font-medium text-zinc-500">移入工作区</div>
            )}
            <div className="max-h-56 space-y-0.5 overflow-y-auto">
              {workspaces.map((ws) => {
                const isCurrent = targetChat.workspaceId === ws.id;
                return (
                  <button
                    key={ws.id}
                    type="button"
                    onClick={() => void moveChatToWorkspace(targetChat.id, ws.id)}
                    className={`flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors cursor-pointer ${
                      isCurrent
                        ? 'ovis-active-row font-medium'
                        : 'text-zinc-300 hover:bg-white/[0.06] hover:text-zinc-100'
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <Folder className="h-3.5 w-3.5 shrink-0 text-sky-400/85" />
                      <span className="truncate">{ws.name}</span>
                    </span>
                    {isCurrent && <Check className="h-3.5 w-3.5 shrink-0 text-sky-400" />}
                  </button>
                );
              })}
            </div>
            {targetChat.workspaceId && (
              <>
                <div className="my-1 h-px bg-white/[0.07]" />
                <button
                  type="button"
                  onClick={() => void moveChatToWorkspace(targetChat.id, null)}
                  className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-xs text-zinc-400 transition-colors hover:bg-white/[0.06] hover:text-zinc-100 cursor-pointer"
                >
                  <FolderMinus className="h-3.5 w-3.5 shrink-0" />
                  <span>移出工作区</span>
                </button>
              </>
            )}
          </div>
        );
      })()}
      <ToastBanner message={toast} />
    </div>
  );
}
