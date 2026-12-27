import type {
  AgentType,
  NodeRecord,
  SchedulingCandidate,
  SchedulingRequirements,
} from '@agenthub/shared';
import path from 'node:path';
import type { HubStore } from '../db/store.js';
import { capacitySnapshot } from './node-scheduler.js';

export interface RankedCapabilityCandidate extends SchedulingCandidate {
  node: NodeRecord;
}

function cleanList(values?: string[]) {
  return Array.from(new Set((values || []).map((value) => String(value).trim()).filter(Boolean)));
}

function normalizedPath(input: string) {
  const value = String(input || '~').trim().replaceAll('\\', '/');
  if (!value || value === '.') return '~';
  const windows = /^[A-Za-z]:\//.test(value) || value.startsWith('//');
  const normalized = windows
    ? path.win32.normalize(value).replaceAll('\\', '/')
    : path.posix.normalize(value);
  return normalized.length > 1 ? normalized.replace(/\/$/, '') : normalized;
}

export function pathAllowed(cwd: string | undefined, roots: string[]) {
  if (!cwd || roots.length === 0) return true;
  const target = normalizedPath(cwd);
  const targetWindows = /^[A-Za-z]:\//.test(target) || target.startsWith('//');
  return roots.some((root) => {
    const base = normalizedPath(root);
    const baseWindows = /^[A-Za-z]:\//.test(base) || base.startsWith('//');
    if (targetWindows !== baseWindows) return false;
    const a = targetWindows ? target.toLowerCase() : target;
    const b = baseWindows ? base.toLowerCase() : base;
    return a === b || (b === '/' ? a.startsWith('/') : a.startsWith(`${b}/`));
  });
}

function parseLoad(load: string | null, cores: number | null) {
  const first = Number.parseFloat(String(load || '').trim().split(/\s+/)[0] || '');
  if (!Number.isFinite(first) || !cores || cores <= 0) return null;
  return first / cores;
}

function modelKnown(store: HubStore, node: NodeRecord, agent: AgentType, model: string) {
  const cached = store.getCachedModels(node.id, agent);
  if (!cached) return { supported: true, known: false };
  const wanted = model.trim().toLowerCase();
  const supported = cached.models.some((entry) => entry.id.trim().toLowerCase() === wanted);
  return { supported, known: true };
}

/**
 * Rank nodes without making a network call. Model support comes from the
 * persistent model_cache and resources come from the last health probe.
 * Unknown telemetry remains eligible with a small uncertainty penalty so a
 * newly connected node can still receive work after its first probe.
 */
