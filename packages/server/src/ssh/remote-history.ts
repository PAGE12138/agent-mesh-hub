import type {
  AgentType,
  NodeRecord,
  RemoteSessionMessage,
  RemoteSessionSummary,
} from '@agenthub/shared';
import path from 'node:path';
import type { SFTPWrapper } from 'ssh2';
import type { SshNodeConnection } from './node-pool.js';
import { shellQuote } from './node-pool.js';
import { encodePowerShell, extractMarkedJson, isWindowsNode, psSingleQuote } from './windows-ps.js';

/**
 * Compact UTF-8 PowerShell encoder for file-inspection scripts on Windows.
 * Avoids the 8191-char cmd.exe command-line limit while guaranteeing UTF-8 Chinese output.
 */
function encodeWinUtf8Ps(script: string): string {
  const compact = script
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .join('\n');
  const full = `$ProgressPreference='SilentlyContinue'\n[Console]::OutputEncoding=[Text.Encoding]::UTF8\n$OutputEncoding=[Text.Encoding]::UTF8\n${compact}`;
  return encodePowerShell(full, false);
}

const POSIX_ENV_INIT =
  '[ -f "$HOME/.profile" ] && . "$HOME/.profile" 2>/dev/null || true; ' +
  'export PATH="$HOME/.local/bin:$HOME/.local/node/bin:$HOME/.npm-global/bin:/usr/local/bin:/opt/homebrew/bin:$PATH"; ' +
  'for d in "$HOME"/.nvm/versions/node/*/bin /home/*/.local/bin; do [ -d "$d" ] && export PATH="$d:$PATH"; done; ';

const PENGUIN_HOME_FALLBACK =
  'if [ ! -d "$HOME/.penguin/data" ]; then ' +
  'for d in /home/*/.penguin/data; do if [ -d "$d" ]; then export HOME="$(dirname "$(dirname "$d")")"; break; fi; done; ' +
  'fi; ';

function assertSafeSessionId(sessionId: string): string {
  const clean = sessionId.trim();
  if (!clean || clean.length > 160 || !/^[a-zA-Z0-9._-]+$/.test(clean) || clean.includes('..')) {
    throw new Error('无效的会话 ID');
  }
  return clean;
}

export function cleanUserPromptText(raw: string): string {
  let text = String(raw || '').replace(/^\uFEFF+/, '').trim();
  if (!text) return '';

  // Unwrap agy <USER_REQUEST>...</USER_REQUEST>; also handle truncated head slices missing the closing tag
  const userReqMatch = text.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/);
  if (userReqMatch) {
    text = userReqMatch[1].replace(/^\uFEFF+/, '').trim();
  } else if (text.startsWith('<USER_REQUEST>')) {
    text = text.slice('<USER_REQUEST>'.length).replace(/^\uFEFF+/, '').trim();
  } else if (text.includes('<CONTEXT_SUMMARY>') || text.includes('<summary>')) {
    return '';
  }

  // Strip Ovis / AgentMesh Multi-Device Collaboration Context wrapper if present
  const ovisIdx = text.indexOf('# Ovis Multi-Device Collaboration Context');
  const meshIdx = ovisIdx !== -1 && ovisIdx <= 4 ? ovisIdx : text.indexOf('# AgentMesh Multi-Device Collaboration Context');
  if (meshIdx !== -1 && meshIdx <= 4) {
    const sepIdx = text.indexOf('\n---\n', meshIdx);
    const crlfSepIdx = sepIdx === -1 ? text.indexOf('\r\n---\r\n', meshIdx) : sepIdx;
    if (crlfSepIdx !== -1) {
      const skipLen = sepIdx !== -1 ? 5 : 7;
      let rest = text.slice(crlfSepIdx + skipLen).trim();
      if (rest.startsWith('User Request:\n')) {
        rest = rest.slice('User Request:\n'.length).trim();
      } else if (rest.startsWith('User Request:\r\n')) {
        rest = rest.slice('User Request:\r\n'.length).trim();
      } else if (rest.startsWith('User Request:')) {
        rest = rest.slice('User Request:'.length).trim();
      }
      text = rest;
    }
  }

  // Strip prior_conversation_history / compacted_context_summary replay wrappers if present
  for (const tag of ['prior_conversation_history', 'compacted_context_summary']) {
    const closeTag = `</${tag}>`;
    const endIdx = text.indexOf(closeTag);
    if (text.startsWith(`<${tag}>`) && endIdx !== -1) {
      let rest = text.slice(endIdx + closeTag.length).trim();
      const recentEnd = rest.indexOf('</recent_messages_after_compaction>');
      if (rest.startsWith('<recent_messages_after_compaction>') && recentEnd !== -1) {
        rest = rest.slice(recentEnd + '</recent_messages_after_compaction>'.length).trim();
      }
      if (rest.startsWith('Current User Request:\n')) {
        rest = rest.slice('Current User Request:\n'.length).trim();
      } else if (rest.startsWith('Current User Request:')) {
        rest = rest.slice('Current User Request:'.length).trim();
      }
      text = rest;
    }
  }
  // Strip explicit central skill invocation directive wrapper if present
  const skMatch = text.match(/^\[用户通过斜杠命令主动调用了以下中央 Skill[\s\S]*?\]\s*\n\n([\s\S]*)$/);
  if (skMatch) {
    text = skMatch[1].trim();
  }

  return text.trim();
}

function isSyntheticUserBlock(text: string): boolean {
  const t = text.trim();
  if (!t) return true;
  const syntheticPrefixes = [
    '<environment_context>',
    '<skills_instructions>',
    '<permissions instructions>',
    '<collaboration_mode>',
    '<user_instructions>',
    '<turn_aborted>',
    '<local-command-caveat>',
    '<local-command-stdout>',
    '<command-name>',
    '<system-reminder>',
    '<CONTEXT_SUMMARY>',
    '<summary>',
    '# AGENTS.md instructions',
    'Another language model started to solve this problem',
    'This session is being continued from a previous conversation',
    'The following is a summary of the conversation',
    'A summary of the conversation so far',
    'Here is a summary of the conversation',
    'Conversation summary:',
    'Summary of the previous conversation',
  ];
  if (syntheticPrefixes.some((p) => t.startsWith(p))) return true;
  // Detect mid-string compaction handoff boilerplate injected by CLI agents
  if (
    t.includes('This session is being continued from a previous conversation that ran out of context') ||
    t.includes('Another language model started to solve this problem and produced a summary') ||
    t.includes('<CONTEXT_SUMMARY>')
  ) {
    return true;
  }
  return false;
}

