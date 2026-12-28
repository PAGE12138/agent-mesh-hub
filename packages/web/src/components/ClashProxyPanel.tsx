import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Check,
  CheckCircle2,
  Globe,
  Loader2,
  Power,
  RefreshCw,
  Search,
  XCircle,
  Zap,
} from 'lucide-react';
import type { ClashMode, ClashOverview, ProxyConnectivityResult } from '@agenthub/shared';
import { api } from '../api';
import { useAppStore } from '../store';
import { Button } from './ui/primitives';

const MODE_OPTIONS: Array<{ key: ClashMode; label: string }> = [
  { key: 'rule', label: '规则' },
  { key: 'global', label: '全局' },
  { key: 'direct', label: '直连' },
];

function delayTone(ms: number | null | undefined): string {
  if (ms === undefined) return 'text-zinc-500';
  if (ms === null || ms <= 0) return 'text-red-400';
  if (ms < 220) return 'text-emerald-400';
  if (ms < 600) return 'text-amber-400';
  return 'text-red-400';
}

function ToggleRow({
  label,
  checked,
  disabled,
  onToggle,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="ovis-tonal-well flex items-center justify-between gap-3 rounded-xl px-3.5 py-2.5">
      <span className="text-xs font-medium text-zinc-200">{label}</span>
      <div className="flex items-center gap-2">
        <button
          type="button"
          role="switch"
          aria-checked={checked}
          aria-label={label}
          disabled={disabled}
          onClick={onToggle}
          className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer disabled:opacity-50 ${
            checked ? 'bg-sky-500' : 'bg-zinc-700'
          }`}
        >
          <span
            className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
              checked ? 'translate-x-6' : 'translate-x-1'
            }`}
          />
        </button>
        <span className={`w-8 text-right text-[11px] font-medium ${checked ? 'text-sky-400' : 'text-zinc-500'}`}>
          {checked ? '开启' : '关闭'}
        </span>
      </div>
    </div>
  );
}