export function rankCapabilityCandidates(
  store: HubStore,
  requirements: SchedulingRequirements = {},
): RankedCapabilityCandidate[] {
  const agent = requirements.agent || 'agy';
  const model = String(requirements.model || '').trim();
  const requiredTags = cleanList(requirements.requiredTags);
  const excludedTags = cleanList(requirements.excludedTags);
  const nodeIds = cleanList(requirements.nodeIds);
  const minimumMemory = Number.isFinite(requirements.minFreeMemMb)
    ? Math.max(0, Number(requirements.minFreeMemMb))
    : undefined;
  const minimumCores = Number.isFinite(requirements.minCpuCores)
    ? Math.max(1, Number(requirements.minCpuCores))
    : undefined;
  const snapshots = new Map(capacitySnapshot(store).map((entry) => [entry.nodeId, entry]));

  return store.listNodes()
    .filter((node) => nodeIds.length === 0 || nodeIds.includes(node.id))
    .map((node): RankedCapabilityCandidate => {
      const reasons: string[] = [];
      const rejections: string[] = [];
      const lane = snapshots.get(node.id);
      const running = lane?.running || 0;
      const queued = lane?.queued.length || 0;
      const capacity = Math.max(1, node.maxConcurrency || 1);
      let score = 0;

      if (node.status === 'offline') rejections.push('节点离线');
      else if (node.status === 'online') {
        score += 24;
        reasons.push('节点在线');
      } else {
        score += 8;
        reasons.push('节点降级，仍可尝试');
      }
      if (!node.agents.includes(agent)) rejections.push(`未安装 ${agent}`);
      else {
        score += 28;
        reasons.push(`支持 ${agent}`);
      }

      const modelMatch = model ? modelKnown(store, node, agent, model) : { supported: true, known: false };
      if (model && !modelMatch.supported) rejections.push(`未缓存模型 ${model}`);
      else if (model && modelMatch.known) {
        score += 24;
        reasons.push(`模型 ${model} 可用`);
      } else if (model) {
        score += 8;
        reasons.push('模型支持尚未探测，按未知处理');
      }

      for (const tag of requiredTags) {
        if (!node.tags.includes(tag)) rejections.push(`缺少标签 ${tag}`);
      }
      if (requiredTags.length && requiredTags.every((tag) => node.tags.includes(tag))) {
        score += Math.min(12, requiredTags.length * 4);
        reasons.push('满足任务标签');
      }
      for (const tag of excludedTags) {
        if (node.tags.includes(tag)) rejections.push(`命中排除标签 ${tag}`);
      }

      const hasGpu = Boolean(node.capabilities?.gpu || node.tags.includes('gpu'));
      if (requirements.requireGpu && !hasGpu) rejections.push('没有 GPU 能力');
      else if (requirements.requireGpu) {
        score += 18;
        reasons.push('具备 GPU');
      }

      if (minimumCores !== undefined && (node.cpuCores || 0) < minimumCores) {
        rejections.push(`CPU 核心不足（需要 ${minimumCores}）`);
      } else if (node.cpuCores) {
        score += Math.min(12, node.cpuCores * 1.5);
      } else if (minimumCores !== undefined) {
        reasons.push('CPU 核心未知，保留候选');
      }

      const requiredMem = minimumMemory ?? (requirements.cwd ? node.minFreeMemMb : undefined);
      if (requiredMem !== undefined && node.memAvailMb != null && node.memAvailMb < requiredMem) {
        rejections.push(`可用内存不足（${node.memAvailMb}MB < ${requiredMem}MB）`);
      } else if (node.memAvailMb != null) {
        const ratio = node.memTotalMb ? Math.max(0, Math.min(1, node.memAvailMb / node.memTotalMb)) : 0.25;
        score += Math.round(ratio * 18);
        reasons.push(`可用内存 ${Math.round(node.memAvailMb)}MB`);
      } else {
        score -= 4;
        reasons.push('内存遥测未知');
      }

      const allowedCwds = node.capabilities?.allowedCwds || [];
      if (requirements.cwd && allowedCwds.length > 0 && !pathAllowed(requirements.cwd, allowedCwds)) {
        rejections.push('工作目录不在节点允许根目录内');
      } else if (requirements.cwd && allowedCwds.length > 0) {
        score += 14;
        reasons.push('工作目录已授权');
      } else if (requirements.cwd) {
        reasons.push('工作目录未声明限制');
      }

      const loadRatio = parseLoad(node.loadAvg, node.cpuCores);
      if (loadRatio != null) {
        if (loadRatio > 4) rejections.push(`节点负载过高（${loadRatio.toFixed(1)}x）`);
        score += Math.round(16 - Math.min(16, loadRatio * 5));
        if (loadRatio <= 1) reasons.push('节点负载较低');
      } else score -= 3;

      if (running >= capacity) rejections.push('已达并发上限');
      else {
        score += Math.round((1 - running / capacity) * 18);
        if (running === 0) reasons.push('当前无运行任务');
      }
      score -= Math.min(12, queued * 3);

      const metrics = store.getNodeSchedulingMetrics(node.id);
      const total = metrics.successCount + metrics.failureCount;
      if (total > 0) {
        const failureRate = metrics.failureCount / total;
        score -= Math.round(failureRate * 30);
        if (failureRate < 0.1) reasons.push('近期成功率高');
        else if (failureRate > 0.5) reasons.push('近期失败率偏高');
      }
      if (metrics.consecutiveFailures >= 3) score -= Math.min(20, metrics.consecutiveFailures * 4);
      if (metrics.latencyEwmaMs != null) {
        score -= Math.min(16, Math.round(metrics.latencyEwmaMs / 1500));
        reasons.push(`平均延迟 ${Math.round(metrics.latencyEwmaMs)}ms`);
      }

      return {
        node,
        nodeId: node.id,
        agent,
        score: Math.max(0, Math.round(score)),
        eligible: rejections.length === 0,
        reasons,
        rejections,
        running,
        queued,
        capacity,
      };
    })
    .sort((a, b) => {
      if (a.eligible !== b.eligible) return a.eligible ? -1 : 1;
      if (b.score !== a.score) return b.score - a.score;
      if (a.queued !== b.queued) return a.queued - b.queued;
      return a.nodeId.localeCompare(b.nodeId);
    });
}

export function selectCapabilityCandidate(store: HubStore, requirements: SchedulingRequirements = {}) {
  return rankCapabilityCandidates(store, requirements).find((candidate) => candidate.eligible) || null;
}

export function fallbackCandidates(store: HubStore, requirements: SchedulingRequirements = {}) {
  return rankCapabilityCandidates(store, requirements).filter((candidate) => candidate.eligible);
}
