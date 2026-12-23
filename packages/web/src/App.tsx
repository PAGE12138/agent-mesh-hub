import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  ChevronDown,
  ChevronRight,
  Folder,
  FolderPlus,
  History,
  Loader2,
  MessageSquare,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  PlugZap,
  Plus,
  SlidersHorizontal,
  Sun,
  Trash2,
} from 'lucide-react';
import type { AgentType, ApprovalRecord, ChatMessageRecord, ConversationRecord, DelegationRecord, NodeRecord } from '@agenthub/shared';
import { api } from './api';
import { useAppStore, type NavTab } from './store';
import { SheepLogo } from './components/SheepLogo';
import { Button, ToastBanner } from './components/ui/primitives';
import { ChatPage } from './pages/ChatPage';

const FleetPage = lazy(() => import('./pages/FleetPage').then((m) => ({ default: m.FleetPage })));
const MeshDrawer = lazy(() => import('./components/MeshDrawer').then((m) => ({ default: m.MeshDrawer })));
const QuickConnectModal = lazy(() =>
  import('./components/QuickConnectModal').then((m) => ({ default: m.QuickConnectModal })),
);
const RemoteHistoryModal = lazy(() =>
  import('./components/RemoteHistoryModal').then((m) => ({ default: m.RemoteHistoryModal })),
);
const WorkspaceModal = lazy(() => import('./components/WorkspaceModal').then((m) => ({ default: m.WorkspaceModal })));

const NAV_ITEMS: { key: NavTab; label: string; icon: typeof MessageSquare }[] = [
  { key: 'chat', label: '对话', icon: MessageSquare },
  { key: 'fleet', label: '配置', icon: SlidersHorizontal },
];

