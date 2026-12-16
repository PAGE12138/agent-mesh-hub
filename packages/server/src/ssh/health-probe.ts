import type { NodeRecord } from '@agenthub/shared';
import type { HubStore } from '../db/store.js';
import type { SshPoolManager } from './node-pool.js';
import { hubEvents } from '../events.js';

const PROBE_CMD = `
MEM_TOTAL=$(awk '/MemTotal:/ {print int($2/1024)}' /proc/meminfo 2>/dev/null || echo 0)
MEM_AVAIL=$(awk '/MemAvailable:/ {print int($2/1024)}' /proc/meminfo 2>/dev/null || echo 0)
LOAD=$(cut -d' ' -f1-3 /proc/loadavg 2>/dev/null || echo "0 0 0")
HAS_TMUX=0
command -v tmux >/dev/null 2>&1 && HAS_TMUX=1
printf '{"memTotalMb":%s,"memAvailMb":%s,"load":"%s","hasTmux":%s}\n' "$MEM_TOTAL" "$MEM_AVAIL" "$LOAD" "$HAS_TMUX"
`;

export async function probeNode(
  node: NodeRecord,
  pools: SshPoolManager,
  store: HubStore,
): Promise<NodeRecord | null> {
  const conn = pools.get(node);
  try {
    const res = await conn.exec(PROBE_CMD, { timeoutMs: 8000 });
    const line = res.stdout.trim().split('\n').pop() || '';
    const parsed = JSON.parse(line) as {
      memTotalMb: number;
      memAvailMb: number;
      load: string;
      hasTmux: number;
    };

    const updated = store.updateNodeProbe(node.id, {
      status: 'online',
      memTotalMb: parsed.memTotalMb,
      memAvailMb: parsed.memAvailMb,
      loadAvg: parsed.load,
      hasTmux: Boolean(parsed.hasTmux),
      lastError: null,
    });
    if (updated) hubEvents.broadcast('node.updated', updated);
    return updated;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const updated = store.updateNodeProbe(node.id, {
      status: 'offline',
      lastError: message,
    });
    if (updated) hubEvents.broadcast('node.updated', updated);
    return updated;
  }
}

export function startHealthProbeLoop(pools: SshPoolManager, store: HubStore, intervalMs: number) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const nodes = store.listNodes();
      await Promise.allSettled(nodes.map((n) => probeNode(n, pools, store)));
    } finally {
      running = false;
    }
  };
  void tick();
  const timer = setInterval(() => void tick(), intervalMs);
  return () => clearInterval(timer);
}
