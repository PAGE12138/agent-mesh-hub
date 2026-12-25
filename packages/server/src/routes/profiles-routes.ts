import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { HubStore } from '../db/store.js';
import type { SshPoolManager } from '../ssh/node-pool.js';
import {
  fetchRemoteAgentConfigModels,
  normalizeAgentBaseUrl,
  readInternalSecrets,
  readRemoteAgentConfig,
  updateRemoteAgentConfig,
} from '../ssh/agent-config.js';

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

export function registerProfileRoutes(app: FastifyInstance, store: HubStore, pools: SshPoolManager) {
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
    const parsed = upsertAgentProfileSchema.safeParse({ ...((request.body as Record<string, unknown>) || {}), id });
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
}
