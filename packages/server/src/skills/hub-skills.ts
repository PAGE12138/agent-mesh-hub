import { createHash, randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  HubSkillRecord,
  HubSkillSource,
  HubSkillSummary,
  NodeRecord,
  ProjectConfigData,
  RemoteDiscoveredSkill,
} from '@agenthub/shared';
import { config } from '../config.js';
import type { HubStore } from '../db/store.js';
import type { SshNodeConnection } from '../ssh/node-pool.js';
import { shellQuote } from '../ssh/node-pool.js';
import { encodePowerShell, extractMarkedJson, isWindowsNode, psSingleQuote } from '../ssh/windows-ps.js';

const execFileAsync = promisify(execFile);

const MAX_SKILL_FILES = 60;
const MAX_SINGLE_FILE_BYTES = 2 * 1024 * 1024;
const MAX_SKILL_TOTAL_BYTES = 16 * 1024 * 1024;

// In-memory sync cache: `${nodeId}:${skillId}` -> { hash, remoteSkillMdPath }
const syncedSkillCache = new Map<string, { hash: string; remoteSkillMdPath: string }>();

export function getSkillsRootDir(): string {
  const dir = path.join(config.dataDir, 'skills');
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function sanitizeSkillId(raw: string): string {
  const clean = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  if (!clean || clean === '.' || clean === '..' || clean.includes('..')) {
    throw new Error('Skill ID 仅支持小写字母、数字、点、下划线和连字符');
  }
  return clean;
}

function getSkillDir(id: string): string {
  const safeId = sanitizeSkillId(id);
  const root = path.resolve(getSkillsRootDir());
  const target = path.resolve(root, safeId);
  if (!target.startsWith(`${root}${path.sep}`)) {
    throw new Error('非法 Skill 路径');
  }
  return target;
}

export function parseSkillFrontmatter(md: string, fallbackId: string): { name: string; description: string } {
  const text = String(md || '').replace(/^\uFEFF/, '');
  let name = '';
  let description = '';

  const fmMatch = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (fmMatch) {
    const lines = fmMatch[1].split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const nm = line.match(/^name:\s*(.+)$/i);
      if (nm && !name) {
        name = nm[1].trim().replace(/^["']|["']$/g, '').trim();
        continue;
      }
      const dm = line.match(/^description:\s*(.*)$/i);
      if (dm && !description) {
        const rest = dm[1].trim();
        if (rest === '|' || rest === '>' || rest === '|-' || rest === '>-') {
          const blockLines: string[] = [];
          for (let j = i + 1; j < lines.length; j++) {
            if (/^\s+/.test(lines[j])) blockLines.push(lines[j].trim());
            else break;
          }
          description = blockLines.join(' ').trim();
        } else {
          description = rest.replace(/^["']|["']$/g, '').trim();
        }
      }
    }
  }

  if (!description) {
    const body = fmMatch ? text.slice(fmMatch[0].length) : text;
    for (const line of body.split(/\r?\n/)) {
      const t = line.trim();
      if (!t || t.startsWith('#')) continue;
      description = t.slice(0, 140);
      break;
    }
  }

  return {
    name: name || fallbackId,
    description: description.slice(0, 220),
  };
}

function ensureFrontmatter(content: string, id: string, name?: string, description?: string): string {
  const raw = String(content || '').replace(/^\uFEFF/, '');
  const cleanName = (name || '').trim();
  const cleanDesc = (description || '').trim();
  const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---(\r?\n|$)/);

  if (fmMatch) {
    if (!cleanName && !cleanDesc) return raw;
    let lines = fmMatch[1].split(/\r?\n/);
    if (cleanName) {
      const idx = lines.findIndex((l) => /^name:/i.test(l));
      const nextLine = `name: ${JSON.stringify(cleanName)}`;
      if (idx !== -1) lines[idx] = nextLine;
      else lines.unshift(nextLine);
    }
    if (cleanDesc) {
      const idx = lines.findIndex((l) => /^description:/i.test(l));
      const nextLine = `description: ${JSON.stringify(cleanDesc)}`;
      if (idx !== -1) lines[idx] = nextLine;
      else lines.push(nextLine);
    }
    return `---\n${lines.join('\n')}\n---\n${raw.slice(fmMatch[0].length)}`;
  }

  const headerLines = ['---', `name: ${JSON.stringify(cleanName || id)}`];
  if (cleanDesc) headerLines.push(`description: ${JSON.stringify(cleanDesc)}`);
  headerLines.push('---', '');
  return `${headerLines.join('\n')}\n${raw}`;
}

function walkRelativeFiles(baseDir: string): string[] {
  const out: string[] = [];
  const walk = (rel: string) => {
    if (out.length >= MAX_SKILL_FILES) return;
    const full = rel ? path.join(baseDir, rel) : baseDir;
    const entries = readdirSync(full, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (out.length >= MAX_SKILL_FILES) break;
      if (ent.name === '.git' || ent.name === 'node_modules' || ent.name === '.ovis-skill-hash') continue;
      const childRel = rel ? `${rel}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        walk(childRel);
      } else if (ent.isFile()) {
        out.push(childRel);
      }
    }
  };
  walk('');
  return out;
}

function readSkillFromDisk(store: HubStore, id: string, includeContent: boolean): HubSkillRecord | HubSkillSummary | null {
  const dir = getSkillDir(id);
  const skillMdPath = path.join(dir, 'SKILL.md');
  if (!existsSync(skillMdPath)) return null;
  const content = readFileSync(skillMdPath, 'utf8').replace(/^\uFEFF/, '');
  const meta = parseSkillFrontmatter(content, id);
  const files = walkRelativeFiles(dir);
  const hash = createHash('sha256');
  let latestMtime = statSync(skillMdPath).mtimeMs;
  for (const rel of files) {
    const abs = path.join(dir, rel);
    try {
      const st = statSync(abs);
      if (st.mtimeMs > latestMtime) latestMtime = st.mtimeMs;
      hash.update(rel);
      hash.update('\0');
      if (st.size <= MAX_SINGLE_FILE_BYTES) {
        hash.update(readFileSync(abs));
      } else {
        hash.update(String(st.size));
      }
      hash.update('\0');
    } catch {}
  }
  const setting = store.getSkillSetting(id);
  const summary: HubSkillSummary = {
    id,
    name: meta.name,
    description: meta.description,
    source: setting?.source || 'manual',
    sourceRef: setting?.sourceRef || '',
    defaultEnabled: setting?.defaultEnabled || false,
    files,
    hash: hash.digest('hex').slice(0, 16),
    updatedAt: Math.max(Math.floor(latestMtime), setting?.updatedAt || 0),
  };
  if (includeContent) {
    return { ...summary, content };
  }
  return summary;
}

export function listHubSkills(store: HubStore): HubSkillSummary[] {
  const root = getSkillsRootDir();
  const entries = readdirSync(root, { withFileTypes: true });
  const out: HubSkillSummary[] = [];
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    try {
      const safeId = sanitizeSkillId(ent.name);
      const item = readSkillFromDisk(store, safeId, false) as HubSkillSummary | null;
      if (item) out.push(item);
    } catch {}
  }
  out.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
  return out;
}

export function getHubSkill(store: HubStore, id: string): HubSkillRecord | null {
  return readSkillFromDisk(store, id, true) as HubSkillRecord | null;
}

export function upsertHubSkill(
  store: HubStore,
  input: {
    id: string;
    name?: string;
    description?: string;
    content: string;
    defaultEnabled?: boolean;
    source?: HubSkillSource;
    sourceRef?: string;
  },
): HubSkillRecord {
  const safeId = sanitizeSkillId(input.id);
  const dir = getSkillDir(safeId);
  mkdirSync(dir, { recursive: true });
  const finalContent = ensureFrontmatter(input.content, safeId, input.name, input.description);
  writeFileSync(path.join(dir, 'SKILL.md'), finalContent.endsWith('\n') ? finalContent : `${finalContent}\n`, 'utf8');
  store.upsertSkillSetting({
    skillId: safeId,
    ...(input.defaultEnabled !== undefined ? { defaultEnabled: input.defaultEnabled } : {}),
    ...(input.source !== undefined ? { source: input.source } : {}),
    ...(input.sourceRef !== undefined ? { sourceRef: input.sourceRef } : {}),
  });
  invalidateSkillSyncCache(safeId);
  return getHubSkill(store, safeId)!;
}

export function patchHubSkill(
  store: HubStore,
  id: string,
  patch: {
    name?: string;
    description?: string;
    content?: string;
    defaultEnabled?: boolean;
  },
): HubSkillRecord | null {
  const existing = getHubSkill(store, id);
  if (!existing) return null;
  if (patch.content !== undefined || patch.name !== undefined || patch.description !== undefined) {
    const dir = getSkillDir(existing.id);
    const nextContent = ensureFrontmatter(
      patch.content !== undefined ? patch.content : existing.content,
      existing.id,
      patch.name,
      patch.description,
    );
    writeFileSync(path.join(dir, 'SKILL.md'), nextContent.endsWith('\n') ? nextContent : `${nextContent}\n`, 'utf8');
    invalidateSkillSyncCache(existing.id);
  }
  if (patch.defaultEnabled !== undefined) {
    store.upsertSkillSetting({ skillId: existing.id, defaultEnabled: patch.defaultEnabled });
  }
  return getHubSkill(store, existing.id);
}

export function deleteHubSkill(store: HubStore, id: string): boolean {
  const safeId = sanitizeSkillId(id);
  const dir = getSkillDir(safeId);
  const existed = existsSync(dir);
  if (existed) {
    rmSync(dir, { recursive: true, force: true });
  }
  store.deleteSkillSetting(safeId);
  invalidateSkillSyncCache(safeId);
  return existed;
}

export function invalidateSkillSyncCache(skillId?: string) {
  if (!skillId) {
    syncedSkillCache.clear();
    return;
  }
  const suffix = `:${skillId}`;
  for (const key of Array.from(syncedSkillCache.keys())) {
    if (key.endsWith(suffix)) syncedSkillCache.delete(key);
  }
}

export function resolveEffectiveProjectSkills(store: HubStore, nodeId: string, cwd: string): HubSkillSummary[] {
  const all = listHubSkills(store);
  const cfg = store.getProjectSkillConfig(nodeId, cwd);
  const enSet = new Set(cfg.enabledSkills);
  const disSet = new Set(cfg.disabledSkills);
  return all.filter((sk) => enSet.has(sk.id) || (sk.defaultEnabled && !disSet.has(sk.id)));
}

/**
 * Detect any explicitly invoked central Hub skills via `/skill-id` tokens in a user prompt
 * (both leading `/oil-ui ...` and inline `请用 /oil-ui 和 /oil-ux ...`).
 */
export function extractInvokedCentralSkillIds(store: HubStore, prompt: string): string[] {
  const all = listHubSkills(store);
  if (all.length === 0 || !prompt) return [];
  const validIds = new Map<string, string>();
  for (const sk of all) validIds.set(sk.id.toLowerCase(), sk.id);

  const found: string[] = [];
  const seen = new Set<string>();
  const re = /(?:^|[\s，。！？；、,;()\[\]])\/([a-zA-Z0-9][a-zA-Z0-9._-]{0,63})(?=$|[\s，。！？；、,;()\[\]])/g;
  for (const m of prompt.matchAll(re)) {
    const raw = (m[1] || '').toLowerCase();
    const realId = validIds.get(raw);
    if (realId && !seen.has(realId)) {
      seen.add(realId);
      found.push(realId);
    }
  }
  return found;
}

// ---------- GitHub URL Import ----------

function parseGitHubUrl(rawUrl: string): { cloneUrl: string; branch?: string; subPath?: string } {
  const trimmed = rawUrl.trim();
  if (!/^https?:\/\/[a-zA-Z0-9._-]+(\/[^\s"'`$;&|<>]*)?$/.test(trimmed)) {
    throw new Error('请输入有效的 HTTPS Git 仓库地址（例如 https://github.com/owner/repo）');
  }
  const treeMatch = trimmed.match(/^(https?:\/\/[^/]+\/[^/]+\/[^/]+?)(?:\.git)?\/tree\/([^/]+)(?:\/(.+))?$/);
  if (treeMatch) {
    return {
      cloneUrl: `${treeMatch[1].replace(/\.git$/, '')}.git`,
      branch: treeMatch[2],
      subPath: treeMatch[3]?.replace(/\/+$/, ''),
    };
  }
  const cleanBase = trimmed.replace(/\/+$/, '');
  return {
    cloneUrl: cleanBase.endsWith('.git') ? cleanBase : `${cleanBase}.git`,
  };
}

function findSkillDirsInTree(rootDir: string, maxDepth = 4): string[] {
  const found: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > maxDepth || found.length >= 25) return;
    if (existsSync(path.join(dir, 'SKILL.md'))) {
      found.push(dir);
      return;
    }
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      if (ent.name === '.git' || ent.name === 'node_modules' || ent.name === 'dist' || ent.name === '.next') continue;
      walk(path.join(dir, ent.name), depth + 1);
    }
  };
  walk(rootDir, 0);
  return found;
}

