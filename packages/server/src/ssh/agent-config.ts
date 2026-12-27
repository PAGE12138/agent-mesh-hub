import path from 'node:path';
import type { AgentConfigData, AgentConfigUpdateInput, AgentType, ModelOption, PenguinGroupConfig } from '@agenthub/shared';
import type { SshNodeConnection } from './node-pool.js';
import { shellQuote } from './node-pool.js';
import { encodePowerShell, extractMarkedJson, isWindowsNode, psSingleQuote } from './windows-ps.js';

export function maskSecret(secret: string): string {
  const s = secret.trim();
  if (!s) return '';
  if (s.length <= 8) return `${s.slice(0, 2)}••••`;
  return `${s.slice(0, 6)}••••${s.slice(-4)}`;
}

export function stripOneMSuffix(model: string): string {
  return String(model || '').trim().replace(/\[1m\]$/i, '').trim();
}

export function hasOneMSuffix(model: string): boolean {
  return /\[1m\]$/i.test(String(model || '').trim());
}

export function applyClaudeOneM(model: string, oneM?: boolean): string {
  const base = stripOneMSuffix(model);
  if (!base) return '';
  return oneM ? `${base}[1m]` : base;
}

export function normalizeAgentBaseUrl(value: string, agent: string): string {
  const base = String(value || '').trim().replace(/\/+$/, '');
  if (!base) return '';
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    throw new Error('Base URL 必须是完整的 http:// 或 https:// 地址');
  }
  if (!['http:', 'https:'].includes(url.protocol) || !/^https?:\/\//i.test(base)) {
    throw new Error('Base URL 仅支持 HTTP 或 HTTPS');
  }
  if (url.username || url.password || url.search || url.hash || /[?#]/.test(base)) {
    throw new Error('Base URL 不能包含用户名、密码、查询参数或片段');
  }
  const pathname = url.pathname.replace(/\/+$/, '');
  if (agent === 'claude' && pathname.endsWith('/v1')) {
    return base.replace(/(?:\/v1)+$/, '');
  }
  if (agent === 'codex' && !pathname.endsWith('/v1')) {
    return `${base}/v1`;
  }
  return base;
}

function toSftpPath(filePath: string, isWin: boolean): string {
  if (isWin) {
    const p = filePath.replace(/\\/g, '/');
    return /^[a-zA-Z]:\//.test(p) ? `/${p}` : p;
  }
  return filePath;
}

async function resolveRemoteHome(conn: SshNodeConnection, isWin: boolean): Promise<string> {
  if (isWin) {
    const res = await conn.exec(encodePowerShell(`Write-Output $env:USERPROFILE`, false), { timeoutMs: 8000 });
    const home = res.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).pop();
    if (!home) throw new Error('无法解析 Windows USERPROFILE 目录');
    return home.replace(/\\/g, '/').replace(/\/+$/, '');
  }
  const res = await conn.exec(`printf '%s\\n' "$HOME"`, { timeoutMs: 6000 });
  const home = res.stdout.split('\n').map((l) => l.trim()).filter(Boolean).pop();
  if (!home) throw new Error('无法解析远端 HOME 目录');
  return home.replace(/\/+$/, '');
}

async function sftpReadText(conn: SshNodeConnection, remotePath: string, isWin: boolean): Promise<string | null> {
  const target = toSftpPath(remotePath, isWin);
  const { sftp, release } = await conn.openSftp();
  try {
    return await new Promise<string | null>((resolve, reject) => {
      sftp.readFile(target, (err, buf) => {
        if (err) {
          const code = (err as { code?: number }).code;
          if (code === 2 || /no such file|not found/i.test(err.message)) return resolve(null);
          return reject(err);
        }
        resolve(buf.toString('utf8').replace(/^\uFEFF/, ''));
      });
    });
  } finally {
    release();
  }
}

async function sftpFileExists(conn: SshNodeConnection, remotePath: string, isWin: boolean): Promise<boolean> {
  const target = toSftpPath(remotePath, isWin);
  const { sftp, release } = await conn.openSftp();
  try {
    return await new Promise<boolean>((resolve) => {
      sftp.stat(target, (err) => resolve(!err));
    });
  } finally {
    release();
  }
}

async function ensureRemoteParentDir(conn: SshNodeConnection, remotePath: string, isWin: boolean): Promise<void> {
  const dir = path.posix.dirname(remotePath.replace(/\\/g, '/'));
  if (!dir || dir === '.' || dir === '/') return;
  if (isWin) {
    await conn.exec(
      encodePowerShell(`New-Item -ItemType Directory -Force -Path ${psSingleQuote(dir.replace(/\//g, '\\'))} | Out-Null`, false),
      { timeoutMs: 8000 },
    );
  } else {
    await conn.exec(`mkdir -p ${shellQuote(dir)}`, { timeoutMs: 6000 });
  }
}

