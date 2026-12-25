import { randomBytes } from 'node:crypto';
import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import type { ClientChannel } from 'ssh2';
import { WebSocketServer, type WebSocket } from 'ws';
import type { NodeRecord, TerminalSessionSummary } from '@agenthub/shared';
import type { HubStore } from '../db/store.js';
import type { SshPoolManager } from '../ssh/node-pool.js';
import { shellQuote } from '../ssh/node-pool.js';
import { isWindowsNode } from '../ssh/windows-ps.js';
import { isBlockedClientIp } from '../config.js';

const MAX_TERMINAL_SESSIONS = 24;
const MAX_SCROLLBACK_CHARS = 96_000;
const MAX_IDLE_EXITED_MS = 30 * 60 * 1000;
const MAX_IDLE_DETACHED_MS = 12 * 60 * 60 * 1000;
const TERMINAL_GC_INTERVAL_MS = 5 * 60 * 1000;

interface LiveTerminalSession {
  generation: number;
  cancelCd?: () => void;
  id: string;
  nodeId: string;
  nodeName: string;
  cwd: string;
  title: string;
  cols: number;
  rows: number;
  status: 'connecting' | 'running' | 'exited' | 'error';
  exitCode: number | null;
  error: string | null;
  createdAt: number;
  lastActiveAt: number;
  scrollback: string;
  stream: ClientChannel | null;
  closeSsh: (() => void) | null;
  clients: Set<WebSocket>;
  decoder: StringDecoder;
}

function buildInitialCdCommand(cwd: string, winNode: boolean): string | null {
  const clean = String(cwd || '').trim();
  if (!clean || clean === '~' || clean === '$HOME') return null;
  if (winNode) {
    const winPath = clean.replace(/\//g, '\\').replace(/"/g, '');
    return `cd /d "${winPath}" && cls\r`;
  }
  const targetExpr = clean.startsWith('~/')
    ? `"$HOME/${clean.slice(2).replace(/(["\\$`])/g, '\\$1')}"`
    : shellQuote(clean);
  // Leading space avoids polluting bash history when HISTCONTROL=ignorespace/ignoreboth
  return ` cd ${targetExpr} 2>/dev/null; clear\n`;
}

function buildSyncCdCommand(cwd: string, winNode: boolean): string {
  const clean = String(cwd || '').trim();
  if (!clean || clean === '~' || clean === '$HOME') {
    return winNode ? 'cd /d "%USERPROFILE%"\r' : ' cd ~\n';
  }
  if (winNode) {
    const winPath = clean.replace(/\//g, '\\').replace(/"/g, '');
    return `cd /d "${winPath}"\r`;
  }
  const targetExpr = clean.startsWith('~/')
    ? `"$HOME/${clean.slice(2).replace(/(["\\$`])/g, '\\$1')}"`
    : shellQuote(clean);
  return ` cd ${targetExpr}\n`;
}