function copySkillDirBounded(srcDir: string, dstDir: string) {
  let copiedFiles = 0;
  let copiedBytes = 0;
  rmSync(dstDir, { recursive: true, force: true });
  mkdirSync(dstDir, { recursive: true });

  const copyRec = (curSrc: string, curDst: string) => {
    const entries = readdirSync(curSrc, { withFileTypes: true });
    for (const ent of entries) {
      if (copiedFiles >= MAX_SKILL_FILES) break;
      if (ent.name === '.git' || ent.name === 'node_modules') continue;
      const sPath = path.join(curSrc, ent.name);
      const dPath = path.join(curDst, ent.name);
      if (ent.isDirectory()) {
        mkdirSync(dPath, { recursive: true });
        copyRec(sPath, dPath);
      } else if (ent.isFile()) {
        const st = statSync(sPath);
        if (st.size > MAX_SINGLE_FILE_BYTES) continue;
        if (copiedBytes + st.size > MAX_SKILL_TOTAL_BYTES) continue;
        cpSync(sPath, dPath);
        copiedFiles++;
        copiedBytes += st.size;
      }
    }
  };
  copyRec(srcDir, dstDir);
}

export async function importSkillsFromGitHub(store: HubStore, rawUrl: string): Promise<HubSkillSummary[]> {
  const { cloneUrl, branch, subPath } = parseGitHubUrl(rawUrl);
  const tmpDir = path.join(os.tmpdir(), `ovis-skill-git-${randomBytes(5).toString('hex')}`);
  try {
    const args = ['clone', '--depth', '1', '--single-branch'];
    if (branch) args.push('--branch', branch);
    args.push(cloneUrl, tmpDir);
    await execFileAsync('git', args, {
      timeout: 45_000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });

    const searchRoot = subPath ? path.join(tmpDir, subPath) : tmpDir;
    if (!existsSync(searchRoot)) {
      throw new Error(`仓库中未找到子路径：${subPath}`);
    }
    const skillDirs = findSkillDirsInTree(searchRoot);
    if (skillDirs.length === 0) {
      throw new Error('该仓库中未发现任何包含 SKILL.md 的目录');
    }

    const repoSlug = cloneUrl.replace(/\.git$/, '').split('/').pop() || 'skill';
    const imported: HubSkillSummary[] = [];

    for (const srcDir of skillDirs) {
      const md = readFileSync(path.join(srcDir, 'SKILL.md'), 'utf8');
      const folderName = path.resolve(srcDir) === path.resolve(tmpDir) ? repoSlug : path.basename(srcDir);
      const parsed = parseSkillFrontmatter(md, folderName);
      const slug = sanitizeSkillId(folderName || parsed.name);
      const targetDir = getSkillDir(slug);
      copySkillDirBounded(srcDir, targetDir);
      store.upsertSkillSetting({
        skillId: slug,
        source: 'github',
        sourceRef: rawUrl.trim(),
      });
      invalidateSkillSyncCache(slug);
      const item = readSkillFromDisk(store, slug, false) as HubSkillSummary | null;
      if (item) imported.push(item);
    }

    return imported;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`从 GitHub 导入失败：${msg}`);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

// ---------- Remote Node SFTP Helpers (POSIX + Windows 11, zero python3) ----------

function toSftpPath(filePath: string, isWin: boolean): string {
  if (isWin) {
    const p = filePath.replace(/\\/g, '/');
    return /^[a-zA-Z]:\//.test(p) ? `/${p}` : p;
  }
  return filePath;
}

async function resolveRemoteHome(conn: SshNodeConnection, isWin: boolean): Promise<string> {
  if (isWin) {
    const res = await conn.exec(encodePowerShell('Write-Output $env:USERPROFILE', false), { timeoutMs: 8000 });
    const home = res.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).pop();
    if (!home) throw new Error('无法解析 Windows USERPROFILE 目录');
    return home.replace(/\\/g, '/').replace(/\/+$/, '');
  }
  const res = await conn.exec(`printf '%s\\n' "$HOME"`, { timeoutMs: 6000 });
  const home = res.stdout.split('\n').map((l) => l.trim()).filter(Boolean).pop();
  if (!home) throw new Error('无法解析远端 HOME 目录');
  return home.replace(/\/+$/, '');
}

