import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Download,
  FileCode2,
  FolderGit2,
  Globe,
  Loader2,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  Save,
  Search,
  Server,
  Sparkles,
  Trash2,
  UploadCloud,
  XCircle,
} from 'lucide-react';
import type { HubSkillRecord, HubSkillSummary, RemoteDiscoveredSkill } from '@agenthub/shared';
import { api } from '../api';
import { useAppStore } from '../store';
import { Button, Input, Modal } from '../components/ui/primitives';

const NEW_SKILL_TEMPLATE = `---
name: my-skill
description: 简短说明该 Skill 的触发场景与核心能力
---

# Instructions

1. 明确触发条件与执行步骤
2. 给出校验标准与输出格式
`;

export function SkillsPage({ onOpenMobileMenu, embedded = false }: { onOpenMobileMenu?: () => void; embedded?: boolean }) {
  const { nodes, showToast, clearCommandsCache } = useAppStore();
  const [skills, setSkills] = useState<HubSkillSummary[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [search, setSearch] = useState('');

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<HubSkillRecord | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  // Editor state
  const [draftContent, setDraftContent] = useState('');
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [syncResults, setSyncResults] = useState<Array<{ nodeId: string; nodeName: string; ok: boolean; error?: string }>>([]);

  // Create modal
  const [createOpen, setCreateOpen] = useState(false);
  const [newId, setNewId] = useState('');
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newContent, setNewContent] = useState(NEW_SKILL_TEMPLATE);
  const [creating, setCreating] = useState(false);

  // GitHub import modal
  const [githubOpen, setGithubOpen] = useState(false);
  const [githubUrl, setGithubUrl] = useState('');
  const [importingGithub, setImportingGithub] = useState(false);

  // Node import modal
  const [nodeImportOpen, setNodeImportOpen] = useState(false);
  const [importNodeId, setImportNodeId] = useState('');
  const [nodeSkills, setNodeSkills] = useState<RemoteDiscoveredSkill[]>([]);
  const [scanningNode, setScanningNode] = useState(false);
  const [importingDir, setImportingDir] = useState<string | null>(null);

  const onlineNodes = useMemo(() => nodes.filter((n) => n.status === 'online'), [nodes]);

  const loadSkills = useCallback(async (selectAfter?: string | null) => {
    setLoadingList(true);
    try {
      const res = await api.listSkills();
      setSkills(res.skills);
      setSelectedId((cur) => {
        if (selectAfter) return selectAfter;
        if (cur && res.skills.some((s) => s.id === cur)) return cur;
        return res.skills[0]?.id || null;
      });
    } catch (err) {
      showToast(`加载 Skill 库失败: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setLoadingList(false);
    }
  }, [showToast]);

  useEffect(() => {
    void loadSkills();
  }, [loadSkills]);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      setDraftContent('');
      return;
    }
    let cancelled = false;
    setLoadingDetail(true);
    setConfirmDelete(false);
    setSyncResults([]);
    void api
      .getSkill(selectedId)
      .then((res) => {
        if (cancelled) return;
        setDetail(res.skill);
        setDraftContent(res.skill.content);
      })
      .catch((err) => {
        if (!cancelled) showToast(`读取 Skill 失败: ${err instanceof Error ? err.message : String(err)}`);
      })
      .finally(() => {
        if (!cancelled) setLoadingDetail(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedId, showToast]);

  const filteredSkills = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return skills;
    return skills.filter(
      (s) =>
        s.id.toLowerCase().includes(q) ||
        s.name.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q),
    );
  }, [skills, search]);

  const isDirty = detail !== null && draftContent !== detail.content;

  const handleSave = async () => {
    if (!detail || saving) return;
    setSaving(true);
    try {
      const res = await api.updateSkill(detail.id, { content: draftContent });
      setDetail(res.skill);
      setDraftContent(res.skill.content);
      setSkills((prev) => prev.map((s) => (s.id === res.skill.id ? res.skill : s)));
      showToast(`已保存 Skill: ${res.skill.name}`);
    } catch (err) {
      showToast(`保存失败: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const handleToggleDefault = async () => {
    if (!detail) return;
    const next = !detail.defaultEnabled;
    try {
      const res = await api.updateSkill(detail.id, { defaultEnabled: next });
      setDetail(res.skill);
      setSkills((prev) => prev.map((s) => (s.id === res.skill.id ? res.skill : s)));
      showToast(next ? `${res.skill.name} 已设为所有项目全局默认启用` : `已取消 ${res.skill.name} 的全局默认`);
    } catch (err) {
      showToast(`更新失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleDelete = async () => {
    if (!detail) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      setTimeout(() => setConfirmDelete(false), 3200);
      return;
    }
    try {
      await api.deleteSkill(detail.id);
      clearCommandsCache();
      showToast(`已删除 Skill: ${detail.id}`);
      setConfirmDelete(false);
      await loadSkills();
    } catch (err) {
      showToast(`删除失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleSyncAll = async () => {
    if (!detail || syncing) return;
    setSyncing(true);
    setSyncResults([]);
    try {
      const res = await api.syncSkillToNodes(detail.id, { force: true });
      setSyncResults(res.results);
      const okCount = res.results.filter((r) => r.ok).length;
      showToast(`已同步 ${detail.name} 至 ${okCount}/${res.results.length} 台在线设备`);
    } catch (err) {
      showToast(`同步失败: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSyncing(false);
    }
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newId.trim() || creating) return;
    setCreating(true);
    try {
      const res = await api.createSkill({
        id: newId.trim(),
        name: newName.trim() || undefined,
        description: newDesc.trim() || undefined,
        content: newContent,
      });
      setCreateOpen(false);
      setNewId('');
      setNewName('');
      setNewDesc('');
      setNewContent(NEW_SKILL_TEMPLATE);
      clearCommandsCache();
      showToast(`已创建 Skill: ${res.skill.id}`);
      await loadSkills(res.skill.id);
    } catch (err) {
      showToast(`创建失败: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setCreating(false);
    }
  };

  const handleImportGithub = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!githubUrl.trim() || importingGithub) return;
    setImportingGithub(true);
    try {
      const res = await api.importSkillsFromGitHub(githubUrl.trim());
      setGithubOpen(false);
      setGithubUrl('');
      clearCommandsCache();
      showToast(`已从 GitHub 导入 ${res.imported.length} 个 Skill`);
      await loadSkills(res.imported[0]?.id || null);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setImportingGithub(false);
    }
  };

  const scanNode = async (nid: string) => {
    if (!nid) return;
    setImportNodeId(nid);
    setScanningNode(true);
    setNodeSkills([]);
    try {
      const res = await api.discoverNodeSkills(nid);
      setNodeSkills(res.skills);
    } catch (err) {
      showToast(`扫描失败: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setScanningNode(false);
    }
  };

  const openNodeImport = () => {
    setNodeImportOpen(true);
    const first = onlineNodes[0]?.id || nodes[0]?.id || '';
    if (first) void scanNode(first);
  };

  const handlePullFromNode = async (item: RemoteDiscoveredSkill) => {
    if (!importNodeId || importingDir) return;
    setImportingDir(item.remoteDir);
    try {
      const res = await api.importSkillFromNode({
        nodeId: importNodeId,
        remoteDir: item.remoteDir,
        id: item.id,
      });
      clearCommandsCache();
      showToast(`已导入 Skill: ${res.skill.id}`);
      await loadSkills(res.skill.id);
    } catch (err) {
      showToast(`导入失败: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setImportingDir(null);
    }
  };

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* Top Bar */}
      {embedded ? (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-4 pt-4 sm:px-6">
          <div className="flex items-center gap-2 text-xs text-zinc-400">
            <Sparkles className="h-3.5 w-3.5 text-sky-400" />
            <span>中央 Skill 库</span>
            <span className="font-mono-code ovis-pill-surface rounded-lg px-2 py-0.5 text-[11px] text-zinc-400 tabular-nums">
              {skills.length}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
            <Button size="sm" variant="secondary" onClick={() => setGithubOpen(true)}>
              <FolderGit2 className="h-3.5 w-3.5 text-sky-400" />
              <span>GitHub 导入</span>
            </Button>
            <Button size="sm" variant="secondary" disabled={nodes.length === 0} onClick={openNodeImport}>
              <Download className="h-3.5 w-3.5 text-emerald-400" />
              <span>从设备导入</span>
            </Button>
            <Button size="sm" variant="primary" onClick={() => setCreateOpen(true)}>
              <Plus className="h-3.5 w-3.5" />
              <span>新建 Skill</span>
            </Button>
          </div>
        </div>
      ) : (
        <div className="ovis-header flex min-h-14 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] px-4 py-2 sm:px-6">
          <div className="flex items-center gap-2.5">
            {onOpenMobileMenu && (
              <button
                type="button"
                aria-label="打开导航菜单"
                onClick={onOpenMobileMenu}
                className="ovis-pill-surface flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-zinc-300 md:hidden cursor-pointer"
              >
                <PanelLeftOpen className="h-4 w-4" />
              </button>
            )}
            <Sparkles className="h-4 w-4 text-sky-400" />
            <h1 className="text-[15px] font-semibold tracking-tight text-zinc-100">Skill 库</h1>
            <span className="font-mono-code ovis-pill-surface rounded-lg px-2 py-0.5 text-[11px] text-zinc-400 tabular-nums">
              {skills.length}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
            <Button size="sm" variant="secondary" onClick={() => setGithubOpen(true)}>
              <FolderGit2 className="h-3.5 w-3.5 text-sky-400" />
              <span>GitHub 导入</span>
            </Button>
            <Button size="sm" variant="secondary" disabled={nodes.length === 0} onClick={openNodeImport}>
              <Download className="h-3.5 w-3.5 text-emerald-400" />
              <span>从设备导入</span>
            </Button>
            <Button size="sm" variant="primary" onClick={() => setCreateOpen(true)}>
              <Plus className="h-3.5 w-3.5" />
              <span>新建 Skill</span>
            </Button>
          </div>
        </div>
      )}

      {/* Master-Detail Workspace */}
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-hidden p-4 sm:p-6 lg:flex-row">
        {/* Left Skill List */}
        <div className="flex max-h-[36vh] shrink-0 flex-col gap-2.5 lg:max-h-none lg:w-[320px]">
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
              <Input
                className="h-8.5 pl-8 text-xs"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="筛选 Skill..."
              />
            </div>
            <button
              type="button"
              aria-label="刷新列表"
              onClick={() => void loadSkills()}
              className="ovis-pill-surface flex h-8.5 w-8.5 shrink-0 items-center justify-center rounded-xl text-zinc-400 hover:text-zinc-100 cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingList ? 'animate-spin text-sky-400' : ''}`} />
            </button>
          </div>

          <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto pr-0.5">
            {loadingList && skills.length === 0 ? (
              <div className="flex items-center justify-center gap-2 py-12 text-xs text-zinc-500">
                <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
                <span>加载中...</span>
              </div>
            ) : filteredSkills.length === 0 ? (
              <div className="ovis-tonal-well flex flex-col items-center justify-center gap-2.5 rounded-2xl px-4 py-10 text-center text-xs text-zinc-500">
                <Sparkles className="h-5 w-5 opacity-40" />
                <div>{skills.length === 0 ? '尚未添加任何中央 Skill' : '无匹配项'}</div>
                {skills.length === 0 && (
                  <Button size="sm" variant="secondary" onClick={() => setGithubOpen(true)}>
                    从 GitHub 导入
                  </Button>
                )}
              </div>
            ) : (
              filteredSkills.map((sk) => {
                const active = sk.id === selectedId;
                return (
                  <button
                    key={sk.id}
                    type="button"
                    onClick={() => setSelectedId(sk.id)}
                    className={`w-full rounded-xl px-3 py-2.5 text-left transition-colors cursor-pointer ${
                      active ? 'ovis-active-row' : 'ovis-tonal-well hover:bg-white/[0.04]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-[13px] font-medium text-zinc-100">{sk.name}</span>
                      <div className="flex shrink-0 items-center gap-1">
                        {sk.defaultEnabled && (
                          <span className="rounded-md bg-sky-400/15 px-1.5 py-0.5 text-[11px] font-medium text-sky-400">
                            全局
                          </span>
                        )}
                        <span className="font-mono-code text-[11px] text-zinc-500 tabular-nums">
                          {sk.files.length}f
                        </span>
                      </div>
                    </div>
                    <div className="font-mono-code mt-0.5 truncate text-[11px] text-zinc-500">
                      /{sk.id} · {sk.source === 'github' ? 'GitHub' : sk.source === 'node' ? '设备导入' : '手动'}
                    </div>
                    {sk.description && (
                      <div className="mt-1 line-clamp-2 text-[11.5px] leading-snug text-zinc-400">
                        {sk.description}
                      </div>
                    )}
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Right Detail & Editor */}
        <div className="ovis-tonal-card flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl p-4 sm:p-5">
          {!selectedId || (!detail && !loadingDetail) ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center text-xs text-zinc-500">
              <FileCode2 className="h-7 w-7 opacity-35" />
              <div>选择左侧 Skill 查看或编辑 SKILL.md</div>
            </div>
          ) : loadingDetail || !detail ? (
            <div className="flex flex-1 items-center justify-center gap-2 text-xs text-zinc-400">
              <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
              <span>加载 SKILL.md...</span>
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col gap-3">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-white/[0.06] pb-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="truncate text-[15px] font-semibold text-zinc-100">{detail.name}</h2>
                    <span className="font-mono-code ovis-pill-surface rounded-lg px-2 py-0.5 text-[11px] text-zinc-400">
                      /{detail.id}
                    </span>
                    {isDirty && (
                      <span className="rounded-md bg-amber-400/15 px-1.5 py-0.5 text-[11px] font-medium text-amber-300">
                        未保存
                      </span>
                    )}
                  </div>
                  {detail.sourceRef && (
                    <div className="font-mono-code mt-1 truncate text-[11px] text-zinc-500">
                      来源：{detail.sourceRef}
                    </div>
                  )}
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleToggleDefault()}
                    className={`inline-flex h-8 shrink-0 whitespace-nowrap items-center gap-1.5 rounded-xl px-2.5 text-xs transition-colors cursor-pointer ${
                      detail.defaultEnabled
                        ? 'ovis-active-chip font-medium'
                        : 'ovis-pill-surface text-zinc-400 hover:text-zinc-100'
                    }`}
                  >
                    <Globe className="h-3.5 w-3.5" />
                    <span>{detail.defaultEnabled ? '全局默认：开' : '全局默认：关'}</span>
                  </button>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={syncing || onlineNodes.length === 0}
                    onClick={() => void handleSyncAll()}
                  >
                    {syncing ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
                    ) : (
                      <UploadCloud className="h-3.5 w-3.5" />
                    )}
                    <span>同步全部设备</span>
                  </Button>
                  <Button size="sm" variant="primary" disabled={saving || !isDirty} onClick={() => void handleSave()}>
                    {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                    <span>保存</span>
                  </Button>
                  <Button size="sm" variant={confirmDelete ? 'danger' : 'ghost'} onClick={() => void handleDelete()}>
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>{confirmDelete ? '确认删除' : '删除'}</span>
                  </Button>
                </div>
              </div>

              {/* Files & Sync Feedback Strip */}
              <div className="flex flex-wrap items-center gap-1.5">
                {detail.files.slice(0, 12).map((f) => (
                  <span
                    key={f}
                    className="font-mono-code ovis-pill-surface rounded-md px-2 py-0.5 text-[11px] text-zinc-400"
                  >
                    {f}
                  </span>
                ))}
                {detail.files.length > 12 && (
                  <span className="font-mono-code text-[11px] text-zinc-500">
                    +{detail.files.length - 12} 个文件
                  </span>
                )}
              </div>

              {syncResults.length > 0 && (
                <div className="ovis-tonal-well flex flex-wrap items-center gap-2 rounded-xl px-3 py-2 text-[11.5px]">
                  {syncResults.map((r) => (
                    <span
                      key={r.nodeId}
                      title={r.error || '同步成功'}
                      className={`inline-flex items-center gap-1 ${
                        r.ok ? 'text-emerald-400' : 'text-red-400'
                      }`}
                    >
                      {r.ok ? <CheckCircle2 className="h-3 w-3" /> : <XCircle className="h-3 w-3" />}
                      <span>{r.nodeName}</span>
                    </span>
                  ))}
                </div>
              )}

              <textarea
                value={draftContent}
                onChange={(e) => setDraftContent(e.target.value)}
                className="font-mono-code ovis-tonal-well min-h-0 flex-1 resize-none rounded-xl p-3.5 text-[12.5px] leading-relaxed text-zinc-100 outline-none focus:ring-1 focus:ring-sky-400/50"
              />
            </div>
          )}
        </div>
      </div>

      {/* Create Manual Skill Modal */}
      <Modal open={createOpen} onClose={() => setCreateOpen(false)} title="新建中央 Skill" maxWidth="max-w-2xl">
        <form onSubmit={handleCreateSubmit} className="space-y-3.5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <label className="text-xs font-medium text-zinc-300">Skill ID (slug)</label>
              <Input
                className="font-mono-code"
                required
                value={newId}
                onChange={(e) => setNewId(e.target.value)}
                placeholder="例如 oil-ui / code-review"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-zinc-300">显示名称</label>
              <Input
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="选填，默认同 ID"
              />
            </div>
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-zinc-300">简介</label>
            <Input
              value={newDesc}
              onChange={(e) => setNewDesc(e.target.value)}
              placeholder="简短描述触发条件与用途"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-zinc-300">SKILL.md 内容</label>
            <textarea
              rows={10}
              value={newContent}
              onChange={(e) => setNewContent(e.target.value)}
              className="font-mono-code ovis-tonal-well w-full resize-y rounded-xl p-3 text-xs leading-relaxed text-zinc-100 outline-none focus:ring-1 focus:ring-sky-400/50"
            />
          </div>
          <div className="flex justify-end gap-2 border-t border-white/[0.06] pt-3">
            <Button type="button" variant="ghost" onClick={() => setCreateOpen(false)}>
              取消
            </Button>
            <Button type="submit" variant="primary" disabled={creating || !newId.trim()}>
              {creating && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>创建 Skill</span>
            </Button>
          </div>
        </form>
      </Modal>

      {/* Import from GitHub Modal */}
      <Modal open={githubOpen} onClose={() => setGithubOpen(false)} title="从 GitHub 仓库导入 Skill" maxWidth="max-w-lg">
        <form onSubmit={handleImportGithub} className="space-y-4">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-zinc-300">GitHub 仓库或子目录链接</label>
            <Input
              className="font-mono-code"
              required
              value={githubUrl}
              onChange={(e) => setGithubUrl(e.target.value)}
              placeholder="https://github.com/owner/repo"
            />
          </div>
          <div className="flex justify-end gap-2 border-t border-white/[0.06] pt-3">
            <Button type="button" variant="ghost" onClick={() => setGithubOpen(false)}>
              取消
            </Button>
            <Button type="submit" variant="primary" disabled={importingGithub || !githubUrl.trim()}>
              {importingGithub ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FolderGit2 className="h-3.5 w-3.5" />}
              <span>{importingGithub ? '拉取中...' : '开始导入'}</span>
            </Button>
          </div>
        </form>
      </Modal>

      {/* Import from Online Node Modal */}
      <Modal open={nodeImportOpen} onClose={() => setNodeImportOpen(false)} title="从设备导入已有 Skill" maxWidth="max-w-2xl">
        <div className="space-y-3.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {nodes.map((n) => (
              <button
                key={n.id}
                type="button"
                onClick={() => void scanNode(n.id)}
                className={`inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs transition-colors cursor-pointer ${
                  importNodeId === n.id
                    ? 'ovis-active-chip font-medium'
                    : 'ovis-pill-surface text-zinc-400 hover:text-zinc-100'
                }`}
              >
                <Server className="h-3 w-3" />
                <span>{n.name}</span>
              </button>
            ))}
          </div>

          {scanningNode ? (
            <div className="flex items-center justify-center gap-2 py-10 text-xs text-zinc-400">
              <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
              <span>正在扫描设备已安装的 Skill...</span>
            </div>
          ) : nodeSkills.length === 0 ? (
            <div className="ovis-tonal-well rounded-xl py-10 text-center text-xs text-zinc-500">
              该设备上未发现已安装的 Skill 目录
            </div>
          ) : (
            <div className="max-h-72 space-y-1.5 overflow-y-auto pr-0.5">
              {nodeSkills.map((item) => {
                const existsInHub = skills.some((s) => s.id === item.id.toLowerCase());
                const busy = importingDir === item.remoteDir;
                return (
                  <div
                    key={item.remoteDir}
                    className="ovis-tonal-well flex items-center justify-between gap-3 rounded-xl px-3 py-2.5"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-xs font-medium text-zinc-100">{item.id}</span>
                        <span className="font-mono-code text-[11px] text-zinc-500">{item.sourceLabel}</span>
                      </div>
                      {item.description && (
                        <div className="mt-0.5 truncate text-[11.5px] text-zinc-400">{item.description}</div>
                      )}
                    </div>
                    <Button
                      size="sm"
                      variant={existsInHub ? 'secondary' : 'primary'}
                      disabled={Boolean(importingDir)}
                      onClick={() => void handlePullFromNode(item)}
                    >
                      {busy ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : existsInHub ? (
                        <Check className="h-3 w-3 text-emerald-400" />
                      ) : (
                        <Download className="h-3 w-3" />
                      )}
                      <span>{existsInHub ? '覆盖更新' : '导入'}</span>
                    </Button>
                  </div>
                );
              })}
            </div>
          )}

          <div className="flex justify-end border-t border-white/[0.06] pt-3">
            <Button variant="secondary" onClick={() => setNodeImportOpen(false)}>
              关闭
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
