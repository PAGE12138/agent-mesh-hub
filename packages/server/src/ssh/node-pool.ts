import { Client, type ClientChannel, type ConnectConfig, type SFTPWrapper } from 'ssh2';
import { existsSync, readFileSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';
import os from 'node:os';
import path from 'node:path';
import type { NodeRecord } from '@agenthub/shared';

export const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

const MAX_EXEC_BUFFER_BYTES = 16 * 1024 * 1024;
const MAX_LINE_BUFFER_BYTES = 4 * 1024 * 1024;

function isRecoverableChannelOrSocketError(err: unknown): boolean {
  const e = err as (NodeJS.ErrnoException & { level?: string }) | null;
  const msg = err instanceof Error ? err.message : String(err || '');
  return (
    e?.level === 'client-socket' ||
    /not connected|socket|channel open failure|open failed|connection reset|closed|econnreset|epipe/i.test(msg)
  );
}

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
  private configGen = 0;
  private streamConnecting: Promise<void> | null = null;
  private streamClients: { client: Client; activeChannels: number; lastUsedAt: number; draining?: boolean }[] = [];
  private idleReaper: ReturnType<typeof setInterval> | null = null;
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
          // Swallow post-ready errors on this listener so EventEmitter never throws unhandled
        })
        .connect(connectCfg);
    });
  }

  private async ensureControl(): Promise<Client> {
    if (this.controlClient) return this.controlClient;
    if (this.controlConnecting) return this.controlConnecting;
    const gen = this.configGen;
    this.controlConnecting = this.connectNewClient()
      .then((c) => {
        if (gen !== this.configGen) {
          try {
            c.end();
          } catch {}
          throw new Error('SSH connection config changed during connect');
        }
        this.controlClient = c;
        c.on('close', () => {
          if (this.controlClient === c) this.controlClient = null;
        });
        c.on('end', () => {
          if (this.controlClient === c) this.controlClient = null;
        });
        c.on('error', () => {
          if (this.controlClient === c) this.controlClient = null;
        });
        return c;
      })
      .finally(() => {
        if (gen === this.configGen) this.controlConnecting = null;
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

  private runExecOnClient(client: Client, job: QueuedExec) {
    return new Promise<{ stdout: string; stderr: string; code: number }>((resolve, reject) => {
      let settled = false;
      let stdout = '';
      let stderr = '';
      let outBytes = 0;
      let errBytes = 0;
      const outDec = new StringDecoder('utf8');
      const errDec = new StringDecoder('utf8');
      client.exec(job.cmd, (err, stream) => {
        if (err) {
          if (isRecoverableChannelOrSocketError(err) && this.controlClient === client) {
            try {
              client.end();
            } catch {}
            this.controlClient = null;
          }
          return reject(err);
        }
        const timer = setTimeout(() => {
          if (!settled) {
            settled = true;
            try {
              stream.signal('TERM');
            } catch {}
            try {
              stream.close();
              stream.destroy();
            } catch {}
            reject(new Error(`SSH exec timeout after ${job.timeoutMs}ms`));
          }
        }, job.timeoutMs);

        stream.on('error', (sErr: Error) => {
          clearTimeout(timer);
          if (!settled) {
            settled = true;
            reject(sErr);
          }
        });
        stream.stderr.on('error', () => {});

        stream.on('data', (d: Buffer) => {
          if (outBytes < MAX_EXEC_BUFFER_BYTES) {
            stdout += outDec.write(d);
            outBytes += d.length;
          }
        });
        stream.stderr.on('data', (d: Buffer) => {
          if (errBytes < MAX_EXEC_BUFFER_BYTES) {
            stderr += errDec.write(d);
            errBytes += d.length;
          }
        });
        stream.on('close', (code: number | null) => {
          clearTimeout(timer);
          stdout += outDec.end();
          stderr += errDec.end();
          try {
            stream.destroy();
          } catch {}
          if (!settled) {
            settled = true;
            resolve({ stdout, stderr, code: code ?? -1 });
          }
        });
        if (job.stdin !== undefined) {
          try {
            stream.end(job.stdin);
          } catch {}
        }
      });
    });
  }

  private async drainQueue() {
    if (this.activeExecs >= this.maxConcurrentExecs || this.execQueue.length === 0) return;
    const job = this.execQueue.shift()!;
    const generation = this.configGen;
    this.activeExecs++;
    try {
      let res: { stdout: string; stderr: string; code: number };
      const client = await this.ensureControl();
      try {
        res = await this.runExecOnClient(client, job);
      } catch (firstErr) {
        if (generation === this.configGen && isRecoverableChannelOrSocketError(firstErr)) {
          if (this.controlClient === client) {
            try {
              client.end();
            } catch {}
            this.controlClient = null;
          }
          const freshClient = await this.ensureControl();
          res = await this.runExecOnClient(freshClient, job);
        } else {
          throw firstErr;
        }
      }
      job.resolve(res);
    } catch (e) {
      const errMsg = e instanceof Error ? e.message : String(e);
      if (!errMsg.startsWith('SSH exec timeout') && this.controlClient && isRecoverableChannelOrSocketError(e)) {
        try {
          this.controlClient.end();
        } catch {}
        this.controlClient = null;
      }
      job.reject(e instanceof Error ? e : new Error(errMsg));
    } finally {
      this.activeExecs--;
      this.drainQueue();
    }
  }

  /**
   * Long-lived line-streaming SSH execution for headless Agent CLI runs.
   * Uses a dedicated stream pool separate from ControlQueue so probes & fast SSH never stall.
   */
  private ensureIdleReaper() {
    if (this.idleReaper) return;
    this.idleReaper = setInterval(() => {
      const now = Date.now();
      const idleSlots = this.streamClients
        .filter((p) => p.activeChannels === 0)
        .sort((a, b) => b.lastUsedAt - a.lastUsedAt);
      for (const slot of idleSlots.filter((p) => p.draining)) {
        this.streamClients = this.streamClients.filter((p) => p !== slot);
        try {
          slot.client.end();
        } catch {}
      }
      const warmIdleSlots = idleSlots.filter((p) => !p.draining && this.streamClients.includes(p));
      // Keep at most 1 warm idle stream connection; reap surplus connections idle > 90s
      for (let i = 1; i < warmIdleSlots.length; i++) {
        const slot = warmIdleSlots[i];
        if (now - slot.lastUsedAt > 90_000) {
          this.streamClients = this.streamClients.filter((p) => p !== slot);
          try {
            slot.client.end();
          } catch {}
        }
      }
      if (this.streamClients.length === 0 && this.idleReaper) {
        clearInterval(this.idleReaper);
        this.idleReaper = null;
      }
    }, 60_000);
    this.idleReaper.unref?.();
  }

  private async acquireStream() {
    const generation = this.configGen;
    while (generation === this.configGen) {
      const available = this.streamClients.find(slot => !slot.draining && slot.activeChannels < 5);
      if (available) {
        available.activeChannels++;
        available.lastUsedAt = Date.now();
        return available;
      }
      if (!this.streamConnecting) {
        this.streamConnecting = this.connectNewClient().then(client => {
          if (generation !== this.configGen) {
            client.end();
            throw new Error('SSH connection changed during connect');
          }
          const slot = { client, activeChannels: 0, lastUsedAt: Date.now(), draining: false };
          this.streamClients.push(slot);
          this.ensureIdleReaper();
          const remove = () => {
            this.streamClients = this.streamClients.filter(item => item !== slot);
          };
          client.on('close', remove);
          client.on('end', remove);
          client.on('error', remove);
        }).finally(() => {
          if (generation === this.configGen) this.streamConnecting = null;
        });
      }
      await this.streamConnecting;
    }
    throw new Error('SSH connection changed during connect');
  }

  private releaseStreamSlot(slot: { client: Client; activeChannels: number; lastUsedAt: number; draining?: boolean }) {
    slot.activeChannels = Math.max(0, slot.activeChannels - 1);
    slot.lastUsedAt = Date.now();
    if (slot.draining && slot.activeChannels === 0) {
      this.streamClients = this.streamClients.filter((item) => item !== slot);
      try {
        slot.client.end();
      } catch {}
    }
  }

  public async execStream(
    cmd: string,
    opts: {
      stdin?: string;
      signal?: AbortSignal;
      onStdoutLine: (line: string) => void;
      onStderrChunk?: (chunk: string) => void;
    },
    attempt = 0,
  ): Promise<{ code: number; stderr: string }> {
    if (opts.signal?.aborted) {
      return { code: 130, stderr: 'Aborted by user' };
    }
    const generation = this.configGen;
    const targetSlot = await this.acquireStream();
    if (opts.signal?.aborted || generation !== this.configGen) {
      this.releaseStreamSlot(targetSlot);
      return { code: 130, stderr: 'Aborted by user' };
    }

    try {
      return await new Promise((resolve, reject) => {
        targetSlot.client.exec(cmd, (err, stream: ClientChannel) => {
          if (err) {
            this.releaseStreamSlot(targetSlot);
            return reject(err);
          }

          let buf = '';
          let stderr = '';
          let errBytes = 0;
          let finished = false;
          const outDec = new StringDecoder('utf8');
          const errDec = new StringDecoder('utf8');

          const cleanup = () => {
            if (finished) return;
            finished = true;
            this.releaseStreamSlot(targetSlot);
            if (opts.signal) opts.signal.removeEventListener('abort', onAbort);
          };

        const emitSafeLine = (line: string) => {
          try {
            opts.onStdoutLine(line);
          } catch {
            // Never let a parser callback exception leak the SSH slot
          }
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

        stream.on('error', (sErr: Error) => {
          cleanup();
          resolve({ code: -1, stderr: stderr || sErr.message });
        });
        stream.stderr.on('error', () => {});

        stream.on('data', (d: Buffer) => {
          buf += outDec.write(d);
          let nl = buf.indexOf('\n');
          while (nl !== -1) {
            const line = buf.slice(0, nl).replace(/\r$/, '');
            buf = buf.slice(nl + 1);
            if (line.trim()) emitSafeLine(line);
            nl = buf.indexOf('\n');
          }
          if (buf.length > MAX_LINE_BUFFER_BYTES) {
            buf = buf.slice(-65_536);
          }
        });

        stream.stderr.on('data', (d: Buffer) => {
          const text = errDec.write(d);
          if (errBytes < MAX_EXEC_BUFFER_BYTES) {
            stderr += text;
            errBytes += d.length;
          }
          opts.onStderrChunk?.(text);
        });

        stream.on('close', (code: number | null) => {
          buf += outDec.end();
          stderr += errDec.end();
          if (buf.trim()) emitSafeLine(buf.trim());
          cleanup();
          try {
            stream.destroy();
          } catch {}
          resolve({ code: code ?? -1, stderr });
        });

        if (opts.stdin !== undefined) {
          try {
            stream.end(opts.stdin);
          } catch {}
        }
      });
    });
    } catch (err) {
      if (generation === this.configGen && attempt === 0 && !opts.signal?.aborted && isRecoverableChannelOrSocketError(err)) {
        targetSlot.draining = true;
        if (!targetSlot.activeChannels) this.streamClients = this.streamClients.filter((p) => p !== targetSlot);
        try {
          if (!targetSlot.activeChannels) targetSlot.client.end();
        } catch {}
        return this.execStream(cmd, opts, 1);
      }
      throw err;
    }
  }

  /**
   * Open an SFTP session on the dedicated stream pool so large file downloads
   * (e.g. multi-hundred-MB archives) and inline images never block control execQueue probes.
   */
  public async openSftp(attempt = 0): Promise<{ sftp: SFTPWrapper; release: () => void }> {
    const generation = this.configGen;
    const targetSlot = await this.acquireStream();
    if (generation !== this.configGen) throw new Error('SSH connection changed during connect');
    let released = false;

    try {
      return await new Promise((resolve, reject) => {
        targetSlot.client.sftp((err, sftp) => {
          if (err) {
            this.releaseStreamSlot(targetSlot);
            return reject(err);
          }
          const release = () => {
            if (released) return;
            released = true;
            this.releaseStreamSlot(targetSlot);
            try {
              sftp.end();
            } catch {}
          };
          resolve({ sftp, release });
        });
      });
    } catch (err) {
      if (generation === this.configGen && attempt === 0 && isRecoverableChannelOrSocketError(err)) {
        targetSlot.draining = true;
        if (!targetSlot.activeChannels) this.streamClients = this.streamClients.filter((p) => p !== targetSlot);
        try {
          if (!targetSlot.activeChannels) targetSlot.client.end();
        } catch {}
        return this.openSftp(1);
      }
      throw err;
    }
  }

  /**
   * Open a dedicated interactive SSH PTY shell session for Web Terminal tabs.
   * Uses a dedicated Client so long-lived shells never compete with control/agent pools.
   */
  public async openShell(opts: {
    cols: number;
    rows: number;
    term?: string;
  }): Promise<{ stream: ClientChannel; close: () => void }> {
    const generation = this.configGen;
    const client = await this.connectNewClient();
    const cols = Math.max(20, Math.min(400, Math.floor(opts.cols) || 100));
    const rows = Math.max(8, Math.min(160, Math.floor(opts.rows) || 28));
    try {
      if (generation !== this.configGen) throw new Error('SSH connection removed');
      const stream = await new Promise<ClientChannel>((resolve, reject) => {
        client.shell(
          {
            term: opts.term || 'xterm-256color',
            cols,
            rows,
            width: 0,
            height: 0,
          },
          (err, ch) => {
            if (err || !ch) return reject(err || new Error('Failed to allocate remote PTY shell'));
            resolve(ch);
          },
        );
      });
      if (generation !== this.configGen) throw new Error('SSH connection removed');
      let closed = false;
      const close = () => {
        if (closed) return;
        closed = true;
        try {
          stream.close();
          stream.destroy();
        } catch {}
        try {
          client.end();
        } catch {}
      };
      stream.on('close', () => {
        if (!closed) {
          closed = true;
          try {
            client.end();
          } catch {}
        }
      });
      client.on('error', () => {});
      return { stream, close };
    } catch (err) {
      try {
        client.end();
      } catch {}
      throw err;
    }
  }

  public closeAll() {
    this.configGen++;
    this.streamConnecting = null;
    for (const job of this.execQueue.splice(0)) job.reject(new Error('SSH connection removed'));
    this.controlConnecting = null;
    if (this.idleReaper) {
      clearInterval(this.idleReaper);
      this.idleReaper = null;
    }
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
