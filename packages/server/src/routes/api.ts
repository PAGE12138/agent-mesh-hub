import type { FastifyInstance } from 'fastify';
import type { AgentType, MentionRef, ModelOption, RemoteDirEntry } from '@agenthub/shared';
import type { HubStore } from '../db/store.js';
import type { SshPoolManager } from '../ssh/node-pool.js';
import { shellQuote } from '../ssh/node-pool.js';
import { ensureHubPublicKey, quickConnectNode, runDiscoveryOnConn } from '../ssh/quick-connect.js';
import { fastRemoteReadFile } from '../ssh/agent-comms.js';
import { probeNode } from '../ssh/health-probe.js';
import { runHeadlessAgent } from '../chat/agent-runner.js';
import { runRegistry } from '../chat/run-registry.js';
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

export function registerApiRoutes(app: FastifyInstance, store: HubStore, pools: SshPoolManager) {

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
    reply.raw.write(`data: ${JSON.stringify({ type: 'connected', ts: Date.now() })}\n\n`);

    const onEvent = (ev: HubBroadcastEvent) => {
      reply.raw.write(`data: ${JSON.stringify(ev)}\n\n`);
    };
    const keepalive = setInterval(() => {
      reply.raw.write(': keepalive\n\n');
    }, 20_000);

    hubEvents.on('event', onEvent);
    request.raw.on('close', () => {
      clearInterval(keepalive);
      hubEvents.off('event', onEvent);
    });
    reply.hijack();
  });

  // ---------- EasyTier Devices ----------
  app.get('/api/hub/pubkey', async () => {
    const { pubKey } = ensureHubPublicKey();
    const linux = `mkdir -p ~/.ssh && chmod 700 ~/.ssh && echo '${pubKey}' >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys`;
    const macos = `mkdir -p ~/.ssh && chmod 700 ~/.ssh && echo '${pubKey}' >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys`;
    const psPub = pubKey.replace(/'/g, "''");
    const windows = `$k='${psPub}'; $d="$env:USERPROFILE\\.ssh"; New-Item -ItemType Directory -Force -Path $d | Out-Null; Add-Content -Encoding utf8 -Path "$d\\authorized_keys" -Value $k`;
    const windowsAdmin = `$k='${psPub}'; $f="$env:ProgramData\\ssh\\administrators_authorized_keys"; Add-Content -Encoding utf8 -Path $f -Value $k; icacls $f /inheritance:r /grant "Administrators:F" /grant "SYSTEM:F"`;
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
    const b = (request.body || {}) as {
      name?: string;
      tags?: string[];
      agents?: string[];
      maxConcurrency?: number;
      lowMemoryMode?: boolean;
    };
    const updated = store.patchNode(id, b);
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
      if (info.agents.length > 0) {
        store.patchNode(id, { agents: info.agents });
      }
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
          const authHdr = token ? `-H ${shellQuote(`Authorization: Bearer ${token}`)}` : '';
          const curlRes = await pools
            .get(node)
            .exec(`curl -sS --max-time 4 -H 'Accept: application/json' ${authHdr} ${shellQuote(modelsUrl)} 2>/dev/null || true`, {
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
          const hdrs = token
            ? `-H ${shellQuote(`Authorization: Bearer ${token}`)} -H ${shellQuote(`x-api-key: ${token}`)}`
            : '';
          const curlRes = await pools
            .get(node)
            .exec(`curl -sS --max-time 4 -H 'Accept: application/json' ${hdrs} ${shellQuote(modelsUrl)} 2>/dev/null || true`, {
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

    return { models: PRESET_MODELS[agent] || [], live: false, cached: false };
  });

  app.delete('/api/nodes/:id', async (request) => {
    const { id } = request.params as { id: string };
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
      const content = await fastRemoteReadFile(pools.get(node), filePath, 512_000);
      return { path: filePath, content };
    } catch (err) {
      return reply.code(404).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ---------- Remote Directory Browser (Any EasyTier Server) ----------
  app.get('/api/nodes/:id/ls', async (request, reply) => {
    const { id } = request.params as { id: string };
    const q = request.query as { path?: string };
    const node = store.getNode(id);
    if (!node) return reply.code(404).send({ error: 'Node not found' });

    const reqPath = (q.path || '~').trim() || '~';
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
  app.get('/api/chats', async () => ({ conversations: store.listConversations() }));

  app.post('/api/chats', async (request, reply) => {
    const b = (request.body || {}) as {
      title?: string;
      workspaceId?: string | null;
      nodeId?: string;
      agent?: AgentType;
      model?: string;
      cwd?: string;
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
    };
    const updated = store.updateConversation(id, b);
    if (!updated) return reply.code(404).send({ error: 'Conversation not found' });
    hubEvents.broadcast('conversation.updated', updated);
    return { conversation: updated };
  });

  app.delete('/api/chats/:id', async (request) => {
    const { id } = request.params as { id: string };
    runRegistry.abortAll(id);
    store.deleteConversation(id);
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
    runRegistry.abortAll(id);
    const { messages, delegations } = store.abortConversationRunningState(id);
    for (const m of messages) hubEvents.broadcast('message.updated', m);
    for (const d of delegations) hubEvents.broadcast('delegation.updated', d);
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
  ) => {
    const node = store.getNode(activeConv.nodeId);
    if (!node) throw new Error(`目标设备 ${activeConv.nodeId} 不存在`);

    // If remoteSessionId is null (e.g. after rollback / branch / edit-rerun / node switch),
    // replay prior conversation turns concisely so the agent has complete memory!
    let effectivePrompt = promptText;
    if (!activeConv.remoteSessionId) {
      const prior = store
        .listMessages(activeConv.id)
        .filter((m) => m.id !== userMessageId && m.status !== 'streaming' && m.content.trim());
      if (prior.length > 0) {
        const recent = prior.slice(-12);
        const transcript = recent
          .map((m) => `[${m.role === 'user' ? 'User' : `Assistant (${m.agent})`}]: ${m.content.slice(0, 1800)}`)
          .join('\n\n');
        effectivePrompt = `<prior_conversation_history>\n${transcript}\n</prior_conversation_history>\n\nCurrent User Request:\n${promptText}`;
      }
    }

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

    runRegistry.abortAll(activeConv.id);
    const abortCtrl = new AbortController();
    runRegistry.register(activeConv.id, abortCtrl);

    void (async () => {
      try {
        const result = await runHeadlessAgent({
          store,
          pools,
          node,
          agent: activeConv.agent,
          model: activeConv.model,
          cwd: activeConv.cwd,
          prompt: effectivePrompt,
          mentions,
          conversationId: activeConv.id,
          messageId: assistantMsg.id,
          remoteSessionId: activeConv.remoteSessionId,
          depth: 0,
          signal: abortCtrl.signal,
          callbacks: {
            onSessionId: (sid) => {
              const updatedConv = store.updateConversation(activeConv.id, { remoteSessionId: sid });
              if (updatedConv) hubEvents.broadcast('conversation.updated', updatedConv);
            },
            onUpdate: ({ content, steps, done, durationMs }) => {
              if (abortCtrl.signal.aborted) return;
              const updated = store.updateMessage(assistantMsg.id, {
                content,
                steps,
                status: done ? 'done' : 'streaming',
                ...(durationMs !== undefined ? { durationMs } : {}),
              });
              if (updated) hubEvents.broadcast('message.updated', updated);
            },
          },
        });

        if (!abortCtrl.signal.aborted) {
          const finalMsg = store.updateMessage(assistantMsg.id, {
            content: result.content,
            steps: result.steps,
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

    runRegistry.abortAll(id);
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

    runRegistry.abortAll(id);
    store.rollbackToMessage(id, msgId, false);
    const mentions = parseMentions(promptText);
    const freshConv = store.getConversation(id)!;
    const userMsg = store.createMessage({
      conversationId: id,
      role: 'user',
      content: promptText,
      mentions,
      status: 'done',
      nodeId: freshConv.nodeId,
      agent: freshConv.agent,
      model: freshConv.model,
    });
    hubEvents.broadcast('message.updated', userMsg);
    const assistantMsg = startAssistantTurn(freshConv, userMsg.id, promptText, mentions);
    return { conversation: freshConv, messages: store.listMessages(id), userMessage: userMsg, assistantMessage: assistantMsg };
  });

  // Regenerate from an assistant message (re-run its preceding user message)
  app.post('/api/chats/:id/messages/:msgId/regenerate', async (request, reply) => {
    const { id, msgId } = request.params as { id: string; msgId: string };
    const conv = store.getConversation(id);
    if (!conv) return reply.code(404).send({ error: 'Conversation not found' });
    const all = store.listMessages(id);
    const idx = all.findIndex((m) => m.id === msgId);
    if (idx === -1) return reply.code(404).send({ error: 'Message not found' });

    // Find the nearest preceding user message
    let userIdx = idx;
    while (userIdx >= 0 && all[userIdx].role !== 'user') userIdx--;
    if (userIdx < 0) return reply.code(400).send({ error: '未找到对应的用户提问' });
    const userMsg = all[userIdx];

    runRegistry.abortAll(id);
    store.rollbackToMessage(id, userMsg.id, true);
    const freshConv = store.getConversation(id)!;
    const assistantMsg = startAssistantTurn(freshConv, userMsg.id, userMsg.content, userMsg.mentions);
    return { conversation: freshConv, messages: store.listMessages(id), assistantMessage: assistantMsg };
  });

  app.post('/api/chats/:id/messages', async (request, reply) => {
    const { id } = request.params as { id: string };
    const conv = store.getConversation(id);
    if (!conv) return reply.code(404).send({ error: 'Conversation not found' });

    const b = (request.body || {}) as {
      content?: string;
      mentions?: MentionRef[];
      nodeId?: string;
      agent?: AgentType;
      model?: string;
      cwd?: string;
    };
    const promptText = String(b.content || '').trim();
    if (!promptText) return reply.code(400).send({ error: '消息内容不能为空' });

    const activeConv =
      b.nodeId || b.agent || b.model !== undefined || b.cwd
        ? store.updateConversation(id, {
            nodeId: b.nodeId ?? conv.nodeId,
            agent: b.agent ?? conv.agent,
            model: b.model !== undefined ? b.model : conv.model,
            cwd: b.cwd ?? conv.cwd,
          })!
        : conv;

    if (!store.getNode(activeConv.nodeId)) {
      return reply.code(404).send({ error: `目标设备 ${activeConv.nodeId} 不存在` });
    }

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
      mentions,
      status: 'done',
      nodeId: activeConv.nodeId,
      agent: activeConv.agent,
      model: activeConv.model,
    });
    hubEvents.broadcast('message.updated', userMsg);

    const assistantMsg = startAssistantTurn(activeConv, userMsg.id, promptText, mentions);
    return { userMessage: userMsg, assistantMessage: assistantMsg };
  });

  app.get('/api/delegations', async (request) => {
    const q = request.query as { limit?: string };
    return { delegations: store.listDelegations(Number(q.limit) || 60) };
  });

  app.post('/api/delegations/:id/stop', async (request, reply) => {
    const { id } = request.params as { id: string };
    runRegistry.abortDelegation(id);
    const updated = store.updateDelegation(id, {
      status: 'error',
      error: '已手动停止该跨机任务',
      finishedAt: Date.now(),
    });
    if (!updated) return reply.code(404).send({ error: 'Delegation not found' });
    hubEvents.broadcast('delegation.updated', updated);
    return { ok: true, delegation: updated };
  });
}
