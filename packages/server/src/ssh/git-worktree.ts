import type { GitDiffSummary, GitWorktreeInfo, GitWorktreeListResponse, NodeRecord } from '@agenthub/shared';
import type { SshNodeConnection } from './node-pool.js';
import { shellQuote } from './node-pool.js';
import { encodePowerShell, extractMarkedJson, isWindowsNode, psSingleQuote } from './windows-ps.js';

const MAX_DIFF_CHARS = 120_000;
const BRANCH_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,95}$/;

function validateBranchName(branch: string): string {
  const clean = branch.trim();
  if (!clean) throw new Error('请输入分支名称');
  if (
    !BRANCH_NAME_RE.test(clean) ||
    clean.includes('..') ||
    clean.includes('//') ||
    clean.endsWith('/') ||
    clean.endsWith('.lock') ||
    clean.includes('@{')
  ) {
    throw new Error('分支名格式无效（仅支持字母、数字、._-/，且不能包含 .. 或以 .lock 结尾）');
  }
  return clean;
}

function slugBranchName(branch: string): string {
  return branch
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64) || 'wt';
}

function posixTargetExpr(cwd: string): string {
  const clean = (cwd || '~').trim() || '~';
  if (clean === '~') return '"$HOME"';
  if (clean.startsWith('~/')) {
    return `"$HOME/${clean.slice(2).replace(/(["\\$`])/g, '\\$1')}"`;
  }
  return shellQuote(clean);
}

function windowsTargetScript(cwd: string): string {
  return `$req = ${psSingleQuote(cwd)}
if ($req -eq '~' -or [string]::IsNullOrWhiteSpace($req)) { $target = $env:USERPROFILE }
elseif ($req.StartsWith('~/') -or $req.StartsWith('~\\')) { $target = Join-Path $env:USERPROFILE $req.Substring(2) }
else { $target = $req }`;
}

export async function isGitWorkingTree(node: NodeRecord, conn: SshNodeConnection, cwd: string): Promise<boolean> {
  const target = cwd.trim() || '~';
  if (/[\r\n\0]/.test(target)) return false;
  const command = isWindowsNode(node)
    ? encodePowerShell(`${windowsTargetScript(target)}
& git -C $target rev-parse --is-inside-work-tree 2>$null
exit $LASTEXITCODE`)
    : `git -C ${posixTargetExpr(target)} rev-parse --is-inside-work-tree 2>/dev/null`;
  const result = await conn.exec(command, { timeoutMs: 5000 });
  return result.code === 0 && result.stdout.trim().split(/\r?\n/).at(-1) === 'true';
}

function normalizeComparablePath(p: string): string {
  return String(p || '').replace(/\\/g, '/').replace(/\/+$/, '') || '/';
}

