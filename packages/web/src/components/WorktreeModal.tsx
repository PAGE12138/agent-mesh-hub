import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowRightLeft,
  Check,
  ChevronDown,
  Copy,
  FileDiff,
  FolderGit2,
  GitBranch,
  Loader2,
  MessageSquarePlus,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import type { GitDiffSummary, GitWorktreeInfo, GitWorktreeListResponse, NodeRecord } from '@agenthub/shared';
import { api } from '../api';
import { useAppStore } from '../store';
import { copyToClipboard } from '../lib/clipboard';
import { Button, Input, useBackdropClose, useEscapeKey } from './ui/primitives';

function slugPreview(branch: string): string {
  return (
    branch
      .trim()
      .replace(/[^a-zA-Z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64) || '<branch>'
  );
}

function normPath(p: string): string {
  return String(p || '').replace(/\\/g, '/').replace(/\/+$/, '') || '/';
}

function DiffViewer({ diffText }: { diffText: string }) {
  const lines = useMemo(() => diffText.split(/\r?\n/), [diffText]);
  if (!diffText.trim()) {
    return (
      <div className="rounded-xl border border-white/[0.07] bg-white/[0.02] py-10 text-center text-xs text-zinc-500">
        当前工作区无未提交变更
      </div>
    );
  }
  return (
    <div className="font-mono-code max-h-[420px] overflow-auto rounded-xl border border-white/[0.08] bg-[#0b0b0f] p-2.5 text-[11.5px] leading-[1.6] select-text">
      {lines.map((line, i) => {
        let cls = 'text-zinc-300';
        if (line.startsWith('diff --git') || line.startsWith('index ')) {
          cls = 'text-zinc-500 font-medium';
        } else if (line.startsWith('@@')) {
          cls = 'text-sky-400 bg-sky-400/10 px-1.5 rounded';
        } else if (line.startsWith('+++') || line.startsWith('---')) {
          cls = 'text-zinc-200 font-semibold';
        } else if (line.startsWith('+')) {
          cls = 'text-emerald-400 bg-emerald-500/10 px-1.5';
        } else if (line.startsWith('-')) {
          cls = 'text-red-400 bg-red-500/10 px-1.5';
        }
        return (
          <div key={i} className={`whitespace-pre ${cls}`}>
            {line || ' '}
          </div>
        );
      })}
    </div>
  );
}

function BranchDropdown({
  branches,
  value,
  placeholder,
  onChange,
}: {
  branches: string[];
  value: string;
  placeholder: string;
  onChange: (next: string) => void;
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

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex h-9 w-full items-center justify-between gap-2 rounded-xl border border-white/[0.08] bg-black/35 px-3 text-left text-xs text-zinc-200 transition-colors hover:border-white/[0.18] cursor-pointer"
      >
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <GitBranch className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
          <span className="truncate font-mono-code">{value || placeholder}</span>
        </span>
        <ChevronDown className={`h-3.5 w-3.5 shrink-0 text-zinc-500 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: -4, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -3, scale: 0.98 }}
            transition={{ duration: 0.12 }}
            className="ovis-pop-panel absolute left-0 right-0 top-full z-50 mt-1.5 max-h-52 overflow-y-auto rounded-xl p-1"
          >
            {branches.length === 0 ? (
              <div className="px-2.5 py-2 text-xs text-zinc-500">暂无本地分支</div>
            ) : (
              branches.map((b) => {
                const active = b === value;
                return (
                  <button
                    key={b}
                    type="button"
                    onClick={() => {
                      onChange(b);
                      setOpen(false);
                    }}
                    className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors cursor-pointer ${
                      active
                        ? 'ovis-active-row font-medium text-zinc-100'
                        : 'text-zinc-300 hover:bg-white/[0.06] hover:text-zinc-100'
                    }`}
                  >
                    <span className="font-mono-code truncate">{b}</span>
                    {active && <Check className="h-3.5 w-3.5 shrink-0 text-sky-400" />}
                  </button>
                );
              })
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export function WorktreeModal({
  open,
  node,
  cwd,
  onClose,
  onSwitchCwd,
  onOpenNewChat,
}: {
  open: boolean;
  node: NodeRecord | null;
  cwd: string;
  onClose: () => void;
  onSwitchCwd: (nextCwd: string) => void;
  onOpenNewChat: (targetCwd: string, branchLabel?: string | null) => Promise<void>;
}) {
  const { showToast } = useAppStore();
  const [activeTab, setActiveTab] = useState<'worktrees' | 'diff'>('worktrees');
  const [loading, setLoading] = useState(false);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [state, setState] = useState<GitWorktreeListResponse | null>(null);

  const [diffLoading, setDiffLoading] = useState(false);
  const [diffData, setDiffData] = useState<GitDiffSummary | null>(null);
  const [diffErr, setDiffErr] = useState<string | null>(null);
  const [copiedDiff, setCopiedDiff] = useState(false);

  // Create form
  const [mode, setMode] = useState<'new' | 'existing'>('new');
  const [branchInput, setBranchInput] = useState('');
  const [baseRef, setBaseRef] = useState('');
  const [customPath, setCustomPath] = useState('');
  const [showPathEdit, setShowPathEdit] = useState(false);
  const [creating, setCreating] = useState(false);

  // Delete confirmation
  const [confirmRemovePath, setConfirmRemovePath] = useState<string | null>(null);
  const [forceRemove, setForceRemove] = useState(false);
  const [deleteBranchOnRemove, setDeleteBranchOnRemove] = useState(false);
  const [removingPath, setRemovingPath] = useState<string | null>(null);

  useEscapeKey(open, onClose);
  const backdropClose = useBackdropClose(onClose);

  const loadWorktrees = async () => {
    if (!node) return;
    setLoading(true);
    setLoadErr(null);
    try {
      const res = await api.listGitWorktrees(node.id, cwd || '~');
      setState(res);
      if (res.isGitRepo) {
        setBaseRef((cur) => (cur && res.branches.includes(cur) ? cur : res.currentBranch || res.branches[0] || ''));
      }
    } catch (err) {
      setLoadErr(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  const loadDiff = async () => {
    if (!node) return;
    setDiffLoading(true);
    setDiffErr(null);
    try {
      const res = await api.getGitDiff(node.id, cwd || '~');
      setDiffData(res);
    } catch (err) {
      setDiffErr(err instanceof Error ? err.message : String(err));
    } finally {
      setDiffLoading(false);
    }
  };

  useEffect(() => {
    if (!open || !node) return;
    setConfirmRemovePath(null);
    setForceRemove(false);
    setDeleteBranchOnRemove(false);
    setCustomPath('');
    setShowPathEdit(false);
    void loadWorktrees();
    if (activeTab === 'diff') void loadDiff();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, node?.id, cwd]);

  useEffect(() => {
    if (open && activeTab === 'diff' && node) {
      void loadDiff();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, activeTab]);

  const checkedOutBranches = useMemo(
    () => new Set((state?.worktrees || []).map((w) => w.branch).filter(Boolean) as string[]),
    [state?.worktrees],
  );
  const availableExistingBranches = useMemo(
    () => (state?.branches || []).filter((b) => !checkedOutBranches.has(b)),
    [state?.branches, checkedOutBranches],
  );

  const previewTargetPath = useMemo(() => {
    if (customPath.trim()) return customPath.trim();
    if (!state?.defaultWorktreeBase) return '';
    const sep = state.defaultWorktreeBase.includes('\\') ? '\\' : '/';
    return `${state.defaultWorktreeBase}${sep}${slugPreview(branchInput)}`;
  }, [customPath, state?.defaultWorktreeBase, branchInput]);

  const handleCreate = async (openMode: 'newChat' | 'switch') => {
    if (!node || !state?.isGitRepo) return;
    const cleanBranch = branchInput.trim();
    if (!cleanBranch) {
      showToast(mode === 'existing' ? '请选择要检出的分支' : '请输入新分支名称');
      return;
    }
    setCreating(true);
    try {
      const res = await api.createGitWorktree(node.id, {
        cwd: state.repoRoot || cwd,
        branch: cleanBranch,
        baseRef: mode === 'new' && baseRef ? baseRef : undefined,
        targetPath: customPath.trim() || undefined,
        useExistingBranch: mode === 'existing',
      });
      setState(res.state);
      setBranchInput('');
      setCustomPath('');
      setShowPathEdit(false);
      if (openMode === 'newChat') {
        await onOpenNewChat(res.created.path, res.created.branch);
        showToast(`已创建并开启并行对话：${res.created.branch || res.created.path}`);
        onClose();
      } else {
        onSwitchCwd(res.created.path);
        showToast(`已切换到 Worktree：${res.created.branch || res.created.path}`);
        onClose();
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  };

  const handleRemove = async (wt: GitWorktreeInfo) => {
    if (!node || !state) return;
    setRemovingPath(wt.path);
    try {
      const res = await api.removeGitWorktree(node.id, {
        cwd: state.repoRoot || cwd,
        worktreePath: wt.path,
        force: forceRemove,
        deleteBranch: deleteBranchOnRemove,
      });
      setState(res.state);
      setConfirmRemovePath(null);
      setForceRemove(false);
      setDeleteBranchOnRemove(false);
      if (normPath(cwd) === normPath(wt.path) && res.state.mainRepoRoot) {
        onSwitchCwd(res.state.mainRepoRoot);
      }
      showToast(`已移除 Worktree：${wt.branch || wt.path}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setRemovingPath(null);
    }
  };

  const handleCopyDiff = async () => {
    if (!diffData?.diffText) return;
    const ok = await copyToClipboard(diffData.diffText);
    if (ok) {
      setCopiedDiff(true);
      setTimeout(() => setCopiedDiff(false), 1600);
      showToast('已复制 Git Diff');
    }
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.12 }}
          className="ovis-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
          {...backdropClose}
        >
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label="Worktree 与 Diff"
            initial={{ opacity: 0, scale: 0.97, y: 6 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.98, y: 4 }}
            transition={{ duration: 0.14, ease: [0.2, 0.9, 0.2, 1] }}
            className="ovis-modal-surface flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl"
          >
            {/* Header */}
            <div className="flex shrink-0 items-center justify-between gap-3 border-b border-white/[0.07] px-5 py-3.5">
              <div className="flex min-w-0 items-center gap-2.5">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-sky-400/12 text-sky-400">
                  <FolderGit2 className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h2 className="text-[14.5px] font-semibold tracking-tight text-zinc-100">Worktree</h2>
                    {node && (
                      <span className="rounded-md bg-white/[0.06] px-1.5 py-0.5 text-[11px] font-medium text-zinc-400">
                        {node.name}
                      </span>
                    )}
                    {state?.currentBranch && (
                      <span className="font-mono-code inline-flex items-center gap-1 rounded-md bg-sky-400/12 px-1.5 py-0.5 text-[11px] text-sky-300">
                        <GitBranch className="h-3 w-3" />
                        {state.currentBranch}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void (activeTab === 'diff' ? loadDiff() : loadWorktrees())}
                  disabled={loading || diffLoading}
                  title="刷新"
                  className="flex h-8 w-8 items-center justify-center rounded-lg text-zinc-400 transition-colors hover:bg-white/[0.06] hover:text-zinc-100 cursor-pointer"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loading || diffLoading ? 'animate-spin text-sky-400' : ''}`} />
                </button>
                <button
                  type="button"
                  aria-label="关闭"
                  onClick={onClose}
                  className="flex h-8 w-8 items-center justify-center rounded-lg text-zinc-400 transition-colors hover:bg-white/[0.06] hover:text-zinc-100 cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* Sub-tab Switcher */}
            <div className="flex shrink-0 items-center gap-1.5 border-b border-white/[0.06] px-5 py-2">
              <div className="ovis-tonal-well inline-grid grid-cols-2 gap-1 rounded-xl p-1">
                <button
                  type="button"
                  onClick={() => setActiveTab('worktrees')}
                  className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-1 text-xs font-medium transition-colors cursor-pointer ${
                    activeTab === 'worktrees'
                      ? 'ovis-seg-pill text-zinc-100'
                      : 'text-zinc-500 hover:text-zinc-300'
                  }`}
                >
                  <GitBranch className="h-3.5 w-3.5" />
                  <span>并行分支</span>
                  {state?.worktrees.length ? (
                    <span className="tabular-nums opacity-70">{state.worktrees.length}</span>
                  ) : null}
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('diff')}
                  className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-1 text-xs font-medium transition-colors cursor-pointer ${
                    activeTab === 'diff'
                      ? 'ovis-seg-pill text-zinc-100'
                      : 'text-zinc-500 hover:text-zinc-300'
                  }`}
                >
                  <FileDiff className="h-3.5 w-3.5" />
                  <span>变更 Diff</span>
                </button>
              </div>
            </div>

            {/* Body */}
            <div className="min-h-0 flex-1 overflow-y-auto p-5 space-y-4">
              {loading && !state ? (
                <div className="flex items-center justify-center gap-2 py-16 text-xs text-zinc-500">
                  <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
                  <span>读取 Git Worktree 状态...</span>
                </div>
              ) : loadErr ? (
                <div className="rounded-xl border border-red-500/25 bg-red-500/10 p-3.5 text-xs text-red-300">
                  {loadErr}
                </div>
              ) : state && !state.isGitRepo ? (
                <div className="rounded-xl border border-white/[0.08] bg-white/[0.02] px-4 py-12 text-center space-y-2">
                  <FolderGit2 className="mx-auto h-6 w-6 text-zinc-500" />
                  <div className="text-sm font-medium text-zinc-200">当前目录不是 Git 仓库</div>
                  <div className="font-mono-code text-xs text-zinc-500">{state.currentPath}</div>
                </div>
              ) : activeTab === 'worktrees' && state ? (
                <>
                  {/* Create Worktree Card */}
                  <div className="ovis-tonal-card rounded-2xl p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-zinc-100">新建并行 Worktree</span>
                      <div className="ovis-tonal-well inline-grid grid-cols-2 gap-0.5 rounded-lg p-0.5">
                        <button
                          type="button"
                          onClick={() => {
                            setMode('new');
                            setBranchInput('');
                          }}
                          className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                            mode === 'new' ? 'ovis-seg-pill text-zinc-100' : 'text-zinc-500 hover:text-zinc-300'
                          }`}
                        >
                          新建分支
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setMode('existing');
                            setBranchInput(availableExistingBranches[0] || '');
                          }}
                          className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                            mode === 'existing' ? 'ovis-seg-pill text-zinc-100' : 'text-zinc-500 hover:text-zinc-300'
                          }`}
                        >
                          检出已有分支
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      <div className="space-y-1">
                        <label className="block text-[11px] font-medium text-zinc-400">
                          {mode === 'new' ? '新分支名' : '选择已有未检出分支'}
                        </label>
                        {mode === 'new' ? (
                          <Input
                            className="font-mono-code h-9 text-xs"
                            placeholder="feat/parallel-task"
                            value={branchInput}
                            onChange={(e) => setBranchInput(e.target.value)}
                          />
                        ) : (
                          <BranchDropdown
                            branches={availableExistingBranches}
                            value={branchInput}
                            placeholder={availableExistingBranches.length ? '选择分支' : '无可用分支'}
                            onChange={setBranchInput}
                          />
                        )}
                      </div>

                      {mode === 'new' && (
                        <div className="space-y-1">
                          <label className="block text-[11px] font-medium text-zinc-400">基于分支</label>
                          <BranchDropdown
                            branches={state.branches}
                            value={baseRef}
                            placeholder="HEAD"
                            onChange={setBaseRef}
                          />
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-500">
                      <div className="min-w-0 flex-1">
                        {showPathEdit ? (
                          <Input
                            className="font-mono-code h-8 text-[11.5px]"
                            placeholder={state.defaultWorktreeBase}
                            value={customPath}
                            onChange={(e) => setCustomPath(e.target.value)}
                          />
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setCustomPath(previewTargetPath);
                              setShowPathEdit(true);
                            }}
                            title="点击自定义目录路径"
                            className="font-mono-code max-w-full truncate text-left text-[11px] text-zinc-500 hover:text-zinc-200 cursor-pointer"
                          >
                            目录：{previewTargetPath}
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-end gap-2 pt-0.5">
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={creating || !branchInput.trim()}
                        onClick={() => void handleCreate('switch')}
                      >
                        <ArrowRightLeft className="h-3.5 w-3.5" />
                        <span>创建并切换</span>
                      </Button>
                      <Button
                        size="sm"
                        variant="primary"
                        disabled={creating || !branchInput.trim()}
                        onClick={() => void handleCreate('newChat')}
                      >
                        {creating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
                        <span>创建并新开对话</span>
                      </Button>
                    </div>
                  </div>

                  {/* Active Worktrees List */}
                  <div className="space-y-2">
                    <div className="px-1 text-[11.5px] font-medium text-zinc-500">
                      已存在 Worktree ({state.worktrees.length})
                    </div>
                    {state.worktrees.map((wt) => {
                      const isCurrent = normPath(wt.path) === normPath(state.currentPath) || normPath(wt.path) === normPath(state.repoRoot);
                      const isConfirming = confirmRemovePath === wt.path;
                      return (
                        <div
                          key={wt.path}
                          className={`rounded-2xl border p-3.5 transition-colors ${
                            isCurrent
                              ? 'border-sky-400/35 bg-sky-400/[0.04]'
                              : 'border-white/[0.07] bg-white/[0.02]'
                          }`}
                        >
                          <div className="flex flex-wrap items-start justify-between gap-3">
                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <GitBranch className={`h-3.5 w-3.5 shrink-0 ${isCurrent ? 'text-sky-400' : 'text-zinc-400'}`} />
                                <span className="font-mono-code text-[13px] font-semibold text-zinc-100">
                                  {wt.branch || '(detached)'}
                                </span>
                                {wt.head && (
                                  <span className="font-mono-code text-[11px] text-zinc-500">{wt.head}</span>
                                )}
                                {wt.isMain && (
                                  <span className="rounded-md bg-white/[0.07] px-1.5 py-0.5 text-[10.5px] font-medium text-zinc-300">
                                    主仓库
                                  </span>
                                )}
                                {isCurrent && (
                                  <span className="rounded-md bg-sky-400/15 px-1.5 py-0.5 text-[10.5px] font-medium text-sky-300">
                                    当前
                                  </span>
                                )}
                                {wt.dirtyCount > 0 ? (
                                  <span className="rounded-md bg-amber-400/15 px-1.5 py-0.5 text-[10.5px] font-medium text-amber-300 tabular-nums">
                                    {wt.dirtyCount} 未提交
                                  </span>
                                ) : (
                                  <span className="rounded-md bg-emerald-400/12 px-1.5 py-0.5 text-[10.5px] font-medium text-emerald-400">
                                    干净
                                  </span>
                                )}
                              </div>
                              <button
                                type="button"
                                onClick={() => {
                                  void copyToClipboard(wt.path).then((ok) =>
                                    showToast(ok ? '已复制路径' : '复制失败'),
                                  );
                                }}
                                title="点击复制路径"
                                className="font-mono-code block max-w-full truncate text-left text-[11.5px] text-zinc-500 hover:text-zinc-200 cursor-pointer"
                              >
                                {wt.path}
                              </button>
                            </div>

                            <div className="flex shrink-0 items-center gap-1.5">
                              {!isCurrent && (
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  onClick={() => {
                                    onSwitchCwd(wt.path);
                                    showToast(`已切换目录：${wt.branch || wt.path}`);
                                    onClose();
                                  }}
                                >
                                  切换
                                </Button>
                              )}
                              <Button
                                size="sm"
                                variant="secondary"
                                onClick={() => {
                                  void onOpenNewChat(wt.path, wt.branch).then(() => {
                                    showToast(`已在 ${wt.branch || 'Worktree'} 开启新对话`);
                                    onClose();
                                  });
                                }}
                              >
                                <MessageSquarePlus className="h-3.5 w-3.5 text-sky-400" />
                                <span>新对话</span>
                              </Button>
                              {!wt.isMain && (
                                <Button
                                  size="sm"
                                  variant={isConfirming ? 'danger' : 'ghost'}
                                  disabled={removingPath === wt.path}
                                  onClick={() => {
                                    if (!isConfirming) {
                                      setConfirmRemovePath(wt.path);
                                      setForceRemove(wt.dirtyCount > 0);
                                      setDeleteBranchOnRemove(false);
                                    } else {
                                      void handleRemove(wt);
                                    }
                                  }}
                                >
                                  {removingPath === wt.path ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                  ) : (
                                    <Trash2 className="h-3.5 w-3.5" />
                                  )}
                                  {isConfirming && <span>确认移除</span>}
                                </Button>
                              )}
                            </div>
                          </div>

                          {isConfirming && (
                            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-2.5 text-[11.5px] text-zinc-400">
                              <div className="flex flex-wrap items-center gap-3">
                                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={forceRemove}
                                    onChange={(e) => setForceRemove(e.target.checked)}
                                    className="rounded"
                                  />
                                  <span>强制移除（含未提交改动）</span>
                                </label>
                                {wt.branch && (
                                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                                    <input
                                      type="checkbox"
                                      checked={deleteBranchOnRemove}
                                      onChange={(e) => setDeleteBranchOnRemove(e.target.checked)}
                                      className="rounded"
                                    />
                                    <span>同时删除分支</span>
                                  </label>
                                )}
                              </div>
                              <button
                                type="button"
                                onClick={() => setConfirmRemovePath(null)}
                                className="text-zinc-500 hover:text-zinc-200 cursor-pointer"
                              >
                                取消
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </>
              ) : (
                /* Diff Tab */
                <div className="space-y-3">
                  {diffLoading && !diffData ? (
                    <div className="flex items-center justify-center gap-2 py-16 text-xs text-zinc-500">
                      <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
                      <span>读取当前变更 Diff...</span>
                    </div>
                  ) : diffErr ? (
                    <div className="rounded-xl border border-red-500/25 bg-red-500/10 p-3.5 text-xs text-red-300">
                      {diffErr}
                    </div>
                  ) : diffData ? (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="rounded-md bg-emerald-400/12 px-2 py-0.5 text-emerald-400 tabular-nums">
                            已暂存 {diffData.stagedCount}
                          </span>
                          <span className="rounded-md bg-amber-400/12 px-2 py-0.5 text-amber-300 tabular-nums">
                            未暂存 {diffData.unstagedCount}
                          </span>
                          <span className="rounded-md bg-white/[0.06] px-2 py-0.5 text-zinc-300 tabular-nums">
                            未跟踪 {diffData.untrackedCount}
                          </span>
                          {diffData.truncated && (
                            <span className="text-[11px] text-amber-400">已截断（超过 120 KB）</span>
                          )}
                        </div>
                        {diffData.diffText && (
                          <Button size="sm" variant="secondary" onClick={() => void handleCopyDiff()}>
                            {copiedDiff ? (
                              <Check className="h-3.5 w-3.5 text-emerald-400" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )}
                            <span>{copiedDiff ? '已复制' : '复制 Diff'}</span>
                          </Button>
                        )}
                      </div>

                      {diffData.statusLines.length > 0 && (
                        <div className="font-mono-code max-h-32 overflow-auto rounded-xl border border-white/[0.07] bg-white/[0.02] px-3 py-2 text-[11.5px] leading-relaxed text-zinc-300">
                          {diffData.statusLines.map((l, i) => (
                            <div key={i} className="whitespace-pre">{l}</div>
                          ))}
                        </div>
                      )}

                      <DiffViewer diffText={diffData.diffText} />
                    </>
                  ) : null}
                </div>
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