async function sftpWriteText(
  conn: SshNodeConnection,
  remotePath: string,
  content: string,
  isWin: boolean,
  mode?: number,
): Promise<void> {
  await ensureRemoteParentDir(conn, remotePath, isWin);
  const target = toSftpPath(remotePath, isWin);
  const buf = Buffer.from(content, 'utf8');
  const { sftp, release } = await conn.openSftp();
  try {
    await new Promise<void>((resolve, reject) => {
      const ws = sftp.createWriteStream(target, { flags: 'w', ...(mode && !isWin ? { mode } : {}) });
      let done = false;
      const finish = (err?: Error) => {
        if (done) return;
        done = true;
        if (err) reject(err);
        else resolve();
      };
      ws.on('error', finish);
      ws.on('close', () => finish());
      ws.end(buf);
    });
    if (mode && !isWin) {
      await new Promise<void>((resolve) => {
        sftp.chmod(target, mode, () => resolve());
      });
    }
  } finally {
    release();
  }
}

async function sftpBackupFile(conn: SshNodeConnection, remotePath: string, isWin: boolean): Promise<void> {
  try {
    const existing = await sftpReadText(conn, remotePath, isWin);
    if (existing === null) return;
    await sftpWriteText(conn, `${remotePath}.bak`, existing, isWin, 0o600);
  } catch {
    // Best-effort backup; never block saving if .bak creation fails
  }
}

// ---------- Minimal Surgical TOML Utilities ----------

function escapeTomlString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, '\\n');
}

function unescapeTomlString(raw: string): string {
  return raw.replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
}

function isSectionHeader(line: string): string | null {
  const m = line.match(/^\s*\[\s*([^\[\]]+?)\s*\]\s*(?:#.*)?$/);
  return m ? m[1].trim() : null;
}

function normalizeSectionKey(sec: string): string {
  return sec.replace(/"/g, '').replace(/\s+/g, '');
}

function getTomlTopEnd(lines: string[]): number {
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*\[/.test(lines[i])) return i;
  }
  return lines.length;
}

function getTopLevelTomlString(toml: string, key: string): string {
  const lines = toml.split(/\r?\n/);
  const end = getTomlTopEnd(lines);
  const re = new RegExp(`^\\s*${key}\\s*=\\s*"((?:[^"\\\\]|\\\\.)*)"`);
  for (let i = 0; i < end; i++) {
    const m = lines[i].match(re);
    if (m) return unescapeTomlString(m[1]);
  }
  return '';
}

function getTopLevelTomlRaw(toml: string, key: string): string {
  const lines = toml.split(/\r?\n/);
  const end = getTomlTopEnd(lines);
  const re = new RegExp(`^\\s*${key}\\s*=\\s*(.+?)\\s*$`);
  for (let i = 0; i < end; i++) {
    const m = lines[i].match(re);
    if (m) return m[1];
  }
  return '';
}

function setTopLevelTomlLine(toml: string, key: string, rawValue: string | null): string {
  const lines = toml.length ? toml.split(/\r?\n/) : [];
  const end = getTomlTopEnd(lines);
  const re = new RegExp(`^\\s*${key}\\s*=`);
  for (let i = 0; i < end; i++) {
    if (re.test(lines[i])) {
      if (rawValue === null) {
        lines.splice(i, 1);
      } else {
        lines[i] = `${key} = ${rawValue}`;
      }
      return lines.join('\n');
    }
  }
  if (rawValue === null) return toml;
  lines.splice(end > 0 && lines[end - 1].trim() === '' ? end - 1 : end, 0, `${key} = ${rawValue}`);
  return lines.join('\n');
}

function findTomlSectionRange(lines: string[], sectionName: string): { start: number; end: number } | null {
  const want = normalizeSectionKey(sectionName);
  for (let i = 0; i < lines.length; i++) {
    const hdr = isSectionHeader(lines[i]);
    if (hdr && normalizeSectionKey(hdr) === want) {
      let end = lines.length;
      for (let j = i + 1; j < lines.length; j++) {
        if (/^\s*\[/.test(lines[j])) {
          end = j;
          break;
        }
      }
      return { start: i, end };
    }
  }
  return null;
}

function getTomlSectionValues(toml: string, sectionName: string): Record<string, string> {
  const lines = toml.split(/\r?\n/);
  const range = findTomlSectionRange(lines, sectionName);
  const out: Record<string, string> = {};
  if (!range) return out;
  for (let i = range.start + 1; i < range.end; i++) {
    const mStr = lines[i].match(/^\s*([a-zA-Z0-9_-]+)\s*=\s*"((?:[^"\\]|\\.)*)"/);
    if (mStr) {
      out[mStr[1]] = unescapeTomlString(mStr[2]);
      continue;
    }
    const mRaw = lines[i].match(/^\s*([a-zA-Z0-9_-]+)\s*=\s*(true|false|[0-9._-]+)/);
    if (mRaw) out[mRaw[1]] = mRaw[2];
  }
  return out;
}

function setTomlSectionKey(toml: string, sectionName: string, key: string, rawValue: string | null): string {
  const lines = toml.length ? toml.split(/\r?\n/) : [];
  const range = findTomlSectionRange(lines, sectionName);
  if (!range) {
    if (rawValue === null) return toml;
    if (lines.length > 0 && lines[lines.length - 1].trim() !== '') lines.push('');
    lines.push(`[${sectionName}]`, `${key} = ${rawValue}`);
    return lines.join('\n');
  }
  const re = new RegExp(`^\\s*${key}\\s*=`);
  for (let i = range.start + 1; i < range.end; i++) {
    if (re.test(lines[i])) {
      if (rawValue === null) lines.splice(i, 1);
      else lines[i] = `${key} = ${rawValue}`;
      return lines.join('\n');
    }
  }
  if (rawValue === null) return toml;
  const insertAt = range.end > range.start + 1 && lines[range.end - 1].trim() === '' ? range.end - 1 : range.end;
  lines.splice(insertAt, 0, `${key} = ${rawValue}`);
  return lines.join('\n');
}

function listTomlSubsections(toml: string, prefix: string): Array<{ name: string; values: Record<string, string> }> {
  const lines = toml.split(/\r?\n/);
  const result: Array<{ name: string; values: Record<string, string> }> = [];
  const pref = `${prefix}.`;
  for (let i = 0; i < lines.length; i++) {
    const hdr = isSectionHeader(lines[i]);
    if (!hdr || !hdr.startsWith(pref)) continue;
    const rawName = hdr.slice(pref.length).replace(/^"|"$/g, '').trim();
    if (!rawName || rawName.includes('.')) continue;
    let end = lines.length;
    for (let j = i + 1; j < lines.length; j++) {
      if (/^\s*\[/.test(lines[j])) {
        end = j;
        break;
      }
    }
    const vals: Record<string, string> = {};
    for (let k = i + 1; k < end; k++) {
      const mStr = lines[k].match(/^\s*([a-zA-Z0-9_-]+)\s*=\s*"((?:[^"\\]|\\.)*)"/);
      if (mStr) vals[mStr[1]] = unescapeTomlString(mStr[2]);
    }
    result.push({ name: rawName, values: vals });
  }
  return result;
}