function mergeAssistantTurns(rawMessages: RemoteSessionMessage[]): RemoteSessionMessage[] {
  const out: RemoteSessionMessage[] = [];
  for (const m of rawMessages) {
    const cleaned = m.role === 'user' ? cleanUserPromptText(m.content) : m.content.trim();
    if (!cleaned) continue;
    if (isSyntheticUserBlock(cleaned)) continue;
    const prev = out[out.length - 1];
    if (m.role === 'assistant' && prev && prev.role === 'assistant') {
      prev.content = `${prev.content}\n\n${cleaned}`;
      if (!prev.model && m.model) prev.model = m.model;
      if (m.createdAt > prev.createdAt) prev.createdAt = m.createdAt;
    } else {
      out.push({
        role: m.role,
        content: cleaned,
        ...(m.model ? { model: m.model } : {}),
        createdAt: m.createdAt || Date.now(),
      });
    }
  }
  return out;
}

function parseTimestamp(val: unknown): number {
  if (typeof val === 'number' && Number.isFinite(val)) {
    return val < 1e12 ? Math.floor(val * 1000) : Math.floor(val);
  }
  if (typeof val === 'string' && val.trim()) {
    const trimmed = val.trim();
    // Handle agy 'YYYY-MM-DD HH:MM' format
    const normalized = /^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}$/.test(trimmed)
      ? trimmed.replace(' ', 'T') + ':00'
      : trimmed;
    const ms = Date.parse(normalized);
    if (Number.isFinite(ms)) return ms;
  }
  return 0;
}

async function resolvePosixHome(conn: SshNodeConnection): Promise<string> {
  const res = await conn.exec(`printf '%s\n' "$HOME"`, { timeoutMs: 6000 });
  return res.stdout.split('\n').map((l) => l.trim()).filter(Boolean).pop()?.replace(/\/+$/, '') || '/root';
}

async function mapConcurrent<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  let nextIdx = 0;
  const workerCount = Math.max(1, Math.min(concurrency, items.length));
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (true) {
        const idx = nextIdx++;
        if (idx >= items.length) break;
        results[idx] = await fn(items[idx]);
      }
    }),
  );
  return results;
}

function sftpReadSlice(sftp: SFTPWrapper, filePath: string, maxBytes: number, fromEnd = false): Promise<string | null> {
  return new Promise((resolve) => {
    sftp.stat(filePath, (stErr, stats) => {
      if (stErr || !stats) return resolve(null);
      const total = Number(stats.size || 0);
      if (total <= 0) return resolve('');
      const readLen = Math.min(total, maxBytes);
      const offset = fromEnd && total > maxBytes ? total - maxBytes : 0;
      sftp.open(filePath, 'r', (openErr, handle) => {
        if (openErr || !handle) return resolve(null);
        const buf = Buffer.allocUnsafe(readLen);
        let filled = 0;
        const readChunk = () => {
          const want = Math.min(65_536, readLen - filled);
          if (want <= 0) {
            sftp.close(handle, () => resolve(buf.subarray(0, filled).toString('utf8').replace(/^\uFEFF/, '')));
            return;
          }
          sftp.read(handle, buf, filled, want, offset + filled, (rErr, bytesRead) => {
            if (rErr || !bytesRead || bytesRead <= 0) {
              sftp.close(handle, () => resolve(buf.subarray(0, filled).toString('utf8').replace(/^\uFEFF/, '')));
              return;
            }
            filled += bytesRead;
            readChunk();
          });
        };
        readChunk();
      });
    });
  });
}

async function listPosixFilesByMtime(
  conn: SshNodeConnection,
  findExpr: string,
  limit: number,
  timeoutMs = 10_000,
): Promise<Array<{ mtimeMs: number; filePath: string }>> {
  // Zero-python3 pure POSIX find sorted by mtime DESC (immune to [gpu-queue] wrappers)
  const cmd =
    `(${findExpr} -printf '%T@\t%p\n' 2>/dev/null || ` +
    `${findExpr} -exec stat -f '%m\t%N' {} + 2>/dev/null) | sort -rn | head -n ${limit}`;
  const res = await conn.exec(cmd, { timeoutMs });
  const out: Array<{ mtimeMs: number; filePath: string }> = [];
  for (const raw of res.stdout.split(/\r?\n/)) {
    const tab = raw.indexOf('\t');
    if (tab <= 0) continue;
    const sec = Number(raw.slice(0, tab).trim());
    const fp = raw.slice(tab + 1).trim();
    if (!fp) continue;
    out.push({ mtimeMs: Number.isFinite(sec) && sec > 0 ? Math.floor(sec * 1000) : Date.now(), filePath: fp });
  }
  return out;
}

function parseAgyTableOutput(stdout: string, nodeId: string, limit: number): RemoteSessionSummary[] {
  const sessions: RemoteSessionSummary[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('ID ') || line.startsWith('---')) continue;
    // UUID  SIZE  YYYY-MM-DD HH:MM  STATUS  TITLE...
    const match = line.match(
      /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\s+(\S+)\s+(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2})\s+(\S+)\s*(.*)$/i,
    );
    if (!match) continue;
    const [, sessionId, sizeLabel, modified, , rawTitle] = match;
    const title = (rawTitle || '').trim() || `会话 ${sessionId.slice(0, 8)}`;
    sessions.push({
      sessionId,
      nodeId,
      agent: 'agy',
      title,
      cwd: '~',
      updatedAt: parseTimestamp(modified) || Date.now(),
      sizeLabel,
    });
    if (sessions.length >= limit) break;
  }
  return sessions;
}

function parsePenguinList(stdout: string, nodeId: string, limit: number): RemoteSessionSummary[] {
  const start = stdout.indexOf('[');
  const end = stdout.lastIndexOf(']');
  if (start === -1 || end === -1 || end <= start) return [];
  const raw = JSON.parse(stdout.slice(start, end + 1)) as Array<Record<string, unknown>>;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item) => item && typeof item.sessionId === 'string' && !item.archived)
    .map((item) => {
      const provider = typeof item.provider === 'string' ? item.provider.trim() : '';
      const modelId = typeof item.modelId === 'string' ? item.modelId.trim() : '';
      const compositeModel = provider && modelId ? `${provider}::${modelId}` : modelId;
      return {
        sessionId: String(item.sessionId),
        nodeId,
        agent: 'penguin' as const,
        title: String(item.title || '').trim() || `Penguin 会话 ${String(item.sessionId).slice(-8)}`,
        cwd: String(item.workspace || '~').trim() || '~',
        model: compositeModel || undefined,
        updatedAt: parseTimestamp(item.lastActiveAt || item.createdAt) || Date.now(),
      };
    })
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, limit);
}

function parsePenguinLog(stdout: string): RemoteSessionMessage[] {
  const start = stdout.indexOf('[');
  const end = stdout.lastIndexOf(']');
  if (start === -1 || end === -1 || end <= start) return [];
  const raw = JSON.parse(stdout.slice(start, end + 1)) as Array<Record<string, unknown>>;
  if (!Array.isArray(raw)) return [];
  const msgs: RemoteSessionMessage[] = [];
  for (const item of raw) {
    if (item?.type !== 'model_msg') continue;
    const payload = item.payload as Record<string, unknown> | undefined;
    if (!payload || payload.type !== 'text') continue;
    const role = payload.role === 'user' || payload.role === 'assistant' ? payload.role : null;
    if (!role) continue;
    const text = typeof payload.text === 'string' ? payload.text : '';
    if (!text.trim()) continue;
    msgs.push({
      role,
      content: text,
      createdAt: parseTimestamp(item.timestamp) || Date.now(),
    });
  }
  return mergeAssistantTurns(msgs);
}

