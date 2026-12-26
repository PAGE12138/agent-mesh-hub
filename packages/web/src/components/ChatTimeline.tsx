import {
  useCallback, useEffect, useImperativeHandle, useMemo, useState,
  type ReactNode, type Ref,
} from 'react';
import { chatTurnLabel, type ChatMessageRecord } from '@agenthub/shared';
import { useTimelineWindow } from '../lib/use-timeline-window';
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
    rows.push({ id: message.id, message, turnId });
  }
  return { turns, rows };
}

function estimateHeight(row: Row) {
  return row.before ? 64 : row.message?.role === 'user' ? 108 : 136;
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
  const [highlight, setHighlight] = useState<string | null>(null);
  const [editors, setEditors] = useState<string[]>([]);
  const onEdit = useCallback((id: string, editing: boolean) => {
    setEditors(prev => editing ? [...prev, id] : prev.filter(item => item !== id));
  }, []);

  const gaps = useMemo(() => historyGaps(page), [page]);
  const { turns, rows } = useMemo(() => timeline(messages, gaps), [messages, gaps]);
  const { container, list, items, trailing, visibleIds, activeIndex, anchor, navigation, onScroll, scrollTo } =
    useTimelineWindow(rows, estimateHeight, { keepMounted: editors, onScrollAway });
  const activeId = (!anchor ? turns.at(-1)?.id : rows[activeIndex]?.turnId) || turns[0]?.id || '';

  useEffect(() => {
    const protectedIds = new Set(visibleIds.split('|'));
    if (anchor) protectedIds.add(anchor.id);
    compactHistory(chatId, protectedIds);
  }, [chatId, visibleIds, anchor?.id, messages.length, loading, page]);

  useImperativeHandle(ref, () => ({ scrollToBottom: () => scrollTo(null) }), [scrollTo]);

  useEffect(() => {
    if (!highlight) return;
    const timer = window.setTimeout(() => setHighlight(null), 1150);
    return () => window.clearTimeout(timer);
  }, [highlight]);

  const jump = async (turn: ChatTurnItem) => {
    const seq = ++navigation.current;
    if (turn.before && !(await loadPage(chatId, turn.before))) return;
    if (seq !== navigation.current) return;
    scrollTo(turn.id);
    setHighlight(turn.id);
  };

  return (
    <>
      <ChatTurnNavigator turns={turns} activeId={activeId} onJump={jump} />
      <div ref={container} onScroll={onScroll} style={{ overflowAnchor: 'none' }}
        className="flex-1 overflow-y-auto px-3.5 pt-6 pb-8 sm:px-6 sm:pt-8 sm:pb-10">
        <div className="mx-auto max-w-[780px] pb-6">
          <div ref={list} className="flow-root">
            {items.map(({ row, gap }) => (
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
            ))}
            <div aria-hidden="true" style={{ height: trailing }} />
          </div>
        </div>
      </div>
    </>
  );
}
