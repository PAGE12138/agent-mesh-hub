import type { HubStore } from '../db/store.js';

interface Waiter {
  start: () => void;
  cancel: () => void;
}

interface Lane {
  running: number;
  waiting: Waiter[];
}

// Limit headless processes only. Probes, SSH control and aborts must remain available.
const schedulers = new WeakMap<HubStore, Map<string, Lane>>();

export async function withNodeCapacity<T>(
  store: HubStore, nodeId: string, signal: AbortSignal | undefined,
  nested: boolean, run: () => Promise<T>,
): Promise<T> {
  signal?.throwIfAborted();
  const lanes = schedulers.get(store) ?? new Map<string, Lane>();
  schedulers.set(store, lanes);
  const lane = lanes.get(nodeId) ?? { running: 0, waiting: [] };
  lanes.set(nodeId, lane);
  const capacity = () => Math.max(1, store.getNode(nodeId)?.maxConcurrency ?? 1);

  // A synchronous MCP caller holds its own slot until the peer returns.
  // Never form a wait cycle when a nested target is saturated.
  if (nested && lane.running >= capacity()) throw new Error('协同设备已达并发上限，请稍后重试');
  await new Promise<void>((resolve, reject) => {
    const waiter: Waiter = {
      start() {
        signal?.removeEventListener('abort', waiter.cancel);
        lane.running++;
        resolve();
      },
      cancel() {
        const index = lane.waiting.indexOf(waiter);
        if (index >= 0) lane.waiting.splice(index, 1);
        reject(new Error('已取消排队任务'));
      },
    };
    signal?.addEventListener('abort', waiter.cancel, { once: true });
    lane.waiting.push(waiter);
    while (lane.waiting.length && lane.running < capacity()) lane.waiting.shift()!.start();
  });
  try {
    signal?.throwIfAborted();
    if (!store.getNode(nodeId)) throw new Error('设备已删除');
    return await run();
  } finally {
    lane.running--;
    while (lane.waiting.length && lane.running < capacity()) lane.waiting.shift()!.start();
    if (!lane.running && !lane.waiting.length) lanes.delete(nodeId);
  }
}
