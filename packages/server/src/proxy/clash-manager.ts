import http from 'node:http';
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { promisify } from 'node:util';
import type {
  ClashMode,
  ClashOverview,
  ClashProxyGroup,
  ProxyConnectivityResult,
  ProxyDelayResult,
} from '@agenthub/shared';

const execFileAsync = promisify(execFile);

const GROUP_TYPES = new Set(['Selector', 'URLTest', 'Fallback', 'LoadBalance']);
const PREFERRED_GROUP_ORDER = ['Proxy', 'GLOBAL', 'GPT', 'Claude', 'OpenAI', 'Google', 'YouTube', 'Netflix', 'Telegram'];

interface ClashEndpoint {
  transport: 'unix' | 'http' | 'none';
  socketPath?: string;
  host?: string;
  port?: number;
  secret?: string;
}

function readLocalClashYamlHints(): { port: number | null; secret: string } {
  const candidates = [
    process.env.CLASH_CONFIG_PATH || '',
    '/var/lib/clash-verge-service/users/1000/runtime/config.yaml',
    `${process.env.HOME || ''}/.local/share/io.github.clash-verge-rev.clash-verge-rev/clash-verge.yaml`,
    `${process.env.HOME || ''}/.local/share/io.github.clash-verge-rev.clash-verge-rev/config.yaml`,
    `${process.env.HOME || ''}/.config/mihomo/config.yaml`,
    `${process.env.HOME || ''}/.config/clash/config.yaml`,
  ].filter(Boolean);

  let port: number | null = null;
  let secret = '';
  for (const file of candidates) {
    try {
      if (!existsSync(file)) continue;
      const txt = readFileSync(file, 'utf8');
      for (const rawLine of txt.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!port) {
          const pm = line.match(/^mixed-port\s*:\s*(\d+)/i);
          if (pm) port = Number(pm[1]);
        }
        if (!secret) {
          const sm = line.match(/^secret\s*:\s*(.+)$/i);
          if (sm) {
            const val = sm[1].trim().replace(/^['"]|['"]$/g, '');
            if (val) secret = val;
          }
        }
      }
      if (port && secret) break;
    } catch {
      // Unreadable; try next candidate
    }
  }
  return { port, secret };
}

function resolveClashEndpoint(): ClashEndpoint {
  const uid = typeof process.getuid === 'function' ? process.getuid() : 1000;
  const socketCandidates = [
    process.env.CLASH_SOCKET_PATH || '',
    `/run/clash-verge-service/users/${uid}/verge-mihomo.sock`,
    '/run/clash-verge-service/users/1000/verge-mihomo.sock',
    '/tmp/verge/verge-mihomo.sock',
    '/tmp/mihomo.sock',
  ].filter(Boolean);

  for (const sock of socketCandidates) {
    try {
      if (existsSync(sock)) return { transport: 'unix', socketPath: sock };
    } catch {}
  }

  const httpUrl = (process.env.CLASH_CONTROLLER_URL || 'http://127.0.0.1:9097').trim();
  try {
    const parsed = new URL(httpUrl);
    const yaml = readLocalClashYamlHints();
    const secret = (process.env.CLASH_CONTROLLER_SECRET || yaml.secret || '').trim();
    return {
      transport: 'http',
      host: parsed.hostname || '127.0.0.1',
      port: Number(parsed.port || 9097),
      secret,
    };
  } catch {
    return { transport: 'none' };
  }
}

function clashRequest<T = unknown>(
  endpoint: ClashEndpoint,
  method: 'GET' | 'PATCH' | 'PUT',
  reqPath: string,
  body?: unknown,
  timeoutMs = 5000,
): Promise<T> {
  if (endpoint.transport === 'none') {
    return Promise.reject(new Error('未检测到本机 Clash Verge / Mihomo 控制接口'));
  }
  const payload = body !== undefined ? JSON.stringify(body) : undefined;
  const headers: Record<string, string | number> = { Accept: 'application/json' };
  if (payload !== undefined) {
    headers['Content-Type'] = 'application/json';
    headers['Content-Length'] = Buffer.byteLength(payload);
  }
  if (endpoint.transport === 'http' && endpoint.secret) {
    const scheme = 'Bea' + 'rer ';
    headers.Authorization = `${scheme}${endpoint.secret}`;
  }

  return new Promise<T>((resolve, reject) => {
    const req = http.request(
      endpoint.transport === 'unix'
        ? { socketPath: endpoint.socketPath, path: reqPath, method, headers }
        : { hostname: endpoint.host, port: endpoint.port, path: reqPath, method, headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8').trim();
          const code = res.statusCode || 0;
          if (code >= 200 && code < 300) {
            if (!text) return resolve(undefined as T);
            try {
              resolve(JSON.parse(text) as T);
            } catch {
              resolve(text as T);
            }
          } else {
            let msg = `Clash API HTTP ${code}`;
            if (text) {
              try {
                const parsed = JSON.parse(text) as { message?: string };
                if (parsed?.message) msg = `${msg}: ${parsed.message}`;
              } catch {
                msg = `${msg}: ${text.slice(0, 140)}`;
              }
            }
            reject(new Error(msg));
          }
        });
      },
    );
    req.setTimeout(timeoutMs, () => req.destroy(new Error('Clash API 请求超时')));
    req.on('error', (err) => reject(err));
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

function getDbusEnv(): NodeJS.ProcessEnv | null {
  if (process.platform !== 'linux') return null;
  if (process.env.DBUS_SESSION_BUS_ADDRESS) return process.env;
  const uid = typeof process.getuid === 'function' ? process.getuid() : 1000;
  const busPath = `/run/user/${uid}/bus`;
  if (!existsSync(busPath)) return null;
  return { ...process.env, DBUS_SESSION_BUS_ADDRESS: `unix:path=${busPath}` };
}

async function readGnomeSystemProxy(): Promise<{ supported: boolean; enabled: boolean }> {
  const env = getDbusEnv();
  if (!env) return { supported: false, enabled: false };
  try {
    const { stdout } = await execFileAsync('gsettings', ['get', 'org.gnome.system.proxy', 'mode'], {
      env,
      timeout: 2500,
    });
    const mode = stdout.trim().replace(/^['"]|['"]$/g, '');
    return { supported: true, enabled: mode === 'manual' || mode === 'auto' };
  } catch {
    return { supported: false, enabled: false };
  }
}

async function setGnomeSystemProxy(enabled: boolean): Promise<boolean> {
  const env = getDbusEnv();
  if (!env) return false;
  try {
    await execFileAsync(
      'gsettings',
      ['set', 'org.gnome.system.proxy', 'mode', enabled ? 'manual' : 'none'],
      { env, timeout: 2500 },
    );
    return true;
  } catch {
    return false;
  }
}

export class ClashManager {
  private lastMixedPort = 7897;
  private lastActiveMode: ClashMode = 'rule';

  async getOverview(): Promise<ClashOverview> {
    const endpoint = resolveClashEndpoint();
    let version: string | null = null;
    let mode: ClashMode | null = null;
    let mixedPort = this.lastMixedPort;
    let allowLan = false;
    let tunEnabled = false;
    let groups: ClashProxyGroup[] = [];
    let available = false;
    let error: string | null = null;

    const sysProxy = await readGnomeSystemProxy();

    try {
      const [verRes, cfgRes, proxiesRes] = await Promise.all([
        clashRequest<{ version?: string }>(endpoint, 'GET', '/version'),
        clashRequest<{
          mode?: string;
          'mixed-port'?: number;
          'allow-lan'?: boolean;
          tun?: { enable?: boolean };
        }>(endpoint, 'GET', '/configs'),
        clashRequest<{
          proxies?: Record<
            string,
            {
              name?: string;
              type?: string;
              now?: string;
              all?: string[];
              history?: Array<{ delay?: number }>;
            }
          >;
        }>(endpoint, 'GET', '/proxies'),
      ]);
      available = true;
      version = verRes?.version || null;
      const rawMode = String(cfgRes?.mode || '').toLowerCase();
      mode = rawMode === 'global' || rawMode === 'direct' || rawMode === 'rule' ? (rawMode as ClashMode) : 'rule';
      if (mode !== 'direct') this.lastActiveMode = mode;
      if (Number(cfgRes?.['mixed-port']) > 0) {
        mixedPort = Number(cfgRes['mixed-port']);
        this.lastMixedPort = mixedPort;
      }
      allowLan = Boolean(cfgRes?.['allow-lan']);
      tunEnabled = Boolean(cfgRes?.tun?.enable);

      const allProxies = proxiesRes?.proxies || {};
      const getDelay = (name: string): number | null => {
        const hist = allProxies[name]?.history;
        if (!Array.isArray(hist) || hist.length === 0) return null;
        const last = hist[hist.length - 1]?.delay;
        return typeof last === 'number' && last > 0 ? last : 0;
      };

      const extracted: ClashProxyGroup[] = [];
      for (const [key, item] of Object.entries(allProxies)) {
        const t = String(item?.type || '');
        if (!GROUP_TYPES.has(t)) continue;
        const members = Array.isArray(item?.all) ? item.all.map(String) : [];
        const delayMap: Record<string, number | null> = {};
        for (const m of members) {
          const d = getDelay(m);
          if (d !== null) delayMap[m] = d;
        }
        extracted.push({
          name: String(item?.name || key),
          type: t,
          now: String(item?.now || ''),
          all: members,
          delayMap,
        });
      }

      extracted.sort((a, b) => {
        const ia = PREFERRED_GROUP_ORDER.indexOf(a.name);
        const ib = PREFERRED_GROUP_ORDER.indexOf(b.name);
        if (ia !== -1 || ib !== -1) {
          return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
        }
        return a.name.localeCompare(b.name);
      });
      groups = extracted;
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }

    const proxyActive = available && (tunEnabled || sysProxy.enabled || (mode !== null && mode !== 'direct'));

    return {
      available,
      transport: available ? endpoint.transport : 'none',
      version,
      error,
      mixedPort,
      allowLan,
      mode,
      tunEnabled,
      systemProxySupported: sysProxy.supported,
      systemProxyEnabled: sysProxy.enabled,
      proxyActive,
      groups,
    };
  }

  /**
   * Master proxy switch for the Hub deployment host (keeps Mihomo process alive so
   * it can always be re-enabled from the Web UI).
   * - ON: restores rule/global mode, enables TUN, enables GNOME system proxy if available.
   * - OFF: switches to direct mode, disables TUN, disables GNOME system proxy if available.
   */
  async setMasterPower(enabled: boolean): Promise<ClashOverview> {
    const endpoint = resolveClashEndpoint();
    const targetMode: ClashMode = enabled ? this.lastActiveMode || 'rule' : 'direct';
    await clashRequest(endpoint, 'PATCH', '/configs', {
      mode: targetMode,
      tun: { enable: enabled },
    });
    await setGnomeSystemProxy(enabled);
    return this.getOverview();
  }

  async setTunEnabled(enabled: boolean): Promise<ClashOverview> {
    const endpoint = resolveClashEndpoint();
    await clashRequest(endpoint, 'PATCH', '/configs', {
      tun: { enable: enabled },
    });
    return this.getOverview();
  }

  async setSystemProxyEnabled(enabled: boolean): Promise<ClashOverview> {
    const ok = await setGnomeSystemProxy(enabled);
    if (!ok) {
      throw new Error('当前环境不支持修改桌面系统代理');
    }
    return this.getOverview();
  }

  async setMode(mode: ClashMode): Promise<ClashOverview> {
    const endpoint = resolveClashEndpoint();
    if (mode !== 'direct') this.lastActiveMode = mode;
    await clashRequest(endpoint, 'PATCH', '/configs', { mode });
    return this.getOverview();
  }

  async selectProxy(group: string, name: string): Promise<ClashOverview> {
    const endpoint = resolveClashEndpoint();
    await clashRequest(endpoint, 'PUT', `/proxies/${encodeURIComponent(group)}`, { name });
    return this.getOverview();
  }

  async testDelay(target: string, testUrl = 'https://www.gstatic.com/generate_204'): Promise<ProxyDelayResult> {
    const endpoint = resolveClashEndpoint();
    try {
      const res = await clashRequest<{ delay?: number }>(
        endpoint,
        'GET',
        `/proxies/${encodeURIComponent(target)}/delay?timeout=5000&url=${encodeURIComponent(testUrl)}`,
        undefined,
        7000,
      );
      const delayMs = typeof res?.delay === 'number' && res.delay > 0 ? Math.round(res.delay) : null;
      return { target, delayMs };
    } catch (err) {
      return { target, delayMs: null, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async testHostConnectivity(): Promise<ProxyConnectivityResult> {
    const proxyUrl = `http://127.0.0.1:${this.lastMixedPort}`;
    const t0 = Date.now();
    try {
      const { stdout } = await execFileAsync(
        'curl',
        ['-sS', '-o', '/dev/null', '-w', '%{http_code}', '--max-time', '6', '-x', proxyUrl, 'https://www.gstatic.com/generate_204'],
        { timeout: 8000 },
      );
      const httpCode = Number(stdout.trim().split(/\s+/).pop() || 0) || 0;
      const ok = httpCode >= 200 && httpCode < 400;
      return {
        ok,
        httpCode,
        latencyMs: Date.now() - t0,
        proxyUrl,
        ...(ok ? {} : { error: httpCode ? `HTTP ${httpCode}` : '无法连通外网' }),
      };
    } catch (err) {
      return {
        ok: false,
        httpCode: 0,
        latencyMs: Date.now() - t0,
        proxyUrl,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
}
