import {
  useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useReducer, useRef, useState,
  type ReactNode, type Ref,
} from 'react';
import { chatTurnLabel, type ChatMessageRecord } from '@agenthub/shared';
import { compactHistory, type MessagePage } from '../store';
import { ChatTurnNavigator, type ChatTurnItem } from './ChatTurnNavigator';

type Row = {
  id: string;
  turnId: string;
  message?: ChatMessageRecord;
  before?: string;
};

// Collapse adjacent missing pages into one load button. Their individual
// cursors remain available in the navigator, including across multiple gaps.
function historyGaps(page?: MessagePage) {
  const gaps = new Map<string, ChatTurnItem[]>();
  let missing: ChatTurnItem[] = [];
  const pages = page?.earlierPages;
  pages?.forEach((p, i) => {
    if (p.loaded) return;
    for (const turn of p.turns) missing.push({ ...turn, before: p.before });
    if (!pages[i + 1] || pages[i + 1].loaded) {
      gaps.set(p.before, missing);
      missing = [];
    }
  });
  if (!pages && page?.hasMore && page.nextBefore) gaps.set(page.nextBefore, []);
  return gaps;
}

function timeline(messages: ChatMessageRecord[], gaps: Map<string, ChatTurnItem[]>) {
  const turns: ChatTurnItem[] = [];
  const rows: Row[] = [];
  const positions = new Map<string, number>();
  let turnId = '';
  for (const message of messages) {
    const gap = gaps.get(message.id);
    if (gap) {
      rows.push({ id: 'gap-' + message.id, before: message.id, turnId });
      for (const turn of gap) turns.push(turn);
      turnId = gap.at(-1)?.id ?? turnId;
    }
    if (message.role === 'user') {
      turnId = message.id;
      turns.push({ id: turnId, label: chatTurnLabel(message.content, message.attachments?.[0]) });
    }
    positions.set(message.id, rows.length);
    rows.push({ id: message.id, message, turnId });
  }
  return { turns, rows, positions };
}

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

export interface TimelineHandle {
  scrollToBottom: () => void;
}

interface TimelineProps {
  ref: Ref<TimelineHandle>;
  chatId: string;
  messages: ChatMessageRecord[];
  page?: MessagePage;
  loading: boolean;
  loadPage: (chatId: string, before?: string) => Promise<boolean>;
  onScrollAway: (away: boolean) => void;
  renderMessage: (message: ChatMessageRecord, highlighted: boolean, onEdit: (id: string, editing: boolean) => void) => ReactNode;
}

