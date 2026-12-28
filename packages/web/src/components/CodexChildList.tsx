import { ChevronRight, GitBranch, Loader2, MessageSquarePlus } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  childStatus, mergeNativeChild, nativeChildId,
  type ChatMessageRecord, type CodexChildSession, type NativeChildSummary, type QueuedRun,
} from '@agenthub/shared';
import { api } from '../api';
import { meshStatus, type ManualChild } from '../lib/mesh';
import { MeshStatusLabel } from './MeshNavigation';
import { AgentIcon } from './AgentIcon';

const labels = {
  pending: '启动中', running: '运行中', completed: '已完成', failed: '失败',
  interrupted: '已中断', closed: '已关闭', unknown: '未确认',
};

type ChildRow = CodexChildSession & { key: string; ts: number; nodeId: string; archived: boolean };

export function collectCodexChildren(messages: ChatMessageRecord[] = [], index: NativeChildSummary[] = []) {
  const rows = new Map<string, ChildRow>();
  const add = (child: CodexChildSession, nodeId: string, ts: number, archived: boolean) => {
    const key = nativeChildId(nodeId, child);
    const old = rows.get(key);
    rows.set(key, {
      ...mergeNativeChild(old, child), key, nodeId, ts: old?.ts ?? ts, archived: archived || !!old?.archived,
    });
  };
  const visit = (message: ChatMessageRecord) => {
    if (message.agent !== 'codex' || message.role !== 'assistant') return;
    for (const step of message.steps) {
      const child = step.codexChild;
      if (child) add({ ...child, status: childStatus(child, message.status) }, message.nodeId, step.ts ?? message.createdAt, false);
    }
  };
  // Older pages can load in any order. Substitute their bodies in place so
  // an earlier snapshot never overrides a newer, still-unloaded update.
  const loaded = index.length ? new Map(messages.map(m => [m.id, m])) : undefined;
  const visited = new Set<string>();
  for (const { messageId, nodeId, ts, ...child } of index) {
    const message = loaded?.get(messageId);
    if (!message) add(child, nodeId, ts, true);
    else if (!visited.has(messageId)) {
      visit(message);
      visited.add(messageId);
    }
  }
  for (const message of messages) if (!visited.has(message.id)) visit(message);
  return [...rows.values()].sort((left, right) => right.ts - left.ts);
}

function ChildDetails({ child }: { child: CodexChildSession }) {
  return (
    <div className="space-y-3 px-3 pt-1 pb-4 text-sm leading-6 whitespace-pre-wrap text-zinc-300 select-text [overflow-wrap:anywhere] sm:pl-8">
      {child.prompt && <p>{child.prompt}</p>}
      <p className="ovis-tonal-well rounded-xl p-3">{child.result || '暂无回传内容'}</p>
      <p className="text-xs text-zinc-500">{[child.path, child.threadId].filter(Boolean).join(' · ')}</p>
    </div>
  );
}

function ArchivedDetails({ chatId, childId }: { chatId: string; childId: string }) {
  const [child, setChild] = useState<CodexChildSession | null>();
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setChild(undefined);
    void api.getChatDelegations(chatId, {
      childId, kind: 'chat', q: '', nodeId: null, status: 'all',
    }, controller.signal).then(page => {
      if (!controller.signal.aborted) setChild(page.nativeChild ?? null);
    }).catch(() => {
      if (!controller.signal.aborted) setChild(null);
    });
    return () => controller.abort();
  }, [chatId, childId, retry]);
  if (child) return <ChildDetails child={child} />;
  return child === null
    ? <button type="button" className="ovis-ghost-pill m-2 h-8 shrink-0 cursor-pointer whitespace-nowrap px-3 text-xs text-sky-400"
        onClick={() => setRetry(value => value + 1)}>重新加载原始记录</button>
    : <Loader2 aria-label="正在加载" className="m-3 h-4 w-4 animate-spin text-zinc-500" />;
}

