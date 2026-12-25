import type { FastifyInstance } from 'fastify';
import type { TerminalManager } from '../terminal/terminal-manager.js';

export function registerTerminalRoutes(app: FastifyInstance, terminals?: TerminalManager) {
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

  app.post('/api/terminals/:id/cd', async (request, reply) => {
    if (!terminals) return reply.code(503).send({ error: 'Terminal service unavailable' });
    const { id } = request.params as { id: string };
    const b = (request.body || {}) as { cwd?: string };
    const cwd = String(b.cwd || '').trim() || '~';
    try {
      const terminal = await terminals.cd(id, cwd);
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
}
