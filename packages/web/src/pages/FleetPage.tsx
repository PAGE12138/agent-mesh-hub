import { isComposing } from '../lib/keyboard';
import { lazy, memo, Suspense, useState } from 'react';
import { motion } from 'motion/react';
import { Check, Cpu, Lock, Minus, PanelLeftOpen, Pencil, PlugZap, Plus, Radar, RefreshCw, Rocket, Server, ShieldAlert, Sparkles, Trash2 } from 'lucide-react';
import type { AgentType, NodeRecord } from '@agenthub/shared';
import { api } from '../api';
import { useAppStore } from '../store';
import { AgentConfigModal } from '../components/AgentConfigModal';
import { AgentIcon } from '../components/AgentIcon';
import { Button, EmptyState } from '../components/ui/primitives';

const SkillsPage = lazy(() => import('./SkillsPage').then((m) => ({ default: m.SkillsPage })));
const DeployPanel = lazy(() => import('../components/DeployPanel').then((m) => ({ default: m.DeployPanel })));

const ALL_AGENTS: AgentType[] = ['agy', 'claude', 'codex', 'penguin'];

function ConcurrencyControl({ node }: { node: NodeRecord }) {
  const capacity = useAppStore(s => s.capacities[node.id]);
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const limit = node.maxConcurrency;
  const queued = capacity?.queued.length ?? 0;
  const autoLabel = `自动 ${node.recommendedConcurrency}`;

  const save = async (value: number | null) => {
    setDraft(null);
    if (saving || (value === null ? node.concurrencyAuto : value === limit && !node.concurrencyAuto)) return;
    const { showToast, upsertNodeLocal } = useAppStore.getState();
    if (value !== null && (!Number.isInteger(value) || value < 1 || value > 32)) {
      showToast('并发上限为 1–32');
      return;
    }
    setSaving(true);
    try {
      const { node: updated } = await api.patchNode(node.id, { maxConcurrency: value });
      // A newer SSE frame (possibly from another tab) wins over a late response.
      if (useAppStore.getState().nodes.find(n => n.id === node.id) === node) upsertNodeLocal(updated);
    } catch (err) {
      showToast(`设置失败 · ${(err as Error).message}`);
    } finally {
      setSaving(false);
    }
  };

  const stepClass = 'flex h-7 w-7 shrink-0 whitespace-nowrap items-center justify-center rounded-lg text-zinc-400 hover:text-zinc-100 disabled:opacity-30 enabled:cursor-pointer';
  return (
    <div role="group" aria-label={`${node.name} 并发`} className="flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums">
      <div className="flex items-center gap-1.5 whitespace-nowrap">
        <span className="text-zinc-400">并发</span>
        <span className="font-medium text-zinc-100">{capacity?.running ?? 0}/{limit}</span>
        {queued > 0 && <span className="text-[11px] text-amber-400">排队 {queued}</span>}
      </div>
      <div className="flex items-center gap-1.5">
        <button type="button" aria-label="恢复自动推荐" title={`恢复自动推荐 · ${node.recommendedConcurrency}`}
          onPointerDown={e => e.preventDefault()}
          aria-pressed={node.concurrencyAuto} disabled={saving || node.concurrencyAuto}
          onClick={() => void save(null)}
          className={`h-7 shrink-0 whitespace-nowrap rounded-lg px-2 text-[11px] transition-colors ${node.concurrencyAuto
            ? 'ovis-active-chip' : 'cursor-pointer text-zinc-400 hover:text-zinc-100'}`}>
          {autoLabel}
        </button>
        <div className="ovis-tonal-well flex items-center rounded-lg">
          <button type="button" className={stepClass} aria-label="减少并发" disabled={saving || Number(draft || limit) <= 1}
            onPointerDown={e => e.preventDefault()} onClick={() => void save(Number(draft || limit) - 1)}><Minus className="h-3.5 w-3.5" /></button>
          <input type="text" inputMode="numeric" role="spinbutton" aria-label="并发上限"
            aria-valuemin={1} aria-valuemax={32} aria-valuenow={Number(draft || limit)}
            value={draft ?? limit} disabled={saving} maxLength={2}
            onFocus={e => e.currentTarget.select()}
            onChange={e => { if (/^\d*$/.test(e.target.value)) setDraft(e.target.value); }}
            onBlur={() => { if (draft !== null) void save(Number(draft)); }}
            onKeyDown={e => {
              if (isComposing(e.nativeEvent)) return;
              if (e.key === 'Enter') e.currentTarget.blur();
              if (e.key === 'Escape') setDraft(null);
              if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                e.preventDefault();
                setDraft(String(Math.max(1, Math.min(32, Number(draft || limit) + (e.key === 'ArrowUp' ? 1 : -1)))));
              }
            }}
            className="h-6 w-6 rounded bg-transparent text-center font-medium text-zinc-100 outline-none select-text focus:ring-1 focus:ring-sky-400/60" />
          <button type="button" className={stepClass} aria-label="增加并发" disabled={saving || Number(draft || limit) >= 32}
            onPointerDown={e => e.preventDefault()} onClick={() => void save(Number(draft || limit) + 1)}><Plus className="h-3.5 w-3.5" /></button>
        </div>
      </div>
    </div>
  );
}

