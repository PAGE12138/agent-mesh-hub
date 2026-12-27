import type { AgentType, DelegationRecord, DelegationSummary, NodeRecord, QueuedRun } from '@agenthub/shared';

export type MeshStatus = 'running' | 'queued' | 'done' | 'error' | 'stopped';
type WaitingPeers = Record<string, QueuedRun>;

export function isSshCommandDelegation(d: DelegationSummary) {
  return !d.childId && d.prompt.startsWith('[SSH] ');
}

export function meshStatus(d: DelegationSummary, waiting?: WaitingPeers): MeshStatus {
  if (d.status === 'running' && waiting?.[d.id]) return 'queued';
  // The API records both manual stop paths as errors.
  if (d.status === 'error' && (d.error === '已手动停止该跨机任务' || d.error === '已手动停止运行')) return 'stopped';
  return d.status;
}

// A live command or a failed task takes precedence over an unrelated successful reply.
export function meshFocus(rows: DelegationSummary[]) {
  return rows.find(d => d.status === 'running' && !isSshCommandDelegation(d))
    ?? rows.find(d => d.status === 'running')
    ?? rows.find(d => meshStatus(d) === 'error')
    ?? rows.find(d => !isSshCommandDelegation(d))
    ?? rows[0];
}

export interface MeshSettings {
  model?: string;
  reasoningEffort?: string;
}

export interface MeshTarget extends MeshSettings {
  key: string;
  childId?: string;
  fresh?: boolean;
  nodeId: string;
  nodeName: string;
  agent: AgentType;
}

export function meshTargets(rows: DelegationSummary[], nodes: NodeRecord[], primary: string, includeAvailable = false) {
  const names = new Map(nodes.map(n => [n.id, n.name]));
  const targets = new Map<string, MeshTarget>();
  function add(nodeId: string, agent: AgentType, settings?: MeshSettings, fresh = false) {
    const key = nodeId + ':' + agent;
    if (nodeId === '__user__' || primary === key || !names.has(nodeId)) return;
    const previous = targets.get(key);
    if (previous && (!settings || previous.model !== undefined)) return;
    targets.set(key, { key, nodeId, nodeName: names.get(nodeId)!, agent, fresh,
      model: settings?.model, reasoningEffort: settings?.reasoningEffort });
  }
  for (let i = rows.length - 1; i >= 0; i--) {
    const d = rows[i];
    if (d.childId || isSshCommandDelegation(d)) continue;
    add(d.toNodeId, d.toAgent, d);
    add(d.fromNodeId, d.fromAgent);
  }
  // Command-only histories can start a dialogue on the command's destination.
  if (!targets.size) {
    for (let i = rows.length - 1; i >= 0; i--) if (!rows[i].childId) add(rows[i].toNodeId, rows[i].toAgent);
  }
  if (includeAvailable) {
    for (const node of nodes) {
      if (node.isolated) continue;
      for (const agent of node.agents ?? []) {
        if (agent === 'agy' || agent === 'codex' || agent === 'claude' || agent === 'penguin') add(node.id, agent, undefined, true);
      }
    }
  }
  return [...targets.values()];
}

export interface MeshFilters {
  query: string;
  nodeId: string | null;
  status: MeshStatus | 'all';
}

export const emptyFilters: MeshFilters = { query: '', nodeId: null, status: 'all' };

export function hasMeshBody(d: DelegationSummary): d is DelegationRecord {
  return 'resultText' in d;
}

export function filterMesh(
  rows: DelegationSummary[], names: Map<string, string>, waiting: WaitingPeers,
  filters: MeshFilters, matchIds?: ReadonlySet<string>,
) {
  const query = filters.query.trim().toLowerCase();
  const matches = (v?: string | null) => v?.toLowerCase().includes(query);
  const counts = { all: 0, running: 0, queued: 0, done: 0, error: 0, stopped: 0 };
  const results = rows.filter(d => {
    if (filters.nodeId && d.toNodeId !== filters.nodeId && d.fromNodeId !== filters.nodeId) return false;
    if (query && hasMeshBody(d)) {
      const fields = [names.get(d.fromNodeId), names.get(d.toNodeId), d.prompt, d.error, d.cwd, d.resultText];
      if (!isSshCommandDelegation(d)) fields.push(d.toAgent, d.fromAgent);
      if (!fields.some(matches)) return false;
    } else if (query && !matchIds?.has(d.id)) return false;
    const status = meshStatus(d, waiting);
    counts.all++;
    counts[status]++;
    return filters.status === 'all' || status === filters.status;
  });
  return { results, counts };
}

