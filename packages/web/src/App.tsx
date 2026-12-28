import { createDelegationDecoder, createMessageDecoder, LOCAL_STUDY_NODE, type WorkspaceRecord } from '@agenthub/shared';
import { useShallow } from 'zustand/react/shallow';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  Check,
  ChevronRight,
  Folder,
  FolderMinus,
  FolderPlus,
  GraduationCap,
  History,
  MessageSquare,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Pin,
  PinOff,
  PlugZap,
  Plus,
  Search,
  SlidersHorizontal,
  SquarePen,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import type { AgentType, ApprovalRecord, ConversationRecord, NodeCapacity, NodeRecord } from '@agenthub/shared';
import { api } from './api';
import { activityLabel, collectActivity } from './lib/activity';
import { expandMotion } from './lib/motion';
import { ActivityBadge, ActivitySignal } from './components/ActivityBadge';
import { createChatEventBuffer } from './lib/chat-events';
import { useAppStore, watchQueues, type NavTab } from './store';
import { ConversationRow, type ConversationActions } from './components/ConversationRow';
import { SheepLogo } from './components/SheepLogo';
import { Button, Modal, ToastBanner } from './components/ui/primitives';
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

function WorkspaceMode({ workspace }: { workspace: WorkspaceRecord }) {
  const [pending, setPending] = useState(false);
  const learning = !!workspace.learning;
  const action = learning ? '切换到工作区' : '切换到学习区';
  const position = 'col-start-2 row-start-1 grid size-7 place-items-center rounded-lg';
  if (workspace.nodeId === LOCAL_STUDY_NODE) {
    return (
      <span className={`${position} pointer-events-none bg-violet-400/10 text-violet-400`}>
        <GraduationCap className="size-[18px]" />
      </span>
    );
  }

  const toggle = async () => {
    const { upsertWorkspaceLocal, showToast } = useAppStore.getState();
    setPending(true);
    try {
      const { workspace: updated, progress } = await api.setLearning(workspace.id, !learning);
      upsertWorkspaceLocal(updated);
      showToast(updated.learning
        ? (progress ? `已启用陪练 · Week ${progress.week} Day ${progress.day}` : '已启用学习模式')
        : '已关闭学习模式');
    } catch (err) {
      showToast((err as Error).message);
    } finally {
      setPending(false);
    }
  };

  return (
    <button type="button" title={action} aria-label={`${workspace.name}：${action}`}
      aria-pressed={learning} aria-busy={pending} disabled={pending} onClick={toggle}
      className={`${position} ovis-workspace-mode relative shrink-0 cursor-pointer whitespace-nowrap disabled:cursor-wait ${learning ? 'text-violet-400' : 'text-sky-400'}`}>
      <Folder aria-hidden="true" className="col-start-1 row-start-1 size-4" />
      <GraduationCap aria-hidden="true" className="col-start-1 row-start-1 size-[18px]" />
    </button>
  );
}

