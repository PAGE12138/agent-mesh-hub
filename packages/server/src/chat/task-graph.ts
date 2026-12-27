import type {
  AgentType,
  TaskGraphCondition,
  TaskGraphNode,
  TaskGraphPlan,
  TaskGraphNodeStatus,
} from '@agenthub/shared';
import type { HubStore } from '../db/store.js';
import type { SshPoolManager } from '../ssh/node-pool.js';
import { startPeerDelegation } from './delegation-runner.js';
import { runRegistry } from './run-registry.js';
import { hubEvents } from '../events.js';

export interface TaskGraphNodeInput {
  id: string;
  title: string;
  prompt: string;
  targetNodeId: string;
  targetAgent: AgentType;
  cwd?: string;
  model?: string;
  dependsOn?: string[];
  condition?: TaskGraphCondition | null;
}

export class TaskGraphValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TaskGraphValidationError';
  }
}

/** Validate references and detect cycles before anything is persisted or sent. */
export function validateTaskGraph(nodes: TaskGraphNodeInput[]): TaskGraphNodeInput[] {
  if (!nodes.length) throw new TaskGraphValidationError('任务图至少需要一个子任务');
  if (nodes.length > 64) throw new TaskGraphValidationError('任务图最多包含 64 个子任务');
  const ids = new Set<string>();
  for (const node of nodes) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(node.id)) {
      throw new TaskGraphValidationError(`子任务编号无效：${node.id}`);
    }
    if (ids.has(node.id)) throw new TaskGraphValidationError(`子任务编号重复：${node.id}`);
    ids.add(node.id);
    if (!node.prompt.trim()) throw new TaskGraphValidationError(`子任务 ${node.id} 缺少指令`);
  }
  const normalized = nodes.map((node) => ({
    ...node,
    title: node.title.trim() || node.id,
    prompt: node.prompt.trim(),
    cwd: node.cwd?.trim() || '~',
    model: node.model?.trim() || '',
    dependsOn: [...new Set(node.dependsOn || [])],
  }));
  for (const node of normalized) {
    for (const dep of node.dependsOn || []) {
      if (!ids.has(dep)) throw new TaskGraphValidationError(`子任务 ${node.id} 依赖不存在的 ${dep}`);
      if (dep === node.id) throw new TaskGraphValidationError(`子任务 ${node.id} 不能依赖自身`);
    }
    if (node.condition && !node.dependsOn?.includes(node.condition.taskId)) {
      throw new TaskGraphValidationError(`子任务 ${node.id} 的条件必须引用前置依赖`);
    }
    if (node.condition && !ids.has(node.condition.taskId)) {
      throw new TaskGraphValidationError(`子任务 ${node.id} 的条件引用不存在的 ${node.condition.taskId}`);
    }
  }
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const byId = new Map(normalized.map((node) => [node.id, node]));
  const visit = (id: string) => {
    if (visiting.has(id)) throw new TaskGraphValidationError(`任务图存在循环依赖：${id}`);
    if (visited.has(id)) return;
    visiting.add(id);
    for (const dep of byId.get(id)!.dependsOn || []) visit(dep);
    visiting.delete(id);
    visited.add(id);
  };
  normalized.forEach((node) => visit(node.id));
  return normalized;
}

function terminal(status: TaskGraphNodeStatus) {
  return status === 'done' || status === 'error' || status === 'skipped' || status === 'blocked';
}

export type TaskGraphNodeDisposition = 'waiting' | 'ready' | 'skipped' | 'blocked';

export function taskGraphNodeDisposition(
  node: TaskGraphNode,
  byId: Map<string, TaskGraphNode>,
): TaskGraphNodeDisposition {
  const dependencies = node.dependsOn.map((id) => byId.get(id));
  if (dependencies.some((dep) => !dep)) return 'blocked';
  const resolved = dependencies as TaskGraphNode[];
  if (!resolved.every((dep) => terminal(dep.status))) return 'waiting';

  if (node.condition) {
    const branch = byId.get(node.condition.taskId);
    if (!branch) return 'blocked';
    if (branch.status !== node.condition.status) return 'skipped';
    if (resolved.some((dep) => dep.id !== branch.id && dep.status !== 'done')) return 'blocked';
    return 'ready';
  }
  return resolved.some((dep) => dep.status !== 'done') ? 'blocked' : 'ready';
}