// ============================================================
// LIST REMOTE SESSIONS
// ============================================================

export async function listRemoteAgentSessions(
  node: NodeRecord,
  agent: AgentType,
  conn: SshNodeConnection,
  limit = 30,
): Promise<RemoteSessionSummary[]> {
  const safeLimit = Math.max(1, Math.min(80, Math.floor(limit) || 30));
  const winNode = isWindowsNode(node);

  // ---------- AGY ----------
  if (agent === 'agy') {
    if (winNode) {
      const res = await conn.exec(
        encodePowerShell(`agy conversations list --sort age --limit ${safeLimit}`),
        { timeoutMs: 15_000 },
      );
      const fromCli = parseAgyTableOutput(res.stdout, node.id, safeLimit);
      if (fromCli.length > 0) return fromCli;

      // Fallback: scan transcript.jsonl directories on Windows
      const ps = `
$root = Join-Path $env:USERPROFILE '.gemini\\antigravity-cli\\brain'
$list = New-Object System.Collections.ArrayList
if (Test-Path $root) {
  $dirs = Get-ChildItem -Path $root -Directory -ErrorAction SilentlyContinue | Sort-Object LastWriteTimeUtc -Descending | Select-Object -First ${safeLimit}
  foreach ($d in $dirs) {
    $tf = Join-Path $d.FullName '.system_generated\\logs\\transcript.jsonl'
    if (Test-Path $tf) {
      $fi = Get-Item $tf
      $title = ''
      foreach ($line in [System.IO.File]::ReadLines($tf, [System.Text.Encoding]::UTF8)) {
        if ($line -match '"USER_INPUT"') {
          try {
            $obj = $line | ConvertFrom-Json
            if ($obj.type -eq 'USER_INPUT' -and $obj.content) { $title = [string]$obj.content; break }
          } catch {}
        }
      }
      [void]$list.Add(@{
        sessionId = $d.Name
        title = $title.Substring(0, [Math]::Min(4000, $title.Length))
        cwd = '~'
        updatedAt = [int64]([DateTimeOffset]$fi.LastWriteTimeUtc).ToUnixTimeMilliseconds()
        sourcePath = $tf
      })
    }
  }
}
Write-Output ('AGENTHUB_JSON:' + (@{ sessions = @($list) } | ConvertTo-Json -Depth 5 -Compress))
`;
      const fb = await conn.exec(encodeWinUtf8Ps(ps), { timeoutMs: 15_000 });
      const data = extractMarkedJson<{ sessions?: Array<Record<string, unknown>> }>(fb.stdout);
      return (Array.isArray(data?.sessions) ? data.sessions : []).map((s) => ({
        sessionId: String(s.sessionId),
        nodeId: node.id,
        agent: 'agy',
        title: cleanUserPromptText(String(s.title || '')).replace(/\s+/g, ' ').slice(0, 60) || `会话 ${String(s.sessionId).slice(0, 8)}`,
        cwd: String(s.cwd || '~'),
        updatedAt: Number(s.updatedAt) || Date.now(),
        sourcePath: typeof s.sourcePath === 'string' ? s.sourcePath : undefined,
      }));
    }

    // Prefer fast SFTP scan of transcript.jsonl directly (~300ms) instead of spawning the heavy
    // `agy conversations list` CLI first (which can take 15-23s on low-memory edge nodes).
    const home = await resolvePosixHome(conn);
    const brainRoot = `${home}/.gemini/antigravity-cli/brain`;
    const files = await listPosixFilesByMtime(
      conn,
      `find ${shellQuote(brainRoot)} -maxdepth 4 -type f -path '*/.system_generated/logs/transcript.jsonl'`,
      safeLimit,
    );
    if (files.length > 0) {
      const { sftp, release } = await conn.openSftp();
      try {
        const out = await mapConcurrent(files, 16, async (f): Promise<RemoteSessionSummary> => {
          const sid = path.posix.basename(path.posix.dirname(path.posix.dirname(path.posix.dirname(f.filePath))));
          const head = (await sftpReadSlice(sftp, f.filePath, 24_576)) || '';
          let title = '';
          for (const line of head.split(/\r?\n/)) {
            if (!line.includes('"USER_INPUT"')) continue;
            try {
              const o = JSON.parse(line) as { type?: string; content?: unknown };
              if (o.type === 'USER_INPUT' && typeof o.content === 'string') {
                const cleaned = cleanUserPromptText(o.content.slice(0, 4000));
                if (cleaned) {
                  title = cleaned;
                  break;
                }
              }
            } catch {}
          }
          return {
            sessionId: sid,
            nodeId: node.id,
            agent: 'agy',
            title: title.replace(/\s+/g, ' ').slice(0, 60) || `会话 ${sid.slice(0, 8)}`,
            cwd: '~',
            updatedAt: f.mtimeMs,
            sourcePath: f.filePath,
          };
        });
        if (out.length > 0) return out;
      } finally {
        release();
      }
    }

    const res = await conn.exec(
      `${POSIX_ENV_INIT}agy conversations list --sort age --limit ${safeLimit} < /dev/null`,
      { timeoutMs: 8_000 },
    );
    return parseAgyTableOutput(res.stdout, node.id, safeLimit);
  }

  // ---------- PENGUIN ----------
  if (agent === 'penguin') {
    if (winNode) {
      const res = await conn.exec(encodePowerShell(`penguin session ls --json`), { timeoutMs: 15_000 });
      return parsePenguinList(res.stdout, node.id, safeLimit);
    }
    const res = await conn.exec(
      `${POSIX_ENV_INIT}${PENGUIN_HOME_FALLBACK}penguin session ls --json < /dev/null`,
      { timeoutMs: 15_000 },
    );
    return parsePenguinList(res.stdout, node.id, safeLimit);
  }

  // ---------- CODEX ----------
  if (agent === 'codex') {
    if (winNode) {
      const ps = `
$root = Join-Path $env:USERPROFILE '.codex'
$idxMap = @{}
$idxFile = Join-Path $root 'session_index.jsonl'
if (Test-Path $idxFile) {
  foreach ($line in [System.IO.File]::ReadLines($idxFile, [System.Text.Encoding]::UTF8)) {
    if (-not $line.Trim()) { continue }
    try {
      $o = $line | ConvertFrom-Json
      if ($o.id) { $idxMap[[string]$o.id] = @{ title = [string]$o.thread_name; updatedAt = [string]$o.updated_at } }
    } catch {}
  }
}
$sessDir = Join-Path $root 'sessions'
$out = New-Object System.Collections.ArrayList
if (Test-Path $sessDir) {
  $files = Get-ChildItem -Path $sessDir -Recurse -Filter '*.jsonl' -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTimeUtc -Descending | Select-Object -First ${safeLimit}
  foreach ($fi in $files) {
    $sid = ''
    $cwd = '~'
    $model = ''
    $firstUser = ''
    $n = 0
    try {
      foreach ($line in [System.IO.File]::ReadLines($fi.FullName, [System.Text.Encoding]::UTF8)) {
        $n++
        if ($n -gt 45) { break }
        if (-not $line.Trim()) { continue }
        $o = $null
        try { $o = $line | ConvertFrom-Json } catch { continue }
        if ($o.type -eq 'session_meta' -and $o.payload) {
          if ($o.payload.id) { $sid = [string]$o.payload.id }
          elseif ($o.payload.session_id) { $sid = [string]$o.payload.session_id }
          if ($o.payload.cwd) { $cwd = [string]$o.payload.cwd }
        } elseif ($o.type -eq 'event_msg' -and $o.payload -and $o.payload.type -eq 'thread_settings_applied' -and $o.payload.thread_settings -and $o.payload.thread_settings.model) {
          $model = [string]$o.payload.thread_settings.model
        } elseif (-not $firstUser -and $o.type -eq 'response_item' -and $o.payload -and $o.payload.type -eq 'message' -and $o.payload.role -eq 'user') {
          $parts = @()
          foreach ($c in @($o.payload.content)) { if ($c.text) { $parts += [string]$c.text } }
          $t = ($parts -join "\n").Trim()
          if ($t -and -not ($t.StartsWith('<environment_context>') -or $t.StartsWith('<skills_instructions>') -or $t.StartsWith('<permissions') -or $t.StartsWith('# AGENTS.md'))) {
            $firstUser = $t.Substring(0, [Math]::Min(4000, $t.Length))
          }
        }
      }
    } catch {}
    if (-not $sid -and $fi.Name -match '([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\\.jsonl$') {
      $sid = $Matches[1]
    }
    if (-not $sid) { continue }
    $idxInfo = $idxMap[$sid]
    $title = if ($idxInfo -and $idxInfo.title) { $idxInfo.title } else { $firstUser }
    [void]$out.Add(@{
      sessionId = $sid
      title = $title
      cwd = $cwd
      model = $model
      updatedAt = [int64]([DateTimeOffset]$fi.LastWriteTimeUtc).ToUnixTimeMilliseconds()
      sourcePath = $fi.FullName
    })
  }
}
Write-Output ('AGENTHUB_JSON:' + (@{ sessions = @($out) } | ConvertTo-Json -Depth 5 -Compress))
`;
      const res = await conn.exec(encodeWinUtf8Ps(ps), { timeoutMs: 18_000 });
      const data = extractMarkedJson<{ sessions?: Array<Record<string, unknown>> }>(res.stdout);
      return (Array.isArray(data?.sessions) ? data.sessions : []).map((s) => ({
        sessionId: String(s.sessionId),
        nodeId: node.id,
        agent: 'codex',
        title: cleanUserPromptText(String(s.title || '')).replace(/\s+/g, ' ').slice(0, 72) || `Codex 会话 ${String(s.sessionId).slice(0, 8)}`,
        cwd: String(s.cwd || '~'),
        model: typeof s.model === 'string' && s.model ? s.model : undefined,
        updatedAt: Number(s.updatedAt) || Date.now(),
        sourcePath: typeof s.sourcePath === 'string' ? s.sourcePath : undefined,
      }));
    }

    const home = await resolvePosixHome(conn);
    const codexRoot = `${home}/.codex`;
    const files = await listPosixFilesByMtime(
      conn,
      `find ${shellQuote(`${codexRoot}/sessions`)} -type f -name '*.jsonl'`,
      safeLimit,
    );
    if (files.length === 0) return [];
    const { sftp, release } = await conn.openSftp();
    try {
      const idxMap = new Map<string, string>();
      const idxRaw = (await sftpReadSlice(sftp, `${codexRoot}/session_index.jsonl`, 512 * 1024, true)) || '';
      for (const line of idxRaw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const o = JSON.parse(trimmed) as { id?: string; thread_name?: string };
          if (o.id) idxMap.set(String(o.id), String(o.thread_name || ''));
        } catch {}
      }

      const skipP = ['<environment_context>', '<skills_instructions>', '<permissions', '<collaboration_mode>', '<user_instructions>', '# AGENTS.md'];
      const uuidRe = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i;

      const parsed = await mapConcurrent(files, 16, async (f): Promise<RemoteSessionSummary | null> => {
        let sid = '';
        let cwd = '~';
        let model = '';
        let firstUser = '';
        const head = (await sftpReadSlice(sftp, f.filePath, 40_960)) || '';
        const lines = head.split(/\r?\n/);
        for (let i = 0; i < Math.min(lines.length, 60); i++) {
          const trimmed = lines[i].trim();
          if (!trimmed) continue;
          try {
            const o = JSON.parse(trimmed) as { type?: string; payload?: Record<string, unknown> };
            const t = o.type;
            const pl = o.payload || {};
            if (t === 'session_meta') {
              sid = String(pl.id || pl.session_id || sid || '');
              if (pl.cwd) cwd = String(pl.cwd);
            } else if (t === 'event_msg' && pl.type === 'thread_settings_applied') {
              const ts = (pl.thread_settings || {}) as Record<string, unknown>;
              if (ts.model) model = String(ts.model);
            } else if (!firstUser && t === 'response_item' && pl.type === 'message' && pl.role === 'user') {
              const parts = Array.isArray(pl.content)
                ? pl.content
                    .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object' && (c as Record<string, unknown>).text))
                    .map((c) => String(c.text))
                : [];
              const txt = parts.join('\n').trim();
              if (txt && !skipP.some((p) => txt.startsWith(p))) {
                firstUser = txt.slice(0, 4000);
              }
            }
          } catch {}
        }
        if (!sid) {
          const m = path.posix.basename(f.filePath).match(uuidRe);
          if (m) sid = m[1];
        }
        if (!sid) return null;
        const rawTitle = idxMap.get(sid) || firstUser;
        return {
          sessionId: sid,
          nodeId: node.id,
          agent: 'codex',
          title: cleanUserPromptText(rawTitle).replace(/\s+/g, ' ').slice(0, 72) || `Codex 会话 ${sid.slice(0, 8)}`,
          cwd,
          model: model || undefined,
          updatedAt: f.mtimeMs,
          sourcePath: f.filePath,
        };
      });
      return parsed.filter((s): s is RemoteSessionSummary => Boolean(s));
    } finally {
      release();
    }
  }

  // ---------- CLAUDE ----------
  if (agent === 'claude') {
    if (winNode) {
      const ps = `
$root = Join-Path $env:USERPROFILE '.claude'
$histMap = @{}
$histFile = Join-Path $root 'history.jsonl'
if (Test-Path $histFile) {
  foreach ($line in [System.IO.File]::ReadLines($histFile, [System.Text.Encoding]::UTF8)) {
    if (-not $line.Trim()) { continue }
    try {
      $o = $line | ConvertFrom-Json
      if ($o.sessionId -and -not $histMap.ContainsKey([string]$o.sessionId)) {
        $histMap[[string]$o.sessionId] = @{ title = [string]$o.display; cwd = [string]$o.project }
      }
    } catch {}
  }
}
$projDir = Join-Path $root 'projects'
$out = New-Object System.Collections.ArrayList
if (Test-Path $projDir) {
  $files = Get-ChildItem -Path $projDir -Recurse -Filter '*.jsonl' -File -ErrorAction SilentlyContinue |
    Where-Object { -not $_.Name.StartsWith('agent-') -and ($_.FullName -notmatch '\\\\subagents\\\\') } |
    Sort-Object LastWriteTimeUtc -Descending | Select-Object -First ${safeLimit}
  foreach ($fi in $files) {
    $sid = [System.IO.Path]::GetFileNameWithoutExtension($fi.Name)
    $cwd = ''
    $model = ''
    $firstUser = ''
    $n = 0
    try {
      foreach ($line in [System.IO.File]::ReadLines($fi.FullName, [System.Text.Encoding]::UTF8)) {
        $n++
        if ($n -gt 55) { break }
        if (-not $line.Trim()) { continue }
        $o = $null
        try { $o = $line | ConvertFrom-Json } catch { continue }
        if (-not $cwd -and $o.cwd) { $cwd = [string]$o.cwd }
        if (-not $model -and $o.type -eq 'assistant' -and $o.message -and $o.message.model) { $model = [string]$o.message.model }
        if (-not $model -and $o.type -eq 'attachment' -and $o.attachment -and $o.attachment.type -eq 'model' -and $o.attachment.identity -and $o.attachment.identity.modelId) {
          $model = [string]$o.attachment.identity.modelId
        }
        if (-not $firstUser -and $o.type -eq 'user' -and -not $o.isMeta -and -not $o.isSidechain -and -not $o.isCompactSummary -and -not $o.isVisibleInTranscriptOnly -and $o.message) {
          $c = $o.message.content
          $t = ''
          if ($c -is [string]) { $t = $c }
          elseif ($c -is [System.Collections.IEnumerable]) {
            $ps2 = @()
            foreach ($b in $c) { if ($b.type -eq 'text' -and $b.text) { $ps2 += [string]$b.text } }
            $t = ($ps2 -join "\n")
          }
          $t = $t.Trim()
          if ($t -and -not ($t.StartsWith('<local-command-') -or $t.StartsWith('<command-name>') -or $t.StartsWith('<system-reminder>'))) {
            $firstUser = $t.Substring(0, [Math]::Min(4000, $t.Length))
          }
        }
      }
    } catch {}
    $h = $histMap[$sid]
    $title = if ($h -and $h.title) { $h.title } else { $firstUser }
    if (-not $cwd -and $h -and $h.cwd) { $cwd = $h.cwd }
    if (-not $cwd) { $cwd = '~' }
    [void]$out.Add(@{
      sessionId = $sid
      title = $title
      cwd = $cwd
      model = $model
      updatedAt = [int64]([DateTimeOffset]$fi.LastWriteTimeUtc).ToUnixTimeMilliseconds()
      sourcePath = $fi.FullName
    })
  }
}
Write-Output ('AGENTHUB_JSON:' + (@{ sessions = @($out) } | ConvertTo-Json -Depth 5 -Compress))
`;
      const res = await conn.exec(encodeWinUtf8Ps(ps), { timeoutMs: 18_000 });
      const data = extractMarkedJson<{ sessions?: Array<Record<string, unknown>> }>(res.stdout);
      return (Array.isArray(data?.sessions) ? data.sessions : []).map((s) => ({
        sessionId: String(s.sessionId),
        nodeId: node.id,
        agent: 'claude',
        title: cleanUserPromptText(String(s.title || '')).replace(/\s+/g, ' ').slice(0, 72) || `Claude 会话 ${String(s.sessionId).slice(0, 8)}`,
        cwd: String(s.cwd || '~'),
        model: typeof s.model === 'string' && s.model ? s.model : undefined,
        updatedAt: Number(s.updatedAt) || Date.now(),
        sourcePath: typeof s.sourcePath === 'string' ? s.sourcePath : undefined,
      }));
    }

    const home = await resolvePosixHome(conn);
    const claudeRoot = `${home}/.claude`;
    const files = await listPosixFilesByMtime(
      conn,
      `find ${shellQuote(`${claudeRoot}/projects`)} -name subagents -prune -o -type f -name '*.jsonl' ! -name 'agent-*'`,
      safeLimit,
    );
    if (files.length === 0) return [];
    const { sftp, release } = await conn.openSftp();
    try {
      const histMap = new Map<string, { display: string; project: string }>();
      const histRaw = (await sftpReadSlice(sftp, `${claudeRoot}/history.jsonl`, 512 * 1024, true)) || '';
      for (const line of histRaw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const o = JSON.parse(trimmed) as { sessionId?: string; display?: string; project?: string };
          if (o.sessionId && !histMap.has(o.sessionId)) {
            histMap.set(o.sessionId, { display: String(o.display || ''), project: String(o.project || '') });
          }
        } catch {}
      }

      const skipP = ['<local-command-', '<command-name>', '<system-reminder>'];

      return await mapConcurrent(files, 16, async (f): Promise<RemoteSessionSummary> => {
        const sid = path.posix.basename(f.filePath, '.jsonl');
        let cwd = '';
        let model = '';
        let firstUser = '';
        const head = (await sftpReadSlice(sftp, f.filePath, 49_152)) || '';
        const lines = head.split(/\r?\n/);
        for (let i = 0; i < Math.min(lines.length, 65); i++) {
          const trimmed = lines[i].trim();
          if (!trimmed) continue;
          try {
            const o = JSON.parse(trimmed) as Record<string, unknown>;
            if (!cwd && o.cwd) cwd = String(o.cwd);
            const t = o.type;
            if (!model && t === 'assistant') {
              const m = (o.message as Record<string, unknown> | undefined)?.model;
              if (m) model = String(m);
            }
            if (!model && t === 'attachment') {
              const att = o.attachment as Record<string, unknown> | undefined;
              if (att?.type === 'model') {
                const mid = (att.identity as Record<string, unknown> | undefined)?.modelId;
                if (mid) model = String(mid);
              }
            }
            if (
              !firstUser &&
              t === 'user' &&
              !o.isMeta &&
              !o.isSidechain &&
              !o.isCompactSummary &&
              !o.isVisibleInTranscriptOnly
            ) {
              const content = (o.message as Record<string, unknown> | undefined)?.content;
              let txt = '';
              if (typeof content === 'string') {
                txt = content;
              } else if (Array.isArray(content)) {
                txt = content
                  .filter((b): b is Record<string, unknown> => Boolean(b && typeof b === 'object' && (b as Record<string, unknown>).type === 'text' && (b as Record<string, unknown>).text))
                  .map((b) => String(b.text))
                  .join('\n');
              }
              txt = txt.trim();
              if (txt && !skipP.some((p) => txt.startsWith(p))) {
                firstUser = txt.slice(0, 4000);
              }
            }
          } catch {}
        }
        const h = histMap.get(sid);
        const rawTitle = h?.display || firstUser;
        return {
          sessionId: sid,
          nodeId: node.id,
          agent: 'claude',
          title: cleanUserPromptText(rawTitle).replace(/\s+/g, ' ').slice(0, 72) || `Claude 会话 ${sid.slice(0, 8)}`,
          cwd: cwd || h?.project || '~',
          model: model || undefined,
          updatedAt: f.mtimeMs,
          sourcePath: f.filePath,
        };
      });
    } finally {
      release();
    }
  }

  return [];
}