function formatTomlProviderSection(prefix: string, name: string): string {
  return /^[a-zA-Z0-9_-]+$/.test(name) ? `${prefix}.${name}` : `${prefix}."${escapeTomlString(name)}"`;
}

// ---------- Penguin Root Resolver ----------

async function resolvePenguinConfigPath(conn: SshNodeConnection, home: string, isWin: boolean): Promise<string> {
  const primary = `${home}/.penguin/data/projects/default_project/.project_config.toml`;
  if (isWin || (await sftpFileExists(conn, primary, isWin))) return primary;
  try {
    const res = await conn.exec(
      `for d in /home/*/.penguin/data/projects/default_project/.project_config.toml; do [ -r "$d" ] && echo "$d" && break; done`,
      { timeoutMs: 5000 },
    );
    const alt = res.stdout.trim().split('\n')[0]?.trim();
    if (alt) return alt;
  } catch {}
  return primary;
}

// ---------- Read Config ----------

export async function readInternalSecrets(
  conn: SshNodeConnection,
  nodeTags: string[],
  agent: AgentType,
  provider?: string,
): Promise<{ baseUrl: string; apiKey: string; configPath: string }> {
  const isWin = nodeTags.includes('windows');
  const home = await resolveRemoteHome(conn, isWin);

  if (agent === 'claude') {
    const p = `${home}/.claude/settings.json`;
    const raw = (await sftpReadText(conn, p, isWin)) || '{}';
    let obj: { env?: Record<string, string> } = {};
    try { obj = JSON.parse(raw); } catch {}
    const env = obj.env || {};
    return {
      baseUrl: (env.ANTHROPIC_BASE_URL || '').trim(),
      apiKey: (env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_API_KEY || '').trim(),
      configPath: p,
    };
  }

  if (agent === 'codex') {
    const cfgPath = `${home}/.codex/config.toml`;
    const authPath = `${home}/.codex/auth.json`;
    const [cfgRaw, authRaw] = await Promise.all([
      sftpReadText(conn, cfgPath, isWin),
      sftpReadText(conn, authPath, isWin),
    ]);
    const cfg = cfgRaw || '';
    const activeProvider = (provider || getTopLevelTomlString(cfg, 'model_provider') || 'custom').trim();
    const secVals = getTomlSectionValues(cfg, formatTomlProviderSection('model_providers', activeProvider));
    let authKey = '';
    try {
      const auth = JSON.parse(authRaw || '{}') as { OPENAI_API_KEY?: string; tokens?: { access_token?: string } };
      authKey = auth.OPENAI_API_KEY || auth.tokens?.access_token || '';
    } catch {}
    const baseUrl = secVals.base_url || getTopLevelTomlString(cfg, 'base_url') || '';
    const apiKey = secVals.experimental_bearer_token || authKey || '';
    return { baseUrl: baseUrl.trim(), apiKey: apiKey.trim(), configPath: cfgPath };
  }

  if (agent === 'penguin') {
    const p = await resolvePenguinConfigPath(conn, home, isWin);
    const raw = (await sftpReadText(conn, p, isWin)) || '';
    const defRaw = getTopLevelTomlRaw(raw, 'default_model');
    const defProv = defRaw.match(/provider\s*=\s*"([^"]+)"/)?.[1] || '';
    const targetProv = (provider || defProv || 'custom').trim();
    const secVals = getTomlSectionValues(raw, formatTomlProviderSection('providers', targetProv));
    return {
      baseUrl: (secVals.base_url || '').trim(),
      apiKey: (secVals.api_key || '').trim(),
      configPath: p,
    };
  }

  return { baseUrl: '', apiKey: '', configPath: `${home}/.gemini/antigravity-cli/settings.json` };
}

