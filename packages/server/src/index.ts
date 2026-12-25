import Fastify from 'fastify';
import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import path from 'node:path';
import { existsSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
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

function cleanupOrphanUploads(store: HubStore, uploadsDir: string, minAgeMs = 24 * 60 * 60 * 1000): number {
  if (!existsSync(uploadsDir)) return 0;
  const now = Date.now();
  let removed = 0;
  try {
    for (const name of readdirSync(uploadsDir)) {
      if (!name || name.startsWith('.')) continue;
      const fullPath = path.join(uploadsDir, name);
      try {
        const st = statSync(fullPath);
        if (!st.isFile() || now - st.mtimeMs < minAgeMs) continue;
        if (store.countAttachmentRefs(`/api/uploads/${name}`) === 0) {
          unlinkSync(fullPath);
          removed++;
        }
      } catch {}
    }
  } catch {}
  return removed;
}

async function main() {
  const app = Fastify({ logger: { level: 'info' } });
  const store = new HubStore(config.dbPath);
  const pools = new SshPoolManager();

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
  const runUploadGc = () => {
    const removed = cleanupOrphanUploads(store, uploadsDir);
    if (removed > 0) {
      app.log.info(`Cleaned up ${removed} orphaned upload file(s)`);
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
