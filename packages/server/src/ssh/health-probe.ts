import type { NodeRecord } from '@agenthub/shared';
import type { HubStore } from '../db/store.js';
import type { SshPoolManager } from './node-pool.js';
import { hubEvents } from '../events.js';
import { extractMarkedJson, isWindowsNode, WINDOWS_PROBE_CMD } from './windows-ps.js';

const PROBE_CMD = `
MEM_TOTAL=$(awk '/MemTotal:/ {print int($2/1024)}' /proc/meminfo 2>/dev/null)
[ -z "$MEM_TOTAL" ] && command -v sysctl >/dev/null 2>&1 && MEM_TOTAL=$(sysctl -n hw.memsize 2>/dev/null | awk '{print int($1/1048576)}')
MEM_AVAIL=$(awk '/MemAvailable:/ {print int($2/1024)}' /proc/meminfo 2>/dev/null)
[ -z "$MEM_AVAIL" ] && MEM_AVAIL=$(awk '/MemFree:/ {print int($2/1024)}' /proc/meminfo 2>/dev/null)
MEM_TOTAL=\${MEM_TOTAL:-0}
MEM_AVAIL=\${MEM_AVAIL:-$MEM_TOTAL}
LOAD=$(cut -d' ' -f1-3 /proc/loadavg 2>/dev/null || echo "0 0 0")
HAS_TMUX=0
command -v tmux >/dev/null 2>&1 && HAS_TMUX=1
printf 'AGENTHUB_JSON:{"memTotalMb":%s,"memAvailMb":%s,"load":"%s","hasTmux":%s}\\n' "$MEM_TOTAL" "$MEM_AVAIL" "$LOAD" "$HAS_TMUX"
`.trim().split('\n').join('; ');

interface ProbePayload {
  memTotalMb: number;
  memAvailMb: number;
  load: string;
  hasTmux: number;
}

export async function probeNode(
  node: NodeRecord,
  pools: SshPoolManager,
  store: HubStore,
  opts?: { persistThrottleMs?: number },
): Promise<NodeRecord | null> {
  const conn = pools.get(node);
  try {
    let parsed: ProbePayload | null = null;
    if (isWindowsNode(node)) {
      const res = await conn.exec(WINDOWS_PROBE_CMD, { timeoutMs: 10_000 });
      parsed = extractMarkedJson<ProbePayload>(res.stdout);
    } else {
      const res = await conn.exec(PROBE_CMD, { timeoutMs: 8000 });
      parsed = extractMarkedJson<ProbePayload>(res.stdout);
      // Auto-upgrade legacy Windows nodes that weren't tagged yet
      if (!parsed) {
        const winRes = await conn.exec(WINDOWS_PROBE_CMD, { timeoutMs: 10_000 });
        parsed = extractMarkedJson<ProbePayload>(winRes.stdout);
        if (parsed) {
          const nextTags = Array.from(new Set([...node.tags, 'windows']));
          store.patchNode(node.id, { tags: nextTags });
        }
      }
    }

    if (!parsed) throw new Error('Probe output did not contain valid JSON');

    const updated = store.updateNodeProbe(
      node.id,
      {
        status: 'online',
        memTotalMb: Number(parsed.memTotalMb || 0),
        memAvailMb: Number(parsed.memAvailMb || 0),
        loadAvg: parsed.load || '0 0 0',
        hasTmux: Boolean(parsed.hasTmux),
        lastError: null,
      },
      opts,
    );
    if (updated) hubEvents.broadcast('node.updated', updated);
    return updated;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const updated = store.updateNodeProbe(
      node.id,
      {
        status: 'offline',
        lastError: message,
      },
      opts,
    );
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
      await Promise.allSettled(nodes.map((n) => probeNode(n, pools, store, { persistThrottleMs: 120_000 })));
    } finally {
      running = false;
    }
  };
  void tick();
  const timer = setInterval(() => void tick(), intervalMs);
  return () => clearInterval(timer);
}