function emit(plan: TaskGraphPlan | null) {
  if (plan) hubEvents.broadcast('task-plan.updated', plan);
}

function renderPrompt(prompt: string, dependencies: TaskGraphNode[]) {
  const values = new Map<string, TaskGraphNode>();
  for (const dep of dependencies) values.set(dep.id, dep);
  const rendered = prompt.replace(/\{\{([a-zA-Z0-9_-]{1,64})\.(result|status)\}\}/g, (_all, id: string, key: 'result' | 'status') => {
    const task = values.get(id);
    if (!task) return '';
    return key === 'status' ? task.status : task.resultText.slice(0, 12_000);
  });
  if (!dependencies.length) return rendered;
  const context = dependencies.map((dep) =>
    `- ${dep.id} (${dep.status})${dep.resultText ? `\n${dep.resultText.slice(0, 12_000)}` : ''}`,
  ).join('\n');
  return `${rendered}\n\n<task_dependencies>\n${context}\n</task_dependencies>`;
}

interface ActivePlan {
  ctrl: AbortController;
  running: Map<string, Promise<void>>;
}

const interruptedPlanMessage = 'Hub 在任务执行中重启，远端结果可能不确定；重跑前请确认是否已产生副作用';

export function recoverInterruptedTaskGraphPlans(store: HubStore) {
  const recovered: string[] = [];
  for (const plan of store.listRunningTaskGraphPlans()) {
    for (const node of plan.nodes) {
      if (node.status === 'running') {
        store.updateTaskGraphNode(node.id, {
          status: 'error', error: interruptedPlanMessage, finishedAt: Date.now(),
        });
      }
    }
    store.updateTaskGraphPlan(plan.id, { status: 'stopped', error: interruptedPlanMessage });
    recovered.push(plan.id);
  }
  return recovered;
}

/** A small persisted DAG scheduler layered on top of the existing peer runner. */
export class TaskGraphRunner {
  private readonly active = new Map<string, ActivePlan>();

  constructor(private readonly store: HubStore, private readonly pools: SshPoolManager) {
    recoverInterruptedTaskGraphPlans(store);
  }

  start(planId: string): TaskGraphPlan | null {
    const plan = this.store.getTaskGraphPlan(planId);
    if (!plan) return null;
    const existing = this.active.get(planId);
    if (existing) return plan;
    if (plan.status === 'done') return plan;
    if (plan.status === 'stopped' || plan.status === 'error') {
      for (const node of plan.nodes) {
        if (node.status === 'done') continue;
        this.store.updateTaskGraphNode(node.id, {
          status: 'pending', delegationId: null, resultText: '', error: null,
          startedAt: null, finishedAt: null,
        });
      }
    }
    const ctrl = new AbortController();
    this.active.set(planId, { ctrl, running: new Map() });
    const running = this.store.updateTaskGraphPlan(planId, { status: 'running', error: null });
    emit(running);
    void this.pump(planId);
    return running;
  }

  stop(planId: string): TaskGraphPlan | null {
    const active = this.active.get(planId);
    active?.ctrl.abort();
    const plan = this.store.getTaskGraphPlan(planId);
    if (!plan) return null;
    for (const node of plan.nodes) {
      if (node.delegationId && node.status === 'running') runRegistry.abortDelegation(node.delegationId);
      if (node.status === 'pending') this.store.updateTaskGraphNode(node.id, {
        status: 'skipped', error: '任务图已停止', finishedAt: Date.now(),
      });
      else if (node.status === 'running') this.store.updateTaskGraphNode(node.id, {
        status: 'error', error: '任务图已停止', finishedAt: Date.now(),
      });
    }
    const stopped = this.store.updateTaskGraphPlan(planId, { status: 'stopped', error: '任务图已手动停止' });
    this.active.delete(planId);
    emit(stopped);
    return stopped;
  }

  stopAll() {
    for (const id of this.active.keys()) this.stop(id);
  }

