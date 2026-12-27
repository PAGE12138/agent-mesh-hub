import { useCallback, useEffect, useMemo, useState } from 'react';
import { Loader2, Play, Plus, RefreshCw, Square, Workflow, X } from 'lucide-react';
import type { AgentType, TaskGraphPlan, TaskGraphNode } from '@agenthub/shared';
import { api } from '../api';
import { useAppStore } from '../store';
import { AgentIcon } from './AgentIcon';

const statusLabel: Record<TaskGraphPlan['status'] | TaskGraphNode['status'], string> = {
  draft: '草稿', running: '运行中', done: '完成', error: '有失败', stopped: '已停止',
  pending: '等待依赖', skipped: '已跳过', blocked: '已阻塞',
};
const statusClass: Record<string, string> = {
  draft: 'text-zinc-400 bg-zinc-400/10', pending: 'text-amber-300 bg-amber-400/10', running: 'text-sky-300 bg-sky-400/10',
  done: 'text-emerald-300 bg-emerald-400/10', error: 'text-red-300 bg-red-400/10', stopped: 'text-zinc-400 bg-zinc-400/10',
  skipped: 'text-zinc-400 bg-zinc-400/10', blocked: 'text-red-300 bg-red-400/10',
};

function Status({ value }: { value: string }) {
  return <span className={`shrink-0 rounded-md px-1.5 py-0.5 text-[11px] ${statusClass[value] || statusClass.draft}`}>{statusLabel[value as keyof typeof statusLabel] || value}</span>;
}

