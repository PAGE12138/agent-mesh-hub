import { useLayoutEffect, useRef } from 'react';

type Edges = Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>;
type Placement = 'top' | 'bottom' | 'bottom-end';

export function popoverPosition(anchor: Edges, bounds: Edges, width: number, placement: Placement) {
  const above = placement === 'top';
  const preferred = placement === 'bottom' ? anchor.left : anchor.right - width;
  const left = Math.max(bounds.left, Math.min(preferred, bounds.right - width));
  // Keep the panel visible even when the software keyboard covers its trigger.
  const shift = above ? Math.max(0, anchor.top - bounds.bottom) : Math.max(0, bounds.top - anchor.bottom);
  const space = above ? anchor.top - bounds.top : bounds.bottom - anchor.bottom;
  return { left: left - anchor.left, shift, maxHeight: Math.max(0, space - shift - 8) };
}

// The sidebar and the on-screen keyboard can both reduce the visible part of
// <main>. Measure the untransformed anchor, not the animated popover bounds.
export function usePopoverBounds(open: boolean, placement: Placement) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const panel = ref.current;
    const anchor = panel?.parentElement;
    const stage = panel?.closest('[role="dialog"], main');
    if (!open || !panel || !anchor || !stage) return;

    const viewport = window.visualViewport;
    const position = () => {
      const rect = anchor.getBoundingClientRect();
      const area = stage.getBoundingClientRect();
      const x = viewport?.offsetLeft ?? 0;
      const y = viewport?.offsetTop ?? 0;
      const left = Math.max(area.left, x) + 8;
      const right = Math.min(area.right, x + (viewport?.width ?? window.innerWidth)) - 8;
      const top = Math.max(area.top, y) + 8;
      const bottom = Math.min(area.bottom, y + (viewport?.height ?? window.innerHeight)) - 8;
      panel.style.maxWidth = Math.max(0, right - left) + 'px';
      const pos = popoverPosition(rect, { left, right, top, bottom }, panel.offsetWidth, placement);
      panel.style.left = pos.left + 'px';
      panel.style.maxHeight = pos.maxHeight + 'px';
      panel.style[placement === 'top' ? 'bottom' : 'top'] = `calc(100% + ${pos.shift}px)`;
    };

    position();
    const observer = new ResizeObserver(position);
    observer.observe(stage);
    observer.observe(anchor);
    observer.observe(anchor.closest('.ovis-header, .ovis-composer') ?? anchor);
    viewport?.addEventListener('resize', position);
    viewport?.addEventListener('scroll', position);
    return () => {
      observer.disconnect();
      viewport?.removeEventListener('resize', position);
      viewport?.removeEventListener('scroll', position);
    };
  }, [open, placement]);
  return ref;
}
