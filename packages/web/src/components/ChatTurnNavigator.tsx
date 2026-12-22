import { useCallback, useEffect, useRef, useState, type MutableRefObject, type RefObject } from 'react';
import { AnimatePresence, motion } from 'motion/react';

export interface ChatTurnItem {
  id: string;
  label: string;
  createdAt: number;
}

export function ChatTurnNavigator({
  turns,
  scrollContainerRef,
  messageRefs,
  onJump,
}: {
  turns: ChatTurnItem[];
  scrollContainerRef: RefObject<HTMLDivElement | null>;
  messageRefs: MutableRefObject<Map<string, HTMLDivElement>>;
  onJump: (id: string, isLast: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [activeId, setActiveId] = useState<string>(turns[turns.length - 1]?.id || '');
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const activeRowRef = useRef<HTMLButtonElement | null>(null);
  const wrapperRef = useRef<HTMLDivElement | null>(null);

  const updateActiveTurn = useCallback(() => {
    const container = scrollContainerRef.current;
    if (!container || turns.length === 0) return;
    const distFromBottom = container.scrollHeight - container.scrollTop - container.clientHeight;
    if (distFromBottom < 80) {
      setActiveId(turns[turns.length - 1].id);
      return;
    }
    const cRect = container.getBoundingClientRect();
    const probeY = cRect.top + Math.min(180, cRect.height * 0.28);
    let candidate = turns[0].id;
    for (const t of turns) {
      const el = messageRefs.current.get(t.id);
      if (!el) continue;
      const r = el.getBoundingClientRect();
      if (r.top <= probeY) {
        candidate = t.id;
      } else {
        break;
      }
    }
    setActiveId(candidate);
  }, [scrollContainerRef, messageRefs, turns]);

  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container || turns.length < 2) return;
    let raf = 0;
    const onScroll = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        updateActiveTurn();
      });
    };
    updateActiveTurn();
    container.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      container.removeEventListener('scroll', onScroll);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [scrollContainerRef, turns, updateActiveTurn]);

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
      ref={wrapperRef}
      onMouseEnter={() => {
        cancelClose();
        updateActiveTurn();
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
              {turns.map((turn, idx) => {
                const isActive = turn.id === activeId;
                const isHovered = turn.id === hoveredId;
                const isLast = idx === turns.length - 1;
                return (
                  <button
                    key={turn.id}
                    ref={isActive ? activeRowRef : null}
                    type="button"
                    onMouseEnter={() => setHoveredId(turn.id)}
                    onMouseLeave={() => setHoveredId((cur) => (cur === turn.id ? null : cur))}
                    onClick={() => {
                      setActiveId(turn.id);
                      onJump(turn.id, isLast);
                      setOpen(false);
                    }}
                    className={`flex w-full items-center justify-between gap-3 rounded-xl px-2.5 py-2 text-left transition-colors duration-100 cursor-pointer ${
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
          const isLast = turn.id === turns[turns.length - 1]?.id;
          return (
            <button
              key={turn.id}
              type="button"
              aria-label={`跳转到：${turn.label}`}
              title={turn.label}
              onFocus={() => {
                updateActiveTurn();
                setOpen(true);
                setHoveredId(turn.id);
              }}
              onClick={() => {
                setActiveId(turn.id);
                onJump(turn.id, isLast);
              }}
              className="group flex h-2.5 w-6 items-center justify-end cursor-pointer"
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
