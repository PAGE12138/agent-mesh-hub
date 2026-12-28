import { createDelegationEncoder, createMessageEncoder, type ChatMessageRecord } from '@agenthub/shared';
import type { FastifyInstance } from 'fastify';
import type { ServerResponse } from 'node:http';
import type { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { capacitySnapshot } from '../chat/node-scheduler.js';
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, lstatSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { AgentType, AgyQuotaGroup, AgyQuotaReport, ChatAttachment, DelegationRecord, MentionRef, ModelOption, PermissionMode, RemoteDirEntry, SchedulingRequirements, SlashCommandOption } from '@agenthub/shared';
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
  applyClaudeOneM,
  fetchRemoteAgentConfigModels,
  readRemoteAgentConfig,
} from '../ssh/agent-config.js';
import { listHubSkills } from '../skills/hub-skills.js';
import { registerProfileRoutes } from './profiles-routes.js';
import { registerWorkspaceNoteRoutes } from './workspace-notes.js';
import { registerSkillRoutes } from './skills-routes.js';
import { registerTerminalRoutes } from './terminals-routes.js';
import { registerGitRoutes } from './git-routes.js';
import { registerDeployRoutes } from './deploy-routes.js';
import { registerProxyRoutes } from './proxy-routes.js';
import { estimateTokens, runHeadlessAgent } from '../chat/agent-runner.js';
import { startPeerDelegation } from '../chat/delegation-runner.js';
import { TaskGraphRunner, TaskGraphValidationError, validateTaskGraph, type TaskGraphNodeInput } from '../chat/task-graph.js';
import { rankCapabilityCandidates, selectCapabilityCandidate } from '../chat/capability-scheduler.js';
import { runRegistry } from '../chat/run-registry.js';
import { approvalRegistry, type ApprovalDecision } from '../chat/approval-registry.js';
import { config } from '../config.js';
import { cleanupDetachedUploads } from '../upload-cleanup.js';
import { registerStudyRoutes, startStudyTurn, studyWorkspace, workspaceRunning } from '../learning/chat.js';
import { actionText, studyInput } from '../learning/activities.js';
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
  maxConcurrency: z.number().int().min(1).max(32).nullable().optional(),
  lowMemoryMode: z.boolean().optional(),
  isolated: z.boolean().optional(),
  capabilities: z.object({
    os: z.string().trim().min(1).max(30).optional(),
    gpu: z.boolean().optional(),
    allowedCwds: z.array(z.string().trim().min(1).max(500)).max(32).optional(),
  }).optional(),
});

const taskGraphConditionSchema = z.object({
  taskId: z.string().trim().min(1).max(64),
  status: z.enum(['done', 'error', 'skipped', 'blocked']),
});
const taskGraphNodeSchema = z.object({
  id: z.string().trim().min(1).max(64),
  title: z.string().trim().max(120).optional(),
  prompt: z.string().trim().min(1).max(20_000),
  targetNodeId: z.string().trim().min(1).max(160),
  targetAgent: z.enum(['agy', 'claude', 'codex', 'penguin']).optional(),
  cwd: z.string().trim().max(1000).optional(),
  model: z.string().trim().max(200).optional(),
  dependsOn: z.array(z.string().trim().min(1).max(64)).max(64).optional(),
  condition: taskGraphConditionSchema.nullable().optional(),
});
const taskGraphCreateSchema = z.object({
  title: z.string().trim().min(1).max(160),
  parentMessageId: z.string().trim().max(160).optional(),
  autoStart: z.boolean().optional(),
  nodes: z.array(taskGraphNodeSchema).min(1).max(64),
});