// ============================================================
// READ SINGLE REMOTE SESSION MESSAGES
// ============================================================

export interface RemoteSessionDetail {
  session: RemoteSessionSummary;
  messages: RemoteSessionMessage[];
}

export async function readRemoteAgentSession(
  node: NodeRecord,
  agent: AgentType,
  rawSessionId: string,
  conn: SshNodeConnection,
  sourcePath?: string,
): Promise<RemoteSessionDetail> {
  const sessionId = assertSafeSessionId(rawSessionId);
  const winNode = isWindowsNode(node);

  // ---------- PENGUIN ----------
  if (agent === 'penguin') {
    const cmd = winNode
      ? encodePowerShell(`penguin session log --json --tail 250 ${psSingleQuote(sessionId)}`)
      : `${POSIX_ENV_INIT}${PENGUIN_HOME_FALLBACK}penguin session log --json --tail 250 ${shellQuote(sessionId)} < /dev/null`;
    const res = await conn.exec(cmd, { timeoutMs: 20_000 });
    const messages = parsePenguinLog(res.stdout);
    const firstTitle = messages.find((m) => m.role === 'user')?.content.replace(/\s+/g, ' ').slice(0, 60);
    return {
      session: {
        sessionId,
        nodeId: node.id,
        agent: 'penguin',
        title: firstTitle || `Penguin 会话 ${sessionId.slice(-8)}`,
        cwd: '~',
        updatedAt: messages[messages.length - 1]?.createdAt || Date.now(),
        messageCount: messages.length,
      },
      messages,
    };
  }

  // ---------- AGY ----------
  if (agent === 'agy') {
    if (winNode) {
      const ps = `
$tf = Join-Path $env:USERPROFILE ${psSingleQuote(`.gemini\\antigravity-cli\\brain\\${sessionId}\\.system_generated\\logs\\transcript.jsonl`)}
$msgs = New-Object System.Collections.ArrayList
if (Test-Path $tf) {
  foreach ($line in [System.IO.File]::ReadLines($tf, [System.Text.Encoding]::UTF8)) {
    if (-not $line.Trim()) { continue }
    $o = $null
    try { $o = $line | ConvertFrom-Json } catch { continue }
    if ($o.type -eq 'USER_INPUT' -and $o.content -is [string] -and $o.content.Trim()) {
      [void]$msgs.Add(@{ role = 'user'; content = [string]$o.content; createdAt = [string]$o.created_at })
    } elseif ($o.type -eq 'PLANNER_RESPONSE' -and $o.content -is [string] -and $o.content.Trim()) {
      [void]$msgs.Add(@{ role = 'assistant'; content = [string]$o.content; model = [string]$o.model; createdAt = [string]$o.created_at })
    }
  }
}
Write-Output ('AGENTHUB_JSON:' + (@{ cwd = '~'; messages = @($msgs) } | ConvertTo-Json -Depth 6 -Compress))
`;
      const res = await conn.exec(encodeWinUtf8Ps(ps), { timeoutMs: 20_000 });
      const data = extractMarkedJson<{ messages?: Array<Record<string, unknown>> }>(res.stdout);
      const messages = mergeAssistantTurns(
        (Array.isArray(data?.messages) ? data.messages : []).map((m) => ({
          role: m.role === 'user' ? 'user' : 'assistant',
          content: String(m.content || ''),
          model: typeof m.model === 'string' && m.model ? m.model : undefined,
          createdAt: parseTimestamp(m.createdAt) || Date.now(),
        })),
      );
      const firstTitle = messages.find((m) => m.role === 'user')?.content.replace(/\s+/g, ' ').slice(0, 60);
      return {
        session: {
          sessionId,
          nodeId: node.id,
          agent: 'agy',
          title: firstTitle || `会话 ${sessionId.slice(0, 8)}`,
          cwd: '~',
          model: [...messages].reverse().find((m) => m.model)?.model,
          updatedAt: messages[messages.length - 1]?.createdAt || Date.now(),
          messageCount: messages.length,
        },
        messages,
      };
    }

    const home = await resolvePosixHome(conn);
    const tf = `${home}/.gemini/antigravity-cli/brain/${sessionId}/.system_generated/logs/transcript.jsonl`;
    const { sftp, release } = await conn.openSftp();
    let raw = '';
    try {
      raw = (await sftpReadSlice(sftp, tf, 6 * 1024 * 1024, true)) || '';
    } finally {
      release();
    }
    const rawMsgs: RemoteSessionMessage[] = [];
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const o = JSON.parse(trimmed) as { type?: string; content?: unknown; model?: string; created_at?: string };
        if (o.type === 'USER_INPUT' && typeof o.content === 'string' && o.content.trim()) {
          rawMsgs.push({ role: 'user', content: o.content, createdAt: parseTimestamp(o.created_at) || Date.now() });
        } else if (o.type === 'PLANNER_RESPONSE' && typeof o.content === 'string' && o.content.trim()) {
          rawMsgs.push({
            role: 'assistant',
            content: o.content,
            model: o.model ? String(o.model) : undefined,
            createdAt: parseTimestamp(o.created_at) || Date.now(),
          });
        }
      } catch {}
    }
    const messages = mergeAssistantTurns(rawMsgs.slice(-200));
    const firstTitle = messages.find((m) => m.role === 'user')?.content.replace(/\s+/g, ' ').slice(0, 60);
    return {
      session: {
        sessionId,
        nodeId: node.id,
        agent: 'agy',
        title: firstTitle || `会话 ${sessionId.slice(0, 8)}`,
        cwd: '~',
        model: [...messages].reverse().find((m) => m.model)?.model,
        updatedAt: messages[messages.length - 1]?.createdAt || Date.now(),
        messageCount: messages.length,
      },
      messages,
    };
  }

  // ---------- CODEX ----------
  if (agent === 'codex') {
    if (winNode) {
      const ps = `
$root = [System.IO.Path]::GetFullPath((Join-Path $env:USERPROFILE '.codex')).TrimEnd('\\') + '\\'
$sid = ${psSingleQuote(sessionId)}
$hint = ${psSingleQuote(sourcePath || '')}
$target = ''
if ($hint) {
  try {
    $resolvedHint = [System.IO.Path]::GetFullPath($hint)
    if ($resolvedHint.StartsWith($root, [System.StringComparison]::OrdinalIgnoreCase) -and $resolvedHint.EndsWith('.jsonl', [System.StringComparison]::OrdinalIgnoreCase) -and (Test-Path -LiteralPath $resolvedHint -PathType Leaf)) {
      $target = $resolvedHint
    }
  } catch {}
}
if (-not $target) {
  $sessDir = Join-Path $root 'sessions'
  if (Test-Path $sessDir) {
    $found = Get-ChildItem -Path $sessDir -Recurse -Filter "*$sid*.jsonl" -File -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($found) { $target = $found.FullName }
  }
}
$cwd = '~'
$model = ''
$msgs = New-Object System.Collections.ArrayList
if ($target) {
  foreach ($line in [System.IO.File]::ReadLines($target, [System.Text.Encoding]::UTF8)) {
    if (-not $line.Trim()) { continue }
    $o = $null
    try { $o = $line | ConvertFrom-Json } catch { continue }
    if ($o.type -eq 'session_meta' -and $o.payload -and $o.payload.cwd) { $cwd = [string]$o.payload.cwd }
    elseif ($o.type -eq 'event_msg' -and $o.payload -and $o.payload.type -eq 'thread_settings_applied' -and $o.payload.thread_settings -and $o.payload.thread_settings.model) {
      $model = [string]$o.payload.thread_settings.model
    } elseif ($o.type -eq 'response_item' -and $o.payload -and $o.payload.type -eq 'message' -and ($o.payload.role -eq 'user' -or $o.payload.role -eq 'assistant')) {
      $parts = @()
      foreach ($c in @($o.payload.content)) {
        if ($c.text -and ($c.type -eq 'input_text' -or $c.type -eq 'output_text' -or $c.type -eq 'text')) {
          $parts += [string]$c.text
        }
      }
      $txt = ($parts -join "\n").Trim()
      if ($txt) {
        [void]$msgs.Add(@{ role = [string]$o.payload.role; content = $txt; model = $model; createdAt = [string]$o.timestamp })
      }
    }
  }
}
Write-Output ('AGENTHUB_JSON:' + (@{ cwd = $cwd; model = $model; sourcePath = $target; messages = @($msgs) } | ConvertTo-Json -Depth 6 -Compress))
`;
      const res = await conn.exec(encodeWinUtf8Ps(ps), { timeoutMs: 20_000 });
      const data = extractMarkedJson<{
        cwd?: string;
        model?: string;
        sourcePath?: string;
        messages?: Array<Record<string, unknown>>;
      }>(res.stdout);
      const messages = mergeAssistantTurns(
        (Array.isArray(data?.messages) ? data.messages : []).map((m) => ({
          role: m.role === 'user' ? 'user' : 'assistant',
          content: String(m.content || ''),
          model: typeof m.model === 'string' && m.model ? m.model : undefined,
          createdAt: parseTimestamp(m.createdAt) || Date.now(),
        })),
      );
      const firstTitle = messages.find((m) => m.role === 'user')?.content.replace(/\s+/g, ' ').slice(0, 60);
      return {
        session: {
          sessionId,
          nodeId: node.id,
          agent: 'codex',
          title: firstTitle || `Codex 会话 ${sessionId.slice(0, 8)}`,
          cwd: data?.cwd || '~',
          model: data?.model || undefined,
          updatedAt: messages[messages.length - 1]?.createdAt || Date.now(),
          messageCount: messages.length,
          sourcePath: data?.sourcePath || sourcePath,
        },
        messages,
      };
    }

    const home = await resolvePosixHome(conn);
    const codexRoot = `${home}/.codex`;
    let target = '';
    if (sourcePath && sourcePath.startsWith(`${codexRoot}/`) && !sourcePath.includes('..')) {
      target = sourcePath;
    }
    if (!target) {
      const fRes = await conn.exec(
        `find ${shellQuote(`${codexRoot}/sessions`)} -type f -name ${shellQuote(`*${sessionId}*.jsonl`)} 2>/dev/null | head -n 1`,
        { timeoutMs: 8000 },
      );
      target = fRes.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)[0] || '';
    }
    let cwd = '~';
    let model = '';
    const rawMsgs: RemoteSessionMessage[] = [];
    if (target) {
      const { sftp, release } = await conn.openSftp();
      let raw = '';
      try {
        raw = (await sftpReadSlice(sftp, target, 8 * 1024 * 1024, true)) || '';
      } finally {
        release();
      }
      for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const o = JSON.parse(trimmed) as { type?: string; timestamp?: string; payload?: Record<string, unknown> };
          const t = o.type;
          const pl = o.payload || {};
          if (t === 'session_meta' && pl.cwd) {
            cwd = String(pl.cwd);
          } else if (t === 'event_msg' && pl.type === 'thread_settings_applied') {
            const ts = (pl.thread_settings || {}) as Record<string, unknown>;
            if (ts.model) model = String(ts.model);
          } else if (t === 'response_item' && pl.type === 'message' && (pl.role === 'user' || pl.role === 'assistant')) {
            const parts: string[] = [];
            for (const c of Array.isArray(pl.content) ? pl.content : []) {
              if (
                c &&
                typeof c === 'object' &&
                ['input_text', 'output_text', 'text'].includes(String((c as Record<string, unknown>).type || '')) &&
                (c as Record<string, unknown>).text
              ) {
                parts.push(String((c as Record<string, unknown>).text));
              }
            }
            const txt = parts.join('\n').trim();
            if (txt) {
              rawMsgs.push({
                role: pl.role,
                content: txt,
                model: model || undefined,
                createdAt: parseTimestamp(o.timestamp) || Date.now(),
              });
            }
          }
        } catch {}
      }
    }
    const messages = mergeAssistantTurns(rawMsgs.slice(-200));
    const firstTitle = messages.find((m) => m.role === 'user')?.content.replace(/\s+/g, ' ').slice(0, 60);
    return {
      session: {
        sessionId,
        nodeId: node.id,
        agent: 'codex',
        title: firstTitle || `Codex 会话 ${sessionId.slice(0, 8)}`,
        cwd,
        model: model || undefined,
        updatedAt: messages[messages.length - 1]?.createdAt || Date.now(),
        messageCount: messages.length,
        sourcePath: target || sourcePath,
      },
      messages,
    };
  }

  // ---------- CLAUDE ----------
  if (agent === 'claude') {
    if (winNode) {
      const ps = `
$root = [System.IO.Path]::GetFullPath((Join-Path $env:USERPROFILE '.claude')).TrimEnd('\\') + '\\'
$sid = ${psSingleQuote(sessionId)}
$hint = ${psSingleQuote(sourcePath || '')}
$target = ''
if ($hint) {
  try {
    $resolvedHint = [System.IO.Path]::GetFullPath($hint)
    if ($resolvedHint.StartsWith($root, [System.StringComparison]::OrdinalIgnoreCase) -and $resolvedHint.EndsWith('.jsonl', [System.StringComparison]::OrdinalIgnoreCase) -and (Test-Path -LiteralPath $resolvedHint -PathType Leaf)) {
      $target = $resolvedHint
    }
  } catch {}
}
if (-not $target) {
  $projDir = Join-Path $root 'projects'
  if (Test-Path $projDir) {
    $found = Get-ChildItem -Path $projDir -Recurse -Filter "$sid.jsonl" -File -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($found) { $target = $found.FullName }
  }
}
$cwd = '~'
$model = ''
$msgs = New-Object System.Collections.ArrayList
if ($target) {
  foreach ($line in [System.IO.File]::ReadLines($target, [System.Text.Encoding]::UTF8)) {
    if (-not $line.Trim()) { continue }
    $o = $null
    try { $o = $line | ConvertFrom-Json } catch { continue }
    if ($o.cwd) { $cwd = [string]$o.cwd }
    if ($o.isSidechain -or $o.isCompactSummary -or $o.isVisibleInTranscriptOnly) { continue }
    if ($o.type -eq 'user' -and -not $o.isMeta -and $o.message) {
      $c = $o.message.content
      $txt = ''
      if ($c -is [string]) { $txt = $c }
      elseif ($c -is [System.Collections.IEnumerable]) {
        $parts = @()
        foreach ($b in $c) { if ($b.type -eq 'text' -and $b.text) { $parts += [string]$b.text } }
        $txt = ($parts -join "\n")
      }
      $txt = $txt.Trim()
      if ($txt) {
        [void]$msgs.Add(@{ role = 'user'; content = $txt; createdAt = [string]$o.timestamp })
      }
    } elseif ($o.type -eq 'assistant' -and $o.message) {
      if ($o.message.model) { $model = [string]$o.message.model }
      $c = $o.message.content
      $parts = @()
      if ($c -is [string]) { $parts += $c }
      elseif ($c -is [System.Collections.IEnumerable]) {
        foreach ($b in $c) { if ($b.type -eq 'text' -and $b.text) { $parts += [string]$b.text } }
      }
      $txt = ($parts -join "\n").Trim()
      if ($txt) {
        [void]$msgs.Add(@{ role = 'assistant'; content = $txt; model = $model; createdAt = [string]$o.timestamp })
      }
    }
  }
}
Write-Output ('AGENTHUB_JSON:' + (@{ cwd = $cwd; model = $model; sourcePath = $target; messages = @($msgs) } | ConvertTo-Json -Depth 6 -Compress))
`;
      const res = await conn.exec(encodeWinUtf8Ps(ps), { timeoutMs: 20_000 });
      const data = extractMarkedJson<{
        cwd?: string;
        model?: string;
        sourcePath?: string;
        messages?: Array<Record<string, unknown>>;
      }>(res.stdout);
      const messages = mergeAssistantTurns(
        (Array.isArray(data?.messages) ? data.messages : []).map((m) => ({
          role: m.role === 'user' ? 'user' : 'assistant',
          content: String(m.content || ''),
          model: typeof m.model === 'string' && m.model ? m.model : undefined,
          createdAt: parseTimestamp(m.createdAt) || Date.now(),
        })),
      );
      const firstTitle = messages.find((m) => m.role === 'user')?.content.replace(/\s+/g, ' ').slice(0, 60);
      return {
        session: {
          sessionId,
          nodeId: node.id,
          agent: 'claude',
          title: firstTitle || `Claude 会话 ${sessionId.slice(0, 8)}`,
          cwd: data?.cwd || '~',
          model: data?.model || undefined,
          updatedAt: messages[messages.length - 1]?.createdAt || Date.now(),
          messageCount: messages.length,
          sourcePath: data?.sourcePath || sourcePath,
        },
        messages,
      };
    }

    const home = await resolvePosixHome(conn);
    const claudeRoot = `${home}/.claude`;
    let target = '';
    if (sourcePath && sourcePath.startsWith(`${claudeRoot}/`) && !sourcePath.includes('..')) {
      target = sourcePath;
    }
    if (!target) {
      const fRes = await conn.exec(
        `find ${shellQuote(`${claudeRoot}/projects`)} -name subagents -prune -o -type f -name ${shellQuote(`${sessionId}.jsonl`)} -print 2>/dev/null | head -n 1`,
        { timeoutMs: 8000 },
      );
      target = fRes.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)[0] || '';
    }
    let cwd = '~';
    let model = '';
    const rawMsgs: RemoteSessionMessage[] = [];
    if (target) {
      const { sftp, release } = await conn.openSftp();
      let raw = '';
      try {
        raw = (await sftpReadSlice(sftp, target, 8 * 1024 * 1024, true)) || '';
      } finally {
        release();
      }
      for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const o = JSON.parse(trimmed) as Record<string, unknown>;
          if (o.cwd) cwd = String(o.cwd);
          if (o.isSidechain || o.isCompactSummary || o.isVisibleInTranscriptOnly) continue;
          const t = o.type;
          if (t === 'user' && !o.isMeta) {
            const content = (o.message as Record<string, unknown> | undefined)?.content;
            let txt = '';
            if (typeof content === 'string') {
              txt = content;
            } else if (Array.isArray(content)) {
              txt = content
                .filter((b): b is Record<string, unknown> => Boolean(b && typeof b === 'object' && (b as Record<string, unknown>).type === 'text' && (b as Record<string, unknown>).text))
                .map((b) => String(b.text))
                .join('\n');
            }
            txt = txt.trim();
            if (txt) {
              rawMsgs.push({ role: 'user', content: txt, createdAt: parseTimestamp(o.timestamp) || Date.now() });
            }
          } else if (t === 'assistant') {
            const msg = (o.message || {}) as Record<string, unknown>;
            if (msg.model) model = String(msg.model);
            const content = msg.content;
            let txt = '';
            if (typeof content === 'string') {
              txt = content;
            } else if (Array.isArray(content)) {
              txt = content
                .filter((b): b is Record<string, unknown> => Boolean(b && typeof b === 'object' && (b as Record<string, unknown>).type === 'text' && (b as Record<string, unknown>).text))
                .map((b) => String(b.text))
                .join('\n');
            }
            txt = txt.trim();
            if (txt) {
              rawMsgs.push({
                role: 'assistant',
                content: txt,
                model: model || undefined,
                createdAt: parseTimestamp(o.timestamp) || Date.now(),
              });
            }
          }
        } catch {}
      }
    }
    const messages = mergeAssistantTurns(rawMsgs.slice(-200));
    const firstTitle = messages.find((m) => m.role === 'user')?.content.replace(/\s+/g, ' ').slice(0, 60);
    return {
      session: {
        sessionId,
        nodeId: node.id,
        agent: 'claude',
        title: firstTitle || `Claude 会话 ${sessionId.slice(0, 8)}`,
        cwd,
        model: model || undefined,
        updatedAt: messages[messages.length - 1]?.createdAt || Date.now(),
        messageCount: messages.length,
        sourcePath: target || sourcePath,
      },
      messages,
    };
  }

  throw new Error(`不支持的 Agent 类型: ${agent}`);
}
