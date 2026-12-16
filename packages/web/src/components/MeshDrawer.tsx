import { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowRight,
  CheckCircle2,
  Loader2,
  MessageSquare,
  Network,
  PanelRightClose,
  Square,
  XCircle,
} from 'lucide-react';
import { api } from '../api';
import { useAppStore } from '../store';
import { MarkdownView } from './MarkdownView';
import { ArtifactPreviewModal, type PreviewArtifact } from './ArtifactPreviewModal';
import { Badge, Button } from './ui/primitives';

export function MeshDrawer() {
  const {
    theme,
    nodes,
    activeChatId,
    delegations,
    selectedDelegationId,
    setSelectedDelegationId,
    meshDrawerOpen,
    setMeshDrawerOpen,
    upsertDelegationLocal,
    setActiveChatId,
    setTab,
    showToast,
  } = useAppStore();

  const [scope, setScope] = useState<'chat' | 'all'>('chat');
  const [stoppingIds, setStoppingIds] = useState<Record<string, boolean>>({});
  const [previewArtifact, setPreviewArtifact] = useState<PreviewArtifact | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const chatDelegations = useMemo(
    () => (activeChatId ? delegations.filter((d) => d.conversationId === activeChatId) : []),
    [delegations, activeChatId],
  );

  // Automatically fall back to 'all' if current chat has none when drawer is opened
  const visibleDelegations = scope === 'chat' && chatDelegations.length > 0 ? chatDelegations : delegations;
  const effectiveScope = scope === 'chat' && chatDelegations.length > 0 ? 'chat' : 'all';

  const selected =
    visibleDelegations.find((d) => d.id === selectedDelegationId) ||
    delegations.find((d) => d.id === selectedDelegationId) ||
    visibleDelegations[0] ||
    null;

  const runningCount = visibleDelegations.filter((d) => d.status === 'running').length;

  useEffect(() => {
    if (!meshDrawerOpen || runningCount === 0) return;
    setNowMs(Date.now());
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [meshDrawerOpen, runningCount]);

  const handleStop = async (id: string) => {
    setStoppingIds((s) => ({ ...s, [id]: true }));
    try {
      const { delegation } = await api.stopDelegation(id);
      upsertDelegationLocal(delegation);
      showToast('已发送停止信号并终止远端任务进程');
    } catch (e) {
      showToast(`停止失败: ${(e as Error).message}`);
    } finally {
      setStoppingIds((s) => {
        const next = { ...s };
        delete next[id];
        return next;
      });
    }
  };

  // Compact mini-graph positions for active nodes (360 x 136 viewBox)
  const miniPositions = useMemo(() => {
    const map = new Map<string, { x: number; y: number }>();
    const count = nodes.length;
    if (count === 0) return map;
    if (count === 1) {
      map.set(nodes[0].id, { x: 180, y: 68 });
      return map;
    }
    if (count === 2) {
      map.set(nodes[0].id, { x: 86, y: 68 });
      map.set(nodes[1].id, { x: 274, y: 68 });
      return map;
    }
    const cx = 180;
    const cy = 68;
    const rx = 122;
    const ry = 42;
    nodes.forEach((n, i) => {
      const angle = (i / count) * Math.PI * 2 - Math.PI / 2;
      map.set(n.id, {
        x: Math.round(cx + rx * Math.cos(angle)),
        y: Math.round(cy + ry * Math.sin(angle)),
      });
    });
    return map;
  }, [nodes]);

  const edges = useMemo(() => {
    const edgeMap = new Map<string, { from: string; to: string; running: boolean }>();
    for (const d of visibleDelegations) {
      if (d.fromNodeId === d.toNodeId) continue;
      const key = `${d.fromNodeId}->${d.toNodeId}`;
      const existing = edgeMap.get(key);
      if (!existing) edgeMap.set(key, { from: d.fromNodeId, to: d.toNodeId, running: d.status === 'running' });
      else if (d.status === 'running') existing.running = true;
    }
    return Array.from(edgeMap.values());
  }, [visibleDelegations]);

  const activeNodeIds = useMemo(() => {
    const set = new Set<string>();
    for (const d of visibleDelegations) {
      if (d.status === 'running') {
        set.add(d.fromNodeId);
        set.add(d.toNodeId);
      }
    }
    return set;
  }, [visibleDelegations]);

  const formatElapsed = (startedAt: number, durationMs: number | null, status: string) => {
    if (durationMs != null) return `${(durationMs / 1000).toFixed(1)}s`;
    if (status === 'running') return `运行中 ${Math.max(0, Math.floor((nowMs - startedAt) / 1000))}s`;
    return '--';
  };

  return (
    <>
      <AnimatePresence initial={false}>
        {meshDrawerOpen && (
          <motion.aside
            initial={{ width: 0, opacity: 0 }}
            animate={{ width: 420, opacity: 1 }}
            exit={{ width: 0, opacity: 0 }}
            transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
            className="relative z-20 flex h-full shrink-0 flex-col overflow-hidden border-l border-white/[0.07] bg-[#0c0c0f]/90 backdrop-blur-2xl select-none caret-transparent"
          >
            <div className="flex h-full w-[420px] flex-col">
              {/* Header */}
              <div className="flex h-14 shrink-0 items-center justify-between border-b border-white/[0.06] px-4">
                <div className="flex items-center gap-2">
                  <Network className="h-4 w-4 text-sky-400" />
                  <span className="text-[13.5px] font-semibold tracking-tight text-zinc-100">协同脉络</span>
                  {runningCount > 0 && (
                    <Badge tone="accent" className="font-mono-code text-[10px]">
                      {runningCount} 运行中
                    </Badge>
                  )}
                </div>

                <div className="flex items-center gap-1.5">
                  {chatDelegations.length > 0 && delegations.length > chatDelegations.length && (
                    <div className="inline-flex rounded-lg border border-white/[0.08] bg-black/30 p-0.5 text-[10.5px]">
                      <button
                        type="button"
                        onClick={() => setScope('chat')}
                        className={`rounded-md px-2 py-0.5 cursor-pointer ${
                          effectiveScope === 'chat' ? 'bg-white/[0.1] text-zinc-100' : 'text-zinc-500 hover:text-zinc-300'
                        }`}
                      >
                        当前
                      </button>
                      <button
                        type="button"
                        onClick={() => setScope('all')}
                        className={`rounded-md px-2 py-0.5 cursor-pointer ${
                          effectiveScope === 'all' ? 'bg-white/[0.1] text-zinc-100' : 'text-zinc-500 hover:text-zinc-300'
                        }`}
                      >
                        全部 ({delegations.length})
                      </button>
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.currentTarget.blur();
                      setMeshDrawerOpen(false);
                    }}
                    title="收起协同脉络"
                    className="flex h-7 w-7 items-center justify-center rounded-lg border border-white/[0.08] bg-white/[0.03] text-zinc-400 transition-colors hover:border-white/[0.16] hover:text-zinc-100 cursor-pointer outline-none"
                  >
                    <PanelRightClose className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              {/* Compact Visual Link Graph */}
              <div className="dot-canvas relative h-[142px] shrink-0 border-b border-white/[0.06] overflow-hidden">
                <svg viewBox="0 0 360 136" className="pointer-events-none absolute inset-0 h-full w-full">
                  <defs>
                    <linearGradient id="mini-beam" x1="0%" y1="0%" x2="100%" y2="0%">
                      <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.25" />
                      <stop offset="50%" stopColor="#38bdf8" stopOpacity="0.95" />
                      <stop offset="100%" stopColor="#38bdf8" stopOpacity="0.25" />
                    </linearGradient>
                  </defs>
                  {nodes.map((a, i) =>
                    nodes.slice(i + 1).map((b) => {
                      const pa = miniPositions.get(a.id);
                      const pb = miniPositions.get(b.id);
                      if (!pa || !pb) return null;
                      return (
                        <line
                          key={`mb-${a.id}-${b.id}`}
                          x1={pa.x}
                          y1={pa.y}
                          x2={pb.x}
                          y2={pb.y}
                          stroke={theme === 'light' ? 'rgba(15,23,42,0.12)' : 'rgba(255,255,255,0.08)'}
                          strokeWidth="1"
                          strokeDasharray="3 5"
                        />
                      );
                    }),
                  )}
                  {edges.map((e, idx) => {
                    const p1 = miniPositions.get(e.from);
                    const p2 = miniPositions.get(e.to);
                    if (!p1 || !p2) return null;
                    const mx = (p1.x + p2.x) / 2;
                    const my = (p1.y + p2.y) / 2 - (idx % 2 === 0 ? 24 : -24);
                    const d = `M ${p1.x} ${p1.y} Q ${mx} ${my} ${p2.x} ${p2.y}`;
                    const isSel = selected && selected.fromNodeId === e.from && selected.toNodeId === e.to;
                    return (
                      <g key={`${e.from}-${e.to}`}>
                        <path
                          d={d}
                          fill="none"
                          stroke={
                            e.running
                              ? 'url(#mini-beam)'
                              : isSel
                                ? 'rgba(2,132,199,0.75)'
                                : theme === 'light'
                                  ? 'rgba(15,23,42,0.28)'
                                  : 'rgba(255,255,255,0.24)'
                          }
                          strokeWidth={e.running || isSel ? 2 : 1.25}
                        />
                        {e.running && (
                          <circle r="3.5" fill="#38bdf8">
                            <animateMotion dur="1.6s" repeatCount="indefinite" path={d} />
                          </circle>
                        )}
                      </g>
                    );
                  })}
                </svg>

                {nodes.map((n) => {
                  const pos = miniPositions.get(n.id);
                  if (!pos) return null;
                  const isAct = activeNodeIds.has(n.id);
                  const isSelNode = selected && (selected.fromNodeId === n.id || selected.toNodeId === n.id);
                  return (
                    <div
                      key={n.id}
                      style={{ left: `${(pos.x / 360) * 100}%`, top: `${(pos.y / 136) * 100}%` }}
                      className={`absolute -translate-x-1/2 -translate-y-1/2 rounded-xl border px-2.5 py-1 text-[10.5px] backdrop-blur-xl ${
                        isAct
                          ? 'border-sky-400/50 bg-[#12161f]/90 text-sky-200'
                          : isSelNode
                            ? 'border-white/[0.18] bg-[#111115]/92 text-zinc-100'
                            : 'border-white/[0.08] bg-[#111115]/85 text-zinc-400'
                      }`}
                    >
                      <div className="flex items-center gap-1.5 whitespace-nowrap">
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${
                            isAct ? 'bg-sky-400 animate-pulse' : n.status === 'online' ? 'bg-emerald-400' : 'bg-zinc-500'
                          }`}
                        />
                        <span className="max-w-[92px] truncate font-medium">{n.name}</span>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Delegation List + Selected Live Inspector */}
              <div className="flex flex-1 flex-col overflow-hidden p-3.5 gap-3 select-text caret-auto">
                {visibleDelegations.length === 0 ? (
                  <div className="flex flex-1 items-center justify-center px-4 text-center text-xs text-zinc-500">
                    暂无跨设备派发记录。在对话中输入 @ 选择目标设备/智能体/模型即可在此实时追踪链路。
                  </div>
                ) : (
                  <>
                    <div className="max-h-36 shrink-0 space-y-1.5 overflow-y-auto pr-0.5">
                      {visibleDelegations.map((d) => {
                        const isSel = selected?.id === d.id;
                        const isStopping = Boolean(stoppingIds[d.id]);
                        return (
                          <div
                            key={d.id}
                            onClick={() => setSelectedDelegationId(d.id)}
                            role="button"
                            tabIndex={0}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') setSelectedDelegationId(d.id);
                            }}
                            className={`rounded-xl border px-2.5 py-2 text-xs transition-colors cursor-pointer ${
                              isSel
                                ? 'border-sky-400/35 bg-sky-400/10'
                                : 'border-white/[0.06] bg-white/[0.02] hover:border-white/[0.14]'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex min-w-0 items-center gap-1.5 font-mono-code text-[11px]">
                                {d.status === 'running' ? (
                                  <Loader2 className="h-3 w-3 shrink-0 animate-spin text-sky-400" />
                                ) : d.status === 'done' ? (
                                  <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-400" />
                                ) : (
                                  <XCircle className="h-3 w-3 shrink-0 text-red-400" />
                                )}
                                <span className="truncate text-zinc-300">{d.fromNodeId}</span>
                                <ArrowRight className="h-2.5 w-2.5 shrink-0 text-zinc-500" />
                                <span className="truncate text-sky-300">
                                  {d.toNodeId}/{d.toAgent}
                                </span>
                              </div>
                              <div className="flex shrink-0 items-center gap-1.5">
                                <span className="font-mono-code text-[10px] text-zinc-400 tabular-nums">
                                  {formatElapsed(d.startedAt, d.durationMs, d.status)}
                                </span>
                                {d.status === 'running' && (
                                  <button
                                    type="button"
                                    disabled={isStopping}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      void handleStop(d.id);
                                    }}
                                    className="inline-flex items-center gap-1 rounded-md border border-red-500/35 bg-red-500/15 px-1.5 py-0.5 text-[10px] text-red-300 hover:bg-red-500/25 cursor-pointer"
                                  >
                                    <Square className="h-2 w-2 fill-current" />
                                    {isStopping ? '停止中' : '停止'}
                                  </button>
                                )}
                              </div>
                            </div>
                            <div className="mt-1 truncate text-[11px] text-zinc-400">{d.prompt}</div>
                          </div>
                        );
                      })}
                    </div>

                    {selected && (
                      <div className="flex-1 space-y-3 overflow-y-auto border-t border-white/[0.07] pt-3 text-xs pr-0.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-mono-code text-[11px] text-zinc-300">
                            {selected.fromNodeId}/{selected.fromAgent} → {selected.toNodeId}/{selected.toAgent}
                          </span>
                          <div className="flex items-center gap-1.5">
                            {selected.status === 'running' && (
                              <Button
                                size="sm"
                                variant="danger"
                                disabled={Boolean(stoppingIds[selected.id])}
                                onClick={() => void handleStop(selected.id)}
                                className="h-6 px-2 text-[11px]"
                              >
                                <Square className="h-2.5 w-2.5 fill-current" />
                                {stoppingIds[selected.id] ? '停止中...' : '停止任务'}
                              </Button>
                            )}
                            {selected.conversationId !== activeChatId && (
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => {
                                  setTab('chat');
                                  void setActiveChatId(selected.conversationId);
                                }}
                                className="h-6 px-2 text-[11px]"
                              >
                                <MessageSquare className="h-3 w-3" /> 对应对话
                              </Button>
                            )}
                          </div>
                        </div>

                        <div>
                          <div className="mb-1 text-[10.5px] uppercase tracking-wider text-zinc-500">任务指令</div>
                          <div className="max-h-24 overflow-y-auto rounded-lg border border-white/[0.06] bg-black/30 p-2.5 text-zinc-200 whitespace-pre-wrap">
                            {selected.prompt}
                          </div>
                        </div>

                        <div>
                          <div className="mb-1 flex items-center justify-between text-[10.5px] uppercase tracking-wider text-zinc-500">
                            <span>远端执行进度 ({selected.steps.length})</span>
                            {selected.status === 'running' && (
                              <span className="inline-flex items-center gap-1 text-[10px] normal-case text-sky-400">
                                <Loader2 className="h-2.5 w-2.5 animate-spin" /> 实时监听
                              </span>
                            )}
                          </div>
                          {selected.steps.length > 0 ? (
                            <div className="space-y-1.5 rounded-lg border border-white/[0.06] bg-black/25 p-2.5">
                              {selected.steps.map((st) => {
                                const offsetSec = Math.max(0, (st.ts - selected.startedAt) / 1000).toFixed(1);
                                return (
                                  <div key={st.id} className="space-y-0.5">
                                    <div className="flex items-center justify-between gap-2">
                                      <div className="flex min-w-0 items-center gap-1.5">
                                        {st.status === 'running' ? (
                                          <Loader2 className="h-3 w-3 shrink-0 animate-spin text-sky-400" />
                                        ) : st.status === 'error' ? (
                                          <XCircle className="h-3 w-3 shrink-0 text-red-400" />
                                        ) : (
                                          <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-400" />
                                        )}
                                        <span className="truncate font-medium text-zinc-200">{st.title}</span>
                                      </div>
                                      <span className="font-mono-code shrink-0 text-[10px] text-zinc-500">+{offsetSec}s</span>
                                    </div>
                                    {st.detail && (
                                      <div className="font-mono-code ml-4 rounded bg-white/[0.03] px-2 py-1 text-[10.5px] text-zinc-400 break-all whitespace-pre-wrap">
                                        {st.detail}
                                      </div>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          ) : selected.status === 'running' ? (
                            <div className="flex items-center gap-2 rounded-lg border border-white/[0.06] bg-black/25 p-2.5 text-zinc-400">
                              <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
                              <span>已通过 SSH 派发，等待远端返回执行事件...</span>
                            </div>
                          ) : null}
                        </div>

                        {selected.resultText && (
                          <div>
                            <div className="mb-1 text-[10.5px] uppercase tracking-wider text-zinc-500">
                              {selected.status === 'running' ? '实时流式输出' : '返回结果'}
                            </div>
                            <div className="rounded-lg border border-white/[0.06] bg-black/30 p-3">
                              <MarkdownView
                                content={selected.resultText}
                                nodeId={selected.toNodeId}
                                onOpenArtifact={setPreviewArtifact}
                              />
                            </div>
                          </div>
                        )}

                        {selected.error && (
                          <div className="rounded-lg border border-red-500/25 bg-red-500/10 p-2.5 text-red-300">
                            {selected.error}
                          </div>
                        )}
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          </motion.aside>
        )}
      </AnimatePresence>

      <ArtifactPreviewModal artifact={previewArtifact} onClose={() => setPreviewArtifact(null)} />
    </>
  );
}
