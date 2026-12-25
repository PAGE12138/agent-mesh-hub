import type { FastifyInstance } from 'fastify';
import type { HubStore } from '../db/store.js';
import { DeployManager } from '../deploy/deploy-manager.js';

export function registerDeployRoutes(app: FastifyInstance, store: HubStore) {
  const manager = new DeployManager(store);

  app.get('/api/hub/deploy/status', async () => {
    return manager.getOverview();
  });

  app.post('/api/hub/preview/start', async (request, reply) => {
    const b = (request.body || {}) as {
      sourceDir?: string;
      build?: boolean;
      gitPull?: boolean;
      resetDb?: boolean;
    };
    try {
      return manager.startPreviewAsync({
        sourceDir: b.sourceDir,
        build: b.build,
        gitPull: b.gitPull,
        resetDb: b.resetDb,
      });
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/hub/preview/stop', async () => {
    return manager.stopPreview();
  });

  app.post('/api/hub/deploy', async (request, reply) => {
    const b = (request.body || {}) as { sourceDir?: string; gitPull?: boolean };
    try {
      return manager.startDeployAsync({
        sourceDir: b.sourceDir,
        gitPull: b.gitPull,
      });
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/hub/deploy/cancel-wait', async () => {
    manager.cancelWaitIdle();
    return manager.getOverview();
  });

  app.post('/api/hub/deploy/rollback', async (_request, reply) => {
    try {
      return manager.startRollbackAsync();
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });
}
