import { Check, ChevronDown, LayoutGrid, type LucideIcon } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useId, useRef, useState } from 'react';
import { isComposing } from '../lib/keyboard';
import { popoverMotion } from '../lib/motion';
import { usePopoverBounds } from '../lib/use-popover-bounds';
import { ActivityNumber } from './ActivityBadge';

export interface ChatTool {
  label: string;
  icon: LucideIcon;
  run: () => void;
  active?: boolean;
  disabled?: boolean;
  hint?: string;
  count?: number;
  running?: number;
  queued?: number;
  shortcut?: boolean;
}

function statusText({ count, running, queued }: ChatTool) {
  return [running && `${running} 项运行中`, queued && `${queued} 项排队中`, count && `共 ${count} 项`].filter(Boolean).join('，');
}

export function ChatToolsMenu({ studyTools, tools }: { studyTools: ChatTool[]; tools: ChatTool[] }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = usePopoverBounds(open, 'bottom-end');
  const running = tools.reduce((sum, tool) => sum + (tool.running || 0), 0);
  const queued = tools.reduce((sum, tool) => sum + (tool.queued || 0), 0);

  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
    };
  }, [open]);

  const close = () => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  };

  const renderTool = (tool: ChatTool) => {
    const { label, icon: Icon, run, active, disabled, hint, count, running, queued } = tool;
    return (
      <button key={label} type="button" aria-label={label} aria-pressed={active} aria-description={hint || statusText(tool) || undefined} disabled={disabled}
        className="ovis-ghost-pill grid h-10 w-full grid-cols-[1rem_auto_minmax(0,1fr)] text-left shrink-0 cursor-pointer items-center gap-2.5 whitespace-nowrap rounded-xl px-3 text-[13px] text-zinc-200 disabled:cursor-not-allowed disabled:opacity-50"
        onClick={() => { close(); run(); }}>
        <Icon className={`size-4 shrink-0 ${active || running ? 'text-sky-400' : 'text-zinc-400'}`} />
        <span>{label}</span>
        <span className="flex min-w-0 items-center justify-end gap-1.5 text-xs text-zinc-500 tabular-nums">
          {hint && <span className="truncate" title={hint}>{hint}</span>}
          {!!count && <span className={running ? 'text-sky-400' : queued ? 'text-amber-400' : ''}>{running || queued || count}</span>}
          {active && <Check className="size-3.5 text-sky-400" />}
        </span>
      </button>
    );
  };

  return (
    <div ref={root} className="relative ml-auto flex shrink-0 items-center gap-1" onKeyDown={e => {
      if (isComposing(e.nativeEvent)) return;
      if (open && e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        close();
      }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      const step = e.key === 'ArrowDown' ? 1 : -1;
      if (!open) setOpen(true);
      requestAnimationFrame(() => {
        const items = Array.from(panel.current?.querySelectorAll<HTMLButtonElement>('button:enabled') ?? []);
        if (!items.length) return;
        const index = items.findIndex(el => el === document.activeElement);
        const next = index < 0 ? (step > 0 ? 0 : items.length - 1) : (index + step + items.length) % items.length;
        items[next].focus();
      });
    }}>
      <div role="group" aria-label="快捷工具" className="hidden items-center gap-0.5 @min-[35rem]/chat:flex">
        {tools.filter(tool => tool.shortcut).map(tool => {
          const { icon: Icon, label, run, active, disabled, running, queued, count } = tool;
          const status = statusText(tool);
          const number = running || queued || count;
          return (
            <button key={label} type="button" aria-label={label} aria-description={status || undefined} aria-pressed={active}
              title={status ? `${label} · ${status}` : label} disabled={disabled} onClick={() => { setOpen(false); run(); }}
              className={`ovis-ghost-pill ovis-activity flex h-8 min-w-8 shrink-0 cursor-pointer items-center justify-center gap-1 whitespace-nowrap rounded-xl px-2 text-[11px] font-medium tabular-nums ${
                running ? 'ovis-tool-live text-sky-400' : queued ? 'text-amber-400' : 'text-zinc-400 hover:text-zinc-100'
              }`}>
              <span className="relative">
                <Icon className="size-4" />
                {!!(running || queued) && <span aria-hidden="true" className={`absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-current ${running ? 'ovis-live-dot' : ''}`} />}
              </span>
              {!!number && <ActivityNumber value={number} />}
            </button>
          );
        })}
      </div>
      <button ref={trigger} type="button" aria-label="工具" aria-expanded={open} aria-controls={open ? id : undefined}
        aria-description={[running && `${running} 项运行中`, queued && `${queued} 项排队中`].filter(Boolean).join('，') || undefined}
        className="ovis-pill-surface flex h-8 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-xl px-2.5 text-xs font-medium text-zinc-200"
        onClick={() => setOpen(value => !value)}>
        <LayoutGrid className="size-4 shrink-0 text-zinc-400" />
        {!!(running || queued) && <span className={`rounded-full px-1.5 text-[11px] tabular-nums @min-[35rem]/chat:hidden ${running ? 'bg-sky-400/10 text-sky-400' : 'bg-amber-400/10 text-amber-400'}`}>
          <ActivityNumber value={running || queued} />
        </span>}
        <ChevronDown className={`size-3.5 text-zinc-500 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      <AnimatePresence>
        {open && (
          <motion.div {...popoverMotion()} ref={panel} id={id} role="group" aria-label="对话工具"
            className="ovis-pop-panel absolute top-full z-50 mt-2 w-56 origin-top-right overflow-y-auto overscroll-contain rounded-2xl p-1.5">
            {studyTools.map(renderTool)}
            {studyTools.length > 0 && <div className="ovis-divider-v mx-2 my-1 h-px" />}
            {tools.map(renderTool)}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
