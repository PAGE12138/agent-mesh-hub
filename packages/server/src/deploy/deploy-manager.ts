import { createHash } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  DeployJobState,
  DeploySourceCandidate,
  HubDeployOverview,
  PreviewInstanceStatus,
} from '@agenthub/shared';
import type { HubStore } from '../db/store.js';
import { config } from '../config.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HUB_ROOT = path.resolve(__dirname, '../../../..');
const MAX_LOG_LINES = 200;

interface PreviewMetaFile {
  pid: number;
  port: number;
  sourceDir: string;
  branch: string | null;
  commit: string | null;
  startedAt: number;
}

interface BackupMetaFile {
  createdAt: number;
  commit: string | null;
  sourceDir?: string;
}

function isProcessAlive(pid: number | null | undefined): boolean {
  if (!pid || !Number.isFinite(pid) || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function isOvisProjectDir(dirPath: string): boolean {
  try {
    return (
      existsSync(path.join(dirPath, 'packages', 'server', 'package.json')) &&
      existsSync(path.join(dirPath, 'packages', 'web', 'package.json')) &&
      existsSync(path.join(dirPath, 'packages', 'shared', 'package.json'))
    );
  } catch {
    return false;
  }
}

function readGitMeta(dirPath: string): { branch: string | null; commit: string | null; dirtyCount: number } {
  try {
    const branchRaw = execFileSync('git', ['-C', dirPath, 'rev-parse', '--abbrev-ref', 'HEAD'], {
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .toString('utf8')
      .trim();
    const commitRaw = execFileSync('git', ['-C', dirPath, 'rev-parse', '--short', 'HEAD'], {
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .toString('utf8')
      .trim();
    const statusRaw = execFileSync('git', ['-C', dirPath, 'status', '--porcelain'], {
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .toString('utf8')
      .trim();
    const dirtyCount = statusRaw ? statusRaw.split(/\r?\n/).filter(Boolean).length : 0;
    return {
      branch: branchRaw && branchRaw !== 'HEAD' ? branchRaw : null,
      commit: commitRaw || null,
      dirtyCount,
    };
  } catch {
    return { branch: null, commit: null, dirtyCount: 0 };
  }
}

function hashDirectoryTree(dirPath: string): string {
  const hash = createHash('sha256');
  if (!existsSync(dirPath)) return '';
  const walk = (cur: string, relBase: string) => {
    const entries = readdirSync(cur, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (ent.name === 'node_modules' || ent.name === '.git') continue;
      const full = path.join(cur, ent.name);
      const rel = relBase ? `${relBase}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        hash.update(`D:${rel}\n`);
        walk(full, rel);
      } else if (ent.isFile()) {
        hash.update(`F:${rel}\n`);
        hash.update(readFileSync(full));
        hash.update('\n');
      }
    }
  };
  walk(dirPath, '');
  return hash.digest('hex');
}

async function checkHttpHealth(port: number, timeoutMs = 1500): Promise<boolean> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: ctrl.signal });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(t);
  }
}

export class DeployManager {
  private readonly previewDataDir = path.join(config.dataDir, 'preview');
  private readonly previewMetaPath = path.join(this.previewDataDir, 'preview.json');
  private readonly backupDir = path.join(config.dataDir, 'deploy-backup', 'latest');
  private readonly backupMetaPath = path.join(this.backupDir, 'meta.json');
  private waitIdleTimer: ReturnType<typeof setInterval> | null = null;
  private waitIdleStartedAt = 0;

  private job: DeployJobState = {
    status: 'idle',
    action: null,
    sourceDir: '',
    startedAt: null,
    finishedAt: null,
    logs: [],
    error: null,
    frontendOnly: false,
    needsRefresh: false,
    canRollback: false,
    backupMeta: null,
  };

  constructor(private readonly store: HubStore) {
    this.refreshBackupState();
  }

  private pushLog(line: string) {
    const clean = line.replace(/\r/g, '').trimEnd();
    if (!clean) return;
    this.job.logs.push(clean);
    if (this.job.logs.length > MAX_LOG_LINES) {
      this.job.logs = this.job.logs.slice(this.job.logs.length - MAX_LOG_LINES);
    }
  }

  private refreshBackupState() {
    try {
      if (existsSync(this.backupMetaPath) && existsSync(path.join(this.backupDir, 'web-dist'))) {
        const meta = JSON.parse(readFileSync(this.backupMetaPath, 'utf8')) as BackupMetaFile;
        this.job.canRollback = true;
        this.job.backupMeta = { createdAt: Number(meta.createdAt || 0), commit: meta.commit || null };
        return;
      }
    } catch {}
    this.job.canRollback = false;
    this.job.backupMeta = null;
  }

  private readPreviewMeta(): PreviewMetaFile | null {
    try {
      if (!existsSync(this.previewMetaPath)) return null;
      return JSON.parse(readFileSync(this.previewMetaPath, 'utf8')) as PreviewMetaFile;
    } catch {
      return null;
    }
  }

  private discoverSources(): DeploySourceCandidate[] {
    const candidates: DeploySourceCandidate[] = [];
    const seen = new Set<string>();
    const addCandidate = (dirPath: string, label?: string, isWorktree = false) => {
      const resolved = path.resolve(dirPath);
      if (seen.has(resolved) || !isOvisProjectDir(resolved)) return;
      seen.add(resolved);
      const gm = readGitMeta(resolved);
      candidates.push({
        label: label || path.basename(resolved),
        path: resolved,
        branch: gm.branch,
        commit: gm.commit,
        dirtyCount: gm.dirtyCount,
        isWorktree,
      });
    };

    if (config.devRepoDir) {
      addCandidate(config.devRepoDir, `${path.basename(config.devRepoDir)} (开发仓库)`);
    }

    // Discover sibling Ovis development directories & worktrees automatically
    const parentDir = path.dirname(HUB_ROOT);
    try {
      for (const ent of readdirSync(parentDir, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        const full = path.join(parentDir, ent.name);
        if (path.resolve(full) === HUB_ROOT) continue;
        if (isOvisProjectDir(full)) {
          addCandidate(full, `${ent.name} (开发仓库)`);
        }
      }
    } catch {}

    // Discover worktrees of any discovered dev repo (plus sibling .ovis-worktrees / Ovis-worktrees dirs)
    for (const c of [...candidates]) {
      try {
        const out = execFileSync('git', ['-C', c.path, 'worktree', 'list', '--porcelain'], {
          timeout: 3000,
          stdio: ['ignore', 'pipe', 'ignore'],
        }).toString('utf8');
        for (const line of out.split(/\r?\n/)) {
          if (!line.startsWith('worktree ')) continue;
          const wtPath = line.slice(9).trim();
          if (wtPath && existsSync(wtPath)) {
            addCandidate(wtPath, `${path.basename(wtPath)} (Worktree)`, true);
          }
        }
      } catch {}
    }

    // Also scan sibling .ovis-worktrees / Ovis-worktrees directories (including container-mounted worktrees)
    for (const wtRootName of ['.ovis-worktrees', 'Ovis-worktrees']) {
      const wtRoot = path.join(parentDir, wtRootName);
      if (!existsSync(wtRoot)) continue;
      try {
        for (const repoEnt of readdirSync(wtRoot, { withFileTypes: true })) {
          if (!repoEnt.isDirectory()) continue;
          const repoDir = path.join(wtRoot, repoEnt.name);
          if (isOvisProjectDir(repoDir)) {
            addCandidate(repoDir, `${repoEnt.name} (Worktree)`, true);
            continue;
          }
          for (const branchEnt of readdirSync(repoDir, { withFileTypes: true })) {
            if (!branchEnt.isDirectory()) continue;
            const branchDir = path.join(repoDir, branchEnt.name);
            if (isOvisProjectDir(branchDir)) {
              addCandidate(branchDir, `${branchEnt.name} (Worktree)`, true);
            }
          }
        }
      } catch {}
    }

    // Also include hubRoot itself as fallback (e.g. if user pulls directly into live dir)
    addCandidate(HUB_ROOT, `${path.basename(HUB_ROOT)} (当前线上目录)`);
    return candidates;
  }

  private resolveValidatedSourceDir(requested?: string): string {
    const candidates = this.discoverSources();
    const raw = (requested || '').trim();
    const target = raw ? path.resolve(raw) : candidates[0]?.path || HUB_ROOT;
    if (!isOvisProjectDir(target)) {
      throw new Error(`目录不是有效的 Ovis 项目仓库：${target}`);
    }
    return realpathSync(target);
  }

  private getActiveRunsCount(): { streamingMessages: number; runningDelegations: number } {
    const streamingMessages = this.store.listRunningConversationIds().length;
    const runningDelegations = this.store
      .listDelegations(100)
      .filter((d) => d.status === 'running').length;
    return { streamingMessages, runningDelegations };
  }

  async getOverview(): Promise<HubDeployOverview> {
    this.refreshBackupState();
    const candidates = this.discoverSources();
    const meta = this.readPreviewMeta();
    const alive = isProcessAlive(meta?.pid);
    const healthy = alive ? await checkHttpHealth(meta?.port || config.previewPort) : false;
    const liveGit = readGitMeta(HUB_ROOT);

    const preview: PreviewInstanceStatus = {
      running: alive,
      pid: alive ? meta?.pid || null : null,
      port: meta?.port || config.previewPort,
      url: config.previewPublicUrl,
      sourceDir: meta?.sourceDir || candidates[0]?.path || HUB_ROOT,
      branch: meta?.branch || null,
      commit: meta?.commit || null,
      startedAt: alive ? meta?.startedAt || null : null,
      healthy,
    };

    return {
      hubRoot: HUB_ROOT,
      currentPort: config.port,
      isPreviewInstance: config.isPreviewInstance,
      defaultSourceDir: candidates[0]?.path || HUB_ROOT,
      sourceCandidates: candidates,
      liveCommit: liveGit.commit,
      activeRuns: this.getActiveRunsCount(),
      preview,
      job: { ...this.job, logs: [...this.job.logs] },
    };
  }

  private runCommandLogged(
    bin: string,
    args: string[],
    cwd: string,
    envExtra?: Record<string, string>,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      this.pushLog(`$ ${bin} ${args.join(' ')}`);
      const child = spawn(bin, args, {
        cwd,
        env: { ...process.env, ...envExtra },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const onData = (buf: Buffer) => {
        for (const line of buf.toString('utf8').split(/\r?\n/)) {
          if (line.trim()) this.pushLog(line);
        }
      };
      child.stdout.on('data', onData);
      child.stderr.on('data', onData);
      child.on('error', reject);
      child.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(`${bin} ${args[0] || ''} exited with code ${code ?? -1}`));
      });
    });
  }

  private async ensureDependenciesAndBuild(sourceDir: string, gitPull = false) {
    if (gitPull) {
      this.pushLog(`正在拉取最新代码 (git pull --ff-only)...`);
      await this.runCommandLogged('git', ['pull', '--ff-only'], sourceDir);
    }
    if (!existsSync(path.join(sourceDir, 'node_modules'))) {
      this.pushLog('首次检测到缺少 node_modules，正在安装依赖...');
      await this.runCommandLogged('npm', ['install', '--registry=https://registry.npmmirror.com'], sourceDir);
    }
    this.pushLog(`开始全量构建 (${sourceDir})...`);
    await this.runCommandLogged('npm', ['run', 'build'], sourceDir);
    this.pushLog('构建成功！');
  }

  async stopPreview(): Promise<HubDeployOverview> {
    const meta = this.readPreviewMeta();
    if (meta?.pid && isProcessAlive(meta.pid)) {
      try {
        process.kill(meta.pid, 'SIGTERM');
      } catch {}
      for (let i = 0; i < 15; i++) {
        if (!isProcessAlive(meta.pid)) break;
        await new Promise((r) => setTimeout(r, 200));
      }
      if (isProcessAlive(meta.pid)) {
        try {
          process.kill(meta.pid, 'SIGKILL');
        } catch {}
      }
    }
    try {
      if (existsSync(this.previewMetaPath)) rmSync(this.previewMetaPath, { force: true });
    } catch {}
    return this.getOverview();
  }

  startPreviewAsync(opts: { sourceDir?: string; build?: boolean; gitPull?: boolean; resetDb?: boolean }): HubDeployOverview {
    if (config.isPreviewInstance) {
      throw new Error('预览实例本身不能再启动子预览环境，请在线上主端口操作');
    }
    if (this.job.status === 'building' || this.job.status === 'syncing' || this.job.status === 'restarting') {
      throw new Error('当前已有构建/发布任务正在执行，请稍候');
    }

    const sourceDir = this.resolveValidatedSourceDir(opts.sourceDir);
    this.job = {
      ...this.job,
      status: 'building',
      action: 'preview',
      sourceDir,
      startedAt: Date.now(),
      finishedAt: null,
      logs: [`[预览] 目标目录：${sourceDir}`],
      error: null,
      frontendOnly: false,
      needsRefresh: false,
    };

    void (async () => {
      try {
        if (opts.build !== false) {
          await this.ensureDependenciesAndBuild(sourceDir, Boolean(opts.gitPull));
        }

        this.job.status = 'restarting';
        await this.stopPreview();

        mkdirSync(path.join(this.previewDataDir, 'logs'), { recursive: true });
        const previewDbPath = path.join(this.previewDataDir, 'agenthub.db');
        if (opts.resetDb && existsSync(previewDbPath)) {
          rmSync(previewDbPath, { force: true });
          rmSync(`${previewDbPath}-wal`, { force: true });
          rmSync(`${previewDbPath}-shm`, { force: true });
        }
        if (!existsSync(previewDbPath) && existsSync(config.dbPath)) {
          // Seed isolated preview DB safely via SQLite backup/copy so devices & presets are ready immediately
          this.pushLog('正在初始化独立预览数据库（与线上完全隔离）...');
          this.store.exportSnapshotTo(previewDbPath);
        }

        const logPath = path.join(this.previewDataDir, 'logs', 'preview.log');
        const outFd = openSync(logPath, 'a');
        const entryJs = path.join(sourceDir, 'packages', 'server', 'dist', 'index.js');
        if (!existsSync(entryJs)) {
          throw new Error(`未找到编译产物：${entryJs}`);
        }

        this.pushLog(`正在启动预览实例 (端口 ${config.previewPort})...`);
        const child = spawn(process.execPath, [entryJs], {
          cwd: sourceDir,
          detached: true,
          stdio: ['ignore', outFd, outFd],
          env: {
            ...process.env,
            NODE_ENV: 'production',
            HUB_HOST: '0.0.0.0',
            HUB_PORT: String(config.previewPort),
            HUB_PUBLIC_HOST: config.publicHost,
            HUB_PUBLIC_URL: config.previewPublicUrl,
            HUB_DATA_DIR: this.previewDataDir,
            HUB_IS_PREVIEW: '1',
            HUB_PROBE_INTERVAL_MS: '60000',
          },
        });
        child.unref();

        let healthy = false;
        for (let i = 0; i < 20; i++) {
          await new Promise((r) => setTimeout(r, 500));
          if (!isProcessAlive(child.pid)) break;
          if (await checkHttpHealth(config.previewPort, 1000)) {
            healthy = true;
            break;
          }
        }
        if (!healthy || !child.pid) {
          throw new Error(`预览实例启动失败，请检查 ${logPath}`);
        }

        const gm = readGitMeta(sourceDir);
        const meta: PreviewMetaFile = {
          pid: child.pid,
          port: config.previewPort,
          sourceDir,
          branch: gm.branch,
          commit: gm.commit,
          startedAt: Date.now(),
        };
        writeFileSync(this.previewMetaPath, JSON.stringify(meta, null, 2));
        this.pushLog(`预览实例已就绪：${config.previewPublicUrl}`);
        this.job.status = 'done';
        this.job.finishedAt = Date.now();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.pushLog(`[错误] ${msg}`);
        this.job.status = 'error';
        this.job.error = msg;
        this.job.finishedAt = Date.now();
      }
    })();

    return {
      hubRoot: HUB_ROOT,
      currentPort: config.port,
      isPreviewInstance: config.isPreviewInstance,
      defaultSourceDir: sourceDir,
      sourceCandidates: this.discoverSources(),
      liveCommit: readGitMeta(HUB_ROOT).commit,
      activeRuns: this.getActiveRunsCount(),
      preview: {
        running: false,
        pid: null,
        port: config.previewPort,
        url: config.previewPublicUrl,
        sourceDir,
        branch: null,
        commit: null,
        startedAt: null,
        healthy: false,
      },
      job: { ...this.job, logs: [...this.job.logs] },
    };
  }

  private snapshotLiveBackup() {
    this.pushLog('正在备份当前线上构建产物（支持一键回滚）...');
    mkdirSync(this.backupDir, { recursive: true });
    for (const pkg of ['shared', 'server', 'web']) {
      const srcDist = path.join(HUB_ROOT, 'packages', pkg, 'dist');
      const dstDist = path.join(this.backupDir, `${pkg}-dist`);
      if (existsSync(dstDist)) rmSync(dstDist, { recursive: true, force: true });
      if (existsSync(srcDist)) cpSync(srcDist, dstDist, { recursive: true });
    }
    const meta: BackupMetaFile = {
      createdAt: Date.now(),
      commit: readGitMeta(HUB_ROOT).commit,
    };
    writeFileSync(this.backupMetaPath, JSON.stringify(meta, null, 2));
    this.refreshBackupState();
  }

  private triggerDetachedHubRestart() {
    const startScript = path.join(HUB_ROOT, 'start.sh');
    this.pushLog('所有对话已空闲，正在安全重启线上 Hub...');
    this.job.status = 'restarting';
    setTimeout(() => {
      if (existsSync(startScript)) {
        const child = spawn('bash', ['-c', `sleep 0.4 && "${startScript}"`], {
          cwd: HUB_ROOT,
          detached: true,
          stdio: 'ignore',
        });
        child.unref();
      } else {
        process.kill(process.pid, 'SIGTERM');
      }
    }, 350);
  }

  private scheduleRestartWhenIdle() {
    this.cancelWaitIdle();
    const active = this.getActiveRunsCount();
    if (active.streamingMessages === 0 && active.runningDelegations === 0) {
      this.triggerDetachedHubRestart();
      return;
    }
    this.job.status = 'waiting_idle';
    this.waitIdleStartedAt = Date.now();
    this.pushLog(
      `检测到当前有 ${active.streamingMessages} 个对话 / ${active.runningDelegations} 个协同任务运行中，已排队等待空闲后自动重启...`,
    );
    this.waitIdleTimer = setInterval(() => {
      const cur = this.getActiveRunsCount();
      if (cur.streamingMessages === 0 && cur.runningDelegations === 0) {
        this.cancelWaitIdle();
        this.triggerDetachedHubRestart();
      } else if (Date.now() - this.waitIdleStartedAt > 30 * 60_000) {
        this.cancelWaitIdle();
        this.job.status = 'error';
        this.job.error = '等待对话空闲超过 30 分钟，已暂停自动重启，请在空闲后手动点击发布';
        this.job.finishedAt = Date.now();
      }
    }, 2000);
    this.waitIdleTimer.unref?.();
  }

  cancelWaitIdle(): boolean {
    if (!this.waitIdleTimer) return false;
    clearInterval(this.waitIdleTimer);
    this.waitIdleTimer = null;
    if (this.job.status === 'waiting_idle') {
      this.job.status = 'done';
      this.job.finishedAt = Date.now();
      this.pushLog('已取消等待重启（新代码已同步，待下次重启后后端生效）');
    }
    return true;
  }

  startDeployAsync(opts: { sourceDir?: string; gitPull?: boolean }): HubDeployOverview {
    if (config.isPreviewInstance) {
      throw new Error('请在正式线上端口执行发布操作');
    }
    if (this.job.status === 'building' || this.job.status === 'syncing' || this.job.status === 'restarting') {
      throw new Error('当前已有构建/发布任务正在执行，请稍候');
    }
    this.cancelWaitIdle();

    const sourceDir = this.resolveValidatedSourceDir(opts.sourceDir);
    this.job = {
      ...this.job,
      status: 'building',
      action: 'deploy',
      sourceDir,
      startedAt: Date.now(),
      finishedAt: null,
      logs: [`[发布到线上] 来源目录：${sourceDir}`],
      error: null,
      frontendOnly: false,
      needsRefresh: false,
    };

    void (async () => {
      try {
        // An in-place build overwrites the live artifacts, including the rollback source.
        if (sourceDir === HUB_ROOT) this.snapshotLiveBackup();
        await this.ensureDependenciesAndBuild(sourceDir, Boolean(opts.gitPull));

        // 2. Determine whether backend/shared actually changed vs live dist
        this.job.status = 'syncing';
        const prevBackendHash =
          hashDirectoryTree(path.join(HUB_ROOT, 'packages', 'shared', 'dist')) +
          ':' +
          hashDirectoryTree(path.join(HUB_ROOT, 'packages', 'server', 'dist'));
        const nextBackendHash =
          hashDirectoryTree(path.join(sourceDir, 'packages', 'shared', 'dist')) +
          ':' +
          hashDirectoryTree(path.join(sourceDir, 'packages', 'server', 'dist'));
        const backendChanged = sourceDir === HUB_ROOT || prevBackendHash !== nextBackendHash;

        // 4. Sync source + compiled dist into live HUB_ROOT (preserving data/, node_modules/, .git/, start.sh)
        if (sourceDir !== HUB_ROOT) {
          this.snapshotLiveBackup();
          this.pushLog('正在同步构建产物与源码至线上目录...');
          let depsChanged = false;
          for (const pkgJsonRel of [
            'package.json',
            'packages/shared/package.json',
            'packages/server/package.json',
            'packages/web/package.json',
          ]) {
            const fromPkg = path.join(sourceDir, pkgJsonRel);
            const toPkg = path.join(HUB_ROOT, pkgJsonRel);
            if (!existsSync(fromPkg)) continue;
            const srcRaw = readFileSync(fromPkg, 'utf8');
            const dstRaw = existsSync(toPkg) ? readFileSync(toPkg, 'utf8') : '';
            if (srcRaw !== dstRaw) {
              cpSync(fromPkg, toPkg);
              depsChanged = true;
            }
          }
          if (depsChanged) {
            this.pushLog('检测到 package.json 依赖变化，正在同步安装线上依赖...');
            await this.runCommandLogged('npm', ['install', '--registry=https://registry.npmmirror.com'], HUB_ROOT);
          }
          for (const pkg of ['shared', 'server', 'web']) {
            for (const sub of ['src', 'dist']) {
              const from = path.join(sourceDir, 'packages', pkg, sub);
              const to = path.join(HUB_ROOT, 'packages', pkg, sub);
              if (!existsSync(from)) continue;
              const tmpTo = `${to}.staging`;
              if (existsSync(tmpTo)) rmSync(tmpTo, { recursive: true, force: true });
              cpSync(from, tmpTo, { recursive: true });
              if (existsSync(to)) rmSync(to, { recursive: true, force: true });
              cpSync(tmpTo, to, { recursive: true });
              rmSync(tmpTo, { recursive: true, force: true });
            }
          }
          for (const file of ['PROJECT_STATUS.md', 'AGENTS.md', 'README.md']) {
            const f = path.join(sourceDir, file);
            if (existsSync(f)) cpSync(f, path.join(HUB_ROOT, file));
          }
        }

        if (!backendChanged) {
          this.pushLog('仅前端界面发生变更，已热更新静态资源（零重启，刷新页面即可体验）！');
          this.job.frontendOnly = true;
          this.job.needsRefresh = true;
          this.job.status = 'done';
          this.job.finishedAt = Date.now();
          return;
        }

        this.pushLog('检测到后端代码更新，准备执行空闲态安全重启...');
        this.job.frontendOnly = false;
        this.job.needsRefresh = true;
        this.scheduleRestartWhenIdle();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.pushLog(`[错误] ${msg}`);
        this.job.status = 'error';
        this.job.error = msg;
        this.job.finishedAt = Date.now();
      }
    })();

    return {
      hubRoot: HUB_ROOT,
      currentPort: config.port,
      isPreviewInstance: config.isPreviewInstance,
      defaultSourceDir: sourceDir,
      sourceCandidates: this.discoverSources(),
      liveCommit: readGitMeta(HUB_ROOT).commit,
      activeRuns: this.getActiveRunsCount(),
      preview: {
        running: false,
        pid: null,
        port: config.previewPort,
        url: config.previewPublicUrl,
        sourceDir,
        branch: null,
        commit: null,
        startedAt: null,
        healthy: false,
      },
      job: { ...this.job, logs: [...this.job.logs] },
    };
  }

  startRollbackAsync(): HubDeployOverview {
    if (config.isPreviewInstance) {
      throw new Error('请在正式线上端口执行回滚操作');
    }
    this.refreshBackupState();
    if (!this.job.canRollback) {
      throw new Error('暂无可回滚的历史备份');
    }
    if (this.job.status === 'building' || this.job.status === 'syncing' || this.job.status === 'restarting') {
      throw new Error('当前已有构建/发布任务正在执行，请稍候');
    }
    this.cancelWaitIdle();

    this.job = {
      ...this.job,
      status: 'syncing',
      action: 'rollback',
      startedAt: Date.now(),
      finishedAt: null,
      logs: ['[回滚] 正在恢复上一版构建产物...'],
      error: null,
      frontendOnly: false,
      needsRefresh: true,
    };

    try {
      for (const pkg of ['shared', 'server', 'web']) {
        const srcDist = path.join(this.backupDir, `${pkg}-dist`);
        const dstDist = path.join(HUB_ROOT, 'packages', pkg, 'dist');
        if (!existsSync(srcDist)) continue;
        if (existsSync(dstDist)) rmSync(dstDist, { recursive: true, force: true });
        cpSync(srcDist, dstDist, { recursive: true });
      }
      this.pushLog('备份产物已恢复，准备安全重启线上 Hub...');
      this.scheduleRestartWhenIdle();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.pushLog(`[错误] ${msg}`);
      this.job.status = 'error';
      this.job.error = msg;
      this.job.finishedAt = Date.now();
    }

    return {
      hubRoot: HUB_ROOT,
      currentPort: config.port,
      isPreviewInstance: config.isPreviewInstance,
      defaultSourceDir: this.discoverSources()[0]?.path || HUB_ROOT,
      sourceCandidates: this.discoverSources(),
      liveCommit: readGitMeta(HUB_ROOT).commit,
      activeRuns: this.getActiveRunsCount(),
      preview: {
        running: false,
        pid: null,
        port: config.previewPort,
        url: config.previewPublicUrl,
        sourceDir: HUB_ROOT,
        branch: null,
        commit: null,
        startedAt: null,
        healthy: false,
      },
      job: { ...this.job, logs: [...this.job.logs] },
    };
  }
}
