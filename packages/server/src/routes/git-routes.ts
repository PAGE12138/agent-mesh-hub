import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { HubStore } from '../db/store.js';
import type { SshPoolManager } from '../ssh/node-pool.js';
import {
  createGitWorktree,
  getGitDiffSummary,
  isGitWorkingTree,
  listGitWorktrees,
  removeGitWorktree,
} from '../ssh/git-worktree.js';

const createWorktreeSchema = z.object({
  cwd: z.string().default('~'),
  branch: z.string().trim().min(1).max(100),
  baseRef: z.string().max(100).optional(),
  targetPath: z.string().max(500).optional(),
  useExistingBranch: z.boolean().optional(),
});

const removeWorktreeSchema = z.object({
  cwd: z.string().default('~'),
  worktreePath: z.string().trim().min(1).max(500),
  force: z.boolean().optional(),
  deleteBranch: z.boolean().optional(),
});

export function registerGitRoutes(app: FastifyInstance, store: HubStore, pools: SshPoolManager) {
  app.get('/api/nodes/:id/git/repository', async (request, reply) => {
    const { id } = request.params as { id: string };
    const { cwd } = request.query as { cwd?: string };
    const node = store.getNode(id);
    if (!node) return reply.code(404).send({ error: '目标设备不存在' });
    reply.header('Cache-Control', 'no-store');
    return { isGitRepo: await isGitWorkingTree(node, pools.get(node), String(cwd || '~')) };
  });

  app.get('/api/nodes/:id/git/worktrees', async (request, reply) => {
    const { id } = request.params as { id: string };
    const q = request.query as { cwd?: string };
    const node = store.getNode(id);
    if (!node) return reply.code(404).send({ error: '目标设备不存在' });
    try {
      return await listGitWorktrees(node, pools.get(node), String(q.cwd || '~'));
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/nodes/:id/git/worktrees', async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = createWorktreeSchema.safeParse(request.body || {});
    if (!parsed.success) {
      return reply.code(400).send({ error: `参数校验失败: ${parsed.error.issues[0]?.message || 'invalid input'}` });
    }
    const node = store.getNode(id);
    if (!node) return reply.code(404).send({ error: '目标设备不存在' });
    try {
      return await createGitWorktree(node, pools.get(node), parsed.data);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.delete('/api/nodes/:id/git/worktrees', async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = removeWorktreeSchema.safeParse(request.body || {});
    if (!parsed.success) {
      return reply.code(400).send({ error: `参数校验失败: ${parsed.error.issues[0]?.message || 'invalid input'}` });
    }
    const node = store.getNode(id);
    if (!node) return reply.code(404).send({ error: '目标设备不存在' });
    try {
      return await removeGitWorktree(node, pools.get(node), parsed.data);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/nodes/:id/git/diff', async (request, reply) => {
    const { id } = request.params as { id: string };
    const q = request.query as { cwd?: string };
    const node = store.getNode(id);
    if (!node) return reply.code(404).send({ error: '目标设备不存在' });
    try {
      return await getGitDiffSummary(node, pools.get(node), String(q.cwd || '~'));
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });
}
