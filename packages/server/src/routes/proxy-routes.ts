import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ClashManager } from '../proxy/clash-manager.js';

const toggleSchema = z.object({
  enabled: z.boolean(),
});

const modeSchema = z.object({
  mode: z.enum(['rule', 'global', 'direct']),
});

const selectGroupSchema = z.object({
  group: z.string().trim().min(1).max(160),
  name: z.string().trim().min(1).max(240),
});

const delaySchema = z.object({
  target: z.string().trim().min(1).max(240),
});

export function registerProxyRoutes(app: FastifyInstance) {
  const manager = new ClashManager();

  app.get('/api/proxy/status', async () => {
    return manager.getOverview();
  });

  app.post('/api/proxy/power', async (request, reply) => {
    const parsed = toggleSchema.safeParse(request.body || {});
    if (!parsed.success) return reply.code(400).send({ error: '参数无效' });
    try {
      return await manager.setMasterPower(parsed.data.enabled);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.patch('/api/proxy/tun', async (request, reply) => {
    const parsed = toggleSchema.safeParse(request.body || {});
    if (!parsed.success) return reply.code(400).send({ error: '参数无效' });
    try {
      return await manager.setTunEnabled(parsed.data.enabled);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.patch('/api/proxy/system-proxy', async (request, reply) => {
    const parsed = toggleSchema.safeParse(request.body || {});
    if (!parsed.success) return reply.code(400).send({ error: '参数无效' });
    try {
      return await manager.setSystemProxyEnabled(parsed.data.enabled);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.patch('/api/proxy/mode', async (request, reply) => {
    const parsed = modeSchema.safeParse(request.body || {});
    if (!parsed.success) {
      return reply.code(400).send({ error: '无效的代理模式（仅支持 rule / global / direct）' });
    }
    try {
      return await manager.setMode(parsed.data.mode);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.put('/api/proxy/group', async (request, reply) => {
    const parsed = selectGroupSchema.safeParse(request.body || {});
    if (!parsed.success) return reply.code(400).send({ error: '参数无效' });
    try {
      return await manager.selectProxy(parsed.data.group, parsed.data.name);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/proxy/delay', async (request, reply) => {
    const parsed = delaySchema.safeParse(request.body || {});
    if (!parsed.success) return reply.code(400).send({ error: '参数无效' });
    return manager.testDelay(parsed.data.target);
  });

  app.post('/api/proxy/test', async () => {
    return manager.testHostConnectivity();
  });
}
