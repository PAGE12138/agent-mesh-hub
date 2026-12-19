import { Client } from 'ssh2';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import type { NodeRecord } from '@agenthub/shared';
import type { HubStore } from '../db/store.js';
import type { SshNodeConnection, SshPoolManager } from './node-pool.js';
import { hubEvents } from '../events.js';
import { config } from '../config.js';
import { extractMarkedJson, WINDOWS_DISCOVERY_CMD } from './windows-ps.js';

export function ensureHubPublicKey(): { keyPath: string; pubKey: string } {
  const sshDir = path.join(os.homedir(), '.ssh');
  mkdirSync(sshDir, { recursive: true, mode: 0o700 });
  const keyPath = path.join(sshDir, 'id_ed25519');
  const pubPath = `${keyPath}.pub`;

  if (!existsSync(keyPath) || !existsSync(pubPath)) {
    execFileSync('ssh-keygen', ['-t', 'ed25519', '-N', '', '-f', keyPath, '-C', 'agentmesh-hub']);
  }
  const pubKey = readFileSync(pubPath, 'utf8').trim();
  return { keyPath, pubKey };
}

function parseTarget(raw: string): { username: string; host: string; port: number } {
  let s = raw.trim().replace(/^ssh\s+/i, '');
  let port = 22;
  const pFlag = s.match(/-p\s+(\d+)/);
  if (pFlag) {
    port = Number(pFlag[1]);
    s = s.replace(/-p\s+\d+/, '').trim();
  }
  let username = os.userInfo().username || 'root';
  let hostPart = s;
  if (s.includes('@')) {
    const idx = s.indexOf('@');
    username = s.slice(0, idx).trim();
    hostPart = s.slice(idx + 1).trim();
  }
  if (hostPart.includes(':')) {
    const [h, p] = hostPart.split(':');
    hostPart = h.trim();
    if (Number(p) > 0) port = Number(p);
  }
  if (!hostPart) throw new Error('请输入有效的目标地址，例如 user@10.0.0.2');
  return { username, host: hostPart, port };
}

function authorizeKeyWithPassword(opts: {
  host: string;
  port: number;
  username: string;
  password: string;
  pubKey: string;
}): Promise<void> {
  return new Promise((resolve, reject) => {
    const client = new Client();
    let settled = false;

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(hardTimer);
      try {
        client.end();
      } catch {}
      reject(err);
    };

    const hardTimer = setTimeout(() => {
      fail(new Error('SSH 密码认证超时（12s），请确认目标 IP 可达且密码正确'));
    }, 12_000);

    client
      .on('keyboard-interactive', (_name, _instructions, _lang, prompts, finish) => {
        finish(prompts.map(() => opts.password));
      })
      .on('ready', () => {
        const cmd =
          'mkdir -p ~/.ssh && chmod 700 ~/.ssh && KEY=$(cat) && (grep -qxF "$KEY" ~/.ssh/authorized_keys 2>/dev/null || echo "$KEY" >> ~/.ssh/authorized_keys) && chmod 600 ~/.ssh/authorized_keys';
        client.exec(cmd, (err, stream) => {
          if (err) return fail(err);
          let stderr = '';
          stream.stderr.on('data', (d: Buffer) => {
            stderr += d.toString('utf8');
          });
          stream.on('close', (code: number | null) => {
            clearTimeout(hardTimer);
            try {
              client.end();
            } catch {}
            if (!settled) {
              settled = true;
              if (code === 0) resolve();
              else reject(new Error(`写入公钥失败 (exit ${code}): ${stderr}`));
            }
          });
          stream.end(opts.pubKey + '\n');
        });
      })
      .on('error', (err) => fail(err))
      .connect({
        host: opts.host,
        port: opts.port,
        username: opts.username,
        password: opts.password,
        tryKeyboard: true,
        readyTimeout: 10_000,
      });
  });
}

