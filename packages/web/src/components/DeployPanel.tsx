import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  Clock,
  ExternalLink,
  FolderGit2,
  GitBranch,
  Loader2,
  Play,
  RefreshCw,
  Rocket,
  RotateCcw,
  Square,
  XCircle,
} from 'lucide-react';
import type { DeploySourceCandidate, HubDeployOverview } from '@agenthub/shared';
import { api } from '../api';
import { useAppStore } from '../store';
import { Button } from './ui/primitives';

function SourceDropdown({
  candidates,
  selectedPath,
  onChange,
}: {
  candidates: DeploySourceCandidate[];
  selectedPath: string;
  onChange: (p: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const current = candidates.find((c) => c.path === selectedPath) || candidates[0] || null;

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex h-10 w-full items-center justify-between gap-2 rounded-xl border border-white/[0.08] bg-black/35 px-3 text-left text-xs text-zinc-100 transition-colors hover:border-white/[0.18] cursor-pointer"
      >
        <div className="flex min-w-0 items-center gap-2">
          <FolderGit2 className="h-4 w-4 shrink-0 text-sky-400" />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="truncate font-medium">{current ? current.label : selectedPath || '未检测到仓库'}</span>
              {current?.branch && (
                <span className="font-mono-code shrink-0 rounded bg-white/[0.07] px-1.5 py-0.5 text-[10.5px] text-zinc-300">
                  {current.branch}
                </span>
              )}
              {current?.commit && (
                <span className="font-mono-code shrink-0 text-[10.5px] text-zinc-500">{current.commit}</span>
              )}
              {current && current.dirtyCount > 0 && (
                <span className="shrink-0 rounded bg-amber-400/15 px-1.5 py-0.5 text-[10.5px] text-amber-300 tabular-nums">
                  {current.dirtyCount} 未提交
                </span>
              )}
            </div>
          </div>
        </div>
        <ChevronDown className={`h-3.5 w-3.5 shrink-0 text-zinc-500 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: -4, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -3, scale: 0.98 }}
            transition={{ duration: 0.12 }}
            className="ovis-pop-panel absolute left-0 right-0 top-full z-40 mt-1.5 max-h-64 overflow-y-auto rounded-2xl p-1.5"
          >
            {candidates.map((c) => {
              const active = c.path === selectedPath;
              return (
                <button
                  key={c.path}
                  type="button"
                  onClick={() => {
                    onChange(c.path);
                    setOpen(false);
                  }}
                  className={`flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-xs transition-colors cursor-pointer ${
                    active ? 'ovis-active-row text-zinc-100' : 'text-zinc-300 hover:bg-white/[0.06]'
                  }`}
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-medium truncate">{c.label}</span>
                      {c.branch && (
                        <span className="font-mono-code inline-flex items-center gap-0.5 rounded bg-white/[0.07] px-1.5 py-0.5 text-[10.5px] text-zinc-300">
                          <GitBranch className="h-2.5 w-2.5" />
                          {c.branch}
                        </span>
                      )}
                      {c.commit && <span className="font-mono-code text-[10.5px] text-zinc-500">{c.commit}</span>}
                      {c.dirtyCount > 0 && (
                        <span className="rounded bg-amber-400/15 px-1.5 py-0.5 text-[10.5px] text-amber-300 tabular-nums">
                          {c.dirtyCount} 改动
                        </span>
                      )}
                    </div>
                    <div className="font-mono-code truncate text-[11px] text-zinc-500">{c.path}</div>
                  </div>
                  {active && <Check className="h-3.5 w-3.5 shrink-0 text-sky-400" />}
                </button>
              );
            })}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export function DeployPanel() {
  const { showToast } = useAppStore();
  const [overview, setOverview] = useState<HubDeployOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectedSource, setSelectedSource] = useState('');
  const [gitPull, setGitPull] = useState(false);
  const [resetPreviewDb, setResetPreviewDb] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [confirmRollback, setConfirmRollback] = useState(false);
  const logBoxRef = useRef<HTMLDivElement | null>(null);
  const wasRestartingRef = useRef(false);

  const loadStatus = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const data = await api.getDeployStatus();
      setOverview(data);
      setSelectedSource((cur) =>
        cur && data.sourceCandidates.some((c) => c.path === cur) ? cur : data.defaultSourceDir,
      );
      if (wasRestartingRef.current && data.job.status === 'idle') {
        wasRestartingRef.current = false;
        setReconnecting(false);
        showToast('线上 Hub 已重启完成，点击刷新页面即可体验新版');
      }
    } catch {
      if (wasRestartingRef.current) {
        setReconnecting(true);
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void loadStatus(false);
  }, [loadStatus]);

  const jobStatus = overview?.job.status || 'idle';
  const isBusy =
    jobStatus === 'building' ||
    jobStatus === 'syncing' ||
    jobStatus === 'restarting' ||
    jobStatus === 'waiting_idle' ||
    reconnecting;

  useEffect(() => {
    if (jobStatus === 'restarting') {
      wasRestartingRef.current = true;
    }
  }, [jobStatus]);

  useEffect(() => {
    if (!isBusy) return;
    const t = setInterval(() => {
      void loadStatus(true);
    }, 1200);
    return () => clearInterval(t);
  }, [isBusy, loadStatus]);

  useEffect(() => {
    if (logBoxRef.current) {
      logBoxRef.current.scrollTop = logBoxRef.current.scrollHeight;
    }
  }, [overview?.job.logs.length]);

  const handleStartPreview = async () => {
    try {
      const res = await api.startPreview({
        sourceDir: selectedSource || undefined,
        build: true,
        gitPull,
        resetDb: resetPreviewDb,
      });
      setOverview(res);
      setResetPreviewDb(false);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  };

  const handleStopPreview = async () => {
    try {
      const res = await api.stopPreview();
      setOverview(res);
      showToast('已停止预览环境');
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeployLive = async () => {
    try {
      const res = await api.deployLive({
        sourceDir: selectedSource || undefined,
        gitPull,
      });
      setOverview(res);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCancelWait = async () => {
    try {
      const res = await api.cancelDeployWait();
      setOverview(res);
      showToast('已取消等待重启');
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRollback = async () => {
    if (!confirmRollback) {
      setConfirmRollback(true);
      setTimeout(() => setConfirmRollback(false), 3500);
      return;
    }
    setConfirmRollback(false);
    try {
      const res = await api.rollbackDeploy();
      setOverview(res);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  };

  if (loading && !overview) {
    return (
      <div className="flex items-center justify-center gap-2 py-20 text-xs text-zinc-500">
        <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
        <span>加载发布状态...</span>
      </div>
    );
  }

  if (!overview) return null;

  const activeTotal = overview.activeRuns.streamingMessages + overview.activeRuns.runningDelegations;

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="mx-auto max-w-5xl space-y-5 px-4 py-5 sm:px-6 sm:py-6">
        {overview.isPreviewInstance && (
          <div className="flex items-center justify-between gap-3 rounded-2xl border border-amber-400/30 bg-amber-400/10 px-4 py-3 text-xs text-amber-200">
            <span>当前正处于独立预览环境（端口 {overview.currentPort}），与线上数据完全隔离。如需发布到线上，请返回正式端口操作。</span>
          </div>
        )}

        {/* Source Selector Card */}
        <div className="ovis-tonal-card rounded-2xl p-5 space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[13.5px] font-semibold text-zinc-100">代码来源</span>
            <div className="flex items-center gap-3">
              <label className="inline-flex items-center gap-1.5 text-xs text-zinc-400 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={gitPull}
                  onChange={(e) => setGitPull(e.target.checked)}
                  className="rounded"
                />
                <span>构建前 git pull</span>
              </label>
              <button
                type="button"
                onClick={() => void loadStatus(false)}
                className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-xs text-zinc-400 transition-colors hover:bg-white/[0.06] hover:text-zinc-100 cursor-pointer"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>刷新</span>
              </button>
            </div>
          </div>

          <SourceDropdown
            candidates={overview.sourceCandidates}
            selectedPath={selectedSource}
            onChange={setSelectedSource}
          />
        </div>

        {/* Side-by-Side Preview & Live Deploy Cards */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {/* Staging Preview Card (:8788) */}
          <div className="ovis-tonal-card flex flex-col justify-between gap-4 rounded-2xl p-5">
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span
                    className={`h-2 w-2 rounded-full ${
                      overview.preview.running && overview.preview.healthy
                        ? 'bg-emerald-400'
                        : overview.preview.running
                          ? 'bg-amber-400 animate-pulse'
                          : 'bg-zinc-500'
                    }`}
                  />
                  <h3 className="text-[14.5px] font-semibold text-zinc-100">
                    实时预览环境 (:{overview.preview.port})
                  </h3>
                </div>
                <span className="rounded-md bg-white/[0.06] px-2 py-0.5 text-[11px] font-medium text-zinc-400">
                  {overview.preview.running ? '运行中' : '未启动'}
                </span>
              </div>

              <div className="ovis-tonal-well space-y-1.5 rounded-xl p-3 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-zinc-500">访问地址</span>
                  <a
                    href={overview.preview.url}
                    target="_blank"
                    rel="noreferrer"
                    className="font-mono-code inline-flex items-center gap-1 text-sky-400 hover:underline"
                  >
                    <span>{overview.preview.url}</span>
                    <ExternalLink className="h-3 w-3" />
                  </a>
                </div>
                {overview.preview.running && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-zinc-500">当前分支</span>
                    <span className="font-mono-code text-zinc-200">
                      {overview.preview.branch || 'detached'}
                      {overview.preview.commit ? ` · ${overview.preview.commit}` : ''}
                    </span>
                  </div>
                )}
                <div className="flex items-center justify-between gap-2">
                  <span className="text-zinc-500">数据隔离</span>
                  <span className="text-emerald-400">独立预览库，不影响线上</span>
                </div>
              </div>

              <label className="inline-flex items-center gap-1.5 text-xs text-zinc-400 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={resetPreviewDb}
                  onChange={(e) => setResetPreviewDb(e.target.checked)}
                  className="rounded"
                />
                <span>从线上重新同步一份预览快照</span>
              </label>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-3">
              <div className="flex items-center gap-1.5">
                {overview.preview.running && (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => window.open(overview.preview.url, '_blank', 'noopener,noreferrer')}
                  >
                    <ExternalLink className="h-3.5 w-3.5 text-sky-400" />
                    <span>打开预览</span>
                  </Button>
                )}
                {overview.preview.running && (
                  <Button size="sm" variant="ghost" disabled={isBusy} onClick={() => void handleStopPreview()}>
                    <Square className="h-3 w-3" />
                    <span>停止</span>
                  </Button>
                )}
              </div>
              <Button
                size="sm"
                variant="primary"
                disabled={isBusy || overview.isPreviewInstance}
                onClick={() => void handleStartPreview()}
              >
                {isBusy && overview.job.action === 'preview' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Play className="h-3.5 w-3.5" />
                )}
                <span>{overview.preview.running ? '重新构建预览' : '构建并启动预览'}</span>
              </Button>
            </div>
          </div>

          {/* Safe Production Deploy Card (:8787) */}
          <div className="ovis-tonal-card flex flex-col justify-between gap-4 rounded-2xl p-5">
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Rocket className="h-4 w-4 text-sky-400" />
                  <h3 className="text-[14.5px] font-semibold text-zinc-100">
                    安全发布到线上 (:{overview.currentPort})
                  </h3>
                </div>
                {overview.liveCommit && (
                  <span className="font-mono-code rounded-md bg-white/[0.06] px-2 py-0.5 text-[11px] text-zinc-400">
                    {overview.liveCommit}
                  </span>
                )}
              </div>

              <div className="ovis-tonal-well space-y-1.5 rounded-xl p-3 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-zinc-500">运行中任务</span>
                  {activeTotal === 0 ? (
                    <span className="text-emerald-400">当前空闲，可立即无缝更新</span>
                  ) : (
                    <span className="text-amber-300 tabular-nums">
                      {overview.activeRuns.streamingMessages} 对话 / {overview.activeRuns.runningDelegations} 协同中（将自动等空闲重启）
                    </span>
                  )}
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-zinc-500">更新策略</span>
                  <span className="text-zinc-300">先编译校验 · 仅前端免重启 · 自动备份</span>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-3">
              <div className="flex items-center gap-1.5">
                {jobStatus === 'waiting_idle' && (
                  <Button size="sm" variant="secondary" onClick={() => void handleCancelWait()}>
                    <Clock className="h-3.5 w-3.5 text-amber-400" />
                    <span>取消等待重启</span>
                  </Button>
                )}
                {overview.job.canRollback && (
                  <Button
                    size="sm"
                    variant={confirmRollback ? 'danger' : 'ghost'}
                    disabled={isBusy || overview.isPreviewInstance}
                    onClick={() => void handleRollback()}
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>{confirmRollback ? '确认回滚' : '回滚上一版'}</span>
                  </Button>
                )}
              </div>
              <Button
                size="sm"
                variant="primary"
                disabled={isBusy || overview.isPreviewInstance}
                onClick={() => void handleDeployLive()}
              >
                {isBusy && overview.job.action === 'deploy' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Rocket className="h-3.5 w-3.5" />
                )}
                <span>构建并发布到线上</span>
              </Button>
            </div>
          </div>
        </div>

        {/* Build & Deploy Live Log Box */}
        {(overview.job.logs.length > 0 || reconnecting) && (
          <div className="ovis-tonal-card rounded-2xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-medium">
                {reconnecting || jobStatus === 'restarting' ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
                    <span className="text-sky-300">正在重启线上 Hub，等待恢复连接...</span>
                  </>
                ) : jobStatus === 'building' || jobStatus === 'syncing' ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
                    <span className="text-sky-300">
                      {jobStatus === 'building' ? '正在执行构建...' : '正在同步产物...'}
                    </span>
                  </>
                ) : jobStatus === 'waiting_idle' ? (
                  <>
                    <Clock className="h-3.5 w-3.5 text-amber-400 animate-pulse" />
                    <span className="text-amber-300">已同步完成，等待运行中对话结束后自动重启...</span>
                  </>
                ) : jobStatus === 'error' ? (
                  <>
                    <XCircle className="h-3.5 w-3.5 text-red-400" />
                    <span className="text-red-300">{overview.job.error || '执行失败'}</span>
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                    <span className="text-emerald-400">
                      {overview.job.frontendOnly ? '前端已热更新（免重启）' : '操作已完成'}
                    </span>
                  </>
                )}
              </div>

              {overview.job.needsRefresh && jobStatus === 'done' && (
                <Button size="sm" variant="primary" onClick={() => window.location.reload()}>
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>刷新页面体验新版</span>
                </Button>
              )}
            </div>

            <div
              ref={logBoxRef}
              className="font-mono-code max-h-64 overflow-auto rounded-xl border border-white/[0.07] bg-[#0b0b0f] p-3 text-[11.5px] leading-relaxed text-zinc-300 select-text"
            >
              {overview.job.logs.map((line, i) => (
                <div key={i} className="whitespace-pre-wrap break-all">
                  {line}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
