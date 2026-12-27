import type { ConversationRecord, DelegationSummary, QueuedRun } from '@agenthub/shared';

export type ActivityCount = { running: number; waiting: number };

export function collectActivity(
  conversations: ConversationRecord[], runningChats: Record<string, boolean>, waitingChats: Record<string, QueuedRun>,
  waitingPeers: Record<string, QueuedRun>, runningPeers: string[],
) {
  const byChat = new Map<string, string>();
  const byWorkspace = new Map<string, ActivityCount>();
  const total = { running: 0, waiting: 0 };
  const pinned = { running: 0, waiting: 0 };
  const active = new Set(runningPeers);
  const queued = new Set(Object.values(waitingPeers).map(task => task.conversationId));
  for (const chat of conversations) {
    const waiting = waitingChats[chat.id];
    const running = active.has(chat.id) || (runningChats[chat.id] && !waiting);
    if (!running && !waiting && !queued.has(chat.id)) continue;
    const kind = running ? 'running' : 'waiting';
    byChat.set(chat.id, running ? '' : waiting?.reason === 'session' ? '等待会话' : waiting ? '排队中' : '协同排队');
    total[kind]++;
    if (chat.pinned) pinned[kind]++;
    if (chat.workspaceId) {
      const counts = byWorkspace.get(chat.workspaceId) ?? { running: 0, waiting: 0 };
      counts[kind]++;
      byWorkspace.set(chat.workspaceId, counts);
    }
  }
  return { byChat, byWorkspace, pinned, total };
}

export function activityLabel({ running, waiting }: ActivityCount) {
  return [running && `${running} 个会话运行中`, waiting && `${waiting} 个会话排队中`].filter(Boolean).join('，');
}

export function collectToolActivity(rows: DelegationSummary[], waiting: Record<string, QueuedRun>) {
  const mesh = { count: 0, running: 0, queued: 0 };
  const children = { count: 0, running: 0, queued: 0 };
  const latest = new Map<string, DelegationSummary>();
  for (const row of rows) {
    if (row.childId) {
      if ((latest.get(row.childId)?.startedAt ?? -Infinity) <= row.startedAt) latest.set(row.childId, row);
      continue;
    }
    mesh.count++;
    if (row.status === 'running') mesh[waiting[row.id] ? 'queued' : 'running']++;
  }
  children.count = latest.size;
  for (const row of latest.values()) {
    if (row.status === 'running') children[waiting[row.id] ? 'queued' : 'running']++;
  }
  return { mesh, children };
}