export const FleetPage = memo(function FleetPage({
  onOpenConnect,
  onOpenMobileMenu,
}: {
  onOpenConnect: () => void;
  onOpenMobileMenu?: () => void;
}) {
  const nodes = useAppStore(s => s.nodes);
  const configSubTab = useAppStore(s => s.configSubTab);
  const { setConfigSubTab, upsertNodeLocal, removeNodeLocal, showToast } = useAppStore.getState();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [editingAgentsId, setEditingAgentsId] = useState<string | null>(null);
  const [renamingNodeId, setRenamingNodeId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [configTarget, setConfigTarget] = useState<{ node: NodeRecord; agent: AgentType } | null>(null);

  const commitNodeRename = async (node: NodeRecord) => {
    const clean = renameDraft.trim();
    setRenamingNodeId(null);
    if (!clean || clean === node.name) return;
    try {
      const { node: updated } = await api.patchNode(node.id, { name: clean });
      upsertNodeLocal(updated);
      showToast(`已重命名设备为 ${updated.name}`);
    } catch (err) {
      showToast(`重命名失败: ${(err as Error).message}`);
    }
  };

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

  const handleToggleIsolated = async (node: NodeRecord) => {
    const next = !node.isolated;
    setBusyId(node.id);
    try {
      const { node: updated } = await api.patchNode(node.id, { isolated: next });
      upsertNodeLocal(updated);
      showToast(next ? `已开启 ${node.name} 隔离模式（禁止跨设备 MCP 访问）` : `已关闭 ${node.name} 隔离模式`);
    } catch (err) {
      showToast(`切换失败: ${(err as Error).message}`);
    } finally {
      setBusyId(null);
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
    <div className="flex h-full flex-col overflow-hidden">
      {/* Unified Configuration Header with Sub-tabs */}
      <div className="ovis-header flex min-h-14 shrink-0 flex-wrap items-center justify-between gap-2.5 border-b border-white/[0.06] px-4 py-2 sm:px-6">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2.5">
            {onOpenMobileMenu && (
              <button
                type="button"
                aria-label="打开导航菜单"
                onClick={onOpenMobileMenu}
                className="ovis-pill-surface flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-zinc-300 md:hidden cursor-pointer"
              >
                <PanelLeftOpen className="h-4 w-4" />
              </button>
            )}
            <h1 className="text-[16px] font-semibold tracking-[-0.02em] text-zinc-100">配置</h1>
          </div>

          <div className="ovis-tonal-well inline-flex items-center gap-1 rounded-xl p-1">
            <button
              type="button"
              onClick={() => setConfigSubTab('nodes')}
              className={`inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 rounded-lg px-3 py-1 text-xs transition-colors cursor-pointer ${
                configSubTab === 'nodes'
                  ? 'ovis-active-chip font-medium'
                  : 'text-zinc-400 hover:text-zinc-100'
              }`}
            >
              <Server className="h-3.5 w-3.5" />
              <span>设备管理</span>
            </button>
            <button
              type="button"
              onClick={() => setConfigSubTab('skills')}
              className={`inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 rounded-lg px-3 py-1 text-xs transition-colors cursor-pointer ${
                configSubTab === 'skills'
                  ? 'ovis-active-chip font-medium'
                  : 'text-zinc-400 hover:text-zinc-100'
              }`}
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>Skill 库</span>
            </button>
            <button
              type="button"
              onClick={() => setConfigSubTab('deploy')}
              className={`inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 rounded-lg px-3 py-1 text-xs transition-colors cursor-pointer ${
                configSubTab === 'deploy'
                  ? 'ovis-active-chip font-medium'
                  : 'text-zinc-400 hover:text-zinc-100'
              }`}
            >
              <Rocket className="h-3.5 w-3.5" />
              <span>预览与发布</span>
            </button>
          </div>
        </div>

        {configSubTab === 'nodes' && (
          <Button size="sm" variant="primary" onClick={onOpenConnect} aria-label="连接新设备" title="连接新设备">
            <PlugZap className="h-3.5 w-3.5" />
          </Button>
        )}
      </div>

      {configSubTab === 'skills' ? (
        <div className="min-h-0 flex-1 overflow-hidden">
          <Suspense fallback={null}>
            <SkillsPage embedded />
          </Suspense>
        </div>
      ) : configSubTab === 'deploy' ? (
        <Suspense fallback={null}>
          <DeployPanel />
        </Suspense>
      ) : (
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto max-w-6xl space-y-6 px-4 py-5 sm:px-6 sm:py-6">

      {nodes.length > 0 && (
        <div className="ovis-metric-band grid grid-cols-2 overflow-hidden rounded-2xl lg:grid-cols-4">
          {[
            { label: '在线设备', value: `${onlineCount} / ${nodes.length}`, accent: 'text-zinc-100' },
            { label: '总可用内存', value: formatMem(totalAvailMb), accent: 'text-zinc-100' },
            { label: '可用 Agent', value: String(totalAgentSlots), accent: 'text-zinc-100' },
            { label: '低内存节点', value: String(lowMemCount), accent: lowMemCount > 0 ? 'text-amber-400' : 'text-zinc-400' },
          ].map((stat, i) => (
            <div
              key={stat.label}
              className={`px-5 py-4 ${i > 0 ? 'ovis-metric-sep' : ''}`}
            >
              <div className="text-[11.5px] font-medium text-zinc-500">{stat.label}</div>
              <div className={`font-mono-code mt-1.5 text-[22px] font-medium tracking-tight tabular-nums ${stat.accent}`}>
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
            <Button variant="primary" onClick={onOpenConnect} aria-label="连接第一台设备" title="连接第一台设备">
              <PlugZap className="h-3.5 w-3.5" />
            </Button>
          }
        />
      ) : (
        <div
          className={`grid grid-cols-1 gap-4 lg:grid-cols-2 ${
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
                : usedPct >= 70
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
                <div className="ovis-tonal-card ovis-tonal-card-interactive flex h-full flex-col justify-between gap-4 rounded-2xl p-5">
                  <div className="space-y-4">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          {renamingNodeId === node.id ? (
                            <input
                              autoFocus
                              value={renameDraft}
                              onChange={(e) => setRenameDraft(e.target.value)}
                              onBlur={() => void commitNodeRename(node)}
                              onKeyDown={(e) => {
                                if (isComposing(e.nativeEvent)) return;
                                if (e.key === 'Enter') void commitNodeRename(node);
                                if (e.key === 'Escape') setRenamingNodeId(null);
                              }}
                              className="w-full max-w-[240px] rounded-md border border-sky-400/50 bg-black/40 px-2 py-0.5 text-[14px] font-semibold text-zinc-100 outline-none select-text"
                            />
                          ) : (
                            <>
                              <h3
                                onDoubleClick={() => {
                                  setRenamingNodeId(node.id);
                                  setRenameDraft(node.name);
                                }}
                                className="truncate text-[14.5px] font-semibold text-zinc-100 cursor-text"
                                title="双击或点击右侧图标重命名设备"
                              >
                                {node.name}
                              </h3>
                              <button
                                type="button"
                                aria-label={`重命名 ${node.name}`}
                                title="重命名设备"
                                onClick={() => {
                                  setRenamingNodeId(node.id);
                                  setRenameDraft(node.name);
                                }}
                                className="shrink-0 rounded-md p-1 text-zinc-500 transition-colors hover:bg-white/[0.08] hover:text-zinc-200 cursor-pointer"
                              >
                                <Pencil className="h-3 w-3" />
                              </button>
                            </>
                          )}
                          {node.status !== 'online' && (
                            <span
                              className={`shrink-0 text-[11px] font-medium ${
                                node.status === 'degraded' ? 'text-amber-400' : 'text-red-400'
                              }`}
                            >
                              {node.status === 'degraded' ? '异常' : '离线'}
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 truncate text-[12px] text-zinc-500">
                          {node.host}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        {node.isolated && (
                          <span
                            title="隔离模式：已禁用跨设备 MCP 与宿主机访问"
                            className="inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded-md bg-emerald-500/12 px-1.5 py-0.5 text-[11px] font-medium text-emerald-400"
                          >
                            <Lock className="h-3 w-3" /> 隔离
                          </span>
                        )}
                        {node.lowMemoryMode ? (
                          <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-amber-400">
                            <ShieldAlert className="h-3.5 w-3.5" /> 低内存
                          </span>
                        ) : !node.isolated ? (
                          <span className="shrink-0 text-[11px] text-zinc-500">在线</span>
                        ) : null}
                      </div>
                    </div>

                    <div className="ovis-tonal-well space-y-2 rounded-xl p-3">
                      <div className="flex items-center justify-between gap-2 text-[11.5px]">
                        <span className="text-zinc-400 tabular-nums">已用 {usedPct}%</span>
                        <span className="font-mono-code text-zinc-200 tabular-nums">
                          可用 {node.memAvailMb != null ? formatMem(node.memAvailMb) : '--'} /{' '}
                          {node.memTotalMb != null ? formatMem(node.memTotalMb) : '--'}
                        </span>
                      </div>
                      <div className="meter-track h-1.5 w-full overflow-hidden rounded-full">
                        <div className={`h-full rounded-full transition-all duration-300 ${barColor}`} style={{ width: `${usedPct}%` }} />
                      </div>
                      <div className="flex items-center justify-between pt-0.5 text-[11.5px] text-zinc-500">
                        <span className="tabular-nums">
                          {node.loadAvg === 'win' ? 'Windows' : `负载 ${node.loadAvg || '--'}`}
                        </span>
                        {node.tags.length > 0 && <span>{node.tags.join(' · ')}</span>}
                      </div>
                    </div>

                    <ConcurrencyControl node={node} />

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
                                <AgentIcon agent={ag} className="h-3.5 w-3.5" />
                                <span>{ag}</span>
                                {active && <Check className="h-3 w-3" />}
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
                              title={`修改 ${node.name} 的 ${ag} 配置`}
                              onClick={() => setConfigTarget({ node, agent: ag })}
                            >
                              <AgentIcon agent={ag} className="h-3.5 w-3.5" />
                              <span>{ag}</span>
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
                        aria-label="刷新设备状态"
                        disabled={busyId === node.id}
                        onClick={() => void handleProbe(node)}
                        title="刷新内存与在线状态"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busyId === node.id}
                        onClick={() => void handleToggleIsolated(node)}
                        title={node.isolated ? '隔离模式已开启：禁止该节点通过 MCP 访问宿主机或其他设备（点击关闭）' : '开启隔离模式：禁止该节点通过 MCP 访问宿主机或其他设备'}
                        className={node.isolated ? 'text-emerald-400 hover:text-emerald-300' : ''}
                      >
                        <Lock className="h-3.5 w-3.5" /> {node.isolated ? '已隔离' : '隔离'}
                      </Button>
                    </div>
                    <Button
                      size="sm"
                      aria-label={confirmDeleteId === node.id ? '确认删除设备' : '删除设备'}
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
      </div>
      )}

      <AgentConfigModal
        node={configTarget?.node || null}
        agent={configTarget?.agent || null}
        open={Boolean(configTarget)}
        onClose={() => setConfigTarget(null)}
      />
    </div>
  );
});
