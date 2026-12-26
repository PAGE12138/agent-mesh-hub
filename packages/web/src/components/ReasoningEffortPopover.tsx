import { usePopoverBounds } from '../lib/use-popover-bounds';
import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Brain, Check, ChevronDown } from 'lucide-react';
import type { AgentType } from '@agenthub/shared';
import { useEscapeKey } from './ui/primitives';

interface EffortOption {
  value: string;
  label: string;
  shortLabel: string;
}

const CODEX_EFFORTS: EffortOption[] = [
  { value: '', label: '默认强度', shortLabel: '默认' },
  { value: 'low', label: '低 (low)', shortLabel: '低' },
  { value: 'medium', label: '中 (medium)', shortLabel: '中' },
  { value: 'high', label: '高 (high)', shortLabel: '高' },
  { value: 'xhigh', label: '极高 (xhigh)', shortLabel: '极高' },
];

const CLAUDE_EFFORTS: EffortOption[] = [
  { value: '', label: '默认强度', shortLabel: '默认' },
  { value: 'low', label: '低 (low)', shortLabel: '低' },
  { value: 'medium', label: '中 (medium)', shortLabel: '中' },
  { value: 'high', label: '高 (high)', shortLabel: '高' },
  { value: 'max', label: '最高 (max)', shortLabel: '最高' },
];

export function ReasoningEffortPopover({
  agent,
  value,
  onChange,
  placement = 'bottom',
  compact = false,
}: {
  agent: AgentType;
  value: string;
  onChange: (effort: string) => void;
  placement?: 'top' | 'bottom';
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  const panel = usePopoverBounds(open, placement);
  useEscapeKey(open, () => setOpen(false));

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [open]);

  if (agent !== 'codex' && agent !== 'claude') return null;

  const options = agent === 'claude' ? CLAUDE_EFFORTS : CODEX_EFFORTS;
  const normalized =
    agent === 'claude' && value === 'xhigh'
      ? 'max'
      : agent === 'codex' && value === 'max'
        ? 'xhigh'
        : value || '';
  const current = options.find((o) => o.value === normalized) || options[0];
  const isActive = Boolean(current.value);
  const opensUp = placement === 'top';

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        title="设置当前对话的思考推理强度"
        className={`inline-flex shrink-0 whitespace-nowrap items-center text-xs transition-colors cursor-pointer ${
          compact ? 'h-8 gap-1 rounded-lg px-1.5' : 'h-8 gap-1.5 rounded-xl px-2.5'
        } ${
          isActive
            ? 'bg-sky-400/15 text-sky-300'
            : compact
              ? 'ovis-ghost-pill text-zinc-400 hover:text-zinc-100'
              : 'ovis-pill-surface text-zinc-300 hover:text-zinc-100'
        }`}
      >
        <Brain className={`size-4 shrink-0 ${isActive ? 'text-sky-400' : 'text-zinc-400'}`} />
        {!compact && <span>{isActive ? `思考 · ${current.shortLabel}` : '思考'}</span>}
        <ChevronDown className={`h-3 w-3 text-zinc-500 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            ref={panel}
            initial={{ opacity: 0, y: opensUp ? 4 : -4, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: opensUp ? 3 : -3, scale: 0.98 }}
            transition={{ duration: 0.12, ease: [0.2, 0.9, 0.2, 1] }}
            style={{ transformOrigin: opensUp ? 'bottom right' : 'top left' }}
            className={`ovis-pop-panel absolute z-50 w-44 overflow-y-auto overscroll-contain rounded-2xl p-1.5 ${
              opensUp ? 'bottom-full mb-2' : 'left-0 top-full mt-2'
            }`}
          >
            <div className="px-2 py-1 text-[11px] font-medium text-zinc-500">推理强度</div>
            <div className="space-y-0.5">
              {options.map((opt) => {
                const active = opt.value === current.value;
                return (
                  <button
                    key={opt.value || 'default'}
                    type="button"
                    onClick={() => {
                      onChange(opt.value);
                      setOpen(false);
                    }}
                    className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors cursor-pointer ${
                      active
                        ? 'ovis-active-row font-medium text-zinc-100'
                        : 'text-zinc-300 hover:bg-white/[0.06] hover:text-zinc-100'
                    }`}
                  >
                    <span>{opt.label}</span>
                    {active && <Check className="h-3.5 w-3.5 shrink-0 text-sky-400" />}
                  </button>
                );
              })}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
