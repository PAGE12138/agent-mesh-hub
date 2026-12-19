import { Client, type ClientChannel, type ConnectConfig, type SFTPWrapper } from 'ssh2';
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { NodeRecord } from '@agenthub/shared';

export const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

interface QueuedExec {
  cmd: string;
  stdin?: string;
  timeoutMs: number;
  resolve: (r: { stdout: string; stderr: string; code: number }) => void;
  reject: (err: Error) => void;
}

function resolvePrivateKey(explicitPath: string): Buffer {
  const expand = (p: string) => (p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p);
  const candidates = explicitPath
    ? [expand(explicitPath)]
    : [
        path.join(os.homedir(), '.ssh/id_ed25519'),
        path.join(os.homedir(), '.ssh/id_rsa'),
        path.join(os.homedir(), '.ssh/id_ecdsa'),
      ];
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) {
      return readFileSync(candidate);
    }
  }
  throw new Error(`SSH private key not found (checked: ${candidates.join(', ')})`);
}

export class SshNodeConnection {
  private controlClient: Client | null = null;
  private controlConnecting: Promise<Client> | null = null;
  private streamClients: { client: Client; activeChannels: number }[] = [];
  private activeExecs = 0;
  private readonly maxConcurrentExecs = 4;
  private execQueue: QueuedExec[] = [];

  constructor(private cfg: NodeRecord) {}

  updateConfig(next: NodeRecord) {
    const changed =
      next.host !== this.cfg.host ||
      next.port !== this.cfg.port ||
      next.username !== this.cfg.username ||
      next.privateKeyPath !== this.cfg.privateKeyPath;
    this.cfg = next;
    if (changed) this.closeAll();
  }

  private buildConnectConfig(): ConnectConfig {
    return {
      host: this.cfg.host,
      port: this.cfg.port || 22,
      username: this.cfg.username,
      privateKey: resolvePrivateKey(this.cfg.privateKeyPath),
      readyTimeout: 10_000,
      keepaliveInterval: 10_000,
      keepaliveCountMax: 3,
    };
  }

  private connectNewClient(): Promise<Client> {
    return new Promise((resolve, reject) => {
      let connectCfg: ConnectConfig;
      try {
        connectCfg = this.buildConnectConfig();
      } catch (e) {
        return reject(e instanceof Error ? e : new Error(String(e)));
      }
      const client = new Client();
      let settled = false;
      client
        .on('ready', () => {
          settled = true;
          resolve(client);
        })
        .on('error', (err) => {
          if (!settled) {
            settled = true;
            reject(err);
          }
        })
        .connect(connectCfg);
    });
  }

  private async ensureControl(): Promise<Client> {
    if (this.controlClient) return this.controlClient;
    if (this.controlConnecting) return this.controlConnecting;
    this.controlConnecting = this.connectNewClient()
      .then((c) => {
        this.controlClient = c;
        c.on('close', () => {
          if (this.controlClient === c) this.controlClient = null;
        });
        c.on('error', () => {
          if (this.controlClient === c) this.controlClient = null;
        });
        return c;
      })
      .finally(() => {
        this.controlConnecting = null;
      });
    return this.controlConnecting;
  }

  public exec(cmd: string, opts?: { stdin?: string; timeoutMs?: number }) {
    return new Promise<{ stdout: string; stderr: string; code: number }>((resolve, reject) => {
      this.execQueue.push({
        cmd,
        stdin: opts?.stdin,
        timeoutMs: opts?.timeoutMs ?? 20_000,
        resolve,
        reject,
      });
      this.drainQueue();
    });
  }

  private async drainQueue() {
    if (this.activeExecs >= this.maxConcurrentExecs || this.execQueue.length === 0) return;
    const job = this.execQueue.shift()!;
    this.activeExecs++;
    try {
      const client = await this.ensureControl();
      const res = await new Promise<{ stdout: string; stderr: string; code: number }>((resolve, reject) => {
        let settled = false;
        let stdout = '';
        let stderr = '';
        client.exec(job.cmd, (err, stream) => {
          if (err) return reject(err);
          const timer = setTimeout(() => {
            if (!settled) {
              settled = true;
              stream.close();
              stream.destroy();
              reject(new Error(`SSH exec timeout after ${job.timeoutMs}ms`));
            }
          }, job.timeoutMs);

          stream.on('data', (d: Buffer) => {
            stdout += d.toString('utf8');
          });
          stream.stderr.on('data', (d: Buffer) => {
            stderr += d.toString('utf8');
          });
          stream.on('close', (code: number | null) => {
            clearTimeout(timer);
            stream.destroy();
            if (!settled) {
              settled = true;
              resolve({ stdout, stderr, code: code ?? -1 });
            }
          });
          if (job.stdin !== undefined) stream.end(job.stdin);
        });
      });
      job.resolve(res);
    } catch (e) {
      if (this.controlClient) {
        try {
          this.controlClient.end();
        } catch {}
        this.controlClient = null;
      }
      job.reject(e instanceof Error ? e : new Error(String(e)));
    } finally {
      this.activeExecs--;
      this.drainQueue();
    }
  }