export function meshRoutes(rows: DelegationSummary[], waiting: WaitingPeers) {
  const routes = new Map<string, Map<string, { total: number; running: number; queued: number }>>();
  for (const d of rows) {
    if (!routes.has(d.fromNodeId)) routes.set(d.fromNodeId, new Map());
    const targets = routes.get(d.fromNodeId)!;
    const link = targets.get(d.toNodeId) ?? { total: 0, running: 0, queued: 0 };
    const status = meshStatus(d, waiting);
    link.total++;
    if (status === 'running' || status === 'queued') link[status]++;
    targets.set(d.toNodeId, link);
  }
  return routes;
}

// Drafts live above the modal so closing it or receiving a late POST response
// cannot move text between conversations or between agents on the same node.
export interface MeshAttempt extends MeshSettings {
  requestId: string;
  prompt: string;
  notifyPrimary: boolean;
}

export function meshAttempt(text: string, notifyPrimary: boolean, retry?: MeshAttempt, settings: MeshSettings = {}): MeshAttempt {
  const prompt = text.trim();
  if (retry?.prompt === prompt && retry.notifyPrimary === notifyPrimary && retry.model === settings.model &&
      retry.reasoningEffort === settings.reasoningEffort) return retry;
  // getRandomValues is also available on LAN HTTP.
  const requestId = 'peer-' + Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
  return { requestId, prompt, notifyPrimary, ...settings };
}

interface PeerDraft {
  settings?: MeshSettings;
  notify?: boolean;
  text: string;
  sending: boolean;
  retry?: MeshAttempt;
  pending?: MeshAttempt;
}

export interface MeshDraft {
  target?: string;
  notify?: boolean;
  peers: Record<string, PeerDraft>;
}

export interface ManualChild {
  id: string;
  title: string;
  count: number;
  latest?: DelegationSummary;
  hasDraft?: boolean;
}

export function manualChildren(rows: DelegationSummary[], draft?: MeshDraft) {
  const children = new Map<string, ManualChild>();
  for (const row of rows) {
    const id = row.childId;
    if (!id) continue;
    const child = children.get(id) ?? { id, title: row.prompt, count: 0 };
    child.count++;
    child.latest = row;
    children.set(id, child);
  }
  for (const [key, peer] of Object.entries(draft?.peers ?? {})) {
    if (!key.startsWith('child:') || !(peer.text || peer.pending)) continue;
    const id = key.slice(6);
    const child = children.get(id) ?? { id, title: peer.text || peer.pending!.prompt, count: 0 };
    child.hasDraft = true;
    children.set(id, child);
  }
  return [...children.values()].sort((left, right) =>
    (right.latest?.startedAt ?? Infinity) - (left.latest?.startedAt ?? Infinity));
}

export type MeshEdit =
  | { kind: 'settings'; key: string; settings: MeshSettings }
  | { kind: 'childNotify'; key: string; enabled: boolean }
  | { kind: 'notify'; enabled: boolean }
  | { kind: 'select'; key: string }
  | { kind: 'edit'; key: string; text: string }
  | { kind: 'finish'; key: string; text: string; retry?: MeshAttempt }
  | { kind: 'dismiss'; key: string }
  | { kind: 'send'; key: string; attempt: MeshAttempt };

export function editMeshDraft(state: Record<string, MeshDraft>, action: MeshEdit & { chatId: string }) {
  const chat: MeshDraft = state[action.chatId] ?? { peers: {} };
  if (action.kind === 'notify') return { ...state, [action.chatId]: { ...chat, notify: action.enabled } };
  const { key } = action;
  if (action.kind === 'select') return { ...state, [action.chatId]: { ...chat, target: key } };
  const previous = chat.peers[key] ?? { text: '', sending: false };
  let peer: PeerDraft;
  if (action.kind === 'settings') {
    peer = { ...previous, settings: action.settings };
  } else if (action.kind === 'childNotify') {
    peer = { ...previous, notify: action.enabled };
  } else if (action.kind === 'send') {
    peer = { sending: true, text: previous.pending ? previous.text : '', pending: action.attempt };
  } else if (action.kind === 'dismiss') {
    peer = { sending: false, text: previous.text };
  } else if (action.kind === 'edit') {
    peer = { ...previous, text: action.text };
  } else if (action.retry && previous.text) {
    // The server may already have accepted the first prompt. Never prepend
    // it to new typing and submit the combination with a fresh request ID.
    peer = { sending: false, text: previous.text, pending: action.retry };
  } else {
    peer = { sending: false, text: [action.text, previous.text].filter(Boolean).join('\n'),
      ...(action.retry ? { retry: action.retry } : {}) };
  }
  if (previous.settings && !peer.settings) peer.settings = previous.settings;
  if (previous.notify !== undefined && peer.notify === undefined) peer.notify = previous.notify;
  const peers = { ...chat.peers, [key]: peer };
  if (!peer.sending && !peer.text && !peer.pending && !peer.settings && peer.notify === undefined) delete peers[key];
  return { ...state, [action.chatId]: { ...chat, peers } };
}
