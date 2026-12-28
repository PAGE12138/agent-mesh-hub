import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CodexChildSession, DelegationRecord, DelegationSummary, QueuedRun } from '@agenthub/shared';
import { api } from '../api';
import { useAppStore } from '../store';
import { filterMesh, hasMeshBody, type MeshFilters } from './mesh';

type Query = Parameters<typeof api.getChatDelegations>[1];

interface History {
  nativeChild?: CodexChildSession;
  query: Query;
  records: Map<string, DelegationRecord>;
  matches?: Set<string>;
  before?: string;
  loading: boolean;
  failed: boolean;
}

// SQLite owns page boundaries. The directory owns ordering and counts, even
// when an older active task or a direct jump sits outside the contiguous pages.
export function meshPageView(
  directory: DelegationSummary[], records: ReadonlyMap<string, DelegationRecord>,
  live: DelegationRecord[], names: Map<string, string>, waiting: Record<string, QueuedRun>,
  filter: MeshFilters, matches?: ReadonlySet<string>,
) {
  const updates = new Map(live.map(d => [d.id, d]));
  const rows = directory.map(summary => {
    const update = updates.get(summary.id);
    if (update?.status === summary.status) return update;
    const record = records.get(summary.id);
    // A delayed GET may have seen the task before its terminal SSE event.
    return record && record.status === summary.status ? record : summary;
  });
  const { results, counts } = filterMesh(rows, names, waiting, filter, matches);
  return { results: results.filter(hasMeshBody), counts };
}

export function useMeshHistory(
  chatId: string, kind: Query['kind'], filter: MeshFilters, focus: string | undefined,
  directory: DelegationSummary[], live: DelegationRecord[], names: Map<string, string>,
  waiting: Record<string, QueuedRun>,
  childId?: string,
) {
  const paged = useAppStore(s => s.activeChatId === chatId && s.delegationIndex !== null);
  const revision = useAppStore(s => s.delegationRevision);
  // Old terminal SSE entries belong to the pager. Only pin work that was
  // active on entry, or that arrived while the dialog was open.
  const [archived] = useState(() => new Set(live.filter(d => d.status !== 'running').map(d => d.id)));
  const updates = useMemo(() => paged ? live.filter(d => !archived.has(d.id)) : live, [paged, archived, live]);
  const { nodeId, status } = filter;
  const q = filter.query.trim();
  const query = useMemo(() => ({
    kind, nodeId, status, q, childId, focus: !q && !nodeId && status === 'all' ? focus : undefined,
  }), [kind, nodeId, status, q, focus, childId]);
  const [history, setHistory] = useState<History>(() => ({
    query, records: new Map(), loading: paged, failed: false,
  }));
  const request = useRef<AbortController | null>(null);
  const fetchPage = useCallback(async (before?: string) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setHistory(prev => ({
      ...(prev.query === query ? prev : { query, records: new Map() }), loading: true, failed: false,
    }));
    try {
      const page = await api.getChatDelegations(chatId, { ...query, before }, controller.signal);
      if (controller.signal.aborted) return;
      setHistory(prev => {
        if (prev.query !== query) return prev;
        const records = new Map(prev.records);
        // Reconnecting refreshes the head. If it still overlaps loaded pages,
        // keep the oldest cursor so the next click actually advances.
        const overlap = !before && page.delegations.some(d => prev.records.has(d.id));
        for (const d of page.delegations) records.set(d.id, d);
        if (page.focus) records.set(page.focus.id, page.focus);
        return {
          query, records, loading: false, failed: false,
          nativeChild: before ? prev.nativeChild : page.nativeChild,
          before: overlap && prev.before ? prev.before : page.nextBefore ?? undefined,
          matches: before ? prev.matches : new Set(page.matchIds),
        };
      });
    } catch {
      if (!controller.signal.aborted) setHistory(prev => ({ ...prev, before, loading: false, failed: true }));
    }
  }, [chatId, query]);

  useEffect(() => {
    if (!paged) return;
    const timer = window.setTimeout(() => void fetchPage(), q ? 180 : 0);
    return () => {
      window.clearTimeout(timer);
      request.current?.abort();
    };
  }, [fetchPage, paged, q, revision]);

  const current = history.query === query ? history : undefined;
  const view = useMemo(() => meshPageView(directory, current?.records ?? new Map(), updates, names, waiting,
    filter, current?.matches), [directory, current?.records, current?.matches, updates, names, waiting, filter]);
  const loading = paged && (!current || current.loading);
  const failed = Boolean(paged && current?.failed);
  const more = Boolean(paged && current?.before && view.results.length < view.counts[status]);
  return { ...view, nativeChild: current?.nativeChild, loading, failed, more, load: () => void fetchPage(current?.before) };
}
