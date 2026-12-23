import type { FastifyInstance } from 'fastify';
import type { ServerResponse } from 'node:http';
import type { Readable } from 'node:stream';
import { randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { AgentType, AgyQuotaGroup, AgyQuotaReport, ChatAttachment, DelegationRecord, MentionRef, ModelOption, PermissionMode, RemoteDirEntry, RemoteSessionMessage, SlashCommandOption } from '@agenthub/shared';
import type { HubStore } from '../db/store.js';
import type { SshPoolManager } from '../ssh/node-pool.js';
import type { TerminalManager } from '../terminal/terminal-manager.js';
import { shellQuote } from '../ssh/node-pool.js';
import { ensureHubPublicKey, quickConnectNode, runDiscoveryOnConn } from '../ssh/quick-connect.js';
import { fastRemoteReadFile } from '../ssh/agent-comms.js';
import { probeNode } from '../ssh/health-probe.js';
import { encodePowerShell, extractMarkedJson, isWindowsNode, psSingleQuote } from '../ssh/windows-ps.js';
import { listRemoteAgentSessions, readRemoteAgentSession } from '../ssh/remote-history.js';
import { discoverRemoteSlashCommands, expandSlashCommandPrompt } from '../ssh/remote-commands.js';
import {
  fetchRemoteAgentConfigModels,
  normalizeAgentBaseUrl,
  readInternalSecrets,
  readRemoteAgentConfig,
  updateRemoteAgentConfig,
} from '../ssh/agent-config.js';
import {
  deleteHubSkill,
  getHubSkill,
  importSkillFromRemoteNode,
  importSkillsFromGitHub,
  listHubSkills,
  patchHubSkill,
  readProjectConfig,
  resolveEffectiveProjectSkills,
  scanRemoteNodeSkills,
  syncSkillsToRemoteNode,
  upsertHubSkill,
  writeProjectAgentsMd,
} from '../skills/hub-skills.js';
import { estimateTokens, runHeadlessAgent } from '../chat/agent-runner.js';
import { startPeerDelegation } from '../chat/delegation-runner.js';
import { runRegistry } from '../chat/run-registry.js';
import { approvalRegistry, type ApprovalDecision } from '../chat/approval-registry.js';
import { config } from '../config.js';
import { hubEvents, type HubBroadcastEvent } from '../events.js';

const PRESET_MODELS: Record<AgentType, ModelOption[]> = {
  agy: [
    { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' },
    { id: 'gemini-4-neon-xhigh', label: 'Gemini 4 Neon (XHigh)' },
    { id: 'gemini-4-carbon-medium', label: 'Gemini 4 Carbon (Medium)' },
    { id: 'claude-sonnet-5-5-high', label: 'Claude Sonnet 5.5 (High)' },
    { id: 'claude-opus-5-5-high', label: 'Claude Opus 5.5 (High)' },
  ],
  claude: [
    { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6' },
    { id: 'claude-opus-4-6', label: 'Claude Opus 4.6' },
    { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5' },
  ],
  codex: [
    { id: 'o3', label: 'OpenAI o3' },
    { id: 'o4-mini', label: 'OpenAI o4-mini' },
    { id: 'gpt-5', label: 'GPT-5' },
    { id: 'gpt-5-codex', label: 'GPT-5 Codex' },
  ],
  penguin: [
    { id: 'deepseek-chat', label: 'DeepSeek Chat' },
    { id: 'deepseek-reasoner', label: 'DeepSeek Reasoner' },
  ],
};

const patchNodeSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  agents: z.array(z.enum(['agy', 'claude', 'codex', 'penguin'])).max(10).optional(),
  maxConcurrency: z.number().int().min(1).max(32).optional(),
  lowMemoryMode: z.boolean().optional(),
});

const agentEnumSchema = z.enum(['agy', 'claude', 'codex', 'penguin']);

const updateAgentConfigSchema = z.object({
  agent: agentEnumSchema,
  baseUrl: z.string().max(500).optional(),
  apiKey: z.string().max(1000).optional(),
  clearApiKey: z.boolean().optional(),
  profileId: z.string().max(100).optional(),
  model: z.string().max(240).optional(),
  oneM: z.boolean().optional(),
  wireApi: z.string().max(40).optional(),
  reasoningEffort: z.enum(['', 'low', 'medium', 'high', 'xhigh']).optional(),
  provider: z.string().max(80).optional(),
  clientType: z.string().max(60).optional(),
  useExperimentalToken: z.boolean().optional(),
  apiKeyEnvKey: z.enum(['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY']).optional(),
  claudeModels: z
    .object({
      sonnet: z.string().max(240).optional(),
      opus: z.string().max(240).optional(),
      haiku: z.string().max(240).optional(),
    })
    .optional(),
});

const fetchAgentModelsSchema = z.object({
  agent: agentEnumSchema,
  baseUrl: z.string().max(500).optional(),
  apiKey: z.string().max(1000).optional(),
  profileId: z.string().max(100).optional(),
  provider: z.string().max(80).optional(),
});

const upsertAgentProfileSchema = z.object({
  id: z.string().max(100).optional(),
  name: z.string().trim().min(1).max(120),
  agent: z.string().trim().min(1).max(40),
  baseUrl: z.string().max(500).default(''),
  apiKey: z.string().max(1000).optional(),
  clearApiKey: z.boolean().optional(),
  model: z.string().max(240).default(''),
  oneM: z.boolean().optional(),
  sourceNodeId: z.string().max(100).optional(),
  extra: z
    .object({
      provider: z.string().max(80).optional(),
      wireApi: z.string().max(40).optional(),
      reasoningEffort: z.string().max(20).optional(),
      useExperimentalToken: z.boolean().optional(),
      clientType: z.string().max(60).optional(),
      apiKeyEnvKey: z.enum(['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY']).optional(),
      claudeModels: z
        .object({
          sonnet: z.string().max(240).optional(),
          opus: z.string().max(240).optional(),
          haiku: z.string().max(240).optional(),
        })
        .optional(),
    })
    .optional(),
});

const favoriteModelSchema = z.object({
  agent: z.string().trim().min(1).max(40),
  model: z.string().trim().min(1).max(240),
});

export function registerApiRoutes(
  app: FastifyInstance,
  store: HubStore,
  pools: SshPoolManager,
  sseResponses?: Set<ServerResponse>,
  terminals?: TerminalManager,
) {
  const slashCommandsCache = new Map<string, { commands: SlashCommandOption[]; updatedAt: number }>();
  const agyQuotaCache = new Map<string, AgyQuotaReport>();

  app.addContentTypeParser(
    'application/octet-stream',
    { bodyLimit: 52 * 1024 * 1024 },
    (_req, payload, done) => {
      done(null, payload);
    },
  );

  const stopConversationRuns = (id: string, reason = '已手动停止运行') => {
    approvalRegistry.denyAllForConversation(id, reason);
    runRegistry.abortAll(id);
    const { messages, delegations } = store.abortConversationRunningState(id);
    for (const m of messages) hubEvents.broadcast('message.updated', m);
    for (const d of delegations) hubEvents.broadcast('delegation.updated', d);
    return { messages, delegations };
  };


  // ---------- Interactive Multi-Server Web Terminals (SSH2 PTY + WebSocket) ----------
  app.get('/api/terminals', async () => ({
    terminals: terminals ? terminals.list() : [],
  }));

  app.post('/api/terminals', async (request, reply) => {
    if (!terminals) return reply.code(503).send({ error: 'Terminal service unavailable' });
    const b = (request.body || {}) as {
      nodeId?: string;
      cwd?: string;
      cols?: number;
      rows?: number;
      title?: string;
    };
    const nodeId = String(b.nodeId || '').trim();
    if (!nodeId) return reply.code(400).send({ error: 'nodeId is required' });
    try {
      const terminal = await terminals.create({
        nodeId,
        cwd: b.cwd,
        cols: b.cols,
        rows: b.rows,
        title: b.title,
      });
      return { terminal };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/terminals/:id/reconnect', async (request, reply) => {
    if (!terminals) return reply.code(503).send({ error: 'Terminal service unavailable' });
    const { id } = request.params as { id: string };
    const b = (request.body || {}) as { cols?: number; rows?: number };
    try {
      const terminal = await terminals.reconnect(id, { cols: b.cols, rows: b.rows });
      return { terminal };
    } catch (err) {
      return reply.code(404).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.delete('/api/terminals/:id', async (request) => {
    const { id } = request.params as { id: string };
    const ok = terminals ? terminals.close(id) : false;
    return { ok, id };
  });

  app.get('/api/health', async () => ({
    ok: true,
    publicUrl: config.publicUrl,
    dataDir: config.dataDir,
    now: Date.now(),
  }));

  app.get('/api/events', async (request, reply) => {
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    });
    sseResponses?.add(reply.raw);
    const safeWrite = (chunk: string) => {
      if (reply.raw.destroyed || reply.raw.writableEnded) return;
      try {
        reply.raw.write(chunk);
      } catch {}
    };
    safeWrite(`data: ${JSON.stringify({ type: 'connected', ts: Date.now() })}\n\n`);

    const onEvent = (ev: HubBroadcastEvent) => {
      safeWrite(`data: ${JSON.stringify(ev)}\n\n`);
    };
    const keepalive = setInterval(() => {
      safeWrite(': keepalive\n\n');
    }, 20_000);
    keepalive.unref?.();

    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      clearInterval(keepalive);
      hubEvents.off('event', onEvent);
      sseResponses?.delete(reply.raw);
    };

    hubEvents.on('event', onEvent);
    request.raw.on('close', cleanup);
    request.raw.on('error', cleanup);
    reply.hijack();
  });

  // ---------- EasyTier Devices ----------
  app.get('/api/hub/pubkey', async () => {
    const { pubKey } = ensureHubPublicKey();
    const linux = `mkdir -p ~/.ssh && chmod 700 ~/.ssh && echo '${pubKey}' >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys`;
    const macos = `mkdir -p ~/.ssh && chmod 700 ~/.ssh && echo '${pubKey}' >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys`;
    const psPub = pubKey.replace(/'/g, "''");
    const windows = `$k='${psPub}'; $d="$env:USERPROFILE\\.ssh"; New-Item -ItemType Directory -Force -Path $d | Out-Null; [System.IO.File]::AppendAllText("$d\\authorized_keys", $k + [Environment]::NewLine, (New-Object System.Text.UTF8Encoding($false)))`;
    const windowsAdmin = `$k='${psPub}'; $f="$env:ProgramData\\ssh\\administrators_authorized_keys"; [System.IO.File]::AppendAllText($f, $k + [Environment]::NewLine, (New-Object System.Text.UTF8Encoding($false))); icacls $f /inheritance:r /grant "Administrators:F" /grant "SYSTEM:F"`;
    return {
      pubKey,
      oneLiner: linux,
      commands: { linux, macos, windows, windowsAdmin },
    };
  });

  app.get('/api/nodes', async () => ({ nodes: store.listNodes() }));

  app.post('/api/nodes/quick-connect', async (request, reply) => {
    const b = (request.body || {}) as {
      target?: string;
      password?: string;
      name?: string;
      tags?: string[];
    };
    if (!b.target) return reply.code(400).send({ error: '请输入目标地址，例如 user@10.0.0.2' });
    try {
      return await quickConnectNode(
        {
          target: b.target,
          password: b.password,
          name: b.name,
          tags: Array.isArray(b.tags) ? b.tags.map(String) : undefined,
        },
        store,
        pools,
      );
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.patch('/api/nodes/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = patchNodeSchema.safeParse(request.body || {});
    if (!parsed.success) {
      return reply.code(400).send({ error: `参数校验失败: ${parsed.error.issues[0]?.message || 'invalid input'}` });
    }
    const updated = store.patchNode(id, parsed.data);
    if (!updated) return reply.code(404).send({ error: 'Node not found' });
    hubEvents.broadcast('node.updated', updated);
    return { node: updated };
  });

  app.post('/api/nodes/:id/discover', async (request, reply) => {
    const { id } = request.params as { id: string };
    const node = store.getNode(id);
    if (!node) return reply.code(404).send({ error: 'Node not found' });
    try {
      const info = await runDiscoveryOnConn(pools.get(node));
      const nextTags = new Set(node.tags);
      if (info.os === 'windows') nextTags.add('windows');
      if (info.os === 'macos') nextTags.add('macos');
      if (info.hasGpu) nextTags.add('gpu');
      const patch: { agents?: string[]; tags?: string[]; name?: string } = {
        tags: Array.from(nextTags),
      };
      if (info.agents.length > 0) patch.agents = info.agents;
      if (info.hostname && (node.name.includes('(0M)') || node.name.includes('@'))) {
        patch.name = `${info.hostname} (${info.memTotalMb >= 1024 ? `${Math.round(info.memTotalMb / 1024)}G` : `${info.memTotalMb}M`})`;
      }
      store.patchNode(id, patch);
      const updated = store.updateNodeProbe(id, {
        status: 'online',
        memTotalMb: info.memTotalMb,
        memAvailMb: info.memAvailMb,
        loadAvg: info.load,
        hasTmux: info.hasTmux,
        lastError: null,
      });
      if (updated) hubEvents.broadcast('node.updated', updated);
      return { node: updated, discovered: info };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/nodes/:id/probe', async (request, reply) => {
    const { id } = request.params as { id: string };
    const node = store.getNode(id);
    if (!node) return reply.code(404).send({ error: 'Node not found' });
    const updated = await probeNode(node, pools, store);
    return { node: updated };
  });

  app.get('/api/nodes/:id/models', async (request, reply) => {
    const { id } = request.params as { id: string };
    const q = request.query as { agent?: string; refresh?: string };
    const agent = (q.agent || 'agy') as AgentType;
    const forceRefresh = q.refresh === '1' || q.refresh === 'true';
    const node = store.getNode(id);
    if (!node) return reply.code(404).send({ error: 'Node not found' });

    // Return persistent cached models immediately unless user explicitly clicked Refresh
    if (!forceRefresh) {
      const cached = store.getCachedModels(id, agent);
      if (cached) {
        return { models: cached.models, live: cached.live, cached: true, updatedAt: cached.updatedAt };
      }
    }

    const saveAndReturn = (models: ModelOption[], live: boolean) => {
      if (models.length > 0 && live) {
        store.setCachedModels(id, agent, models, true);
      }
      return { models, live, cached: false, updatedAt: Date.now() };
    };

    if (isWindowsNode(node)) {
      try {
        if (agent === 'agy') {
          const res = await pools.get(node).exec(encodePowerShell(`agy models`), { timeoutMs: 12_000 });
          const parsed: ModelOption[] = [];
          for (const line of res.stdout.split(/\r?\n/)) {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith('Fetching')) continue;
            const parts = trimmed.split('\t');
            if (parts.length >= 2) parsed.push({ id: parts[0].trim(), label: parts.slice(1).join(' ').trim() });
            else if (/^[a-z0-9._/-]+$/i.test(trimmed)) parsed.push({ id: trimmed, label: trimmed });
          }
          if (parsed.length > 0) return saveAndReturn(parsed, true);
        } else if (agent === 'codex') {
          const ps = `
$cfgPath = Join-Path $env:USERPROFILE '.codex\\config.toml'
$authPath = Join-Path $env:USERPROFILE '.codex\\auth.json'
$cfg = if (Test-Path $cfgPath) { Get-Content -Raw -Encoding UTF8 $cfgPath } else { '' }
$auth = if (Test-Path $authPath) { try { Get-Content -Raw -Encoding UTF8 $authPath | ConvertFrom-Json } catch { $null } } else { $null }
$cur = if ($cfg -match '(?m)^model\\s*=\\s*"([^"]+)"') { $Matches[1].Trim() } else { '' }
$baseUrl = if ($cfg -match '(?m)^base_url\\s*=\\s*"([^"]+)"') { $Matches[1].Trim().TrimEnd('/') } else { '' }
$tok = ''
if ($auth) {
  if ($auth.OPENAI_API_KEY) { $tok = [string]$auth.OPENAI_API_KEY }
  elseif ($auth.tokens -and $auth.tokens.access_token) { $tok = [string]$auth.tokens.access_token }
}
$seen = @{}
$out = New-Object System.Collections.ArrayList
function Add-M($mid, $lbl) {
  if (-not $mid -or $seen.ContainsKey($mid)) { return }
  $seen[$mid] = $true
  [void]$out.Add(@{ id = $mid; label = $(if ($lbl) { $lbl } else { $mid }) })
}
if ($cur) { Add-M $cur "$cur (当前配置)" }
if ($baseUrl) {
  try {
    $u = if ($baseUrl.EndsWith('/v1')) { "$baseUrl/models" } else { "$baseUrl/v1/models" }
    $hdrs = @{ Accept = 'application/json' }
    if ($tok) { $hdrs['Authorization'] = "Bearer $tok" }
    $resp = Invoke-RestMethod -Uri $u -Headers $hdrs -TimeoutSec 4
    foreach ($item in ($resp.data | ForEach-Object { $_ })) {
      $mid = [string]$item.id
      $dn = [string]$item.display_name
      if ($mid) { Add-M $mid $(if ($dn -and $dn -ne $mid) { $dn } else { $mid }) }
    }
  } catch {}
}
Write-Output ('AGENTHUB_JSON:' + (ConvertTo-Json -InputObject @($out) -Compress))
`;
          const res = await pools.get(node).exec(encodePowerShell(ps), { timeoutMs: 10_000 });
          const list = extractMarkedJson<ModelOption[]>(res.stdout);
          if (Array.isArray(list) && list.length > 0) return saveAndReturn(list, true);
        } else if (agent === 'claude') {
          const ps = `
$p = Join-Path $env:USERPROFILE '.claude\\settings.json'
$s = if (Test-Path $p) { try { Get-Content -Raw -Encoding UTF8 $p | ConvertFrom-Json } catch { $null } } else { $null }
$seen = @{}
$out = New-Object System.Collections.ArrayList
function Add-M($mid, $lbl) {
  if (-not $mid -or $seen.ContainsKey($mid)) { return }
  $seen[$mid] = $true
  [void]$out.Add(@{ id = $mid; label = $(if ($lbl) { $lbl } else { $mid }) })
}
if ($s -and $s.env) {
  foreach ($pair in @(@('ANTHROPIC_MODEL','当前默认'),@('ANTHROPIC_DEFAULT_SONNET_MODEL','Sonnet 默认'),@('ANTHROPIC_DEFAULT_OPUS_MODEL','Opus 默认'),@('ANTHROPIC_DEFAULT_HAIKU_MODEL','Haiku 默认'))) {
    $val = $s.env.($pair[0])
    if ($val) { Add-M ([string]$val) "$val ($($pair[1]))" }
  }
}
if ($s -and $s.modelSettings) {
  foreach ($prop in $s.modelSettings.PSObject.Properties) {
    Add-M $prop.Name "$($prop.Name) (已配置)"
  }
}
$baseUrl = if ($s -and $s.env -and $s.env.ANTHROPIC_BASE_URL) { ([string]$s.env.ANTHROPIC_BASE_URL).Trim().TrimEnd('/') } else { '' }
$tok = if ($s -and $s.env -and $s.env.ANTHROPIC_AUTH_TOKEN) { [string]$s.env.ANTHROPIC_AUTH_TOKEN } elseif ($s -and $s.env -and $s.env.ANTHROPIC_API_KEY) { [string]$s.env.ANTHROPIC_API_KEY } else { '' }
if ($baseUrl) {
  try {
    $u = if ($baseUrl.EndsWith('/v1')) { "$baseUrl/models" } else { "$baseUrl/v1/models" }
    $hdrs = @{ Accept = 'application/json' }
    if ($tok) { $hdrs['Authorization'] = "Bearer $tok" }
    try { $resp = Invoke-RestMethod -Uri $u -Headers $hdrs -TimeoutSec 4 }
    catch {
      if ($tok) {
        $resp = Invoke-RestMethod -Uri $u -Headers @{ Accept = 'application/json'; 'x-api-key' = $tok; 'anthropic-version' = '2023-06-01' } -TimeoutSec 4
      } else { throw }
    }
    foreach ($item in ($resp.data | ForEach-Object { $_ })) {
      $mid = [string]$item.id
      $dn = [string]($item.display_name)
      if ($mid) { Add-M $mid $(if ($dn -and $dn -ne $mid) { "$dn · $mid" } else { $mid }) }
    }
  } catch {}
}
Write-Output ('AGENTHUB_JSON:' + (ConvertTo-Json -InputObject @($out) -Compress))
`;
          const res = await pools.get(node).exec(encodePowerShell(ps), { timeoutMs: 10_000 });
          const list = extractMarkedJson<ModelOption[]>(res.stdout);
          if (Array.isArray(list) && list.length > 0) return saveAndReturn(list, true);
        } else if (agent === 'penguin') {
          const res = await pools.get(node).exec(encodePowerShell(`penguin config model list`), { timeoutMs: 10_000 });
          const configured: ModelOption[] = [];
          const seen = new Set<string>();
          let inModels = false;
          for (const rawLine of res.stdout.split(/\r?\n/)) {
            if (rawLine.trim() === 'Models:') { inModels = true; continue; }
            if (!inModels || !rawLine.trim()) continue;
            const isDefault = rawLine.trimStart().startsWith('*');
            const cols = rawLine.replace(/^\s*\*?\s*/, '').split(/\s+/);
            if (cols.length < 2) continue;
            const compositeId = `${cols[0]}::${cols[1]}`;
            if (seen.has(compositeId) || rawLine.includes('api_key=-')) continue;
            seen.add(compositeId);
            const opt = { id: compositeId, label: `${cols[1]} (${cols[0]}${isDefault ? ' · 默认' : ''})` };
            if (isDefault) configured.unshift(opt);
            else configured.push(opt);
          }
          if (configured.length > 0) return saveAndReturn(configured, true);
        }
      } catch {
        // Fallback to presets
      }
      return { models: Object.hasOwn(PRESET_MODELS, agent) ? PRESET_MODELS[agent] : [], live: false, cached: false };
    }

    const envInit =
      'export PATH="$HOME/.local/bin:$HOME/.local/node/bin:$HOME/.npm-global/bin:/usr/local/bin:/opt/homebrew/bin:$PATH"; ' +
      'for d in "$HOME"/.nvm/versions/node/*/bin /home/*/.local/bin; do [ -d "$d" ] && export PATH="$d:$PATH"; done; ';

    if (agent === 'agy') {
      try {
        const res = await pools
          .get(node)
          .exec(`${envInit}agy models < /dev/null`, { timeoutMs: 12_000 });
        const parsed: ModelOption[] = [];
        for (const line of res.stdout.split('\n')) {
          const trimmed = line.trim();
          if (!trimmed || trimmed.startsWith('Fetching')) continue;
          const parts = trimmed.split('\t');
          if (parts.length >= 2) {
            parsed.push({ id: parts[0].trim(), label: parts.slice(1).join(' ').trim() });
          } else if (/^[a-z0-9._/-]+$/i.test(trimmed)) {
            parsed.push({ id: trimmed, label: trimmed });
          }
        }
        if (parsed.length > 0) return saveAndReturn(parsed, true);
      } catch {
        // Fallback to presets
      }
    }

    if (agent === 'codex') {
      try {
        const res = await pools
          .get(node)
          .exec(`cat ~/.codex/config.toml 2>/dev/null; printf '\\n___AUTH_JSON___\\n'; cat ~/.codex/auth.json 2>/dev/null || true`, {
            timeoutMs: 6000,
          });
        const [cfgPart = '', authPart = ''] = res.stdout.split('___AUTH_JSON___');
        const curMatch = cfgPart.match(/^model\s*=\s*"([^"]+)"/m);
        const curModel = curMatch?.[1]?.trim() || '';
        const urlMatch = cfgPart.match(/^base_url\s*=\s*"([^"]+)"/m);
        const baseUrl = (urlMatch?.[1] || '').trim().replace(/\/+$/, '');
        let token = '';
        try {
          const authObj = JSON.parse(authPart.trim()) as {
            OPENAI_API_KEY?: string;
            tokens?: { access_token?: string };
          };
          token = authObj.OPENAI_API_KEY || authObj.tokens?.access_token || '';
        } catch {}

        const seen = new Set<string>();
        const list: ModelOption[] = [];
        const add = (mid: string, label?: string) => {
          const clean = mid.trim();
          if (!clean || seen.has(clean)) return;
          seen.add(clean);
          list.push({ id: clean, label: label || clean });
        };
        if (curModel) add(curModel, `${curModel} (当前配置)`);

        if (baseUrl) {
          const modelsUrl = baseUrl.endsWith('/v1') ? `${baseUrl}/models` : `${baseUrl}/v1/models`;
          const curlCfgLines = ['header = "Accept: application/json"'];
          if (token) {
            const safeTok = token.replace(/[\r\n"\\]/g, '');
            curlCfgLines.push(`header = "Authorization: Bearer ${safeTok}"`);
          }
          const curlRes = await pools
            .get(node)
            .exec(`curl -sS --max-time 4 -K - ${shellQuote(modelsUrl)} 2>/dev/null || true`, {
              stdin: curlCfgLines.join('\n') + '\n',
              timeoutMs: 6000,
            });
          try {
            const payload = JSON.parse(curlRes.stdout.trim()) as {
              data?: Array<{ id?: string; display_name?: string }>;
            };
            for (const item of payload.data || []) {
              const mid = String(item.id || '').trim();
              const dn = String(item.display_name || '').trim();
              if (mid) add(mid, dn && dn !== mid ? dn : mid);
            }
          } catch {}
        }

        if (list.length > 0) return saveAndReturn(list, true);
      } catch {
        // Fallback to presets
      }
    }

    if (agent === 'claude') {
      try {
        const res = await pools.get(node).exec(`cat ~/.claude/settings.json 2>/dev/null || true`, { timeoutMs: 6000 });
        const settings = JSON.parse(res.stdout.trim() || '{}') as {
          env?: Record<string, string>;
          modelSettings?: Record<string, unknown>;
        };
        const env = settings.env || {};
        const seen = new Set<string>();
        const list: ModelOption[] = [];
        const add = (mid: string, label?: string) => {
          const clean = mid.trim();
          if (!clean || seen.has(clean)) return;
          seen.add(clean);
          list.push({ id: clean, label: label || clean });
        };

        const envKeys: Array<[string, string]> = [
          ['ANTHROPIC_MODEL', '当前默认'],
          ['ANTHROPIC_DEFAULT_SONNET_MODEL', 'Sonnet 默认'],
          ['ANTHROPIC_DEFAULT_OPUS_MODEL', 'Opus 默认'],
          ['ANTHROPIC_DEFAULT_HAIKU_MODEL', 'Haiku 默认'],
        ];
        for (const [k, tag] of envKeys) {
          if (env[k]) add(env[k], `${env[k]} (${tag})`);
        }
        for (const k of Object.keys(settings.modelSettings || {})) {
          add(k, `${k} (已配置)`);
        }

        const baseUrl = (env.ANTHROPIC_BASE_URL || '').trim().replace(/\/+$/, '');
        const token = (env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_API_KEY || '').trim();
        if (baseUrl) {
          const modelsUrl = baseUrl.endsWith('/v1') ? `${baseUrl}/models` : `${baseUrl}/v1/models`;
          const curlCfgLines = ['header = "Accept: application/json"'];
          if (token) {
            const safeTok = token.replace(/[\r\n"\\]/g, '');
            curlCfgLines.push(`header = "Authorization: Bearer ${safeTok}"`);
          }
          const curlRes = await pools
            .get(node)
            .exec(`curl -sS --max-time 4 -K - ${shellQuote(modelsUrl)} 2>/dev/null || true`, {
              stdin: curlCfgLines.join('\n') + '\n',
              timeoutMs: 6000,
            });
          try {
            const payload = JSON.parse(curlRes.stdout.trim()) as {
              data?: Array<{ id?: string; display_name?: string; magpie_label?: string }>;
            };
            for (const item of payload.data || []) {
              const mid = String(item.id || '').trim();
              const dn = String(item.display_name || item.magpie_label || '').trim();
              if (mid) add(mid, dn && dn !== mid ? `${dn} · ${mid}` : mid);
            }
          } catch {}
        }

        if (list.length > 0) return saveAndReturn(list, true);
      } catch {
        // Fallback to presets
      }
    }

    if (agent === 'penguin') {
      try {
        const cmd =
          `${envInit}` +
          'ROOT_FLAG=""; if [ ! -d "$HOME/.penguin/data" ]; then for d in /home/*/.penguin/data; do if [ -r "$d/web.db" ]; then ROOT_FLAG="--root $d"; break; fi; done; fi; ' +
          'penguin config model list $ROOT_FLAG < /dev/null 2>/dev/null || true';
        const res = await pools.get(node).exec(cmd, { timeoutMs: 10_000 });
        const configured: ModelOption[] = [];
        const unconfigured: ModelOption[] = [];
        const seen = new Set<string>();
        let inModels = false;
        for (const rawLine of res.stdout.split('\n')) {
          if (rawLine.trim() === 'Models:') {
            inModels = true;
            continue;
          }
          if (!inModels || !rawLine.trim()) continue;
          const isDefault = rawLine.trimStart().startsWith('*');
          const cleaned = rawLine.replace(/^\s*\*?\s*/, '');
          const cols = cleaned.split(/\s+/);
          if (cols.length < 2) continue;
          const provider = cols[0];
          const modelId = cols[1];
          if (!provider || !modelId) continue;
          const compositeId = `${provider}::${modelId}`;
          if (seen.has(compositeId)) continue;
          seen.add(compositeId);
          const hasKey = !rawLine.includes('api_key=-');
          const opt: ModelOption = {
            id: compositeId,
            label: `${modelId} (${provider}${isDefault ? ' · 默认' : ''})`,
          };
          if (hasKey) {
            if (isDefault) configured.unshift(opt);
            else configured.push(opt);
          } else {
            unconfigured.push(opt);
          }
        }
        const list = configured.length > 0 ? configured : unconfigured;
        if (list.length > 0) return saveAndReturn(list, true);
      } catch {
        // Fallback to presets
      }
    }

    return { models: Object.hasOwn(PRESET_MODELS, agent) ? PRESET_MODELS[agent] : [], live: false, cached: false };
  });

  // ---------- Remote Agent Configuration (cc-switch style) ----------
  app.get('/api/nodes/:id/agent-config', async (request, reply) => {
    const { id } = request.params as { id: string };
    const q = request.query as { agent?: string };
    const parsedAgent = agentEnumSchema.safeParse(q.agent || '');
    if (!parsedAgent.success) {
      return reply.code(400).send({ error: '无效的 agent 参数' });
    }
    const node = store.getNode(id);
    if (!node) return reply.code(404).send({ error: 'Node not found' });
    try {
      const cfg = await readRemoteAgentConfig(node, parsedAgent.data, pools.get(node));
      return { config: cfg };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.put('/api/nodes/:id/agent-config', async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = updateAgentConfigSchema.safeParse(request.body || {});
    if (!parsed.success) {
      return reply.code(400).send({ error: `参数校验失败: ${parsed.error.issues[0]?.message || 'invalid input'}` });
    }
    const node = store.getNode(id);
    if (!node) return reply.code(404).send({ error: 'Node not found' });
    const { agent, profileId, ...rest } = parsed.data;
    try {
      let resolvedKey = rest.apiKey?.trim() || undefined;
      if (!resolvedKey && !rest.clearApiKey && profileId) {
        const savedProf = store.getAgentProfileWithSecret(profileId);
        if (savedProf?.apiKey) resolvedKey = savedProf.apiKey;
      }
      const cfg = await updateRemoteAgentConfig(
        node,
        agent,
        { ...rest, ...(resolvedKey ? { apiKey: resolvedKey } : {}) },
        pools.get(node),
      );
      store.deleteModelCache(id, agent);
      return { config: cfg };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/nodes/:id/agent-config/fetch-models', async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = fetchAgentModelsSchema.safeParse(request.body || {});
    if (!parsed.success) {
      return reply.code(400).send({ error: `参数校验失败: ${parsed.error.issues[0]?.message || 'invalid input'}` });
    }
    const node = store.getNode(id);
    if (!node) return reply.code(404).send({ error: 'Node not found' });
    try {
      const savedProf = parsed.data.profileId ? store.getAgentProfileWithSecret(parsed.data.profileId) : null;
      return await fetchRemoteAgentConfigModels(
        node,
        {
          agent: parsed.data.agent,
          baseUrl: parsed.data.baseUrl,
          apiKey: parsed.data.apiKey,
          fallbackApiKey: savedProf?.apiKey || undefined,
          provider: parsed.data.provider,
        },
        pools.get(node),
      );
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Snapshot live remote agent config (including stored remote API key safely server-side) into Hub saved profiles
  app.post('/api/nodes/:id/agent-config/snapshot-profile', async (request, reply) => {
    const { id } = request.params as { id: string };
    const body = (request.body || {}) as { agent?: string; name?: string; provider?: string };
    const parsedAgent = agentEnumSchema.safeParse(body.agent || '');
    if (!parsedAgent.success) {
      return reply.code(400).send({ error: '无效的 agent 参数' });
    }
    const node = store.getNode(id);
    if (!node) return reply.code(404).send({ error: 'Node not found' });
    const agent = parsedAgent.data;
    try {
      const conn = pools.get(node);
      const cfg = await readRemoteAgentConfig(node, agent, conn);
      const secrets = await readInternalSecrets(conn, node.tags, agent, body.provider || cfg.provider);
      const cleanUrl = cfg.baseUrl ? normalizeAgentBaseUrl(cfg.baseUrl, agent) : '';
      const defaultName = `${node.name} · ${agent === 'claude' ? 'Claude Code' : agent === 'codex' ? 'Codex' : agent}`;
      const profile = store.upsertAgentProfile({
        name: String(body.name || '').trim() || defaultName,
        agent,
        baseUrl: cleanUrl,
        apiKey: secrets.apiKey || '',
        model: cfg.model || '',
        oneM: Boolean(cfg.oneM),
        extra: {
          ...(cfg.provider ? { provider: cfg.provider } : {}),
          ...(cfg.wireApi ? { wireApi: cfg.wireApi } : {}),
          ...(cfg.reasoningEffort ? { reasoningEffort: cfg.reasoningEffort } : {}),
          ...(cfg.useExperimentalToken !== undefined ? { useExperimentalToken: cfg.useExperimentalToken } : {}),
          ...(cfg.clientType ? { clientType: cfg.clientType } : {}),
          ...(cfg.apiKeyEnvKey ? { apiKeyEnvKey: cfg.apiKeyEnvKey } : {}),
          ...(cfg.claudeModels ? { claudeModels: cfg.claudeModels } : {}),
        },
      });
      return { profile, profiles: store.listAgentProfiles() };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ---------- Central Saved Agent Config Profiles & Favorite Models ----------
  app.get('/api/agent-profiles', async () => ({
    profiles: store.listAgentProfiles(),
    favorites: store.listFavoriteModels(),
  }));

  app.post('/api/agent-profiles', async (request, reply) => {
    const parsed = upsertAgentProfileSchema.safeParse(request.body || {});
    if (!parsed.success) {
      return reply.code(400).send({ error: `参数校验失败: ${parsed.error.issues[0]?.message || 'invalid input'}` });
    }
    try {
      const cleanUrl = parsed.data.baseUrl ? normalizeAgentBaseUrl(parsed.data.baseUrl, parsed.data.agent) : '';
      let resolvedKey = parsed.data.apiKey?.trim() || undefined;
      if (!resolvedKey && !parsed.data.clearApiKey && parsed.data.sourceNodeId) {
        const existing = parsed.data.id ? store.getAgentProfileWithSecret(parsed.data.id) : null;
        if (!existing?.apiKey) {
          const srcNode = store.getNode(parsed.data.sourceNodeId);
          const parsedAg = agentEnumSchema.safeParse(parsed.data.agent);
          if (srcNode && parsedAg.success) {
            try {
              const sec = await readInternalSecrets(
                pools.get(srcNode),
                srcNode.tags,
                parsedAg.data,
                parsed.data.extra?.provider,
              );
              if (sec.apiKey) resolvedKey = sec.apiKey;
            } catch {}
          }
        }
      }
      const profile = store.upsertAgentProfile({
        ...parsed.data,
        ...(resolvedKey ? { apiKey: resolvedKey } : {}),
        baseUrl: cleanUrl,
      });
      return { profile, profiles: store.listAgentProfiles() };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.put('/api/agent-profiles/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = upsertAgentProfileSchema.safeParse({ ...(request.body as Record<string, unknown> || {}), id });
    if (!parsed.success) {
      return reply.code(400).send({ error: `参数校验失败: ${parsed.error.issues[0]?.message || 'invalid input'}` });
    }
    try {
      const cleanUrl = parsed.data.baseUrl ? normalizeAgentBaseUrl(parsed.data.baseUrl, parsed.data.agent) : '';
      const profile = store.upsertAgentProfile({
        ...parsed.data,
        id,
        baseUrl: cleanUrl,
      });
      return { profile, profiles: store.listAgentProfiles() };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.delete('/api/agent-profiles/:id', async (request) => {
    const { id } = request.params as { id: string };
    store.deleteAgentProfile(id);
    return { ok: true, profiles: store.listAgentProfiles() };
  });

  app.post('/api/agent-profiles/:id/apply', async (request, reply) => {
    const { id } = request.params as { id: string };
    const body = (request.body || {}) as { nodeId?: string };
    const nodeId = String(body.nodeId || '').trim();
    const node = store.getNode(nodeId);
    if (!node) return reply.code(404).send({ error: '目标设备不存在' });
    const prof = store.getAgentProfileWithSecret(id);
    if (!prof) return reply.code(404).send({ error: '配置预设不存在' });
    const parsedAgent = agentEnumSchema.safeParse(prof.agent);
    if (!parsedAgent.success || parsedAgent.data === 'agy') {
      return reply.code(400).send({ error: `当前后端暂不支持直接写回 ${prof.agent} 配置文件` });
    }
    try {
      const cfg = await updateRemoteAgentConfig(
        node,
        parsedAgent.data,
        {
          baseUrl: prof.baseUrl,
          ...(prof.apiKey ? { apiKey: prof.apiKey } : {}),
          model: prof.model,
          oneM: prof.oneM,
          ...(prof.extra?.provider ? { provider: prof.extra.provider } : {}),
          ...(prof.extra?.wireApi ? { wireApi: prof.extra.wireApi } : {}),
          ...(prof.extra?.reasoningEffort !== undefined ? { reasoningEffort: prof.extra.reasoningEffort } : {}),
          ...(prof.extra?.useExperimentalToken !== undefined
            ? { useExperimentalToken: prof.extra.useExperimentalToken }
            : {}),
          ...(prof.extra?.clientType ? { clientType: prof.extra.clientType } : {}),
          ...(prof.extra?.apiKeyEnvKey ? { apiKeyEnvKey: prof.extra.apiKeyEnvKey } : {}),
          ...(prof.extra?.claudeModels ? { claudeModels: prof.extra.claudeModels } : {}),
        },
        pools.get(node),
      );
      store.deleteModelCache(nodeId, parsedAgent.data);
      return { config: cfg, profile: prof };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/agent-favorites', async (request, reply) => {
    const parsed = favoriteModelSchema.safeParse(request.body || {});
    if (!parsed.success) {
      return reply.code(400).send({ error: '无效的收藏模型参数' });
    }
    return { favorites: store.addFavoriteModel(parsed.data.agent, parsed.data.model) };
  });

  app.delete('/api/agent-favorites', async (request, reply) => {
    const parsed = favoriteModelSchema.safeParse(request.body || {});
    if (!parsed.success) {
      return reply.code(400).send({ error: '无效的收藏模型参数' });
    }
    return { favorites: store.removeFavoriteModel(parsed.data.agent, parsed.data.model) };
  });

  app.delete('/api/nodes/:id', async (request) => {
    const { id } = request.params as { id: string };
    approvalRegistry.denyAllForNode(id, '节点已删除');
    for (const conv of store.listConversations()) {
      if (conv.nodeId === id) {
        stopConversationRuns(conv.id, '节点已删除');
      }
    }
    for (const k of slashCommandsCache.keys()) {
      if (k.startsWith(`${id}:`)) slashCommandsCache.delete(k);
    }
    agyQuotaCache.delete(id);
    store.deleteModelCacheForNode(id);
    pools.remove(id);
    store.deleteNode(id);
    return { ok: true, id };
  });

  // ---------- Remote File Reader (for Live HTML/SVG Preview) ----------
  app.get('/api/nodes/:id/file', async (request, reply) => {
    const { id } = request.params as { id: string };
    const q = request.query as { path?: string };
    const node = store.getNode(id);
    if (!node) return reply.code(404).send({ error: 'Node not found' });
    const filePath = String(q.path || '').trim();
    if (!filePath) return reply.code(400).send({ error: 'path is required' });
    try {
      if (isWindowsNode(node)) {
        const ps = `
$p = ${psSingleQuote(filePath)}
if (-not (Test-Path -LiteralPath $p -PathType Leaf)) { throw "File not found: $p" }
$raw = [System.IO.File]::ReadAllText($p, [System.Text.Encoding]::UTF8)
if ($raw.Length -gt 512000) { $raw = $raw.Substring(0, 512000) }
Write-Output ('AGENTHUB_JSON:' + (@{ content = $raw } | ConvertTo-Json -Compress))
`;
        const res = await pools.get(node).exec(encodePowerShell(ps), { timeoutMs: 10_000 });
        const parsed = extractMarkedJson<{ content: string }>(res.stdout);
        if (!parsed) throw new Error(res.stderr || 'Failed to read remote file');
        return { path: filePath, content: parsed.content };
      }
      const content = await fastRemoteReadFile(pools.get(node), filePath, 512_000);
      return { path: filePath, content };
    } catch (err) {
      return reply.code(404).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ---------- Remote Binary File & Image Streaming via SFTP (supports large downloads & Range) ----------
  const RAW_MIME_MAP: Record<string, string> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    bmp: 'image/bmp',
    ico: 'image/x-icon',
    svg: 'image/svg+xml',
    pdf: 'application/pdf',
    zip: 'application/zip',
    tar: 'application/x-tar',
    gz: 'application/gzip',
    tgz: 'application/gzip',
    '7z': 'application/x-7z-compressed',
    rar: 'application/vnd.rar',
    json: 'application/json; charset=utf-8',
    csv: 'text/csv; charset=utf-8',
    txt: 'text/plain; charset=utf-8',
    log: 'text/plain; charset=utf-8',
    md: 'text/markdown; charset=utf-8',
    html: 'text/html; charset=utf-8',
    htm: 'text/html; charset=utf-8',
    xml: 'application/xml; charset=utf-8',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    xls: 'application/vnd.ms-excel',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    doc: 'application/msword',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    mp4: 'video/mp4',
    webm: 'video/webm',
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
  };

  function normalizeRemoteRawPath(rawInput: string, winNode: boolean): string {
    let p = rawInput.trim();
    if (/^sandbox:/i.test(p)) p = p.slice('sandbox:'.length);
    else if (/^file:\/\//i.test(p)) {
      p = p.slice('file://'.length);
      try {
        p = decodeURIComponent(p);
      } catch {}
    }
    if (winNode) {
      p = p.replace(/\\/g, '/');
      if (/^[a-zA-Z]:\//.test(p)) p = `/${p}`;
    } else if (/^\/[a-zA-Z]:\//.test(p)) {
      p = p.slice(1);
    }
    return p;
  }

  app.get('/api/nodes/:id/raw', async (request, reply) => {
    const { id } = request.params as { id: string };
    const q = request.query as { path?: string; download?: string };
    const node = store.getNode(id);
    if (!node) return reply.code(404).send({ error: 'Node not found' });
    const rawPath = String(q.path || '').trim();
    if (!rawPath) return reply.code(400).send({ error: 'path is required' });

    const sftpPath = normalizeRemoteRawPath(rawPath, isWindowsNode(node));
    if (!sftpPath || sftpPath.includes('\0')) {
      return reply.code(400).send({ error: 'Invalid path' });
    }
    const forceDownload = q.download === '1' || q.download === 'true';

    let session: Awaited<ReturnType<ReturnType<SshPoolManager['get']>['openSftp']>> | null = null;
    try {
      session = await pools.get(node).openSftp();
      const { sftp, release } = session;

      const stats = await new Promise<{ size: number; isDirectory: () => boolean }>((resolve, reject) => {
        sftp.stat(sftpPath, (err, st) => {
          if (err) reject(err);
          else resolve(st);
        });
      });

      if (stats.isDirectory()) {
        release();
        return reply.code(400).send({ error: 'Path is a directory' });
      }

      const fileName = sftpPath.split('/').filter(Boolean).pop() || 'download';
      const ext = path.extname(fileName).slice(1).toLowerCase();
      const mime = RAW_MIME_MAP[ext] || 'application/octet-stream';
      const totalSize = Number(stats.size || 0);
      const asciiName = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
      const utf8Name = encodeURIComponent(fileName).replace(/['()]/g, escape).replace(/\*/g, '%2A');

      const headers: Record<string, string | number> = {
        'Content-Type': forceDownload ? (RAW_MIME_MAP[ext] || 'application/octet-stream') : mime,
        'X-Content-Type-Options': 'nosniff',
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'private, max-age=60',
      };
      if (forceDownload) {
        headers['Content-Disposition'] = `attachment; filename="${asciiName}"; filename*=UTF-8''${utf8Name}`;
      } else {
        headers['Content-Disposition'] = `inline; filename="${asciiName}"; filename*=UTF-8''${utf8Name}`;
        if (ext === 'svg') {
          headers['Content-Security-Policy'] = "default-src 'none'; img-src data:; style-src 'unsafe-inline'";
        } else if (ext === 'html' || ext === 'htm') {
          headers['Content-Security-Policy'] = "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:";
        }
      }

      let start = 0;
      let end = Math.max(0, totalSize - 1);
      let statusCode = 200;
      const rangeHeader = request.headers.range;
      if (rangeHeader && totalSize > 0) {
        const m = rangeHeader.match(/bytes=(\d*)-(\d*)/);
        if (m) {
          if (m[1] === '' && m[2] !== '') {
            const suffix = Number(m[2]);
            start = Math.max(0, totalSize - suffix);
          } else {
            start = m[1] ? Number(m[1]) : 0;
            end = m[2] ? Math.min(totalSize - 1, Number(m[2])) : totalSize - 1;
          }
          if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= totalSize) {
            release();
            reply.raw.writeHead(416, { 'Content-Range': `bytes */${totalSize}` });
            reply.raw.end();
            return;
          }
          statusCode = 206;
          headers['Content-Range'] = `bytes ${start}-${end}/${totalSize}`;
        }
      }
      headers['Content-Length'] = totalSize === 0 ? 0 : end - start + 1;

      reply.hijack();
      reply.raw.writeHead(statusCode, headers);

      if (totalSize === 0) {
        reply.raw.end();
        release();
        return;
      }

      const rs = sftp.createReadStream(sftpPath, { start, end });
      let cleaned = false;
      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        try {
          rs.destroy();
        } catch {}
        release();
      };
      rs.on('error', () => {
        cleanup();
        if (!reply.raw.writableEnded) reply.raw.end();
      });
      rs.on('end', cleanup);
      reply.raw.on('close', cleanup);
      rs.pipe(reply.raw);
    } catch (err) {
      session?.release();
      if (!reply.raw.headersSent) {
        return reply.code(404).send({ error: err instanceof Error ? err.message : String(err) });
      }
      if (!reply.raw.writableEnded) reply.raw.end();
    }
  });

  // ---------- Remote Directory Browser (Any EasyTier Server) ----------
  app.get('/api/nodes/:id/ls', async (request, reply) => {
    const { id } = request.params as { id: string };
    const q = request.query as { path?: string };
    const node = store.getNode(id);
    if (!node) return reply.code(404).send({ error: 'Node not found' });

    const reqPath = (q.path || '~').trim() || '~';
    if (isWindowsNode(node)) {
      const ps = `
$req = ${psSingleQuote(reqPath)}
if ($req -eq 'DRIVES') {
  $drives = Get-PSDrive -PSProvider FileSystem | Where-Object { $_.Root } | ForEach-Object { @{ name = $_.Root; path = $_.Root; isDir = $true } }
  Write-Output ('AGENTHUB_JSON:' + (@{ current = 'DRIVES'; parent = 'DRIVES'; entries = @($drives) } | ConvertTo-Json -Compress -Depth 4))
  exit 0
}
if ($req -eq '~' -or [string]::IsNullOrWhiteSpace($req)) { $target = $env:USERPROFILE }
elseif ($req.StartsWith('~/') -or $req.StartsWith('~\\')) { $target = Join-Path $env:USERPROFILE $req.Substring(2) }
else { $target = $req }
if (-not (Test-Path -LiteralPath $target -PathType Container)) { $target = $env:USERPROFILE }
$real = (Get-Item -LiteralPath $target).FullName
$parentObj = Split-Path -Parent $real
$parent = if ($parentObj) { $parentObj } else { 'DRIVES' }
$entries = Get-ChildItem -LiteralPath $real -Directory -ErrorAction SilentlyContinue | Where-Object { -not $_.Name.StartsWith('.') } | Sort-Object Name | Select-Object -First 120 | ForEach-Object { @{ name = $_.Name; path = $_.FullName; isDir = $true } }
Write-Output ('AGENTHUB_JSON:' + (@{ current = $real; parent = $parent; entries = @($entries) } | ConvertTo-Json -Compress -Depth 4))
`;
      try {
        const res = await pools.get(node).exec(encodePowerShell(ps), { timeoutMs: 10_000 });
        const parsed = extractMarkedJson<{ current: string; parent: string; entries: RemoteDirEntry[] }>(res.stdout);
        if (!parsed) throw new Error(res.stderr || 'Directory listing failed');
        return parsed;
      } catch (err) {
        return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
      }
    }

    const targetExpr =
      reqPath === '~'
        ? '"$HOME"'
        : reqPath.startsWith('~/')
          ? `"$HOME/${reqPath.slice(2).replace(/(["\\$`])/g, '\\$1')}"`
          : shellQuote(reqPath);
    // Single-line POSIX shell command (no heredoc / no python startup overhead; compatible with gpu-queue wrappers)
    const cmd = `TARGET=${targetExpr}; [ -d "$TARGET" ] || TARGET="$HOME"; REAL=$(cd "$TARGET" 2>/dev/null && pwd || echo "$HOME"); printf 'CUR:%s\\n' "$REAL"; ls -1Ap "$REAL" 2>/dev/null | grep '/$' | grep -v '^\\.' | head -n 120 || true`;
    try {
      const res = await pools.get(node).exec(cmd, { timeoutMs: 8000 });
      const lines = res.stdout.split('\n').map((l) => l.trim()).filter(Boolean);
      const curLine = lines.find((l) => l.startsWith('CUR:'));
      const current = curLine ? curLine.slice(4) : '/';
      const parent = current === '/' ? '/' : current.replace(/\/[^/]+$/, '') || '/';
      const entries: RemoteDirEntry[] = lines
        .filter((l) => !l.startsWith('CUR:') && l.endsWith('/'))
        .map((l) => {
          const name = l.slice(0, -1);
          const full = current === '/' ? `/${name}` : `${current}/${name}`;
          return { name, path: full, isDir: true };
        });
      return { current, parent, entries };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ---------- Image & Generic File Uploads for Multimodal Chat ----------
  const uploadsDir = path.join(config.dataDir, 'uploads');
  const MAX_GENERIC_UPLOAD_BYTES = 50 * 1024 * 1024;
  const MIME_TO_EXT: Record<string, string> = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/webp': 'webp',
    'image/gif': 'gif',
  };
  const EXT_TO_MIME: Record<string, string> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    webp: 'image/webp',
    gif: 'image/gif',
  };

  app.post('/api/uploads/image', { bodyLimit: 18 * 1024 * 1024 }, async (request, reply) => {
    const b = (request.body || {}) as { name?: string; mimeType?: string; dataBase64?: string };
    const rawData = String(b.dataBase64 || '').trim();
    if (!rawData) return reply.code(400).send({ error: '图片数据为空' });

    let mime = String(b.mimeType || '').toLowerCase().trim();
    let payload = rawData;
    const dataUriMatch = rawData.match(/^data:(image\/[a-z0-9.+-]+);base64,([\s\S]+)$/i);
    if (dataUriMatch) {
      mime = dataUriMatch[1].toLowerCase();
      payload = dataUriMatch[2];
    }
    const ext = MIME_TO_EXT[mime];
    if (!ext) {
      return reply.code(400).send({ error: `不支持的图片格式: ${mime || 'unknown'}（仅支持 PNG/JPG/WEBP/GIF）` });
    }
    const buf = Buffer.from(payload.replace(/\s+/g, ''), 'base64');
    if (buf.length === 0) return reply.code(400).send({ error: '图片内容解析失败' });
    if (buf.length > 12 * 1024 * 1024) return reply.code(400).send({ error: '单张图片不能超过 12 MB' });

    mkdirSync(uploadsDir, { recursive: true });
    const id = `img-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`;
    const filename = `${id}.${ext}`;
    writeFileSync(path.join(uploadsDir, filename), buf);

    const attachment: ChatAttachment = {
      id,
      name: String(b.name || '').trim() || `image.${ext}`,
      mimeType: EXT_TO_MIME[ext] || 'image/png',
      size: buf.length,
      url: `/api/uploads/${filename}`,
      kind: 'image',
    };
    return { attachment };
  });

  app.post('/api/uploads/file', { bodyLimit: 52 * 1024 * 1024 }, async (request, reply) => {
    const q = request.query as { name?: string; mime?: string };
    const origName = path.basename(String(q.name || 'attachment').replace(/[\r\n\0]/g, '')).trim() || 'attachment';
    const rawExt = path.extname(origName).slice(1).toLowerCase().replace(/[^a-z0-9]/g, '');
    const safeExt = rawExt.length >= 1 && rawExt.length <= 12 ? rawExt : 'bin';
    const reqMime = String(q.mime || '').trim().toLowerCase();
    const isRasterImage = safeExt in EXT_TO_MIME;
    const mimeType = reqMime || RAW_MIME_MAP[safeExt] || 'application/octet-stream';

    const bodyStream = request.body as Readable | Buffer | undefined;
    if (!bodyStream) return reply.code(400).send({ error: '文件内容为空' });

    mkdirSync(uploadsDir, { recursive: true });
    const id = `${isRasterImage ? 'img' : 'file'}-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`;
    const filename = `${id}.${safeExt}`;
    const destPath = path.join(uploadsDir, filename);

    let totalBytes = 0;
    try {
      if (Buffer.isBuffer(bodyStream)) {
        if (bodyStream.length === 0) return reply.code(400).send({ error: '文件内容为空' });
        if (bodyStream.length > MAX_GENERIC_UPLOAD_BYTES) {
          return reply.code(413).send({ error: '单个文件不能超过 50 MB' });
        }
        totalBytes = bodyStream.length;
        writeFileSync(destPath, bodyStream);
      } else if (typeof (bodyStream as Readable).on === 'function') {
        totalBytes = await new Promise<number>((resolve, reject) => {
          const ws = createWriteStream(destPath);
          let bytes = 0;
          let failed = false;
          const fail = (err: Error) => {
            if (failed) return;
            failed = true;
            try { ws.destroy(); } catch {}
            try { if (existsSync(destPath)) unlinkSync(destPath); } catch {}
            reject(err);
          };
          bodyStream.on('data', (chunk: Buffer) => {
            bytes += chunk.length;
            if (bytes > MAX_GENERIC_UPLOAD_BYTES) {
              fail(Object.assign(new Error('单个文件不能超过 50 MB'), { statusCode: 413 }));
            }
          });
          bodyStream.on('error', fail);
          ws.on('error', fail);
          ws.on('finish', () => {
            if (!failed) resolve(bytes);
          });
          bodyStream.pipe(ws);
        });
        if (totalBytes === 0) {
          try { if (existsSync(destPath)) unlinkSync(destPath); } catch {}
          return reply.code(400).send({ error: '文件内容为空' });
        }
      } else {
        return reply.code(400).send({ error: '无效的文件上传请求（请使用 application/octet-stream）' });
      }
    } catch (err) {
      try { if (existsSync(destPath)) unlinkSync(destPath); } catch {}
      const code = (err as { statusCode?: number })?.statusCode === 413 ? 413 : 500;
      return reply.code(code).send({ error: err instanceof Error ? err.message : String(err) });
    }

    const attachment: ChatAttachment = {
      id,
      name: origName,
      mimeType,
      size: totalBytes,
      url: `/api/uploads/${filename}`,
      kind: isRasterImage ? 'image' : 'file',
    };
    return { attachment };
  });

  app.get('/api/uploads/:filename', async (request, reply) => {
    const { filename } = request.params as { filename: string };
    const q = request.query as { name?: string; download?: string };
    if (!/^[a-zA-Z0-9._-]+$/.test(filename) || filename.includes('..')) {
      return reply.code(400).send({ error: 'Invalid filename' });
    }
    const fullPath = path.join(uploadsDir, filename);
    if (!existsSync(fullPath)) {
      return reply.code(404).send({ error: 'File not found' });
    }
    const st = statSync(fullPath);
    if (!st.isFile()) {
      return reply.code(404).send({ error: 'File not found' });
    }
    const ext = path.extname(filename).slice(1).toLowerCase();
    const isRasterImage = ext in EXT_TO_MIME;
    const forceDownload = q.download === '1' || q.download === 'true' || !isRasterImage;
    const displayName = path.basename(String(q.name || filename).replace(/[\r\n\0]/g, '')) || filename;
    const asciiName = displayName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
    const utf8Name = encodeURIComponent(displayName).replace(/['()]/g, escape).replace(/\*/g, '%2A');

    reply.header('Content-Type', isRasterImage ? EXT_TO_MIME[ext] : RAW_MIME_MAP[ext] || 'application/octet-stream');
    reply.header('Content-Length', st.size);
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Cache-Control', 'public, max-age=31536000, immutable');
    reply.header(
      'Content-Disposition',
      `${forceDownload ? 'attachment' : 'inline'}; filename="${asciiName}"; filename*=UTF-8''${utf8Name}`,
    );
    return reply.send(createReadStream(fullPath));
  });

  // ---------- agy Account Quota / Usage ----------
  app.get('/api/nodes/:id/quota', async (request, reply) => {
    const { id } = request.params as { id: string };
    const q = request.query as { refresh?: string };
    const node = store.getNode(id);
    if (!node) return reply.code(404).send({ error: 'Node not found' });
    const forceRefresh = q.refresh === '1' || q.refresh === 'true';

    const cached = agyQuotaCache.get(id);
    if (!forceRefresh && cached && Date.now() - cached.updatedAt < 3 * 60_000) {
      return { quota: cached, cached: true };
    }

    try {
      const envInit =
        '[ -f "$HOME/.profile" ] && . "$HOME/.profile" 2>/dev/null || true; ' +
        'export PATH="$HOME/.local/bin:$HOME/.local/node/bin:$HOME/.npm-global/bin:/usr/local/bin:/opt/homebrew/bin:$PATH"; ';
      const cmd = isWindowsNode(node)
        ? encodePowerShell('agy usage --json')
        : `${envInit}agy usage --json < /dev/null`;
      const res = await pools.get(node).exec(cmd, { timeoutMs: 15_000 });
      const start = res.stdout.indexOf('{');
      const end = res.stdout.lastIndexOf('}');
      if (start === -1 || end === -1 || end <= start) {
        return reply.code(400).send({ error: '无法解析 agy usage 输出' });
      }
      const raw = JSON.parse(res.stdout.slice(start, end + 1)) as {
        command?: {
          data?: {
            groups?: Array<{
              name?: string;
              buckets?: Array<{
                id?: string;
                name?: string;
                window?: string;
                remaining_fraction?: number;
                reset_time?: string;
              }>;
            }>;
          };
        };
      };

      const groups: AgyQuotaGroup[] = (raw.command?.data?.groups || []).map((g) => ({
        name: String(g.name || 'Models'),
        buckets: (g.buckets || []).map((b) => ({
          id: String(b.id || b.window || 'bucket'),
          name: String(b.name || b.window || ''),
          window: String(b.window || ''),
          remainingPercent: Math.round(Math.max(0, Math.min(1, Number(b.remaining_fraction ?? 0))) * 100),
          ...(b.reset_time ? { resetTime: String(b.reset_time) } : {}),
        })),
      }));

      const report: AgyQuotaReport = { nodeId: node.id, groups, updatedAt: Date.now() };
      agyQuotaCache.set(id, report);
      return { quota: report, cached: false };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ---------- Remote Agent Slash Commands & Skills ----------
  app.get('/api/nodes/:id/commands', async (request, reply) => {
    const { id } = request.params as { id: string };
    const q = request.query as { agent?: string; cwd?: string; refresh?: string };
    const node = store.getNode(id);
    if (!node) return reply.code(404).send({ error: 'Node not found' });
    const agent = (q.agent || node.agents[0] || 'agy') as AgentType;
    const cwd = (q.cwd || '~').trim() || '~';
    const forceRefresh = q.refresh === '1' || q.refresh === 'true';
    const cacheKey = `${id}:${agent}:${cwd}`;
    const mergeCentralSkills = (baseCmds: SlashCommandOption[]): SlashCommandOption[] => {
      // ALL central Hub skills are invocable via `/skill-id` on EVERY server (synced on demand!)
      const allCentral = listHubSkills(store);
      if (allCentral.length === 0) return baseCmds;
      const centralMap = new Map<string, SlashCommandOption>();
      for (const sk of allCentral) {
        const slashName = `/${sk.id}`;
        centralMap.set(slashName.toLowerCase(), {
          name: slashName,
          label: sk.description || sk.name,
          category: 'skill',
          sourcePath: `hub://${sk.id}`,
          insertOnly: true,
        });
      }
      // Deduplicate against remote-discovered entries (Hub central skill takes precedence)
      const filteredBase = baseCmds.filter((c) => !centralMap.has(c.name.toLowerCase()));
      const centralList = Array.from(centralMap.values());
      const firstNonNativeIdx = filteredBase.findIndex((c) => c.category !== 'native');
      if (firstNonNativeIdx === -1) return [...filteredBase, ...centralList];
      return [
        ...filteredBase.slice(0, firstNonNativeIdx),
        ...centralList,
        ...filteredBase.slice(firstNonNativeIdx),
      ];
    };

    const cached = slashCommandsCache.get(cacheKey);
    if (!forceRefresh && cached && Date.now() - cached.updatedAt < 5 * 60_000) {
      return { commands: mergeCentralSkills(cached.commands), cached: true, updatedAt: cached.updatedAt };
    }
    const commands = await discoverRemoteSlashCommands(node, agent, pools.get(node), cwd);
    const updatedAt = Date.now();
    slashCommandsCache.set(cacheKey, { commands, updatedAt });
    return { commands: mergeCentralSkills(commands), cached: false, updatedAt };
  });

  // ---------- Remote Agent Native History ----------
  app.get('/api/nodes/:id/history', async (request, reply) => {
    const { id } = request.params as { id: string };
    const q = request.query as { agent?: string; limit?: string };
    const node = store.getNode(id);
    if (!node) return reply.code(404).send({ error: 'Node not found' });
    const agent = (q.agent || node.agents[0] || 'agy') as AgentType;
    const limit = Math.max(1, Math.min(80, Number(q.limit) || 30));
    try {
      const sessions = await listRemoteAgentSessions(node, agent, pools.get(node), limit);
      const enriched = sessions.map((s) => {
        const existing = store.findConversationByRemoteSession(node.id, agent, s.sessionId);
        return { ...s, importedConversationId: existing?.id ?? null };
      });
      return { sessions: enriched };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/nodes/:id/history/:sessionId', async (request, reply) => {
    const { id, sessionId } = request.params as { id: string; sessionId: string };
    const q = request.query as { agent?: string; sourcePath?: string };
    const node = store.getNode(id);
    if (!node) return reply.code(404).send({ error: 'Node not found' });
    const agent = (q.agent || node.agents[0] || 'agy') as AgentType;
    try {
      const detail = await readRemoteAgentSession(node, agent, sessionId, pools.get(node), q.sourcePath);
      const existing = store.findConversationByRemoteSession(node.id, agent, detail.session.sessionId);
      return {
        session: { ...detail.session, importedConversationId: existing?.id ?? null },
        messages: detail.messages,
      };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/nodes/:id/history/:sessionId/import', async (request, reply) => {
    const { id, sessionId } = request.params as { id: string; sessionId: string };
    const node = store.getNode(id);
    if (!node) return reply.code(404).send({ error: 'Node not found' });
    const b = (request.body || {}) as {
      agent?: AgentType;
      title?: string;
      cwd?: string;
      model?: string;
      sourcePath?: string;
      messages?: RemoteSessionMessage[];
    };
    const agent = (b.agent || node.agents[0] || 'agy') as AgentType;
    try {
      let messages = Array.isArray(b.messages) ? b.messages : null;
      let resolvedTitle = (b.title || '').trim();
      let resolvedCwd = (b.cwd || '').trim();
      let resolvedModel = (b.model || '').trim();

      if (!messages || messages.length === 0) {
        const detail = await readRemoteAgentSession(node, agent, sessionId, pools.get(node), b.sourcePath);
        messages = detail.messages;
        if (!resolvedTitle) resolvedTitle = detail.session.title;
        if (!resolvedCwd || resolvedCwd === '~') resolvedCwd = detail.session.cwd;
        if (!resolvedModel && detail.session.model) resolvedModel = detail.session.model;
      }

      const imported = store.importRemoteSession({
        nodeId: node.id,
        agent,
        remoteSessionId: sessionId,
        title: resolvedTitle || `${agent} 会话 ${sessionId.slice(0, 8)}`,
        cwd: resolvedCwd || '~',
        model: resolvedModel,
        messages,
      });
      hubEvents.broadcast('conversation.updated', imported.conversation);
      return imported;
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ---------- Workspaces (Per-Server Directories) ----------
  app.get('/api/workspaces', async () => ({ workspaces: store.listWorkspaces() }));

  app.post('/api/workspaces', async (request, reply) => {
    const b = (request.body || {}) as { name?: string; nodeId?: string; path?: string; defaultAgent?: AgentType };
    const nodeId = String(b.nodeId || '').trim();
    const rawPath = String(b.path || '').trim() || '~';
    if (!nodeId) return reply.code(400).send({ error: 'nodeId is required' });
    const node = store.getNode(nodeId);
    if (!node) return reply.code(404).send({ error: 'Target server node not found' });
    const cleanName =
      String(b.name || '').trim() ||
      rawPath.replace(/\/+$/, '').split('/').pop() ||
      node.name;
    const defaultAgent = b.defaultAgent || (node.agents[0] as AgentType) || 'agy';
    const ws = store.createWorkspace({ name: cleanName, nodeId, path: rawPath, defaultAgent });
    return { workspace: ws };
  });

  app.delete('/api/workspaces/:id', async (request) => {
    const { id } = request.params as { id: string };
    store.deleteWorkspace(id);
    return { ok: true, id };
  });

  // ---------- Conversations & Chat ----------
  app.get('/api/chats', async () => ({
    conversations: store.listConversations(),
    runningChatIds: store.listRunningConversationIds(),
  }));

  app.post('/api/chats', async (request, reply) => {
    const b = (request.body || {}) as {
      title?: string;
      workspaceId?: string | null;
      nodeId?: string;
      agent?: AgentType;
      model?: string;
      cwd?: string;
      permissionMode?: PermissionMode;
    };
    const ws = b.workspaceId ? store.getWorkspace(b.workspaceId) : null;
    const nodes = store.listNodes();
    const nodeId = b.nodeId || ws?.nodeId || nodes[0]?.id;
    if (!nodeId) return reply.code(400).send({ error: '请先连接至少一台 EasyTier 设备' });
    const node = store.getNode(nodeId);
    const defaultAgent = b.agent || ws?.defaultAgent || (node?.agents[0] as AgentType) || 'agy';
    const cwd = b.cwd || ws?.path || '~';
    const conv = store.createConversation({
      title: b.title || '新对话',
      workspaceId: ws?.id ?? b.workspaceId ?? null,
      nodeId,
      agent: defaultAgent,
      model: b.model || '',
      cwd,
      permissionMode: b.permissionMode,
    });
    hubEvents.broadcast('conversation.updated', conv);
    return { conversation: conv };
  });

  app.patch('/api/chats/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    const b = (request.body || {}) as {
      title?: string;
      workspaceId?: string | null;
      nodeId?: string;
      agent?: AgentType;
      model?: string;
      cwd?: string;
      permissionMode?: PermissionMode;
      clearSession?: boolean;
    };
    const updated = store.updateConversation(id, {
      ...(b.title !== undefined ? { title: b.title } : {}),
      ...(b.workspaceId !== undefined ? { workspaceId: b.workspaceId } : {}),
      ...(b.nodeId !== undefined ? { nodeId: b.nodeId } : {}),
      ...(b.agent !== undefined ? { agent: b.agent } : {}),
      ...(b.model !== undefined ? { model: b.model } : {}),
      ...(b.cwd !== undefined ? { cwd: b.cwd } : {}),
      ...(b.permissionMode !== undefined ? { permissionMode: b.permissionMode } : {}),
      ...(b.clearSession ? { remoteSessionId: null } : {}),
    });
    if (!updated) return reply.code(404).send({ error: 'Conversation not found' });
    if (b.clearSession) {
      store.clearDelegationSessions(id);
    }
    hubEvents.broadcast('conversation.updated', updated);
    return { conversation: updated };
  });

  app.delete('/api/chats/:id', async (request) => {
    const { id } = request.params as { id: string };
    const msgs = store.listMessages(id);
    const candidateUrls = new Set<string>();
    for (const m of msgs) {
      for (const att of m.attachments || []) {
        if (att && typeof att.url === 'string' && att.url.startsWith('/api/uploads/')) {
          candidateUrls.add(att.url);
        }
      }
    }
    stopConversationRuns(id, '对话已删除');
    store.deleteConversation(id);
    for (const url of candidateUrls) {
      if (store.countAttachmentRefs(url) === 0) {
        const fname = path.basename(url);
        if (/^[a-zA-Z0-9._-]+$/.test(fname) && !fname.includes('..')) {
          try {
            const p = path.join(uploadsDir, fname);
            if (existsSync(p)) unlinkSync(p);
          } catch {}
        }
      }
    }
    return { ok: true, id };
  });

  app.get('/api/chats/:id/messages', async (request, reply) => {
    const { id } = request.params as { id: string };
    const conv = store.getConversation(id);
    if (!conv) return reply.code(404).send({ error: 'Conversation not found' });
    return { conversation: conv, messages: store.listMessages(id) };
  });

  app.post('/api/chats/:id/abort', async (request) => {
    const { id } = request.params as { id: string };
    const { messages, delegations } = stopConversationRuns(id, '已手动停止运行');
    return { ok: true, stoppedMessages: messages.length, stoppedDelegations: delegations.length };
  });

  const parseMentions = (promptText: string, explicit?: MentionRef[]): MentionRef[] => {
    const allNodes = store.listNodes();
    const mentions: MentionRef[] = Array.isArray(explicit) ? [...explicit] : [];
    const regex = /@([a-zA-Z0-9._-]+)(?:\/(agy|claude|codex|penguin))?(?:#([^\s，。！？,]+))?/g;
    for (const match of promptText.matchAll(regex)) {
      const tokenNodeId = match[1];
      const found = allNodes.find((n) => n.id === tokenNodeId || n.name === tokenNodeId);
      if (found) {
        const tokenAgent = (match[2] as AgentType | undefined) || (found.agents[0] as AgentType) || 'agy';
        const tokenModel = match[3] ? match[3].trim() : undefined;
        if (
          !mentions.some(
            (m) => m.nodeId === found.id && m.agent === tokenAgent && (m.model || '') === (tokenModel || ''),
          )
        ) {
          mentions.push({
            nodeId: found.id,
            nodeName: found.name,
            agent: tokenAgent,
            ...(tokenModel ? { model: tokenModel } : {}),
            token: match[0],
          });
        }
      }
    }
    return mentions;
  };

  const startAssistantTurn = (
    activeConv: ReturnType<HubStore['getConversation']> & object,
    userMessageId: string,
    promptText: string,
    mentions: MentionRef[],
    attachments?: ChatAttachment[],
  ) => {
    const node = store.getNode(activeConv.nodeId);
    if (!node) throw new Error(`目标设备 ${activeConv.nodeId} 不存在`);

    const isCompactCmd = /^\/compact(?:\s|$)/i.test(promptText.trim());
    const cachedCmds = slashCommandsCache.get(`${activeConv.nodeId}:${activeConv.agent}:${activeConv.cwd}`)?.commands;
    const expandedPrompt = expandSlashCommandPrompt(activeConv.agent, promptText, cachedCmds);

    const buildReplayedPrompt = (): string => {
      const prior = store
        .listMessages(activeConv.id)
        .filter((m) => m.id !== userMessageId && m.status !== 'streaming' && m.content.trim());
      if (prior.length === 0) return expandedPrompt;

      // After a SUCCEEDED /compact, seed the fresh remote session strictly from the compaction summary onward
      let lastCompactUserIdx = -1;
      for (let i = prior.length - 1; i >= 0; i--) {
        if (prior[i].role === 'user' && /^\/compact(?:\s|$)/i.test(prior[i].content.trim())) {
          const maybeSummary = prior.slice(i + 1).find((m) => m.role === 'assistant');
          if (maybeSummary && maybeSummary.status !== 'error') {
            lastCompactUserIdx = i;
            break;
          }
        }
      }
      if (lastCompactUserIdx !== -1) {
        const afterCompact = prior.slice(lastCompactUserIdx + 1);
        const summaryMsg = afterCompact.find((m) => m.role === 'assistant' && m.status !== 'error');
        if (summaryMsg) {
          const rest = afterCompact.filter((m) => m.id !== summaryMsg.id).slice(-10);
          const restTranscript = rest
            .map((m) => `[${m.role === 'user' ? 'User' : `Assistant (${m.agent})`}]: ${m.content.slice(0, 1800)}`)
            .join('\n\n');
          return [
            '<compacted_context_summary>',
            summaryMsg.content.slice(0, 6000),
            '</compacted_context_summary>',
            restTranscript ? `\n<recent_messages_after_compaction>\n${restTranscript}\n</recent_messages_after_compaction>` : '',
            `\nCurrent User Request:\n${expandedPrompt}`,
          ]
            .filter(Boolean)
            .join('\n');
        }
      }

      const recent = prior.slice(-14);
      const transcript = recent
        .map((m) => `[${m.role === 'user' ? 'User' : `Assistant (${m.agent})`}]: ${m.content.slice(0, 1800)}`)
        .join('\n\n');
      return `<prior_conversation_history>\n${transcript}\n</prior_conversation_history>\n\nCurrent User Request:\n${expandedPrompt}`;
    };

    // If remoteSessionId is null (e.g. after rollback / branch / edit-rerun / node switch),
    // replay prior conversation turns concisely so the agent has complete memory!
    const effectivePrompt = activeConv.remoteSessionId ? expandedPrompt : buildReplayedPrompt();

    stopConversationRuns(activeConv.id, '已开启新一轮运行');

    const assistantMsg = store.createMessage({
      conversationId: activeConv.id,
      role: 'assistant',
      content: '',
      steps: [
        {
          id: 'init',
          kind: 'info',
          title: `已通过 SSH 连接至 ${node.name} (${activeConv.agent}${activeConv.model ? ` · ${activeConv.model}` : ''})`,
          status: 'running',
          ts: Date.now(),
        },
      ],
      status: 'streaming',
      nodeId: activeConv.nodeId,
      agent: activeConv.agent,
      model: activeConv.model,
    });
    hubEvents.broadcast('message.updated', assistantMsg);

    const abortCtrl = new AbortController();
    runRegistry.register(activeConv.id, abortCtrl);

    void (async () => {
      try {
        let compactHandled = false;
        const invokeRun = (promptToUse: string, remoteSid: string | null) =>
          runHeadlessAgent({
            store,
            pools,
            node,
            agent: activeConv.agent,
            model: activeConv.model,
            cwd: activeConv.cwd,
            prompt: promptToUse,
            attachments,
            mentions,
            conversationId: activeConv.id,
            messageId: assistantMsg.id,
            permissionMode: activeConv.permissionMode || 'auto',
            remoteSessionId: remoteSid,
            isCompactCmd,
            depth: 0,
            signal: abortCtrl.signal,
            callbacks: {
              onSessionId: (sid) => {
                if (compactHandled) return;
                const updatedConv = store.updateConversation(activeConv.id, { remoteSessionId: sid });
                if (updatedConv) hubEvents.broadcast('conversation.updated', updatedConv);
              },
              onCompactComplete: () => {
                compactHandled = true;
                const compactedConv = store.updateConversation(activeConv.id, { remoteSessionId: null });
                if (compactedConv) hubEvents.broadcast('conversation.updated', compactedConv);
              },
              onUpdate: ({ content, steps, usage, done, durationMs }) => {
                if (abortCtrl.signal.aborted) return;
                const updated = store.updateMessage(assistantMsg.id, {
                  content,
                  steps,
                  ...(usage !== undefined ? { usage } : {}),
                  status: done ? 'done' : 'streaming',
                  ...(durationMs !== undefined ? { durationMs } : {}),
                });
                if (updated) hubEvents.broadcast('message.updated', updated);
              },
            },
          });

        let result = await invokeRun(effectivePrompt, activeConv.remoteSessionId);

        // If Codex resume failed because another Codex process on that machine holds the exclusive thread writer lock,
        // stop the occupying Codex process on that node via SSH and directly resume the SAME thread (zero extra token replay!).
        const isWriterLockConflict =
          !abortCtrl.signal.aborted &&
          activeConv.agent === 'codex' &&
          Boolean(activeConv.remoteSessionId) &&
          Boolean(result.error) &&
          !result.content.trim() &&
          /already has an active writer|thread-store conflict/i.test(result.error || '');

        if (isWriterLockConflict && activeConv.remoteSessionId) {
          const unlockNotice = store.updateMessage(assistantMsg.id, {
            status: 'streaming',
            error: null,
            steps: [
              {
                id: 'codex-unlock',
                kind: 'ssh',
                title: `检测到 ${node.name} 上有其他 Codex 进程占用该会话，正在停止占用进程并重新接入原会话...`,
                status: 'running',
                ts: Date.now(),
              },
            ],
          });
          if (unlockNotice) hubEvents.broadcast('message.updated', unlockNotice);

          try {
            const conn = pools.get(node);
            const rawSid = activeConv.remoteSessionId.replace(/[^a-zA-Z0-9._-]/g, '');
            if (rawSid) {
              if (isWindowsNode(node)) {
                const psUnlock = `
$sid = ${psSingleQuote(rawSid)}
Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
  Where-Object { $_.Name -match '^codex(\\.exe)?$' -and $_.CommandLine -and $_.CommandLine.Contains($sid) } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Start-Sleep -Milliseconds 600
`;
                await conn.exec(encodePowerShell(psUnlock, false), { timeoutMs: 8000 }).catch(() => {});
              } else {
                const sidQ = shellQuote(rawSid);
                const posixUnlock =
                  `PIDS=$(ps -eo pid=,args= | grep -F -- ${sidQ} | grep -i codex | awk -v self="$$" -v par="$PPID" '$1 != self && $1 != par {print $1}'); ` +
                  `if [ -n "$PIDS" ]; then kill -TERM $PIDS 2>/dev/null || true; sleep 0.6; kill -KILL $PIDS 2>/dev/null || true; sleep 0.3; fi`;
                await conn.exec(posixUnlock, { timeoutMs: 8000 }).catch(() => {});
              }
            }
          } catch {
            // Proceed to retry resume even if targeted unlock returned non-zero
          }

          if (!abortCtrl.signal.aborted) {
            result = await invokeRun(effectivePrompt, activeConv.remoteSessionId);
          }
        }

        if (!abortCtrl.signal.aborted) {
          let finalUsage = result.usage;
          // True cross-agent context compaction:
          // - Claude native `/compact` compacts in place and reports exact `post_tokens` (keep remoteSessionId!).
          // - Codex / agy / penguin don't have headless native compact, so detach remoteSessionId and seed
          //   the next turn strictly from this concise summary, immediately dropping the context meter.
          if (!compactHandled && isCompactCmd && !result.error && !result.nativeCompacted && result.content.trim()) {
            compactHandled = true;
            const compactedConv = store.updateConversation(activeConv.id, { remoteSessionId: null });
            if (compactedConv) hubEvents.broadcast('conversation.updated', compactedConv);
            const compactedTokens = estimateTokens(result.content);
            finalUsage = {
              inputTokens: finalUsage?.inputTokens || 0,
              outputTokens: finalUsage?.outputTokens || compactedTokens,
              ...(finalUsage?.cachedTokens ? { cachedTokens: finalUsage.cachedTokens } : {}),
              ...(finalUsage?.thinkingTokens ? { thinkingTokens: finalUsage.thinkingTokens } : {}),
              contextTokens: compactedTokens,
              contextWindow: finalUsage?.contextWindow,
              ...(finalUsage?.tokensPerSec !== undefined ? { tokensPerSec: finalUsage.tokensPerSec } : {}),
              estimated: true,
            };
          }
          const finalMsg = store.updateMessage(assistantMsg.id, {
            content: result.content,
            steps: result.steps,
            usage: finalUsage,
            status: result.error ? 'error' : 'done',
            error: result.error,
            durationMs: result.durationMs,
          });
          if (finalMsg) hubEvents.broadcast('message.updated', finalMsg);
        }
      } catch (err) {
        if (!abortCtrl.signal.aborted) {
          const failed = store.updateMessage(assistantMsg.id, {
            status: 'error',
            error: err instanceof Error ? err.message : String(err),
          });
          if (failed) hubEvents.broadcast('message.updated', failed);
        }
      } finally {
        runRegistry.unregister(activeConv.id, abortCtrl);
      }
    })();

    return assistantMsg;
  };

  // Rollback conversation to a specific message
  app.post('/api/chats/:id/rollback', async (request, reply) => {
    const { id } = request.params as { id: string };
    const b = (request.body || {}) as { messageId?: string; keepTarget?: boolean };
    if (!b.messageId) return reply.code(400).send({ error: 'messageId is required' });
    const conv = store.getConversation(id);
    if (!conv) return reply.code(404).send({ error: 'Conversation not found' });

    stopConversationRuns(id, '已回滚对话');
    const messages = store.rollbackToMessage(id, b.messageId, b.keepTarget !== false);
    const updatedConv = store.getConversation(id)!;
    hubEvents.broadcast('conversation.updated', updatedConv);
    return { conversation: updatedConv, messages };
  });

  // Branch (fork) a brand-new conversation from any message
  app.post('/api/chats/:id/branch', async (request, reply) => {
    const { id } = request.params as { id: string };
    const b = (request.body || {}) as { messageId?: string; title?: string };
    if (!b.messageId) return reply.code(400).send({ error: 'messageId is required' });
    const branched = store.branchConversation(id, b.messageId, b.title);
    if (!branched) return reply.code(404).send({ error: 'Conversation not found' });
    hubEvents.broadcast('conversation.updated', branched.conversation);
    return branched;
  });

  // Edit a user message in-place, truncate subsequent turns, and re-run immediately
  app.post('/api/chats/:id/messages/:msgId/edit-rerun', async (request, reply) => {
    const { id, msgId } = request.params as { id: string; msgId: string };
    const b = (request.body || {}) as { content?: string };
    const promptText = String(b.content || '').trim();
    if (!promptText) return reply.code(400).send({ error: '内容不能为空' });

    const conv = store.getConversation(id);
    if (!conv) return reply.code(404).send({ error: 'Conversation not found' });
    const target = store.getMessage(msgId);
    if (!target || target.conversationId !== id || target.role !== 'user') {
      return reply.code(400).send({ error: '只能编辑用户消息' });
    }
    if (!store.getNode(conv.nodeId)) {
      return reply.code(404).send({ error: `目标设备 ${conv.nodeId} 不存在` });
    }

    stopConversationRuns(id, '已编辑并重新运行');
    const preservedAttachments = target.attachments || [];
    store.rollbackToMessage(id, msgId, false);
    const mentions = parseMentions(promptText);
    const freshConv = store.getConversation(id)!;
    const userMsg = store.createMessage({
      conversationId: id,
      role: 'user',
      content: promptText,
      attachments: preservedAttachments,
      mentions,
      status: 'done',
      nodeId: freshConv.nodeId,
      agent: freshConv.agent,
      model: freshConv.model,
    });
    hubEvents.broadcast('message.updated', userMsg);
    const assistantMsg = startAssistantTurn(freshConv, userMsg.id, promptText, mentions, preservedAttachments);
    return { conversation: freshConv, messages: store.listMessages(id), userMessage: userMsg, assistantMessage: assistantMsg };
  });

  // Regenerate from an assistant message (re-run its preceding user message)
  app.post('/api/chats/:id/messages/:msgId/regenerate', async (request, reply) => {
    const { id, msgId } = request.params as { id: string; msgId: string };
    const conv = store.getConversation(id);
    if (!conv) return reply.code(404).send({ error: 'Conversation not found' });
    if (!store.getNode(conv.nodeId)) {
      return reply.code(404).send({ error: `目标设备 ${conv.nodeId} 不存在` });
    }
    const all = store.listMessages(id);
    const idx = all.findIndex((m) => m.id === msgId);
    if (idx === -1) return reply.code(404).send({ error: 'Message not found' });

    // Find the nearest preceding user message
    let userIdx = idx;
    while (userIdx >= 0 && all[userIdx].role !== 'user') userIdx--;
    if (userIdx < 0) return reply.code(400).send({ error: '未找到对应的用户提问' });
    const userMsg = all[userIdx];

    stopConversationRuns(id, '已重新生成');
    store.rollbackToMessage(id, userMsg.id, true);
    const freshConv = store.getConversation(id)!;
    const assistantMsg = startAssistantTurn(freshConv, userMsg.id, userMsg.content, userMsg.mentions, userMsg.attachments);
    return { conversation: freshConv, messages: store.listMessages(id), assistantMessage: assistantMsg };
  });

  app.post('/api/chats/:id/messages', async (request, reply) => {
    const { id } = request.params as { id: string };
    const conv = store.getConversation(id);
    if (!conv) return reply.code(404).send({ error: 'Conversation not found' });

    const b = (request.body || {}) as {
      content?: string;
      attachments?: ChatAttachment[];
      mentions?: MentionRef[];
      nodeId?: string;
      agent?: AgentType;
      model?: string;
      cwd?: string;
    };
    const attachments = Array.isArray(b.attachments)
      ? b.attachments
          .filter((a) => a && typeof a.url === 'string' && a.url.startsWith('/api/uploads/'))
          .slice(0, 10)
      : [];
    const hasGenericFiles = attachments.some((a) => a.kind === 'file');
    const defaultAttPrompt =
      attachments.length > 0
        ? hasGenericFiles
          ? '请查看并分析附带的文件或图片。'
          : '请查看附带的图片并进行分析。'
        : '';
    const promptText = String(b.content || '').trim() || defaultAttPrompt;
    if (!promptText) return reply.code(400).send({ error: '消息内容不能为空' });

    const targetNodeId = b.nodeId ?? conv.nodeId;
    if (!store.getNode(targetNodeId)) {
      return reply.code(404).send({ error: `目标设备 ${targetNodeId} 不存在` });
    }

    const patch: {
      nodeId?: string;
      agent?: AgentType;
      model?: string;
      cwd?: string;
    } = {};
    if (b.nodeId !== undefined) patch.nodeId = b.nodeId;
    if (b.agent !== undefined) patch.agent = b.agent;
    if (b.model !== undefined) patch.model = b.model;
    if (b.cwd !== undefined) patch.cwd = b.cwd;

    const activeConv = Object.keys(patch).length > 0 ? store.updateConversation(id, patch)! : conv;

    if (activeConv.title === '新对话') {
      const autoTitle = promptText.replace(/\s+/g, ' ').slice(0, 26);
      const renamed = store.updateConversation(id, { title: autoTitle })!;
      hubEvents.broadcast('conversation.updated', renamed);
    }

    const mentions = parseMentions(promptText, b.mentions);
    const userMsg = store.createMessage({
      conversationId: id,
      role: 'user',
      content: promptText,
      attachments,
      mentions,
      status: 'done',
      nodeId: activeConv.nodeId,
      agent: activeConv.agent,
      model: activeConv.model,
    });
    hubEvents.broadcast('message.updated', userMsg);

    const assistantMsg = startAssistantTurn(activeConv, userMsg.id, promptText, mentions, attachments);
    return { userMessage: userMsg, assistantMessage: assistantMsg };
  });

  app.get('/api/approvals', async (request) => {
    const q = request.query as { conversationId?: string };
    return { approvals: approvalRegistry.list(q.conversationId) };
  });

  app.post('/api/approvals/:id/decide', async (request, reply) => {
    const { id } = request.params as { id: string };
    const b = (request.body || {}) as { decision?: ApprovalDecision; note?: string };
    const decision = b.decision;
    if (decision !== 'allow_once' && decision !== 'allow_always' && decision !== 'deny') {
      return reply.code(400).send({ error: 'Invalid decision (expected allow_once | allow_always | deny)' });
    }
    const existing = approvalRegistry.get(id);
    if (!existing) return reply.code(404).send({ error: 'Approval request not found' });
    const updated = approvalRegistry.decide(id, decision, b.note);
    if (decision === 'allow_always') {
      const conv = store.updateConversation(existing.conversationId, { permissionMode: 'auto' });
      if (conv) hubEvents.broadcast('conversation.updated', conv);
    }
    return { ok: true, approval: updated };
  });

  app.post('/api/chats/:id/delegations/reset-sessions', async (request, reply) => {
    const { id } = request.params as { id: string };
    const conv = store.getConversation(id);
    if (!conv) return reply.code(404).send({ error: 'Conversation not found' });
    const cleared = store.clearDelegationSessions(id);
    return { ok: true, cleared };
  });

  // Buffered auto-handoff queue: hands completed peer Agent results back to the Primary Agent once idle
  const pendingPrimaryHandoffs = new Map<string, DelegationRecord[]>();
  const primaryHandoffTimers = new Map<string, NodeJS.Timeout>();

  const dispatchPrimaryHandoffNow = (conversationId: string, batch: DelegationRecord[]) => {
    const freshConv = store.getConversation(conversationId);
    if (!freshConv || batch.length === 0) return null;
    if (!store.getNode(freshConv.nodeId)) return null;

    const blocks = batch.map((d, idx) => {
      const peerNode = store.getNode(d.toNodeId);
      const peerLabel = `${peerNode?.name || d.toNodeId} (${d.toNodeId}/${d.toAgent})`;
      const dur = d.durationMs != null ? `${(d.durationMs / 1000).toFixed(1)}s` : '';
      const heading = batch.length > 1 ? `### 协同结果 #${idx + 1} · ${peerLabel}${dur ? ` (${dur})` : ''}` : `### 来自 ${peerLabel} 的协同结果${dur ? ` (${dur})` : ''}`;
      return [
        heading,
        `**用户追加指令**：`,
        d.prompt.slice(0, 1500),
        '',
        `**远端 Agent 执行结果**：`,
        (d.resultText || '(已完成，无文本输出)').slice(0, 10_000),
      ].join('\n');
    });

    const handoffPrompt = [
      `[协同脉络回传 · 请主控 Agent 查看并核对以下远端协同结果]`,
      '',
      blocks.join('\n\n---\n\n'),
      '',
      '请根据上述远端 Agent 的实际输出核对结果（不要重复猜测或操作错误的服务），向用户简明汇报确认结果或继续下一步。',
    ].join('\n');

    const userMsg = store.createMessage({
      conversationId,
      role: 'user',
      content: handoffPrompt,
      attachments: [],
      mentions: [],
      status: 'done',
      nodeId: freshConv.nodeId,
      agent: freshConv.agent,
      model: freshConv.model,
    });
    hubEvents.broadcast('message.updated', userMsg);
    const assistantMsg = startAssistantTurn(freshConv, userMsg.id, handoffPrompt, [], []);
    return { userMessage: userMsg, assistantMessage: assistantMsg };
  };

  const schedulePrimaryHandoff = (conversationId: string, completed: DelegationRecord) => {
    const queue = pendingPrimaryHandoffs.get(conversationId) || [];
    if (!queue.some((x) => x.id === completed.id)) {
      queue.push(completed);
      pendingPrimaryHandoffs.set(conversationId, queue);
    }

    const tryFlush = () => {
      const curQueue = pendingPrimaryHandoffs.get(conversationId);
      if (!curQueue || curQueue.length === 0) return;

      const hasStreamingPrimary = store
        .listMessages(conversationId)
        .some((m) => m.status === 'streaming');
      const hasRunningPeer = store
        .listDelegationsByConversation(conversationId)
        .some((d) => d.status === 'running' && !d.prompt.startsWith('[SSH] '));

      if (hasStreamingPrimary || hasRunningPeer) {
        if (!primaryHandoffTimers.has(conversationId)) {
          const t = setTimeout(() => {
            primaryHandoffTimers.delete(conversationId);
            tryFlush();
          }, 1200);
          primaryHandoffTimers.set(conversationId, t);
        }
        return;
      }

      const toSend = curQueue.slice();
      pendingPrimaryHandoffs.delete(conversationId);
      const existingTimer = primaryHandoffTimers.get(conversationId);
      if (existingTimer) {
        clearTimeout(existingTimer);
        primaryHandoffTimers.delete(conversationId);
      }
      try {
        dispatchPrimaryHandoffNow(conversationId, toSend);
      } catch {
        // Non-fatal if conversation or node was deleted meanwhile
      }
    };

    // Short debounce lets a rapid 2nd queued follow-up start before deciding whether to wait or flush immediately
    const prevT = primaryHandoffTimers.get(conversationId);
    if (prevT) clearTimeout(prevT);
    const t = setTimeout(() => {
      primaryHandoffTimers.delete(conversationId);
      tryFlush();
    }, 350);
    primaryHandoffTimers.set(conversationId, t);
  };

  // Direct user follow-up to a remote peer Agent from the Collaboration Modal (reuses peer session + optional auto-handoff to Primary)
  app.post('/api/chats/:id/delegations/message', async (request, reply) => {
    const { id } = request.params as { id: string };
    const conv = store.getConversation(id);
    if (!conv) return reply.code(404).send({ error: 'Conversation not found' });

    const b = (request.body || {}) as {
      targetNodeId?: string;
      targetAgent?: AgentType;
      prompt?: string;
      cwd?: string;
      model?: string;
      newSession?: boolean;
      notifyPrimary?: boolean;
    };
    const prompt = String(b.prompt || '').trim();
    if (!prompt) return reply.code(400).send({ error: '消息内容不能为空' });

    const targetNodeId = String(b.targetNodeId || '').trim();
    const targetNode = store.getNode(targetNodeId);
    if (!targetNode) return reply.code(404).send({ error: `目标设备 ${targetNodeId} 不存在` });

    const allowedAgents: AgentType[] = ['agy', 'claude', 'codex', 'penguin'];
    const targetAgent: AgentType =
      b.targetAgent && allowedAgents.includes(b.targetAgent)
        ? b.targetAgent
        : ((targetNode.agents[0] as AgentType) || 'agy');
    const notifyPrimary = b.notifyPrimary !== false;

    // Anchor to the latest assistant message (or latest message) in this conversation so main chat card stays synced
    const msgs = store.listMessages(id);
    let parentMsgId = '';
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i].role === 'assistant') {
        parentMsgId = msgs[i].id;
        break;
      }
    }
    if (!parentMsgId && msgs.length > 0) parentMsgId = msgs[msgs.length - 1].id;

    // Inherit last known cwd for this peer in the same conversation if not explicitly specified
    let inheritedCwd = (b.cwd || '').trim();
    if (!inheritedCwd) {
      const prior = store
        .listDelegationsByConversation(id)
        .filter((d) => d.toNodeId === targetNode.id && d.toAgent === targetAgent && !d.prompt.startsWith('[SSH] '));
      inheritedCwd = prior[prior.length - 1]?.cwd || '~';
    }

    const { delegation, completion } = startPeerDelegation({
      store,
      pools,
      conversationId: id,
      parentMessageId: parentMsgId,
      fromNodeId: '__user__',
      fromAgent: conv.agent,
      targetNode,
      targetAgent,
      prompt,
      cwd: inheritedCwd,
      model: (b.model || '').trim() || undefined,
      newSession: Boolean(b.newSession),
      depth: 1,
    });

    if (notifyPrimary) {
      void completion.then((finished) => {
        if (!finished.error && finished.resultText.trim()) {
          schedulePrimaryHandoff(id, finished.delegation);
        }
      });
    } else {
      void completion;
    }

    return { ok: true, delegation };
  });

  // Manually hand off any completed peer Agent reply back to the Primary Agent in the main chat
  app.post('/api/chats/:id/delegations/:delId/handoff', async (request, reply) => {
    const { id, delId } = request.params as { id: string; delId: string };
    const conv = store.getConversation(id);
    if (!conv) return reply.code(404).send({ error: 'Conversation not found' });
    const del = store.getDelegation(delId);
    if (!del || del.conversationId !== id) {
      return reply.code(404).send({ error: '协同记录不存在' });
    }
    if (del.status === 'running') {
      return reply.code(400).send({ error: '该协同任务仍在执行中，完成后再回传' });
    }
    if (!del.resultText.trim()) {
      return reply.code(400).send({ error: '该协同记录没有可回传的文本结果' });
    }

    const hasStreamingPrimary = store.listMessages(id).some((m) => m.status === 'streaming');
    if (hasStreamingPrimary) {
      schedulePrimaryHandoff(id, del);
      return { ok: true, queued: true };
    }
    const dispatched = dispatchPrimaryHandoffNow(id, [del]);
    if (!dispatched) return reply.code(400).send({ error: '无法启动主控 Agent 回传' });
    return { ok: true, queued: false, ...dispatched };
  });

  // ---------- Central Hub Skill Library & Per-Project AGENTS.md / Skills ----------
  app.get('/api/skills', async () => {
    return { skills: listHubSkills(store) };
  });

  app.get('/api/skills/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    try {
      const skill = getHubSkill(store, id);
      if (!skill) return reply.code(404).send({ error: 'Skill not found' });
      return { skill };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/skills', async (request, reply) => {
    const schema = z.object({
      id: z.string().min(1).max(64),
      name: z.string().max(120).optional(),
      description: z.string().max(300).optional(),
      content: z.string().max(400_000),
      defaultEnabled: z.boolean().optional(),
    });
    const parsed = schema.safeParse(request.body || {});
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message || '参数无效' });
    }
    try {
      const skill = upsertHubSkill(store, {
        ...parsed.data,
        source: 'manual',
      });
      return { skill };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.patch('/api/skills/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    const schema = z.object({
      name: z.string().max(120).optional(),
      description: z.string().max(300).optional(),
      content: z.string().max(400_000).optional(),
      defaultEnabled: z.boolean().optional(),
    });
    const parsed = schema.safeParse(request.body || {});
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message || '参数无效' });
    }
    try {
      const skill = patchHubSkill(store, id, parsed.data);
      if (!skill) return reply.code(404).send({ error: 'Skill not found' });
      return { skill };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.delete('/api/skills/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    try {
      const ok = deleteHubSkill(store, id);
      if (!ok) return reply.code(404).send({ error: 'Skill not found' });
      return { ok: true };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/skills/import-github', async (request, reply) => {
    const b = (request.body || {}) as { url?: string };
    const url = String(b.url || '').trim();
    if (!url) return reply.code(400).send({ error: '请输入 GitHub 仓库地址' });
    try {
      const imported = await importSkillsFromGitHub(store, url);
      return { imported };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/nodes/:id/skills/discover', async (request, reply) => {
    const { id } = request.params as { id: string };
    const node = store.getNode(id);
    if (!node) return reply.code(404).send({ error: 'Node not found' });
    try {
      const skills = await scanRemoteNodeSkills(node, pools.get(node));
      return { skills };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/skills/import-node', async (request, reply) => {
    const b = (request.body || {}) as { nodeId?: string; remoteDir?: string; id?: string };
    const node = store.getNode(String(b.nodeId || ''));
    if (!node) return reply.code(404).send({ error: '目标设备不存在' });
    const remoteDir = String(b.remoteDir || '').trim();
    if (!remoteDir) return reply.code(400).send({ error: 'remoteDir 不能为空' });
    try {
      const skill = await importSkillFromRemoteNode(store, node, pools.get(node), remoteDir, b.id);
      return { skill };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/skills/:id/sync', async (request, reply) => {
    const { id } = request.params as { id: string };
    const skill = getHubSkill(store, id);
    if (!skill) return reply.code(404).send({ error: 'Skill not found' });
    const b = (request.body || {}) as { nodeIds?: string[]; force?: boolean };
    const allNodes = store.listNodes();
    const targets =
      Array.isArray(b.nodeIds) && b.nodeIds.length > 0
        ? allNodes.filter((n) => b.nodeIds!.includes(n.id))
        : allNodes.filter((n) => n.status === 'online');

    const results = await Promise.all(
      targets.map(async (node) => {
        try {
          await syncSkillsToRemoteNode(store, node, pools.get(node), [skill.id], Boolean(b.force));
          return { nodeId: node.id, nodeName: node.name, ok: true };
        } catch (err) {
          return {
            nodeId: node.id,
            nodeName: node.name,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          };
        }
      }),
    );
    return { results };
  });

  app.get('/api/projects/config', async (request, reply) => {
    const q = request.query as { nodeId?: string; cwd?: string };
    const node = store.getNode(String(q.nodeId || ''));
    if (!node) return reply.code(404).send({ error: '目标设备不存在' });
    const cwd = String(q.cwd || '~').trim() || '~';
    try {
      const cfg = await readProjectConfig(store, node, pools.get(node), cwd);
      const skills = listHubSkills(store);
      return { config: cfg, skills };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.put('/api/projects/agents-md', async (request, reply) => {
    const schema = z.object({
      nodeId: z.string().min(1),
      cwd: z.string().default('~'),
      content: z.string().max(400_000),
      filename: z.enum(['AGENTS.md', 'AGENT.md']).optional(),
      syncClaudeMd: z.boolean().optional(),
    });
    const parsed = schema.safeParse(request.body || {});
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message || '参数无效' });
    }
    const node = store.getNode(parsed.data.nodeId);
    if (!node) return reply.code(404).send({ error: '目标设备不存在' });
    try {
      const cfg = await writeProjectAgentsMd(
        store,
        node,
        pools.get(node),
        parsed.data.cwd,
        parsed.data.content,
        { filename: parsed.data.filename, syncClaudeMd: parsed.data.syncClaudeMd },
      );
      return { config: cfg };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.put('/api/projects/skills', async (request, reply) => {
    const schema = z.object({
      nodeId: z.string().min(1),
      cwd: z.string().default('~'),
      enabledSkills: z.array(z.string()),
      disabledSkills: z.array(z.string()),
      syncNow: z.boolean().optional(),
    });
    const parsed = schema.safeParse(request.body || {});
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message || '参数无效' });
    }
    const node = store.getNode(parsed.data.nodeId);
    if (!node) return reply.code(404).send({ error: '目标设备不存在' });

    store.setProjectSkillConfig(
      node.id,
      parsed.data.cwd,
      parsed.data.enabledSkills,
      parsed.data.disabledSkills,
    );

    const effective = resolveEffectiveProjectSkills(store, node.id, parsed.data.cwd);
    if (parsed.data.syncNow && effective.length > 0) {
      await syncSkillsToRemoteNode(
        store,
        node,
        pools.get(node),
        effective.map((s) => s.id),
      ).catch(() => {});
    }

    const cfg = await readProjectConfig(store, node, pools.get(node), parsed.data.cwd);
    return { config: cfg };
  });

  app.get('/api/delegations', async (request) => {
    const q = request.query as { limit?: string };
    return { delegations: store.listDelegations(Number(q.limit) || 60) };
  });

  app.post('/api/delegations/:id/stop', async (request, reply) => {
    const { id } = request.params as { id: string };
    runRegistry.abortDelegation(id);
    const existing = store.getDelegation(id);
    if (!existing) return reply.code(404).send({ error: 'Delegation not found' });
    const stoppedSteps = existing.steps.map((st) => (st.status === 'running' ? { ...st, status: 'error' as const } : st));
    const updated = store.updateDelegation(id, {
      status: 'error',
      steps: stoppedSteps,
      error: '已手动停止该跨机任务',
      finishedAt: Date.now(),
      durationMs: Date.now() - existing.startedAt,
    });
    if (!updated) return reply.code(404).send({ error: 'Delegation not found' });
    hubEvents.broadcast('delegation.updated', updated);
    return { ok: true, delegation: updated };
  });
}
