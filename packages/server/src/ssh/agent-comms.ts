import { SshNodeConnection, shellQuote } from './node-pool.js';

/**
 * Inject live guidance/instruction into a running agent's tmux pane.
 * Uses tmux load-buffer via stdin + paste-buffer so UTF-8, Chinese, quotes,
 * and multi-line code snippets pass cleanly with zero shell-escaping bugs.
 */
export async function steerTmuxAgent(opts: {
  conn: SshNodeConnection;
  sessionName: string;
  instruction: string;
  interrupt?: boolean;
}) {
  const safeSession = shellQuote(opts.sessionName);
  const bufName = `steer-${Date.now()}`;
  const safeBuf = shellQuote(bufName);

  if (opts.interrupt) {
    await opts.conn.exec(`tmux -L agenthub send-keys -t ${safeSession} C-c`, { timeoutMs: 5000 });
    await new Promise((r) => setTimeout(r, 250));
  }

  const loadRes = await opts.conn.exec(`tmux -L agenthub load-buffer -b ${safeBuf} -`, {
    stdin: opts.instruction.trim(),
    timeoutMs: 8000,
  });
  if (loadRes.code !== 0) {
    throw new Error(`tmux load-buffer failed: ${loadRes.stderr || loadRes.stdout}`);
  }

  const pasteRes = await opts.conn.exec(
    `tmux -L agenthub paste-buffer -d -b ${safeBuf} -t ${safeSession} && tmux -L agenthub send-keys -t ${safeSession} Enter`,
    { timeoutMs: 8000 },
  );
  if (pasteRes.code !== 0) {
    throw new Error(`tmux paste/send failed (session ${opts.sessionName} may not exist): ${pasteRes.stderr}`);
  }
}

export async function captureTmuxTail(conn: SshNodeConnection, sessionName: string, lines = 120): Promise<string> {
  const safeLines = Math.max(10, Math.min(500, Math.floor(lines)));
  const res = await conn.exec(
    `tmux -L agenthub capture-pane -p -S -${safeLines} -t ${shellQuote(sessionName)}`,
    { timeoutMs: 8000 },
  );
  if (res.code !== 0) {
    throw new Error(`Cannot read session ${sessionName}: ${res.stderr || 'session not found'}`);
  }
  return res.stdout;
}

/**
 * Fast, pre-warmed SSH command execution on any EasyTier node (reuses pooled TCP connection).
 */
export async function fastRemoteExec(
  conn: SshNodeConnection,
  command: string,
  cwd?: string,
  timeoutMs = 30_000,
) {
  const fullCmd = cwd ? `cd ${shellQuote(cwd)} && ${command}` : command;
  return conn.exec(fullCmd, { timeoutMs: Math.min(180_000, Math.max(2000, timeoutMs)) });
}

export async function fastRemoteWriteFile(conn: SshNodeConnection, remotePath: string, content: string) {
  const safePath = shellQuote(remotePath);
  const res = await conn.exec(`mkdir -p "$(dirname ${safePath})" && cat > ${safePath}`, {
    stdin: content,
    timeoutMs: 15_000,
  });
  if (res.code !== 0) {
    throw new Error(`Write file failed (${res.code}): ${res.stderr}`);
  }
}

export async function fastRemoteReadFile(conn: SshNodeConnection, remotePath: string, maxBytes = 120_000) {
  const res = await conn.exec(`head -c ${maxBytes} ${shellQuote(remotePath)}`, { timeoutMs: 10_000 });
  if (res.code !== 0) {
    throw new Error(`Read file failed (${res.code}): ${res.stderr}`);
  }
  return res.stdout;
}
