import { usePopoverBounds } from '../lib/use-popover-bounds';
import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Check, ChevronDown, Server } from 'lucide-react';
import { AgentIcon } from './AgentIcon';
import type { AgentType, NodeRecord } from '@agenthub/shared';
import { useEscapeKey } from './ui/primitives';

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
  const panel = usePopoverBounds(open, 'bottom');
  useEscapeKey(open, () => setOpen(false));

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const currentNode = nodes.find((n) => n.id === selectedNodeId);

  return (
    <div ref={ref} className="relative min-w-0 max-w-[calc(100%-2.25rem)] md:max-w-full">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        title={[currentNode?.name, AGENT_LABELS[selectedAgent] || selectedAgent].filter(Boolean).join(' · ')}
        className="ovis-pill-surface inline-flex h-8 max-w-full shrink-0 whitespace-nowrap items-center gap-2 rounded-xl px-2.5 sm:px-3 text-left cursor-pointer"
      >
        <span
          className={`h-2 w-2 shrink-0 rounded-full ${
            currentNode?.status === 'online' ? 'bg-emerald-400' : 'bg-zinc-500'
          }`}
        />
        <div className="flex min-w-0 items-center gap-1.5 text-xs">
          <span className="truncate font-medium text-zinc-100">{currentNode?.name || '选择设备'}</span>
          <span className="text-zinc-600 @max-[24rem]/chat:hidden">/</span>
          <AgentIcon agent={selectedAgent} className="size-4" />
          <span className="shrink-0 font-medium text-sky-400 @max-[24rem]/chat:sr-only">{AGENT_LABELS[selectedAgent] || selectedAgent}</span>
        </div>
        <ChevronDown className={`size-3.5 shrink-0 text-zinc-500 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            ref={panel}
            initial={{ opacity: 0, y: -4, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -3, scale: 0.98 }}
            transition={{ duration: 0.12, ease: [0.2, 0.9, 0.2, 1] }}
            style={{ transformOrigin: 'top left' }}
            className="ovis-pop-panel absolute left-0 top-full z-40 mt-2 w-[376px] max-w-[calc(100vw-2rem)] overflow-y-auto overscroll-contain rounded-2xl p-2"
          >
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
                        {node.memAvailMb != null && (
                          <span className="shrink-0 text-[11px] text-zinc-500 tabular-nums">
                            {node.memAvailMb >= 1024 ? `${(node.memAvailMb / 1024).toFixed(1)} GB` : `${node.memAvailMb} MB`}
                          </span>
                        )}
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
                              className={`inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-all cursor-pointer ${
                                isSelected
                                  ? 'border-sky-400/40 bg-sky-400/15 text-sky-200'
                                  : 'border-white/[0.08] bg-white/[0.03] text-zinc-300 hover:border-white/[0.16] hover:bg-white/[0.07]'
                              }`}
                            >
                              <AgentIcon agent={ag} className="h-3.5 w-3.5" />
                              <span>{AGENT_LABELS[ag] || ag}</span>
                              {isSelected && <Check className="h-3 w-3" />}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