function GroupRows({ collapsed, children }: { collapsed: boolean; children: ReactNode }) {
  const reduced = useReducedMotion();
  if (reduced) return collapsed ? null : children;
  return (
    <div inert={collapsed}>
      <AnimatePresence initial={false}>
        {!collapsed && <motion.div {...expandMotion} className="overflow-hidden">{children}</motion.div>}
      </AnimatePresence>
    </div>
  );
}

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
    upsertConversationLocal, removeConversationLocal, upsertApprovalLocal, setSseConnected, showToast,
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
  const [removeWithNotes, setRemoveWithNotes] = useState<{ workspace: WorkspaceRecord; count: number } | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const switchingTheme = useRef(false);
  const ThemeSymbol = theme === 'light' ? Sun : Moon;
  const triggerThemeToggle = useCallback(() => {
    if (switchingTheme.current) return;
    if (typeof document.startViewTransition !== 'function') {
      toggleTheme();
      return;
    }

    switchingTheme.current = true;
    const root = document.documentElement;
    let committed = false;
    const commitTheme = () => {
      if (committed) return;
      committed = true;
      toggleTheme();
    };
    const finish = () => {
      root.classList.remove('theme-reveal');
      switchingTheme.current = false;
    };
    try {
      const transition = document.startViewTransition(() => {
        // Capture the old page first, then commit the new palette and symbol together.
        root.classList.add('theme-reveal');
        flushSync(commitTheme);
      });
      // A skipped capture rejects ready, but the browser still runs the update.
      // A browser may also leave `finished` pending when a page is backgrounded.
      // Keep the visual class and click guard from getting stuck in that case.
      const safetyTimer = window.setTimeout(finish, 1_200);
      void transition.finished.catch(() => {}).finally(() => {
        window.clearTimeout(safetyTimer);
        finish();
      });
    } catch {
      // Some desktop browsers expose the API but reject a capture. Apply the
      // theme synchronously so the control remains useful across browsers.
      commitTheme();
      finish();
    }
  }, [toggleTheme]);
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

  const removeWorkspace = async (ws: WorkspaceRecord, deleteNotes = false) => {
    setRemoveWithNotes(null);
    try {
      await api.deleteWorkspace(ws.id, deleteNotes);
      removeWorkspaceLocal(ws.id);
      showToast(`已移除工作区 ${ws.name}`);
    } catch (err) {
      const count = (err as { data?: { remainingNotes?: number } }).data?.remainingNotes;
      if (count) setRemoveWithNotes({ workspace: ws, count });
      else showToast(`移除失败: ${(err as Error).message}`);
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

  const openRemoteHistory = useCallback((nodeId?: string, agent?: AgentType) => {
    const { conversations, activeChatId } = useAppStore.getState();
    const activeConv = conversations.find((c) => c.id === activeChatId);
    setHistoryTarget({
      nodeId: nodeId ?? activeConv?.nodeId,
      agent: agent ?? activeConv?.agent,
    });
    setHistoryOpen(true);
  }, []);

  useEffect(() => {
    void refreshAll();
    const es = new EventSource('/api/events?delta=1&delegationDelta=1');
    let decode = createMessageDecoder();
    let decodeDelegation = createDelegationDecoder();
    const buffer = createChatEventBuffer();

    es.onopen = () => {
      decode = createMessageDecoder();
      decodeDelegation = createDelegationDecoder();
      buffer.reset();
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
        if (msg.type === 'node.capacity') buffer.capacity(msg.payload as NodeCapacity);
        if (msg.type === 'node.updated') upsertNodeLocal(msg.payload as NodeRecord);
        if (msg.type === 'workspace.updated') upsertWorkspaceLocal(msg.payload as WorkspaceRecord);
        if (msg.type === 'conversation.updated') buffer.conversation(msg.payload as ConversationRecord);
        if (msg.type === 'message.updated') {
          const payload = decode(msg.payload as Parameters<typeof decode>[0]);
          if (payload) buffer.message(payload);
        }
        if (msg.type === 'delegation.updated') {
          const payload = decodeDelegation(msg.payload as Parameters<typeof decodeDelegation>[0]);
          if (payload) buffer.delegation(payload);
        }
        if (msg.type === 'approval.updated') upsertApprovalLocal(msg.payload as ApprovalRecord);
      } catch {}
    };
    return () => {
      buffer.reset();
      es.close();
    };
  }, [
    refreshAll,
    syncCapacity,
    setSseConnected,
    upsertNodeLocal,
    upsertWorkspaceLocal,
    upsertApprovalLocal,
  ]);

  const runningPeers = useAppStore(useShallow(state => state.delegations
    .filter(task => task.status === 'running' && !state.waitingPeers[task.id]).map(task => task.conversationId)));
  const activity = useMemo(() => collectActivity(conversations, runningChatIds, waitingChats, waitingPeers, runningPeers),
    [conversations, runningChatIds, waitingChats, waitingPeers, runningPeers]);
  const railActivity = activityLabel(activity.total);

  const rowActions = useMemo<ConversationActions>(() => ({
    select(id) {
      setTab('chat');
      void setActiveChatId(id);
      setMobileMenuOpen(false);
    },
    drag(id) {
      setDraggingChatId(id);
      if (id) setMoveMenu(null);
      else setDragOverTarget(null);
    },
    menu(chatId, clientX, clientY) {
      const menuWidth = 208;
      const estHeight = Math.min(320, (workspaces.length + 2) * 36 + 24);
      const x = Math.max(8, Math.min(clientX, window.innerWidth - menuWidth - 8));
      const y = Math.max(8, Math.min(clientY, window.innerHeight - estHeight - 8));
      setMoveMenu({ chatId, x, y });
    },
    async pin(chatId) {
      const conv = useAppStore.getState().conversations.find(c => c.id === chatId);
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
    },
    rename(id, title) {
      setRenamingId(id);
      setRenameDraft(title);
    },
    async commit(chatId, title) {
      const clean = title.trim();
      setRenamingId(null);
      if (!clean) return;
      try {
        const { conversation } = await api.updateChat(chatId, { title: clean });
        upsertConversationLocal(conversation);
        showToast('已重命名对话');
      } catch (err) {
        showToast(`重命名失败: ${(err as Error).message}`);
      }
    },
    async remove(id, confirmed) {
      if (!confirmed) {
        setConfirmDeleteChatId(id);
        setTimeout(() => setConfirmDeleteChatId(cur => cur === id ? null : cur), 3200);
        return;
      }
      setConfirmDeleteChatId(null);
      try {
        await api.deleteChat(id);
        removeConversationLocal(id);
        showToast('已删除对话');
      } catch (err) {
        showToast(`删除失败: ${(err as Error).message}`);
      }
    },
  }), [workspaces.length, setTab, setActiveChatId, upsertConversationLocal, removeConversationLocal, showToast]);

  const pendingApprovals = useMemo(() => {
    const counts = new Map<string, number>();
    for (const a of approvals) {
      if (a.status === 'pending') counts.set(a.conversationId, (counts.get(a.conversationId) ?? 0) + 1);
    }
    return counts;
  }, [approvals]);
  const nodeNames = useMemo(() => new Map(nodes.map(n => [n.id, n.name])), [nodes]);

  const renderConversationRow = (c: ConversationRecord) => {
    const active = tab === 'chat' && activeChatId === c.id;
    const isRunning = activity.byChat.has(c.id);
    const waitLabel = activity.byChat.get(c.id) ?? '';
    return (
      <ConversationRow key={c.id} id={c.id} title={c.title} agent={c.agent} nodeName={nodeNames.get(c.nodeId)}
        pinned={!!c.pinned} active={active} isDragging={draggingChatId === c.id}
        isUnread={!active && !isRunning && !!unreadChatIds[c.id]} isRunning={isRunning} waitLabel={waitLabel}
        pendingApprovals={pendingApprovals.get(c.id) ?? 0} canAssignWorkspace={!!(workspaces.length || c.workspaceId)}
        confirming={confirmDeleteChatId === c.id} renameDraft={renamingId === c.id ? renameDraft : undefined}
        actions={rowActions} />
    );
  };

  const searchNeedle = chatSearch.trim().toLowerCase();
  const filteredConversations = searchNeedle
    ? conversations.filter((c) => {
        const nodeName = nodeNames.get(c.nodeId) || '';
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
    <div className="ambient-mesh relative flex h-screen w-screen overflow-hidden bg-[var(--ovis-canvas)] text-zinc-100">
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
        className={`ovis-rail fixed inset-y-0 left-0 z-40 flex h-full shrink-0 flex-col border-r border-white/[0.06] select-none caret-transparent md:relative md:z-10 md:translate-x-0 ${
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
                aria-description={railActivity || undefined}
                title={railActivity || '展开侧边栏'}
                className="ovis-pill-surface relative flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-xl whitespace-nowrap text-zinc-200"
              >
                <PanelLeftOpen className="h-4 w-4" />
                {railActivity && <span className={`ovis-activity absolute -right-1 -bottom-1 flex rounded-md bg-[var(--ovis-rail)] p-0.5 ${activity.total.running ? 'text-sky-400' : 'text-amber-400'}`}>
                  <ActivitySignal />
                </span>}
              </button>

              <button
                type="button"
                aria-label="新建对话"
                onClick={() => void createNewChat()}
                title="新建对话"
                className="ovis-pill-surface flex h-9 w-9 items-center justify-center rounded-xl text-zinc-300 hover:text-white cursor-pointer"
              >
                <SquarePen className="h-4 w-4" />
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

              <div className="my-1.5 h-px w-6 ovis-divider-v" />

              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = tab === item.key;
                return (
                  <button
                    key={item.key}
                    type="button"
                    aria-label={item.label}
                    aria-pressed={active}
                    onClick={() => setTab(item.key)}
                    title={item.label}
                    className={`relative flex h-9 w-9 items-center justify-center rounded-xl transition-colors cursor-pointer ${
                      active
                        ? 'ovis-active-rail-pill'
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
                onClick={triggerThemeToggle}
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
            <div className="mb-4 flex items-center justify-between px-1.5">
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
                  onClick={triggerThemeToggle}
                  title={theme === 'dark' ? '切换浅色主题' : '切换深色主题'}
                  className="flex size-8 shrink-0 items-center justify-center whitespace-nowrap rounded-lg text-zinc-400 transition-colors hover:bg-white/[0.07] hover:text-zinc-100 cursor-pointer"
                >
                  {theme === 'dark' ? <Sun className="size-4" /> : <Moon className="size-4" />}
                </button>
                <button
                  type="button"
                  aria-label="收起侧边栏"
                  onClick={() => {
                    if (mobileMenuOpen) closeMobileMenu();
                    else toggleSidebar();
                  }}
                  title="收起侧边栏"
                  className="flex size-8 shrink-0 items-center justify-center whitespace-nowrap rounded-lg text-zinc-400 transition-colors hover:bg-white/[0.07] hover:text-zinc-100 cursor-pointer"
                >
                  <PanelLeftClose className="size-4" />
                </button>
              </div>
            </div>

        {/* Segmented Top Navigation (2 Tabs: 对话 / 设备管理) */}
        <div className="ovis-tonal-well mb-3 grid grid-cols-2 gap-1 rounded-xl p-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = tab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  setTab(item.key);
                  closeMobileMenu();
                }}
                className={`relative flex h-8 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-lg text-[13px] font-medium transition-colors cursor-pointer ${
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
                <Icon className="relative z-10 size-4" />
                <span className="relative z-10">{item.label}</span>
              </button>
            );
          })}
        </div>

        {/* Quick Primary Actions: New Chat + Remote History */}
        <div className="mb-2 flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              void createNewChat();
              closeMobileMenu();
            }}
            className="flex h-9 flex-1 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-xl bg-zinc-100 px-3 text-[13px] font-medium text-zinc-950 transition-colors hover:bg-white cursor-pointer"
          >
            <SquarePen className="size-4" />
            <span>新建对话</span>
          </button>
          <button
            type="button"
            onClick={() => {
              openRemoteHistory();
              closeMobileMenu();
            }}
            title="历史对话"
            className="ovis-pill-surface inline-flex h-9 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl px-3 text-[13px] text-zinc-300 hover:text-zinc-100 cursor-pointer"
          >
            <History className="size-4" />
            <span>历史</span>
          </button>
        </div>

        {/* Sidebar Conversation Search */}
        <div className="ovis-search mb-4 flex h-9 shrink-0 items-center gap-2 rounded-xl px-3">
          <Search className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
          <input
            type="text"
            value={chatSearch}
            onChange={(e) => setChatSearch(e.target.value)}
            placeholder="搜索对话"
            aria-label="搜索对话"
            className="min-w-0 flex-1 bg-transparent text-[13px] text-zinc-100 placeholder:text-zinc-500 outline-none select-text caret-auto"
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
                aria-expanded={!pinnedCollapsed}
                className="mb-1.5 flex w-full shrink-0 items-center gap-1.5 px-2 text-left text-xs font-medium whitespace-nowrap text-zinc-500 hover:text-zinc-300 cursor-pointer"
              >
                <ChevronRight className="ovis-disclosure size-3 shrink-0" />
                <span>已置顶</span>
                <span className="tabular-nums">{pinnedChats.length}</span>
                {pinnedCollapsed && <ActivityBadge counts={activity.pinned} />}
              </button>
              <GroupRows collapsed={pinnedCollapsed}>
                <div className="space-y-0.5">{pinnedChats.map(renderConversationRow)}</div>
              </GroupRows>
            </div>
          )}

          {/* Workspaces Section */}
          <div>
            <div className="mb-1.5 flex items-center justify-between px-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-500">
                <span>工作区</span>
                {workspaces.length > 0 && <span className="tabular-nums">{workspaces.length}</span>}
              </span>
              {workspaces.length > 0 && (
                <button
                  type="button"
                  onClick={() => setWorkspaceModalOpen(true)}
                  className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-1.5 text-xs text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-100 cursor-pointer"
                >
                  <Plus className="size-3.5" />添加
                </button>
              )}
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
                        className="group grid grid-cols-[1rem_1.75rem_minmax(0,1fr)_auto] items-center rounded-xl px-2 py-1 text-[12.5px] text-zinc-300 transition-colors hover:bg-white/[0.045]"
                        title={`${wsNode?.name || ws.name}: ${ws.path}`}
                      >
                        <button
                          type="button"
                          onClick={() => setCollapsedWs((s) => ({ ...s, [ws.id]: !s[ws.id] }))}
                          aria-expanded={!collapsed}
                          className="col-span-3 col-start-1 row-start-1 flex h-7 min-w-0 shrink-0 cursor-pointer items-center gap-1.5 pr-1 text-left whitespace-nowrap"
                        >
                          <ChevronRight className="ovis-disclosure mr-8 size-3 shrink-0 text-zinc-500" />
                          <span className="truncate font-medium">{ws.name}</span>
                          {collapsed && !isDropOver && activity.byWorkspace.has(ws.id) ? (
                            <ActivityBadge counts={activity.byWorkspace.get(ws.id)} />
                          ) : wsChats.length > 0 && !isDropOver && (
                            <span className="shrink-0 text-[11px] text-zinc-500 tabular-nums">{wsChats.length}</span>
                          )}
                          {isDropOver && (
                            <span className="ml-auto shrink-0 rounded-md bg-sky-400/20 px-1.5 py-0.5 text-[10.5px] font-medium text-sky-400">
                              松开加入
                            </span>
                          )}
                        </button>
                        <WorkspaceMode workspace={ws} />
                        <div className="col-start-4 row-start-1 flex shrink-0 items-center gap-0.5">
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
                            onClick={() => {
                              if (confirmDeleteWsId !== ws.id) {
                                setConfirmDeleteWsId(ws.id);
                                setTimeout(() => setConfirmDeleteWsId((cur) => (cur === ws.id ? null : cur)), 3200);
                                return;
                              }
                              setConfirmDeleteWsId(null);
                              void removeWorkspace(ws);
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

                      <GroupRows collapsed={collapsed}>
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
                      </GroupRows>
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
            <div className="mb-1.5 flex items-center justify-between px-2 text-xs font-medium text-zinc-500">
              <span className="inline-flex items-center gap-1.5">
                <span>对话</span>
                {ungroupedChats.length > 0 && <span className="tabular-nums">{ungroupedChats.length}</span>}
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
        <div className="mt-3 flex shrink-0 items-center gap-2 border-t border-white/[0.06] pt-3">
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
              className="flex h-9 shrink-0 items-center gap-2 whitespace-nowrap rounded-lg px-2 text-xs text-zinc-500 transition-colors hover:bg-white/[0.04] hover:text-zinc-200 cursor-pointer"
            >
              <span className="inline-flex items-center gap-1.5">
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    nodes.some((n) => n.status === 'online') ? 'bg-emerald-400' : 'bg-zinc-500'
                  }`}
                />
                在线
              </span>
              <span className="tabular-nums text-zinc-400">
                {nodes.filter((n) => n.status === 'online').length} / {nodes.length}
              </span>
            </button>
          )}
          <Button variant="secondary" size="sm" className="h-9 flex-1 rounded-xl" onClick={() => setConnectOpen(true)} aria-label="连接新设备" title="连接新设备">
            <PlugZap className="size-4 text-sky-400" />连接设备
          </Button>
        </div>
          </>
        )}
      </aside>

      {/* Main Stage — keep ChatPage mounted across tab switches so drafts & scroll stay intact */}
      <main className="relative z-10 flex min-w-0 flex-1 flex-col overflow-hidden">
        <div className={tab === 'chat' ? 'h-full w-full' : 'hidden'}>
          <ChatPage
            onOpenConnect={openConnect}
            onOpenHistory={openRemoteHistory}
            onOpenSkills={openSkillLibrary}
            onOpenMobileMenu={openMobileMenu}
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
      {removeWithNotes && (
        <Modal open title="移除工作区" onClose={() => setRemoveWithNotes(null)} maxWidth="max-w-sm">
          <p className="break-words text-sm leading-6 text-zinc-300">
            「{removeWithNotes.workspace.name}」中的 {removeWithNotes.count} 篇笔记将一并删除。对话会保留。
          </p>
          <div className="mt-5 flex justify-end gap-2">
            <Button onClick={() => setRemoveWithNotes(null)}>取消</Button>
            <Button variant="danger" onClick={() => void removeWorkspace(removeWithNotes.workspace, true)}>
              移除并删除笔记
            </Button>
          </div>
        </Modal>
      )}
      <Suspense fallback={null}>
        <AnimatePresence>
          {connectOpen && <QuickConnectModal key="connect" open={connectOpen} onClose={() => setConnectOpen(false)} />}
          {workspaceModalOpen && <WorkspaceModal key="workspace" open={workspaceModalOpen} onClose={() => setWorkspaceModalOpen(false)} />}
          {historyOpen && RemoteHistoryModal && (
            <RemoteHistoryModal key="history"
              open={historyOpen}
              onClose={() => setHistoryOpen(false)}
              initialNodeId={historyTarget.nodeId}
              initialAgent={historyTarget.agent}
            />
          )}
        </AnimatePresence>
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
              onClick={() => rowActions.pin(targetChat.id)}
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
            {workspaces.length > 0 && <div className="my-1 h-px ovis-divider-v" />}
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
                      <Folder className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                      <span className="truncate">{ws.name}</span>
                    </span>
                    {isCurrent && <Check className="h-3.5 w-3.5 shrink-0 text-sky-400" />}
                  </button>
                );
              })}
            </div>
            {targetChat.workspaceId && (
              <>
                <div className="my-1 h-px ovis-divider-v" />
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
      <ThemeSymbol className="theme-symbol" fill="currentColor" strokeWidth={1.75} aria-hidden="true" />
      <ToastBanner message={toast} />
    </div>
  );
}
