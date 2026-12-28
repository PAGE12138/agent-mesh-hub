import { create } from 'zustand';
import { shallow } from 'zustand/vanilla/shallow';
import { chatTurnLabel, summarizeNativeChildren } from '@agenthub/shared';
import type {
  AgentConfigData,
  AgentConfigProfileView,
  AgentType,
  AgyQuotaReport,
  ApprovalRecord,
  ChatAttachment,
  ChatHistoryPage,
  ChatMessageRecord,
  ConversationRecord,
  DelegationRecord,
  DelegationSummary,
  MentionRef,
  ModelOption,
  NativeChildSummary,
  NodeRecord,
  NodeCapacity,
  QueuedRun,
  PastedTextBlock,
  PermissionMode,
  SlashCommandOption,
  WorkspaceRecord,
} from '@agenthub/shared';
import { api } from './api';
import type { MeshDraft } from './lib/mesh';
import { saveMeshDraft } from './lib/mesh-drafts';

export interface QueuedMessage {
  // Persist before POST. Only an explicit retry can send this ID again.
  awaitingConfirmation?: boolean;
  learning?: boolean;
  reasoningEffort?: string;
  id: string;
  content: string;
  attachments: ChatAttachment[];
  pastedBlocks?: PastedTextBlock[];
  mentions: MentionRef[];
  nodeId: string;
  agent: AgentType;
  model: string;
  cwd: string;
  createdAt: number;
}

export type NavTab = 'chat' | 'fleet';
export type ConfigSubTab = 'nodes' | 'skills' | 'proxy' | 'deploy';
export type ThemeMode = 'dark' | 'light';

export interface CachedModelsEntry {
  models: ModelOption[];
  live: boolean;
  loading: boolean;
  errorAt?: number;
}

export interface CachedCommandsEntry {
  commands: SlashCommandOption[];
  loading: boolean;
  errorAt?: number;
}

export interface CachedQuotaEntry {
  quota: AgyQuotaReport | null;
  loading: boolean;
  error?: string | null;
  errorAt?: number;
}

export interface ChatDraft {
  text: string;
  attachments: ChatAttachment[];
  pastedBlocks: PastedTextBlock[];
}

export const EMPTY_DRAFT: ChatDraft = { text: '', attachments: [], pastedBlocks: [] };
export const MAX_ATTACHMENTS = 10;

const ERROR_COOLDOWN_MS = 30_000;
const CHAT_PAGE_SIZE = 120;
const RECENT_DELEGATIONS = 300;
const FIRST_PAGE = { limit: CHAT_PAGE_SIZE, index: true };

export interface MessagePage {
  hasMore: boolean;
  nextBefore: string | null;
  loading: boolean;
  earlierPages?: (ChatHistoryPage & { loaded?: boolean })[];
  nativeChildIndex?: NativeChildSummary[];
  lastLoaded?: string;
}

function initialPage(result: Awaited<ReturnType<typeof api.getChatMessages>>): MessagePage {
  return {
    hasMore: Boolean(result.hasMore), nextBefore: result.nextBefore || null, loading: false,
    earlierPages: result.earlierPages, nativeChildIndex: result.nativeChildIndex,
  };
}

const QUEUE_STORAGE_KEY = 'ovis_queued_by_chat';
const QUEUE_PAUSED_STORAGE_KEY = 'ovis_queue_paused_by_chat';
const DRAFTS_STORAGE_KEY = 'ovis_drafts_by_chat';
const AGENT_CONFIG_CACHE_KEY = 'ovis_agent_config_cache';