export async function readRemoteAgentConfig(
  node: { id: string; tags: string[] },
  agent: AgentType,
  conn: SshNodeConnection,
): Promise<AgentConfigData> {
  const isWin = isWindowsNode(node);
  const home = await resolveRemoteHome(conn, isWin);

  if (agent === 'claude') {
    const configPath = `${home}/.claude/settings.json`;
    const raw = (await sftpReadText(conn, configPath, isWin)) || '{}';
    let s: { model?: string; env?: Record<string, string> } = {};
    try { s = JSON.parse(raw); } catch {}
    const env = s.env || {};
    const apiKeyEnvKey: 'ANTHROPIC_AUTH_TOKEN' | 'ANTHROPIC_API_KEY' =
      env.ANTHROPIC_API_KEY && !env.ANTHROPIC_AUTH_TOKEN ? 'ANTHROPIC_API_KEY' : 'ANTHROPIC_AUTH_TOKEN';
    const rawKey = (env[apiKeyEnvKey] || env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_API_KEY || '').trim();

    const sonnetVal = (env.ANTHROPIC_DEFAULT_SONNET_MODEL_NAME || env.ANTHROPIC_DEFAULT_SONNET_MODEL || '').trim();
    const opusVal = (env.ANTHROPIC_DEFAULT_OPUS_MODEL_NAME || env.ANTHROPIC_DEFAULT_OPUS_MODEL || '').trim();
    const haikuVal = (env.ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME || env.ANTHROPIC_DEFAULT_HAIKU_MODEL || '').trim();
    const rawTopModel = String(s.model || '').trim();
    const slotAlias = /^(sonnet|opus|haiku)$/i.test(rawTopModel) ? rawTopModel.toLowerCase() : '';

    // Resolve the actual effective model when settings.json uses a slot alias ('sonnet'/'opus'/'haiku')
    let resolvedRawModel = '';
    if (slotAlias === 'opus') {
      resolvedRawModel = opusVal || sonnetVal || (env.ANTHROPIC_MODEL || '').trim();
    } else if (slotAlias === 'haiku') {
      resolvedRawModel = haikuVal || sonnetVal || (env.ANTHROPIC_MODEL || '').trim();
    } else if (slotAlias === 'sonnet' || !rawTopModel) {
      resolvedRawModel = sonnetVal || (env.ANTHROPIC_MODEL || '').trim() || opusVal;
    } else {
      resolvedRawModel = rawTopModel;
    }

    const oneM = hasOneMSuffix(resolvedRawModel);
    const cleanModel = stripOneMSuffix(resolvedRawModel);

    return {
      nodeId: node.id,
      agent,
      configPath: '~/.claude/settings.json',
      baseUrl: (env.ANTHROPIC_BASE_URL || '').trim(),
      hasApiKey: Boolean(rawKey),
      apiKeyPreview: maskSecret(rawKey),
      model: cleanModel,
      oneM,
      ...(slotAlias ? { rawSlotModel: slotAlias } : {}),
      apiKeyEnvKey,
      claudeModels: {
        sonnet: sonnetVal,
        opus: opusVal,
        haiku: haikuVal,
      },
    };
  }

  if (agent === 'codex') {
    const cfgPath = `${home}/.codex/config.toml`;
    const authPath = `${home}/.codex/auth.json`;
    const [cfgRaw, authRaw] = await Promise.all([
      sftpReadText(conn, cfgPath, isWin),
      sftpReadText(conn, authPath, isWin),
    ]);
    const cfg = cfgRaw || '';
    const provider = getTopLevelTomlString(cfg, 'model_provider') || 'custom';
    const secVals = getTomlSectionValues(cfg, formatTomlProviderSection('model_providers', provider));
    let authObj: { OPENAI_API_KEY?: string; tokens?: { access_token?: string } } = {};
    try { authObj = JSON.parse(authRaw || '{}'); } catch {}
    const hasOfficialAuth = Boolean(authObj.tokens && authObj.tokens.access_token);
    const expToken = (secVals.experimental_bearer_token || '').trim();
    const authKey = (authObj.OPENAI_API_KEY || '').trim();
    const effectiveKey = expToken || authKey;
    const useExperimentalToken = expToken ? true : hasOfficialAuth && !authKey;

    return {
      nodeId: node.id,
      agent,
      configPath: '~/.codex/config.toml',
      baseUrl: (secVals.base_url || getTopLevelTomlString(cfg, 'base_url') || '').trim(),
      hasApiKey: Boolean(effectiveKey),
      apiKeyPreview: maskSecret(effectiveKey),
      model: getTopLevelTomlString(cfg, 'model'),
      provider,
      wireApi: secVals.wire_api || 'responses',
      reasoningEffort: getTopLevelTomlString(cfg, 'model_reasoning_effort'),
      useExperimentalToken,
      hasOfficialAuth,
    };
  }

  if (agent === 'penguin') {
    const cfgPath = await resolvePenguinConfigPath(conn, home, isWin);
    const raw = (await sftpReadText(conn, cfgPath, isWin)) || '';
    const defRaw = getTopLevelTomlRaw(raw, 'default_model');
    const defProvider = defRaw.match(/provider\s*=\s*"([^"]+)"/)?.[1] || '';
    const defModelId = defRaw.match(/model_id\s*=\s*"([^"]+)"/)?.[1] || '';

    const groups: PenguinGroupConfig[] = listTomlSubsections(raw, 'providers').map((g) => {
      const k = (g.values.api_key || '').trim();
      return {
        name: g.name,
        baseUrl: (g.values.base_url || '').trim(),
        clientType: (g.values.client_type || '').trim(),
        hasApiKey: Boolean(k),
        apiKeyPreview: maskSecret(k),
      };
    });

    const activeGroup = groups.find((g) => g.name === defProvider) || groups[0] || null;
    const penguinModels: Array<{ provider: string; modelId: string; isDefault?: boolean }> = [];
    // Parse existing models via CLI without leaking keys
    try {
      const envInit =
        'export PATH="$HOME/.local/bin:$HOME/.local/node/bin:$HOME/.npm-global/bin:/usr/local/bin:/opt/homebrew/bin:$PATH"; ';
      const cmd = isWin
        ? encodePowerShell('penguin config model list')
        : `${envInit}penguin config model list < /dev/null 2>/dev/null || true`;
      const res = await conn.exec(cmd, { timeoutMs: 8000 });
      let inModels = false;
      for (const line of res.stdout.split(/\r?\n/)) {
        if (line.trim() === 'Models:') { inModels = true; continue; }
        if (!inModels || !line.trim()) continue;
        const isDef = line.trimStart().startsWith('*');
        const cols = line.replace(/^\s*\*?\s*/, '').split(/\s+/);
        if (cols.length >= 2) {
          penguinModels.push({ provider: cols[0], modelId: cols[1], isDefault: isDef });
        }
      }
    } catch {}

    return {
      nodeId: node.id,
      agent,
      configPath: cfgPath.startsWith(home) ? `~${cfgPath.slice(home.length)}` : cfgPath,
      baseUrl: activeGroup?.baseUrl || '',
      hasApiKey: Boolean(activeGroup?.hasApiKey),
      apiKeyPreview: activeGroup?.apiKeyPreview || '',
      model: defModelId,
      provider: activeGroup?.name || defProvider || 'custom',
      clientType: activeGroup?.clientType || 'openai-chat',
      penguinGroups: groups,
      penguinModels: penguinModels.slice(0, 120),
    };
  }

  // agy — Google OAuth managed CLI
  const tokenPath = `${home}/.gemini/antigravity-cli/antigravity-oauth-token`;
  const hasOauth = await sftpFileExists(conn, tokenPath, isWin);
  return {
    nodeId: node.id,
    agent: 'agy',
    configPath: '~/.gemini/antigravity-cli',
    baseUrl: '',
    hasApiKey: hasOauth,
    apiKeyPreview: hasOauth ? 'Google OAuth' : '',
    model: '',
    note: hasOauth ? '已登录 Google OAuth' : '尚未检测到 OAuth 登录凭证',
  };
}

