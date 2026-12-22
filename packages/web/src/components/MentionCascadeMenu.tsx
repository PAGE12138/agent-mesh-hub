import { useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { ChevronRight, Cpu, Loader2, RefreshCw, Search, Server, Sparkles } from 'lucide-react';
import type { AgentType, NodeRecord } from '@agenthub/shared';
import { useAppStore } from '../store';
import { AgentIcon } from './AgentIcon';
import { useEscapeKey } from './ui/primitives';

export interface MentionSelection {
  nodeId: string;
  nodeName: string;
  agent: AgentType;
  model?: string;
  token: string;
}

export function MentionCascadeMenu({
  nodes,
  query,
  onSelect,
  onClose,
}: {
  nodes: NodeRecord[];
  query: string;
  onSelect: (sel: MentionSelection) => void;
  onClose: () => void;
}) {
  const { modelsCache, loadNodeModels } = useAppStore();
  const cleanQuery = query.trim().toLowerCase();

  const visibleNodes = useMemo(() => {
    if (!cleanQuery) return nodes;
    const basePart = cleanQuery.split(/[\/#]/)[0] || '';
    if (!basePart) return nodes;
    const matched = nodes.filter(
      (n) =>
        n.id.toLowerCase().includes(basePart) ||
        n.name.toLowerCase().includes(basePart) ||
        n.host.toLowerCase().includes(basePart) ||
        n.agents.some((a) => a.toLowerCase().includes(basePart)),
    );
    return matched.length > 0 ? matched : nodes;
  }, [nodes, cleanQuery]);

  const [activeNodeId, setActiveNodeId] = useState<string>(visibleNodes[0]?.id || '');
  const activeNode = visibleNodes.find((n) => n.id === activeNodeId) || visibleNodes[0] || null;

  const nodeAgents = useMemo<AgentType[]>(
    () => ((activeNode?.agents.length ? activeNode.agents : ['agy']) as AgentType[]),
    [activeNode],
  );
  const [activeAgent, setActiveAgent] = useState<AgentType>(nodeAgents[0] || 'agy');
  const resolvedAgent = nodeAgents.includes(activeAgent) ? activeAgent : nodeAgents[0] || 'agy';

  const [modelSearch, setModelSearch] = useState('');
  const menuRef = useRef<HTMLDivElement | null>(null);

  const cacheKey = activeNode ? `${activeNode.id}:${resolvedAgent}` : '';
  const entry = cacheKey ? modelsCache[cacheKey] : undefined;
  const models = entry?.models || [];
  const loadingModels = Boolean(entry?.loading);

  useEscapeKey(true, onClose);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [onClose]);

  useEffect(() => {
    if (visibleNodes.length > 0 && !visibleNodes.some((n) => n.id === activeNodeId)) {
      setActiveNodeId(visibleNodes[0].id);
    }
  }, [visibleNodes, activeNodeId]);

  useEffect(() => {
    if (!activeNode) return;
    void loadNodeModels(activeNode.id, resolvedAgent, false);
  }, [activeNode?.id, resolvedAgent, loadNodeModels]);

  const queryModelFilter = cleanQuery.includes('#') ? cleanQuery.split('#').slice(1).join('#') : '';
  const effectiveFilter = (modelSearch || queryModelFilter).trim().toLowerCase();
  const filteredModels = effectiveFilter
    ? models.filter(
        (m) => m.label.toLowerCase().includes(effectiveFilter) || m.id.toLowerCase().includes(effectiveFilter),
      )
    : models;

  const choose = (node: NodeRecord, agent: AgentType, model?: string) => {
    const token = model ? `@${node.id}/${agent}#${model}` : `@${node.id}/${agent}`;
    onSelect({
      nodeId: node.id,
      nodeName: node.name,
      agent,
      ...(model ? { model } : {}),
      token,
    });
  };

  if (nodes.length === 0) return null;

  return (
    <motion.div
      ref={menuRef}
      initial={{ opacity: 0, y: 4, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: 3, scale: 0.98 }}
      transition={{ duration: 0.12, ease: [0.2, 0.9, 0.2, 1] }}
      style={{ transformOrigin: 'bottom left' }}
      className="ovis-pop-panel absolute bottom-full left-0 z-40 mb-2 w-full max-w-[720px] overflow-hidden rounded-2xl select-none"
    >
      {/* Header breadcrumb */}
      <div className="flex items-center justify-between gap-2 border-b border-white/[0.06] bg-white/[0.02] px-3.5 py-2 text-[11px] text-zinc-400">
        <div className="flex items-center gap-1.5 truncate">
          <span className="font-medium text-zinc-200">@ 跨机派发</span>
          <span className="text-zinc-600">·</span>
          <span className="truncate font-mono-code text-sky-300">
            {activeNode ? `@${activeNode.id}/${resolvedAgent}` : '选择目标'}
          </span>
        </div>
      </div>

      {/* Responsive 3-Column Cascade: scrollable stack on narrow screens, fixed columns on sm+ */}
      <div className="grid max-h-[60vh] grid-cols-1 divide-y divide-white/[0.06] overflow-y-auto sm:h-[292px] sm:grid-cols-12 sm:divide-x sm:divide-y-0 sm:overflow-hidden">
        {/* Level 1: Device / Server (click to select — zero accidental hover jump) */}
        <div className="max-h-36 overflow-y-auto p-1.5 sm:col-span-4 sm:h-full sm:max-h-none">
          <div className="flex items-center gap-1.5 px-2 py-1 text-[11px] font-medium uppercase tracking-wider text-zinc-500">
            <Server className="h-3 w-3" /> 1. 设备 ({visibleNodes.length})
          </div>
          <div className="space-y-0.5">
            {visibleNodes.map((n) => {
              const isAct = activeNode?.id === n.id;
              return (
                <button
                  key={n.id}
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    setActiveNodeId(n.id);
                    setModelSearch('');
                  }}
                  onDoubleClick={() => choose(n, (n.agents[0] as AgentType) || 'agy')}
                  className={`flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-xs transition-colors cursor-pointer ${
                    isAct ? 'bg-white/[0.09] text-zinc-100' : 'text-zinc-300 hover:bg-white/[0.04]'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                          n.status === 'online' ? 'bg-emerald-400' : 'bg-zinc-600'
                        }`}
                      />
                      <span className="truncate font-medium">{n.name}</span>
                    </div>
                    <div className="font-mono-code mt-0.5 truncate text-[11px] text-zinc-500">
                      {n.host} {n.memAvailMb != null ? `· ${n.memAvailMb}M` : ''}
                    </div>
                  </div>
                  <ChevronRight className={`h-3.5 w-3.5 shrink-0 ${isAct ? 'text-sky-300' : 'text-zinc-600'}`} />
                </button>
              );
            })}
          </div>
        </div>

        {/* Level 2: Agent on Selected Device (click to select — zero accidental hover jump) */}
        <div className="max-h-32 overflow-y-auto p-1.5 sm:col-span-3 sm:h-full sm:max-h-none">
          <div className="flex items-center gap-1.5 px-2 py-1 text-[11px] font-medium uppercase tracking-wider text-zinc-500">
            <Sparkles className="h-3 w-3" /> 2. 智能体 ({nodeAgents.length})
          </div>
          <div className="space-y-0.5">
            {nodeAgents.map((ag) => {
              const isAct = resolvedAgent === ag;
              return (
                <button
                  key={ag}
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    setActiveAgent(ag);
                    setModelSearch('');
                  }}
                  onDoubleClick={() => {
                    if (activeNode) choose(activeNode, ag);
                  }}
                  className={`flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-xs transition-colors cursor-pointer ${
                    isAct ? 'bg-sky-400/15 text-sky-200' : 'text-zinc-300 hover:bg-white/[0.04]'
                  }`}
                >
                  <span className="inline-flex items-center gap-1.5 font-mono-code font-medium">
                    <AgentIcon agent={ag} className="h-3.5 w-3.5" />
                    {ag}
                  </span>
                  <ChevronRight className={`h-3.5 w-3.5 shrink-0 ${isAct ? 'text-sky-300' : 'text-zinc-600'}`} />
                </button>
              );
            })}
          </div>
        </div>

        {/* Level 3: Models of Selected Agent on Selected Device */}
        <div className="flex max-h-56 flex-col overflow-hidden p-1.5 sm:col-span-5 sm:h-full sm:max-h-none">
          <div className="flex shrink-0 items-center justify-between gap-2 px-2 py-1 text-[11px] font-medium uppercase tracking-wider text-zinc-500">
            <span className="inline-flex items-center gap-1.5">
              <Cpu className="h-3 w-3" /> 3. 模型 {loadingModels && models.length === 0 ? '' : `(${models.length})`}
            </span>
            {activeNode && (
              <button
                type="button"
                disabled={loadingModels}
                onMouseDown={(e) => {
                  e.preventDefault();
                  void loadNodeModels(activeNode.id, resolvedAgent, true);
                }}
                className="inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded px-1.5 py-0.5 text-[11px] normal-case text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-200 cursor-pointer"
                title="重新读取远端模型列表"
              >
                {loadingModels ? <Loader2 className="h-2.5 w-2.5 animate-spin text-sky-400" /> : <RefreshCw className="h-2.5 w-2.5" />}
                <span>刷新</span>
              </button>
            )}
          </div>

          <div className="relative mb-1.5 shrink-0 px-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3 w-3 -translate-y-1/2 text-zinc-500" />
            <input
              type="text"
              value={modelSearch}
              onChange={(e) => setModelSearch(e.target.value)}
              onMouseDown={(e) => e.stopPropagation()}
              placeholder="筛选模型..."
              className="h-7 w-full rounded-lg border border-white/[0.08] bg-black/40 pl-7 pr-2 text-[11px] text-zinc-200 placeholder:text-zinc-500 outline-none focus:border-sky-400/40 select-text"
            />
          </div>

          <div className="flex-1 space-y-0.5 overflow-y-auto pr-0.5">
            {activeNode && (
              <button
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  choose(activeNode, resolvedAgent);
                }}
                className="flex w-full items-center justify-between gap-2 rounded-xl border border-white/[0.06] bg-white/[0.03] px-2.5 py-1.5 text-left text-xs text-zinc-100 transition-colors hover:border-sky-400/35 hover:bg-sky-400/12 cursor-pointer"
              >
                <div className="min-w-0">
                  <div className="font-medium">默认模型</div>
                  <div className="font-mono-code truncate text-[11px] text-zinc-500">
                    @{activeNode.id}/{resolvedAgent}
                  </div>
                </div>
                <span className="shrink-0 text-[11px] text-sky-300">插入</span>
              </button>
            )}

            {loadingModels && models.length === 0 && (
              <div className="flex items-center gap-2 px-2.5 py-4 text-[11px] text-zinc-500">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
                <span>首次读取该设备 {resolvedAgent} 全部模型...</span>
              </div>
            )}

            {!loadingModels &&
              activeNode &&
              filteredModels.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    choose(activeNode, resolvedAgent, m.id);
                  }}
                  className="flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-left text-xs text-zinc-300 transition-colors hover:bg-white/[0.07] hover:text-zinc-100 cursor-pointer"
                >
                  <div className="min-w-0">
                    <div className="truncate font-medium">{m.label}</div>
                    {m.label !== m.id && (
                      <div className="font-mono-code truncate text-[11px] text-zinc-500">{m.id}</div>
                    )}
                  </div>
                </button>
              ))}
          </div>
        </div>
      </div>
    </motion.div>
  );
}
