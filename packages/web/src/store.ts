import { create } from 'zustand';
import type {
  AgentType,
  ApprovalRecord,
  ChatAttachment,
  ChatMessageRecord,
  ConversationRecord,
  DelegationRecord,
  MentionRef,
  ModelOption,
  NodeRecord,
  PermissionMode,
  WorkspaceRecord,
} from '@agenthub/shared';
import { api } from './api';

export interface QueuedMessage {
  id: string;
  content: string;
  attachments: ChatAttachment[];
  mentions: MentionRef[];
  nodeId: string;
  agent: AgentType;
  model: string;
  cwd: string;
  createdAt: number;
}

export type NavTab = 'chat' | 'fleet';
export type ThemeMode = 'dark' | 'light';

export interface CachedModelsEntry {
  models: ModelOption[];
  live: boolean;
  loading: boolean;
}

function readInitialTheme(): ThemeMode {
  try {
    const saved = localStorage.getItem('agenthub_theme');
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {}
  return 'dark';
}

function readInitialSidebarCollapsed(): boolean {
  try {
    return localStorage.getItem('agenthub_sidebar_collapsed') === '1';
  } catch {}
  return false;
}

const initialTheme = readInitialTheme();
if (typeof document !== 'undefined') {
  document.documentElement.dataset.theme = initialTheme;
}

interface AppState {
  tab: NavTab;
  theme: ThemeMode;
  sidebarCollapsed: boolean;
  nodes: NodeRecord[];
  workspaces: WorkspaceRecord[];
  conversations: ConversationRecord[];
  activeChatId: string | null;
  messagesByChat: Record<string, ChatMessageRecord[]>;
  queuedByChat: Record<string, QueuedMessage[]>;
  delegations: DelegationRecord[];
  approvals: ApprovalRecord[];
  selectedDelegationId: string | null;
  meshDrawerOpen: boolean;
  modelsCache: Record<string, CachedModelsEntry>;
  toast: string | null;

  setTab: (tab: NavTab) => void;
  setTheme: (theme: ThemeMode) => void;
  toggleTheme: () => void;
  toggleSidebar: () => void;
  setMeshDrawerOpen: (open: boolean) => void;
  openDelegationDrawer: (id?: string) => void;
  loadNodeModels: (nodeId: string, agent: AgentType, forceRefresh?: boolean) => Promise<void>;
  setActiveChatId: (id: string | null) => Promise<void>;
  setSelectedDelegationId: (id: string | null) => void;
  showToast: (msg: string) => void;

  refreshAll: () => Promise<void>;
  createNewChat: (opts?: {
    workspaceId?: string | null;
    nodeId?: string;
    agent?: AgentType;
    model?: string;
    cwd?: string;
    permissionMode?: PermissionMode;
  }) => Promise<ConversationRecord | null>;
  upsertNodeLocal: (node: NodeRecord) => void;
  removeNodeLocal: (id: string) => void;
  upsertWorkspaceLocal: (ws: WorkspaceRecord) => void;
  removeWorkspaceLocal: (id: string) => void;
  upsertConversationLocal: (conv: ConversationRecord) => void;
  removeConversationLocal: (id: string) => void;
  setMessagesLocal: (chatId: string, messages: ChatMessageRecord[]) => void;
  upsertMessageLocal: (msg: ChatMessageRecord) => void;
  enqueueMessage: (chatId: string, item: QueuedMessage) => void;
  shiftQueuedMessage: (chatId: string) => QueuedMessage | null;
  removeQueuedMessage: (chatId: string, itemId: string) => void;
  upsertDelegationLocal: (d: DelegationRecord) => void;
  upsertApprovalLocal: (a: ApprovalRecord) => void;
}

export const useAppStore = create<AppState>((set, get) => ({
  tab: 'chat',
  theme: initialTheme,
  sidebarCollapsed: readInitialSidebarCollapsed(),
  nodes: [],
  workspaces: [],
  conversations: [],
  activeChatId: null,
  messagesByChat: {},
  queuedByChat: {},
  delegations: [],
  approvals: [],
  selectedDelegationId: null,
  meshDrawerOpen: false,
  modelsCache: {},
  toast: null,

  setTab: (tab) => set({ tab }),

  setMeshDrawerOpen: (meshDrawerOpen) => set({ meshDrawerOpen }),

  openDelegationDrawer: (id) =>
    set((s) => ({
      meshDrawerOpen: true,
      selectedDelegationId: id ?? s.selectedDelegationId,
    })),

  setTheme: (theme) => {
    try {
      localStorage.setItem('agenthub_theme', theme);
    } catch {}
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.theme = theme;
    }
    set({ theme });
  },

  toggleTheme: () => {
    const next: ThemeMode = get().theme === 'dark' ? 'light' : 'dark';
    get().setTheme(next);
  },

  toggleSidebar: () => {
    const next = !get().sidebarCollapsed;
    try {
      localStorage.setItem('agenthub_sidebar_collapsed', next ? '1' : '0');
    } catch {}
    set({ sidebarCollapsed: next });
  },

  loadNodeModels: async (nodeId, agent, forceRefresh = false) => {
    if (!nodeId) return;
    const key = `${nodeId}:${agent}`;
    const existing = get().modelsCache[key];
    if (!forceRefresh && existing && (existing.loading || existing.models.length > 0)) {
      return;
    }
    set((s) => ({
      modelsCache: {
        ...s.modelsCache,
        [key]: {
          models: existing?.models || [],
          live: existing?.live || false,
          loading: true,
        },
      },
    }));
    try {
      const res = await api.listNodeModels(nodeId, agent, forceRefresh);
      set((s) => ({
        modelsCache: {
          ...s.modelsCache,
          [key]: { models: res.models, live: res.live, loading: false },
        },
      }));
    } catch {
      set((s) => ({
        modelsCache: {
          ...s.modelsCache,
          [key]: {
            models: existing?.models || [],
            live: existing?.live || false,
            loading: false,
          },
        },
      }));
    }
  },

  setActiveChatId: async (id) => {
    set({ activeChatId: id });
    if (!id) return;
    try {
      const { conversation, messages } = await api.getChatMessages(id);
      set((s) => ({
        conversations: s.conversations.map((c) => (c.id === conversation.id ? conversation : c)),
        messagesByChat: { ...s.messagesByChat, [id]: messages },
      }));
    } catch {}
  },

  setSelectedDelegationId: (selectedDelegationId) => set({ selectedDelegationId }),

  showToast: (msg) => {
    set({ toast: msg });
    setTimeout(() => {
      if (get().toast === msg) set({ toast: null });
    }, 3400);
  },

  refreshAll: async () => {
    const [{ nodes }, { workspaces }, { conversations }, { delegations }, { approvals }] = await Promise.all([
      api.listNodes(),
      api.listWorkspaces(),
      api.listChats(),
      api.listDelegations(),
      api.listApprovals(),
    ]);
    let activeId = get().activeChatId;
    if (!activeId || !conversations.some((c) => c.id === activeId)) {
      activeId = conversations[0]?.id || null;
    }
    set({ nodes, workspaces, conversations, activeChatId: activeId, delegations, approvals });
    if (activeId) {
      const { messages } = await api.getChatMessages(activeId);
      set((s) => ({ messagesByChat: { ...s.messagesByChat, [activeId!]: messages } }));
    }
  },

  createNewChat: async (opts) => {
    const { nodes, workspaces } = get();
    const ws = opts?.workspaceId ? workspaces.find((w) => w.id === opts.workspaceId) : null;
    const pickedNode =
      (opts?.nodeId ? nodes.find((n) => n.id === opts.nodeId) : null) ||
      (ws ? nodes.find((n) => n.id === ws.nodeId) : null) ||
      nodes.find((n) => n.status === 'online' && n.agents.includes('agy')) ||
      nodes.find((n) => n.status === 'online') ||
      nodes[0];
    if (!pickedNode) {
      get().showToast('请先连接至少一台 EasyTier 设备');
      return null;
    }
    const agent = opts?.agent || ws?.defaultAgent || ((pickedNode.agents[0] as AgentType) || 'agy');
    const cwd = opts?.cwd || ws?.path || '~';
    const { conversation } = await api.createChat({
      workspaceId: ws?.id ?? opts?.workspaceId ?? null,
      nodeId: pickedNode.id,
      agent,
      model: opts?.model || '',
      cwd,
      permissionMode: opts?.permissionMode,
    });
    set((s) => ({
      conversations: [conversation, ...s.conversations.filter((c) => c.id !== conversation.id)],
      activeChatId: conversation.id,
      messagesByChat: { ...s.messagesByChat, [conversation.id]: [] },
      tab: 'chat',
    }));
    return conversation;
  },

  upsertNodeLocal: (node) =>
    set((s) => {
      const idx = s.nodes.findIndex((n) => n.id === node.id);
      if (idx === -1) return { nodes: [...s.nodes, node] };
      const next = [...s.nodes];
      next[idx] = node;
      return { nodes: next };
    }),

  removeNodeLocal: (id) =>
    set((s) => ({ nodes: s.nodes.filter((n) => n.id !== id) })),

  upsertWorkspaceLocal: (ws) =>
    set((s) => {
      const exists = s.workspaces.some((w) => w.id === ws.id);
      return {
        workspaces: exists ? s.workspaces.map((w) => (w.id === ws.id ? ws : w)) : [...s.workspaces, ws],
      };
    }),

  removeWorkspaceLocal: (id) =>
    set((s) => ({
      workspaces: s.workspaces.filter((w) => w.id !== id),
      conversations: s.conversations.map((c) => (c.workspaceId === id ? { ...c, workspaceId: null } : c)),
    })),

  upsertConversationLocal: (conv) =>
    set((s) => {
      const exists = s.conversations.some((c) => c.id === conv.id);
      const next = exists
        ? s.conversations.map((c) => (c.id === conv.id ? conv : c))
        : [conv, ...s.conversations];
      next.sort((a, b) => b.updatedAt - a.updatedAt);
      return { conversations: next };
    }),

  removeConversationLocal: (id) =>
    set((s) => {
      const next = s.conversations.filter((c) => c.id !== id);
      const nextActive = s.activeChatId === id ? next[0]?.id || null : s.activeChatId;
      const { [id]: _, ...restMsgs } = s.messagesByChat;
      return { conversations: next, activeChatId: nextActive, messagesByChat: restMsgs };
    }),

  setMessagesLocal: (chatId, messages) =>
    set((s) => ({ messagesByChat: { ...s.messagesByChat, [chatId]: messages } })),

  upsertMessageLocal: (msg) =>
    set((s) => {
      const list = s.messagesByChat[msg.conversationId] || [];
      const idx = list.findIndex((m) => m.id === msg.id);
      const nextList = idx === -1 ? [...list, msg] : list.map((m, i) => (i === idx ? msg : m));
      return { messagesByChat: { ...s.messagesByChat, [msg.conversationId]: nextList } };
    }),

  enqueueMessage: (chatId, item) =>
    set((s) => ({
      queuedByChat: {
        ...s.queuedByChat,
        [chatId]: [...(s.queuedByChat[chatId] || []), item],
      },
    })),

  shiftQueuedMessage: (chatId) => {
    const cur = get().queuedByChat[chatId] || [];
    if (cur.length === 0) return null;
    const [head, ...rest] = cur;
    set((s) => ({
      queuedByChat: { ...s.queuedByChat, [chatId]: rest },
    }));
    return head;
  },

  removeQueuedMessage: (chatId, itemId) =>
    set((s) => ({
      queuedByChat: {
        ...s.queuedByChat,
        [chatId]: (s.queuedByChat[chatId] || []).filter((x) => x.id !== itemId),
      },
    })),

  upsertDelegationLocal: (d) =>
    set((s) => {
      const idx = s.delegations.findIndex((x) => x.id === d.id);
      const next = idx === -1 ? [d, ...s.delegations] : s.delegations.map((x, i) => (i === idx ? d : x));
      return { delegations: next.slice(0, 60) };
    }),

  upsertApprovalLocal: (a) =>
    set((s) => {
      const idx = s.approvals.findIndex((x) => x.id === a.id);
      const next = idx === -1 ? [a, ...s.approvals] : s.approvals.map((x, i) => (i === idx ? a : x));
      return { approvals: next.slice(0, 60) };
    }),
}));
