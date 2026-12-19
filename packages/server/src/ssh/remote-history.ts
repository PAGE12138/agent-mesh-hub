import type {
  AgentType,
  NodeRecord,
  RemoteSessionMessage,
  RemoteSessionSummary,
} from '@agenthub/shared';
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

  // Unwrap agy <USER_REQUEST>...</USER_REQUEST>; if it's purely a <CONTEXT_SUMMARY> compaction block with no user request, drop it
  const userReqMatch = text.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/);
  if (userReqMatch) {
    text = userReqMatch[1].replace(/^\uFEFF+/, '').trim();
  } else if (text.includes('<CONTEXT_SUMMARY>') || text.includes('<summary>')) {
    return '';
  }

  // Strip AgentMesh Multi-Device Collaboration Context wrapper if present
  const meshIdx = text.indexOf('# AgentMesh Multi-Device Collaboration Context');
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

  // Strip AgentMesh prior_conversation_history replay wrapper if present
  const priorEnd = text.indexOf('</prior_conversation_history>');
  if (text.startsWith('<prior_conversation_history>') && priorEnd !== -1) {
    let rest = text.slice(priorEnd + '</prior_conversation_history>'.length).trim();
    if (rest.startsWith('Current User Request:\n')) {
      rest = rest.slice('Current User Request:\n'.length).trim();
    } else if (rest.startsWith('Current User Request:')) {
      rest = rest.slice('Current User Request:'.length).trim();
    }
    text = rest;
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

async function runPosixPython<T>(conn: SshNodeConnection, script: string, timeoutMs = 15_000): Promise<T | null> {
  const b64 = Buffer.from(script, 'utf8').toString('base64');
  const cmd = `python3 -c "import base64;exec(base64.b64decode('${b64}').decode('utf-8'))"`;
  const res = await conn.exec(cmd, { timeoutMs });
  return extractMarkedJson<T>(res.stdout);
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

    const res = await conn.exec(
      `${POSIX_ENV_INIT}agy conversations list --sort age --limit ${safeLimit} < /dev/null`,
      { timeoutMs: 15_000 },
    );
    const fromCli = parseAgyTableOutput(res.stdout, node.id, safeLimit);
    if (fromCli.length > 0) return fromCli;

    const py = `
import os, json, glob
root = os.path.expanduser('~/.gemini/antigravity-cli/brain')
items = []
if os.path.isdir(root):
    files = glob.glob(os.path.join(root, '*', '.system_generated', 'logs', 'transcript.jsonl'))
    files.sort(key=lambda p: os.path.getmtime(p), reverse=True)
    for f in files[:${safeLimit}]:
        sid = os.path.basename(os.path.dirname(os.path.dirname(os.path.dirname(f))))
        title = ''
        try:
            with open(f, 'r', encoding='utf-8', errors='replace') as fp:
                for line in fp:
                    if '"USER_INPUT"' not in line: continue
                    o = json.loads(line)
                    if o.get('type') == 'USER_INPUT' and isinstance(o.get('content'), str):
                        title = o['content'][:4000]
                        break
        except Exception:
            pass
        items.append({'sessionId': sid, 'title': title, 'cwd': '~', 'updatedAt': int(os.path.getmtime(f)*1000), 'sourcePath': f})
print('AGENTHUB_JSON:' + json.dumps({'sessions': items}, ensure_ascii=False))
`;
    const fb = await runPosixPython<{ sessions?: Array<Record<string, unknown>> }>(conn, py);
    return (fb?.sessions || []).map((s) => ({
      sessionId: String(s.sessionId),
      nodeId: node.id,
      agent: 'agy',
      title: cleanUserPromptText(String(s.title || '')).replace(/\s+/g, ' ').slice(0, 60) || `会话 ${String(s.sessionId).slice(0, 8)}`,
      cwd: String(s.cwd || '~'),
      updatedAt: Number(s.updatedAt) || Date.now(),
      sourcePath: typeof s.sourcePath === 'string' ? s.sourcePath : undefined,
    }));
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

    const py = `
import os, json, re
root = os.path.expanduser('~/.codex')
idx_map = {}
idx_file = os.path.join(root, 'session_index.jsonl')
if os.path.isfile(idx_file):
    try:
        with open(idx_file, 'r', encoding='utf-8', errors='replace') as fp:
            for line in fp:
                line = line.strip()
                if not line: continue
                try:
                    o = json.loads(line)
                    if o.get('id'):
                        idx_map[o['id']] = o.get('thread_name') or ''
                except Exception:
                    pass
    except Exception:
        pass

sess_dir = os.path.join(root, 'sessions')
files = []
if os.path.isdir(sess_dir):
    for dp, _, fns in os.walk(sess_dir):
        for fn in fns:
            if fn.endswith('.jsonl'):
                p = os.path.join(dp, fn)
                try:
                    files.append((os.path.getmtime(p), p))
                except Exception:
                    pass
files.sort(key=lambda x: x[0], reverse=True)

skip_p = ('<environment_context>', '<skills_instructions>', '<permissions', '<collaboration_mode>', '<user_instructions>', '# AGENTS.md')
out = []
uuid_re = re.compile(r'([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\\.jsonl$', re.I)

for mtime, p in files[:${safeLimit}]:
    sid, cwd, model, first_user = '', '~', '', ''
    try:
        with open(p, 'r', encoding='utf-8', errors='replace') as fp:
            for i, line in enumerate(fp):
                if i > 50: break
                line = line.strip()
                if not line: continue
                try:
                    o = json.loads(line)
                except Exception:
                    continue
                t = o.get('type')
                pl = o.get('payload') or {}
                if t == 'session_meta':
                    sid = pl.get('id') or pl.get('session_id') or sid
                    cwd = pl.get('cwd') or cwd
                elif t == 'event_msg' and pl.get('type') == 'thread_settings_applied':
                    ts = pl.get('thread_settings') or {}
                    if ts.get('model'): model = str(ts['model'])
                elif not first_user and t == 'response_item' and pl.get('type') == 'message' and pl.get('role') == 'user':
                    parts = [c.get('text', '') for c in (pl.get('content') or []) if isinstance(c, dict) and c.get('text')]
                    txt = '\\n'.join(parts).strip()
                    if txt and not txt.startswith(skip_p):
                        first_user = txt[:4000]
    except Exception:
        pass
    if not sid:
        m = uuid_re.search(os.path.basename(p))
        if m: sid = m.group(1)
    if not sid: continue
    title = idx_map.get(sid) or first_user
    out.append({'sessionId': sid, 'title': title, 'cwd': cwd, 'model': model, 'updatedAt': int(mtime * 1000), 'sourcePath': p})

print('AGENTHUB_JSON:' + json.dumps({'sessions': out}, ensure_ascii=False))
`;
    const data = await runPosixPython<{ sessions?: Array<Record<string, unknown>> }>(conn, py, 18_000);
    return (data?.sessions || []).map((s) => ({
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

    const py = `
import os, json
root = os.path.expanduser('~/.claude')
hist_map = {}
hist_file = os.path.join(root, 'history.jsonl')
if os.path.isfile(hist_file):
    try:
        with open(hist_file, 'r', encoding='utf-8', errors='replace') as fp:
            for line in fp:
                line = line.strip()
                if not line: continue
                try:
                    o = json.loads(line)
                    sid = o.get('sessionId')
                    if sid and sid not in hist_map:
                        hist_map[sid] = (o.get('display') or '', o.get('project') or '')
                except Exception:
                    pass
    except Exception:
        pass

proj_dir = os.path.join(root, 'projects')
files = []
if os.path.isdir(proj_dir):
    for dp, dns, fns in os.walk(proj_dir):
        dns[:] = [d for d in dns if d != 'subagents']
        for fn in fns:
            if fn.endswith('.jsonl') and not fn.startswith('agent-'):
                p = os.path.join(dp, fn)
                try:
                    files.append((os.path.getmtime(p), p))
                except Exception:
                    pass
files.sort(key=lambda x: x[0], reverse=True)

skip_p = ('<local-command-', '<command-name>', '<system-reminder>')
out = []
for mtime, p in files[:${safeLimit}]:
    sid = os.path.splitext(os.path.basename(p))[0]
    cwd, model, first_user = '', '', ''
    try:
        with open(p, 'r', encoding='utf-8', errors='replace') as fp:
            for i, line in enumerate(fp):
                if i > 60: break
                line = line.strip()
                if not line: continue
                try:
                    o = json.loads(line)
                except Exception:
                    continue
                if not cwd and o.get('cwd'):
                    cwd = str(o['cwd'])
                t = o.get('type')
                if not model and t == 'assistant':
                    m = (o.get('message') or {}).get('model')
                    if m: model = str(m)
                if not model and t == 'attachment':
                    att = o.get('attachment') or {}
                    if att.get('type') == 'model':
                        mid = ((att.get('identity') or {}).get('modelId'))
                        if mid: model = str(mid)
                if not first_user and t == 'user' and not o.get('isMeta') and not o.get('isSidechain') and not o.get('isCompactSummary') and not o.get('isVisibleInTranscriptOnly'):
                    content = (o.get('message') or {}).get('content')
                    txt = ''
                    if isinstance(content, str):
                        txt = content
                    elif isinstance(content, list):
                        txt = '\\n'.join(b.get('text', '') for b in content if isinstance(b, dict) and b.get('type') == 'text' and b.get('text'))
                    txt = txt.strip()
                    if txt and not txt.startswith(skip_p):
                        first_user = txt[:4000]
    except Exception:
        pass
    h_title, h_cwd = hist_map.get(sid, ('', ''))
    title = h_title or first_user
    out.append({'sessionId': sid, 'title': title, 'cwd': cwd or h_cwd or '~', 'model': model, 'updatedAt': int(mtime * 1000), 'sourcePath': p})

print('AGENTHUB_JSON:' + json.dumps({'sessions': out}, ensure_ascii=False))
`;
    const data = await runPosixPython<{ sessions?: Array<Record<string, unknown>> }>(conn, py, 18_000);
    return (data?.sessions || []).map((s) => ({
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

    const py = `
import os, json
sid = ${JSON.stringify(sessionId)}
tf = os.path.expanduser(f'~/.gemini/antigravity-cli/brain/{sid}/.system_generated/logs/transcript.jsonl')
msgs = []
if os.path.isfile(tf):
    with open(tf, 'r', encoding='utf-8', errors='replace') as fp:
        for line in fp:
            line = line.strip()
            if not line: continue
            try:
                o = json.loads(line)
            except Exception:
                continue
            t = o.get('type')
            if t == 'USER_INPUT' and isinstance(o.get('content'), str) and o['content'].strip():
                msgs.append({'role': 'user', 'content': o['content'], 'createdAt': o.get('created_at') or ''})
            elif t == 'PLANNER_RESPONSE' and isinstance(o.get('content'), str) and o['content'].strip():
                msgs.append({'role': 'assistant', 'content': o['content'], 'model': o.get('model') or '', 'createdAt': o.get('created_at') or ''})
print('AGENTHUB_JSON:' + json.dumps({'cwd': '~', 'messages': msgs[-200:]}, ensure_ascii=False))
`;
    const data = await runPosixPython<{ messages?: Array<Record<string, unknown>> }>(conn, py, 20_000);
    const messages = mergeAssistantTurns(
      (data?.messages || []).map((m) => ({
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

    const py = `
import os, json
root = os.path.realpath(os.path.expanduser('~/.codex'))
sid = ${JSON.stringify(sessionId)}
hint = ${JSON.stringify(sourcePath || '')}
target = ''
if hint:
    rp = os.path.realpath(hint)
    if rp.startswith(root + os.sep) and os.path.isfile(rp):
        target = rp
if not target:
    sess_dir = os.path.join(root, 'sessions')
    if os.path.isdir(sess_dir):
        for dp, _, fns in os.walk(sess_dir):
            for fn in fns:
                if sid in fn and fn.endswith('.jsonl'):
                    target = os.path.join(dp, fn)
                    break
            if target: break

cwd, model, msgs = '~', '', []
if target:
    with open(target, 'r', encoding='utf-8', errors='replace') as fp:
        for line in fp:
            line = line.strip()
            if not line: continue
            try:
                o = json.loads(line)
            except Exception:
                continue
            t = o.get('type')
            pl = o.get('payload') or {}
            if t == 'session_meta' and pl.get('cwd'):
                cwd = str(pl['cwd'])
            elif t == 'event_msg' and pl.get('type') == 'thread_settings_applied':
                ts = pl.get('thread_settings') or {}
                if ts.get('model'): model = str(ts['model'])
            elif t == 'response_item' and pl.get('type') == 'message' and pl.get('role') in ('user', 'assistant'):
                parts = []
                for c in (pl.get('content') or []):
                    if isinstance(c, dict) and c.get('type') in ('input_text', 'output_text', 'text') and c.get('text'):
                        parts.append(str(c['text']))
                txt = '\\n'.join(parts).strip()
                if txt:
                    msgs.append({'role': pl['role'], 'content': txt, 'model': model, 'createdAt': o.get('timestamp') or ''})

print('AGENTHUB_JSON:' + json.dumps({'cwd': cwd, 'model': model, 'sourcePath': target, 'messages': msgs[-200:]}, ensure_ascii=False))
`;
    const data = await runPosixPython<{
      cwd?: string;
      model?: string;
      sourcePath?: string;
      messages?: Array<Record<string, unknown>>;
    }>(conn, py, 20_000);
    const messages = mergeAssistantTurns(
      (data?.messages || []).map((m) => ({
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

    const py = `
import os, json
root = os.path.realpath(os.path.expanduser('~/.claude'))
sid = ${JSON.stringify(sessionId)}
hint = ${JSON.stringify(sourcePath || '')}
target = ''
if hint:
    rp = os.path.realpath(hint)
    if rp.startswith(root + os.sep) and os.path.isfile(rp):
        target = rp
if not target:
    proj_dir = os.path.join(root, 'projects')
    if os.path.isdir(proj_dir):
        for dp, dns, fns in os.walk(proj_dir):
            dns[:] = [d for d in dns if d != 'subagents']
            if f'{sid}.jsonl' in fns:
                target = os.path.join(dp, f'{sid}.jsonl')
                break

cwd, model, msgs = '~', '', []
if target:
    with open(target, 'r', encoding='utf-8', errors='replace') as fp:
        for line in fp:
            line = line.strip()
            if not line: continue
            try:
                o = json.loads(line)
            except Exception:
                continue
            if o.get('cwd'): cwd = str(o['cwd'])
            if o.get('isSidechain') or o.get('isCompactSummary') or o.get('isVisibleInTranscriptOnly'): continue
            t = o.get('type')
            if t == 'user' and not o.get('isMeta'):
                content = (o.get('message') or {}).get('content')
                txt = ''
                if isinstance(content, str):
                    txt = content
                elif isinstance(content, list):
                    txt = '\\n'.join(b.get('text', '') for b in content if isinstance(b, dict) and b.get('type') == 'text' and b.get('text'))
                txt = txt.strip()
                if txt:
                    msgs.append({'role': 'user', 'content': txt, 'createdAt': o.get('timestamp') or ''})
            elif t == 'assistant':
                msg = o.get('message') or {}
                if msg.get('model'): model = str(msg['model'])
                content = msg.get('content')
                txt = ''
                if isinstance(content, str):
                    txt = content
                elif isinstance(content, list):
                    txt = '\\n'.join(b.get('text', '') for b in content if isinstance(b, dict) and b.get('type') == 'text' and b.get('text'))
                txt = txt.strip()
                if txt:
                    msgs.append({'role': 'assistant', 'content': txt, 'model': model, 'createdAt': o.get('timestamp') or ''})

print('AGENTHUB_JSON:' + json.dumps({'cwd': cwd, 'model': model, 'sourcePath': target, 'messages': msgs[-200:]}, ensure_ascii=False))
`;
    const data = await runPosixPython<{
      cwd?: string;
      model?: string;
      sourcePath?: string;
      messages?: Array<Record<string, unknown>>;
    }>(conn, py, 20_000);
    const messages = mergeAssistantTurns(
      (data?.messages || []).map((m) => ({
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

  throw new Error(`不支持的 Agent 类型: ${agent}`);
}
