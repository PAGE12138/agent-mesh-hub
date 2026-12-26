import type { AgentType, DelegationRecord, NodeRecord, QueuedRun } from '@agenthub/shared';

export type MeshStatus = 'running' | 'queued' | 'done' | 'error' | 'stopped';
type WaitingPeers = Record<string, QueuedRun>;

export function isSshCommandDelegation(d: DelegationRecord) {
  return d.prompt.startsWith('[SSH] ');
}

export function meshStatus(d: DelegationRecord, waiting?: WaitingPeers): MeshStatus {
  if (d.status === 'running' && waiting?.[d.id]) return 'queued';
  // The API records both manual stop paths as errors.
  if (d.status === 'error' && (d.error === '已手动停止该跨机任务' || d.error === '已手动停止运行')) return 'stopped';
  return d.status;
}

// A live command or a failed task takes precedence over an unrelated successful reply.
export function meshFocus(rows: DelegationRecord[]) {
  return rows.find(d => d.status === 'running' && !isSshCommandDelegation(d))
    ?? rows.find(d => d.status === 'running')
    ?? rows.find(d => meshStatus(d) === 'error')
    ?? rows.find(d => !isSshCommandDelegation(d))
    ?? rows[0];
}

export interface MeshTarget {
  key: string;
  nodeId: string;
  nodeName: string;
  agent: AgentType;
}

export function meshTargets(rows: DelegationRecord[], nodes: NodeRecord[], primary: string) {
  const names = new Map(nodes.map(n => [n.id, n.name]));
  const targets = new Map<string, MeshTarget>();
  function add(nodeId: string, agent: AgentType) {
    const key = nodeId + ':' + agent;
    if (nodeId === '__user__' || primary === key || targets.has(key) || !names.has(nodeId)) return;
    targets.set(key, { key, nodeId, nodeName: names.get(nodeId)!, agent });
  }
  for (let i = rows.length - 1; i >= 0; i--) {
    const d = rows[i];
    if (isSshCommandDelegation(d)) continue;
    add(d.toNodeId, d.toAgent);
    add(d.fromNodeId, d.fromAgent);
  }
  // Command-only histories can start a dialogue on the command's destination.
  if (!targets.size) {
    for (let i = rows.length - 1; i >= 0; i--) add(rows[i].toNodeId, rows[i].toAgent);
  }
  return [...targets.values()];
}

export interface MeshFilters {
  query: string;
  nodeId: string | null;
  status: MeshStatus | 'all';
}

export const emptyFilters: MeshFilters = { query: '', nodeId: null, status: 'all' };

export function filterMesh(rows: DelegationRecord[], names: Map<string, string>, waiting: WaitingPeers, filters: MeshFilters) {
  const query = filters.query.trim().toLowerCase();
  const matches = (v?: string | null) => v?.toLowerCase().includes(query);
  const counts = { all: 0, running: 0, queued: 0, done: 0, error: 0, stopped: 0 };
  const results = rows.filter(d => {
    if (filters.nodeId && d.toNodeId !== filters.nodeId && d.fromNodeId !== filters.nodeId) return false;
    if (query) {
      const fields = [names.get(d.fromNodeId), names.get(d.toNodeId), d.prompt, d.error, d.cwd, d.resultText];
      if (!isSshCommandDelegation(d)) fields.push(d.toAgent, d.fromAgent);
      if (!fields.some(matches)) return false;
    }
    const status = meshStatus(d, waiting);
    counts.all++;
    counts[status]++;
    return filters.status === 'all' || status === filters.status;
  });
  return { results, counts };
}

export function meshRoutes(rows: DelegationRecord[], waiting: WaitingPeers) {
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
export interface MeshDraft {
  target?: string;
  notify?: boolean;
  peers: Record<string, { text: string; sending: boolean }>;
}
export type MeshEdit =
  | { kind: 'notify'; enabled: boolean }
  | { kind: 'select'; key: string }
  | { kind: 'edit' | 'finish'; key: string; text: string }
  | { kind: 'send'; key: string };

export function editMeshDraft(state: Record<string, MeshDraft>, action: MeshEdit & { chatId: string }) {
  const chat: MeshDraft = state[action.chatId] ?? { peers: {} };
  if (action.kind === 'notify') return { ...state, [action.chatId]: { ...chat, notify: action.enabled } };
  const { key } = action;
  if (action.kind === 'select') return { ...state, [action.chatId]: { ...chat, target: key } };
  const previous = chat.peers[key] ?? { text: '', sending: false };
  const peer = action.kind === 'send' ? { sending: true, text: '' }
    : action.kind === 'edit' ? { ...previous, text: action.text }
    : { sending: false, text: [action.text, previous.text].filter(Boolean).join('\n') };
  const peers = { ...chat.peers, [key]: peer };
  if (!peer.sending && !peer.text) delete peers[key];
  return { ...state, [action.chatId]: { ...chat, peers } };
}
