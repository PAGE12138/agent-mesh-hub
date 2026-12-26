import { isComposing } from '../lib/keyboard';
import { useEffect, useState } from 'react';
import { ArrowUp, Folder, FolderPlus, GraduationCap, Loader2, Server } from 'lucide-react';
import type { AgentType, RemoteDirEntry } from '@agenthub/shared';
import { api } from '../api';
import { useAppStore } from '../store';
import { Button, Input, Modal } from './ui/primitives';

export function WorkspaceModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { nodes, upsertWorkspaceLocal, createNewChat, showToast } = useAppStore();
  const [nodeId, setNodeId] = useState('');
  const [defaultAgent, setDefaultAgent] = useState<AgentType>('agy');
  const [learningMode, setLearningMode] = useState(false);
  const [name, setName] = useState('');
  const [studyPath, setStudyPath] = useState('');
  const [currentPath, setCurrentPath] = useState('~');
  const [parentPath, setParentPath] = useState('/');
  const [entries, setEntries] = useState<RemoteDirEntry[]>([]);
  const [loadingDir, setLoadingDir] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const selectedNode = nodes.find((n) => n.id === nodeId) || nodes[0];

  const browse = async (targetNodeId: string, targetPath: string) => {
    if (!targetNodeId) return;
    setLoadingDir(true);
    setErr(null);
    try {
      const res = await api.listRemoteDir(targetNodeId, targetPath);
      setCurrentPath(res.current);
      setParentPath(res.parent);
      setEntries(res.entries);
    } catch (e) {
      setErr((e as Error).message);
      setEntries([]);
    } finally {
      setLoadingDir(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    const initNode = nodes[0];
    if (initNode) {
      setNodeId(initNode.id);
      setDefaultAgent((initNode.agents[0] as AgentType) || 'agy');
      setLearningMode(false);
      setName('');
      void browse(initNode.id, '~');
    }
  }, [open]);

  const handleSelectNode = (nid: string) => {
    const n = nodes.find((x) => x.id === nid);
    setNodeId(nid);
    if (n) setDefaultAgent((n.agents[0] as AgentType) || 'agy');
    void browse(nid, '~');
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedNode) return;
    setSaving(true);
    try {
      const { workspace } = await api.createWorkspace({
        name: name.trim() || undefined,
        nodeId: selectedNode.id,
        path: currentPath.trim() || '~',
        defaultAgent,
        learning: learningMode,
      });
      upsertWorkspaceLocal(workspace);
      await createNewChat({ workspaceId: workspace.id });
      showToast(`已添加工作区 ${workspace.name} (${selectedNode.name})`);
      onClose();
    } catch (error) {
      setErr((error as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="添加工作区"
      maxWidth="max-w-xl"
    >
      <form className="mb-4 flex flex-wrap items-center gap-2" onSubmit={async e => {
        e.preventDefault();
        if (saving || !studyPath.trim()) return;
        setSaving(true);
        try {
          const { workspace } = await api.openLocalStudy(studyPath.trim());
          upsertWorkspaceLocal(workspace);
          await createNewChat({ workspaceId: workspace.id });
          onClose();
        } catch (error) { setErr((error as Error).message); }
        finally { setSaving(false); }
      }}>
        <Input aria-label="Hub 本地学习目录" placeholder="Hub 本地学习目录" className="min-w-40 flex-1"
          value={studyPath} onChange={e => setStudyPath(e.target.value)} />
        <Button type="submit" variant="secondary" className="shrink-0 whitespace-nowrap" disabled={saving || !studyPath.trim()}>
          <GraduationCap className="h-4 w-4" /> 打开本地学习工作区
        </Button>
      </form>
      <form onSubmit={handleCreate} className="space-y-4">
        {selectedNode && <>
        {/* Step 1: Pick any server */}
        <div className="space-y-1.5">
          <label className="text-xs font-medium text-zinc-300">选择所在服务器</label>
          <div className="flex flex-wrap gap-1.5">
            {nodes.map((n) => (
              <button
                key={n.id}
                type="button"
                onClick={() => handleSelectNode(n.id)}
                className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs transition-all cursor-pointer ${
                  selectedNode?.id === n.id
                    ? 'border-sky-400/45 bg-sky-400/15 text-sky-200'
                    : 'border-white/[0.08] bg-white/[0.03] text-zinc-300 hover:border-white/[0.16]'
                }`}
              >
                <Server className="h-3.5 w-3.5" />
                <span>{n.name}</span>
              </button>
            ))}
          </div>
        </div>

        {/* Default agent on that server */}
        {selectedNode && (
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-zinc-300">工作区默认 Agent</label>
            <div className="flex flex-wrap gap-1.5">
              {(selectedNode.agents.length ? selectedNode.agents : ['agy']).map((ag) => (
                <button
                  key={ag}
                  type="button"
                  onClick={() => setDefaultAgent(ag as AgentType)}
                  className={`font-mono-code rounded-lg border px-2.5 py-1 text-xs transition-colors cursor-pointer ${
                    defaultAgent === ag
                      ? 'border-sky-400/40 bg-sky-400/15 text-sky-200'
                      : 'border-white/[0.08] bg-white/[0.02] text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {ag}
                </button>
              ))}
            </div>
          </div>
        )}

        <button type="button" onClick={() => setLearningMode(value => !value)}
          aria-pressed={learningMode}
          className={`flex w-full items-center gap-2 rounded-xl border px-3 py-2 text-left text-xs transition-colors cursor-pointer ${learningMode
            ? 'border-sky-400/40 bg-sky-400/12 text-sky-200'
            : 'border-white/[0.08] bg-white/[0.02] text-zinc-400 hover:text-zinc-200'}`}>
          <GraduationCap className="h-4 w-4 shrink-0" />
          <span className="font-medium">学习模式</span>
          <span className="ml-auto text-[11px]">{learningMode ? '已启用' : '关闭'}</span>
        </button>

        {/* Step 2: Live Remote Directory Browser */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <label className="text-xs font-medium text-zinc-300">
              浏览 {selectedNode?.name || '远端'} 目录（可直接输入或点击进入）
            </label>
            {loadingDir && <Loader2 className="h-3.5 w-3.5 animate-spin text-zinc-400" />}
          </div>
          <div className="flex items-center gap-1.5">
            <Input
              className="font-mono-code flex-1"
              value={currentPath}
              onChange={(e) => setCurrentPath(e.target.value)}
              onKeyDown={(e) => {
                if (isComposing(e.nativeEvent)) return;
                if (e.key === 'Enter') {
                  e.preventDefault();
                  if (selectedNode) void browse(selectedNode.id, currentPath);
                }
              }}
            />
            <Button
              type="button"
              variant="secondary"
              onClick={() => selectedNode && void browse(selectedNode.id, currentPath)}
            >
              跳转
            </Button>
          </div>

          <div className="max-h-48 overflow-y-auto rounded-xl border border-white/[0.08] bg-black/35 p-1.5 space-y-0.5">
            <button
              type="button"
              onClick={() => selectedNode && void browse(selectedNode.id, parentPath)}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-100 cursor-pointer"
            >
              <ArrowUp className="h-3.5 w-3.5" />
              <span className="font-mono-code">..（返回上级）</span>
            </button>
            {entries.map((ent) => (
              <button
                key={ent.path}
                type="button"
                onClick={() => selectedNode && void browse(selectedNode.id, ent.path)}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-zinc-200 hover:bg-white/[0.07] cursor-pointer"
              >
                <Folder className="h-3.5 w-3.5 text-sky-400/80" />
                <span className="font-mono-code truncate">{ent.name}</span>
              </button>
            ))}
            {!loadingDir && entries.length === 0 && (
              <div className="px-3 py-4 text-center text-[11px] text-zinc-500">当前目录下无子文件夹</div>
            )}
          </div>
        </div>

        {/* Optional friendly workspace name */}
        <div className="space-y-1.5">
          <label className="text-xs font-medium text-zinc-300">
            工作区名称 <span className="font-normal text-zinc-500">（留空自动使用目录名）</span>
          </label>
          <Input
            placeholder={currentPath.replace(/\/+$/, '').split('/').pop() || '我的项目'}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>

        </>}
        {err && (
          <div className="rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-xs text-red-300">
            {err}
          </div>
        )}

        <div className="flex justify-end gap-2 border-t border-white/[0.07] pt-3">
          <Button type="button" variant="ghost" onClick={onClose}>
            取消
          </Button>
          {selectedNode && <Button type="submit" variant="primary" disabled={saving}>
            <FolderPlus className="h-3.5 w-3.5" /> 添加并进入工作区
          </Button>}
        </div>
      </form>
    </Modal>
  );
}
