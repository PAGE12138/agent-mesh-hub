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

// Stop waiting without aborting a shared handshake for other runs.
function waitForReady<T>(pending: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return pending;
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason);
    signal.addEventListener('abort', stop, { once: true });
    pending.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
    if (signal.aborted) stop();
  });
}

interface QueuedExec {
  signal?: AbortSignal;
  dequeue?: () => void;
  cmd: string;
  stdin?: string;
  timeoutMs: number;
  resolve: (r: { stdout: string; stderr: string; code: number }) => void;
  reject: (err: Error) => void;
}

interface StreamSlot {
  client: Client;
  activeChannels: number;
  lastUsedAt: number;
  draining: boolean;
  disconnected: AbortController;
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
  public readonly supportsBidirectionalStream = true;
  private controlClient: Client | null = null;
  private controlConnecting: Promise<Client> | null = null;
  private configGen = 0;
  private streamConnecting: Promise<void> | null = null;
  private streamClients: StreamSlot[] = [];
  private idleReaper: ReturnType<typeof setInterval> | null = null;
  private activeExecs = 0;
  private readonly controlUsers = new Map<Client, number>();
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
      const disconnected = () => {
        if (!settled) {
          settled = true;
          reject(new Error('SSH connection closed before ready'));
        }
      };
      client
        .once('end', disconnected)
        .once('close', disconnected)
        .once('ready', () => {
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

  public exec(cmd: string, opts?: { stdin?: string; timeoutMs?: number; signal?: AbortSignal; urgent?: boolean }) {
    return new Promise<{ stdout: string; stderr: string; code: number }>((resolve, reject) => {
      const signal = opts?.signal;
      if (signal?.aborted) return reject(signal.reason);
      const job: QueuedExec = {
        signal, cmd,
        stdin: opts?.stdin,
        timeoutMs: opts?.timeoutMs ?? 20_000,
        resolve,
        reject,
      };
      if (signal) {
        const cancel = () => {
          const index = this.execQueue.indexOf(job);
          if (index !== -1) this.execQueue.splice(index, 1);
          reject(signal.reason);
        };
        signal.addEventListener('abort', cancel, { once: true });
        job.dequeue = () => signal.removeEventListener('abort', cancel);
      }
      if (opts?.urgent) this.execQueue.unshift(job);
      else this.execQueue.push(job);
      this.drainQueue();
    });
  }

  // One refused channel must not tear down unrelated preparations on the
  // same transport. New work uses a fresh client while existing users drain.
  private retireControl(client: Client) {
    if (this.controlClient !== client) return;
    this.controlClient = null;
    if (!this.controlUsers.has(client)) {
      try { client.end(); } catch {}
    }
  }

  private runExecOnClient(client: Client, job: QueuedExec, generation: number) {
    if (generation !== this.configGen) throw new Error('SSH connection removed');
    this.controlUsers.set(client, (this.controlUsers.get(client) ?? 0) + 1);
    return new Promise<{ stdout: string; stderr: string; code: number }>((resolve, reject) => {
      let settled = false;
      let stdout = '';
      let stderr = '';
      let outBytes = 0;
      let errBytes = 0;
      const outDec = new StringDecoder('utf8');
      const errDec = new StringDecoder('utf8');
      job.signal?.throwIfAborted();
      let channel: ClientChannel | undefined;
      const cleanup = () => {
        settled = true;
        clearTimeout(timer);
        job.signal?.removeEventListener('abort', stop);
      };
      const stop = () => {
        cleanup();
        try { channel?.signal('TERM'); } catch {}
        try { channel?.close(); channel?.destroy(); } catch {}
        reject(job.signal?.reason ?? new Error(`SSH exec timeout after ${job.timeoutMs}ms`));
      };
      // Include the channel-open callback in the deadline.
      const timer = setTimeout(stop, job.timeoutMs);
      job.signal?.addEventListener('abort', stop, { once: true });
      const opened = (err: Error | undefined, stream: ClientChannel) => {
        if (err) {
          if (settled) return;
          cleanup();
          return reject(err);
        }
        channel = stream;
        if (settled || generation !== this.configGen) {
          cleanup();
          stream.on('error', () => {});
          try {
            stream.close();
            stream.destroy();
          } catch {}
          return reject(new Error('SSH connection removed'));
        }
        stream.on('error', (sErr: Error) => {
          if (!settled) {
            cleanup();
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
          if (settled) return;
          cleanup();
          stdout += outDec.end();
          stderr += errDec.end();
          try {
            stream.destroy();
          } catch {}
          resolve({ stdout, stderr, code: code ?? -1 });
        });
        if (job.stdin !== undefined) {
          try {
            stream.end(job.stdin);
          } catch {}
        }
      };
      try {
        client.exec(job.cmd, opened);
      } catch (err) {
        cleanup();
        reject(err);
      }
    }).finally(() => {
      const count = (this.controlUsers.get(client) ?? 1) - 1;
      if (count) this.controlUsers.set(client, count);
      else {
        this.controlUsers.delete(client);
        if (generation === this.configGen && this.controlClient !== client) {
          try { client.end(); } catch {}
        }
      }
    });
  }

  private async drainQueue() {
    if (this.activeExecs >= this.maxConcurrentExecs || this.execQueue.length === 0) return;
    const job = this.execQueue.shift()!;
    job.dequeue?.();
    const generation = this.configGen;
    let client: Client | undefined;
    this.activeExecs++;
    try {
      let res: { stdout: string; stderr: string; code: number };
      client = await waitForReady(this.ensureControl(), job.signal);
      try {
        res = await this.runExecOnClient(client, job, generation);
      } catch (firstErr) {
        if (!job.signal?.aborted && generation === this.configGen && isRecoverableChannelOrSocketError(firstErr)) {
          this.retireControl(client);
          client = await waitForReady(this.ensureControl(), job.signal);
          res = await this.runExecOnClient(client, job, generation);
        } else {
          throw firstErr;
        }
      }
      job.resolve(res);
    } catch (e) {
      const errMsg = e instanceof Error ? e.message : String(e);
      if (client && isRecoverableChannelOrSocketError(e)) this.retireControl(client);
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

  private async acquireStream(signal?: AbortSignal) {
    const generation = this.configGen;
    while (generation === this.configGen) {
      signal?.throwIfAborted();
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
          const slot = { client, disconnected: new AbortController(), activeChannels: 0, lastUsedAt: Date.now(), draining: false };
          this.streamClients.push(slot);
          this.ensureIdleReaper();
          const remove = () => {
            this.streamClients = this.streamClients.filter(item => item !== slot);
            slot.disconnected.abort();
          };
          client.on('close', remove);
          client.on('end', remove);
          client.on('error', remove);
        }).finally(() => {
          if (generation === this.configGen) this.streamConnecting = null;
        });
      }
      await waitForReady(this.streamConnecting, signal);
    }
    throw new Error('SSH connection changed during connect');
  }

  private releaseStreamSlot(slot: StreamSlot) {
    slot.activeChannels = Math.max(0, slot.activeChannels - 1);
    slot.lastUsedAt = Date.now();
    if (slot.draining && slot.activeChannels === 0 && this.streamClients.includes(slot)) {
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
      onStdinReady?: (io: { write: (data: string) => void; end: () => void }) => void;
    },
    attempt = 0,
  ): Promise<{ code: number; stderr: string }> {
    if (opts.signal?.aborted) {
      return { code: 130, stderr: 'Aborted by user' };
    }
    const generation = this.configGen;
    let targetSlot: StreamSlot;
    try {
      targetSlot = await this.acquireStream(opts.signal);
    } catch (err) {
      if (opts.signal?.aborted) return { code: 130, stderr: 'Aborted by user' };
      throw err;
    }
    if (opts.signal?.aborted || generation !== this.configGen) {
      this.releaseStreamSlot(targetSlot);
      return { code: 130, stderr: 'Aborted by user' };
    }

    try {
      return await new Promise((resolve, reject) => {
        let finished = false;
        let channel: ClientChannel | undefined;
        let stderr = '';
        const disconnected = targetSlot.disconnected.signal;
        const cleanup = () => {
          finished = true;
          clearTimeout(openTimer);
          opts.signal?.removeEventListener('abort', onAbort);
          disconnected.removeEventListener('abort', onDisconnect);
        };
        const onAbort = () => {
          cleanup();
          try { channel?.signal('INT'); } catch {}
          try { channel?.close(); channel?.destroy(); } catch {}
          resolve({ code: 130, stderr: stderr || 'Aborted by user' });
        };
        const onDisconnect = () => {
          if (generation !== this.configGen) return onAbort();
          cleanup();
          // The command may already be executing. Never replay an ambiguous launch.
          resolve({ code: -1, stderr: stderr || 'SSH transport disconnected' });
        };
        const openTimer = setTimeout(() => {
          targetSlot.draining = true;
          cleanup();
          reject(new Error('SSH channel timeout before agent startup'));
        }, 15_000);
        if (disconnected.aborted) return onDisconnect();
        disconnected.addEventListener('abort', onDisconnect, { once: true });
        opts.signal?.addEventListener('abort', onAbort, { once: true });

        const opened = (err: Error | undefined, stream: ClientChannel) => {
          clearTimeout(openTimer);
          if (err) {
            if (finished) return;
            cleanup();
            return reject(err);
          }
          if (finished) {
            stream.on('error', () => {});
            try { stream.signal('INT'); } catch {}
            try { stream.close(); stream.destroy(); } catch {}
            return;
          }
          channel = stream;
          let buf = '';
          let errBytes = 0;
          const outDec = new StringDecoder('utf8');
          const errDec = new StringDecoder('utf8');

          const emitSafeLine = (line: string) => {
            if (finished || generation !== this.configGen) return;
            try {
              opts.onStdoutLine(line);
            } catch {
              // Never let a parser callback exception leak the SSH slot
            }
          };

          stream.on('error', (sErr: Error) => {
            if (finished) return;
            cleanup();
            resolve({ code: -1, stderr: stderr || sErr.message });
          });
          stream.stderr.on('error', () => {});

          stream.on('data', (d: Buffer) => {
            if (finished || generation !== this.configGen) return;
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
            if (finished || generation !== this.configGen) return;
            const text = errDec.write(d);
            if (errBytes < MAX_EXEC_BUFFER_BYTES) {
              stderr += text;
              errBytes += d.length;
            }
            try { opts.onStderrChunk?.(text); } catch {}
          });

          stream.on('close', (code: number | null) => {
            if (finished) return;
            buf += outDec.end();
            stderr += errDec.end();
            if (buf.trim()) emitSafeLine(buf.trim());
            cleanup();
            try {
              stream.destroy();
            } catch {}
            resolve({ code: code ?? -1, stderr });
          });

          if (opts.onStdinReady && typeof stream.write === 'function') {
            const safeWrite = (data: string) => {
              if (finished || generation !== this.configGen || stream.destroyed || !stream.writable) return;
              try {
                stream.write(data);
              } catch {}
            };
            const safeEnd = () => {
              if (finished || stream.destroyed || !stream.writable) return;
              try {
                stream.end();
              } catch {}
            };
            try {
              opts.onStdinReady({ write: safeWrite, end: safeEnd });
            } catch {}
          } else if (opts.stdin !== undefined) {
            try {
              stream.end(opts.stdin);
            } catch {}
          }
        };
        try {
          targetSlot.client.exec(cmd, opened);
        } catch (err) {
          cleanup();
          reject(err);
        }
      });
    } catch (err) {
      if (generation === this.configGen && isRecoverableChannelOrSocketError(err)) {
        targetSlot.draining = true;
        if (attempt === 0 && !opts.signal?.aborted) return this.execStream(cmd, opts, 1);
      }
      throw err;
    } finally {
      // ssh2 can also throw synchronously before invoking its channel callback.
      this.releaseStreamSlot(targetSlot);
    }
  }

  /**
   * Open an SFTP session on the dedicated stream pool so large file downloads
   * (e.g. multi-hundred-MB archives) and inline images never block control execQueue probes.
   */
  public async openSftp(attempt = 0, signal?: AbortSignal): Promise<{ sftp: SFTPWrapper; release: () => void }> {
    const generation = this.configGen;
    const targetSlot = await this.acquireStream(signal);
    try {
      if (generation !== this.configGen) throw new Error('SSH connection changed during connect');
      const sftp = await new Promise<SFTPWrapper>((resolve, reject) => {
        const disconnected = targetSlot.disconnected.signal;
        let finished = false;
        const cleanup = () => {
          finished = true;
          clearTimeout(timer);
          signal?.removeEventListener('abort', stop);
          disconnected.removeEventListener('abort', stop);
        };
        const stop = () => {
          cleanup();
          reject(signal?.reason ?? new Error('SSH connection changed during SFTP open'));
        };
        const timer = setTimeout(() => {
          targetSlot.draining = true;
          cleanup();
          reject(new Error('SSH SFTP channel timeout'));
        }, 15_000);
        if (signal?.aborted || disconnected.aborted) return stop();
        signal?.addEventListener('abort', stop, { once: true });
        disconnected.addEventListener('abort', stop, { once: true });
        try {
          targetSlot.client.sftp((err, handle) => {
            if (finished) {
              try { handle?.end(); } catch {}
              return;
            }
            cleanup();
            if (err) reject(err);
            else resolve(handle);
          });
        } catch (err) {
          cleanup();
          reject(err);
        }
      });
      if (generation !== this.configGen) {
        try {
          sftp.end();
        } catch {}
        throw new Error('SSH connection changed during connect');
      }
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        try {
          sftp.end();
        } catch {}
        this.releaseStreamSlot(targetSlot);
      };
      return { sftp, release };
    } catch (err) {
      const recoverable = generation === this.configGen && isRecoverableChannelOrSocketError(err);
      if (recoverable) targetSlot.draining = true;
      this.releaseStreamSlot(targetSlot);
      if (recoverable && attempt === 0 && !signal?.aborted) return this.openSftp(1, signal);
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
    for (const job of this.execQueue.splice(0)) {
      job.dequeue?.();
      job.reject(new Error('SSH connection removed'));
    }
    this.controlConnecting = null;
    if (this.idleReaper) {
      clearInterval(this.idleReaper);
      this.idleReaper = null;
    }
    for (const client of this.controlUsers.keys()) {
      if (client !== this.controlClient) {
        try { client.end(); } catch {}
      }
    }
    if (this.controlClient) {
      try {
        this.controlClient.end();
      } catch {}
      this.controlClient = null;
    }
    for (const p of this.streamClients) {
      p.disconnected.abort();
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
