import type { NodeCapacity, QueuedRun } from '@agenthub/shared';
import type { HubStore } from '../db/store.js';
import { hubEvents } from '../events.js';

interface Task extends Omit<QueuedRun, 'reason'> {
  lock: string;
  agent: string;
  sessionId?: () => string | null | undefined;
}

interface Waiter {
  task?: Task;
  reason?: QueuedRun['reason'];
  start: () => void;
  cancel: () => void;
}

interface Lane {
  running: number;
  waiting: Set<Waiter>;
  locks: Set<string>;
}

// Only headless processes use these slots. Control commands and stops never queue here.
const schedulers = new WeakMap<HubStore, Map<string, Lane>>();

function locked(lane: Lane, task?: Task) {
  if (!task) return false;
  if (lane.locks.has(task.lock)) return true;
  const sid = task.sessionId?.();
  return !!sid && lane.locks.has(`session:${task.agent}:${sid}`);
}

function snapshot(nodeId: string, lane: Lane): NodeCapacity {
  const queued: QueuedRun[] = [];
  for (const { task, reason } of lane.waiting) {
    if (!task) continue;
    const { conversationId, messageId, delegationId } = task;
    queued.push({ conversationId, messageId, delegationId, reason: reason ?? 'capacity' });
  }
  return { nodeId, running: lane.running, queued };
}

export function capacitySnapshot(store: HubStore) {
  return Array.from(schedulers.get(store) ?? [], ([id, lane]) => snapshot(id, lane));
}

// Reserve all eligible slots synchronously in arrival order. A busy session
// must not hold a device slot or block unrelated conversations behind it.
export function refreshNodeCapacity(store: HubStore, nodeId: string) {
  const lanes = schedulers.get(store);
  const lane = lanes?.get(nodeId);
  if (!lane) return;
  if (lane.waiting.size) {
    const limit = store.getNode(nodeId)?.maxConcurrency;
    for (const waiter of lane.waiting) {
      if (limit === undefined) waiter.cancel();
      else if (lane.running >= limit) waiter.reason = 'capacity';
      else if (locked(lane, waiter.task)) waiter.reason = 'session';
      else waiter.start();
    }
  }
  if (!lane.running && !lane.waiting.size) lanes!.delete(nodeId);
  hubEvents.broadcast('node.capacity', snapshot(nodeId, lane));
}

export async function withNodeCapacity<T>(
  store: HubStore, nodeId: string, signal: AbortSignal | undefined,
  nested: boolean, run: (bindSession: (sid: string) => void) => Promise<T>, task?: Task,
): Promise<T> {
  signal?.throwIfAborted();
  const lanes = schedulers.get(store) ?? new Map<string, Lane>();
  schedulers.set(store, lanes);
  const lane: Lane = lanes.get(nodeId) ?? { running: 0, waiting: new Set(), locks: new Set() };
  lanes.set(nodeId, lane);

  // A synchronous MCP caller retains its own slot until the peer returns.
  if (nested) {
    if (locked(lane, task)) throw new Error('此协同会话正在运行，请在完成后重试');
    if (lane.running >= (store.getNode(nodeId)?.maxConcurrency ?? 1)) {
      throw new Error('协同设备已达并发上限，请稍后重试');
    }
  }

  // A new CLI session only reveals its ID after launch. Protect that ID
  // too, including when another chat imports a peer session.
  const held = new Set<string>();
  const bindSession = (sid: string) => {
    if (!task || !sid) return;
    const key = `session:${task.agent}:${sid}`;
    if (!lane.locks.has(key)) {
      held.add(key);
      lane.locks.add(key);
    }
  };
  await new Promise<void>((resolve, reject) => {
    const waiter: Waiter = {
      task,
      start() {
        lane.waiting.delete(waiter);
        signal?.removeEventListener('abort', onAbort);
        if (task) {
          held.add(task.lock);
          lane.locks.add(task.lock);
          bindSession(task.sessionId?.() ?? '');
        }
        lane.running++;
        resolve();
      },
      cancel() {
        lane.waiting.delete(waiter);
        signal?.removeEventListener('abort', onAbort);
        reject(new Error(signal?.aborted ? '已取消排队任务' : '设备已删除'));
      },
    };
    const onAbort = () => {
      waiter.cancel();
      refreshNodeCapacity(store, nodeId);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    lane.waiting.add(waiter);
    refreshNodeCapacity(store, nodeId);
  });
  try {
    // Stop can win between admission and this promise continuation.
    signal?.throwIfAborted();
    if (!store.getNode(nodeId)) throw new Error('设备已删除');
    return await run(bindSession);
  } finally {
    for (const key of held) lane.locks.delete(key);
    lane.running--;
    refreshNodeCapacity(store, nodeId);
  }
}
