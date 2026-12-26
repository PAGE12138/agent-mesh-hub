import { isComposing } from '../../lib/keyboard';
import { useEffect, useRef, type ButtonHTMLAttributes, type HTMLAttributes, type InputHTMLAttributes, type MouseEvent, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { X } from 'lucide-react';
import { cn } from '../../lib/cn';

export function useBackdropClose(onClose: () => void) {
  const mouseDownOnBackdropRef = useRef(false);
  return {
    onMouseDown: (e: MouseEvent<HTMLElement>) => {
      mouseDownOnBackdropRef.current = e.target === e.currentTarget;
    },
    onClick: (e: MouseEvent<HTMLElement>) => {
      const shouldClose = mouseDownOnBackdropRef.current && e.target === e.currentTarget;
      mouseDownOnBackdropRef.current = false;
      if (shouldClose) onClose();
    },
  };
}

export function useEscapeKey(active: boolean, onEscape: () => void) {
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isComposing(e)) {
        e.stopPropagation();
        onEscape();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, onEscape]);
}

export function Button({
  variant = 'secondary',
  size = 'md',
  className,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  size?: 'sm' | 'md';
}) {
  return (
    <button
      {...props}
      className={cn(
        'inline-flex shrink-0 whitespace-nowrap items-center justify-center gap-1.5 rounded-lg font-medium transition-all duration-150 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed select-none',
        size === 'sm' ? 'h-7 px-2.5 text-xs' : 'h-9 px-3.5 text-[13px]',
        variant === 'primary' &&
          'bg-zinc-100 text-zinc-950 hover:bg-white shadow-[0_1px_2px_rgba(0,0,0,0.45)] active:scale-[0.97]',
        variant === 'secondary' &&
          'ovis-pill-surface text-zinc-200 hover:text-white active:scale-[0.97]',
        variant === 'ghost' && 'text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.06] active:scale-[0.97]',
        variant === 'danger' &&
          'bg-red-500/12 text-red-300 hover:bg-red-500/20 active:scale-[0.97]',
        className,
      )}
    />
  );
}

export function Card({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      {...props}
      className={cn(
        'rounded-2xl border border-white/[0.07] bg-white/[0.025] backdrop-blur-2xl shadow-[0_8px_32px_rgba(0,0,0,0.32),inset_0_1px_0_rgba(255,255,255,0.05)] transition-colors duration-200',
        className,
      )}
    />
  );
}

export function Badge({
  tone = 'neutral',
  className,
  children,
}: {
  tone?: 'neutral' | 'online' | 'offline' | 'warn' | 'accent';
  className?: string;
  children: ReactNode;
}) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[11px] font-medium tracking-tight',
        tone === 'neutral' && 'bg-white/[0.05] text-zinc-300',
        tone === 'online' && 'bg-emerald-400/12 text-emerald-300',
        tone === 'offline' && 'bg-red-400/12 text-red-300',
        tone === 'warn' && 'bg-amber-400/12 text-amber-300',
        tone === 'accent' && 'bg-sky-400/12 text-sky-300',
        className,
      )}
    >
      {children}
    </span>
  );
}

export function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      {...props}
      className={cn(
        'h-9.5 w-full rounded-xl border border-white/[0.08] bg-black/35 px-3.5 text-[13px] text-zinc-100 placeholder:text-zinc-500 outline-none transition-colors focus:border-white/[0.22] focus:bg-black/55',
        className,
      )}
    />
  );
}

export function Modal({
  open,
  onClose,
  title,
  subtitle,
  maxWidth = 'max-w-lg',
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  maxWidth?: string;
  children: ReactNode;
}) {
  useEscapeKey(open, onClose);
  const backdropClose = useBackdropClose(onClose);
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.12 }}
          className="ovis-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
          {...backdropClose}
        >
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label={title}
            initial={{ opacity: 0, scale: 0.97, y: 6 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.98, y: 4 }}
            transition={{ duration: 0.14, ease: [0.2, 0.9, 0.2, 1] }}
            className={cn(
              'ovis-modal-surface w-full max-h-[88vh] overflow-y-auto rounded-2xl p-6',
              maxWidth,
            )}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-5 flex items-start justify-between gap-4">
              <div>
                <h3 className="text-[15px] font-semibold tracking-tight text-zinc-100">{title}</h3>
                {subtitle && <p className="mt-1 text-xs leading-relaxed text-zinc-400">{subtitle}</p>}
              </div>
              <button
                type="button"
                aria-label="关闭"
                onClick={onClose}
                className="rounded-lg p-1.5 text-zinc-500 transition-colors hover:bg-white/[0.06] hover:text-zinc-200 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {children}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <Card className="flex flex-col items-center justify-center px-8 py-16 text-center">
      <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl border border-white/[0.08] bg-white/[0.03] text-zinc-400">
        {icon}
      </div>
      <div className="text-sm font-medium text-zinc-100">{title}</div>
      {description && <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-zinc-400">{description}</p>}
      {action && <div className="mt-6">{action}</div>}
    </Card>
  );
}

export function ToastBanner({ message }: { message: string | null }) {
  return (
    <AnimatePresence>
      {message && (
        <motion.div
          initial={{ opacity: 0, y: 12, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 8, scale: 0.98 }}
          transition={{ duration: 0.18 }}
          className="ovis-pop-panel fixed bottom-6 right-6 z-50 max-w-md rounded-xl px-4 py-2.5 text-xs font-medium text-zinc-100"
        >
          {message}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
