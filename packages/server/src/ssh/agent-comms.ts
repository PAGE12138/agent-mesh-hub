import { SshNodeConnection, shellQuote } from './node-pool.js';
import { encodePowerShell, extractMarkedJson, psSingleQuote } from './windows-ps.js';

export function posixPathExpr(rawPath: string): string {
  const clean = (rawPath || '').trim() || '~';
  if (clean === '~') return '"$HOME"';
  if (clean.startsWith('~/')) return `"$HOME"/${shellQuote(clean.slice(2))}`;
  return shellQuote(clean);
}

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
  winNode = false,
) {
  const bounded = Math.min(180_000, Math.max(2000, timeoutMs));
  if (winNode) {
    const cd = cwd
      ? `$t = ${psSingleQuote(cwd)}; if ($t -eq '~') { $t = $env:USERPROFILE } elseif ($t.StartsWith('~/') -or $t.StartsWith('~\\')) { $t = Join-Path $env:USERPROFILE $t.Substring(2) }; Set-Location -LiteralPath $t\n`
      : '';
    return conn.exec(encodePowerShell(`${cd}${command}`), { timeoutMs: bounded });
  }
  const fullCmd = cwd ? `cd ${posixPathExpr(cwd)} && ${command}` : command;
  return conn.exec(fullCmd, { timeoutMs: bounded });
}

export async function fastRemoteWriteFile(
  conn: SshNodeConnection,
  remotePath: string,
  content: string,
  winNode = false,
) {
  if (winNode) {
    const ps = `
$p = ${psSingleQuote(remotePath)}
if ($p.StartsWith('~/') -or $p.StartsWith('~\\')) { $p = Join-Path $env:USERPROFILE $p.Substring(2) }
$dir = Split-Path -Parent $p
if ($dir -and -not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
$raw = [Console]::In.ReadToEnd()
$utf8 = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($p, $raw, $utf8)
`;
    const res = await conn.exec(encodePowerShell(ps, false), { stdin: content, timeoutMs: 15_000 });
    if (res.code !== 0) {
      throw new Error(`Write file failed (${res.code}): ${res.stderr}`);
    }
    return;
  }
  const targetExpr = posixPathExpr(remotePath);
  const res = await conn.exec(
    `TARGET=${targetExpr}; DIR=$(dirname "$TARGET"); mkdir -p "$DIR" && TMP="$TARGET.tmp.$$" && cat > "$TMP" && mv -f "$TMP" "$TARGET"`,
    {
      stdin: content,
      timeoutMs: 15_000,
    },
  );
  if (res.code !== 0) {
    throw new Error(`Write file failed (${res.code}): ${res.stderr}`);
  }
}

export async function fastRemoteReadFile(
  conn: SshNodeConnection,
  remotePath: string,
  maxBytes = 120_000,
  winNode = false,
) {
  if (winNode) {
    const ps = `
$p = ${psSingleQuote(remotePath)}
if ($p.StartsWith('~/') -or $p.StartsWith('~\\')) { $p = Join-Path $env:USERPROFILE $p.Substring(2) }
if (-not (Test-Path -LiteralPath $p -PathType Leaf)) { throw "File not found: $p" }
$raw = [System.IO.File]::ReadAllText($p, [System.Text.Encoding]::UTF8)
if ($raw.Length -gt ${maxBytes}) { $raw = $raw.Substring(0, ${maxBytes}) }
Write-Output ('AGENTHUB_JSON:' + (@{ content = $raw } | ConvertTo-Json -Compress))
`;
    const res = await conn.exec(encodePowerShell(ps, false), { timeoutMs: 10_000 });
    const parsed = extractMarkedJson<{ content: string }>(res.stdout);
    if (!parsed) throw new Error(res.stderr || `Read file failed (${res.code})`);
    return parsed.content;
  }
  const res = await conn.exec(`head -c ${maxBytes} ${posixPathExpr(remotePath)}`, { timeoutMs: 10_000 });
  if (res.code !== 0) {
    throw new Error(`Read file failed (${res.code}): ${res.stderr}`);
  }
  return res.stdout;
}