// Fast single-roundtrip POSIX discovery covering Linux, macOS, WSL2, and Git Bash.
export const DISCOVERY_SCRIPT = `
[ -f "$HOME/.profile" ] && . "$HOME/.profile" 2>/dev/null || true
export PATH="$HOME/.local/bin:$HOME/.local/node/bin:$HOME/.npm-global/bin:$HOME/.bun/bin:$HOME/.cargo/bin:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:$PATH"
for d in "$HOME"/.nvm/versions/node/*/bin /home/*/.local/bin "$APPDATA/npm" "$USERPROFILE/.local/bin" "$USERPROFILE/scoop/shims" "/c/Program Files/nodejs"; do
  [ -d "$d" ] && export PATH="$d:$PATH"
done
HOST_NAME=$(hostname -s 2>/dev/null || hostname 2>/dev/null || echo host)
MEM_TOTAL=$(awk '/MemTotal:/ {print int($2/1024)}' /proc/meminfo 2>/dev/null)
[ -z "$MEM_TOTAL" ] && command -v sysctl >/dev/null 2>&1 && MEM_TOTAL=$(sysctl -n hw.memsize 2>/dev/null | awk '{print int($1/1048576)}')
MEM_AVAIL=$(awk '/MemAvailable:/ {print int($2/1024)}' /proc/meminfo 2>/dev/null)
[ -z "$MEM_AVAIL" ] && MEM_AVAIL=$(awk '/MemFree:/ {print int($2/1024)}' /proc/meminfo 2>/dev/null)
MEM_TOTAL=\${MEM_TOTAL:-0}
MEM_AVAIL=\${MEM_AVAIL:-$MEM_TOTAL}
LOAD=$(cut -d' ' -f1-3 /proc/loadavg 2>/dev/null || echo "0 0 0")
CORES=$(nproc 2>/dev/null || sysctl -n hw.ncpu 2>/dev/null || echo 1)
CORES=\${CORES:-1}
HAS_TMUX=0
command -v tmux >/dev/null 2>&1 && HAS_TMUX=1
HAS_GPU=0
if command -v nvidia-smi >/dev/null 2>&1; then
  timeout 3 nvidia-smi -L >/dev/null 2>&1 && HAS_GPU=1
fi
AGENTS=""
for a in agy claude codex penguin; do
  if command -v "$a" >/dev/null 2>&1 || command -v "$a.cmd" >/dev/null 2>&1 || command -v "$a.exe" >/dev/null 2>&1; then
    AGENTS="\${AGENTS}\${AGENTS:+,}\$a"
  fi
done
OS_KIND="linux"
UNAME_S=$(uname -s 2>/dev/null || echo "")
case "$UNAME_S" in
  Darwin*) OS_KIND="macos" ;;
  MINGW*|MSYS*|CYGWIN*) OS_KIND="windows" ;;
esac
printf 'AGENTHUB_JSON:{"hostname":"%s","memTotalMb":%s,"memAvailMb":%s,"load":"%s","cores":%s,"hasTmux":%s,"hasGpu":%s,"agents":"%s","os":"%s"}\n' \
  "$HOST_NAME" "$MEM_TOTAL" "$MEM_AVAIL" "$LOAD" "$CORES" "$HAS_TMUX" "$HAS_GPU" "$AGENTS" "$OS_KIND"
`;

interface RawDiscoveryPayload {
  hostname?: string;
  memTotalMb?: number;
  memAvailMb?: number;
  load?: string;
  cores?: number;
  hasTmux?: number;
  hasGpu?: number;
  agents?: string;
  os?: string;
}