function readInitialAgentConfigCache(): Record<string, { config: AgentConfigData; updatedAt: number }> {
  try {
    const raw = localStorage.getItem(AGENT_CONFIG_CACHE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, { config: AgentConfigData; updatedAt: number }>;
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch {}
  return {};
}

function saveAgentConfigCache(map: Record<string, { config: AgentConfigData; updatedAt: number }>) {
  try {
    localStorage.setItem(AGENT_CONFIG_CACHE_KEY, JSON.stringify(map));
  } catch {}
}

function readInitialDrafts(): Record<string, ChatDraft> {
  try {
    const raw = localStorage.getItem(DRAFTS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, ChatDraft>;
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch {}
  return {};
}

function saveDrafts(map: Record<string, ChatDraft>) {
  try {
    localStorage.setItem(DRAFTS_STORAGE_KEY, JSON.stringify(map));
  } catch {}
}

const ITEM_PREFIX = 'ovis_queue_item:';
const PAUSE_PREFIX = 'ovis_queue_pause:';
const itemKey = (chatId: string, id: string) => ITEM_PREFIX + JSON.stringify([chatId, id]);
const unsaved = new Map<string, string | null>();

function writeQueueKey(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
    unsaved.delete(key);
  } catch {
    unsaved.set(key, value);
  }
}

function legacyRecord<Value>(key: string): Record<string, Value> {
  try {
    const record = JSON.parse(localStorage.getItem(key) || '{}');
    if (record && typeof record === 'object' && !Array.isArray(record)) return record;
  } catch {}
  return {};
}

function removeQueueItem(chatId: string, id: string) {
  const legacy = legacyRecord<QueuedMessage[]>(QUEUE_STORAGE_KEY);
  if (!legacy[chatId]?.some(item => item.id === id)) {
    writeQueueKey(itemKey(chatId, id), null);
    return;
  }
  writeQueueKey(itemKey(chatId, id), 'null');
  const keys = Object.entries(legacy).flatMap(([chat, items]) => items.map(item => itemKey(chat, item.id)));
  try {
    if (keys.every(key => localStorage.getItem(key) === 'null')) {
      localStorage.removeItem(QUEUE_STORAGE_KEY);
      for (const key of keys) localStorage.removeItem(key);
    }
  } catch {}
}

function writePause(chatId: string, paused: boolean) {
  const legacy = legacyRecord<boolean>(QUEUE_PAUSED_STORAGE_KEY)[chatId];
  writeQueueKey(PAUSE_PREFIX + chatId, paused ? 'true' : legacy ? 'false' : null);
}

function readQueues() {
  const queuedByChat = legacyRecord<QueuedMessage[]>(QUEUE_STORAGE_KEY);
  const queuePausedByChat = legacyRecord<boolean>(QUEUE_PAUSED_STORAGE_KEY);
  const records = new Map<string, string>();
  try {
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);
      if (!key?.startsWith(ITEM_PREFIX) && !key?.startsWith(PAUSE_PREFIX)) continue;
      const value = localStorage.getItem(key);
      if (value !== null) records.set(key, value);
    }
  } catch {}
  for (const [key, value] of unsaved) {
    if (value === null) records.delete(key);
    else records.set(key, value);
  }
  const byChat = new Map(Object.entries(queuedByChat).map(([chat, items]) =>
    [chat, new Map(items.map(item => [item.id, item]))]));
  for (const [key, value] of records) {
    if (key.startsWith(PAUSE_PREFIX)) {
      const chatId = key.slice(PAUSE_PREFIX.length);
      if (value === 'true') queuePausedByChat[chatId] = true;
      else delete queuePausedByChat[chatId];
      continue;
    }
    try {
      const [chatId, id] = JSON.parse(key.slice(ITEM_PREFIX.length));
      const item = JSON.parse(value);
      const items = byChat.get(chatId) ?? new Map<string, QueuedMessage>();
      if (item && item.id === id) items.set(id, item);
      else items.delete(id);
      byChat.set(chatId, items);
    } catch {}
  }
  for (const [chat, items] of byChat) {
    if (!items.size) delete queuedByChat[chat];
    else queuedByChat[chat] = [...items.values()].sort((left, right) =>
      left.createdAt - right.createdAt || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  }
  return { queuedByChat, queuePausedByChat };
}

export function syncQueues() {
  const { queuedByChat, queuePausedByChat } = readQueues();
  const state = useAppStore.getState();
  if (JSON.stringify(queuedByChat) !== JSON.stringify(state.queuedByChat) ||
      JSON.stringify(queuePausedByChat) !== JSON.stringify(state.queuePausedByChat)) {
    useAppStore.setState({ queuedByChat, queuePausedByChat });
  }
  return useAppStore.getState();
}

export function restoreQueuedDraft(chatId: string, itemId: string) {
  const state = syncQueues();
  const item = state.queuedByChat[chatId]?.find(entry => entry.id === itemId);
  if (!item) return 'missing';
  if (item.awaitingConfirmation) return 'pending';
  const draft = state.draftsByChat[chatId] ?? EMPTY_DRAFT;
  if (draft.attachments.length + item.attachments.length + (state.uploadsByChat[chatId]?.length ?? 0) > MAX_ATTACHMENTS) {
    state.setQueuePaused(chatId, true);
    return 'overflow';
  }
  state.setChatDraft(chatId, {
    text: [draft.text, item.content].filter(Boolean).join('\n'),
    attachments: [...draft.attachments, ...item.attachments],
    pastedBlocks: [...draft.pastedBlocks, ...(item.pastedBlocks ?? [])],
  });
  state.removeQueuedMessage(chatId, itemId);
  return 'restored';
}

export function watchQueues() {
  const onStorage = (event: StorageEvent) => {
    if (!event.key || event.key === QUEUE_STORAGE_KEY || event.key === QUEUE_PAUSED_STORAGE_KEY ||
        event.key.startsWith(ITEM_PREFIX) || event.key.startsWith(PAUSE_PREFIX)) syncQueues();
  };
  window.addEventListener('storage', onStorage);
  syncQueues();
  return () => window.removeEventListener('storage', onStorage);
}

let activeChatReqSeq = 0;
let refreshAllReqSeq = 0;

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

const ACTIVE_CHAT_STORAGE_KEY = 'ovis_active_chat_id';

function readInitialActiveChatId(): string | null {
  try {
    const saved = localStorage.getItem(ACTIVE_CHAT_STORAGE_KEY);
    if (saved && saved.trim()) return saved.trim();
  } catch {}
  return null;
}

function saveActiveChatId(id: string | null) {
  try {
    if (id) localStorage.setItem(ACTIVE_CHAT_STORAGE_KEY, id);
    else localStorage.removeItem(ACTIVE_CHAT_STORAGE_KEY);
  } catch {}
}

function readInitialUnreadChats(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem('ovis_unread_chats');
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, boolean>;
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch {}
  return {};
}

function saveUnreadChats(map: Record<string, boolean>) {
  try {
    localStorage.setItem('ovis_unread_chats', JSON.stringify(map));
  } catch {}
}

const initialTheme = readInitialTheme();
if (typeof document !== 'undefined') {
  document.documentElement.dataset.theme = initialTheme;
}

// Merge only events received after the request began. Cached messages removed
// by rollback must not be resurrected. A completed reply never becomes streaming.
function mergeRecent(snapshot: ChatMessageRecord[], before?: ChatMessageRecord[], current?: ChatMessageRecord[]) {
  if (!current || current === before) return snapshot;
  const prior = new Map(before?.map(m => [m.id, m]));
  const merged = new Map(snapshot.map(m => [m.id, m]));
  for (const m of current) {
    const server = merged.get(m.id);
    if (prior.get(m.id) !== m && !(server && server.status !== 'streaming' && m.status === 'streaming')) merged.set(m.id, m);
  }
  return [...merged.values()].sort((a, b) => a.createdAt - b.createdAt);
}

const MAX_HISTORY_PAGES = 3;

export function compactHistory(chatId: string, visible: Set<string>) {
  const state = useAppStore.getState();
  const messages = state.messagesByChat[chatId];
  const page = state.messagePagesByChat[chatId];
  if (state.activeChatId !== chatId || state.loadingChat || page?.loading ||
      !messages || messages.length <= (MAX_HISTORY_PAGES + 1) * CHAT_PAGE_SIZE ||
      (page?.hasMore && !page.earlierPages)) return;

  const directory = [...(page?.earlierPages ?? [])];
  const nativeChildIndex = [...(page?.nativeChildIndex ?? [])];
  const positions = new Map(messages.map((message, index) => [message.id, index]));
  const tail = directory.at(-1)?.before;
  let start = tail ? positions.get(tail) : 0;
  if (start === undefined) return;
  while (messages.length - start >= 2 * CHAT_PAGE_SIZE) {
    const chunk = messages.slice(start, start + CHAT_PAGE_SIZE);
    start += CHAT_PAGE_SIZE;
    for (const message of chunk) {
      if (message.role === 'assistant' && message.agent === 'codex' && message.steps?.length) {
        nativeChildIndex.push(...summarizeNativeChildren(message));
      }
    }
    directory.push({
      firstId: chunk[0].id, before: messages[start].id, loaded: true,
      turns: chunk.filter(message => message.role === 'user').map(message => ({
        id: message.id, label: chatTurnLabel(message.content, message.attachments?.[0]),
      })),
    });
  }

  const loaded = directory.filter(entry => entry.loaded);
  let excess = loaded.length - MAX_HISTORY_PAGES;
  if (excess <= 0) return;
  const focus = loaded.findIndex(entry => entry.before === page?.lastLoaded);
  const candidates = loaded.map((entry, index) => ({
    entry, offset: positions.get(entry.firstId),
    end: index + 1 < loaded.length ? positions.get(loaded[index + 1].firstId) : start,
    distance: Math.abs(index - (focus < 0 ? loaded.length : focus)),
  })).sort((left, right) => right.distance - left.distance);
  const removed = new Set<string>();
  for (const { entry, offset, end } of candidates) {
    if (!excess) break;
    if (entry.before === page?.lastLoaded || offset === undefined || end === undefined) continue;
    const chunk = messages.slice(offset, end);
    if (chunk.some(message => visible.has(message.id) || message.status === 'streaming')) continue;
    for (const message of chunk) removed.add(message.id);
    directory[directory.indexOf(entry)] = { ...entry, loaded: false };
    excess--;
  }
  if (!removed.size) return;
  const nextBefore = [...directory].reverse().find(entry => !entry.loaded)!.before;
  useAppStore.setState({
    messagesByChat: { ...state.messagesByChat, [chatId]: messages.filter(message => !removed.has(message.id)) },
    messagePagesByChat: { ...state.messagePagesByChat, [chatId]: {
      ...page, earlierPages: directory, nativeChildIndex, hasMore: true, nextBefore, loading: false,
    } },
  });
}

const MAX_INACTIVE_CHATS = 6;
function limitHistoryCache(
  active: string | null,
  messages: AppState['messagesByChat'],
  pages: AppState['messagePagesByChat'],
) {
  const inactive = Object.keys(messages).filter(id => id !== active);
  if (inactive.length <= MAX_INACTIVE_CHATS && inactive.every(id => messages[id].length <= CHAT_PAGE_SIZE && !pages[id]?.earlierPages)) {
    return { messagesByChat: messages, messagePagesByChat: pages };
  }
  const messagesByChat = { ...messages };
  const messagePagesByChat = { ...pages };
  inactive.sort((a, b) => (messages[b].at(-1)?.createdAt ?? 0) - (messages[a].at(-1)?.createdAt ?? 0));
  inactive.forEach((id, index) => {
    if (index >= MAX_INACTIVE_CHATS) {
      delete messagesByChat[id];
      delete messagePagesByChat[id];
    } else if (messages[id].length > CHAT_PAGE_SIZE || pages[id]?.earlierPages) {
      const tail = messages[id].slice(-CHAT_PAGE_SIZE);
      messagesByChat[id] = tail;
      messagePagesByChat[id] = { hasMore: true, nextBefore: tail[0].id, loading: false };
    }
  });
  return { messagesByChat, messagePagesByChat };
}

interface AppState {
  bootstrapped: boolean;
  isPreviewInstance: boolean;
  loadingChat: boolean;
  loadFailed: boolean;
  tab: NavTab;
  configSubTab: ConfigSubTab;
  theme: ThemeMode;
  sidebarCollapsed: boolean;
  nodes: NodeRecord[];
  workspaces: WorkspaceRecord[];
  conversations: ConversationRecord[];
  activeChatId: string | null;
  messagesByChat: Record<string, ChatMessageRecord[]>;
  messagePagesByChat: Record<string, MessagePage>;
  queuedByChat: Record<string, QueuedMessage[]>;
  queuePausedByChat: Record<string, boolean>;
  sendingByChat: Record<string, string>;
  draftsByChat: Record<string, ChatDraft>;
  meshDraftsByChat: Record<string, MeshDraft>;
  uploadsByChat: Record<string, File[]>;
  runningChatIds: Record<string, boolean>;
  capacities: Record<string, NodeCapacity>;
  waitingChats: Record<string, QueuedRun>;
  waitingPeers: Record<string, QueuedRun>;
  syncCapacity: (frame: NodeCapacity | NodeCapacity[]) => void;
  unreadChatIds: Record<string, boolean>;
  sseConnected: boolean;
  delegations: DelegationRecord[];
  delegationIndex: DelegationSummary[] | null;
  delegationRevision: number;
  approvals: ApprovalRecord[];
  selectedDelegationId: string | null;
  meshDrawerOpen: boolean;
  meshOpenChildren: boolean;
  modelsCache: Record<string, CachedModelsEntry>;
  commandsCache: Record<string, CachedCommandsEntry>;
  quotaCache: Record<string, CachedQuotaEntry>;
  agentConfigCache: Record<string, { config: AgentConfigData; updatedAt: number }>;
  agentProfilesCache: {
    profiles: AgentConfigProfileView[];
    favorites: Record<string, string[]>;
    loaded: boolean;
  };
  agentFetchedModelsCache: Record<string, { models: ModelOption[]; sourceUrl: string }>;
  toast: string | null;

  setTab: (tab: NavTab) => void;
  setConfigSubTab: (sub: ConfigSubTab) => void;
  openSkillLibrary: () => void;
  setTheme: (theme: ThemeMode) => void;
  toggleTheme: () => void;
  toggleSidebar: () => void;
  setSseConnected: (connected: boolean) => void;
  setMeshDrawerOpen: (open: boolean, initialTab?: 'children') => void;
  setSelectedDelegationId: (id: string | null) => void;
  openDelegationDrawer: (id?: string) => void;
  loadNodeModels: (nodeId: string, agent: AgentType, forceRefresh?: boolean) => Promise<void>;
  invalidateNodeModels: (nodeId: string, agent: AgentType) => void;
  loadNodeCommands: (nodeId: string, agent: AgentType, cwd?: string, forceRefresh?: boolean) => Promise<void>;
  clearCommandsCache: () => void;
  loadNodeQuota: (nodeId: string, forceRefresh?: boolean) => Promise<void>;
  setAgentConfigCache: (nodeId: string, agent: string, config: AgentConfigData) => void;
  setAgentProfilesCache: (profiles: AgentConfigProfileView[], favorites?: Record<string, string[]>) => void;
  setAgentFetchedModelsCache: (key: string, models: ModelOption[], sourceUrl: string) => void;
  setActiveChatId: (id: string | null) => Promise<void>;
  loadOlderMessages: (chatId: string, before?: string) => Promise<boolean>;
  showToast: (msg: string) => void;

  refreshAll: () => Promise<void>;
  createNewChat: (opts?: {
    workspaceId?: string | null;
    nodeId?: string;
    agent?: AgentType;
    model?: string;
    cwd?: string;
    permissionMode?: PermissionMode;
    reasoningEffort?: string;
  }) => Promise<ConversationRecord | null>;
  upsertNodeLocal: (node: NodeRecord) => void;
  removeNodeLocal: (id: string) => void;
  upsertWorkspaceLocal: (ws: WorkspaceRecord) => void;
  removeWorkspaceLocal: (id: string) => void;
  upsertConversationLocal: (conv: ConversationRecord) => void;
  removeConversationLocal: (id: string) => void;
  setMessagesLocal: (chatId: string, messages: ChatMessageRecord[], preservePage?: boolean) => void;
  upsertMessageLocal: (msg: ChatMessageRecord) => void;
  upsertMessagesBatchLocal: (msgs: ChatMessageRecord[]) => void;
  acceptSentTurn: (turn: Awaited<ReturnType<typeof api.sendMessage>>) => void;
  enqueueMessage: (chatId: string, item: QueuedMessage) => void;
  shiftQueuedMessage: (chatId: string) => QueuedMessage | null;
  removeQueuedMessage: (chatId: string, itemId: string) => void;
  setQueuePaused: (chatId: string, paused: boolean) => void;
  setChatDraft: (chatKey: string, updater: Partial<ChatDraft> | ((prev: ChatDraft) => ChatDraft)) => void;
  clearChatDraft: (chatKey: string) => void;
  upsertDelegationLocal: (d: DelegationRecord) => void;
  upsertApprovalLocal: (a: ApprovalRecord) => void;
}

function capacityPatch(s: AppState, frames: Iterable<NodeCapacity>, reset = false) {
  const capacities: Record<string, NodeCapacity> = reset ? {} : { ...s.capacities };
  for (const frame of frames) capacities[frame.nodeId] = frame;
  const waitingChats: Record<string, QueuedRun> = {};
  const waitingPeers: Record<string, QueuedRun> = {};
  for (const node of Object.values(capacities)) {
    for (const task of node.queued) {
      const key = task.delegationId || task.conversationId;
      const previous = (task.delegationId ? s.waitingPeers : s.waitingChats)[key];
      const target = task.delegationId ? waitingPeers : waitingChats;
      // Capacity snapshots repeat all waiters, including unrelated chats.
      target[key] = previous && previous.messageId === task.messageId &&
        previous.conversationId === task.conversationId && previous.reason === task.reason ? previous : task;
    }
  }
  return {
    capacities,
    waitingChats: shallow(waitingChats, s.waitingChats) ? s.waitingChats : waitingChats,
    waitingPeers: shallow(waitingPeers, s.waitingPeers) ? s.waitingPeers : waitingPeers,
  };
}

function mergeDelegations(previous: DelegationRecord[], changes: ReadonlyMap<string, DelegationRecord>, activeId: string | null) {
  const added = new Map(changes);
  let next = previous;
  for (let i = 0; i < previous.length; i++) {
    const current = previous[i];
    const update = added.get(current.id);
    if (!update) continue;
    added.delete(current.id);
    if (update.status === 'running' && current.status !== 'running') continue;
    if (next === previous) next = previous.slice();
    next[i] = update;
  }
  if (added.size) next = [...Array.from(added.values()).reverse(), ...next];
  if (next === previous || next.length <= RECENT_DELEGATIONS) return next;
  // Live work never competes for history slots. Give the visible conversation
  // first claim on those slots, including tasks that just finished or stopped.
  // Promote completions even if their start was hundreds of events ago.
  if (Array.from(changes.values()).some(d => d.status !== 'running')) {
    const fresh = (d: DelegationRecord) => d.status !== 'running' && changes.has(d.id);
    next = [...next.filter(fresh), ...next.filter(d => !fresh(d))];
  }
  let background = RECENT_DELEGATIONS;
  for (const d of next) {
    if (d.status !== 'running' && d.conversationId === activeId) background--;
  }
  let foreground = RECENT_DELEGATIONS;
  return next.filter(d => d.status === 'running' ||
    (d.conversationId === activeId ? foreground-- > 0 : background-- > 0));
}

// Only the selected chat needs card metadata. Keep its stable SQLite order
// (including timestamp ties), and don't rebuild cards for streamed text.
function updateDelegationIndex(index: DelegationSummary[], chatId: string, changes: Iterable<DelegationRecord>) {
  let next = index;
  for (const d of changes) {
    if (d.conversationId !== chatId) continue;
    const i = next.findIndex(row => row.id === d.id);
    if (i >= 0 && (next[i].status === d.status || d.status === 'running')) continue;
    if (next === index) next = index.slice();
    const { steps, resultText, cwd, ...summary } = d;
    const row = { ...summary, prompt: d.prompt.slice(0, d.childId ? 80 : 6), error: d.error?.slice(0, 32) ?? null };
    if (i >= 0) next[i] = row;
    else next.push(row);
  }
  return next;
}

function delegationPatch(s: AppState, changes: ReadonlyMap<string, DelegationRecord>) {
  const delegations = mergeDelegations(s.delegations, changes, s.activeChatId);
  if (delegations === s.delegations) return {};
  const delegationIndex = s.activeChatId && s.delegationIndex
    ? updateDelegationIndex(s.delegationIndex, s.activeChatId, changes.values()) : s.delegationIndex;
  return { delegations, delegationIndex };
}

function snapshotIndex(chatId: string | null, index: DelegationSummary[] | undefined,
  previous: DelegationRecord[], current: DelegationRecord[]) {
  if (!chatId || !index) return null;
  if (previous === current) return index;
  const prior = new Set(previous);
  return updateDelegationIndex(index, chatId, current.filter(d => !prior.has(d)).reverse());
}

function messagePatch(s: AppState, msgs: Iterable<ChatMessageRecord>) {
  const nextMessagesByChat = { ...s.messagesByChat };
  let nextRunning = s.runningChatIds;
  let nextUnread = s.unreadChatIds;
  const bumpedUpdatedAt = new Map<string, number>();

  for (const msg of msgs) {
    const cid = msg.conversationId;
    const list = nextMessagesByChat[cid] || [];
    const idx = list.at(-1)?.id === msg.id ? list.length - 1 : list.findIndex(m => m.id === msg.id);
    if (idx !== -1 && msg.status === 'streaming' && list[idx].status !== 'streaming') continue;
    let nextList: ChatMessageRecord[];
    if (idx === -1) {
      nextList = [...list, msg];
      if (list.length && list[list.length - 1].createdAt > msg.createdAt) {
        nextList.sort((a, b) => a.createdAt - b.createdAt);
      }
    } else {
      nextList = list.slice();
      nextList[idx] = msg;
    }
    nextMessagesByChat[cid] = nextList;

    if (idx < 0 && msg.createdAt > (bumpedUpdatedAt.get(cid) ?? 0)) bumpedUpdatedAt.set(cid, msg.createdAt);

    if (msg.role === 'assistant') {
      const wasRunning = Boolean(nextRunning[cid]);
      if (msg.status === 'streaming') {
        if (!wasRunning) {
          if (nextRunning === s.runningChatIds) nextRunning = { ...nextRunning };
          nextRunning[cid] = true;
        }
        if (nextUnread[cid]) {
          if (nextUnread === s.unreadChatIds) nextUnread = { ...nextUnread };
          delete nextUnread[cid];
        }
      } else {
        const stillStreaming = nextList.some((m) => m.status === 'streaming');
        if (wasRunning !== stillStreaming) {
          if (nextRunning === s.runningChatIds) nextRunning = { ...nextRunning };
          nextRunning[cid] = stillStreaming;
        }
        if (!stillStreaming && wasRunning && (s.tab !== 'chat' || s.activeChatId !== cid)) {
          if (nextUnread === s.unreadChatIds) nextUnread = { ...nextUnread };
          nextUnread[cid] = true;
        }
      }
    }
  }

  if (nextUnread !== s.unreadChatIds) saveUnreadChats(nextUnread);

  let nextConversations = s.conversations;
  for (let i = 0; bumpedUpdatedAt.size && i < s.conversations.length; i++) {
    const c = s.conversations[i];
    const ts = bumpedUpdatedAt.get(c.id);
    if (ts && ts > c.updatedAt) {
      if (nextConversations === s.conversations) nextConversations = s.conversations.slice();
      nextConversations[i] = { ...c, updatedAt: ts };
    }
  }

  const patch: Partial<AppState> = limitHistoryCache(s.activeChatId, nextMessagesByChat, s.messagePagesByChat);
  if (nextConversations !== s.conversations) patch.conversations = nextConversations;
  if (nextRunning !== s.runningChatIds) patch.runningChatIds = nextRunning;
  if (nextUnread !== s.unreadChatIds) patch.unreadChatIds = nextUnread;
  return patch;
}

export interface ChatEventBatch {
  capacities: Map<string, NodeCapacity>;
  messages: Map<string, ChatMessageRecord>;
  delegations: Map<string, DelegationRecord>;
  conversations: Map<string, { before?: ConversationRecord; update: ConversationRecord }>;
}

// Publish all frames collected in the same window in one store notification.
export function applyChatBatch(batch: ChatEventBatch) {
  useAppStore.setState(s => {
    const patch: Partial<AppState> = {};
    if (batch.capacities.size) Object.assign(patch, capacityPatch(s, batch.capacities.values()));
    if (batch.delegations.size) Object.assign(patch, delegationPatch(s, batch.delegations));
    if (batch.conversations.size) {
      const current = new Map(s.conversations.map(c => [c.id, c]));
      const changes = new Map<string, ConversationRecord>();
      for (const [id, { before, update }] of batch.conversations) {
        const local = current.get(id);
        // A delete, rename or refresh can complete during the batching window.
        if (local !== before && (!local || local.updatedAt >= update.updatedAt)) continue;
        changes.set(id, update);
      }
      if (changes.size) patch.conversations = mergeConversations(s.conversations, changes);
    }
    if (batch.messages.size) {
      const base = patch.conversations ? { ...s, conversations: patch.conversations } : s;
      Object.assign(patch, messagePatch(base, batch.messages.values()));
    }
    return Object.keys(patch).length ? patch : s;
  });
}

function mergeConversations(previous: ConversationRecord[], updates: Map<string, ConversationRecord>) {
  const additions = new Map(updates);
  const rows = previous.map(c => {
    additions.delete(c.id);
    return updates.get(c.id) ?? c;
  });
  return [...Array.from(additions.values()).reverse(), ...rows].sort(
    (a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.updatedAt - a.updatedAt,
  );
}

export const useAppStore = create<AppState>((set, get) => ({
  bootstrapped: false,
  isPreviewInstance: false,
  loadingChat: false,
  loadFailed: false,
  tab: 'chat',
  configSubTab: 'nodes',
  theme: initialTheme,
  sidebarCollapsed: readInitialSidebarCollapsed(),
  nodes: [],
  workspaces: [],
  conversations: [],
  activeChatId: readInitialActiveChatId(),
  messagesByChat: {},
  messagePagesByChat: {},
  ...readQueues(),
  sendingByChat: {},
  draftsByChat: readInitialDrafts(),
  meshDraftsByChat: {},
  uploadsByChat: {},
  runningChatIds: {},
  capacities: {},
  waitingChats: {},
  waitingPeers: {},
  // SSE opens with a full snapshot, then replaces only the changed device.
  // HTTP refreshes and delayed PATCH responses never overwrite this state.
  syncCapacity: frame => set(s => Array.isArray(frame)
    ? capacityPatch(s, frame, true)
    : capacityPatch(s, [frame])),
  unreadChatIds: readInitialUnreadChats(),
  sseConnected: false,
  delegations: [],
  delegationIndex: null,
  delegationRevision: 0,
  approvals: [],
  selectedDelegationId: null,
  meshDrawerOpen: false,
  meshOpenChildren: false,
  modelsCache: {},
  commandsCache: {},
  quotaCache: {},
  agentConfigCache: readInitialAgentConfigCache(),
  agentProfilesCache: { profiles: [], favorites: {}, loaded: false },
  agentFetchedModelsCache: {},
  toast: null,

  setTab: (tab) =>
    set((s) => {
      if (tab === 'chat' && s.activeChatId && s.unreadChatIds[s.activeChatId]) {
        const nextUnread = { ...s.unreadChatIds };
        delete nextUnread[s.activeChatId];
        saveUnreadChats(nextUnread);
        return { tab, unreadChatIds: nextUnread };
      }
      return { tab };
    }),

  setConfigSubTab: (configSubTab) => set({ configSubTab }),

  openSkillLibrary: () => set({ tab: 'fleet', configSubTab: 'skills' }),

  setSseConnected: (sseConnected) => set({ sseConnected }),

  setMeshDrawerOpen: (meshDrawerOpen, initialTab) => set({
    meshDrawerOpen, selectedDelegationId: null, meshOpenChildren: initialTab === 'children',
  }),

  setSelectedDelegationId: (selectedDelegationId) => set({ selectedDelegationId }),

  openDelegationDrawer: (id) =>
    set({
      meshDrawerOpen: true,
      meshOpenChildren: false,
      selectedDelegationId: id ?? null,
    }),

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
    if (!forceRefresh && existing) {
      if (existing.loading || existing.models.length > 0) return;
      if (existing.errorAt && Date.now() - existing.errorAt < ERROR_COOLDOWN_MS) return;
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
            errorAt: Date.now(),
          },
        },
      }));
    }
  },

  invalidateNodeModels: (nodeId, agent) =>
    set((s) => {
      const key = `${nodeId}:${agent}`;
      if (!s.modelsCache[key]) return s;
      const next = { ...s.modelsCache };
      delete next[key];
      return { modelsCache: next };
    }),

  loadNodeCommands: async (nodeId, agent, cwd = '~', forceRefresh = false) => {
    if (!nodeId) return;
    const key = `${nodeId}:${agent}:${cwd || '~'}`;
    const existing = get().commandsCache[key];
    if (!forceRefresh && existing) {
      if (existing.loading || existing.commands.length > 0) return;
      if (existing.errorAt && Date.now() - existing.errorAt < ERROR_COOLDOWN_MS) return;
    }
    set((s) => ({
      commandsCache: {
        ...s.commandsCache,
        [key]: { commands: existing?.commands || [], loading: true },
      },
    }));
    try {
      const res = await api.listNodeCommands(nodeId, agent, cwd || '~', forceRefresh);
      set((s) => ({
        commandsCache: {
          ...s.commandsCache,
          [key]: { commands: res.commands, loading: false },
        },
      }));
    } catch {
      set((s) => ({
        commandsCache: {
          ...s.commandsCache,
          [key]: { commands: existing?.commands || [], loading: false, errorAt: Date.now() },
        },
      }));
    }
  },

  clearCommandsCache: () => set({ commandsCache: {} }),

  loadNodeQuota: async (nodeId, forceRefresh = false) => {
    if (!nodeId) return;
    const existing = get().quotaCache[nodeId];
    if (!forceRefresh && existing) {
      if (existing.loading || existing.quota) return;
      if (existing.errorAt && Date.now() - existing.errorAt < ERROR_COOLDOWN_MS) return;
    }
    set((s) => ({
      quotaCache: {
        ...s.quotaCache,
        [nodeId]: { quota: existing?.quota || null, loading: true, error: null },
      },
    }));
    try {
      const res = await api.getNodeQuota(nodeId, forceRefresh);
      set((s) => ({
        quotaCache: {
          ...s.quotaCache,
          [nodeId]: { quota: res.quota, loading: false, error: null },
        },
      }));
    } catch (err) {
      set((s) => ({
        quotaCache: {
          ...s.quotaCache,
          [nodeId]: {
            quota: existing?.quota || null,
            loading: false,
            error: err instanceof Error ? err.message : String(err),
            errorAt: Date.now(),
          },
        },
      }));
    }
  },

  setActiveChatId: async (id) => {
    const seq = ++activeChatReqSeq;
    const before = id ? get().messagesByChat[id] : undefined;
    const previousDelegations = get().delegations;
    set({ loadingChat: !!id, loadFailed: false });
    saveActiveChatId(id);
    set((s) => {
      const cache = limitHistoryCache(id, s.messagesByChat, s.messagePagesByChat);
      const delegationIndex = s.activeChatId === id ? s.delegationIndex : null;
      if (id && s.unreadChatIds[id]) {
        const nextUnread = { ...s.unreadChatIds };
        delete nextUnread[id];
        saveUnreadChats(nextUnread);
        return { ...cache, activeChatId: id, delegationIndex, unreadChatIds: nextUnread };
      }
      return { ...cache, activeChatId: id, delegationIndex };
    });
    if (!id) return;
    try {
      const result = await api.getChatMessages(id, FIRST_PAGE);
      const { conversation, messages } = result;
      if (seq !== activeChatReqSeq || get().activeChatId !== id) return;
      const merged = mergeRecent(messages, before, get().messagesByChat[id]);
      set((s) => ({
        loadingChat: false,
        delegationIndex: snapshotIndex(id, result.delegationIndex, previousDelegations, s.delegations),
        delegationRevision: s.delegationRevision + 1,
        conversations: s.conversations.map(c => c.id === id && c.updatedAt < conversation.updatedAt ? conversation : c),
        messagesByChat: { ...s.messagesByChat, [id]: merged },
        messagePagesByChat: {
          ...s.messagePagesByChat,
          [id]: initialPage(result),
        },
        runningChatIds: { ...s.runningChatIds, [id]: merged.some(m => m.status === 'streaming') },
      }));
    } catch {
      if (seq === activeChatReqSeq && get().activeChatId === id) set({ loadFailed: true, loadingChat: false });
    }
  },

  loadOlderMessages: async (chatId, cursor) => {
    const state = get();
    const page = state.messagePagesByChat[chatId];
    const before = cursor ?? page?.nextBefore;
    if (state.activeChatId !== chatId || state.loadingChat || !page?.hasMore || !before) return false;
    const directory = page.earlierPages;
    const target = directory?.find(p => p.before === before);
    if (directory && (!target || target.loaded)) return false;
    if (!cursor && page.loading) return false;
    const selection = activeChatReqSeq;
    const pending = { ...page, loading: true };
    set({ messagePagesByChat: { ...state.messagePagesByChat, [chatId]: pending } });
    try {
      const result = await api.getChatMessages(chatId, { limit: CHAT_PAGE_SIZE, before });
      const current = get();
      if (selection !== activeChatReqSeq || current.messagePagesByChat[chatId] !== pending) return false;
      const messages = current.messagesByChat[chatId] || [];
      let insertAt = 0;
      let nextPage = initialPage(result);
      if (directory && target) {
        // A jump can leave gaps. Insert before the next loaded page, even when
        // all timestamps tie and live SSE messages have extended the tail.
        const next = directory.slice(directory.indexOf(target) + 1).find(p => p.loaded);
        const nextId = next?.firstId ?? directory[directory.length - 1].before;
        insertAt = messages.findIndex(m => m.id === nextId);
        if (insertAt < 0 || result.messages[0]?.id !== target.firstId) throw new Error('stale cursor');
        const earlierPages = directory.map(p => p === target ? { ...p, loaded: true } : p);
        const remaining = [...earlierPages].reverse().find(p => !p.loaded);
        nextPage = { earlierPages, nativeChildIndex: page.nativeChildIndex, lastLoaded: before,
          loading: false, hasMore: !!remaining, nextBefore: remaining?.before ?? null };
      }
      const live = new Set(messages.map(m => m.id));
      const added = result.messages.filter(m => !live.has(m.id));
      const merged = [...messages.slice(0, insertAt), ...added, ...messages.slice(insertAt)];
      set({
        messagesByChat: { ...current.messagesByChat, [chatId]: merged },
        messagePagesByChat: { ...current.messagePagesByChat, [chatId]: nextPage },
      });
      return true;
    } catch {
      if (selection === activeChatReqSeq && get().messagePagesByChat[chatId] === pending) {
        get().showToast('历史消息加载失败，请重试');
      }
      return false;
    } finally {
      const pages = get().messagePagesByChat;
      if (pages[chatId] === pending) set({ messagePagesByChat: { ...pages, [chatId]: { ...page, loading: false } } });
    }
  },

  showToast: (msg) => {
    set({ toast: msg });
    setTimeout(() => {
      if (get().toast === msg) set({ toast: null });
    }, 3400);
  },

  refreshAll: async () => {
    const seq = ++refreshAllReqSeq;
    const selection = ++activeChatReqSeq;
    const hint = get().activeChatId;
    const before = get().messagesByChat;
    const previousNodes = get().nodes;
    const previousRunning = get().runningChatIds;
    const previousDelegations = get().delegations;
    const previousChats = get().conversations;
    set({ loadingChat: true, loadFailed: false });
    try {
      const [{ nodes }, { workspaces }, { conversations, runningChatIds }, { delegations }, { approvals }, health, prefetched] =
        await Promise.all([
          api.listNodes(), api.listWorkspaces(), api.listChats(), api.listDelegations(), api.listApprovals(),
          api.getHubHealth().catch(() => null),
          hint ? api.getChatMessages(hint, FIRST_PAGE).catch(() => null) : Promise.resolve(null),
        ]);
      if (seq !== refreshAllReqSeq || selection !== activeChatReqSeq) return;
      const id = hint && conversations.some(c => c.id === hint) ? hint : conversations[0]?.id || null;
      const result = id && id !== hint ? await api.getChatMessages(id, FIRST_PAGE).catch(() => null) : prefetched;
      if (seq !== refreshAllReqSeq || selection !== activeChatReqSeq) return;
      saveActiveChatId(id);
      set(s => {
        const running: Record<string, boolean> = Object.fromEntries((runningChatIds || []).map(cid => [cid, true]));
        // A background chat can enter or leave the scheduler while the
        // initial requests are in flight, even if its messages were evicted.
        if (s.runningChatIds !== previousRunning) {
          for (const [cid, busy] of Object.entries(s.runningChatIds)) {
            if (previousRunning[cid] !== busy) running[cid] = busy;
          }
        }
        const merged = id && result ? mergeRecent(result.messages, before[id], s.messagesByChat[id]) : null;
        if (id && merged) running[id] = merged.some(m => m.status === 'streaming');
        const unread = { ...s.unreadChatIds };
        if (id && s.tab === 'chat' && unread[id]) {
          delete unread[id];
          saveUnreadChats(unread);
        }
        // Other chats can be created or finish peer work while these GETs
        // are in flight. Only replay changes received since the request.
        let peers = delegations;
        if (s.delegations !== previousDelegations) {
          const prior = new Set(previousDelegations);
          const updates = s.delegations.filter(d => !prior.has(d)).reverse();
          peers = mergeDelegations(delegations, new Map(updates.map(d => [d.id, d])), id);
        }
        let chats = conversations;
        if (s.conversations !== previousChats) {
          const prior = new Map(previousChats.map(c => [c.id, c]));
          const fetched = new Map(conversations.map(c => [c.id, c]));
          const updates = new Map<string, ConversationRecord>();
          for (const c of s.conversations) {
            const remote = fetched.get(c.id);
            if (prior.get(c.id) !== c && (remote ? c.updatedAt >= remote.updatedAt : !prior.has(c.id))) {
              updates.set(c.id, c);
            }
          }
          if (updates.size) chats = mergeConversations(conversations, updates);
        }
        const liveNodes = new Map(s.nodes.filter(node => !previousNodes.includes(node)).map(node => [node.id, node]));
        return {
          bootstrapped: true, isPreviewInstance: Boolean(health?.isPreviewInstance), loadingChat: false, loadFailed: !!id && !result,
          nodes: nodes.map(node => liveNodes.get(node.id) ?? node),
          workspaces, delegations: peers, approvals, activeChatId: id, unreadChatIds: unread,
          delegationIndex: snapshotIndex(id, result?.delegationIndex, previousDelegations, s.delegations),
          delegationRevision: s.delegationRevision + 1,
          conversations: chats,
          messagesByChat: id && merged ? { ...s.messagesByChat, [id]: merged } : s.messagesByChat,
          messagePagesByChat: id && result
            ? {
                ...s.messagePagesByChat,
                [id]: initialPage(result),
              }
            : s.messagePagesByChat,
          runningChatIds: running,
        };
      });
    } catch {
      if (seq === refreshAllReqSeq && selection === activeChatReqSeq) set({ loadingChat: false, loadFailed: true });
    }
  },

  createNewChat: async (opts) => {
    const { nodes, workspaces } = get();
    const ws = opts?.workspaceId ? workspaces.find((w) => w.id === opts.workspaceId) : null;
    const pickedNode =
      (ws?.learning ? { id: ws.nodeId, agents: [ws.defaultAgent] } : null) ||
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
    const cwd = opts?.cwd || (ws?.nodeId === pickedNode.id ? ws.path : '~');
    const { conversation } = await api.createChat({
      workspaceId: ws?.id ?? opts?.workspaceId ?? null,
      nodeId: pickedNode.id,
      agent,
      model: opts?.model || '',
      cwd,
      permissionMode: opts?.permissionMode,
      reasoningEffort: opts?.reasoningEffort,
    });
    ++activeChatReqSeq;
    saveActiveChatId(conversation.id);
    set((s) => {
      const next = [conversation, ...s.conversations.filter((c) => c.id !== conversation.id)];
      next.sort(
        (a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.updatedAt - a.updatedAt,
      );
      return {
        conversations: next,
        activeChatId: conversation.id,
        delegationIndex: [],
        loadingChat: false, loadFailed: false,
        ...limitHistoryCache(conversation.id, { ...s.messagesByChat, [conversation.id]: [] }, s.messagePagesByChat),
        tab: 'chat',
      };
    });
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
    set((s) => {
      const nextModels = { ...s.modelsCache };
      for (const k of Object.keys(nextModels)) {
        if (k.startsWith(`${id}:`)) delete nextModels[k];
      }
      const nextCmds = { ...s.commandsCache };
      for (const k of Object.keys(nextCmds)) {
        if (k.startsWith(`${id}:`)) delete nextCmds[k];
      }
      const nextQuota = { ...s.quotaCache };
      delete nextQuota[id];
      return {
        nodes: s.nodes.filter((n) => n.id !== id),
        modelsCache: nextModels,
        commandsCache: nextCmds,
        quotaCache: nextQuota,
      };
    }),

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

  upsertConversationLocal: conv =>
    set(s => ({ conversations: mergeConversations(s.conversations, new Map([[conv.id, conv]])) })),

  removeConversationLocal: (id) => {
    const prevActive = get().activeChatId;
    const nextActive =
      prevActive === id ? get().conversations.filter((c) => c.id !== id)[0]?.id || null : prevActive;
    if (prevActive === id) { ++activeChatReqSeq; saveActiveChatId(nextActive); }
    set((s) => {
      const next = s.conversations.filter((c) => c.id !== id);
      const { [id]: _m, ...restMsgs } = s.messagesByChat;
      const { [id]: _page, ...restPages } = s.messagePagesByChat;
      const { queuedByChat, queuePausedByChat } = readQueues();
      const { [id]: removed, ...restQueued } = queuedByChat;
      const { [id]: _p, ...restPaused } = queuePausedByChat;
      const { [id]: _d, ...restDrafts } = s.draftsByChat;
      const { [id]: _mesh, ...meshDraftsByChat } = s.meshDraftsByChat;
      saveMeshDraft(id);
      const { [id]: _uploads, ...restUploads } = s.uploadsByChat;
      const { [id]: _sending, ...sendingByChat } = s.sendingByChat;
      for (const item of removed || []) removeQueueItem(id, item.id);
      writePause(id, false);
      saveDrafts(restDrafts);
      const nextRunning = { ...s.runningChatIds };
      delete nextRunning[id];
      const nextUnread = { ...s.unreadChatIds };
      if (nextUnread[id]) {
        delete nextUnread[id];
        saveUnreadChats(nextUnread);
      }
      return {
        conversations: next,
        activeChatId: nextActive,
        delegationIndex: prevActive === id ? null : s.delegationIndex,
        delegations: s.delegations.filter(d => d.conversationId !== id),
        messagesByChat: restMsgs,
        messagePagesByChat: restPages,
        queuedByChat: restQueued,
        queuePausedByChat: restPaused,
        draftsByChat: restDrafts,
        meshDraftsByChat,
        uploadsByChat: restUploads,
        sendingByChat,
        runningChatIds: nextRunning,
        unreadChatIds: nextUnread,
      };
    });
    if (prevActive === id && nextActive) {
      void get().setActiveChatId(nextActive);
    }
  },

  setMessagesLocal: (chatId, messages, preservePage = false) => {
    if (get().activeChatId === chatId) ++activeChatReqSeq;
    // Full replacement after rollback, edit or regeneration also removes
    // delegations attached to discarded turns. A partial optimistic edit cannot.
    const parents = preservePage ? null : new Set(messages.map(m => m.id));
    const keep = (d: DelegationSummary) =>
      d.conversationId !== chatId || !d.parentMessageId || parents?.has(d.parentMessageId);
    set((s) => ({
      ...(s.activeChatId === chatId ? { loadingChat: false, loadFailed: false } : {}),
      ...(parents && {
        delegations: s.delegations.filter(keep),
        delegationIndex: s.activeChatId === chatId && s.delegationIndex ? s.delegationIndex.filter(keep) : s.delegationIndex,
      }),
      ...limitHistoryCache(s.activeChatId, { ...s.messagesByChat, [chatId]: messages }, {
        ...s.messagePagesByChat,
        [chatId]: preservePage && s.messagePagesByChat[chatId]
          ? { ...s.messagePagesByChat[chatId], loading: false }
          : { hasMore: false, nextBefore: null, loading: false },
      }),
      runningChatIds: { ...s.runningChatIds, [chatId]: messages.some((m) => m.status === 'streaming') },
    }));
  },

  upsertMessageLocal: (msg) => get().upsertMessagesBatchLocal([msg]),

  upsertMessagesBatchLocal: (msgs) => {
    if (msgs.length) set(s => messagePatch(s, msgs));
  },

  acceptSentTurn: ({ userMessage, assistantMessage }) => {
    // SSE may have already delivered both messages and started appending
    // content before the POST response reaches this tab.
    const cached = get().messagesByChat[userMessage.conversationId] ?? [];
    const missing = [userMessage, assistantMessage].filter(msg => {
      const current = cached.find(m => m.id === msg.id);
      return !current || (current.status === 'streaming' && msg.status !== 'streaming');
    });
    get().upsertMessagesBatchLocal(missing);
  },

  enqueueMessage: (chatId, item) => {
    writeQueueKey(itemKey(chatId, item.id), JSON.stringify(item));
    syncQueues();
  },

  shiftQueuedMessage: (chatId) => {
    const head = readQueues().queuedByChat[chatId]?.[0];
    if (head) get().removeQueuedMessage(chatId, head.id);
    return head ?? null;
  },

  removeQueuedMessage: (chatId, itemId) => {
    removeQueueItem(chatId, itemId);
    syncQueues();
  },

  setQueuePaused: (chatId, paused) => {
    writePause(chatId, paused);
    syncQueues();
  },

  setChatDraft: (chatKey, updater) =>
    set((s) => {
      const prev = s.draftsByChat[chatKey] || EMPTY_DRAFT;
      const updated: ChatDraft =
        typeof updater === 'function' ? updater(prev) : { ...prev, ...updater };
      const isEmpty =
        !updated.text && updated.attachments.length === 0 && updated.pastedBlocks.length === 0;
      const next = { ...s.draftsByChat };
      if (isEmpty) delete next[chatKey];
      else next[chatKey] = updated;
      saveDrafts(next);
      return { draftsByChat: next };
    }),

  clearChatDraft: (chatKey) =>
    set((s) => {
      if (!s.draftsByChat[chatKey]) return s;
      const next = { ...s.draftsByChat };
      delete next[chatKey];
      saveDrafts(next);
      return { draftsByChat: next };
    }),

  upsertDelegationLocal: d => set(s => delegationPatch(s, new Map([[d.id, d]]))),

  setAgentConfigCache: (nodeId, agent, config) =>
    set((s) => {
      const key = `${nodeId}:${agent}`;
      const next = { ...s.agentConfigCache, [key]: { config, updatedAt: Date.now() } };
      saveAgentConfigCache(next);
      return { agentConfigCache: next };
    }),

  setAgentProfilesCache: (profiles, favorites) =>
    set((s) => ({
      agentProfilesCache: {
        profiles,
        favorites: favorites ?? s.agentProfilesCache.favorites,
        loaded: true,
      },
    })),

  setAgentFetchedModelsCache: (key, models, sourceUrl) =>
    set((s) => ({
      agentFetchedModelsCache: {
        ...s.agentFetchedModelsCache,
        [key]: { models, sourceUrl },
      },
    })),

  upsertApprovalLocal: (a) =>
    set((s) => {
      const idx = s.approvals.findIndex((x) => x.id === a.id);
      const next = idx === -1 ? [a, ...s.approvals] : s.approvals.map((x, i) => (i === idx ? a : x));
      return { approvals: next.slice(0, 60) };
    }),
}));
