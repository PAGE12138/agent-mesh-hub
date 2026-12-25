import { cleanupOrphanUploads } from './upload-cleanup.js';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { config, isBlockedClientIp } from './config.js';
import { HubStore } from './db/store.js';
import { SshPoolManager } from './ssh/node-pool.js';
import { startHealthProbeLoop } from './ssh/health-probe.js';
import { registerApiRoutes } from './routes/api.js';
import { TerminalManager } from './terminal/terminal-manager.js';
import { registerCoordinationMcp } from './mcp/server.js';
import { runRegistry } from './chat/run-registry.js';
import { approvalRegistry } from './chat/approval-registry.js';
import type { ServerResponse } from 'node:http';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function main() {
  const app = Fastify({ logger: { level: 'info' } });
  const store = new HubStore(config.dbPath);
  const pools = new SshPoolManager();

  app.addHook('onRequest', async (request, reply) => {
    const remoteIp = request.socket?.remoteAddress || request.ip;
    if (isBlockedClientIp(remoteIp)) {
      return reply.code(403).send({ error: 'Access denied from isolated container network' });
    }
  });

  await app.register(cors, { origin: true });

  const sseResponses = new Set<ServerResponse>();
  const terminals = new TerminalManager(store, pools);
  registerApiRoutes(app, store, pools, sseResponses, terminals);
  registerCoordinationMcp(app, store, pools);

  const webDist = path.resolve(__dirname, '../../web/dist');
  if (existsSync(webDist)) {
    await app.register(fastifyStatic, {
      root: webDist,
      prefix: '/',
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('index.html')) {
          res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        }
      },
    });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/') || req.url.startsWith('/mcp')) {
        return reply.code(404).send({ error: 'Not found' });
      }
      reply.header('Cache-Control', 'no-cache, no-store, must-revalidate');
      return reply.sendFile('index.html');
    });
  }

  const stopProbes = startHealthProbeLoop(pools, store, config.probeIntervalMs);
  const uploadsDir = path.join(config.dataDir, 'uploads');
  const gcAbort = new AbortController();
  let gcRunning = false;
  const runUploadGc = async () => {
    if (gcRunning || gcAbort.signal.aborted) return;
    gcRunning = true;
    try {
      const removed = await cleanupOrphanUploads(store, uploadsDir, gcAbort.signal);
      if (removed) app.log.info({ removed }, 'Cleaned orphaned uploads');
      if (!gcAbort.signal.aborted) {
        const dbMaint = store.runMaintenance();
        if (dbMaint.expiredLeases || dbMaint.prunedRequests || dbMaint.vacuumed) {
          app.log.info({ dbMaint }, 'SQLite maintenance completed');
        }
      }
    } catch (error) {
      app.log.warn({ error }, 'Maintenance / upload cleanup failed');
    } finally {
      gcRunning = false;
    }
  };
  const bootUploadGcTimer = setTimeout(runUploadGc, 10_000);
  bootUploadGcTimer.unref?.();
  const periodicUploadGcTimer = setInterval(runUploadGc, 6 * 60 * 60 * 1000);
  periodicUploadGcTimer.unref?.();

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    gcAbort.abort();
    clearTimeout(bootUploadGcTimer);
    clearInterval(periodicUploadGcTimer);
    stopProbes();
    for (const res of sseResponses) {
      try { res.end(); res.destroy(); } catch {}
    }
    sseResponses.clear();
    terminals.closeAll();
    approvalRegistry.denyAll('服务正在重启');
    const aborted = runRegistry.abortAllRuns();
    if (aborted > 0) {
      // Give remote kill -TERM SSH commands a brief window to execute before closing pools
      await new Promise((r) => setTimeout(r, 600));
    }
    await app.close().catch(() => {});
    pools.closeAll();
    store.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());

  await app.listen({ host: config.host, port: config.port });
  terminals.attachWebSocketServer(app.server);
  app.log.info(`AgentMesh Hub listening on http://${config.host}:${config.port} (public: ${config.publicUrl})`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
