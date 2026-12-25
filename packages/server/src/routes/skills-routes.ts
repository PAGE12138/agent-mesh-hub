import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { HubStore } from '../db/store.js';
import type { SshPoolManager } from '../ssh/node-pool.js';
import {
  deleteHubSkill,
  getHubSkill,
  importSkillFromRemoteNode,
  importSkillsFromGitHub,
  listHubSkills,
  patchHubSkill,
  readProjectConfig,
  ProjectRuleConflict,
  resolveEffectiveProjectSkills,
  scanRemoteNodeSkills,
  syncSkillsToRemoteNode,
  upsertHubSkill,
  writeProjectAgentsMd,
} from '../skills/hub-skills.js';

export function registerSkillRoutes(app: FastifyInstance, store: HubStore, pools: SshPoolManager) {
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
      version: z.string().length(64),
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
        { filename: parsed.data.filename, version: parsed.data.version, syncClaudeMd: parsed.data.syncClaudeMd },
      );
      return { config: cfg };
    } catch (err) {
      if (err instanceof ProjectRuleConflict) return reply.code(409).send({ error: err.message });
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
}
