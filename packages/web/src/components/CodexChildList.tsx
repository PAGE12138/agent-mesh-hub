import { ChevronRight, GitBranch, Loader2 } from 'lucide-react';
import type { ChatMessageRecord, CodexChildSession } from '@agenthub/shared';
import { AgentIcon } from './AgentIcon';

const labels = {
  pending: '启动中', running: '运行中', completed: '已完成', failed: '失败',
  interrupted: '已中断', closed: '已关闭', unknown: '未确认',
};

export function collectCodexChildren(messages: ChatMessageRecord[] = []) {
  const rows = new Map<string, CodexChildSession & { key: string; ts: number }>();
  for (const message of messages) {
    if (message.agent !== 'codex' || message.role !== 'assistant') continue;
    for (const step of message.steps) {
      const child = step.codexChild;
      if (!child) continue;
      const key = JSON.stringify([message.nodeId, child.parentThreadId, child.threadId]);
      const old = rows.get(key);
      const stale = message.status !== 'streaming' && (child.status === 'pending' || child.status === 'running');
      rows.set(key, {
        ...child, key, ts: old?.ts ?? step.ts, path: child.path || old?.path, model: child.model || old?.model,
        prompt: old?.prompt || child.prompt, result: child.result || old?.result,
        status: stale ? 'unknown' : child.status === 'closed' && old && ['completed', 'failed', 'interrupted'].includes(old.status)
          ? old.status : child.status,
      });
    }
  }
  return [...rows.values()].sort((left, right) => right.ts - left.ts);
}

export function CodexChildList({ rows, onPrepare, onOlder, loading }: {
  rows: ReturnType<typeof collectCodexChildren>;
  onPrepare?: () => void;
  onOlder?: () => void;
  loading?: boolean;
}) {
  return (
    <section aria-label="Codex 子对话" className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-4 sm:px-6">
      <div className="mx-auto max-w-3xl">
        <div className="mb-3 flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-sm font-medium text-zinc-200"><AgentIcon agent="codex" />Codex</h3>
          {onPrepare && <button type="button" onClick={onPrepare} title="在主对话草稿中插入 /parallel"
            className="ovis-active-chip inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-xs">
            <GitBranch className="h-3.5 w-3.5" />并行任务
          </button>}
        </div>
        {!rows.length && <p className="py-12 text-center text-xs text-zinc-500">暂无子对话记录</p>}
        {rows.map(child => (
          <details key={child.key} className="group border-b border-zinc-500/15 py-1">
            <summary className="flex cursor-pointer list-none items-center gap-2 rounded-lg px-2 py-3 hover:bg-zinc-500/5">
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
            <div className="space-y-3 px-3 pt-1 pb-4 text-sm leading-6 whitespace-pre-wrap text-zinc-300 select-text [overflow-wrap:anywhere] sm:pl-8">
              {child.prompt && <p>{child.prompt}</p>}
              <p className="ovis-tonal-well rounded-xl p-3">{child.result || '暂无回传内容'}</p>
              <p className="text-xs text-zinc-500">{[child.path, child.threadId].filter(Boolean).join(' · ')}</p>
            </div>
          </details>
        ))}
        {onOlder && <button type="button" disabled={loading} onClick={onOlder}
          className="ovis-ghost-pill mx-auto mt-4 block h-8 shrink-0 cursor-pointer whitespace-nowrap rounded-lg px-3 text-xs text-zinc-400">
          {loading ? '正在加载' : '加载更早记录'}
        </button>}
      </div>
    </section>
  );
}