function computeDefaultWorktreeBase(mainRepoRoot: string, isWin: boolean): string {
  const norm = mainRepoRoot.replace(/\\/g, '/').replace(/\/+$/, '');
  const idx = norm.lastIndexOf('/');
  const parent = idx > 0 ? norm.slice(0, idx) : norm;
  const repoName = idx >= 0 ? norm.slice(idx + 1) : 'repo';
  const joined = `${parent}/.ovis-worktrees/${repoName}`;
  return isWin ? joined.replace(/\//g, '\\') : joined;
}

function parsePorcelainWorktrees(raw: string): GitWorktreeInfo[] {
  const blocks = raw
    .split(/\r?\n\r?\n+/)
    .map((b) => b.trim())
    .filter(Boolean);
  const out: GitWorktreeInfo[] = [];

  for (let i = 0; i < blocks.length; i++) {
    const lines = blocks[i].split(/\r?\n/);
    let wtPath = '';
    let head = '';
    let branch: string | null = null;
    let detached = false;
    let isBare = false;
    let locked = false;
    let prunable = false;

    for (const line of lines) {
      if (line.startsWith('worktree ')) wtPath = line.slice(9).trim();
      else if (line.startsWith('HEAD ')) head = line.slice(5).trim().slice(0, 8);
      else if (line.startsWith('branch ')) {
        const ref = line.slice(7).trim();
        branch = ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref;
      } else if (line === 'detached') detached = true;
      else if (line === 'bare') isBare = true;
      else if (line === 'locked' || line.startsWith('locked ')) locked = true;
      else if (line === 'prunable' || line.startsWith('prunable ')) prunable = true;
    }

    if (!wtPath) continue;
    out.push({
      path: wtPath,
      head,
      branch,
      detached,
      isMain: i === 0,
      isBare,
      locked,
      prunable,
      dirtyCount: 0,
    });
  }

  return out;
}

function extractSection(stdout: string, marker: string, nextMarkers: string[]): string {
  const start = stdout.indexOf(marker);
  if (start === -1) return '';
  const bodyStart = start + marker.length;
  let end = stdout.length;
  for (const nm of nextMarkers) {
    const idx = stdout.indexOf(nm, bodyStart);
    if (idx !== -1 && idx < end) end = idx;
  }
  return stdout.slice(bodyStart, end).replace(/^\r?\n/, '').replace(/\r?\n$/, '');
}

export async function listGitWorktrees(
  node: NodeRecord,
  conn: SshNodeConnection,
  cwd: string,
): Promise<GitWorktreeListResponse> {
  const winNode = isWindowsNode(node);
  const reqCwd = (cwd || '~').trim() || '~';

  if (winNode) {
    const ps = `
$ErrorActionPreference = 'Stop'
${windowsTargetScript(reqCwd)}
if (-not (Test-Path -LiteralPath $target -PathType Container)) {
  Write-Output ('AGENTHUB_JSON:' + (@{ isGitRepo = $false; currentPath = $target } | ConvertTo-Json -Compress))
  exit 0
}
Set-Location -LiteralPath $target
$cur = (Get-Location).Path
$top = (& git rev-parse --show-toplevel 2>$null)
if ($LASTEXITCODE -ne 0 -or -not $top) {
  Write-Output ('AGENTHUB_JSON:' + (@{ isGitRepo = $false; currentPath = $cur } | ConvertTo-Json -Compress))
  exit 0
}
$top = [string]($top | Select-Object -First 1)
$headBranch = [string](& git rev-parse --abbrev-ref HEAD 2>$null | Select-Object -First 1)
$wtPorcelain = (& git worktree list --porcelain 2>$null) -join "\`n"
$branches = @(& git for-each-ref --format='%(refname:short)' refs/heads/ 2>$null)
$dirtyMap = @{}
$wtPaths = @($wtPorcelain -split "\`n" | Where-Object { $_ -like 'worktree *' } | ForEach-Object { $_.Substring(9).Trim() })
foreach ($wp in ($wtPaths | Select-Object -First 24)) {
  if (Test-Path -LiteralPath $wp -PathType Container) {
    $st = @(& git -C $wp status --porcelain 2>$null)
    $dirtyMap[$wp] = $st.Count
  }
}
Write-Output ('AGENTHUB_JSON:' + (@{
  isGitRepo = $true
  currentPath = $cur
  repoRoot = $top
  headBranch = $headBranch
  porcelain = $wtPorcelain
  branches = $branches
  dirtyMap = $dirtyMap
} | ConvertTo-Json -Compress -Depth 5))
`;
    const res = await conn.exec(encodePowerShell(ps), { timeoutMs: 15_000 });
    const parsed = extractMarkedJson<{
      isGitRepo: boolean;
      currentPath?: string;
      repoRoot?: string;
      headBranch?: string;
      porcelain?: string;
      branches?: string[];
      dirtyMap?: Record<string, number>;
    }>(res.stdout);
    if (!parsed || !parsed.isGitRepo || !parsed.repoRoot) {
      return {
        nodeId: node.id,
        cwd: reqCwd,
        isGitRepo: false,
        repoRoot: '',
        mainRepoRoot: '',
        currentBranch: null,
        currentPath: parsed?.currentPath || reqCwd,
        defaultWorktreeBase: '',
        branches: [],
        worktrees: [],
      };
    }
    const worktrees = parsePorcelainWorktrees(parsed.porcelain || '');
    const dirtyMap = parsed.dirtyMap || {};
    for (const wt of worktrees) {
      wt.dirtyCount = Number(dirtyMap[wt.path] || dirtyMap[wt.path.replace(/\//g, '\\')] || 0);
    }
    const mainRepoRoot = worktrees[0]?.path || parsed.repoRoot;
    return {
      nodeId: node.id,
      cwd: reqCwd,
      isGitRepo: true,
      repoRoot: parsed.repoRoot,
      mainRepoRoot,
      currentBranch: parsed.headBranch && parsed.headBranch !== 'HEAD' ? parsed.headBranch : null,
      currentPath: parsed.currentPath || parsed.repoRoot,
      defaultWorktreeBase: computeDefaultWorktreeBase(mainRepoRoot, true),
      branches: Array.isArray(parsed.branches) ? parsed.branches.filter(Boolean) : [],
      worktrees,
    };
  }

  // Zero-python3 POSIX shell script (compatible with [gpu-queue] wrappers)
  const targetExpr = posixTargetExpr(reqCwd);
  const cmd =
    `TARGET=${targetExpr}; [ -d "$TARGET" ] || { printf '___NOT_GIT___\\nCUR:%s\\n' "$TARGET"; exit 0; }; ` +
    `cd "$TARGET" 2>/dev/null || { printf '___NOT_GIT___\\nCUR:%s\\n' "$TARGET"; exit 0; }; ` +
    `CUR=$(pwd); ` +
    `TOP=$(git rev-parse --show-toplevel 2>/dev/null || true); ` +
    `[ -n "$TOP" ] || { printf '___NOT_GIT___\\nCUR:%s\\n' "$CUR"; exit 0; }; ` +
    `printf '___CUR___\\n%s\\n___TOP___\\n%s\\n___HEAD___\\n' "$CUR" "$TOP"; ` +
    `git rev-parse --abbrev-ref HEAD 2>/dev/null || true; ` +
    `printf '\\n___BRANCHES___\\n'; ` +
    `git for-each-ref --format='%(refname:short)' refs/heads/ 2>/dev/null || true; ` +
    `printf '\\n___WT___\\n'; ` +
    `WT_RAW=$(git worktree list --porcelain 2>/dev/null || true); ` +
    `printf '%s\\n' "$WT_RAW"; ` +
    `printf '\\n___DIRTY___\\n'; ` +
    `printf '%s\\n' "$WT_RAW" | sed -n 's/^worktree //p' | head -n 24 | while IFS= read -r p; do ` +
    `  if [ -d "$p" ]; then c=$(git -C "$p" status --porcelain 2>/dev/null | wc -l | tr -d ' '); printf '%s\\t%s\\n' "$c" "$p"; fi; ` +
    `done`;

  const res = await conn.exec(cmd, { timeoutMs: 12_000 });
  if (res.stdout.includes('___NOT_GIT___') || !res.stdout.includes('___TOP___')) {
    const curMatch = res.stdout.match(/CUR:(.+)/);
    return {
      nodeId: node.id,
      cwd: reqCwd,
      isGitRepo: false,
      repoRoot: '',
      mainRepoRoot: '',
      currentBranch: null,
      currentPath: curMatch?.[1]?.trim() || reqCwd,
      defaultWorktreeBase: '',
      branches: [],
      worktrees: [],
    };
  }

  const currentPath = extractSection(res.stdout, '___CUR___', ['___TOP___']).trim() || reqCwd;
  const repoRoot = extractSection(res.stdout, '___TOP___', ['___HEAD___']).trim();
  const headRaw = extractSection(res.stdout, '___HEAD___', ['___BRANCHES___']).trim();
  const branchesRaw = extractSection(res.stdout, '___BRANCHES___', ['___WT___']);
  const wtRaw = extractSection(res.stdout, '___WT___', ['___DIRTY___']);
  const dirtyRaw = extractSection(res.stdout, '___DIRTY___', []);

  const worktrees = parsePorcelainWorktrees(wtRaw);
  const dirtyMap = new Map<string, number>();
  for (const line of dirtyRaw.split(/\r?\n/)) {
    const tab = line.indexOf('\t');
    if (tab === -1) continue;
    const cnt = Number(line.slice(0, tab).trim()) || 0;
    const p = normalizeComparablePath(line.slice(tab + 1).trim());
    dirtyMap.set(p, cnt);
  }
  for (const wt of worktrees) {
    wt.dirtyCount = dirtyMap.get(normalizeComparablePath(wt.path)) || 0;
  }
  const mainRepoRoot = worktrees[0]?.path || repoRoot;
  const branches = branchesRaw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  return {
    nodeId: node.id,
    cwd: reqCwd,
    isGitRepo: true,
    repoRoot,
    mainRepoRoot,
    currentBranch: headRaw && headRaw !== 'HEAD' ? headRaw : null,
    currentPath,
    defaultWorktreeBase: computeDefaultWorktreeBase(mainRepoRoot, false),
    branches,
    worktrees,
  };
}

export async function createGitWorktree(
  node: NodeRecord,
  conn: SshNodeConnection,
  opts: {
    cwd: string;
    branch: string;
    baseRef?: string;
    targetPath?: string;
    useExistingBranch?: boolean;
  },
): Promise<{ created: GitWorktreeInfo; state: GitWorktreeListResponse }> {
  const branch = validateBranchName(opts.branch);
  const stateBefore = await listGitWorktrees(node, conn, opts.cwd);
  if (!stateBefore.isGitRepo || !stateBefore.repoRoot) {
    throw new Error('当前目录不是 Git 仓库，无法创建 Worktree');
  }

  const winNode = isWindowsNode(node);
  const sep = winNode ? '\\' : '/';
  const cleanTarget = (opts.targetPath || '').trim() || `${stateBefore.defaultWorktreeBase}${sep}${slugBranchName(branch)}`;
  const branchExists = stateBefore.branches.includes(branch);
  const shouldCheckoutExisting = Boolean(opts.useExistingBranch) || branchExists;
  const baseRef = (opts.baseRef || '').trim();
  if (baseRef) validateBranchName(baseRef);

  const alreadyCheckedOut = stateBefore.worktrees.find((w) => w.branch === branch);
  if (alreadyCheckedOut) {
    throw new Error(`分支 "${branch}" 已在 Worktree (${alreadyCheckedOut.path}) 中检出`);
  }

  if (winNode) {
    const args = shouldCheckoutExisting
      ? `@('worktree', 'add', ${psSingleQuote(cleanTarget)}, ${psSingleQuote(branch)})`
      : baseRef
        ? `@('worktree', 'add', '-b', ${psSingleQuote(branch)}, ${psSingleQuote(cleanTarget)}, ${psSingleQuote(baseRef)})`
        : `@('worktree', 'add', '-b', ${psSingleQuote(branch)}, ${psSingleQuote(cleanTarget)})`;
    const ps = `
$ErrorActionPreference = 'Stop'
$parent = Split-Path -Parent ${psSingleQuote(cleanTarget)}
if ($parent) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }
Set-Location -LiteralPath ${psSingleQuote(stateBefore.repoRoot)}
$a = ${args}
& git @a 2>&1 | Out-String | Write-Output
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
`;
    const res = await conn.exec(encodePowerShell(ps), { timeoutMs: 25_000 });
    if (res.code !== 0) {
      throw new Error(`创建 Worktree 失败：${(res.stderr || res.stdout).trim().slice(0, 400)}`);
    }
  } else {
    const parentPosix = cleanTarget.includes('/') ? cleanTarget.slice(0, cleanTarget.lastIndexOf('/')) : '.';
    const addCmd = shouldCheckoutExisting
      ? `git worktree add ${shellQuote(cleanTarget)} ${shellQuote(branch)}`
      : baseRef
        ? `git worktree add -b ${shellQuote(branch)} ${shellQuote(cleanTarget)} ${shellQuote(baseRef)}`
        : `git worktree add -b ${shellQuote(branch)} ${shellQuote(cleanTarget)}`;
    const cmd = `mkdir -p ${shellQuote(parentPosix)} && cd ${shellQuote(stateBefore.repoRoot)} && ${addCmd}`;
    const res = await conn.exec(cmd, { timeoutMs: 25_000 });
    if (res.code !== 0) {
      throw new Error(`创建 Worktree 失败：${(res.stderr || res.stdout).trim().slice(0, 400)}`);
    }
  }

  const state = await listGitWorktrees(node, conn, opts.cwd);
  const created =
    state.worktrees.find((w) => normalizeComparablePath(w.path) === normalizeComparablePath(cleanTarget)) ||
    state.worktrees.find((w) => w.branch === branch);
  if (!created) {
    throw new Error('Worktree 已创建，但未能刷新列表，请点击刷新重试');
  }
  return { created, state };
}

export async function removeGitWorktree(
  node: NodeRecord,
  conn: SshNodeConnection,
  opts: {
    cwd: string;
    worktreePath: string;
    force?: boolean;
    deleteBranch?: boolean;
  },
): Promise<{ state: GitWorktreeListResponse }> {
  const targetPath = (opts.worktreePath || '').trim();
  if (!targetPath) throw new Error('缺少 worktreePath 参数');

  const stateBefore = await listGitWorktrees(node, conn, opts.cwd);
  if (!stateBefore.isGitRepo || !stateBefore.repoRoot) {
    throw new Error('当前目录不是 Git 仓库');
  }

  const matched = stateBefore.worktrees.find(
    (w) => normalizeComparablePath(w.path) === normalizeComparablePath(targetPath),
  );
  if (!matched) throw new Error('未找到指定的 Worktree');
  if (matched.isMain) throw new Error('不能移除主仓库 Worktree');

  const winNode = isWindowsNode(node);
  const forceFlag = opts.force ? '--force' : '';
  const shouldDeleteBranch = Boolean(opts.deleteBranch && matched.branch);

  if (winNode) {
    const rmArgs = opts.force
      ? `@('worktree', 'remove', '--force', ${psSingleQuote(matched.path)})`
      : `@('worktree', 'remove', ${psSingleQuote(matched.path)})`;
    const delBranchPs = shouldDeleteBranch
      ? `& git branch ${opts.force ? '-D' : '-d'} ${psSingleQuote(matched.branch!)} 2>&1 | Out-String | Write-Output`
      : '';
    const ps = `
Set-Location -LiteralPath ${psSingleQuote(stateBefore.mainRepoRoot)}
$a = ${rmArgs}
& git @a 2>&1 | Out-String | Write-Output
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
& git worktree prune 2>$null | Out-Null
${delBranchPs}
`;
    const res = await conn.exec(encodePowerShell(ps), { timeoutMs: 25_000 });
    if (res.code !== 0) {
      throw new Error(`移除 Worktree 失败：${(res.stderr || res.stdout).trim().slice(0, 400)}`);
    }
  } else {
    const delBranchCmd = shouldDeleteBranch
      ? ` && (git branch ${opts.force ? '-D' : '-d'} ${shellQuote(matched.branch!)} 2>&1 || true)`
      : '';
    const cmd = `cd ${shellQuote(stateBefore.mainRepoRoot)} && git worktree remove ${forceFlag} ${shellQuote(matched.path)} && git worktree prune${delBranchCmd}`;
    const res = await conn.exec(cmd, { timeoutMs: 25_000 });
    if (res.code !== 0) {
      throw new Error(`移除 Worktree 失败：${(res.stderr || res.stdout).trim().slice(0, 400)}`);
    }
  }

  const nextCwd =
    normalizeComparablePath(opts.cwd) === normalizeComparablePath(matched.path)
      ? stateBefore.mainRepoRoot
      : opts.cwd;
  const state = await listGitWorktrees(node, conn, nextCwd);
  return { state };
}

export async function getGitDiffSummary(
  node: NodeRecord,
  conn: SshNodeConnection,
  cwd: string,
): Promise<GitDiffSummary> {
  const winNode = isWindowsNode(node);
  const reqCwd = (cwd || '~').trim() || '~';

  if (winNode) {
    const ps = `
${windowsTargetScript(reqCwd)}
if (-not (Test-Path -LiteralPath $target -PathType Container)) {
  Write-Output ('AGENTHUB_JSON:' + (@{ isGitRepo = $false } | ConvertTo-Json -Compress))
  exit 0
}
Set-Location -LiteralPath $target
$top = (& git rev-parse --show-toplevel 2>$null)
if ($LASTEXITCODE -ne 0 -or -not $top) {
  Write-Output ('AGENTHUB_JSON:' + (@{ isGitRepo = $false } | ConvertTo-Json -Compress))
  exit 0
}
$branch = [string](& git rev-parse --abbrev-ref HEAD 2>$null | Select-Object -First 1)
$status = @(& git status --porcelain 2>$null)
$stat = (& git diff HEAD --stat 2>$null) -join "\`n"
$diff = (& git diff HEAD 2>$null) -join "\`n"
if ($diff.Length -gt ${MAX_DIFF_CHARS}) { $diff = $diff.Substring(0, ${MAX_DIFF_CHARS}); $trunc = $true } else { $trunc = $false }
Write-Output ('AGENTHUB_JSON:' + (@{
  isGitRepo = $true
  branch = $branch
  statusLines = $status
  statText = $stat
  diffText = $diff
  truncated = $trunc
} | ConvertTo-Json -Compress -Depth 4))
`;
    const res = await conn.exec(encodePowerShell(ps), { timeoutMs: 15_000 });
    const parsed = extractMarkedJson<{
      isGitRepo: boolean;
      branch?: string;
      statusLines?: string[];
      statText?: string;
      diffText?: string;
      truncated?: boolean;
    }>(res.stdout);
    if (!parsed || !parsed.isGitRepo) {
      return {
        nodeId: node.id,
        cwd: reqCwd,
        isGitRepo: false,
        branch: null,
        stagedCount: 0,
        unstagedCount: 0,
        untrackedCount: 0,
        statusLines: [],
        statText: '',
        diffText: '',
        truncated: false,
      };
    }
    const statusLines = (parsed.statusLines || []).filter(Boolean);
    return summarizeDiffPayload(node.id, reqCwd, parsed.branch || '', statusLines, parsed.statText || '', parsed.diffText || '', Boolean(parsed.truncated));
  }

  const targetExpr = posixTargetExpr(reqCwd);
  const cmd =
    `TARGET=${targetExpr}; [ -d "$TARGET" ] || { printf '___NOT_GIT___\\n'; exit 0; }; ` +
    `cd "$TARGET" 2>/dev/null || { printf '___NOT_GIT___\\n'; exit 0; }; ` +
    `git rev-parse --show-toplevel >/dev/null 2>&1 || { printf '___NOT_GIT___\\n'; exit 0; }; ` +
    `printf '___BRANCH___\\n'; git rev-parse --abbrev-ref HEAD 2>/dev/null || true; ` +
    `printf '\\n___STATUS___\\n'; git status --porcelain 2>/dev/null || true; ` +
    `printf '\\n___STAT___\\n'; git diff HEAD --stat 2>/dev/null || git diff --stat 2>/dev/null || true; ` +
    `printf '\\n___DIFF___\\n'; git diff HEAD 2>/dev/null | head -c ${MAX_DIFF_CHARS + 1} || git diff 2>/dev/null | head -c ${MAX_DIFF_CHARS + 1} || true`;

  const res = await conn.exec(cmd, { timeoutMs: 15_000 });
  if (res.stdout.includes('___NOT_GIT___') || !res.stdout.includes('___BRANCH___')) {
    return {
      nodeId: node.id,
      cwd: reqCwd,
      isGitRepo: false,
      branch: null,
      stagedCount: 0,
      unstagedCount: 0,
      untrackedCount: 0,
      statusLines: [],
      statText: '',
      diffText: '',
      truncated: false,
    };
  }
  const branch = extractSection(res.stdout, '___BRANCH___', ['___STATUS___']).trim();
  const statusLines = extractSection(res.stdout, '___STATUS___', ['___STAT___'])
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0);
  const statText = extractSection(res.stdout, '___STAT___', ['___DIFF___']);
  const rawDiff = extractSection(res.stdout, '___DIFF___', []);
  const truncated = rawDiff.length > MAX_DIFF_CHARS;
  const diffText = truncated ? rawDiff.slice(0, MAX_DIFF_CHARS) : rawDiff;

  return summarizeDiffPayload(node.id, reqCwd, branch, statusLines, statText, diffText, truncated);
}

function summarizeDiffPayload(
  nodeId: string,
  cwd: string,
  branchRaw: string,
  statusLines: string[],
  statText: string,
  diffText: string,
  truncated: boolean,
): GitDiffSummary {
  let stagedCount = 0;
  let unstagedCount = 0;
  let untrackedCount = 0;
  for (const line of statusLines) {
    if (line.startsWith('??')) {
      untrackedCount++;
    } else {
      const x = line[0] || ' ';
      const y = line[1] || ' ';
      if (x !== ' ' && x !== '?') stagedCount++;
      if (y !== ' ' && y !== '?') unstagedCount++;
    }
  }
  return {
    nodeId,
    cwd,
    isGitRepo: true,
    branch: branchRaw && branchRaw !== 'HEAD' ? branchRaw : null,
    stagedCount,
    unstagedCount,
    untrackedCount,
    statusLines: statusLines.slice(0, 120),
    statText,
    diffText,
    truncated,
  };
}