  /**
   * Long-lived line-streaming SSH execution for headless Agent CLI runs.
   * Uses a dedicated stream pool separate from ControlQueue so probes & fast SSH never stall.
   */
  public async execStream(
    cmd: string,
    opts: {
      stdin?: string;
      signal?: AbortSignal;
      onStdoutLine: (line: string) => void;
      onStderrChunk?: (chunk: string) => void;
    },
  ): Promise<{ code: number; stderr: string }> {
    let slot = this.streamClients.find((p) => p.activeChannels < 5);
    if (!slot) {
      const client = await this.connectNewClient();
      slot = { client, activeChannels: 0 };
      this.streamClients.push(slot);
      const remove = () => {
        this.streamClients = this.streamClients.filter((p) => p.client !== client);
      };
      client.on('close', remove);
      client.on('error', remove);
    }
    slot.activeChannels++;
    const targetSlot = slot;

    return new Promise((resolve, reject) => {
      targetSlot.client.exec(cmd, (err, stream: ClientChannel) => {
        if (err) {
          targetSlot.activeChannels = Math.max(0, targetSlot.activeChannels - 1);
          return reject(err);
        }

        let buf = '';
        let stderr = '';
        let finished = false;

        const cleanup = () => {
          if (finished) return;
          finished = true;
          targetSlot.activeChannels = Math.max(0, targetSlot.activeChannels - 1);
          if (opts.signal) opts.signal.removeEventListener('abort', onAbort);
        };

        const onAbort = () => {
          try {
            stream.signal('INT');
            stream.close();
            stream.destroy();
          } catch {}
          cleanup();
          resolve({ code: 130, stderr: stderr || 'Aborted by user' });
        };

        if (opts.signal) {
          if (opts.signal.aborted) {
            onAbort();
            return;
          }
          opts.signal.addEventListener('abort', onAbort);
        }

        stream.on('data', (d: Buffer) => {
          buf += d.toString('utf8');
          let nl = buf.indexOf('\n');
          while (nl !== -1) {
            const line = buf.slice(0, nl).replace(/\r$/, '');
            buf = buf.slice(nl + 1);
            if (line.trim()) opts.onStdoutLine(line);
            nl = buf.indexOf('\n');
          }
        });

        stream.stderr.on('data', (d: Buffer) => {
          const text = d.toString('utf8');
          stderr += text;
          opts.onStderrChunk?.(text);
        });

        stream.on('close', (code: number | null) => {
          if (buf.trim()) opts.onStdoutLine(buf.trim());
          cleanup();
          stream.destroy();
          resolve({ code: code ?? -1, stderr });
        });

        if (opts.stdin !== undefined) {
          stream.end(opts.stdin);
        }
      });
    });
  }

  /**
   * Open an SFTP session on the dedicated stream pool so large file downloads
   * (e.g. multi-hundred-MB archives) and inline images never block control execQueue probes.
   */
  public async openSftp(): Promise<{ sftp: SFTPWrapper; release: () => void }> {
    let slot = this.streamClients.find((p) => p.activeChannels < 5);
    if (!slot) {
      const client = await this.connectNewClient();
      slot = { client, activeChannels: 0 };
      this.streamClients.push(slot);
      const remove = () => {
        this.streamClients = this.streamClients.filter((p) => p.client !== client);
      };
      client.on('close', remove);
      client.on('error', remove);
    }
    slot.activeChannels++;
    const targetSlot = slot;
    let released = false;

    return new Promise((resolve, reject) => {
      targetSlot.client.sftp((err, sftp) => {
        if (err) {
          targetSlot.activeChannels = Math.max(0, targetSlot.activeChannels - 1);
          return reject(err);
        }
        const release = () => {
          if (released) return;
          released = true;
          targetSlot.activeChannels = Math.max(0, targetSlot.activeChannels - 1);
          try {
            sftp.end();
          } catch {}
        };
        resolve({ sftp, release });
      });
    });
  }

  public closeAll() {
    if (this.controlClient) {
      try {
        this.controlClient.end();
      } catch {}
      this.controlClient = null;
    }
    for (const p of this.streamClients) {
      try {
        p.client.end();
      } catch {}
    }
    this.streamClients = [];
  }
}

export class SshPoolManager {
  private readonly pools = new Map<string, SshNodeConnection>();

  get(node: NodeRecord): SshNodeConnection {
    let conn = this.pools.get(node.id);
    if (!conn) {
      conn = new SshNodeConnection(node);
      this.pools.set(node.id, conn);
    } else {
      conn.updateConfig(node);
    }
    return conn;
  }

  remove(nodeId: string) {
    const conn = this.pools.get(nodeId);
    if (conn) {
      conn.closeAll();
      this.pools.delete(nodeId);
    }
  }

  closeAll() {
    for (const conn of this.pools.values()) conn.closeAll();
    this.pools.clear();
  }
}
