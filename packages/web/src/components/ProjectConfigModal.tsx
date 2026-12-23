import { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  BookOpen,
  Check,
  FileText,
  FolderOpen,
  Loader2,
  RefreshCw,
  Save,
  Search,
  Sparkles,
  UploadCloud,
  X,
} from 'lucide-react';
import type { HubSkillSummary, NodeRecord, ProjectConfigData } from '@agenthub/shared';
import { api } from '../api';
import { useAppStore } from '../store';
import { Button, Input, useBackdropClose, useEscapeKey } from './ui/primitives';

const DEFAULT_AGENTS_MD_TEMPLATE = `# Project Agent Guidelines

## Overview
- Brief description of this repository and primary stack.

## Build & Verification
- Build command:
- Test command:

## Conventions & Guardrails
- Keep changes minimal and verify before reporting done.
- Do not commit secrets, credentials, or personal paths.
`;

export function ProjectConfigModal({
  open,
  node,
  cwd,
  onClose,
  onOpenSkillLibrary,
}: {
  open: boolean;
  node: NodeRecord | null;
  cwd: string;
  onClose: () => void;
  onOpenSkillLibrary: () => void;
}) {
  const { showToast } = useAppStore();
  const [activeTab, setActiveTab] = useState<'agents' | 'skills'>('agents');
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadSeq, setReloadSeq] = useState(0);

  const [config, setConfig] = useState<ProjectConfigData | null>(null);
  const [skills, setSkills] = useState<HubSkillSummary[]>([]);

  // AGENTS.md editor state
  const [draft, setDraft] = useState('');
  const [savedSnapshot, setSavedSnapshot] = useState('');
  const [syncClaudeMd, setSyncClaudeMd] = useState(false);
  const [savingAgents, setSavingAgents] = useState(false);

  // Skills tab state
  const [skillFilter, setSkillFilter] = useState('');
  const [updatingSkills, setUpdatingSkills] = useState(false);
  const [syncingSkills, setSyncingSkills] = useState(false);

  useEscapeKey(open, onClose);
  const backdropClose = useBackdropClose(onClose);

  useEffect(() => {
    if (!open || !node) return;
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    setSkillFilter('');

    void api
      .getProjectConfig(node.id, cwd || '~')
      .then((res) => {
        if (cancelled) return;
        setConfig(res.config);
        setSkills(res.skills);
        setDraft(res.config.agentsMdContent || '');
        setSavedSnapshot(res.config.agentsMdContent || '');
        setSyncClaudeMd(res.config.claudeMdSynced || (res.config.claudeMdExists && !res.config.agentsMdExists));
      })
      .catch((err) => {
        if (!cancelled) setLoadError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, node, cwd, reloadSeq]);

  const isDirty = draft !== savedSnapshot;

  const effectiveSet = useMemo(() => new Set(config?.effectiveSkills || []), [config?.effectiveSkills]);

  const filteredSkills = useMemo(() => {
    const q = skillFilter.trim().toLowerCase();
    if (!q) return skills;
    return skills.filter(
      (s) =>
        s.id.toLowerCase().includes(q) ||
        s.name.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q),
    );
  }, [skills, skillFilter]);

  const handleSaveAgentsMd = async () => {
    if (!node || !config || savingAgents) return;
    setSavingAgents(true);
    try {
      const filename = config.agentsMdFile === 'AGENT.md' ? 'AGENT.md' : 'AGENTS.md';
      const res = await api.updateProjectAgentsMd({
        nodeId: node.id,
        cwd: cwd || '~',
        content: draft,
        filename,
        syncClaudeMd,
      });
      setConfig(res.config);
      setDraft(res.config.agentsMdContent);
      setSavedSnapshot(res.config.agentsMdContent);
      showToast(
        syncClaudeMd
          ? `已保存 ${filename} 并同步写入 CLAUDE.md`
          : `已保存 ${res.config.agentsMdPath}`,
      );
    } catch (err) {
      showToast(`保存失败: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSavingAgents(false);
    }
  };

  const handleToggleProjectSkill = async (skill: HubSkillSummary) => {
    if (!node || !config || updatingSkills) return;
    const currentlyActive = effectiveSet.has(skill.id);
    const nextEnabled = new Set(config.enabledSkills);
    const nextDisabled = new Set(config.disabledSkills);

    if (currentlyActive) {
      nextEnabled.delete(skill.id);
      if (skill.defaultEnabled) nextDisabled.add(skill.id);
    } else {
      nextDisabled.delete(skill.id);
      nextEnabled.add(skill.id);
    }

    setUpdatingSkills(true);
    try {
      const res = await api.updateProjectSkills({
        nodeId: node.id,
        cwd: cwd || '~',
        enabledSkills: Array.from(nextEnabled),
        disabledSkills: Array.from(nextDisabled),
      });
      setConfig(res.config);
      showToast(currentlyActive ? `已为当前项目停用 ${skill.name}` : `已为当前项目启用 ${skill.name}`);
    } catch (err) {
      showToast(`更新失败: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setUpdatingSkills(false);
    }
  };

  const handleSyncProjectSkillsNow = async () => {
    if (!node || !config || syncingSkills) return;
    setSyncingSkills(true);
    try {
      const res = await api.updateProjectSkills({
        nodeId: node.id,
        cwd: cwd || '~',
        enabledSkills: config.enabledSkills,
        disabledSkills: config.disabledSkills,
        syncNow: true,
      });
      setConfig(res.config);
      showToast(`已将 ${res.config.effectiveSkills.length} 个已启用 Skill 同步至 ${node.name}`);
    } catch (err) {
      showToast(`同步失败: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSyncingSkills(false);
    }
  };

  return (
    <AnimatePresence>
      {open && node && (
        <motion.div
          key="project-cfg-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.13, ease: [0.2, 0.9, 0.2, 1] }}
          {...backdropClose}
          className="ovis-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6"
        >
          <motion.div
            key="project-cfg-panel"
            role="dialog"
            aria-modal="true"
            aria-label="项目规则与 Skills"
            initial={{ opacity: 0, scale: 0.97, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.98, y: 6 }}
            transition={{ duration: 0.14, ease: [0.2, 0.9, 0.2, 1] }}
            onClick={(e) => e.stopPropagation()}
            className="ovis-modal-surface flex h-[min(84vh,740px)] w-full max-w-3xl flex-col overflow-hidden rounded-2xl"
          >
            {/* Header */}
            <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-white/[0.07] px-4 py-3 sm:px-5">
              <div className="flex min-w-0 flex-wrap items-center gap-2.5">
                <div className="flex min-w-0 items-center gap-2">
                  <BookOpen className="h-4 w-4 shrink-0 text-sky-400" />
                  <span className="truncate text-[14px] font-semibold tracking-tight text-zinc-100">
                    项目配置
                  </span>
                </div>

                <div className="ovis-tonal-well inline-flex items-center gap-1 rounded-xl p-1">
                  <button
                    type="button"
                    onClick={() => setActiveTab('agents')}
                    className={`inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11.5px] transition-colors cursor-pointer ${
                      activeTab === 'agents'
                        ? 'ovis-active-chip font-medium'
                        : 'text-zinc-400 hover:text-zinc-100'
                    }`}
                  >
                    <FileText className="h-3 w-3" />
                    <span>{config?.agentsMdFile || 'AGENTS.md'}</span>
                    {isDirty && <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />}
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('skills')}
                    className={`inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11.5px] transition-colors cursor-pointer ${
                      activeTab === 'skills'
                        ? 'ovis-active-chip font-medium'
                        : 'text-zinc-400 hover:text-zinc-100'
                    }`}
                  >
                    <Sparkles className="h-3 w-3" />
                    <span>可用 Skills</span>
                    <span className="font-mono-code text-[11px] opacity-75 tabular-nums">
                      {effectiveSet.size}/{skills.length}
                    </span>
                  </button>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenSkillLibrary();
                  }}
                  className="ovis-pill-surface inline-flex h-7 shrink-0 whitespace-nowrap items-center gap-1 rounded-lg px-2.5 text-[11.5px] text-zinc-300 transition-colors hover:text-zinc-100 cursor-pointer"
                >
                  <Sparkles className="h-3 w-3 text-sky-400" />
                  <span>管理 Skill 库</span>
                </button>
                <button
                  type="button"
                  aria-label="关闭项目配置"
                  onClick={onClose}
                  className="ovis-pill-surface flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-zinc-400 transition-colors hover:text-zinc-100 cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* Project Location Strip */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] px-4 py-2 text-[11.5px] sm:px-5">
              <div className="flex min-w-0 items-center gap-1.5 text-zinc-400">
                <FolderOpen className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                <span className="shrink-0 font-medium text-zinc-200">{node.name}</span>
                <span className="text-zinc-600">/</span>
                <span className="font-mono-code truncate text-zinc-400">
                  {config?.resolvedCwd || cwd || '~'}
                </span>
              </div>
              <button
                type="button"
                disabled={loading}
                onClick={() => setReloadSeq((n) => n + 1)}
                className="inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded-lg px-2 py-0.5 text-[11px] text-zinc-400 transition-colors hover:bg-white/[0.06] hover:text-zinc-100 cursor-pointer"
              >
                <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin text-sky-400' : ''}`} />
                <span>刷新</span>
              </button>
            </div>

            {loadError && (
              <div className="mx-4 mt-3 flex items-center justify-between gap-2 rounded-xl bg-red-500/12 px-3.5 py-2 text-xs text-red-300 sm:mx-5">
                <span className="min-w-0 flex-1 break-words">读取项目配置失败：{loadError}</span>
                <Button size="sm" variant="secondary" onClick={() => setReloadSeq((n) => n + 1)}>
                  重试
                </Button>
              </div>
            )}

            {loading ? (
              <div className="flex flex-1 items-center justify-center gap-2 text-xs text-zinc-400">
                <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
                <span>正在读取远端项目配置...</span>
              </div>
            ) : activeTab === 'agents' ? (
              <div className="flex min-h-0 flex-1 flex-col gap-3 p-4 sm:p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
                    <span
                      className={`inline-flex items-center gap-1 rounded-lg px-2 py-0.5 font-medium ${
                        config?.agentsMdExists
                          ? 'bg-emerald-500/12 text-emerald-400'
                          : 'ovis-pill-surface text-zinc-400'
                      }`}
                    >
                      {config?.agentsMdExists ? '已存在' : '尚未创建'}
                    </span>
                    <span className="font-mono-code text-zinc-500">
                      {config?.agentsMdFile || 'AGENTS.md'}
                    </span>
                    {config?.claudeMdExists && (
                      <span className="ovis-pill-surface rounded-lg px-2 py-0.5 text-[11px] text-zinc-400">
                        CLAUDE.md {config.claudeMdSynced ? '已同步' : '已存在'}
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {!draft.trim() && (
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => setDraft(DEFAULT_AGENTS_MD_TEMPLATE)}
                      >
                        填充模板
                      </Button>
                    )}
                    <button
                      type="button"
                      onClick={() => setSyncClaudeMd((v) => !v)}
                      className={`inline-flex h-7 shrink-0 whitespace-nowrap items-center gap-1.5 rounded-lg px-2.5 text-[11.5px] transition-colors cursor-pointer ${
                        syncClaudeMd
                          ? 'ovis-active-chip font-medium'
                          : 'ovis-pill-surface text-zinc-400 hover:text-zinc-100'
                      }`}
                    >
                      <Check className={`h-3 w-3 ${syncClaudeMd ? 'opacity-100' : 'opacity-35'}`} />
                      <span>同步写入 CLAUDE.md</span>
                    </button>
                  </div>
                </div>

                <textarea
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder="在此编写该项目的 AGENTS.md 协作规范、目录说明、构建命令与约束..."
                  className="font-mono-code ovis-tonal-well min-h-0 flex-1 resize-none rounded-xl p-3.5 text-[12.5px] leading-relaxed text-zinc-100 placeholder:text-zinc-500 outline-none focus:ring-1 focus:ring-sky-400/50"
                />

                <div className="flex items-center justify-between gap-2 pt-1">
                  <span className="font-mono-code text-[11px] text-zinc-500 tabular-nums">
                    {draft.length} 字符 · {draft ? draft.split('\n').length : 0} 行
                  </span>
                  <div className="flex shrink-0 items-center gap-2">
                    <Button variant="ghost" size="sm" onClick={onClose}>
                      关闭
                    </Button>
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={savingAgents || (!isDirty && Boolean(config?.agentsMdExists) && (!syncClaudeMd || Boolean(config?.claudeMdSynced)))}
                      onClick={() => void handleSaveAgentsMd()}
                    >
                      {savingAgents ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                      <span>{savingAgents ? '保存中...' : '保存到项目'}</span>
                    </Button>
                  </div>
                </div>
              </div>
            ) : (
              <div className="flex min-h-0 flex-1 flex-col gap-3 p-4 sm:p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="relative min-w-[200px] flex-1">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
                    <Input
                      className="h-8 pl-8 text-xs"
                      value={skillFilter}
                      onChange={(e) => setSkillFilter(e.target.value)}
                      placeholder="搜索中央 Skill..."
                    />
                  </div>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={syncingSkills || effectiveSet.size === 0}
                    onClick={() => void handleSyncProjectSkillsNow()}
                  >
                    {syncingSkills ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
                    ) : (
                      <UploadCloud className="h-3.5 w-3.5" />
                    )}
                    <span>同步到此设备</span>
                  </Button>
                </div>

                {skills.length === 0 ? (
                  <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center text-xs text-zinc-500">
                    <Sparkles className="h-6 w-6 opacity-40" />
                    <div>中央 Skill 库中还没有 Skill</div>
                    <Button
                      size="sm"
                      variant="primary"
                      onClick={() => {
                        onClose();
                        onOpenSkillLibrary();
                      }}
                    >
                      前往 Skill 库添加或导入
                    </Button>
                  </div>
                ) : (
                  <div className="min-h-0 flex-1 space-y-2 overflow-y-auto pr-0.5">
                    {filteredSkills.map((sk) => {
                      const active = effectiveSet.has(sk.id);
                      return (
                        <div
                          key={sk.id}
                          className={`ovis-tonal-well flex items-center justify-between gap-3 rounded-xl px-3.5 py-2.5 transition-colors ${
                            active ? 'ring-1 ring-sky-400/35' : ''
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="truncate text-[13px] font-medium text-zinc-100">
                                {sk.name}
                              </span>
                              <span className="font-mono-code text-[11px] text-zinc-500">/{sk.id}</span>
                              {sk.defaultEnabled && (
                                <span className="ovis-pill-surface rounded-md px-1.5 py-0.5 text-[11px] text-sky-400">
                                  全局默认
                                </span>
                              )}
                              {sk.files.length > 1 && (
                                <span className="font-mono-code text-[11px] text-zinc-500 tabular-nums">
                                  {sk.files.length} 文件
                                </span>
                              )}
                            </div>
                            {sk.description && (
                              <div className="mt-0.5 truncate text-[11.5px] text-zinc-400">
                                {sk.description}
                              </div>
                            )}
                          </div>

                          <button
                            type="button"
                            disabled={updatingSkills}
                            onClick={() => void handleToggleProjectSkill(sk)}
                            className={`inline-flex h-7 shrink-0 whitespace-nowrap items-center gap-1.5 rounded-lg px-2.5 text-[11.5px] transition-colors cursor-pointer ${
                              active
                                ? 'ovis-active-chip font-medium'
                                : 'ovis-pill-surface text-zinc-400 hover:text-zinc-100'
                            }`}
                          >
                            {active ? <Check className="h-3 w-3" /> : null}
                            <span>{active ? '已启用' : '启用'}</span>
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