export class TerminalManager {
  private readonly sessions = new Map<string, LiveTerminalSession>();
  private wss: WebSocketServer | null = null;
  private gcTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly store: HubStore,
    private readonly pools: SshPoolManager,
  ) {
    this.gcTimer = setInterval(() => this.gcIdleSessions(), TERMINAL_GC_INTERVAL_MS);
    this.gcTimer.unref?.();
  }

  private gcIdleSessions() {
    const now = Date.now();
    for (const s of Array.from(this.sessions.values())) {
      if (s.clients.size > 0) continue;
      const idleMs = now - s.lastActiveAt;
      if ((s.status === 'exited' || s.status === 'error') && idleMs > MAX_IDLE_EXITED_MS) {
        this.close(s.id);
      } else if (s.status === 'running' && idleMs > MAX_IDLE_DETACHED_MS) {
        this.close(s.id);
      }
    }
  }

  private toSummary(s: LiveTerminalSession): TerminalSessionSummary {
    return {
      id: s.id,
      nodeId: s.nodeId,
      nodeName: s.nodeName,
      cwd: s.cwd,
      title: s.title,
      cols: s.cols,
      rows: s.rows,
      status: s.status,
      exitCode: s.exitCode,
      error: s.error,
      createdAt: s.createdAt,
      lastActiveAt: s.lastActiveAt,
    };
  }

  private appendScrollback(s: LiveTerminalSession, chunk: string) {
    if (!chunk) return;
    s.scrollback += chunk;
    if (s.scrollback.length > MAX_SCROLLBACK_CHARS) {
      s.scrollback = s.scrollback.slice(s.scrollback.length - MAX_SCROLLBACK_CHARS);
    }
  }

  private broadcast(s: LiveTerminalSession, payload: unknown) {
    const raw = JSON.stringify(payload);
    for (const ws of s.clients) {
      if (ws.readyState === 1) {
        try {
          ws.send(raw);
        } catch {}
      }
    }
  }

  list(): TerminalSessionSummary[] {
    return Array.from(this.sessions.values())
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((s) => this.toSummary(s));
  }

  get(id: string): TerminalSessionSummary | null {
    const s = this.sessions.get(id);
    return s ? this.toSummary(s) : null;
  }

  private async attachRemoteShell(s: LiveTerminalSession, node: NodeRecord) {
    const generation = ++s.generation;
    s.cancelCd?.();
    if (s.closeSsh) {
      const close = s.closeSsh;
      s.closeSsh = null;
      s.stream = null;
      try {
        close();
      } catch {}
    }

    s.status = 'connecting';
    s.exitCode = null;
    s.error = null;
    s.decoder = new StringDecoder('utf8');
    this.broadcast(s, { type: 'status', session: this.toSummary(s) });

    const winNode = isWindowsNode(node);
    try {
      const { stream, close } = await this.pools.get(node).openShell({
        cols: s.cols,
        rows: s.rows,
        term: 'xterm-256color',
      });

      // Session might have been deleted while connecting
      if (s.generation !== generation || !this.sessions.has(s.id)) {
        close();
        return;
      }

      s.stream = stream;
      s.closeSsh = close;
      s.status = 'running';
      s.lastActiveAt = Date.now();
      this.broadcast(s, { type: 'status', session: this.toSummary(s) });

      let sentInitialCd = false;
      const initialDir = s.cwd;
      const cdCmd = buildInitialCdCommand(initialDir, winNode);
      const triggerCdOnce = () => {
        if (sentInitialCd || !cdCmd || s.stream !== stream || s.status !== 'running' || s.cancelCd || s.cwd !== initialDir) return;
        sentInitialCd = true;
        try {
          stream.write(cdCmd);
        } catch {}
      };
      const cdTimer = cdCmd ? setTimeout(triggerCdOnce, 450) : null;

      stream.on('data', (buf: Buffer) => {
        if (s.stream !== stream) return;
        if (cdCmd && !sentInitialCd) {
          if (cdTimer) clearTimeout(cdTimer);
          setTimeout(triggerCdOnce, 80);
        }
        const text = s.decoder.write(buf);
        if (!text) return;
        s.lastActiveAt = Date.now();
        this.appendScrollback(s, text);
        this.broadcast(s, { type: 'output', data: text });
      });

      stream.stderr?.on('data', (buf: Buffer) => {
        if (s.stream !== stream) return;
        const text = buf.toString('utf8');
        if (!text) return;
        s.lastActiveAt = Date.now();
        this.appendScrollback(s, text);
        this.broadcast(s, { type: 'output', data: text });
      });

      stream.on('exit', (code?: number | null) => {
        if (s.stream !== stream) return;
        // SSH can deliver buffered output between process exit and channel close.
        s.cancelCd?.();
        s.status = 'exited';
        s.exitCode = typeof code === 'number' ? code : 0;
        this.broadcast(s, { type: 'status', session: this.toSummary(s) });
      });

      stream.on('close', () => {
        if (cdTimer) clearTimeout(cdTimer);
        if (s.stream !== stream) return;
        s.cancelCd?.();
        const tail = s.decoder.end();
        if (tail) {
          this.appendScrollback(s, tail);
          this.broadcast(s, { type: 'output', data: tail });
        }
        s.stream = null;
        s.closeSsh = null;
        s.status = 'exited';
        s.lastActiveAt = Date.now();
        this.broadcast(s, { type: 'exit', code: s.exitCode, session: this.toSummary(s) });
      });

      stream.on('error', (err: Error) => {
        if (cdTimer) clearTimeout(cdTimer);
        if (s.stream !== stream) return;
        s.cancelCd?.();
        s.error = err.message || 'SSH 终端连接异常';
        s.status = 'error';
        s.stream = null;
        s.closeSsh = null;
        close();
        this.broadcast(s, { type: 'status', session: this.toSummary(s) });
      });
    } catch (err) {
      if (s.generation !== generation || !this.sessions.has(s.id)) return;
      s.status = 'error';
      s.error = err instanceof Error ? err.message : String(err);
      const errLine = `\r\n\x1b[31m[终端连接失败] ${s.error}\x1b[0m\r\n`;
      this.appendScrollback(s, errLine);
      this.broadcast(s, { type: 'output', data: errLine });
      this.broadcast(s, { type: 'status', session: this.toSummary(s) });
    }
  }

  async create(opts: {
    nodeId: string;
    cwd?: string;
    cols?: number;
    rows?: number;
    title?: string;
  }): Promise<TerminalSessionSummary> {
    if (this.sessions.size >= MAX_TERMINAL_SESSIONS) {
      throw new Error(`最多同时开启 ${MAX_TERMINAL_SESSIONS} 个终端会话，请先关闭不用的标签`);
    }
    const node = this.store.getNode(opts.nodeId);
    if (!node) throw new Error('目标设备不存在');

    const id = `term-${randomBytes(4).toString('hex')}`;
    const cwd = (opts.cwd || '~').trim() || '~';
    const shortDir = cwd === '~' ? '~' : cwd.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || cwd;
    const title = (opts.title || '').trim() || shortDir;
    const now = Date.now();

    const session: LiveTerminalSession = {
      generation: 0,
      id,
      nodeId: node.id,
      nodeName: node.name,
      cwd,
      title,
      cols: Math.max(20, Math.min(400, Math.floor(opts.cols || 100))),
      rows: Math.max(8, Math.min(160, Math.floor(opts.rows || 28))),
      status: 'connecting',
      exitCode: null,
      error: null,
      createdAt: now,
      lastActiveAt: now,
      scrollback: '',
      stream: null,
      closeSsh: null,
      clients: new Set(),
      decoder: new StringDecoder('utf8'),
    };
    this.sessions.set(id, session);
    void this.attachRemoteShell(session, node);
    return this.toSummary(session);
  }

  async reconnect(id: string, opts?: { cols?: number; rows?: number }): Promise<TerminalSessionSummary> {
    const s = this.sessions.get(id);
    if (!s) throw new Error('终端会话不存在');
    const node = this.store.getNode(s.nodeId);
    if (!node) throw new Error('目标设备不存在');
    s.nodeName = node.name;
    if (opts?.cols) s.cols = Math.max(20, Math.min(400, Math.floor(opts.cols)));
    if (opts?.rows) s.rows = Math.max(8, Math.min(160, Math.floor(opts.rows)));
    s.scrollback = '';
    void this.attachRemoteShell(s, node);
    return this.toSummary(s);
  }

  write(id: string, data: string) {
    const s = this.sessions.get(id);
    if (!s || !s.stream || s.status !== 'running') return;
    s.lastActiveAt = Date.now();
    try {
      s.stream.write(data);
    } catch {}
  }

  resize(id: string, cols: number, rows: number) {
    const s = this.sessions.get(id);
    if (!s) return;
    const nextCols = Math.max(20, Math.min(400, Math.floor(cols) || s.cols));
    const nextRows = Math.max(8, Math.min(160, Math.floor(rows) || s.rows));
    if (nextCols === s.cols && nextRows === s.rows) return;
    s.cols = nextCols;
    s.rows = nextRows;
    if (s.stream && s.status === 'running') {
      try {
        s.stream.setWindow(nextRows, nextCols, 0, 0);
      } catch {}
    }
  }

  async cd(id: string, cwd: string): Promise<TerminalSessionSummary> {
    const s = this.sessions.get(id);
    if (!s) throw new Error('终端会话不存在');
    const node = this.store.getNode(s.nodeId);
    const winNode = node ? isWindowsNode(node) : false;
    const clean = String(cwd || '~').trim() || '~';
    const shortDir = clean === '~' ? '~' : clean.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || clean;
    const stream = s.stream;
    if (!stream || s.status !== 'running') throw new Error('终端尚未连接');
    if (s.cancelCd) throw new Error('正在切换目录');
    const marker = 'ovis-cd-' + randomBytes(8).toString('hex');
    const command = buildSyncCdCommand(clean, winNode).trimEnd();
    const line = winNode
      ? command + ' && echo ' + marker + '\r'
      : command + " && printf '\\n%s\\n' " + shellQuote(marker) + '\n';
    await new Promise<void>((resolve, reject) => {
      let output = '';
      const finish = (err?: Error) => {
        clearTimeout(timer);
        stream.off('data', onData);
        s.cancelCd = undefined;
        if (err) reject(err);
        else resolve();
      };
      const onData = (buf: Buffer) => {
        output += buf.toString('utf8');
        // Match a standalone acknowledgement, never the echoed command.
        if (output.replace(/\r/g, '').split('\n').slice(0, -1).includes(marker)) finish();
        output = output.slice(-256);
      };
      const timer = setTimeout(() => finish(new Error('终端未确认目录切换')), 5000);
      s.cancelCd = () => finish(new Error('终端连接已变更'));
      stream.on('data', onData);
      try { stream.write(line); } catch { finish(new Error('终端写入失败')); }
    });
    if (s.stream !== stream || s.status !== 'running' || !this.sessions.has(id)) throw new Error('终端连接已变更');
    s.cwd = clean;
    s.title = shortDir;
    s.lastActiveAt = Date.now();
    const summary = this.toSummary(s);
    this.broadcast(s, { type: 'status', session: summary });
    return summary;
  }

  closeForNode(nodeId: string): number {
    let closed = 0;
    for (const s of Array.from(this.sessions.values())) {
      if (s.nodeId === nodeId && this.close(s.id)) {
        closed++;
      }
    }
    return closed;
  }

  close(id: string): boolean {
    const s = this.sessions.get(id);
    if (!s) return false;
    this.sessions.delete(id);
    s.cancelCd?.();
    if (s.closeSsh) {
      try {
        s.closeSsh();
      } catch {}
      s.closeSsh = null;
      s.stream = null;
    }
    for (const ws of s.clients) {
      try {
        ws.close(1000, 'Terminal closed');
      } catch {}
    }
    s.clients.clear();
    return true;
  }

  closeAll() {
    if (this.gcTimer) {
      clearInterval(this.gcTimer);
      this.gcTimer = null;
    }
    for (const id of Array.from(this.sessions.keys())) {
      this.close(id);
    }
    if (this.wss) {
      try {
        this.wss.close();
      } catch {}
      this.wss = null;
    }
  }

  attachWebSocketServer(server: HttpServer) {
    if (this.wss) return;
    const wss = new WebSocketServer({ noServer: true });
    this.wss = wss;

    server.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
      if (isBlockedClientIp(request.socket?.remoteAddress)) {
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
      const urlPath = (request.url || '').split('?')[0] || '';
      const match = urlPath.match(/^\/ws\/terminals\/([a-zA-Z0-9_-]+)$/);
      if (!match) return;

      const termId = match[1];
      const session = this.sessions.get(termId);
      if (!session) {
        socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      wss.handleUpgrade(request, socket, head, (ws) => {
        session.clients.add(ws);
        try {
          ws.send(JSON.stringify({ type: 'status', session: this.toSummary(session) }));
          if (session.scrollback) {
            ws.send(JSON.stringify({ type: 'replay', data: session.scrollback }));
          }
        } catch {}

        ws.on('message', (raw) => {
          try {
            const msg = JSON.parse(String(raw)) as {
              type?: string;
              data?: string;
              cols?: number;
              rows?: number;
            };
            if (msg.type === 'input' && typeof msg.data === 'string') {
              this.write(termId, msg.data);
            } else if (msg.type === 'resize' && typeof msg.cols === 'number' && typeof msg.rows === 'number') {
              this.resize(termId, msg.cols, msg.rows);
            }
          } catch {}
        });

        ws.on('close', () => {
          session.clients.delete(ws);
        });
        ws.on('error', () => {
          session.clients.delete(ws);
        });
      });
    });
  }
}