export function TaskGraphPanel({ chatId, onClose }: { chatId: string; onClose: () => void }) {
  const nodes = useAppStore(s => s.nodes);
  const showToast = useAppStore(s => s.showToast);
  const [plans, setPlans] = useState<TaskGraphPlan[]>([]);
  const [selectedId, setSelectedId] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState('新任务图');
  const [graphJson, setGraphJson] = useState('[]');
  const [submitting, setSubmitting] = useState(false);
  const [stopping, setStopping] = useState(false);
  const selected = plans.find(p => p.id === selectedId) || plans[0];

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setRefreshing(true);
    try {
      const result = await api.listTaskGraphPlans(chatId);
      setPlans(result.plans);
      setSelectedId(current => current && result.plans.some(p => p.id === current) ? current : result.plans[0]?.id);
    } catch (error) {
      if (!quiet) showToast(`任务图加载失败 · ${(error as Error).message}`);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [chatId, showToast]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!plans.some(p => p.status === 'running')) return;
    const timer = window.setInterval(() => void load(true), 1200);
    return () => window.clearInterval(timer);
  }, [load, plans]);

  const nodeNames = useMemo(() => new Map(nodes.map(n => [n.id, n.name])), [nodes]);
  const create = async () => {
    setSubmitting(true);
    try {
      const parsed = JSON.parse(graphJson) as unknown;
      if (!Array.isArray(parsed)) throw new Error('节点 JSON 必须是数组');
      const result = await api.createTaskGraphPlan(chatId, {
        title: title.trim() || '新任务图',
        autoStart: true,
        nodes: parsed as Array<{
          id: string; title?: string; prompt: string; targetNodeId: string; targetAgent?: AgentType;
          cwd?: string; model?: string; dependsOn?: string[];
          condition?: { taskId: string; status: 'done' | 'error' | 'skipped' | 'blocked' } | null;
        }>,
      });
      setPlans(previous => [result.plan, ...previous.filter(p => p.id !== result.plan.id)]);
      setSelectedId(result.plan.id);
      setCreating(false);
      showToast('任务图已启动');
    } catch (error) {
      showToast(`创建任务图失败 · ${(error as Error).message}`);
    } finally {
      setSubmitting(false);
    }
  };
  const stop = async () => {
    if (!selected || stopping) return;
    setStopping(true);
    try {
      const result = await api.stopTaskGraphPlan(selected.id);
      setPlans(previous => previous.map(plan => plan.id === result.plan.id ? result.plan : plan));
      showToast('任务图已停止');
    } catch (error) {
      showToast(`停止任务图失败 · ${(error as Error).message}`);
    } finally {
      setStopping(false);
    }
  };
  const restart = async () => {
    if (!selected) return;
    try {
      const result = await api.startTaskGraphPlan(selected.id);
      setPlans(previous => previous.map(plan => plan.id === result.plan.id ? result.plan : plan));
    } catch (error) {
      showToast(`启动任务图失败 · ${(error as Error).message}`);
    }
  };

  return (
    <section className="flex min-h-0 flex-1 flex-col" aria-label="任务依赖图">
      <header className="flex shrink-0 items-center gap-2 border-b border-white/[0.07] px-3 py-2.5 sm:px-5">
        <Workflow className="h-4 w-4 shrink-0 text-sky-400" />
        <h3 className="min-w-0 flex-1 text-sm font-semibold text-zinc-100">任务依赖图</h3>
        <button type="button" aria-label="刷新任务图" title="刷新任务图" onClick={() => void load()} disabled={refreshing}
          className="ovis-ghost-pill inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center whitespace-nowrap rounded-lg text-zinc-400 hover:text-zinc-100 disabled:opacity-45">
          <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
        </button>
        <button type="button" aria-label="新建任务图" title="新建任务图" onClick={() => setCreating(v => !v)}
          className={`inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center whitespace-nowrap rounded-lg ${creating ? 'ovis-active-chip' : 'ovis-ghost-pill text-zinc-300'}`}>
          <Plus className="h-4 w-4" />
        </button>
        <button type="button" aria-label="返回协同脉络" onClick={onClose}
          className="ovis-ghost-pill inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center whitespace-nowrap rounded-lg text-zinc-400 hover:text-zinc-100">
          <X className="h-4 w-4" />
        </button>
      </header>
      {creating && (
        <div className="shrink-0 space-y-2 border-b border-white/[0.07] px-3 py-3 sm:px-5">
          <input value={title} onChange={e => setTitle(e.target.value)} aria-label="任务图标题" placeholder="任务图标题"
            className="ovis-input h-9 w-full rounded-lg px-3 text-sm outline-none" />
          <textarea value={graphJson} onChange={e => setGraphJson(e.target.value)} aria-label="任务节点 JSON"
            placeholder='[{"id":"research","prompt":"...","targetNodeId":"node-id","dependsOn":[]}]'
            className="ovis-input min-h-28 w-full resize-y rounded-lg px-3 py-2 font-mono text-xs leading-5 outline-none" />
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-[11px] text-zinc-500">设备 ID：{nodes.map(n => `${n.name}=${n.id}`).join(' · ') || '暂无设备'}</span>
            <button type="button" onClick={() => void create()} disabled={submitting}
              className="ovis-active-chip inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-lg px-3 text-xs disabled:opacity-45">
              {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}启动
            </button>
          </div>
        </div>
      )}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        {loading ? <div className="flex flex-1 items-center justify-center text-zinc-500"><Loader2 className="h-5 w-5 animate-spin" /></div> : !plans.length ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center text-xs text-zinc-500"><Workflow className="h-7 w-7" />暂无任务图</div>
        ) : (
          <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[230px_minmax(0,1fr)]">
            <div className="border-b border-white/[0.07] p-2 lg:border-b-0 lg:border-r">
              {plans.map(plan => (
                <button key={plan.id} type="button" aria-pressed={selected?.id === plan.id} onClick={() => setSelectedId(plan.id)}
                  className={`mb-1 flex w-full min-w-0 items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs ${selected?.id === plan.id ? 'ovis-active-chip' : 'text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-100'}`}>
                  <span className="min-w-0 flex-1 truncate">{plan.title}</span><Status value={plan.status} />
                </button>
              ))}
            </div>
            {selected && <div className="min-w-0 space-y-3 p-3 sm:p-5">
              <div className="flex flex-wrap items-center gap-2">
                <h4 className="min-w-0 flex-1 truncate text-sm font-semibold text-zinc-100">{selected.title}</h4>
                <Status value={selected.status} />
                {selected.status === 'running' && <button type="button" onClick={() => void stop()} disabled={stopping}
                  className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-lg bg-red-500/15 px-2 text-[11px] text-red-300 disabled:opacity-45"><Square className="h-3 w-3 fill-current" />{stopping ? '停止中' : '停止'}</button>}
                {(selected.status === 'draft' || selected.status === 'stopped' || selected.status === 'error') && <button type="button" onClick={() => void restart()}
                  className="ovis-ghost-pill inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-lg px-2 text-[11px] text-sky-400"><Play className="h-3 w-3" />启动</button>}
              </div>
              <div className="space-y-2">
                {selected.nodes.map(node => <TaskNodeCard key={node.id} node={node} nodeName={nodeNames.get(node.targetNodeId) || node.targetNodeId} />)}
              </div>
              {selected.resultText && <pre className="ovis-tonal-well max-h-56 overflow-auto whitespace-pre-wrap rounded-xl p-3 text-xs leading-5 text-zinc-300">{selected.resultText}</pre>}
              {selected.error && <div className="rounded-lg bg-red-400/10 px-3 py-2 text-xs text-red-300">{selected.error}</div>}
            </div>}
          </div>
        )}
      </div>
    </section>
  );
}

function TaskNodeCard({ node, nodeName }: { node: TaskGraphNode; nodeName: string }) {
  return <article className="ovis-tonal-well rounded-xl p-3">
    <div className="flex min-w-0 items-center gap-2">
      <AgentIcon agent={node.targetAgent} className="h-4 w-4 shrink-0" />
      <span className="min-w-0 flex-1 truncate text-xs font-medium text-zinc-100">{node.title}</span>
      <code className="shrink-0 text-[10px] text-zinc-500">{node.id}</code><Status value={node.status} />
    </div>
    <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-zinc-500">
      <span>{nodeName} / {node.targetAgent}</span>
      {node.dependsOn.length > 0 && <span>前置：{node.dependsOn.join('、')}</span>}
      {node.condition && <span>条件：{node.condition.taskId}={statusLabel[node.condition.status]}</span>}
    </div>
    {node.error && <div className="mt-1.5 text-xs text-red-300">{node.error}</div>}
    {node.resultText && <div className="mt-1.5 line-clamp-3 whitespace-pre-wrap text-xs leading-5 text-zinc-300">{node.resultText}</div>}
  </article>;
}
