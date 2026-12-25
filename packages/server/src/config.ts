import os from 'node:os';
import path from 'node:path';
import { mkdirSync } from 'node:fs';

function detectPublicHost(): string {
  if (process.env.HUB_PUBLIC_HOST) return process.env.HUB_PUBLIC_HOST;
  const ifaces = os.networkInterfaces();
  const candidates: { ip: string; priority: number }[] = [];
  for (const [name, addrs] of Object.entries(ifaces)) {
    for (const addr of addrs || []) {
      if (addr.family !== 'IPv4' || addr.internal) continue;
      const lower = name.toLowerCase();
      // Prefer EasyTier / Tailscale / WireGuard overlay IPs, then RFC1918 LAN IPs
      let priority = 3;
      if (lower.includes('easytier') || lower.includes('tun') || addr.address.startsWith('10.126.')) priority = 0;
      else if (addr.address.startsWith('100.')) priority = 1;
      else if (addr.address.startsWith('10.') || addr.address.startsWith('192.168.') || addr.address.startsWith('172.')) priority = 2;
      candidates.push({ ip: addr.address, priority });
    }
  }
  candidates.sort((a, b) => a.priority - b.priority);
  return candidates[0]?.ip || '127.0.0.1';
}

const host = process.env.HUB_HOST || '0.0.0.0';
const port = Number(process.env.HUB_PORT || '8787');
const publicHost = detectPublicHost();
const dataDir = path.resolve(process.env.HUB_DATA_DIR || path.join(process.cwd(), 'data'));

mkdirSync(dataDir, { recursive: true });
mkdirSync(path.join(dataDir, 'repos'), { recursive: true });
mkdirSync(path.join(dataDir, 'logs'), { recursive: true });

const previewPort = Number(process.env.HUB_PREVIEW_PORT || String(port + 1));
const isPreviewInstance = process.env.HUB_IS_PREVIEW === '1' || process.env.HUB_IS_PREVIEW === 'true';

export const config = {
  host,
  port,
  previewPort,
  isPreviewInstance,
  publicHost,
  publicUrl: process.env.HUB_PUBLIC_URL || `http://${publicHost}:${port}`,
  previewPublicUrl: process.env.HUB_PREVIEW_PUBLIC_URL || `http://${publicHost}:${previewPort}`,
  devRepoDir: process.env.HUB_DEV_REPO_DIR || '',
  dataDir,
  dbPath: path.join(dataDir, 'agenthub.db'),
  reposDir: path.join(dataDir, 'repos'),
  adminToken: process.env.HUB_ADMIN_TOKEN || '',
  probeIntervalMs: Number(process.env.HUB_PROBE_INTERVAL_MS || '15000'),
  penguinServerUrl: process.env.PENGUIN_SERVER_URL || `http://127.0.0.1:7364`,
};
