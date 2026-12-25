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

interface ParsedCidr {
  network: number;
  mask: number;
}

function ipv4ToInt(ip: string): number | null {
  const clean = ip.startsWith('::ffff:') ? ip.slice(7) : ip;
  const parts = clean.split('.');
  if (parts.length !== 4) return null;
  let n = 0;
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    const v = Number(part);
    if (v < 0 || v > 255) return null;
    n = (n << 8) | v;
  }
  return n >>> 0;
}

function parseCidrs(raw: string): ParsedCidr[] {
  const out: ParsedCidr[] = [];
  for (const item of raw.split(',').map((s) => s.trim()).filter(Boolean)) {
    const [ipPart, prefixStr] = item.split('/');
    const base = ipv4ToInt(ipPart);
    if (base == null) continue;
    const prefix = prefixStr == null ? 32 : Number(prefixStr);
    if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) continue;
    const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
    out.push({ network: (base & mask) >>> 0, mask });
  }
  return out;
}

const blockedClientSubnets = (process.env.HUB_BLOCKED_CLIENT_SUBNETS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const parsedBlockedCidrs = parseCidrs(blockedClientSubnets.join(','));

export function isBlockedClientIp(rawIp: string | undefined | null): boolean {
  if (!rawIp || parsedBlockedCidrs.length === 0) return false;
  const ipNum = ipv4ToInt(String(rawIp).trim());
  if (ipNum == null) return false;
  return parsedBlockedCidrs.some((c) => ((ipNum & c.mask) >>> 0) === c.network);
}

export const config = {
  host,
  port,
  previewPort,
  isPreviewInstance,
  publicHost,
  publicUrl: process.env.HUB_PUBLIC_URL || `http://${publicHost}:${port}`,
  previewPublicUrl: process.env.HUB_PREVIEW_PUBLIC_URL || `http://${publicHost}:${previewPort}`,
  devRepoDir: process.env.HUB_DEV_REPO_DIR || '',
  blockedClientSubnets,
  dataDir,
  dbPath: path.join(dataDir, 'agenthub.db'),
  reposDir: path.join(dataDir, 'repos'),
  adminToken: process.env.HUB_ADMIN_TOKEN || '',
  probeIntervalMs: Number(process.env.HUB_PROBE_INTERVAL_MS || '15000'),
  penguinServerUrl: process.env.PENGUIN_SERVER_URL || `http://127.0.0.1:7364`,
};
