import { useState } from 'react';
import { motion } from 'motion/react';
import { Check, Cpu, MessageSquare, PlugZap, Radar, RefreshCw, ShieldAlert, Trash2 } from 'lucide-react';
import type { AgentType, NodeRecord } from '@agenthub/shared';
import { api } from '../api';
import { useAppStore } from '../store';
import { Badge, Button, EmptyState } from '../components/ui/primitives';

const ALL_AGENTS: AgentType[] = ['agy', 'claude', 'codex', 'penguin'];

export function FleetPage({ onOpenConnect }: { onOpenConnect: () => void }) {
  const { nodes, createNewChat, removeNodeLocal, showToast } = useAppStore();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [editingAgentsId, setEditingAgentsId] = useState<string | null>(null);

  const formatMem = (mb: number) => (mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${mb} MB`);

  const handleDiscover = async (node: NodeRecord) => {
    setBusyId(node.id);
    try {
      const res = await api.discoverNode(node.id);
      const found = res.discovered.agents.length ? res.discovered.agents.join(', ') : '未检测到 CLI';
      showToast(`已完成 ${node.name} 重新扫描 · 发现 Agent: ${found}`);
    } catch (err) {
      showToast(`扫描失败: ${(err as Error).message}`);
    } finally {
      setBusyId(null);
    }
  };

  const handleProbe = async (node: NodeRecord) => {
    setBusyId(node.id);
    try {
      await api.probeNode(node.id);
      showToast(`已刷新 ${node.name} 状态`);
    } catch (err) {
      showToast(`探测失败: ${(err as Error).message}`);
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleAgent = async (node: NodeRecord, ag: AgentType) => {
    const exists = node.agents.includes(ag);
    const next = exists ? node.agents.filter((x) => x !== ag) : [...node.agents, ag];
    if (next.length === 0) {
      showToast('每个设备至少保留 1 个 Agent');
      return;
    }
    try {
      await api.patchNode(node.id, { agents: next });
      showToast(`已更新 ${node.name} 可用 Agent`);
    } catch (err) {
      showToast(`更新失败: ${(err as Error).message}`);
    }
  };

  const handleDelete = async (node: NodeRecord) => {
    if (confirmDeleteId !== node.id) {
      setConfirmDeleteId(node.id);
      setTimeout(() => {
        setConfirmDeleteId((cur) => (cur === node.id ? null : cur));
      }, 3500);
      return;
    }
    setConfirmDeleteId(null);
    try {
      await api.deleteNode(node.id);
      removeNodeLocal(node.id);
      showToast(`已移除设备 ${node.name}`);
    } catch (err) {
      showToast(`删除失败: ${(err as Error).message}`);
    }
  };

  const onlineCount = nodes.filter((n) => n.status === 'online').length;
  const totalAvailMb = nodes.reduce((acc, n) => acc + (n.memAvailMb ?? 0), 0);
  const totalAgentSlots = nodes.reduce((acc, n) => acc + Math.max(1, n.agents.length), 0);
  const lowMemCount = nodes.filter((n) => n.lowMemoryMode).length;

  return (
    <div className="mx-auto h-full max-w-6xl space-y-6 overflow-y-auto px-6 py-7">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <h1 className="text-xl font-semibold tracking-[-0.025em] text-zinc-100">设备管理</h1>
          {nodes.length > 0 && (
            <span className="font-mono-code inline-flex items-center gap-1.5 rounded-full border border-white/[0.08] bg-white/[0.03] px-2.5 py-0.5 text-[11px] text-zinc-400 tabular-nums">
              <span className={`h-1.5 w-1.5 rounded-full ${onlineCount > 0 ? 'bg-emerald-400' : 'bg-zinc-500'}`} />
              {onlineCount}/{nodes.length}
            </span>
          )}
        </div>
        <Button variant="primary" onClick={onOpenConnect}>
          <PlugZap className="h-3.5 w-3.5" /> 连接新设备
        </Button>
      </div>

      {nodes.length > 0 && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {[
            { label: '在线设备', value: `${onlineCount} / ${nodes.length}`, accent: onlineCount > 0 ? 'text-emerald-400' : 'text-zinc-400' },
            { label: '总可用内存', value: formatMem(totalAvailMb), accent: 'text-zinc-100' },
            { label: '可用 Agent', value: String(totalAgentSlots), accent: 'text-sky-400' },
            { label: '低内存节点', value: String(lowMemCount), accent: lowMemCount > 0 ? 'text-amber-400' : 'text-zinc-400' },
          ].map((stat) => (
            <div key={stat.label} className="ovis-surface-card rounded-2xl px-4 py-3.5">
              <div className="text-[11px] font-medium text-zinc-500">{stat.label}</div>
              <div className={`font-mono-code mt-1.5 text-xl font-semibold tracking-tight tabular-nums ${stat.accent}`}>
                {stat.value}
              </div>
            </div>
          ))}
        </div>
      )}

      {nodes.length === 0 ? (
        <EmptyState
          icon={<Cpu className="h-5 w-5" />}
          title="尚未连接任何设备"
          description="点击下方按钮，输入 user@IP 即可一键接入你的 EasyTier 服务器与边缘工作台。"
          action={
            <Button variant="primary" onClick={onOpenConnect}>
              <PlugZap className="h-3.5 w-3.5" /> 连接第一台设备
            </Button>
          }
        />
      ) : (
        <div
          className={`grid grid-cols-1 gap-4 md:grid-cols-2 ${
            nodes.length === 4 ? 'xl:grid-cols-2' : 'xl:grid-cols-3'
          }`}
        >
          {nodes.map((node, idx) => {
            const usedPct =
              node.memTotalMb && node.memAvailMb != null
                ? Math.min(100, Math.max(0, Math.round(((node.memTotalMb - node.memAvailMb) / node.memTotalMb) * 100)))
                : 0;
            const barColor =
              node.memAvailMb != null && node.memAvailMb < node.minFreeMemMb
                ? 'bg-red-400'
                : usedPct > 78
                  ? 'bg-amber-400'
                  : 'meter-fill-normal';

            const agents = (node.agents.length > 0 ? node.agents : ['agy']).filter(
              (a): a is AgentType => a === 'agy' || a === 'claude' || a === 'codex' || a === 'penguin',
            );

            return (
              <motion.div
                key={node.id}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.22, delay: idx * 0.04 }}
              >
                <div className="ovis-surface-card ovis-surface-card-interactive flex h-full flex-col justify-between gap-4 rounded-2xl p-5">
                  <div className="space-y-4">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span
                            className={`h-2 w-2 shrink-0 rounded-full ${
                              node.status === 'online'
                                ? 'bg-emerald-400'
                                : node.status === 'degraded'
                                  ? 'bg-amber-400'
                                  : 'bg-red-400'
                            }`}
                          />
                          <h3 className="truncate text-sm font-semibold text-zinc-100">{node.name}</h3>
                        </div>
                        <div className="font-mono-code mt-1 text-[11px] text-zinc-500">
                          {node.username}@{node.host} · @{node.id}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        {node.lowMemoryMode && (
                          <Badge tone="warn">
                            <ShieldAlert className="h-3 w-3" /> 低内存
                          </Badge>
                        )}
                        <Badge
                          tone={node.status === 'online' ? 'online' : node.status === 'degraded' ? 'warn' : 'offline'}
                        >
                          {node.status}
                        </Badge>
                      </div>
                    </div>

                    <div className="space-y-1.5 rounded-xl border border-white/[0.06] bg-black/25 p-3">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-zinc-400">可用内存</span>
                        <span className="font-mono-code text-zinc-200 tabular-nums">
                          {node.memAvailMb != null ? formatMem(node.memAvailMb) : '--'} /{' '}
                          {node.memTotalMb != null ? formatMem(node.memTotalMb) : '--'}
                        </span>
                      </div>
                      <div className="meter-track h-1.5 w-full overflow-hidden rounded-full">
                        <div className={`h-full rounded-full transition-all duration-300 ${barColor}`} style={{ width: `${usedPct}%` }} />
                      </div>
                      <div className="flex items-center justify-between pt-0.5 text-[11px] text-zinc-500">
                        <span className="font-mono-code">Load {node.loadAvg || '--'}</span>
                        <span>{node.tags.join(' · ') || 'default'}</span>
                      </div>
                    </div>

                    <div>
                      <div className="mb-2 flex items-center justify-between text-[11px] text-zinc-500">
                        <span>可用 Agent</span>
                        <button
                          type="button"
                          onClick={() => setEditingAgentsId((cur) => (cur === node.id ? null : node.id))}
                          className="text-zinc-400 hover:text-zinc-200 cursor-pointer"
                        >
                          {editingAgentsId === node.id ? '完成' : '配置'}
                        </button>
                      </div>

                      {editingAgentsId === node.id ? (
                        <div className="flex flex-wrap gap-1.5">
                          {ALL_AGENTS.map((ag) => {
                            const active = node.agents.includes(ag);
                            return (
                              <button
                                key={ag}
                                type="button"
                                onClick={() => void handleToggleAgent(node, ag)}
                                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs transition-colors cursor-pointer ${
                                  active
                                    ? 'border-sky-400/40 bg-sky-400/15 text-sky-200'
                                    : 'border-white/[0.08] bg-white/[0.02] text-zinc-500 hover:text-zinc-300'
                                }`}
                              >
                                {active && <Check className="h-3 w-3" />}
                                <span>{ag}</span>
                              </button>
                            );
                          })}
                        </div>
                      ) : (
                        <div className="flex flex-wrap gap-1.5">
                          {agents.map((ag) => (
                            <Button
                              key={ag}
                              size="sm"
                              variant="secondary"
                              onClick={() => void createNewChat({ nodeId: node.id, agent: ag })}
                            >
                              <MessageSquare className="h-3 w-3 text-sky-400" /> {ag}
                            </Button>
                          ))}
                        </div>
                      )}
                    </div>

                    {node.lastError && (
                      <div className="font-mono-code rounded-lg border border-red-500/20 bg-red-500/10 px-2.5 py-1.5 text-[11px] text-red-300">
                        {node.lastError}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center justify-between border-t border-white/[0.06] pt-3">
                    <div className="flex items-center gap-1">
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busyId === node.id}
                        onClick={() => void handleDiscover(node)}
                        title="重新扫描已安装的 Agent"
                      >
                        <Radar className={`h-3.5 w-3.5 ${busyId === node.id ? 'animate-spin' : ''}`} /> 扫描 Agent
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busyId === node.id}
                        onClick={() => void handleProbe(node)}
                        title="刷新内存与在线状态"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                    <Button
                      size="sm"
                      variant={confirmDeleteId === node.id ? 'danger' : 'ghost'}
                      onClick={() => void handleDelete(node)}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      {confirmDeleteId === node.id ? '确认删除' : ''}
                    </Button>
                  </div>
                </div>
              </motion.div>
            );
          })}
        </div>
      )}
    </div>
  );
}
