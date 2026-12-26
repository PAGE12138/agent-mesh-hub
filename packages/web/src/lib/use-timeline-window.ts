import { useCallback, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';

// offsets includes the end of the last row. Find the row containing y.
function rowAt(offsets: number[], y: number) {
  let lo = 0;
  let hi = offsets.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1;
    if (offsets[mid] <= y) lo = mid;
    else hi = mid;
  }
  return lo;
}

// Each row is a direct child of list, identified by data-row. Measure the
// border box so streaming Markdown and expanded steps preserve the reading
// position. A null anchor follows the tail, including container resizes.
export function useTimelineWindow<T extends { id: string; before?: string }>(
  rows: T[],
  estimateHeight: (row: T) => number,
  { keepMounted = [], onScrollAway, initialId }: {
    keepMounted?: string[];
    onScrollAway?: (away: boolean) => void;
    initialId?: string;
  } = {},
) {
  const container = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const heights = useRef(new Map<string, number>());
  const [revision, resized] = useReducer(n => n + 1, 0);
  const [viewport, setViewport] = useState(800);
  const [anchor, setAnchor] = useState<{ id: string; y: number } | null>(initialId ? { id: initialId, y: 24 } : null);
  const adjustedTop = useRef(0);
  const navigation = useRef(0);
  const positions = useMemo(() => new Map(rows.map((row, i) => [row.id, i])), [rows]);
  const offsets = useMemo(() => {
    const result = [0];
    for (const row of rows) {
      result.push(result[result.length - 1] + (heights.current.get(row.id) ?? estimateHeight(row)));
    }
    return result;
  }, [rows, revision, estimateHeight]);
  const total = offsets[rows.length];
  const index = anchor ? positions.get(anchor.id) : undefined;
  const pinned = index === undefined;
  const top = index !== undefined && anchor ? offsets[index] - anchor.y : total - viewport;
  const from = rowAt(offsets, top - 500);
  const to = rowAt(offsets, top + viewport + 500);
  const probe = rowAt(offsets, top + Math.min(180, viewport * 0.28));
  const activeIndex = pinned ? rows.length - 1 : probe;
  const visible: number[] = [];
  for (let i = from; i < rows.length && i <= to; i++) visible.push(i);
  for (const id of keepMounted) {
    const i = positions.get(id);
    if (i !== undefined && (i < from || i > to)) visible.push(i);
  }
  if (keepMounted.length) visible.sort((a, b) => a - b);

  const measure = useCallback(() => {
    const el = container.current;
    const content = list.current;
    if (!el?.clientHeight || !content) return;
    let changed = false;
    for (const node of content.children) {
      const id = (node as HTMLElement).dataset.row;
      if (!id) continue;
      const height = node.getBoundingClientRect().height;
      if (height > 0 && heights.current.get(id) !== height) {
        heights.current.set(id, height);
        changed = true;
      }
    }
    if (changed) resized();
    setViewport(el.clientHeight);
  }, []);

  // Keep observers attached across streaming updates to the same rows.
  const visibleIds = visible.map(i => rows[i].id).join('|');
  useLayoutEffect(measure, [measure, visibleIds, rows]);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(measure);
    observer.observe(container.current!);
    for (const node of list.current!.children) observer.observe(node, { box: 'border-box' });
    return () => observer.disconnect();
  }, [measure, visibleIds]);

  useLayoutEffect(() => {
    const el = container.current!;
    if (!el.clientHeight) return;
    const inset = list.current!.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop;
    el.scrollTop = pinned ? el.scrollHeight : top + inset;
    adjustedTop.current = el.scrollTop;
    const distance = el.scrollHeight - adjustedTop.current - el.clientHeight;
    onScrollAway?.(distance > 220);
    if (anchor && (pinned || distance <= 1)) setAnchor(null);
  }, [anchor, offsets, top, pinned, viewport, onScrollAway]);

  const onScroll = () => {
    const el = container.current!;
    // Repositioning after a prepend also fires scroll. That event must not
    // overwrite a newer navigation anchor while the target is mounting.
    if (!rows.length || !el.clientHeight || el.scrollTop === adjustedTop.current) return;
    navigation.current++;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (distance <= 1) {
      setAnchor(null);
      return;
    }
    const y = el.getBoundingClientRect().top - list.current!.getBoundingClientRect().top;
    let i = rowAt(offsets, y);
    // The button disappears on prepend. Anchor the following message instead.
    if (rows[i].before && i + 1 < rows.length) i++;
    setAnchor({ id: rows[i].id, y: offsets[i] - y });
  };

  const scrollTo = useCallback((id: string | null) => {
    navigation.current++;
    setAnchor(id ? { id, y: 24 } : null);
  }, []);

  const items = visible.map((i, pos) => ({
    row: rows[i],
    gap: offsets[i] - (pos ? offsets[visible[pos - 1] + 1] : 0),
  }));
  const trailing = visible.length ? total - offsets[visible[visible.length - 1] + 1] : 0;
  return { container, list, items, trailing, visibleIds, activeIndex, anchor, navigation, onScroll, scrollTo };
}