export function registerApiRoutes(
  app: FastifyInstance,
  store: HubStore,
  pools: SshPoolManager,
  sseResponses?: Set<ServerResponse>,
  terminals?: TerminalManager,
) {
  const taskGraphRunner = new TaskGraphRunner(store, pools);
  const MAX_SLASH_CACHE_ENTRIES = 200;
  const MAX_QUOTA_CACHE_ENTRIES = 100;
  const slashCommandsCache = new Map<string, { commands: SlashCommandOption[]; updatedAt: number }>();
  const agyQuotaCache = new Map<string, AgyQuotaReport>();
  const setBoundedCache = <V>(map: Map<string, V>, key: string, value: V, maxEntries: number) => {
    if (map.has(key)) map.delete(key);
    map.set(key, value);
    while (map.size > maxEntries) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  };

  app.addContentTypeParser(
    'application/octet-stream',
    { bodyLimit: 52 * 1024 * 1024 },
    (_req, payload, done) => {
      done(null, payload);
    },
  );

  const pendingPrimaryHandoffs = new Map<string, {
    results: Map<string, DelegationRecord>;
    timer?: NodeJS.Timeout;
  }>();
  const handoffGuards = new Map<string, Set<AbortController>>();
  const primaryRuns = new Map<string, AbortController>();
  const sessionWriters = new Map<string, AbortController>();

  const clearPendingHandoffs = (id: string) => {
    clearTimeout(pendingPrimaryHandoffs.get(id)?.timer);
    pendingPrimaryHandoffs.delete(id);
  };

  const cancelPrimaryHandoffs = (id: string) => {
    clearPendingHandoffs(id);
    handoffGuards.get(id)?.forEach((ctrl) => ctrl.abort());
    handoffGuards.delete(id);
  };

  app.addHook('onClose', async () => {
    taskGraphRunner.stopAll();
    for (const id of pendingPrimaryHandoffs.keys()) clearPendingHandoffs(id);
    for (const id of handoffGuards.keys()) cancelPrimaryHandoffs(id);
  });

  const stopConversationRuns = (id: string, reason = '已手动停止运行') => {
    sessionWriters.delete(id);
    cancelPrimaryHandoffs(id);
    approvalRegistry.denyAllForConversation(id, reason);
    runRegistry.abortAll(id);
    const { messages, delegations } = store.abortConversationRunningState(id);
    for (const m of messages) hubEvents.broadcast('message.updated', m);
    for (const d of delegations) hubEvents.broadcast('delegation.updated', d);
    return { messages, delegations };
  };


  registerTerminalRoutes(app, terminals);
  registerProfileRoutes(app, store, pools);
  registerSkillRoutes(app, store, pools);
  registerGitRoutes(app, store, pools);
  registerDeployRoutes(app, store);
  registerProxyRoutes(app);
  registerStudyRoutes(app, store);
  registerWorkspaceNoteRoutes(app, store);

  app.get('/api/health', async () => ({
    ok: true,
    publicUrl: config.publicUrl,
    port: config.port,
    isPreviewInstance: config.isPreviewInstance,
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
    const query = request.query as { delta?: string; delegationDelta?: string };
    const encode = query.delta === '1' ? createMessageEncoder() : null;
    const encodeDelegation = query.delegationDelta === '1' ? createDelegationEncoder() : null;
    const safeWrite = (chunk: string) => {
      if (reply.raw.destroyed || reply.raw.writableEnded) return;
      try {
        // Reconnecting clients reload the current snapshot. Never drop a delta
        // while continuing to send frames based on it.
        if (reply.raw.writableLength > 2 * 1024 * 1024) reply.raw.destroy();
        else reply.raw.write(chunk);
      } catch { reply.raw.destroy(); }
    };
    safeWrite(`data: ${JSON.stringify({ type: 'connected', payload: capacitySnapshot(store), ts: Date.now() })}\n\n`);

    const onEvent = (ev: HubBroadcastEvent) => {
      let payload = ev.payload;
      if (encode && ev.type === 'message.updated') payload = encode(payload as ChatMessageRecord);
      if (encodeDelegation && ev.type === 'delegation.updated') payload = encodeDelegation(payload as DelegationRecord);
      safeWrite(`data: ${JSON.stringify({ ...ev, payload })}\n\n`);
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

  // Capability-aware planning is deliberately read-only. It uses the last
  // persisted probe/model cache and never opens SSH merely to rank a node.
  app.get('/api/scheduler/candidates', async (request, reply) => {
    const q = request.query as {
      agent?: string;
      model?: string;
      cwd?: string;
      requiredTags?: string;
      excludedTags?: string;
      nodeIds?: string;
      minFreeMemMb?: string;
      minCpuCores?: string;
      requireGpu?: string;
    };
    const allowedAgents: AgentType[] = ['agy', 'claude', 'codex', 'penguin'];
    const agent = (q.agent || 'agy').trim() as AgentType;
    if (!allowedAgents.includes(agent)) return reply.code(400).send({ error: '无效 Agent 类型' });
    const numberQuery = (value: string | undefined, name: string) => {
      if (value === undefined || value === '') return undefined;
      const parsed = Number(value);
      if (!Number.isFinite(parsed) || parsed < 0) throw new Error(`${name} 参数无效`);
      return parsed;
    };
    try {
      const requirements: SchedulingRequirements = {
        agent,
        model: String(q.model || '').trim() || undefined,
        cwd: String(q.cwd || '').trim() || undefined,
        requiredTags: String(q.requiredTags || '').split(',').map((x) => x.trim()).filter(Boolean),
        excludedTags: String(q.excludedTags || '').split(',').map((x) => x.trim()).filter(Boolean),
        nodeIds: String(q.nodeIds || '').split(',').map((x) => x.trim()).filter(Boolean),
        minFreeMemMb: numberQuery(q.minFreeMemMb, 'minFreeMemMb'),
        minCpuCores: numberQuery(q.minCpuCores, 'minCpuCores'),
        requireGpu: q.requireGpu === '1' || q.requireGpu === 'true',
      };
      const candidates = rankCapabilityCandidates(store, requirements);
      const selected = candidates.find((candidate) => candidate.eligible) || null;
      return {
        requirements,
        selected: selected ? { ...selected, node: undefined } : null,
        candidates: candidates.map(({ node: _node, ...candidate }) => candidate),
      };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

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
        cpuCores: info.cores,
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
    const forceRefresh = q.refresh === '1';
    const node = store.getNode(id);
    if (!node) return reply.code(404).send({ error: 'Node not found' });

    // Return persistent cached models immediately unless user explicitly clicked Refresh
    if (!forceRefresh) {
      const cached = store.getCachedModels(id, agent);
      if (cached) {
        return { models: cached.models, live: cached.live, cached: true, updatedAt: cached.updatedAt };
      }
      return { models: Object.hasOwn(PRESET_MODELS, agent) ? PRESET_MODELS[agent] : [], live: false, cached: false };
    }

    const saveAndReturn = (models: ModelOption[], live: boolean) => {
      if (models.length > 0 && live) {
        store.setCachedModels(id, agent, models, true);
      }
      return { models, live, cached: false, updatedAt: Date.now() };
    };

    // Unified claude & codex model discovery (POSIX & Windows) via agent-config.ts
    if (agent === 'claude' || agent === 'codex') {
      try {
        const conn = pools.get(node);
        const cfg = await readRemoteAgentConfig(node, agent, conn);
        const seen = new Set<string>();
        const list: ModelOption[] = [];
        const add = (mid: string, label?: string) => {
          const clean = mid.trim();
          if (!clean || seen.has(clean)) return;
          seen.add(clean);
          list.push({ id: clean, label: label || clean });
        };

        if (agent === 'claude') {
          if (cfg.model) {
            const eff = applyClaudeOneM(cfg.model, cfg.oneM);
            add(eff, `${eff} (当前默认)`);
          }
          if (cfg.claudeModels?.sonnet) add(cfg.claudeModels.sonnet, `${cfg.claudeModels.sonnet} (Sonnet 默认)`);
          if (cfg.claudeModels?.opus) add(cfg.claudeModels.opus, `${cfg.claudeModels.opus} (Opus 默认)`);
          if (cfg.claudeModels?.haiku) add(cfg.claudeModels.haiku, `${cfg.claudeModels.haiku} (Haiku 默认)`);
        } else if (cfg.model) {
          add(cfg.model, `${cfg.model} (当前配置)`);
        }

        if (cfg.baseUrl) {
          try {
            const fetched = await fetchRemoteAgentConfigModels(
              node,
              { agent, baseUrl: cfg.baseUrl, provider: cfg.provider },
              conn,
            );
            for (const m of fetched.models) add(m.id, m.label);
          } catch {
            // Keep configured models even if remote /models endpoint is temporarily unreachable
          }
        }

        if (list.length > 0) return saveAndReturn(list, true);
      } catch {
        // Fallback to presets
      }
      return { models: Object.hasOwn(PRESET_MODELS, agent) ? PRESET_MODELS[agent] : [], live: false, cached: false };
    }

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

  app.delete('/api/nodes/:id', async (request) => {
    const { id } = request.params as { id: string };
    approvalRegistry.denyAllForNode(id, '节点已删除');
    for (const convId of store.listConversationIdsByNode(id)) {
      stopConversationRuns(convId, '节点已删除');
    }
    for (const peerId of store.runningDelegationsOnNode(id)) runRegistry.abortDelegation(peerId);
    for (const k of slashCommandsCache.keys()) {
      if (k.startsWith(`${id}:`)) slashCommandsCache.delete(k);
    }
    agyQuotaCache.delete(id);
    store.deleteModelCacheForNode(id);
    terminals?.closeForNode(id);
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
    const cmd = `TARGET=${targetExpr}; [ -d "$TARGET" ] || TARGET="$HOME"; REAL=$(cd "$TARGET" 2>/dev/null && pwd || echo "$HOME"); printf 'CUR:%s\\n' "$REAL"; ls -1ApL "$REAL" 2>/dev/null | grep '/$' | grep -v '^\\.' | head -n 120 || true`;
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
  function uploadExists(url: unknown): url is string {
    if (typeof url !== 'string' || url.length > 255 || !/^\/api\/uploads\/[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+$/.test(url)) return false;
    const st = lstatSync(path.join(uploadsDir, path.basename(url)), { throwIfNoEntry: false });
    return !!st?.isFile() && st.size > 0 && st.size <= MAX_GENERIC_UPLOAD_BYTES;
  }
  function attachmentError(attachments: ChatAttachment[] = []) {
    if (!Array.isArray(attachments)) return '附件列表无效';
    if (attachments.length > 10) return '单条消息最多附带 10 个附件';
    if (attachments.some(a => !uploadExists(a?.url))) return '附件已失效，请重新上传';
    return null;
  }
  app.post('/api/uploads/renew', async (request, reply) => {
    const urls = (request.body as { urls?: unknown } | null)?.urls;
    if (!Array.isArray(urls) || urls.length > 128) return reply.code(400).send({ error: 'Invalid upload list' });
    const existing = [...new Set(urls)].filter(uploadExists);
    if (existing.length) store.renewUploadLeases(existing);
    return { renewed: existing.length };
  });

  const cleanupDetachedUploadUrls = (urls: Set<string>) =>
    cleanupDetachedUploads(store, uploadsDir, urls, error => app.log.warn({ error }, 'Detached upload cleanup failed'));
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
    const st = lstatSync(fullPath, { throwIfNoEntry: false });
    if (!st?.isFile()) {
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
      setBoundedCache(agyQuotaCache, id, report, MAX_QUOTA_CACHE_ENTRIES);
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
    setBoundedCache(slashCommandsCache, cacheKey, { commands, updatedAt }, MAX_SLASH_CACHE_ENTRIES);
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
      asCopy?: boolean;
    };
    const agent = (b.agent || node.agents[0] || 'agy') as AgentType;
    try {
      // Fetch a fresh snapshot. The preview may be stale, incomplete or filtered.
      const { session, messages } = await readRemoteAgentSession(node, agent, sessionId, pools.get(node), b.sourcePath);
      const imported = store.importRemoteSession({
        nodeId: node.id, agent, remoteSessionId: sessionId,
        title: b.title?.trim() || session.title,
        cwd: session.cwd && session.cwd !== '~' ? session.cwd : b.cwd || '~',
        model: session.model || b.model,
        messages,
        asCopy: b.asCopy === true,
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
    const b = (request.body || {}) as { name?: string; nodeId?: string; path?: string; defaultAgent?: AgentType; learning?: boolean };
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
    let ws = store.createWorkspace({ name: cleanName, nodeId, path: rawPath, defaultAgent });
    if (b.learning === true) ws = store.setLearning(ws.id, true);
    return { workspace: ws };
  });

  app.delete('/api/workspaces/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    if (store.getWorkspace(id)?.learning && workspaceRunning(store, id)) {
      return reply.code(409).send({ error: '请先等待学习任务结束' });
    }
    const { deleteNotes } = request.query as { deleteNotes?: string };
    const { remainingNotes } = store.deleteWorkspace(id, deleteNotes === '1');
    if (remainingNotes) {
      return reply.code(409).send({ error: '移除工作区将同时删除笔记', remainingNotes });
    }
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
      pinned?: boolean;
      reasoningEffort?: string;
    };
    const ws = b.workspaceId ? store.getWorkspace(b.workspaceId) : null;
    const nodes = store.listNodes();
    const nodeId = b.nodeId || ws?.nodeId || nodes[0]?.id;
    if (!nodeId) return reply.code(400).send({ error: '请先连接至少一台 EasyTier 设备' });
    const node = store.getNode(nodeId);
    const defaultAgent = b.agent || ws?.defaultAgent || (node?.agents[0] as AgentType) || 'agy';
    const cwd = b.cwd || (ws?.nodeId === nodeId ? ws.path : '~');
    const conv = store.createConversation({
      title: b.title || '新对话',
      workspaceId: ws?.id ?? b.workspaceId ?? null,
      nodeId,
      agent: defaultAgent,
      model: b.model || '',
      cwd,
      permissionMode: b.permissionMode,
      pinned: b.pinned,
      reasoningEffort: b.reasoningEffort,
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
      pinned?: boolean;
      reasoningEffort?: string;
      clearSession?: boolean;
    };
    const before = store.getConversation(id);
    const changingStudy = before && (studyWorkspace(store, before) ||
      (b.workspaceId && store.getWorkspace(b.workspaceId)?.learning));
    if (changingStudy && (b.workspaceId !== undefined || b.nodeId !== undefined || b.cwd !== undefined)
        && (store.hasStreamingMessage(id) || store.hasRunningPeer(id))) {
      return reply.code(409).send({ error: '请先等待当前任务结束' });
    }
    const updated = store.updateConversation(id, {
      ...(b.title !== undefined ? { title: b.title } : {}),
      ...(b.workspaceId !== undefined ? { workspaceId: b.workspaceId } : {}),
      ...(b.nodeId !== undefined ? { nodeId: b.nodeId } : {}),
      ...(b.agent !== undefined ? { agent: b.agent } : {}),
      ...(b.model !== undefined ? { model: b.model } : {}),
      ...(b.cwd !== undefined ? { cwd: b.cwd } : {}),
      ...(b.permissionMode !== undefined ? { permissionMode: b.permissionMode } : {}),
      ...(b.pinned !== undefined ? { pinned: b.pinned } : {}),
      ...(b.reasoningEffort !== undefined ? { reasoningEffort: b.reasoningEffort } : {}),
      ...(b.clearSession ? { remoteSessionId: null } : {}),
    });
    if (!updated) return reply.code(404).send({ error: 'Conversation not found' });
    if (b.clearSession || before?.agent !== updated.agent || before.nodeId !== updated.nodeId ||
        before.cwd !== updated.cwd || before.model !== updated.model) sessionWriters.delete(id);
    if (b.clearSession) {
      store.clearDelegationSessions(id);
    }
    hubEvents.broadcast('conversation.updated', updated);
    return { conversation: updated };
  });

  app.delete('/api/chats/:id', async (request) => {
    const { id } = request.params as { id: string };
    const candidateUrls = store.listConversationUploadUrls(id);
    stopConversationRuns(id, '对话已删除');
    store.deleteConversation(id);
    await cleanupDetachedUploadUrls(candidateUrls);
    return { ok: true, id };
  });

  app.get('/api/chats/:id/messages', async (request, reply) => {
    const { id } = request.params as { id: string };
    const conv = store.getConversation(id);
    if (!conv) return reply.code(404).send({ error: 'Conversation not found' });
    const q = request.query as { limit?: string; before?: string; index?: string };
    if (q.limit !== undefined) {
      const limit = Number(q.limit);
      if (!Number.isInteger(limit) || limit < 1 || limit > 300) {
        return reply.code(400).send({ error: 'limit must be an integer between 1 and 300' });
      }
      const page = store.listMessagesPage(id, limit, String(q.before || '').trim() || undefined);
      if (q.index === '1' && !q.before) {
        return { conversation: conv, ...page, delegationIndex: store.listDelegationIndex(id),
          nativeChildIndex: page.nextBefore ? store.listEarlierNativeChildren(id, page.nextBefore) : [],
          earlierPages: page.nextBefore ? store.listEarlierPages(id, limit, page.nextBefore) : undefined };
      }
      return { conversation: conv, ...page };
    }
    return { conversation: conv, messages: store.listMessages(id), hasMore: false, nextBefore: null };
  });

  app.post('/api/chats/:id/abort', async (request) => {
    const { id } = request.params as { id: string };
    // A queued cancel targets exactly the message the user saw. A delayed
    // request must not stop a newer turn or unrelated delegations.
    const messageId = (request.body as { messageId?: string } | undefined)?.messageId;
    if (messageId !== undefined) {
      const ctrl = primaryRuns.get(messageId);
      const current = ctrl && store.getMessage(messageId);
      if (!ctrl || !current || current.conversationId !== id || current.status !== 'streaming') {
        return { ok: true, stoppedMessages: 0, stoppedDelegations: 0 };
      }
      const queued = capacitySnapshot(store).some(lane => lane.queued.some(task =>
        !task.delegationId && task.messageId === messageId));
      ctrl.abort();
      if (sessionWriters.get(id) === ctrl) sessionWriters.delete(id);
      const stopped = store.updateMessage(messageId, {
        status: 'error', error: queued ? '已取消排队' : '已手动停止运行',
        steps: queued ? [] : current.steps.map(st => st.status === 'running' ? { ...st, status: 'error' } : st),
        durationMs: Date.now() - current.createdAt,
      });
      if (stopped) hubEvents.broadcast('message.updated', stopped);
      return { ok: true, stoppedMessages: 1, stoppedDelegations: 0, message: stopped };
    }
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
    const study = studyWorkspace(store, activeConv);
    // Remote learning workspaces use the selected node/agent like a normal
    // chat. Only the Hub-local study workspace has the local exercise engine.
    if (study) return startStudyTurn(store, activeConv, study, promptText);
    const node = store.getNode(activeConv.nodeId);
    if (!node) throw new Error(`目标设备 ${activeConv.nodeId} 不存在`);

    const isCompactCmd = /^\/compact(?:\s|$)/i.test(promptText.trim());
    const cachedCmds = slashCommandsCache.get(`${activeConv.nodeId}:${activeConv.agent}:${activeConv.cwd}`)?.commands;
    const expandedPrompt = expandSlashCommandPrompt(activeConv.agent, promptText, cachedCmds);
    const learningMode = activeConv.workspaceId
      ? Boolean(store.getWorkspace(activeConv.workspaceId)?.learning)
      : false;
    const learningPrompt = learningMode
      ? [
          '[Ovis 学习模式]',
          '你是当前学习者选择的 Agent 老师。先理解学习目标和当前问题，再用清晰的小步讲解，必要时通过提问检查理解。',
          '当前工作目录就是学习项目目录。可以按用户要求阅读、创建和修改其中的文件，也可以运行代码验证结果。涉及修改时先说明将改什么并直接完成，最后总结文件和验证结果。',
          '给学习者布置 Python 编程题时，在回复首行单独写【Python 练习】，然后给出题意和样例。讲解、提示和批改时不要加该标记。',
          '用户可以要求写代码、调试代码、解释概念、做题或批改答案。需要练习时先给题目和思路提示，用户明确要求完整实现时再提供完整代码。',
        ].join('\n') + '\n\n'
      : '';
    const promptForAgent = learningPrompt + expandedPrompt;

    const buildReplayedPrompt = (): string => {
      const prior = store.listRecentMessagesForReplay(activeConv.id, userMessageId, 60);
      if (prior.length === 0) return promptForAgent;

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
            `\nCurrent User Request:\n${promptForAgent}`,
          ]
            .filter(Boolean)
            .join('\n');
        }
      }

      const recent = prior.slice(-14);
      const transcript = recent
        .map((m) => `[${m.role === 'user' ? 'User' : `Assistant (${m.agent})`}]: ${m.content.slice(0, 1800)}`)
        .join('\n\n');
      return `<prior_conversation_history>\n${transcript}\n</prior_conversation_history>\n\nCurrent User Request:\n${promptForAgent}`;
    };

    // If remoteSessionId is null (e.g. after rollback / branch / edit-rerun / node switch),
    // replay prior conversation turns concisely so the agent has complete memory!
    const effectivePrompt = activeConv.remoteSessionId ? promptForAgent : buildReplayedPrompt();

    // Ordinary sends must not cancel independent peer work or pending handoffs.

    const assistantMsg = store.createMessage({
      conversationId: activeConv.id,
      role: 'assistant',
      content: '',
      steps: [
        {
          id: 'init',
          kind: 'info',
          title: `等待设备 ${node.name} (${activeConv.agent}${activeConv.model ? ` · ${activeConv.model}` : ''})`,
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
    primaryRuns.set(assistantMsg.id, abortCtrl);
    sessionWriters.set(activeConv.id, abortCtrl);
    const ownsSession = () => !abortCtrl.signal.aborted && sessionWriters.get(activeConv.id) === abortCtrl;
    runRegistry.register(activeConv.id, abortCtrl);

    void (async () => {
      try {
        let compactHandled = false;
        let liveMsg = assistantMsg;
        let lastUsageJson = '';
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
            reasoningEffort: activeConv.reasoningEffort || undefined,
            remoteSessionId: remoteSid,
            isCompactCmd,
            depth: 0,
            signal: abortCtrl.signal,
            callbacks: {
              onSessionId: (sid) => {
                if (compactHandled || !ownsSession()) return;
                const updatedConv = store.updateConversation(activeConv.id, { remoteSessionId: sid });
                if (updatedConv) hubEvents.broadcast('conversation.updated', updatedConv);
              },
              onCompactComplete: () => {
                if (!ownsSession()) return;
                compactHandled = true;
                const compactedConv = store.updateConversation(activeConv.id, { remoteSessionId: null });
                if (compactedConv) hubEvents.broadcast('conversation.updated', compactedConv);
              },
              onUpdate: ({ content, steps, stepsChanged, usage, done, durationMs }) => {
                if (abortCtrl.signal.aborted) return;
                const nextStatus = done ? 'done' : 'streaming';
                const patch: Parameters<HubStore['updateMessage']>[1] = {};
                if (content !== liveMsg.content) patch.content = content;
                if (stepsChanged !== false) patch.steps = steps;
                if (usage !== undefined) {
                  const uJson = usage ? JSON.stringify(usage) : '';
                  if (uJson !== lastUsageJson) {
                    lastUsageJson = uJson;
                    patch.usage = usage;
                  }
                }
                if (nextStatus !== liveMsg.status) patch.status = nextStatus;
                if (durationMs !== undefined && durationMs !== liveMsg.durationMs) patch.durationMs = durationMs;
                if (Object.keys(patch).length === 0) return;
                const updated = store.updateMessageLive(liveMsg, patch, { persistThrottleMs: 1500 });
                if (updated) {
                  liveMsg = updated;
                  hubEvents.broadcast('message.updated', updated);
                }
              },
            },
          });

        let result = await invokeRun(effectivePrompt, activeConv.remoteSessionId);

        // A writer may still be flushing after Stop. Never kill another
        // conversation or an external CLI by matching a session ID in argv.
        const isWriterLockConflict =
          !abortCtrl.signal.aborted &&
          activeConv.agent === 'codex' &&
          Boolean(activeConv.remoteSessionId) &&
          Boolean(result.error) &&
          !result.content.trim() &&
          /already has an active writer|thread-store conflict/i.test(result.error || '');

        if (isWriterLockConflict && activeConv.remoteSessionId) {
          await delay(900, undefined, { signal: abortCtrl.signal });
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
          if (ownsSession() && !compactHandled && isCompactCmd && !result.error && !result.nativeCompacted && result.content.trim()) {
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
        primaryRuns.delete(assistantMsg.id);
        if (sessionWriters.get(activeConv.id) === abortCtrl) sessionWriters.delete(activeConv.id);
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

    if (store.getMessage(b.messageId)?.conversationId !== id) {
      return reply.code(404).send({ error: '回滚目标已失效' });
    }
    stopConversationRuns(id, '已回滚对话');
    const priorUrls = store.listConversationUploadUrls(id, b.messageId);
    const messages = store.rollbackToMessage(id, b.messageId, b.keepTarget !== false);
    const updatedConv = store.getConversation(id)!;
    hubEvents.broadcast('conversation.updated', updatedConv);
    await cleanupDetachedUploadUrls(priorUrls);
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
    if (!studyWorkspace(store, conv) && !store.getNode(conv.nodeId)) {
      return reply.code(404).send({ error: `目标设备 ${conv.nodeId} 不存在` });
    }

    const error = attachmentError(target.attachments);
    if (error) return reply.code(400).send({ error });
    const preservedAttachments = target.attachments || [];
    stopConversationRuns(id, '已编辑并重新运行');
    const priorUrls = store.listConversationUploadUrls(id, msgId);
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
    await cleanupDetachedUploadUrls(priorUrls);
    return { conversation: freshConv, messages: store.listMessages(id), userMessage: userMsg, assistantMessage: assistantMsg };
  });

  // Regenerate from an assistant message (re-run its preceding user message)
  app.post('/api/chats/:id/messages/:msgId/regenerate', async (request, reply) => {
    const { id, msgId } = request.params as { id: string; msgId: string };
    const conv = store.getConversation(id);
    if (!conv) return reply.code(404).send({ error: 'Conversation not found' });
    if (!studyWorkspace(store, conv) && !store.getNode(conv.nodeId)) {
      return reply.code(404).send({ error: `目标设备 ${conv.nodeId} 不存在` });
    }
    const targetMsg = store.getMessage(msgId);
    if (!targetMsg || targetMsg.conversationId !== id) {
      return reply.code(404).send({ error: 'Message not found' });
    }
    const userMsg = store.findPrecedingUserMessage(id, msgId);
    if (!userMsg) return reply.code(400).send({ error: '未找到对应的用户提问' });
    const error = attachmentError(userMsg.attachments);
    if (error) return reply.code(400).send({ error });

    stopConversationRuns(id, '已重新生成');
    const priorUrls = store.listConversationUploadUrls(id, userMsg.id);
    store.rollbackToMessage(id, userMsg.id, true);
    const freshConv = store.getConversation(id)!;
    const assistantMsg = startAssistantTurn(freshConv, userMsg.id, userMsg.content, userMsg.mentions, userMsg.attachments);
    await cleanupDetachedUploadUrls(priorUrls);
    return { conversation: freshConv, messages: store.listMessages(id), assistantMessage: assistantMsg };
  });

  app.post('/api/chats/:id/messages', async (request, reply) => {
    const { id } = request.params as { id: string };
    const conv = store.getConversation(id);
    if (!conv) return reply.code(404).send({ error: 'Conversation not found' });

    const b = (request.body || {}) as {
      requestId?: string;
      learning?: boolean;
      studyAction?: unknown;
      pythonAnswer?: boolean;
      content?: string;
      attachments?: ChatAttachment[];
      mentions?: MentionRef[];
      nodeId?: string;
      agent?: AgentType;
      model?: string;
      cwd?: string;
      reasoningEffort?: string;
    };
    const requestId = typeof b.requestId === 'string' ? b.requestId.trim() : '';
    if (requestId.length > 120) return reply.code(400).send({ error: '无效请求编号' });
    if (requestId) {
      const previous = store.findMessageRequest(id, requestId);
      if (previous) return previous;
    }
    if (store.hasStreamingMessage(id)) return reply.code(409).send({ code: 'CHAT_BUSY', error: '对话仍在运行，消息未发送' });
    const learningWorkspace = conv.workspaceId ? store.getWorkspace(conv.workspaceId)?.learning === true : false;
    const study = studyWorkspace(store, conv);
    if (b.learning !== undefined && b.learning !== learningWorkspace) {
      return reply.code(409).send({ code: 'WORKSPACE_MODE_CHANGED', error: '工作区模式已变化，请重新确认消息' });
    }
    if (b.pythonAnswer === true && (!learningWorkspace || study)) {
      return reply.code(409).send({ error: '请在设备学习工作区提交 Python 答案' });
    }
    const attachments = b.attachments ?? [];
    const error = attachmentError(attachments);
    if (error) return reply.code(400).send({ error });
    const hasGenericFiles = attachments.some((a) => a.kind === 'file');
    const defaultAttPrompt =
      attachments.length > 0
        ? hasGenericFiles
          ? '请查看并分析附带的文件或图片。'
          : '请查看附带的图片并进行分析。'
        : '';
    const inline = b.studyAction === undefined ? undefined : studyInput.safeParse(b.studyAction);
    if (inline && (!study || !inline.success)) {
      return reply.code(400).send({ error: '作答内容无效或未启用学习模式' });
    }
    const action = inline?.data;
    const promptText = action ? actionText(action) : String(b.content || '').trim() || defaultAttPrompt;
    if (!promptText) return reply.code(400).send({ error: '消息内容不能为空' });

    let targetNodeId = b.nodeId ?? conv.nodeId;
    if (targetNodeId === 'auto') {
      const autoAgent = b.agent || conv.agent;
      const selected = selectCapabilityCandidate(store, {
        agent: autoAgent,
        model: String(b.model || conv.model || '').trim() || undefined,
        cwd: String(b.cwd || conv.cwd || '').trim() || undefined,
      });
      if (!selected) {
        return reply.code(409).send({ code: 'NO_CAPABLE_NODE', error: '没有满足任务能力要求的设备' });
      }
      targetNodeId = selected.node.id;
    }
    if (study && (attachments.length || targetNodeId !== conv.nodeId || (b.cwd !== undefined && b.cwd !== conv.cwd))) {
      return reply.code(400).send({ error: '学习模式支持对话和在线作答，请勿附加文件或切换目录' });
    }
    if (!study && !store.getNode(targetNodeId)) {
      return reply.code(404).send({ error: `目标设备 ${targetNodeId} 不存在` });
    }

    const patch: {
      nodeId?: string;
      agent?: AgentType;
      model?: string;
      cwd?: string;
      reasoningEffort?: string;
    } = {};
    if (b.nodeId !== undefined) patch.nodeId = b.nodeId;
    if (b.agent !== undefined) patch.agent = b.agent;
    if (b.model !== undefined) patch.model = b.model;
    if (b.cwd !== undefined) patch.cwd = b.cwd;
    if (b.reasoningEffort !== undefined) patch.reasoningEffort = b.reasoningEffort;

    const activeConv = Object.keys(patch).length > 0 ? store.updateConversation(id, patch)! : conv;

    if (activeConv.title === '新对话') {
      const autoTitle = promptText.replace(/\s+/g, ' ').slice(0, 26);
      const renamed = store.updateConversation(id, { title: autoTitle })!;
      hubEvents.broadcast('conversation.updated', renamed);
    }

    // Python decorators, comments and sample input may contain @node/agent literals.
    const mentions = study || (learningWorkspace && b.pythonAnswer === true) ? [] : parseMentions(promptText, b.mentions);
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

    const assistantMsg = study ? startStudyTurn(store, activeConv, study, promptText, action)
      : startAssistantTurn(activeConv, userMsg.id, promptText, mentions, attachments);
    if (requestId) store.rememberMessageRequest(id, requestId, userMsg.id, assistantMsg.id);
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
    const cleared = store.clearDelegationSessions(id, true);
    return { ok: true, cleared };
  });

  // ---------- Task dependency graphs ----------
  app.get('/api/chats/:id/task-plans', async (request, reply) => {
    const { id } = request.params as { id: string };
    if (!store.getConversation(id)) return reply.code(404).send({ error: 'Conversation not found' });
    return { plans: store.listTaskGraphPlans(id) };
  });

  app.post('/api/chats/:id/task-plans', async (request, reply) => {
    const { id } = request.params as { id: string };
    const conv = store.getConversation(id);
    if (!conv) return reply.code(404).send({ error: 'Conversation not found' });
    if (studyWorkspace(store, conv)) return reply.code(403).send({ error: '学习模式不支持任务依赖图' });
    const parsed = taskGraphCreateSchema.safeParse(request.body || {});
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message || '任务图参数无效' });
    const body = parsed.data;
    const allowedAgents: AgentType[] = ['agy', 'claude', 'codex', 'penguin'];
    const input: TaskGraphNodeInput[] = body.nodes.map((node) => {
      const target = store.getNode(node.targetNodeId);
      const targetAgent = node.targetAgent && allowedAgents.includes(node.targetAgent)
        ? node.targetAgent
        : ((target?.agents[0] as AgentType) || 'agy');
      return {
        id: node.id,
        title: node.title || node.id,
        prompt: node.prompt,
        targetNodeId: node.targetNodeId,
        targetAgent,
        cwd: node.cwd || '~',
        model: node.model || '',
        dependsOn: node.dependsOn || [],
        condition: node.condition || null,
      };
    });
    try {
      const nodes = validateTaskGraph(input);
      for (const node of nodes) {
        const target = store.getNode(node.targetNodeId);
        if (!target) throw new TaskGraphValidationError(`目标设备不存在：${node.targetNodeId}`);
        if (!target.agents.includes(node.targetAgent)) {
          throw new TaskGraphValidationError(`设备 ${target.name} 没有 ${node.targetAgent} Agent`);
        }
      }
      const parentMessageId = body.parentMessageId || store.getLatestMessageId(id, 'assistant') || '';
      if (body.parentMessageId && store.getMessage(body.parentMessageId)?.conversationId !== id) {
        return reply.code(400).send({ error: 'parentMessageId 不属于当前对话' });
      }
      const plan = store.createTaskGraphPlan({
        conversationId: id,
        parentMessageId,
        title: body.title,
        nodes,
      });
      const started = body.autoStart === false ? plan : taskGraphRunner.start(plan.id);
      return { plan: started || plan };
    } catch (error) {
      if (error instanceof TaskGraphValidationError) return reply.code(400).send({ error: error.message });
      throw error;
    }
  });

  app.get('/api/task-plans/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    const plan = store.getTaskGraphPlan(id);
    if (!plan) return reply.code(404).send({ error: '任务图不存在' });
    return { plan };
  });

  app.post('/api/task-plans/:id/start', async (request, reply) => {
    const { id } = request.params as { id: string };
    const plan = store.getTaskGraphPlan(id);
    if (!plan) return reply.code(404).send({ error: '任务图不存在' });
    const started = taskGraphRunner.start(id);
    return { plan: started || plan };
  });

  app.post('/api/task-plans/:id/stop', async (request, reply) => {
    const { id } = request.params as { id: string };
    const plan = store.getTaskGraphPlan(id);
    if (!plan) return reply.code(404).send({ error: '任务图不存在' });
    const stopped = taskGraphRunner.stop(id);
    return { plan: stopped || plan };
  });

  const dispatchPrimaryHandoffNow = (conversationId: string, batch: DelegationRecord[]) => {
    const freshConv = store.getConversation(conversationId);
    if (!freshConv || batch.length === 0 || studyWorkspace(store, freshConv)) return null;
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
      handoffDelegationIds: batch.map(d => d.id),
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

  const schedulePrimaryHandoff = (completed: DelegationRecord, mode: 'auto' | 'manual') => {
    const { conversationId, id } = completed;
    // Check before the busy flag: the primary may already be processing this very result.
    if (store.hasPrimaryHandoff(id)) return { ok: true, queued: false, alreadyHandedOff: true };

    const pending = pendingPrimaryHandoffs.get(conversationId);
    if (mode === 'manual' && !store.hasStreamingMessage(conversationId)) {
      // Expedite only the selected result. Other peers keep their batching deadline.
      const dispatched = dispatchPrimaryHandoffNow(conversationId, [completed]);
      if (!dispatched) return null;
      if (pending?.results.delete(id) && !pending.results.size) clearPendingHandoffs(conversationId);
      return { ok: true, queued: false, ...dispatched };
    }

    // Repeated clicks must not postpone the existing timer.
    if (pending?.results.has(id)) return { ok: true, queued: true };
    const queue = pending ?? { results: new Map<string, DelegationRecord>(), timer: undefined };
    queue.results.set(id, completed);
    pendingPrimaryHandoffs.set(conversationId, queue);

    const tryFlush = () => {
      if (pendingPrimaryHandoffs.get(conversationId) !== queue) return;
      if (store.hasStreamingMessage(conversationId) || store.hasRunningPeer(conversationId)) {
        queue.timer = setTimeout(tryFlush, 1200);
        return;
      }
      clearPendingHandoffs(conversationId);
      try {
        dispatchPrimaryHandoffNow(conversationId, [...queue.results.values()]);
      } catch (error) {
        app.log.warn({ error, conversationId }, 'Primary handoff failed');
      }
    };

    clearTimeout(queue.timer);
    queue.timer = setTimeout(tryFlush, 350);
    return { ok: true, queued: true };
  };

  const childIdSchema = z.union([z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/), z.string().startsWith('native:[').max(1024)]);
  app.post('/api/chats/:id/delegations/message', async (request, reply) => {
    const { id } = request.params as { id: string };
    const conv = store.getConversation(id);
    if (!conv) return reply.code(404).send({ error: 'Conversation not found' });
    if (studyWorkspace(store, conv)) return reply.code(403).send({ error: '学习模式不支持远程协同' });

    const b = (request.body || {}) as {
      targetNodeId?: string;
      targetAgent?: AgentType;
      prompt?: string;
      cwd?: string;
      model?: string;
      childId?: string;
      reasoningEffort?: string;
      newSession?: boolean;
      notifyPrimary?: boolean;
      requestId?: string;
      schedule?: 'auto';
      requiredTags?: string[];
      excludedTags?: string[];
      minFreeMemMb?: number;
      minCpuCores?: number;
      requireGpu?: boolean;
      fallbackNodeIds?: string[];
    };
    const prompt = String(b.prompt || '').trim();
    if (!prompt) return reply.code(400).send({ error: '消息内容不能为空' });

    const requestedNodeId = String(b.targetNodeId || '').trim();
    const autoSchedule = b.schedule === 'auto' || requestedNodeId === 'auto';
    const { childId } = b;
    if (childId !== undefined && !childIdSchema.safeParse(childId).success) {
      return reply.code(400).send({ error: '无效子对话编号' });
    }
    const notifyPrimary = b.notifyPrimary ?? !childId;
    if ((b.model !== undefined && typeof b.model !== 'string') || (b.cwd !== undefined && typeof b.cwd !== 'string')) {
      return reply.code(400).send({ error: '无效模型或目录' });
    }
    const cwd = (b.cwd || '').trim();
    const model = (b.model || '').trim();
    const reasoningEffort = b.reasoningEffort ?? '';
    if (!['', 'low', 'medium', 'high', 'xhigh', 'max'].includes(reasoningEffort)) {
      return reply.code(400).send({ error: '无效思考等级' });
    }
    let peerRequest: { id: string; hash: string } | undefined;
    if (b.requestId !== undefined) {
      const requestId = typeof b.requestId === 'string' ? b.requestId.trim() : '';
      if (!requestId || requestId.length > 120) return reply.code(400).send({ error: '无效请求编号' });
      // Compare explicit options before resolving mutable node defaults and inherited cwd.
      const hash = createHash('sha256').update(JSON.stringify([
        requestedNodeId, b.targetAgent, prompt, cwd, model, Boolean(b.newSession), notifyPrimary,
        b.schedule, b.requiredTags, b.excludedTags, b.minFreeMemMb, b.minCpuCores, b.requireGpu, b.fallbackNodeIds,
        ...(childId || reasoningEffort || (b.model !== undefined && !model) ? [childId, reasoningEffort, b.model !== undefined] : []),
      ])).digest('hex');
      const previous = store.findDelegationRequest(id, requestId);
      if (previous) {
        if (previous.hash !== hash) return reply.code(409).send({ error: '该请求编号已用于其他追问' });
        return { ok: true, delegation: previous.delegation };
      }
      // No await between lookup and the uniquely indexed insert in startPeerDelegation.
      peerRequest = { id: requestId, hash };
    }
    const allowedAgents: AgentType[] = ['agy', 'claude', 'codex', 'penguin'];
    const nativeChild = childId?.startsWith('native:') ? store.getNativeChild(id, conv.nodeId, childId) : undefined;
    if (childId?.startsWith('native:')) {
      if (!nativeChild || conv.agent !== 'codex' || nativeChild.threadId === conv.remoteSessionId) {
        return reply.code(409).send({ error: '当前对话没有可恢复的 Codex 子线程' });
      }
      if (nativeChild.status === 'running' || nativeChild.status === 'pending') {
        return reply.code(409).send({ error: '子对话仍在运行，请稍后再试' });
      }
    }
    if (childId) {
      if (autoSchedule || b.newSession || requestedNodeId !== conv.nodeId || b.targetAgent !== conv.agent || (cwd && cwd !== conv.cwd)) {
        return reply.code(400).send({ error: '子对话只能使用主对话的设备、Agent 和目录' });
      }
      const previous = store.getChildTarget(id, childId);
      if (previous && (previous.nodeId !== conv.nodeId || previous.agent !== conv.agent || previous.cwd !== conv.cwd)) {
        return reply.code(409).send({ error: '主对话环境已变更，请新建子对话' });
      }
    }
    const requestedAgent = b.targetAgent && allowedAgents.includes(b.targetAgent)
      ? b.targetAgent
      : undefined;
    let targetNode = requestedNodeId && requestedNodeId !== 'auto' ? store.getNode(requestedNodeId) : null;
    let fallbackNodes = [] as import('@agenthub/shared').NodeRecord[];
    let targetAgent: AgentType;
    if (autoSchedule) {
      const requirements: SchedulingRequirements = {
        agent: requestedAgent || conv.agent,
        model: model || undefined,
        cwd: cwd && cwd !== '~'
          ? cwd
          : (() => {
              const inherited = requestedNodeId && requestedNodeId !== 'auto'
                ? store.getLastPeerCwd(id, requestedNodeId, requestedAgent || conv.agent)
                : '';
              return inherited && inherited !== '~' ? inherited : undefined;
            })(),
        requiredTags: Array.isArray(b.requiredTags) ? b.requiredTags : [],
        excludedTags: Array.isArray(b.excludedTags) ? b.excludedTags : [],
        minFreeMemMb: Number.isFinite(b.minFreeMemMb) ? b.minFreeMemMb : undefined,
        minCpuCores: Number.isFinite(b.minCpuCores) ? b.minCpuCores : undefined,
        requireGpu: Boolean(b.requireGpu),
        nodeIds: Array.isArray(b.fallbackNodeIds) && b.fallbackNodeIds.length ? b.fallbackNodeIds : undefined,
      };
      const ranked = rankCapabilityCandidates(store, requirements);
      const selected = ranked.find((candidate) => candidate.eligible);
      if (!selected) {
        return reply.code(409).send({
          code: 'NO_CAPABLE_NODE',
          error: '没有满足任务能力要求的设备',
          candidates: ranked.map(({ node: _node, ...candidate }) => candidate),
        });
      }
      targetNode = selected.node;
      targetAgent = selected.agent;
      fallbackNodes = ranked.filter((candidate) => candidate.eligible && candidate.node.id !== targetNode!.id).map((candidate) => candidate.node);
    } else {
      if (!targetNode) return reply.code(404).send({ error: `目标设备 ${requestedNodeId} 不存在` });
      targetAgent = requestedAgent || ((targetNode.agents[0] as AgentType) || 'agy');
    }

    // Anchor to the latest assistant message (or latest message) in this conversation so main chat card stays synced
    const parentMsgId = store.getLatestMessageId(id, 'assistant') || '';

    // Inherit last known cwd for this peer in the same conversation if not explicitly specified
    if (reasoningEffort && targetAgent !== 'claude' && targetAgent !== 'codex') {
      return reply.code(400).send({ error: '该 Agent 不支持设置思考等级' });
    }
    let inheritedCwd = childId ? conv.cwd : cwd;
    if (!inheritedCwd) {
      inheritedCwd = store.getLastPeerCwd(id, targetNode.id, targetAgent) || '~';
    }

    const { delegation, completion } = startPeerDelegation({
      request: peerRequest,
      store,
      pools,
      conversationId: id,
      parentMessageId: parentMsgId,
      fromNodeId: '__user__',
      fromAgent: conv.agent,
      targetNode,
      fallbackNodes,
      targetAgent,
      prompt,
      cwd: inheritedCwd,
      model: b.model === undefined ? undefined : model,
      reasoningEffort,
      childId,
      nativeChild,
      newSession: Boolean(b.newSession),
      depth: 1,
    });

    if (notifyPrimary) {
      const guard = new AbortController();
      const guards = handoffGuards.get(id) ?? new Set<AbortController>();
      handoffGuards.set(id, guards);
      guards.add(guard);
      void completion.then((finished) => {
        guards.delete(guard);
        if (!guards.size && handoffGuards.get(id) === guards) handoffGuards.delete(id);
        if (!guard.signal.aborted && !finished.error && finished.resultText.trim()) {
          schedulePrimaryHandoff(finished.delegation, 'auto');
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
    if (studyWorkspace(store, conv)) return reply.code(403).send({ error: '学习模式不支持远程协同' });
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

    const result = schedulePrimaryHandoff(del, 'manual');
    if (!result) return reply.code(400).send({ error: '无法启动主控 Agent 回传' });
    return result;
  });

  app.get('/api/chats/:id/delegations', async (request, reply) => {
    const { id } = request.params as { id: string };
    const conv = store.getConversation(id);
    if (!conv) return reply.code(404).send({ error: 'Conversation not found' });
    const parsed = z.object({
      limit: z.coerce.number().int().min(1).max(200).default(50),
      before: z.string().min(1).optional(), q: z.string().max(512).optional(),
      kind: z.enum(['chat', 'ssh']).optional(), nodeId: z.string().optional(),
      childId: childIdSchema.optional(),
      status: z.enum(['done', 'error', 'stopped', 'running']).optional(),
      index: z.enum(['0', '1']).optional(), focus: z.string().optional(),
    }).safeParse(request.query);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid delegation page parameters' });
    const { index, focus, ...options } = parsed.data;
    const page = store.listDelegationsPage(id, { ...options, index: index === '1' });
    if (!options.before && options.childId?.startsWith('native:')) {
      // Old reports remain readable after switching devices. Only the send
      // route may resume them, and it requires the current device to match.
      page.nativeChild = store.getNativeChild(id, undefined, options.childId);
    }
    // A jump from a message card may be well outside the latest page.
    if (focus && !options.before && !page.delegations.some(d => d.id === focus)) {
      const target = store.getDelegation(focus);
      if (target?.conversationId === id && (target.childId ?? undefined) === options.childId) {
        return { ...page, focus: target };
      }
    }
    return page;
  });

  app.get('/api/delegations', async (request) => {
    const q = request.query as { limit?: string; active?: string };
    return { delegations: store.listDelegations(Number(q.limit) || 60, q.active === '1') };
  });

  app.post('/api/delegations/:id/stop', async (request, reply) => {
    const { id } = request.params as { id: string };
    runRegistry.abortDelegation(id);
    const existing = store.getDelegation(id);
    if (!existing) return reply.code(404).send({ error: 'Delegation not found' });
    if (existing.status !== 'running') return { ok: true, delegation: existing };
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
