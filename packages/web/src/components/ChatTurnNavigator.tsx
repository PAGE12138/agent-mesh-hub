import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';

export interface ChatTurnItem {
  id: string;
  label: string;
  before?: string;
}

export function ChatTurnNavigator({
  turns,
  activeId,
  onJump,
}: {
  turns: ChatTurnItem[];
  activeId: string;
  onJump: (turn: ChatTurnItem) => void;
}) {
  const [open, setOpen] = useState(false);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const activeRowRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (open) {
      requestAnimationFrame(() => {
        activeRowRef.current?.scrollIntoView({ block: 'nearest' });
      });
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  const scheduleClose = () => {
    if (closeTimerRef.current) window.clearTimeout(closeTimerRef.current);
    closeTimerRef.current = window.setTimeout(() => {
      setOpen(false);
      setHoveredId(null);
    }, 140);
  };

  const cancelClose = () => {
    if (closeTimerRef.current) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  useEffect(
    () => () => {
      if (closeTimerRef.current) window.clearTimeout(closeTimerRef.current);
    },
    [],
  );

  if (turns.length < 2) return null;

  // Keep resting right-edge ticks concise on long conversations while showing all turns in the popover
  const maxVisibleTicks = 28;
  const activeIdx = Math.max(0, turns.findIndex((t) => t.id === activeId));
  let railStart = 0;
  let railEnd = turns.length;
  if (turns.length > maxVisibleTicks) {
    railStart = Math.max(0, Math.min(turns.length - maxVisibleTicks, activeIdx - Math.floor(maxVisibleTicks / 2)));
    railEnd = railStart + maxVisibleTicks;
  }
  const railTurns = turns.slice(railStart, railEnd);

  return (
    <div
      onMouseEnter={() => {
        cancelClose();
        setOpen(true);
      }}
      onMouseLeave={scheduleClose}
      className="pointer-events-auto absolute right-2 top-1/2 z-20 hidden -translate-y-1/2 select-none lg:flex lg:items-center"
      aria-label="对话快速定位"
    >
      <AnimatePresence>
        {open && (
          <motion.div
            key="turn-nav-panel"
            initial={{ opacity: 0, x: 8, scale: 0.97 }}
            animate={{ opacity: 1, x: 0, scale: 1 }}
            exit={{ opacity: 0, x: 6, scale: 0.98 }}
            transition={{ duration: 0.13, ease: [0.2, 0.9, 0.2, 1] }}
            style={{ transformOrigin: 'right center' }}
            className="ovis-pop-panel mr-2 w-[252px] max-h-[58vh] overflow-y-auto rounded-2xl p-2"
            onMouseEnter={cancelClose}
            onMouseLeave={scheduleClose}
          >
            <div className="space-y-0.5">
              {turns.map((turn) => {
                const isActive = turn.id === activeId;
                const isHovered = turn.id === hoveredId;

                return (
                  <button
                    key={turn.id}
                    ref={isActive ? activeRowRef : null}
                    aria-current={isActive ? 'step' : undefined}
                    type="button"
                    onMouseEnter={() => setHoveredId(turn.id)}
                    onMouseLeave={() => setHoveredId((cur) => (cur === turn.id ? null : cur))}
                    onClick={() => {
                      onJump(turn);
                      setOpen(false);
                    }}
                    className={`flex w-full shrink-0 whitespace-nowrap items-center justify-between gap-3 rounded-xl px-2.5 py-2 text-left transition-colors duration-100 cursor-pointer ${
                      isHovered
                        ? 'ovis-turn-row-hover text-zinc-100'
                        : isActive
                          ? 'text-zinc-100'
                          : 'text-zinc-500 hover:text-zinc-100'
                    }`}
                  >
                    <span
                      className={`min-w-0 flex-1 truncate text-[12.5px] leading-snug ${
                        isActive || isHovered ? 'font-medium' : 'font-normal'
                      }`}
                    >
                      {turn.label}
                    </span>
                    <span
                      aria-hidden="true"
                      className={`shrink-0 rounded-full transition-all duration-150 ${
                        isActive || isHovered
                          ? 'ovis-turn-tick-active h-[2.5px] w-3.5'
                          : 'ovis-turn-tick h-[2px] w-2.5'
                      }`}
                    />
                  </button>
                );
              })}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Resting right-edge dash minimap */}
      <div className="flex flex-col items-end gap-2.5 px-1 py-2">
        {railTurns.map((turn) => {
          const isActive = turn.id === activeId;

          return (
            <button
              key={turn.id}
              type="button"
              aria-label={`跳转到：${turn.label}`}
              aria-current={isActive ? 'step' : undefined}
              title={turn.label}
              onFocus={() => {
                setOpen(true);
                setHoveredId(turn.id);
              }}
              onClick={() => onJump(turn)}
              className="group flex shrink-0 whitespace-nowrap h-2.5 w-6 items-center justify-end cursor-pointer"
            >
              <span
                className={`block rounded-full transition-all duration-150 ${
                  isActive
                    ? 'ovis-turn-tick-active h-[2.5px] w-3.5'
                    : 'ovis-turn-tick h-[2px] w-2.5 group-hover:w-3.5'
                }`}
              />
            </button>
          );
        })}
      </div>
    </div>
  );
}