// ---------- Write Config (cc-switch surgical merge) ----------

export async function updateRemoteAgentConfig(
  node: { id: string; tags: string[] },
  agent: AgentType,
  input: AgentConfigUpdateInput,
  conn: SshNodeConnection,
): Promise<AgentConfigData> {
  const isWin = isWindowsNode(node);
  const home = await resolveRemoteHome(conn, isWin);

  if (agent === 'claude') {
    const configPath = `${home}/.claude/settings.json`;
    const raw = (await sftpReadText(conn, configPath, isWin)) || '{}';
    let s: Record<string, unknown> = {};
    try { s = JSON.parse(raw) as Record<string, unknown>; } catch {}
    const env: Record<string, string> = { ...((s.env as Record<string, string>) || {}) };

    if (input.baseUrl !== undefined) {
      const cleanUrl = normalizeAgentBaseUrl(input.baseUrl, 'claude');
      if (cleanUrl) env.ANTHROPIC_BASE_URL = cleanUrl;
      else delete env.ANTHROPIC_BASE_URL;
    }

    const keyName: 'ANTHROPIC_AUTH_TOKEN' | 'ANTHROPIC_API_KEY' =
      input.apiKeyEnvKey ||
      (env.ANTHROPIC_API_KEY && !env.ANTHROPIC_AUTH_TOKEN ? 'ANTHROPIC_API_KEY' : 'ANTHROPIC_AUTH_TOKEN');

    if (input.clearApiKey) {
      delete env.ANTHROPIC_AUTH_TOKEN;
      delete env.ANTHROPIC_API_KEY;
    } else if (input.apiKey && input.apiKey.trim()) {
      env[keyName] = input.apiKey.trim();
    }

    if (input.model !== undefined) {
      const rawM = input.model.trim();
      const effectiveModel = rawM
        ? applyClaudeOneM(rawM, input.oneM ?? hasOneMSuffix(rawM))
        : '';
      if (effectiveModel) {
        s.model = effectiveModel;
        env.ANTHROPIC_MODEL = effectiveModel;
        env.ANTHROPIC_DEFAULT_SONNET_MODEL = effectiveModel;
        env.ANTHROPIC_DEFAULT_SONNET_MODEL_NAME = effectiveModel;
      } else {
        delete s.model;
        delete env.ANTHROPIC_MODEL;
      }
    }

    if (input.claudeModels) {
      const pairs: Array<[keyof NonNullable<AgentConfigUpdateInput['claudeModels']>, string, string]> = [
        ['sonnet', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL_NAME'],
        ['opus', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL_NAME'],
        ['haiku', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME'],
      ];
      for (const [field, envKey, nameKey] of pairs) {
        const val = input.claudeModels[field];
        if (val === undefined) continue;
        const clean = val.trim();
        if (clean) {
          env[envKey] = clean;
          env[nameKey] = clean;
        } else if (field !== 'sonnet' || !input.model?.trim()) {
          delete env[envKey];
          delete env[nameKey];
        }
      }
    }

    s.env = env;
    await sftpBackupFile(conn, configPath, isWin);
    await sftpWriteText(conn, configPath, JSON.stringify(s, null, 2) + '\n', isWin, 0o600);
    return readRemoteAgentConfig(node, agent, conn);
  }

  if (agent === 'codex') {
    const cfgPath = `${home}/.codex/config.toml`;
    const authPath = `${home}/.codex/auth.json`;
    const [cfgRaw, authRaw] = await Promise.all([
      sftpReadText(conn, cfgPath, isWin),
      sftpReadText(conn, authPath, isWin),
    ]);
    let cfg = cfgRaw || '';
    const provider = (input.provider || getTopLevelTomlString(cfg, 'model_provider') || 'custom').trim();
    const secName = formatTomlProviderSection('model_providers', provider);

    if (input.provider !== undefined && input.provider.trim()) {
      cfg = setTopLevelTomlLine(cfg, 'model_provider', `"${escapeTomlString(provider)}"`);
    }
    if (input.model !== undefined) {
      // Never write Claude's [1m] suffix into Codex; preserve existing model if left empty
      const m = stripOneMSuffix(input.model);
      if (m) {
        cfg = setTopLevelTomlLine(cfg, 'model', `"${escapeTomlString(m)}"`);
      }
    }
    if (input.reasoningEffort !== undefined) {
      const eff = input.reasoningEffort.trim();
      cfg = setTopLevelTomlLine(cfg, 'model_reasoning_effort', eff ? `"${escapeTomlString(eff)}"` : null);
    }

    const existingSec = getTomlSectionValues(cfg, secName);
    if (!existingSec.name && provider !== 'openai') {
      cfg = setTomlSectionKey(cfg, secName, 'name', `"${escapeTomlString(provider)}"`);
    }
    if (input.wireApi !== undefined && input.wireApi.trim()) {
      cfg = setTomlSectionKey(cfg, secName, 'wire_api', `"${escapeTomlString(input.wireApi.trim())}"`);
    } else if (!existingSec.wire_api && provider !== 'openai') {
      cfg = setTomlSectionKey(cfg, secName, 'wire_api', `"responses"`);
    }
    if (input.baseUrl !== undefined) {
      const u = normalizeAgentBaseUrl(input.baseUrl, 'codex');
      cfg = setTomlSectionKey(cfg, secName, 'base_url', u ? `"${escapeTomlString(u)}"` : null);
    }

    let authObj: Record<string, unknown> = {};
    try { authObj = JSON.parse(authRaw || '{}') as Record<string, unknown>; } catch {}
    const useExp = Boolean(input.useExperimentalToken);
    let authChanged = false;

    if (input.clearApiKey) {
      cfg = setTomlSectionKey(cfg, secName, 'experimental_bearer_token', null);
      if ('OPENAI_API_KEY' in authObj) {
        delete authObj.OPENAI_API_KEY;
        authChanged = true;
      }
    } else if (input.apiKey && input.apiKey.trim()) {
      const key = input.apiKey.trim();
      if (useExp) {
        cfg = setTomlSectionKey(cfg, secName, 'experimental_bearer_token', `"${escapeTomlString(key)}"`);
        cfg = setTomlSectionKey(cfg, secName, 'requires_openai_auth', 'false');
      } else {
        cfg = setTomlSectionKey(cfg, secName, 'experimental_bearer_token', null);
        cfg = setTomlSectionKey(cfg, secName, 'requires_openai_auth', 'true');
        // Explicitly switch to apikey mode so old ChatGPT OAuth tokens never shadow the API key
        authObj.auth_mode = 'apikey';
        authObj.OPENAI_API_KEY = key;
        authChanged = true;
      }
    } else if (input.useExperimentalToken !== undefined) {
      const prevExp = (existingSec.experimental_bearer_token || '').trim();
      const prevAuth = typeof authObj.OPENAI_API_KEY === 'string' ? authObj.OPENAI_API_KEY.trim() : '';
      if (useExp && !prevExp && prevAuth) {
        cfg = setTomlSectionKey(cfg, secName, 'experimental_bearer_token', `"${escapeTomlString(prevAuth)}"`);
        cfg = setTomlSectionKey(cfg, secName, 'requires_openai_auth', 'false');
      } else if (!useExp && prevExp) {
        cfg = setTomlSectionKey(cfg, secName, 'experimental_bearer_token', null);
        cfg = setTomlSectionKey(cfg, secName, 'requires_openai_auth', 'true');
        authObj.auth_mode = 'apikey';
        authObj.OPENAI_API_KEY = prevExp;
        authChanged = true;
      }
    }

    await sftpBackupFile(conn, cfgPath, isWin);
    await sftpWriteText(conn, cfgPath, cfg.endsWith('\n') ? cfg : `${cfg}\n`, isWin, 0o600);
    if (authChanged) {
      await sftpBackupFile(conn, authPath, isWin);
      await sftpWriteText(conn, authPath, JSON.stringify(authObj, null, 2) + '\n', isWin, 0o600);
    }
    return readRemoteAgentConfig(node, agent, conn);
  }

  if (agent === 'penguin') {
    const cfgPath = await resolvePenguinConfigPath(conn, home, isWin);
    let raw = (await sftpReadText(conn, cfgPath, isWin)) || '';
    const provider = (input.provider || 'custom').trim();
    const secName = formatTomlProviderSection('providers', provider);

    if (input.baseUrl !== undefined) {
      const u = input.baseUrl.trim().replace(/\/+$/, '');
      raw = setTomlSectionKey(raw, secName, 'base_url', u ? `"${escapeTomlString(u)}"` : null);
    }
    if (input.clientType !== undefined) {
      const ct = input.clientType.trim();
      raw = setTomlSectionKey(raw, secName, 'client_type', ct ? `"${escapeTomlString(ct)}"` : null);
    }
    if (input.clearApiKey) {
      raw = setTomlSectionKey(raw, secName, 'api_key', null);
    } else if (input.apiKey && input.apiKey.trim()) {
      raw = setTomlSectionKey(raw, secName, 'api_key', `"${escapeTomlString(input.apiKey.trim())}"`);
    }
    if (input.model !== undefined && input.model.trim()) {
      const m = input.model.trim();
      raw = setTopLevelTomlLine(
        raw,
        'default_model',
        `{ provider = "${escapeTomlString(provider)}", model_id = "${escapeTomlString(m)}" }`,
      );
    }
    await sftpWriteText(conn, cfgPath, raw.endsWith('\n') ? raw : `${raw}\n`, isWin, 0o600);
    return readRemoteAgentConfig(node, agent, conn);
  }

  return readRemoteAgentConfig(node, agent, conn);
}

// ---------- Fetch Models via Target Node (supports LAN/EasyTier-internal baseUrl) ----------

export async function fetchRemoteAgentConfigModels(
  node: { id: string; tags: string[] },
  params: { agent: AgentType; baseUrl?: string; apiKey?: string; fallbackApiKey?: string; provider?: string },
  conn: SshNodeConnection,
): Promise<{ models: ModelOption[]; sourceUrl: string }> {
  const isWin = isWindowsNode(node);

  if (params.agent === 'agy') {
    const envInit =
      'export PATH="$HOME/.local/bin:$HOME/.local/node/bin:$HOME/.npm-global/bin:/usr/local/bin:/opt/homebrew/bin:$PATH"; ';
    const cmd = isWin ? encodePowerShell('agy models') : `${envInit}agy models < /dev/null`;
    const res = await conn.exec(cmd, { timeoutMs: 17_000 });
    const parsed: ModelOption[] = [];
    for (const line of res.stdout.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('Fetching')) continue;
      const parts = trimmed.split('\t');
      if (parts.length >= 2) parsed.push({ id: parts[0].trim(), label: parts.slice(1).join(' ').trim() });
      else if (/^[a-z0-9._/-]+$/i.test(trimmed)) parsed.push({ id: trimmed, label: trimmed });
    }
    if (parsed.length === 0) throw new Error('agy models 未返回模型列表');
    return { models: parsed, sourceUrl: 'agy models' };
  }

  const stored = await readInternalSecrets(conn, node.tags, params.agent, params.provider);
  const rawBase = (params.baseUrl?.trim() || stored.baseUrl || '').replace(/\/+$/, '');
  const token = (params.apiKey?.trim() || params.fallbackApiKey?.trim() || stored.apiKey || '').trim();
  if (!rawBase) {
    throw new Error('请先填写 Base URL');
  }
  normalizeAgentBaseUrl(rawBase, params.agent);

  const candidates = rawBase.endsWith('/models')
    ? [rawBase]
    : /\/v\d+(?:beta)?$/i.test(rawBase)
      ? [`${rawBase}/models`, `${rawBase.replace(/\/v\d+(?:beta)?$/i, '')}/models`]
      : [`${rawBase}/v1/models`, `${rawBase}/models`];

  const parsePayload = (rawText: string): ModelOption[] => {
    const obj = JSON.parse(rawText) as
      | Array<{ id?: string; name?: string; display_name?: string }>
      | { data?: Array<{ id?: string; name?: string; display_name?: string }>; models?: Array<{ id?: string; name?: string; display_name?: string }> };
    const arr = Array.isArray(obj) ? obj : obj.data || obj.models || [];
    const seen = new Set<string>();
    const out: ModelOption[] = [];
    for (const item of arr) {
      const rawId = String(item?.id || item?.name || '').trim().replace(/^models\//, '');
      if (!rawId || seen.has(rawId)) continue;
      seen.add(rawId);
      const dn = String(item?.display_name || '').trim();
      out.push({ id: rawId, label: dn && dn !== rawId ? `${dn} · ${rawId}` : rawId });
    }
    return out;
  };

  let lastErr = '未返回有效模型列表';
  for (const url of candidates) {
    try {
      if (isWin) {
        // Send standard token-based auth header first; only retry with x-api-key + anthropic-version on 401/403
        // so Anthropic-cloaking proxies return normal OpenAI-compatible model IDs instead of obfuscated aliases.
        const ps = `
$u = ${psSingleQuote(url)}
$tok = ${psSingleQuote(token)}
function Try-Fetch($hdrs) {
  try {
    $resp = Invoke-WebRequest -Uri $u -Headers $hdrs -TimeoutSec 14 -UseBasicParsing
    return @{ status = [int]$resp.StatusCode; body = $resp.Content }
  } catch {
    $code = 0
    if ($_.Exception.Response) { try { $code = [int]$_.Exception.Response.StatusCode } catch {} }
    return @{ status = $code; error = $_.Exception.Message }
  }
}
$h1 = @{ Accept = 'application/json' }
if ($tok) { $h1['Authorization'] = "Bearer $tok" }
$r = Try-Fetch $h1
if ($tok -and ($r.status -eq 401 -or $r.status -eq 403)) {
  $h2 = @{ Accept = 'application/json'; 'x-api-key' = $tok; 'anthropic-version' = '2023-06-01' }
  $r = Try-Fetch $h2
}
Write-Output ('AGENTHUB_JSON:' + ($r | ConvertTo-Json -Compress))
`;
        const res = await conn.exec(encodePowerShell(ps, false), { timeoutMs: 17_000 });
        const parsed = extractMarkedJson<{ status: number; body?: string; error?: string }>(res.stdout);
        if (!parsed || parsed.status < 200 || parsed.status >= 300 || !parsed.body) {
          lastErr = parsed?.status === 401 || parsed?.status === 403
            ? `鉴权失败 (HTTP ${parsed.status})`
            : parsed?.status
              ? `HTTP ${parsed.status}`
              : parsed?.error || '请求失败';
          continue;
        }
        const models = parsePayload(parsed.body);
        if (models.length > 0) return { models, sourceUrl: url };
        lastErr = '响应中未包含模型条目';
      } else {
        const marker = '___OVIS_HTTP_CODE___:';
        const safeTok = token.replace(/[\r\n"\\]/g, '');
        const runCurl = async (headers: string[]) => {
          const res = await conn.exec(
            `curl -sS --max-time 14 -K - -w '\\n${marker}%{http_code}' ${shellQuote(url)} 2>/dev/null || printf '\\n${marker}0'`,
            { stdin: headers.join('\n') + '\n', timeoutMs: 16_000 },
          );
          const idx = res.stdout.lastIndexOf(marker);
          const body = (idx !== -1 ? res.stdout.slice(0, idx) : res.stdout).trim();
          const httpCode = Number((idx !== -1 ? res.stdout.slice(idx + marker.length) : '0').trim()) || 0;
          return { body, httpCode };
        };

        // Always try pure OpenAI-compatible Bearer header first; only fall back to x-api-key + anthropic-version on 401/403
        const bearerHdrs = ['header = "Accept: application/json"'];
        if (safeTok) bearerHdrs.push(`header = "${['Authorization', ': ', 'Bea', 'rer ', safeTok].join('')}"`);
        let { body, httpCode } = await runCurl(bearerHdrs);
        if (safeTok && (httpCode === 401 || httpCode === 403)) {
          const antHdrs = [
            'header = "Accept: application/json"',
            `header = "x-api-key: ${safeTok}"`,
            'header = "anthropic-version: 2023-06-01"',
          ];
          ({ body, httpCode } = await runCurl(antHdrs));
        }

        if (httpCode === 401 || httpCode === 403) {
          lastErr = `鉴权失败 (HTTP ${httpCode})`;
          continue;
        }
        if (httpCode < 200 || httpCode >= 300) {
          lastErr = httpCode === 0 ? '无法连接 Base URL 或超时' : `HTTP ${httpCode}`;
          continue;
        }
        const models = parsePayload(body);
        if (models.length > 0) return { models, sourceUrl: url };
        lastErr = '响应中未包含模型条目';
      }
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
    }
  }
  throw new Error(`获取模型失败：${lastErr}`);
}