// Remount per chat. Only the viewport and a small buffer are rendered. An
// open editor stays mounted even when its row leaves the window.
export function ChatTimeline({ ref, chatId, messages, page, loading, loadPage, onScrollAway, renderMessage }: TimelineProps) {
  const container = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const heights = useRef(new Map<string, number>());
  const [revision, resized] = useReducer(n => n + 1, 0);
  const [viewport, setViewport] = useState(800);
  const [anchor, setAnchor] = useState<{ id: string; y: number } | null>(null);
  const adjustedTop = useRef(0);
  const [highlight, setHighlight] = useState<string | null>(null);
  const navigation = useRef(0);
  const [editors, setEditors] = useState<string[]>([]);
  const onEdit = useCallback((id: string, editing: boolean) => {
    setEditors(prev => editing ? [...prev, id] : prev.filter(item => item !== id));
  }, []);

  const gaps = useMemo(() => historyGaps(page), [page]);
  const { turns, rows, positions } = useMemo(() => timeline(messages, gaps), [messages, gaps]);
  const offsets = useMemo(() => {
    const result = [0];
    for (const row of rows) {
      const estimate = row.before ? 64 : row.message?.role === 'user' ? 108 : 136;
      result.push(result[result.length - 1] + (heights.current.get(row.id) ?? estimate));
    }
    return result;
  }, [rows, revision]);
  const total = offsets[rows.length];
  const index = anchor ? positions.get(anchor.id) : undefined;
  const pinned = index === undefined;
  const top = index !== undefined && anchor ? offsets[index] - anchor.y : total - viewport;
  const from = rowAt(offsets, top - 500);
  const to = rowAt(offsets, top + viewport + 500);
  const probe = rowAt(offsets, top + Math.min(180, viewport * 0.28));
  const activeId = (pinned ? turns.at(-1)?.id : rows[probe]?.turnId) || turns[0]?.id || '';
  const visible: number[] = [];
  for (let i = from; i <= to; i++) visible.push(i);
  for (const id of editors) {
    const i = positions.get(id);
    if (i !== undefined && (i < from || i > to)) visible.push(i);
  }
  if (editors.length) visible.sort((a, b) => a - b);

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
  useEffect(() => {
    const protectedIds = new Set(visibleIds.split('|'));
    if (anchor) protectedIds.add(anchor.id);
    compactHistory(chatId, protectedIds);
  }, [chatId, visibleIds, anchor?.id, messages.length, loading, page]);
  useLayoutEffect(measure, [measure, visibleIds, messages]);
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
    onScrollAway(distance > 220);
    if (anchor && (pinned || distance <= 1)) setAnchor(null);
  }, [anchor, offsets, top, pinned, viewport, onScrollAway]);

  const onScroll = () => {
    const el = container.current!;
    // Repositioning after a prepend also fires scroll. That event must not
    // overwrite a newer navigation anchor while the target is mounting.
    if (!el.clientHeight || el.scrollTop === adjustedTop.current) return;
    navigation.current++;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (distance <= 1) {
      setAnchor(null);
      return;
    }
    const y = el.getBoundingClientRect().top - list.current!.getBoundingClientRect().top;
    let i = rowAt(offsets, y);
    // The button disappears on prepend. Anchor the following message instead.
    if (rows[i].before) i++;
    setAnchor({ id: rows[i].id, y: offsets[i] - y });
  };

  useImperativeHandle(ref, () => ({
    scrollToBottom() {
      navigation.current++;
      setAnchor(null);
    },
  }), []);

  useEffect(() => {
    if (!highlight) return;
    const timer = window.setTimeout(() => setHighlight(null), 1150);
    return () => window.clearTimeout(timer);
  }, [highlight]);

  const jump = async (turn: ChatTurnItem) => {
    const seq = ++navigation.current;
    if (turn.before && !(await loadPage(chatId, turn.before))) return;
    if (seq !== navigation.current) return;
    setAnchor({ id: turn.id, y: 24 });
    setHighlight(turn.id);
  };

  return (
    <>
      <ChatTurnNavigator turns={turns} activeId={activeId} onJump={jump} />
      <div ref={container} onScroll={onScroll} style={{ overflowAnchor: 'none' }}
        className="flex-1 overflow-y-auto px-3.5 pt-6 pb-8 sm:px-6 sm:pt-8 sm:pb-10">
        <div className="mx-auto max-w-[780px] pb-6">
          <div ref={list} className="flow-root">
            {visible.map((i, pos) => {
              const row = rows[i];
              const gap = offsets[i] - (pos ? offsets[visible[pos - 1] + 1] : 0);
              return (
                <div key={row.id} data-row={row.id} className="flow-root pb-8" style={{ marginTop: gap }}>
                  {row.message ? renderMessage(row.message, highlight === row.id, onEdit) : (
                    <div className="flex justify-center pb-1">
                      <button type="button" disabled={loading || page?.loading}
                        onClick={() => void loadPage(chatId, row.before)}
                        className="ovis-pill-surface shrink-0 whitespace-nowrap rounded-full px-3 py-1.5 text-[11px] text-zinc-400 transition-colors hover:text-zinc-100 disabled:opacity-50">
                        {page?.loading ? '加载中...' : '加载更早消息'}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
            <div aria-hidden="true" style={{ height: total - offsets[visible[visible.length - 1] + 1] }} />
          </div>
        </div>
      </div>
    </>
  );
}
