import Fastify from 'fastify';
import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { HubStore } from './db/store.js';
import { SshPoolManager } from './ssh/node-pool.js';
import { startHealthProbeLoop } from './ssh/health-probe.js';
import { registerApiRoutes } from './routes/api.js';
import { registerCoordinationMcp } from './mcp/server.js';
import { runRegistry } from './chat/run-registry.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function main() {
  const app = Fastify({ logger: { level: 'info' } });
  const store = new HubStore(config.dbPath);
  const pools = new SshPoolManager();

  await app.register(cors, { origin: true });

  registerApiRoutes(app, store, pools);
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

  const shutdown = async () => {
    stopProbes();
    const aborted = runRegistry.abortAllRuns();
    if (aborted > 0) {
      // Give remote kill -TERM SSH commands a brief window to execute before closing pools
      await new Promise((r) => setTimeout(r, 500));
    }
    pools.closeAll();
    store.close();
    await app.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());

  await app.listen({ host: config.host, port: config.port });
  app.log.info(`AgentMesh Hub listening on http://${config.host}:${config.port} (public: ${config.publicUrl})`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