export function CodexChildList({ chatId, rows, manual = [], waiting, onOpen, codexNodeId, onPrepare, onOlder, loading }: {
  chatId: string;
  rows: ReturnType<typeof collectCodexChildren>;
  codexNodeId?: string;
  manual?: ManualChild[];
  waiting?: Record<string, QueuedRun>;
  onOpen?: (id?: string) => void;
  onPrepare?: () => void;
  onOlder?: () => void;
  loading?: boolean;
}) {
  const [expanded, setExpanded] = useState(new Set<string>());
  return (
    <section aria-label="子对话列表" className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-4 sm:px-6">
      <div className="mx-auto max-w-3xl">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          {onOpen && <button type="button" onClick={() => onOpen()}
            className="ovis-active-chip inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-xs">
            <MessageSquarePlus className="h-3.5 w-3.5" />新建子对话
          </button>}
          {onPrepare && <button type="button" onClick={onPrepare} title="在主对话草稿中插入 /parallel"
            className="ovis-pill-surface inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-xs text-zinc-300">
            <GitBranch className="h-3.5 w-3.5" />并行任务
          </button>}
        </div>
        {!rows.length && !manual.length && <p className="py-12 text-center text-xs text-zinc-500">暂无子对话记录</p>}
        {manual.map(({ id, title, latest, count, hasDraft }) => (
          <button key={id} type="button" onClick={() => onOpen?.(id)}
            className="flex w-full shrink-0 cursor-pointer items-center gap-2 rounded-lg px-2 py-3 text-left whitespace-nowrap hover:bg-zinc-500/5">
            <ChevronRight className="h-4 w-4 shrink-0 text-zinc-500" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm text-zinc-100">{title}</span>
              {latest && <span className="mt-1 block truncate text-xs text-zinc-500">
                {[latest.toAgent, latest.model, latest.reasoningEffort, `${count} 轮`, new Date(latest.startedAt).toLocaleString()].filter(Boolean).join(' · ')}
              </span>}
            </span>
            {hasDraft && <span className="text-xs text-sky-400">草稿</span>}
            {latest && <MeshStatusLabel status={meshStatus(latest, waiting)} />}
          </button>
        ))}
        {!!rows.length && <h3 className="mt-5 flex items-center gap-2 text-sm font-medium text-zinc-200"><AgentIcon agent="codex" />Codex 并行记录</h3>}
        {rows.map(child => (
          <div key={child.key} className="relative border-b border-zinc-500/15 py-1">
          <details className="group" onToggle={event => {
            const open = event.currentTarget.open;
            setExpanded(previous => {
              const next = new Set(previous);
              if (open) next.add(child.key);
              else next.delete(child.key);
              return next;
            });
          }}>
            <summary className="flex cursor-pointer list-none items-center gap-2 rounded-lg px-2 py-3 pr-24 hover:bg-zinc-500/5">
              <ChevronRight className="h-4 w-4 shrink-0 text-zinc-500 group-open:rotate-90" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm text-zinc-100">{child.prompt || child.path || child.threadId}</span>
                <span className="mt-1 block truncate text-xs text-zinc-500">{[child.model, new Date(child.ts).toLocaleString(), child.result].filter(Boolean).join(' · ')}</span>
              </span>
              <span className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs ${
                child.status === 'failed' ? 'text-red-400' : child.status === 'completed' ? 'text-emerald-500' : 'text-zinc-400'
              }`}>
                {(child.status === 'pending' || child.status === 'running') && <Loader2 className="h-3 w-3 animate-spin" />}
                {labels[child.status]}
              </span>
            </summary>
            {child.archived
              ? expanded.has(child.key) && <ArchivedDetails chatId={chatId} childId={child.key} />
              : <ChildDetails child={child} />}
          </details>
          {onOpen && <button type="button" onClick={() => onOpen(child.key)}
            disabled={child.status === 'pending' || child.status === 'running' || child.nodeId !== codexNodeId}
            title={child.nodeId !== codexNodeId ? '请切回原设备和 Codex' : '继续对话'}
            className="ovis-active-chip absolute top-5 right-1 inline-flex h-8 shrink-0 cursor-pointer items-center whitespace-nowrap rounded-lg px-3 text-xs disabled:cursor-default disabled:opacity-45">
            继续对话
          </button>}
          </div>
        ))}
        {onOlder && <button type="button" disabled={loading} onClick={onOlder}
          className="ovis-ghost-pill mx-auto mt-4 block h-8 shrink-0 cursor-pointer whitespace-nowrap rounded-lg px-3 text-xs text-zinc-400">
          {loading ? '正在加载' : '加载更早记录'}
        </button>}
      </div>
    </section>
  );
}
