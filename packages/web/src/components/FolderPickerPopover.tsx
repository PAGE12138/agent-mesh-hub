import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowUp, BookmarkPlus, Check, ChevronDown, Folder, Loader2 } from 'lucide-react';
import type { AgentType, NodeRecord, RemoteDirEntry, WorkspaceRecord } from '@agenthub/shared';
import { api } from '../api';
import { useAppStore } from '../store';
import { Button, Input, useEscapeKey } from './ui/primitives';

export function FolderPickerPopover({
  nodes,
  workspaces,
  nodeId,
  agent,
  cwd,
  workspaceId,
  onApplyDir,
  onSelectWorkspace,
}: {
  nodes: NodeRecord[];
  workspaces: WorkspaceRecord[];
  nodeId: string;
  agent: AgentType;
  cwd: string;
  workspaceId: string | null;
  onApplyDir: (nextCwd: string) => void;
  onSelectWorkspace: (ws: WorkspaceRecord) => void;
}) {
  const { upsertWorkspaceLocal, showToast } = useAppStore();
  const [open, setOpen] = useState(false);
  const [browsePath, setBrowsePath] = useState(cwd || '~');
  const [parentPath, setParentPath] = useState('/');
  const [entries, setEntries] = useState<RemoteDirEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  useEscapeKey(open, () => setOpen(false));

  const currentNode = nodes.find((n) => n.id === nodeId);
  const activeWs = workspaces.find((w) => w.id === workspaceId);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const loadDir = async (targetPath: string) => {
    if (!nodeId) return;
    setLoading(true);
    try {
      const res = await api.listRemoteDir(nodeId, targetPath);
      setBrowsePath(res.current);
      setParentPath(res.parent);
      setEntries(res.entries);
    } catch {
      setEntries([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open || !nodeId) return;
    const raf = requestAnimationFrame(() => {
      void loadDir(cwd || '~');
    });
    return () => cancelAnimationFrame(raf);
  }, [open, nodeId, cwd]);

  const handlePinAsWorkspace = async () => {
    if (!nodeId) return;
    try {
      const { workspace } = await api.createWorkspace({
        nodeId,
        path: browsePath,
        defaultAgent: agent,
      });
      upsertWorkspaceLocal(workspace);
      onSelectWorkspace(workspace);
      showToast(`已固定为工作区：${workspace.name}`);
      setOpen(false);
    } catch (err) {
      showToast(`保存工作区失败: ${(err as Error).message}`);
    }
  };

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title={`${currentNode?.name || ''} · ${cwd}`}
        className="ovis-pill-surface inline-flex h-8 items-center gap-1.5 rounded-xl px-2.5 text-xs text-zinc-300 cursor-pointer"
      >
        <Folder className="h-3.5 w-3.5 text-sky-400/80" />
        <span className="max-w-[180px] truncate font-medium">
          {activeWs ? activeWs.name : cwd === '~' ? '~' : cwd.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || cwd}
        </span>
        <ChevronDown className={`h-3 w-3 text-zinc-500 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: -4, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -3, scale: 0.98 }}
            transition={{ duration: 0.12, ease: [0.2, 0.9, 0.2, 1] }}
            style={{ transformOrigin: 'top left' }}
            className="ovis-pop-panel absolute left-0 top-full z-40 mt-2 w-96 max-w-[calc(100vw-2rem)] overflow-hidden rounded-2xl p-3 space-y-3"
          >
            {/* Saved Workspaces across ALL servers */}
            {workspaces.length > 0 && (
              <div>
                <div className="mb-1.5 text-[11px] font-medium text-zinc-500">已保存工作区</div>
                <div className="max-h-28 space-y-1 overflow-y-auto">
                  {workspaces.map((ws) => {
                    const wsNode = nodes.find((n) => n.id === ws.nodeId);
                    const isSel = ws.id === workspaceId && ws.path === cwd;
                    return (
                      <button
                        key={ws.id}
                        type="button"
                        onClick={() => {
                          onSelectWorkspace(ws);
                          setOpen(false);
                        }}
                        className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors cursor-pointer ${
                          isSel ? 'bg-sky-400/15 text-sky-200' : 'text-zinc-300 hover:bg-white/[0.06]'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 font-medium">
                            <Folder className="h-3 w-3 text-sky-400" />
                            <span className="truncate">{ws.name}</span>
                            {wsNode?.name && (
                              <span className="text-[11px] text-zinc-500">{wsNode.name}</span>
                            )}
                          </div>
                          <div className="font-mono-code truncate text-[11px] text-zinc-500">{ws.path}</div>
                        </div>
                        {isSel && <Check className="h-3.5 w-3.5 shrink-0 text-sky-400" />}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Live SSH Directory Browser on CURRENT Agent's Server */}
            <div className="space-y-2 border-t border-white/[0.07] pt-2.5">
              <div className="flex items-center justify-between text-[11px] text-zinc-400">
                <span>{currentNode?.name || nodeId}</span>
                {loading && <Loader2 className="h-3 w-3 animate-spin" />}
              </div>

              <div className="flex items-center gap-1.5">
                <Input
                  className="font-mono-code h-8 text-xs"
                  value={browsePath}
                  onChange={(e) => setBrowsePath(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void loadDir(browsePath);
                    }
                  }}
                />
                <Button size="sm" variant="secondary" type="button" onClick={() => void loadDir(browsePath)}>
                  打开
                </Button>
              </div>

              <div className="max-h-40 space-y-0.5 overflow-y-auto rounded-xl border border-white/[0.07] bg-black/35 p-1">
                <button
                  type="button"
                  onClick={() => void loadDir(parentPath)}
                  className="flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-xs text-zinc-400 hover:bg-white/[0.06] cursor-pointer"
                >
                  <ArrowUp className="h-3 w-3" />
                  <span className="font-mono-code">..</span>
                </button>
                {entries.map((ent) => (
                  <button
                    key={ent.path}
                    type="button"
                    onClick={() => void loadDir(ent.path)}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-xs text-zinc-200 hover:bg-white/[0.07] cursor-pointer"
                  >
                    <Folder className="h-3 w-3 text-zinc-400" />
                    <span className="font-mono-code truncate">{ent.name}</span>
                  </button>
                ))}
              </div>

              <div className="flex items-center justify-between pt-1">
                <Button size="sm" variant="ghost" type="button" onClick={() => void handlePinAsWorkspace()}>
                  <BookmarkPlus className="h-3.5 w-3.5" /> 固定为工作区
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  type="button"
                  onClick={() => {
                    onApplyDir(browsePath);
                    setOpen(false);
                  }}
                >
                  使用此目录
                </Button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