export function ClashProxyPanel() {
  const showToast = useAppStore((s) => s.showToast);
  const [overview, setOverview] = useState<ClashOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [selectedGroup, setSelectedGroup] = useState('');
  const [nodeSearch, setNodeSearch] = useState('');
  const [selectingNode, setSelectingNode] = useState<string | null>(null);
  const [testingDelay, setTestingDelay] = useState<Record<string, boolean>>({});
  const [delayOverrides, setDelayOverrides] = useState<Record<string, number | null>>({});
  const [testingConn, setTestingConn] = useState(false);
  const [connResult, setConnResult] = useState<ProxyConnectivityResult | null>(null);

  const loadStatus = useCallback(async (manual = false) => {
    if (manual) setRefreshing(true);
    try {
      const data = await api.getProxyStatus();
      setOverview(data);
      setSelectedGroup((cur) => {
        if (cur && data.groups.some((g) => g.name === cur)) return cur;
        return data.groups[0]?.name || '';
      });
    } catch (err) {
      if (manual) showToast(err instanceof Error ? err.message : '读取代理状态失败');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [showToast]);

  useEffect(() => {
    void loadStatus(false);
  }, [loadStatus]);

  const handlePowerToggle = async () => {
    if (!overview?.available || busyAction) return;
    const nextEnabled = !overview.proxyActive;
    setBusyAction('power');
    try {
      const next = await api.setProxyPower(nextEnabled);
      setOverview(next);
      showToast(nextEnabled ? '已开启总代理（TUN + 系统代理 + 规则模式）' : '已关闭总代理（直连模式）');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '切换总代理失败');
    } finally {
      setBusyAction(null);
    }
  };

  const handleTunToggle = async () => {
    if (!overview?.available || busyAction) return;
    const nextEnabled = !overview.tunEnabled;
    setBusyAction('tun');
    try {
      const next = await api.setProxyTun(nextEnabled);
      setOverview(next);
      showToast(`TUN 虚拟网卡已${nextEnabled ? '开启' : '关闭'}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '切换 TUN 失败');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSysProxyToggle = async () => {
    if (!overview?.systemProxySupported || busyAction) return;
    const nextEnabled = !overview.systemProxyEnabled;
    setBusyAction('sys');
    try {
      const next = await api.setSystemProxy(nextEnabled);
      setOverview(next);
      showToast(`系统代理已${nextEnabled ? '开启' : '关闭'}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '切换系统代理失败');
    } finally {
      setBusyAction(null);
    }
  };

  const handleModeChange = async (mode: ClashMode) => {
    if (!overview?.available || overview.mode === mode || busyAction) return;
    setBusyAction('mode');
    try {
      const next = await api.setProxyMode(mode);
      setOverview(next);
      const label = MODE_OPTIONS.find((m) => m.key === mode)?.label || mode;
      showToast(`已切换为「${label}」模式`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '切换模式失败');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSelectProxy = async (group: string, name: string) => {
    if (selectingNode) return;
    setSelectingNode(name);
    try {
      const next = await api.selectProxyGroupNode(group, name);
      setOverview(next);
      showToast(`${group} → ${name}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '切换节点失败');
    } finally {
      setSelectingNode(null);
    }
  };

  const handleTestDelay = async (target: string) => {
    if (testingDelay[target]) return;
    setTestingDelay((s) => ({ ...s, [target]: true }));
    try {
      const res = await api.testProxyDelay(target);
      setDelayOverrides((s) => ({ ...s, [target]: res.delayMs }));
    } catch {
      setDelayOverrides((s) => ({ ...s, [target]: null }));
    } finally {
      setTestingDelay((s) => ({ ...s, [target]: false }));
    }
  };

  const handleTestConn = async () => {
    setTestingConn(true);
    try {
      const res = await api.testHostProxyConnectivity();
      setConnResult(res);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '测连通失败');
    } finally {
      setTestingConn(false);
    }
  };

  const activeGroup = useMemo(
    () => overview?.groups.find((g) => g.name === selectedGroup) || overview?.groups[0] || null,
    [overview, selectedGroup],
  );

  const filteredMembers = useMemo(() => {
    if (!activeGroup) return [];
    const q = nodeSearch.trim().toLowerCase();
    if (!q) return activeGroup.all;
    return activeGroup.all.filter((name) => name.toLowerCase().includes(q));
  }, [activeGroup, nodeSearch]);

  if (loading && !overview) {
    return (
      <div className="flex flex-1 items-center justify-center">
        <Loader2 className="h-5 w-5 animate-spin text-zinc-500" />
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="mx-auto max-w-5xl space-y-5 px-4 py-5 sm:px-6">
        {/* Deployment Host (3090) Master Proxy Power Card */}
        <section className="ovis-tonal-card space-y-4 rounded-2xl p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <div
                className={`ovis-tonal-well flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ${
                  overview?.proxyActive ? 'text-sky-400' : 'text-zinc-500'
                }`}
              >
                <Globe className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[15px] font-semibold text-zinc-100">部署机 Clash 代理</span>
                  <span
                    className={`inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium ${
                      !overview?.available
                        ? 'bg-red-400/15 text-red-400'
                        : overview.proxyActive
                          ? 'bg-emerald-400/15 text-emerald-400'
                          : 'bg-zinc-500/15 text-zinc-400'
                    }`}
                  >
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        !overview?.available
                          ? 'bg-red-400'
                          : overview.proxyActive
                            ? 'bg-emerald-400'
                            : 'bg-zinc-500'
                      }`}
                    />
                    {!overview?.available ? '内核未连接' : overview.proxyActive ? '代理已开启' : '代理已关闭'}
                  </span>
                  {overview?.version && (
                    <span className="font-mono-code text-[11px] text-zinc-500">{overview.version}</span>
                  )}
                </div>
                <div className="font-mono-code mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-zinc-500 tabular-nums">
                  <span>端口 :{overview?.mixedPort ?? 7897}</span>
                  {overview?.transport && overview.transport !== 'none' && (
                    <span>{overview.transport === 'unix' ? 'Unix Socket' : 'HTTP API'}</span>
                  )}
                  {overview?.error && <span className="text-red-400">{overview.error}</span>}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant={overview?.proxyActive ? 'secondary' : 'primary'}
                disabled={!overview?.available || Boolean(busyAction)}
                onClick={() => void handlePowerToggle()}
                className="shrink-0 whitespace-nowrap"
              >
                {busyAction === 'power' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Power className="h-3.5 w-3.5" />
                )}
                {overview?.proxyActive ? '关闭总代理' : '开启总代理'}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={!overview?.available || testingConn}
                onClick={() => void handleTestConn()}
                className="shrink-0 whitespace-nowrap"
              >
                {testingConn ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Activity className="h-3.5 w-3.5" />}
                测连通
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={refreshing}
                onClick={() => void loadStatus(true)}
                className="shrink-0 whitespace-nowrap"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
                刷新
              </Button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            <ToggleRow
              label="TUN 虚拟网卡"
              checked={Boolean(overview?.tunEnabled)}
              disabled={!overview?.available || Boolean(busyAction)}
              onToggle={() => void handleTunToggle()}
            />
            <ToggleRow
              label="系统代理"
              checked={Boolean(overview?.systemProxyEnabled)}
              disabled={!overview?.systemProxySupported || Boolean(busyAction)}
              onToggle={() => void handleSysProxyToggle()}
            />
            <div className="ovis-tonal-well flex items-center justify-between gap-2 rounded-xl px-3.5 py-2">
              <span className="shrink-0 text-xs font-medium text-zinc-200">模式</span>
              <div className="flex items-center gap-0.5">
                {MODE_OPTIONS.map((opt) => {
                  const active = overview?.mode === opt.key;
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      disabled={!overview?.available || Boolean(busyAction)}
                      onClick={() => void handleModeChange(opt.key)}
                      className={`shrink-0 whitespace-nowrap rounded-lg px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-50 ${
                        active ? 'ovis-seg-pill text-zinc-100' : 'text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {connResult && (
            <div
              className={`flex items-center gap-1.5 text-[11px] tabular-nums ${
                connResult.ok ? 'text-emerald-400' : 'text-red-400'
              }`}
            >
              {connResult.ok ? <CheckCircle2 className="h-3.5 w-3.5 shrink-0" /> : <XCircle className="h-3.5 w-3.5 shrink-0" />}
              <span>
                {connResult.ok
                  ? `连通正常 · HTTP ${connResult.httpCode} · ${connResult.latencyMs} ms`
                  : `连通失败 · ${connResult.error || `HTTP ${connResult.httpCode}`} · ${connResult.latencyMs} ms`}
              </span>
            </div>
          )}
        </section>

        {/* Proxy Groups & Node Selection */}
        {overview?.available && overview.groups.length > 0 && (
          <section className="ovis-tonal-card space-y-3.5 rounded-2xl p-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {overview.groups.map((g) => {
                  const active = g.name === activeGroup?.name;
                  return (
                    <button
                      key={g.name}
                      type="button"
                      onClick={() => setSelectedGroup(g.name)}
                      className={`shrink-0 whitespace-nowrap rounded-xl px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                        active ? 'ovis-active-chip' : 'ovis-pill-surface text-zinc-300 hover:text-zinc-100'
                      }`}
                    >
                      {g.name}
                    </button>
                  );
                })}
              </div>

              {activeGroup && (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={Boolean(testingDelay[activeGroup.name])}
                  onClick={() => void handleTestDelay(activeGroup.name)}
                  className="shrink-0 whitespace-nowrap"
                >
                  {testingDelay[activeGroup.name] ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Zap className="h-3.5 w-3.5" />
                  )}
                  测当前
                </Button>
              )}
            </div>

            <div className="ovis-tonal-well flex items-center gap-2 rounded-xl px-3">
              <Search className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
              <input
                type="text"
                value={nodeSearch}
                onChange={(e) => setNodeSearch(e.target.value)}
                placeholder="筛选代理节点..."
                aria-label="筛选代理节点"
                className="h-9 min-w-0 flex-1 bg-transparent text-xs text-zinc-100 outline-none placeholder:text-zinc-600"
              />
              {activeGroup?.now && (
                <span className="max-w-[45%] shrink-0 truncate text-[11px] text-zinc-400">
                  当前：{activeGroup.now}
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {filteredMembers.map((name) => {
                const isSelected = activeGroup?.now === name;
                const delay =
                  name in delayOverrides ? delayOverrides[name] : activeGroup?.delayMap[name];
                const isTesting = Boolean(testingDelay[name]);
                return (
                  <div
                    key={name}
                    className={`group flex items-center justify-between gap-2 rounded-xl px-3 py-2.5 text-xs transition-colors ${
                      isSelected ? 'ovis-active-row text-zinc-100' : 'ovis-tonal-well text-zinc-300 hover:text-zinc-100'
                    }`}
                  >
                    <button
                      type="button"
                      disabled={Boolean(selectingNode)}
                      onClick={() => activeGroup && void handleSelectProxy(activeGroup.name, name)}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left cursor-pointer disabled:opacity-60"
                    >
                      {isSelected ? (
                        <Check className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                      ) : selectingNode === name ? (
                        <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-zinc-400" />
                      ) : (
                        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-zinc-600" />
                      )}
                      <span className="truncate">{name}</span>
                    </button>
                    <button
                      type="button"
                      disabled={isTesting}
                      onClick={() => void handleTestDelay(name)}
                      title="测延迟"
                      className={`font-mono-code shrink-0 whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px] tabular-nums hover:bg-white/[0.08] cursor-pointer ${delayTone(delay)}`}
                    >
                      {isTesting
                        ? '...'
                        : delay === undefined
                          ? '测速'
                          : delay && delay > 0
                            ? `${delay}ms`
                            : '超时'}
                    </button>
                  </div>
                );
              })}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
