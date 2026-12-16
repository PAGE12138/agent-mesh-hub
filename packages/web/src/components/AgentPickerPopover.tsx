import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Check, ChevronDown, Cpu, Server, Sparkles } from 'lucide-react';
import type { AgentType, NodeRecord } from '@agenthub/shared';

const AGENT_LABELS: Record<string, string> = {
  agy: 'Antigravity (agy)',
  claude: 'Claude Code',
  codex: 'Codex CLI',
  penguin: 'Penguin',
};

const VALID_AGENTS = new Set<string>(['agy', 'claude', 'codex', 'penguin']);

export function AgentPickerPopover({
  nodes,
  selectedNodeId,
  selectedAgent,
  onSelect,
}: {
  nodes: NodeRecord[];
  selectedNodeId: string;
  selectedAgent: AgentType;
  onSelect: (nodeId: string, agent: AgentType) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const currentNode = nodes.find((n) => n.id === selectedNodeId);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-2.5 rounded-xl border border-white/[0.09] bg-white/[0.035] px-3 py-1.5 text-left transition-all hover:border-white/[0.18] hover:bg-white/[0.06] cursor-pointer shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]"
      >
        <span
          className={`h-2 w-2 rounded-full ${
            currentNode?.status === 'online' ? 'bg-emerald-400' : 'bg-zinc-500'
          }`}
        />
        <div className="flex items-center gap-1.5 text-xs">
          <span className="font-medium text-zinc-100">{currentNode?.name || '选择设备'}</span>
          <span className="text-zinc-600">/</span>
          <span className="font-mono-code text-sky-300">{AGENT_LABELS[selectedAgent] || selectedAgent}</span>
        </div>
        <ChevronDown className={`h-3.5 w-3.5 text-zinc-500 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: 6, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 4, scale: 0.98 }}
            transition={{ duration: 0.14 }}
            className="absolute left-0 top-full z-40 mt-2 w-84 overflow-hidden rounded-2xl border border-white/[0.1] bg-[#121216]/95 p-2 shadow-[0_24px_70px_rgba(0,0,0,0.75)] backdrop-blur-2xl"
          >
            <div className="px-2.5 py-1.5 text-[11px] font-medium text-zinc-500">
              选择响应当前对话的服务器与 Agent
            </div>

            {nodes.length === 0 ? (
              <div className="px-3 py-6 text-center text-xs text-zinc-500">尚未连接任何 EasyTier 设备</div>
            ) : (
              <div className="max-h-80 space-y-1.5 overflow-y-auto py-1">
                {nodes.map((node) => {
                  const agents = (node.agents.length > 0 ? node.agents : ['agy']).filter(
                    (a): a is AgentType => VALID_AGENTS.has(a),
                  );
                  return (
                    <div
                      key={node.id}
                      className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-2.5"
                    >
                      <div className="mb-2 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <Server className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                          <span className="truncate text-xs font-medium text-zinc-200">{node.name}</span>
                        </div>
                        <span className="font-mono-code shrink-0 text-[10px] text-zinc-500">
                          {node.memAvailMb != null ? `${node.memAvailMb}MB` : node.host}
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {agents.map((ag) => {
                          const isSelected = node.id === selectedNodeId && ag === selectedAgent;
                          return (
                            <button
                              key={ag}
                              type="button"
                              onClick={() => {
                                onSelect(node.id, ag);
                                setOpen(false);
                              }}
                              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-all cursor-pointer ${
                                isSelected
                                  ? 'border-sky-400/40 bg-sky-400/15 text-sky-200'
                                  : 'border-white/[0.08] bg-white/[0.03] text-zinc-300 hover:border-white/[0.16] hover:bg-white/[0.07]'
                              }`}
                            >
                              {isSelected ? <Check className="h-3 w-3" /> : <Sparkles className="h-3 w-3 text-zinc-500" />}
                              <span>{AGENT_LABELS[ag] || ag}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="mt-1.5 flex items-center gap-1.5 border-t border-white/[0.06] px-2.5 pt-2 pb-1 text-[10.5px] text-zinc-500">
              <Cpu className="h-3 w-3" />
              <span>对话中输入 @ 可让当前 Agent 通过 SSH 分派给其他设备</span>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
