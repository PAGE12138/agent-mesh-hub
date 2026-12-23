import { useEffect, useRef, type RefObject } from 'react';
import { motion } from 'motion/react';
import { RefreshCw, Slash, Sparkles, Terminal, Wrench } from 'lucide-react';
import type { AgentType, SlashCommandOption } from '@agenthub/shared';
import { useEscapeKey } from './ui/primitives';

const CATEGORY_META: Record<
  SlashCommandOption['category'],
  { label: string; cls: string; icon: typeof Terminal }
> = {
  native: {
    label: '原生',
    cls: 'border-sky-400/25 bg-sky-400/10 text-sky-300',
    icon: Terminal,
  },
  skill: {
    label: 'Skill',
    cls: 'border-emerald-400/25 bg-emerald-400/10 text-emerald-300',
    icon: Sparkles,
  },
  custom: {
    label: '自定义',
    cls: 'border-amber-400/25 bg-amber-400/10 text-amber-300',
    icon: Wrench,
  },
  ovis: {
    label: 'Ovis',
    cls: 'border-white/[0.1] bg-white/[0.04] text-zinc-400',
    icon: Slash,
  },
};

export function SlashCommandMenu({
  agent,
  commands,
  loading,
  activeIndex,
  onHoverIndex,
  onSelect,
  onRefresh,
  onClose,
  toggleButtonRef,
}: {
  agent: AgentType;
  commands: SlashCommandOption[];
  loading: boolean;
  activeIndex: number;
  onHoverIndex: (idx: number) => void;
  onSelect: (cmd: SlashCommandOption) => void;
  onRefresh: () => void;
  onClose: () => void;
  toggleButtonRef?: RefObject<HTMLButtonElement | null>;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const activeItemRef = useRef<HTMLButtonElement | null>(null);
  useEscapeKey(true, onClose);

  useEffect(() => {
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (containerRef.current?.contains(target)) return;
      if (toggleButtonRef?.current?.contains(target)) return;
      onClose();
    };
    document.addEventListener('mousedown', onDocDown);
    return () => document.removeEventListener('mousedown', onDocDown);
  }, [onClose, toggleButtonRef]);

  useEffect(() => {
    activeItemRef.current?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex]);

  return (
    <motion.div
      ref={containerRef}
      initial={{ opacity: 0, y: 4, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: 3, scale: 0.98 }}
      transition={{ duration: 0.12, ease: [0.2, 0.9, 0.2, 1] }}
      style={{ transformOrigin: 'bottom left' }}
      className="ovis-pop-panel absolute bottom-full left-0 right-0 z-30 mb-2 overflow-hidden rounded-2xl"
    >
      {/* Compact Header */}
      <div className="flex items-center justify-between border-b border-white/[0.06] px-3.5 py-2">
        <div className="flex items-center gap-2 text-[11.5px] font-medium text-zinc-300">
          <Slash className="h-3.5 w-3.5 text-sky-400" />
          <span>斜杠命令</span>
          <span className="font-mono-code rounded border border-white/[0.08] bg-white/[0.04] px-1.5 py-0.5 text-[11px] text-zinc-400">
            {agent}
          </span>
        </div>
        <button
          type="button"
          onClick={onRefresh}
          disabled={loading}
          title="重新扫描远端自定义命令与 Skills"
          className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-zinc-400 transition-colors hover:bg-white/[0.07] hover:text-zinc-100 disabled:opacity-40 cursor-pointer"
        >
          <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
          <span>刷新</span>
        </button>
      </div>

      {/* Command List */}
      <div className="max-h-[268px] overflow-y-auto p-1.5 space-y-0.5">
        {commands.length === 0 ? (
          <div className="px-3 py-6 text-center text-xs text-zinc-500">
            {loading ? '正在扫描远端命令...' : '无匹配命令'}
          </div>
        ) : (
          commands.map((cmd, idx) => {
            const active = idx === activeIndex;
            const meta = CATEGORY_META[cmd.category];
            const isCentralSkill = Boolean(cmd.sourcePath?.startsWith('hub://'));
            return (
              <button
                key={`${cmd.category}-${cmd.name}`}
                ref={active ? activeItemRef : null}
                type="button"
                onMouseEnter={() => onHoverIndex(idx)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  onSelect(cmd);
                }}
                className={`flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left transition-colors cursor-pointer ${
                  active
                    ? 'ovis-active-row text-zinc-100'
                    : 'text-zinc-300 hover:bg-white/[0.04]'
                }`}
              >
                <div className="flex min-w-0 flex-1 items-center gap-2.5">
                  <span className="font-mono-code shrink-0 text-[12.5px] font-medium text-sky-400">
                    {cmd.name}
                  </span>
                  {cmd.argsHint && (
                    <span className="font-mono-code shrink-0 text-[11px] text-zinc-500">
                      {cmd.argsHint}
                    </span>
                  )}
                  <span className="min-w-0 truncate text-xs text-zinc-400">{cmd.label}</span>
                </div>
                <span
                  className={`shrink-0 whitespace-nowrap rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${meta.cls}`}
                >
                  {isCentralSkill ? '中央 Skill' : meta.label}
                </span>
              </button>
            );
          })
        )}
      </div>
    </motion.div>
  );
}