function normalizeDiscovery(info: RawDiscoveryPayload) {
  const detectedAgents = (info.agents || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return {
    hostname: info.hostname || '',
    memTotalMb: Number(info.memTotalMb || 0),
    memAvailMb: Number(info.memAvailMb || 0),
    load: info.load || '0 0 0',
    cores: Number(info.cores || 1),
    hasTmux: Boolean(info.hasTmux),
    hasGpu: Boolean(info.hasGpu),
    os: (info.os || 'linux') as 'linux' | 'macos' | 'windows',
    agents: detectedAgents,
  };
}

export async function runDiscoveryOnConn(conn: SshNodeConnection) {
  // 1. Try fast POSIX discovery (Linux / macOS / WSL2 / Git Bash)
  try {
    const res = await conn.exec(DISCOVERY_SCRIPT, { timeoutMs: 12_000 });
    const parsed = extractMarkedJson<RawDiscoveryPayload>(res.stdout);
    if (parsed) return normalizeDiscovery(parsed);
  } catch {
    // Fall through to native Windows PowerShell discovery
  }

  // 2. Fallback to native Windows PowerShell (-EncodedCommand, UTF-8 safe)
  const winRes = await conn.exec(WINDOWS_DISCOVERY_CMD, { timeoutMs: 14_000 });
  const winParsed = extractMarkedJson<RawDiscoveryPayload>(winRes.stdout);
  if (winParsed) return normalizeDiscovery({ ...winParsed, os: 'windows' });

  throw new Error(
    `远端节点探测返回非预期格式 (exit=${winRes.code}): ${(winRes.stderr || winRes.stdout).slice(0, 200)}`,
  );
}

export async function quickConnectNode(
  input: {
    target: string;
    password?: string;
    name?: string;
    tags?: string[];
  },
  store: HubStore,
  pools: SshPoolManager,
) {
  const { username, host, port } = parseTarget(input.target);
  const { keyPath, pubKey } = ensureHubPublicKey();

  // Reuse existing node ID when re-connecting the exact same user@host:port;
  // otherwise derive a collision-free ID from full username + normalized host (+ port if non-22).
  const existingMatch = store
    .listNodes()
    .find((n) => n.host === host && n.port === port && n.username === username);
  const safeHost = host.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'host';
  const portSuffix = port !== 22 ? `-${port}` : '';
  const slugBase = existingMatch?.id || `${username}-${safeHost}${portSuffix}`.toLowerCase().replace(/[^a-z0-9._-]/g, '-');

  const candidateRecord: NodeRecord = existingMatch || {
    id: slugBase,
    name: input.name?.trim() || `${username}@${host}`,
    host,
    port,
    username,
    privateKeyPath: keyPath,
    tags: input.tags || [],
    agents: ['agy'],
    maxConcurrency: 1,
    minFreeMemMb: 180,
    lowMemoryMode: false,
    worktreeRoot: '~/agenthub',
    status: 'offline',
    memTotalMb: null,
    memAvailMb: null,
    loadAvg: null,
    hasTmux: false,
    lastError: null,
    lastSeenAt: null,
    createdAt: Date.now(),
  };

  let conn = pools.get(candidateRecord);
  let info;

  try {
    info = await runDiscoveryOnConn(conn);
  } catch (firstErr) {
    if (!input.password) {
      if (!existingMatch) pools.remove(slugBase);
      throw new Error(
        `免密连接失败（${(firstErr as Error).message}）。请填写一次性 SSH 密码自动配置免密，或在目标机器粘贴中控公钥后再试。`,
      );
    }
    try {
      await authorizeKeyWithPassword({
        host,
        port,
        username,
        password: input.password,
        pubKey,
      });
      pools.remove(slugBase);
      conn = pools.get(candidateRecord);
      info = await runDiscoveryOnConn(conn);
    } catch (pwErr) {
      if (!existingMatch) pools.remove(slugBase);
      throw pwErr;
    }
  }

  const memTotal = info.memTotalMb;
  const lowMemoryMode = memTotal > 0 && memTotal < 2048;
  const maxConcurrency = lowMemoryMode ? 1 : memTotal >= 16384 ? 4 : 2;
  const minFreeMemMb = lowMemoryMode ? 160 : 512;

  const autoTags = new Set<string>(input.tags || []);
  if (lowMemoryMode) {
    autoTags.add('low-mem');
    autoTags.add('edge');
  } else if (memTotal >= 8192) {
    autoTags.add('high-mem');
  }
  if (info.hasGpu) autoTags.add('gpu');
  if (info.os === 'windows') autoTags.add('windows');
  if (info.os === 'macos') autoTags.add('macos');
  if (host === '127.0.0.1' || host === config.publicHost) autoTags.add('hub');

  const displayName =
    input.name?.trim() ||
    `${info.hostname || username} (${memTotal >= 1024 ? `${Math.round(memTotal / 1024)}G` : `${memTotal}M`})`;

  store.upsertNode({
    id: slugBase,
    name: displayName,
    host,
    port,
    username,
    privateKeyPath: keyPath,
    tags: Array.from(autoTags),
    agents: info.agents.length > 0 ? info.agents : ['agy'],
    maxConcurrency,
    minFreeMemMb,
    lowMemoryMode,
  });

  const probed =
    store.updateNodeProbe(slugBase, {
      status: 'online',
      memTotalMb: info.memTotalMb,
      memAvailMb: info.memAvailMb,
      loadAvg: info.load,
      hasTmux: info.hasTmux,
      lastError: null,
    }) || store.getNode(slugBase)!;

  hubEvents.broadcast('node.updated', probed);
  return {
    node: probed,
    discovered: {
      hostname: info.hostname,
      memTotalMb: memTotal,
      cores: info.cores,
      hasGpu: info.hasGpu,
      agents: info.agents,
    },
  };
}