function formatSidebarDate(ts: number): string {
  if (!ts) return '';
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function App() {
  const {
    tab,
    setTab,
    setConfigSubTab,
    openSkillLibrary,
    theme,
    toggleTheme,
    sidebarCollapsed,
    toggleSidebar,
    nodes,
    workspaces,
    conversations,
    runningChatIds,
    unreadChatIds,
    approvals,
    activeChatId,
    setActiveChatId,
    createNewChat,
    toast,
    refreshAll,
    upsertNodeLocal,
    removeWorkspaceLocal,
    upsertConversationLocal,
    removeConversationLocal,
    upsertMessageLocal,
    upsertMessagesBatchLocal,
    upsertDelegationLocal,
    upsertApprovalLocal,
    sseConnected,
    setSseConnected,
    showToast,
  } = useAppStore();

  const [connectOpen, setConnectOpen] = useState(false);
  const [workspaceModalOpen, setWorkspaceModalOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyTarget, setHistoryTarget] = useState<{ nodeId?: string; agent?: AgentType }>({});
  const [collapsedWs, setCollapsedWs] = useState<Record<string, boolean>>({});
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [confirmDeleteChatId, setConfirmDeleteChatId] = useState<string | null>(null);
  const [confirmDeleteWsId, setConfirmDeleteWsId] = useState<string | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const hasConnectedOnceRef = useRef(false);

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
    const es = new EventSource('/api/events');
    const pendingStreamingMsgs = new Map<string, ChatMessageRecord>();
    let flushTimer: number | null = null;

    const flushStreamingMsgs = () => {
      flushTimer = null;
      if (pendingStreamingMsgs.size === 0) return;
      const batch = Array.from(pendingStreamingMsgs.values());
      pendingStreamingMsgs.clear();
      upsertMessagesBatchLocal(batch);
    };

    es.onopen = () => {
      setSseConnected(true);
      if (hasConnectedOnceRef.current) {
        void refreshAll();
      } else {
        hasConnectedOnceRef.current = true;
      }
    };
    es.onerror = () => {
      setSseConnected(false);
    };
    es.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data) as { type: string; payload: unknown };
        if (msg.type === 'node.updated') upsertNodeLocal(msg.payload as NodeRecord);
        if (msg.type === 'conversation.updated') upsertConversationLocal(msg.payload as ConversationRecord);
        if (msg.type === 'message.updated') {
          const payload = msg.payload as ChatMessageRecord;
          if (payload.status === 'streaming') {
            pendingStreamingMsgs.set(payload.id, payload);
            if (flushTimer === null) {
              flushTimer = window.setTimeout(flushStreamingMsgs, 64);
            }
          } else {
            pendingStreamingMsgs.delete(payload.id);
            upsertMessageLocal(payload);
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
    setSseConnected,
    upsertNodeLocal,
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

  const renderConversationRow = (c: ConversationRecord) => {
    const active = tab === 'chat' && activeChatId === c.id;
    const node = nodes.find((n) => n.id === c.nodeId);
    const isRenaming = renamingId === c.id;
    const isRunning = Boolean(runningChatIds[c.id]);
    const isUnread = !active && !isRunning && Boolean(unreadChatIds[c.id]);
    const pendingApprovals = approvals.filter((a) => a.conversationId === c.id && a.status === 'pending').length;

    return (
      <div
        key={c.id}
        role="button"
        tabIndex={isRenaming ? -1 : 0}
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
        className={`group flex cursor-pointer items-center justify-between gap-1.5 rounded-xl px-2.5 py-2 transition-all duration-150 ${
          isUnread
            ? 'chat-unread-ring text-zinc-100'
            : active
              ? 'ovis-active-rail-pill bg-white/[0.085] pl-3 text-zinc-100'
              : 'text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200'
        }`}
      >
        <div className="min-w-0 flex-1">
          {isRenaming ? (
            <input
              autoFocus
              className="w-full rounded-md border border-sky-400/50 bg-black/60 px-1.5 py-0.5 text-[12px] text-zinc-100 outline-none select-text caret-auto"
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
            <>
              <div className="flex items-center gap-1.5">
                {isRunning && (
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-sky-400" />
                )}
                <div className="truncate text-[12.5px] font-medium">{c.title}</div>
                {pendingApprovals > 0 && (
                  <span
                    className="h-2 w-2 shrink-0 rounded-full bg-amber-400 animate-pulse"
                    title={`有 ${pendingApprovals} 项待审批权限请求`}
                  />
                )}
              </div>
              <div className="font-mono-code mt-0.5 truncate text-[11px] text-zinc-500">
                {node?.name || c.nodeId} · {c.agent}
              </div>
              <div className="font-mono-code mt-0.5 flex items-center gap-1.5 text-[11px] text-zinc-500 tabular-nums">
                <span>{formatSidebarDate(c.updatedAt)}</span>
                {isRunning && <span className="text-sky-400">运行中</span>}
              </div>
            </>
          )}
        </div>

        {!isRenaming && (
          <div className="ovis-hover-actions flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100 focus-within:opacity-100">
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

  const ungroupedChats = conversations.filter(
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
        <div className="mb-4 flex items-center gap-1.5">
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

        {/* Workspaces & Grouped Conversations */}
        <div className="flex-1 space-y-4 overflow-y-auto pr-0.5">
          {/* Workspaces Section */}
          <div>
            <div className="mb-1.5 flex items-center justify-between px-2">
              <span className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">工作区</span>
              <button
                type="button"
                onClick={() => setWorkspaceModalOpen(true)}
                className="text-[11px] text-zinc-400 hover:text-zinc-100 cursor-pointer"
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
                <span>添加任意服务器的项目目录</span>
              </button>
            ) : (
              <div className="space-y-2">
                {workspaces.map((ws) => {
                  const wsChats = conversations.filter((c) => c.workspaceId === ws.id);
                  const wsNode = nodes.find((n) => n.id === ws.nodeId);
                  const collapsed = Boolean(collapsedWs[ws.id]);
                  return (
                    <div key={ws.id} className="space-y-0.5">
                      <div
                        className="group flex items-center justify-between gap-1 rounded-lg px-2 py-1.5 text-xs text-zinc-300 hover:bg-white/[0.04]"
                        title={`${wsNode?.name || ws.nodeId}:${ws.path}`}
                      >
                        <button
                          type="button"
                          onClick={() => setCollapsedWs((s) => ({ ...s, [ws.id]: !s[ws.id] }))}
                          className="flex min-w-0 flex-1 items-center gap-1.5 text-left cursor-pointer"
                        >
                          {collapsed ? (
                            <ChevronRight className="h-3 w-3 shrink-0 text-zinc-500" />
                          ) : (
                            <ChevronDown className="h-3 w-3 shrink-0 text-zinc-500" />
                          )}
                          <Folder className="h-3.5 w-3.5 shrink-0 text-sky-400/80" />
                          <span className="truncate font-medium">{ws.name}</span>
                          <span className="font-mono-code truncate text-[11px] text-zinc-500">
                            {wsNode?.id || ws.nodeId}
                          </span>
                        </button>
                        <div className="flex shrink-0 items-center gap-0.5">
                          <button
                            type="button"
                            aria-label={`在 ${ws.name} 新建对话`}
                            onClick={() => {
                              void createNewChat({ workspaceId: ws.id });
                              closeMobileMenu();
                            }}
                            title={`在 ${ws.name} (${ws.path}) 新建对话`}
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
                        <div className="ml-3 space-y-0.5 border-l border-white/[0.06] pl-2">
                          {wsChats.length === 0 ? (
                            <button
                              type="button"
                              onClick={() => {
                                void createNewChat({ workspaceId: ws.id });
                                closeMobileMenu();
                              }}
                              className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-[11.5px] text-zinc-500 transition-colors hover:bg-white/[0.04] hover:text-zinc-200 cursor-pointer"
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

          {/* Ungrouped Conversations */}
          <div>
            <div className="mb-1.5 px-2 text-[11px] font-medium uppercase tracking-wider text-zinc-500">
              {workspaces.length > 0 ? '未归类对话' : '最近对话'}
            </div>
            {ungroupedChats.length === 0 ? (
              <div className="px-2 py-2 text-xs text-zinc-600">暂无对话</div>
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
                <span>节点在线</span>
              </span>
              <span className="font-mono-code tabular-nums text-zinc-400">
                {nodes.filter((n) => n.status === 'online').length} / {nodes.length}
              </span>
            </button>
          )}
          <Button variant="secondary" size="sm" className="w-full" onClick={() => setConnectOpen(true)}>
            <PlugZap className="h-3.5 w-3.5 text-sky-400" /> 连接新设备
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
                onOpenConnect={() => setConnectOpen(true)}
                onOpenMobileMenu={() => setMobileMenuOpen(true)}
              />
            </Suspense>
          </motion.div>
        )}
      </main>

      <Suspense fallback={null}>
        {tab === 'chat' && <MeshDrawer />}
        {connectOpen && <QuickConnectModal open={connectOpen} onClose={() => setConnectOpen(false)} />}
        {workspaceModalOpen && <WorkspaceModal open={workspaceModalOpen} onClose={() => setWorkspaceModalOpen(false)} />}
        {historyOpen && (
          <RemoteHistoryModal
            open={historyOpen}
            onClose={() => setHistoryOpen(false)}
            initialNodeId={historyTarget.nodeId}
            initialAgent={historyTarget.agent}
          />
        )}
      </Suspense>
      <ToastBanner message={toast} />
    </div>
  );
}
