import { isComposing } from '../lib/keyboard';
import { memo, useLayoutEffect, useMemo, useRef } from 'react';
import { ArrowRight, CheckCircle2, Hourglass, Loader2, Monitor, Search, Square, User, X, XCircle } from 'lucide-react';
import type { DelegationRecord, DelegationSummary, NodeRecord, QueuedRun } from '@agenthub/shared';
import {
  isSshCommandDelegation, meshRoutes, meshStatus, type MeshFilters, type MeshStatus,
} from '../lib/mesh';

const statuses = {
  running: { label: '运行中', ink: 'text-sky-400', Icon: Loader2 },
  queued: { label: '排队中', ink: 'text-amber-400', Icon: Hourglass },
  error: { label: '失败', ink: 'text-red-400', Icon: XCircle },
  stopped: { label: '已停止', ink: 'text-zinc-400', Icon: Square },
  done: { label: '已完成', ink: 'text-emerald-400', Icon: CheckCircle2 },
};

export function MeshStatusLabel({ status }: { status: MeshStatus }) {
  const { Icon, label, ink } = statuses[status];
  return (
    <span className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-[11px] ${ink}`}>
      <Icon className={`h-3 w-3 ${status === 'running' ? 'animate-spin' : ''}`} />
      {label}
    </span>
  );
}

interface MeshListProps<T = DelegationRecord> {
  rows: T[];
  names: Map<string, string>;
  waiting: Record<string, QueuedRun>;
}

const IndexRow = memo(function IndexRow({ d, route, active, status, onJump }: {
  d: DelegationRecord;
  route: string;
  active: boolean;
  status: MeshStatus;
  onJump: (id: string) => void;
}) {
  const prompt = isSshCommandDelegation(d) ? d.prompt.slice(6) : d.prompt;
  return (
    <button type="button" onClick={() => onJump(d.id)} aria-current={active ? 'step' : undefined} tabIndex={active ? 0 : -1}
      className={`block w-full shrink-0 cursor-pointer whitespace-nowrap rounded-xl px-3 py-2.5 text-left transition-colors ${
        active ? 'ovis-active-row' : 'ovis-ghost-pill'
      }`}>
      <span className="flex min-w-0 items-center gap-2">
        <span className={`flex-1 truncate text-[12.5px] font-medium ${active ? 'text-sky-400' : 'text-zinc-100'}`}>
          {prompt.slice(0, 120)}
        </span>
        <MeshStatusLabel status={status} />
      </span>
      <span title={route} className="mt-1 block truncate text-[11.5px] text-zinc-400">{route}</span>
    </button>
  );
});

const filters: (MeshStatus | 'all')[] = ['all', 'running', 'queued', 'error', 'stopped', 'done'];

interface PageControl {
  loading: boolean;
  failed: boolean;
  more: boolean;
  load: () => void;
}

export function MeshPageButton({ history }: { history: PageControl }) {
  return (
    <button type="button" disabled={history.loading} onClick={history.load}
      className="ovis-ghost-pill flex h-9 w-full shrink-0 cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-lg text-xs text-sky-400">
      {history.loading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
      {history.failed ? '加载失败，重试' : history.loading ? '正在加载' : '加载更早记录'}
    </button>
  );
}

export const MeshIndex = memo(function MeshIndex({ rows, names, waiting, counts, filter, onFilter, activeId, onJump, mobileOpen, history }: MeshListProps & {
  counts: Record<MeshStatus | 'all', number>;
  filter: MeshFilters;
  onFilter: (filter: MeshFilters) => void;
  activeId?: string;
  onJump: (id: string) => void;
  mobileOpen: boolean;
  history: PageControl;
}) {
  const list = useRef<HTMLDivElement>(null);
  const submit = useRef<MeshFilters | null>(null);
  useLayoutEffect(() => {
    if (history.loading || !submit.current) return;
    if (submit.current === filter && rows.length) onJump(rows[rows.length - 1].id);
    submit.current = null;
  }, [filter, history.loading, onJump, rows]);
  useLayoutEffect(() => {
    const el = list.current;
    const active = el?.querySelector<HTMLElement>('[aria-current]');
    if (el && active && el.clientHeight) active.scrollIntoView({ block: 'nearest' });
  }, [activeId, mobileOpen]);

  return (
    <nav aria-label="协同目录"
      className={`min-h-0 w-full shrink-0 flex-col bg-[var(--ovis-rail)] md:flex md:w-[260px] md:border-r md:border-white/[0.07] lg:w-[288px] ${mobileOpen ? 'flex' : 'hidden'}`}>
      <div className="shrink-0 space-y-2.5 border-b border-white/[0.07] p-3">
        <div className="ovis-tonal-card flex items-center gap-2 rounded-xl px-2.5">
          <Search className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
          <input aria-label="搜索协同记录" maxLength={512} value={filter.query} placeholder="搜索任务、回复或设备"
            onChange={e => onFilter({ ...filter, query: e.target.value })}
            onKeyDown={e => {
              if (isComposing(e.nativeEvent)) return;
              if (e.key === 'Enter') {
                if (history.loading) submit.current = filter;
                else if (rows.length) onJump(rows[rows.length - 1].id);
              }
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                list.current?.querySelector('button')?.focus();
              }
            }}
            className="h-9 min-w-0 flex-1 rounded-lg bg-transparent text-base text-zinc-100 placeholder:text-zinc-500 md:text-xs" />
          {filter.query && (
            <button type="button" aria-label="清除搜索" onClick={() => onFilter({ ...filter, query: '' })}
              className="ovis-ghost-pill flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center whitespace-nowrap rounded-lg text-zinc-400">
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
        <div role="group" aria-label="按状态筛选" className="flex flex-wrap gap-1">
          {filters.map(status => {
            const selected = filter.status === status;
            if (!selected && status !== 'all' && !counts[status]) return null;
            return (
              <button key={status} type="button" aria-pressed={selected}
                onClick={() => onFilter({ ...filter, status: selected ? 'all' : status })}
                className={`inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-[11.5px] ${
                  selected ? 'ovis-active-chip font-medium' : 'ovis-ghost-pill text-zinc-400'
                }`}>
                {status === 'all' ? '全部' : statuses[status].label}
                <span className="tabular-nums">{counts[status]}</span>
              </button>
            );
          })}
        </div>
      </div>
      <div ref={list} className="min-h-0 flex-1 space-y-1 overflow-y-auto overscroll-contain p-2"
        onKeyDown={e => {
          if (!(e.target instanceof HTMLButtonElement)) return;
          const next = e.key === 'ArrowDown' ? e.target.nextElementSibling
            : e.key === 'ArrowUp' ? e.target.previousElementSibling
            : e.key === 'Home' ? e.currentTarget.firstElementChild
            : e.key === 'End' ? e.currentTarget.lastElementChild : null;
          if (next instanceof HTMLButtonElement) {
            e.preventDefault();
            next.focus();
          }
        }}>
        {rows.slice().reverse().map(d => {
          const route = (names.get(d.fromNodeId) || d.fromNodeId) + ' → ' + (names.get(d.toNodeId) || d.toNodeId);
          return <IndexRow key={d.id} d={d} active={activeId === d.id} onJump={onJump}
            route={isSshCommandDelegation(d) ? route : route + ' / ' + d.toAgent} status={meshStatus(d, waiting)} />;
        })}
        {(history.more || history.failed) && <MeshPageButton history={history} />}
        {!rows.length && !history.failed && <div role="status" className="p-4 text-center text-xs text-zinc-500">
          {history.loading ? '正在加载' : '暂无记录'}
        </div>}
      </div>
    </nav>
  );
});

// One branch per actual direction. A shared origin spans its destinations, so
// long names and additional nodes never collide with another branch.
export function MeshTopology({ rows, names, nodes, waiting, nodeId, onPick }: MeshListProps<DelegationSummary> & {
  nodes: NodeRecord[];
  nodeId: string | null;
  onPick: (id: string | null) => void;
}) {
  const routes = useMemo(() => meshRoutes(rows, waiting), [rows, waiting]);
  const devices = useMemo(() => new Map(nodes.map(n => [n.id, n.status])), [nodes]);
  const node = (id: string) => {
    const label = names.get(id) || id;
    const Icon = id === '__user__' ? User : Monitor;
    const status = devices.get(id);
    const state = status === 'online' ? '在线' : status === 'degraded' ? '连接异常' : status === 'offline' ? '离线' : '';
    return (
      <button type="button" title={state ? label + ' · ' + state : label}
        aria-label={'筛选 ' + label} aria-description={state || undefined} aria-pressed={nodeId === id}
        onClick={() => onPick(id === nodeId ? null : id)}
        className={`inline-flex h-8 w-full min-w-0 shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-xs ${
          nodeId === id ? 'ovis-active-chip' : 'ovis-pill-surface text-zinc-200'
        }`}>
        <Icon className={`h-3.5 w-3.5 shrink-0 ${status === 'online' ? 'text-emerald-400' : status === 'degraded' ? 'text-amber-400' : 'text-zinc-400'}`} />
        <span className="truncate">{label}</span>
      </button>
    );
  };
  return (
    <div role="group" aria-label="节点拓扑" className="max-h-[22dvh] shrink-0 space-y-2 overflow-y-auto overscroll-contain border-b border-white/[0.07] px-3 py-3">
      {[...routes].map(([from, targets]) => (
        <div key={from} className="mx-auto grid max-w-2xl grid-cols-[minmax(0,1fr)_minmax(2rem,0.75fr)_minmax(0,1fr)_auto] items-center">
          <div style={{ gridRow: '1 / span ' + targets.size }}>{node(from)}</div>
          {[...targets].map(([to, link], i) => {
            const ink = link.running ? 'text-sky-400' : link.queued ? 'text-amber-400' : 'text-zinc-500';
            const end = i * 40 + 20;
            const mid = targets.size * 20;
            return (
              <div key={to} className="contents">
                <div className={`relative col-start-2 h-10 ${ink}`} style={{ gridRow: i + 1 }}>
                  <svg aria-hidden viewBox={`0 0 100 ${targets.size * 40}`} preserveAspectRatio="none"
                    className="pointer-events-none absolute left-0 w-full" style={{ top: -40 * i, height: targets.size * 40 }}>
                    <path d={`M0 ${mid} C50 ${mid} 50 ${end} 94 ${end}`} stroke="currentColor" fill="none"
                      strokeWidth={link.running ? 1.8 : 1.2} strokeDasharray={link.queued && !link.running ? '4 4' : undefined}
                      vectorEffect="non-scaling-stroke" opacity={link.running || link.queued ? 1 : 0.6} />
                  </svg>
                  <ArrowRight className="absolute top-1/2 right-0 h-3.5 w-3.5 -translate-y-1/2" />
                </div>
                <div className="col-start-3" style={{ gridRow: i + 1 }}>{node(to)}</div>
                <div className={`col-start-4 flex shrink-0 items-center gap-1.5 pl-2 text-[11px] tabular-nums ${ink}`} style={{ gridRow: i + 1 }}>
                  {link.running > 0 && <span className="inline-flex items-center gap-1 text-sky-400" title="运行中"><Loader2 className="h-3 w-3 animate-spin" />{link.running}</span>}
                  {link.queued > 0 && <span className="inline-flex items-center gap-1 text-amber-400" title="排队中"><Hourglass className="h-3 w-3" />{link.queued}</span>}
                  <span className="text-zinc-400">{link.total} 条</span>
                </div>
              </div>
            );
          })}
        </div>
      ))}
      {!rows.length && <div className="text-center text-xs text-zinc-500">暂无节点</div>}
    </div>
  );
}