async function resolveRemoteProjectCwd(conn: SshNodeConnection, cwd: string, isWin: boolean): Promise<string> {
  const raw = cwd.trim() || '~';
  const dir = isWin ? raw.replace(/\\/g, '/') : raw;
  const clean = dir.replace(/\/+$/, '') || '/';
  if (isWin && /^[a-zA-Z]:$/.test(clean)) return clean + '/';
  if (clean.startsWith('/') || (isWin && /^[a-zA-Z]:\//.test(clean))) return clean;
  const home = await resolveRemoteHome(conn, isWin);
  if (clean === '~' || clean === '.') return home || '/';
  return `${home}/${clean.replace(/^(?:~|\.)\//, '')}`;
}

function projectFilePath(dir: string, name: string) {
  return `${dir.replace(/\/$/, '')}/${name}`;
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

async function ensureRemoteDirs(conn: SshNodeConnection, dirs: string[], isWin: boolean): Promise<void> {
  const unique = Array.from(new Set(dirs.filter(Boolean)));
  if (unique.length === 0) return;
  if (isWin) {
    const cmds = unique.map(
      (d) => `New-Item -ItemType Directory -Force -Path ${psSingleQuote(d.replace(/\//g, '\\'))} | Out-Null`,
    );
    await conn.exec(encodePowerShell(cmds.join('\n'), false), { timeoutMs: 10_000 });
  } else {
    await conn.exec(`mkdir -p ${unique.map(shellQuote).join(' ')}`, { timeoutMs: 8000 });
  }
}

async function sftpWriteBuffer(
  sftp: Awaited<ReturnType<SshNodeConnection['openSftp']>>['sftp'],
  remotePath: string,
  buf: Buffer,
  isWin: boolean,
  mode?: number,
): Promise<void> {
  const target = toSftpPath(remotePath, isWin);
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
}

// ---------- Discover & Import Skills from Online Nodes ----------

export async function scanRemoteNodeSkills(
  node: NodeRecord,
  conn: SshNodeConnection,
): Promise<RemoteDiscoveredSkill[]> {
  const isWin = isWindowsNode(node);
  const out: RemoteDiscoveredSkill[] = [];
  const seen = new Set<string>();

  if (isWin) {
    const ps = `
$ProgressPreference='SilentlyContinue'
[Console]::OutputEncoding=[Text.Encoding]::UTF8
$OutputEncoding=[Text.Encoding]::UTF8
$h = $env:USERPROFILE
$roots = @(
  @{ dir = (Join-Path $h '.agents\\skills'); lbl = '~/.agents/skills' },
  @{ dir = (Join-Path $h '.claude\\skills'); lbl = '~/.claude/skills' },
  @{ dir = (Join-Path $h '.codex\\skills'); lbl = '~/.codex/skills' },
  @{ dir = (Join-Path $h '.gemini\\antigravity-cli\\skills'); lbl = '~/.gemini/antigravity-cli/skills' }
)
$items = New-Object System.Collections.ArrayList
foreach ($r in $roots) {
  if (-not (Test-Path -LiteralPath $r.dir -PathType Container)) { continue }
  foreach ($d in (Get-ChildItem -LiteralPath $r.dir -Directory -ErrorAction SilentlyContinue | Select-Object -First 40)) {
    $sf = Join-Path $d.FullName 'SKILL.md'
    if (-not (Test-Path -LiteralPath $sf)) { continue }
    $desc = ''
    try {
      foreach ($l in ([System.IO.File]::ReadLines($sf, [Text.Encoding]::UTF8) | Select-Object -First 15)) {
        $t = $l.Trim()
        if ($t -match '^description:\\s*(.+)$') { $desc = $Matches[1].Trim('"', "'", ' '); break }
      }
    } catch {}
    [void]$items.Add(@{ id = $d.Name; name = $d.Name; description = $desc; remoteDir = $d.FullName.Replace('\\','/'); sourceLabel = $r.lbl })
  }
}
Write-Output ('AGENTHUB_JSON:' + (@{ items = @($items) } | ConvertTo-Json -Depth 4 -Compress))
`;
    const res = await conn.exec(encodePowerShell(ps, false), { timeoutMs: 12_000 });
    const parsed = extractMarkedJson<{ items?: RemoteDiscoveredSkill[] }>(res.stdout);
    for (const item of parsed?.items || []) {
      const key = `${item.remoteDir}`;
      if (!item.id || seen.has(key)) continue;
      seen.add(key);
      out.push(item);
    }
    return out;
  }

  const script = [
    `H="$HOME"`,
    `scan_dir() { base="$1"; lbl="$2"; [ -d "$base" ] || return 0; for sd in "$base"/*; do sf="$sd/SKILL.md"; [ -f "$sf" ] || continue; b=$(basename "$sd"); desc=$(sed -n '1,18p' "$sf" 2>/dev/null | awk 'tolower($0) ~ /^description:[[:space:]]*/ { sub(/^[^:]*:[[:space:]]*/, ""); gsub(/^["'\'' ]+|["'\'' ]+$/, ""); print; exit }'); desc=$(printf '%s' "$desc" | tr '\\t\\r\\n' '   ' | cut -c1-140); printf 'SK\\t%s\\t%s\\t%s\\t%s\\n' "$b" "$desc" "$sd" "$lbl"; done; }`,
    `scan_dir "$H/.agents/skills" "~/.agents/skills"`,
    `scan_dir "$H/.claude/skills" "~/.claude/skills"`,
    `scan_dir "$H/.codex/skills" "~/.codex/skills"`,
    `scan_dir "$H/.gemini/antigravity-cli/skills" "~/.gemini/antigravity-cli/skills"`,
  ].join('; ');
  const res = await conn.exec(script, { timeoutMs: 10_000 });
  for (const line of res.stdout.split(/\r?\n/)) {
    if (!line.startsWith('SK\t')) continue;
    const parts = line.split('\t');
    if (parts.length < 5) continue;
    const [, id, desc, remoteDir, sourceLabel] = parts;
    if (!id || seen.has(remoteDir)) continue;
    seen.add(remoteDir);
    out.push({ id, name: id, description: desc || '', remoteDir, sourceLabel });
  }
  return out;
}

export async function importSkillFromRemoteNode(
  store: HubStore,
  node: NodeRecord,
  conn: SshNodeConnection,
  remoteDir: string,
  customId?: string,
): Promise<HubSkillRecord> {
  const isWin = isWindowsNode(node);
  const cleanRemote = remoteDir.replace(/\\/g, '/').replace(/\/+$/, '');
  const slug = sanitizeSkillId(customId || path.posix.basename(cleanRemote));
  const localDir = getSkillDir(slug);
  const { sftp, release } = await conn.openSftp();

  let fileCount = 0;
  let totalBytes = 0;
  const tmpDir = path.join(os.tmpdir(), `ovis-skill-node-${randomBytes(5).toString('hex')}`);
  mkdirSync(tmpDir, { recursive: true });

  const readdirAsync = (dirPath: string) =>
    new Promise<Array<{ filename: string; attrs: { size: number; isDirectory: () => boolean; isFile: () => boolean } }>>(
      (resolve, reject) => {
        sftp.readdir(toSftpPath(dirPath, isWin), (err, list) => {
          if (err) reject(err);
          else resolve(list as never);
        });
      },
    );

  const readFileAsync = (filePath: string) =>
    new Promise<Buffer>((resolve, reject) => {
      sftp.readFile(toSftpPath(filePath, isWin), (err, buf) => {
        if (err) reject(err);
        else resolve(buf);
      });
    });

  const pullRec = async (rDir: string, lDir: string, depth: number) => {
    if (depth > 4 || fileCount >= MAX_SKILL_FILES) return;
    const entries = await readdirAsync(rDir);
    for (const ent of entries) {
      if (fileCount >= MAX_SKILL_FILES) break;
      const name = ent.filename;
      if (!name || name === '.' || name === '..' || name === '.git' || name === 'node_modules') continue;
      const rChild = `${rDir}/${name}`;
      const lChild = path.join(lDir, name);
      if (ent.attrs.isDirectory()) {
        mkdirSync(lChild, { recursive: true });
        await pullRec(rChild, lChild, depth + 1);
      } else if (ent.attrs.isFile()) {
        if (ent.attrs.size > MAX_SINGLE_FILE_BYTES) continue;
        if (totalBytes + ent.attrs.size > MAX_SKILL_TOTAL_BYTES) continue;
        const buf = await readFileAsync(rChild);
        writeFileSync(lChild, buf);
        fileCount++;
        totalBytes += buf.length;
      }
    }
  };

  try {
    await pullRec(cleanRemote, tmpDir, 0);
    if (!existsSync(path.join(tmpDir, 'SKILL.md'))) {
      throw new Error('目标目录中未找到 SKILL.md');
    }
    rmSync(localDir, { recursive: true, force: true });
    cpSync(tmpDir, localDir, { recursive: true });
    store.upsertSkillSetting({
      skillId: slug,
      source: 'node',
      sourceRef: `${node.id}:${cleanRemote}`,
    });
    invalidateSkillSyncCache(slug);
    return getHubSkill(store, slug)!;
  } finally {
    release();
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

// ---------- Incremental SFTP Sync from Hub to Target Node ----------

export interface SyncedRemoteSkillInfo {
  id: string;
  name: string;
  description: string;
  remoteSkillMdPath: string;
}

export async function syncSkillsToRemoteNode(
  store: HubStore,
  node: NodeRecord,
  conn: SshNodeConnection,
  skillIds: string[],
  force = false,
): Promise<SyncedRemoteSkillInfo[]> {
  const uniqueIds = Array.from(new Set(skillIds.filter(Boolean)));
  if (uniqueIds.length === 0) return [];

  const isWin = isWindowsNode(node);
  const results: SyncedRemoteSkillInfo[] = [];
  const toUpload: HubSkillSummary[] = [];

  for (const id of uniqueIds) {
    const sk = readSkillFromDisk(store, id, false) as HubSkillSummary | null;
    if (!sk) continue;
    const cacheKey = `${node.id}:${sk.id}`;
    const cached = syncedSkillCache.get(cacheKey);
    if (!force && cached && cached.hash === sk.hash) {
      results.push({
        id: sk.id,
        name: sk.name,
        description: sk.description,
        remoteSkillMdPath: cached.remoteSkillMdPath,
      });
    } else {
      toUpload.push(sk);
    }
  }

  if (toUpload.length === 0) return results;

  const home = await resolveRemoteHome(conn, isWin);

  const trySyncIntoBase = async (remoteBase: string): Promise<SyncedRemoteSkillInfo[]> => {
    const batchOut: SyncedRemoteSkillInfo[] = [];
    const reallyUpload: Array<{ sk: HubSkillSummary; remoteSkillDir: string; remoteSkillMdPath: string }> = [];
    for (const sk of toUpload) {
      const remoteSkillDir = `${remoteBase}/${sk.id}`;
      const remoteSkillMdPath = `${remoteSkillDir}/SKILL.md`;
      if (!force) {
        const remoteHash = (await sftpReadText(conn, `${remoteSkillDir}/.ovis-skill-hash`, isWin).catch(() => null))?.trim();
        if (remoteHash === sk.hash) {
          syncedSkillCache.set(`${node.id}:${sk.id}`, { hash: sk.hash, remoteSkillMdPath });
          batchOut.push({ id: sk.id, name: sk.name, description: sk.description, remoteSkillMdPath });
          continue;
        }
      }
      reallyUpload.push({ sk, remoteSkillDir, remoteSkillMdPath });
    }

    if (reallyUpload.length === 0) return batchOut;

    const dirsNeeded: string[] = [];
    for (const item of reallyUpload) {
      dirsNeeded.push(item.remoteSkillDir);
      for (const rel of item.sk.files) {
        const d = path.posix.dirname(rel);
        if (d && d !== '.') dirsNeeded.push(`${item.remoteSkillDir}/${d}`);
      }
    }
    await ensureRemoteDirs(conn, dirsNeeded, isWin);

    const { sftp, release } = await conn.openSftp();
    try {
      for (const item of reallyUpload) {
        const localSkillDir = getSkillDir(item.sk.id);
        for (const rel of item.sk.files) {
          const localFile = path.join(localSkillDir, rel);
          const buf = readFileSync(localFile);
          const isExec = /\.(sh|mjs|js|py)$/i.test(rel);
          await sftpWriteBuffer(sftp, `${item.remoteSkillDir}/${rel}`, buf, isWin, isExec ? 0o755 : 0o644);
        }
        await sftpWriteBuffer(
          sftp,
          `${item.remoteSkillDir}/.ovis-skill-hash`,
          Buffer.from(`${item.sk.hash}\n`, 'utf8'),
          isWin,
          0o644,
        );
        syncedSkillCache.set(`${node.id}:${item.sk.id}`, {
          hash: item.sk.hash,
          remoteSkillMdPath: item.remoteSkillMdPath,
        });
        batchOut.push({
          id: item.sk.id,
          name: item.sk.name,
          description: item.sk.description,
          remoteSkillMdPath: item.remoteSkillMdPath,
        });
      }
    } finally {
      release();
    }
    return batchOut;
  };

  // Prefer standard ~/.agents/skills; if broken symlink/junction (e.g. Windows NTFS junction), seamlessly fall back to ~/.ovis/skills
  let uploaded: SyncedRemoteSkillInfo[];
  try {
    uploaded = await trySyncIntoBase(`${home}/.agents/skills`);
  } catch {
    uploaded = await trySyncIntoBase(`${home}/.ovis/skills`);
  }
  results.push(...uploaded);

  return results;
}

// ---------- Project AGENTS.md SFTP Read / Write ----------

export async function readProjectConfig(
  store: HubStore,
  node: NodeRecord,
  conn: SshNodeConnection,
  cwd: string,
): Promise<ProjectConfigData> {
  const isWin = isWindowsNode(node);
  const resolvedCwd = await resolveRemoteProjectCwd(conn, cwd, isWin);

  let agentsMdFile = 'AGENTS.md';
  let agentsMdPath = projectFilePath(resolvedCwd, agentsMdFile);
  let agentsMdContent = await sftpReadText(conn, agentsMdPath, isWin);
  let agentsMdExists = agentsMdContent !== null;

  if (!agentsMdExists) {
    const altPath = projectFilePath(resolvedCwd, 'AGENT.md');
    const altContent = await sftpReadText(conn, altPath, isWin);
    if (altContent !== null) {
      agentsMdFile = 'AGENT.md';
      agentsMdPath = altPath;
      agentsMdContent = altContent;
      agentsMdExists = true;
    }
  }

  const claudeMdContent = await sftpReadText(conn, projectFilePath(resolvedCwd, 'CLAUDE.md'), isWin);
  const claudeMdExists = claudeMdContent !== null;
  const claudeMdSynced =
    agentsMdExists &&
    claudeMdExists &&
    (claudeMdContent || '').trim() === (agentsMdContent || '').trim();

  const skillCfg = store.getProjectSkillConfig(node.id, cwd);
  const effective = resolveEffectiveProjectSkills(store, node.id, cwd).map((s) => s.id);

  return {
    nodeId: node.id,
    cwd: store.normalizeProjectCwd(cwd),
    resolvedCwd,
    agentsMdFile,
    agentsMdPath,
    agentsMdExists,
    agentsMdContent: agentsMdContent || '',
    rulesVersion: createHash('sha256').update(JSON.stringify([agentsMdFile, agentsMdContent, claudeMdContent])).digest('hex'),
    claudeMdExists,
    claudeMdSynced,
    enabledSkills: skillCfg.enabledSkills,
    disabledSkills: skillCfg.disabledSkills,
    effectiveSkills: effective,
  };
}

export class ProjectRuleConflict extends Error {}

// Serialize the short read/check/replace sequence per node, including aliases and symlinks.
const ruleWrites = new Map<string, Promise<void>>();

type RuleSftp = Awaited<ReturnType<SshNodeConnection['openSftp']>>['sftp'];

async function replaceRule(sftp: RuleSftp, name: string, data: Buffer, isWin: boolean, written: Set<string>) {
  const target = toSftpPath(name, isWin);
  const existing = await new Promise<boolean>((resolve, reject) => {
    sftp.lstat(target, (err) => {
      if (!err) return resolve(true);
      if (Number((err as NodeJS.ErrnoException).code) === 2) return resolve(false);
      reject(err);
    });
  });
  const dest = existing ? await new Promise<string>((resolve, reject) => {
    sftp.realpath(target, (err, actual) => err ? reject(err) : resolve(toSftpPath(actual, isWin)));
  }) : target;
  if (written.has(dest)) return;
  const mode = existing && !isWin ? await new Promise<number>((resolve, reject) => {
    sftp.stat(dest, (err, st) => err ? reject(err) : resolve(st.mode & 0o777));
  }) : 0o644;
  const temp = dest + '.ovis-' + randomBytes(8).toString('hex');
  try {
    await sftpWriteBuffer(sftp, temp, data, isWin, mode);
    await new Promise<void>((resolve, reject) => {
      const done = (err?: Error | null) => err ? reject(err) : resolve();
      if (!existing) return sftp.rename(temp, dest, done);
      // Never unlink the original first. Some SFTP servers lack POSIX rename.
      try { sftp.ext_openssh_rename(temp, dest, done); }
      catch { sftp.rename(temp, dest, done); }
    });
    written.add(dest);
  } catch (err) {
    try { sftp.unlink(temp, () => {}); } catch {}
    throw err;
  }
}

export async function writeProjectAgentsMd(
  store: HubStore,
  node: NodeRecord,
  conn: SshNodeConnection,
  cwd: string,
  content: string,
  opts?: { filename?: string; syncClaudeMd?: boolean; version?: string },
): Promise<ProjectConfigData> {
  const prior = ruleWrites.get(node.id);
  let releaseLock!: () => void;
  const lock = new Promise<void>(resolve => { releaseLock = resolve; });
  ruleWrites.set(node.id, lock);
  await prior;
  try {
    const current = await readProjectConfig(store, node, conn, cwd);
    if ((opts?.version && current.rulesVersion !== opts.version) ||
        (opts?.filename && current.agentsMdFile !== opts.filename)) {
      throw new ProjectRuleConflict('项目规则已更新，请核对远端版本');
    }
    const isWin = isWindowsNode(node);
    const { resolvedCwd, agentsMdPath: targetPath } = current;
    const data = Buffer.from(content && !content.endsWith('\n') ? content + '\n' : content);
    await ensureRemoteDirs(conn, [resolvedCwd], isWin);
    const { sftp, release } = await conn.openSftp();
    try {
      const written = new Set<string>();
      await replaceRule(sftp, targetPath, data, isWin, written);
      if (opts?.syncClaudeMd) await replaceRule(sftp, projectFilePath(resolvedCwd, 'CLAUDE.md'), data, isWin, written);
    } finally {
      release();
    }
    return await readProjectConfig(store, node, conn, cwd);
  } finally {
    releaseLock();
    if (ruleWrites.get(node.id) === lock) ruleWrites.delete(node.id);
  }
}