  private async pump(planId: string) {
    const active = this.active.get(planId);
    if (!active) return;
    try {
      while (!active.ctrl.signal.aborted) {
        const plan = this.store.getTaskGraphPlan(planId);
        if (!plan || plan.status !== 'running') return;
        const byId = new Map(plan.nodes.map((node) => [node.id, node]));
        let changed = false;
        const ready: TaskGraphNode[] = [];
        for (const node of plan.nodes) {
          if (node.status !== 'pending') continue;
          const disposition = taskGraphNodeDisposition(node, byId);
          if (disposition === 'blocked') {
            this.store.updateTaskGraphNode(node.id, { status: 'blocked', error: '前置任务未成功完成或依赖不存在', finishedAt: Date.now() });
            changed = true;
            continue;
          }
          if (disposition === 'waiting') continue;
          if (disposition === 'skipped') {
            this.store.updateTaskGraphNode(node.id, { status: 'skipped', error: '条件分支未满足', finishedAt: Date.now() });
            changed = true;
            continue;
          }
          ready.push(node);
        }
        if (changed) {
          emit(this.store.getTaskGraphPlan(planId));
          continue;
        }
        for (const node of ready) {
          const current = this.store.getTaskGraphNode(node.id);
          if (!current || current.status !== 'pending') continue;
          const started = this.store.updateTaskGraphNode(node.id, { status: 'running', startedAt: Date.now(), error: null });
          if (!started) continue;
          const taskPromise = this.launch(planId, started, byId, active.ctrl.signal);
          active.running.set(node.id, taskPromise);
          void taskPromise.finally(() => active.running.delete(node.id));
        }
        if (active.running.size === 0) {
          const latest = this.store.getTaskGraphPlan(planId);
          if (!latest) return;
          const pending = latest.nodes.some((node) => node.status === 'pending');
          const failed = latest.nodes.some((node) => node.status === 'error' || node.status === 'blocked');
          if (pending) {
            const blocked = latest.nodes.filter((node) => node.status === 'pending');
            for (const node of blocked) this.store.updateTaskGraphNode(node.id, {
              status: 'blocked', error: '无法满足任务依赖', finishedAt: Date.now(),
            });
          }
          const finished = this.store.getTaskGraphPlan(planId);
          if (finished) {
            const output = finished.nodes.map((node) => `### ${node.title} (${node.id}) · ${node.status}\n${node.resultText || node.error || '(无输出)'}`).join('\n\n');
            const done = this.store.updateTaskGraphPlan(planId, {
              status: failed || pending ? 'error' : 'done',
              resultText: output,
              error: failed || pending ? '部分子任务未成功完成' : null,
            });
            emit(done);
          }
          return;
        }
        await Promise.race(active.running.values());
        emit(this.store.getTaskGraphPlan(planId));
      }
    } catch (error) {
      const failed = this.store.updateTaskGraphPlan(planId, {
        status: 'error', error: error instanceof Error ? error.message : String(error),
      });
      emit(failed);
    } finally {
      if (this.active.get(planId) === active) this.active.delete(planId);
    }
  }

  private async launch(planId: string, node: TaskGraphNode, byId: Map<string, TaskGraphNode>, signal: AbortSignal) {
    const plan = this.store.getTaskGraphPlan(planId);
    const conv = plan ? this.store.getConversation(plan.conversationId) : null;
    const target = this.store.getNode(node.targetNodeId);
    if (!plan || !conv || !target) {
      this.store.updateTaskGraphNode(node.id, { status: 'error', error: '目标设备或对话不存在', finishedAt: Date.now() });
      return;
    }
    try {
      signal.throwIfAborted();
      const dependencies = node.dependsOn.map((id) => byId.get(id)).filter(Boolean) as TaskGraphNode[];
      const handle = startPeerDelegation({
        store: this.store,
        pools: this.pools,
        conversationId: plan.conversationId,
        parentMessageId: plan.parentMessageId || this.store.getLatestMessageId(plan.conversationId, 'assistant') || '',
        fromNodeId: '__user__',
        fromAgent: conv.agent,
        targetNode: target,
        targetAgent: node.targetAgent,
        prompt: renderPrompt(node.prompt, dependencies),
        cwd: node.cwd,
        model: node.model || undefined,
        depth: 1,
      });
      this.store.updateTaskGraphNode(node.id, { delegationId: handle.delegation.id });
      const result = await handle.completion;
      if (signal.aborted || this.store.getTaskGraphPlan(planId)?.status !== 'running') return;
      this.store.updateTaskGraphNode(node.id, {
        status: result.error ? 'error' : 'done',
        resultText: result.resultText.slice(0, 30_000),
        error: result.error,
        finishedAt: Date.now(),
      });
    } catch (error) {
      if (signal.aborted) return;
      this.store.updateTaskGraphNode(node.id, {
        status: 'error', error: error instanceof Error ? error.message : String(error), finishedAt: Date.now(),
      });
    }
  }
}
