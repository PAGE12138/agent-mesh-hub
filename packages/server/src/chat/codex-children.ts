import type { ChatStep, CodexChildSession } from '@agenthub/shared';

type ChildStatus = CodexChildSession['status'];
const states = new Map<string, ChildStatus>([
  ['pendingInit', 'pending'], ['running', 'running'], ['completed', 'completed'],
  ['errored', 'failed'], ['interrupted', 'interrupted'], ['shutdown', 'closed'], ['notFound', 'unknown'],
]);

function preview(value: unknown, limit: number) {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  return value.length > limit ? `${value.slice(0, limit)}\n…` : value;
}

export function codexChildStep(child: CodexChildSession, ts: number): ChatStep {
  const busy = child.status === 'running' || child.status === 'pending';
  const error = child.status === 'failed' || child.status === 'interrupted';
  return {
    id: `codex-child:${child.threadId}`, kind: 'tool', toolName: 'codexChild', ts,
    title: child.status === 'unknown' ? '子对话 · 状态未确认' : 'Codex 子对话',
    detail: preview(child.prompt ?? child.path ?? child.threadId, 120),
    status: busy ? 'running' : error ? 'error' : 'done', codexChild: child,
  };
}

export function captureCodexChildren(parentThreadId: string, item: Record<string, unknown>,
  previous: (key: string) => ChatStep | undefined, save: (key: string, step: ChatStep) => void) {
  const activity = item.type === 'subAgentActivity';
  if (!activity && item.senderThreadId !== parentThreadId) return;
  const snapshots = !activity && item.agentsStates && typeof item.agentsStates === 'object' && !Array.isArray(item.agentsStates)
    ? item.agentsStates as Record<string, { status?: unknown; message?: unknown }> : {};
  const ids = activity ? [item.agentThreadId] : [
    ...(Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds : []), ...Object.keys(snapshots),
  ];
  for (const threadId of new Set(ids)) {
    if (typeof threadId !== 'string' || !threadId || threadId.length > 160 || threadId === parentThreadId) continue;
    const key = `codex-child:${threadId}`;
    const step = previous(key);
    const old = step?.codexChild;
    const snapshot = Object.hasOwn(snapshots, threadId) ? snapshots[threadId] : undefined;
    const result = preview(snapshot?.message, 16000);
    let status = states.get(String(snapshot?.status));
    if (activity) {
      if (item.kind === 'started') status = 'running';
      if (item.kind === 'completed') status = 'completed';
      if (item.kind === 'interrupted') status = 'interrupted';
    } else if (!status && item.status === 'completed') {
      if (item.tool === 'spawnAgent') status = 'pending';
      if (item.tool === 'closeAgent') status = 'closed';
      if (item.tool === 'interruptAgent') status = 'interrupted';
    }
    if (old && ((status === 'pending' && old.status !== 'unknown') || (['completed', 'failed', 'interrupted'].includes(old.status) &&
      (status === 'closed' || status === 'unknown' || activity)))) status = old.status;
    const child: CodexChildSession = {
      threadId, parentThreadId, status: status ?? old?.status ?? 'unknown',
      path: preview(item.agentPath, 160) ?? old?.path,
      model: preview(item.model, 160) ?? old?.model,
      prompt: old?.prompt ?? preview(item.prompt, 3000), result: result ?? old?.result,
    };
    save(key, codexChildStep(child, step?.ts ?? Date.now()));
  }
}
