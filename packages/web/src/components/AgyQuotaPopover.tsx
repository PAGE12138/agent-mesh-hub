import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ChevronDown, Gauge, Loader2, RefreshCw } from 'lucide-react';
import type { AgyQuotaBucket, AgyQuotaGroup } from '@agenthub/shared';
import { useAppStore } from '../store';
import { useEscapeKey } from './ui/primitives';

function formatResetCountdown(iso?: string): string {
  if (!iso) return '';
  const target = Date.parse(iso);
  if (!Number.isFinite(target)) return '';
  const diffMs = target - Date.now();
  if (diffMs <= 0) return '即将重置';
  const totalMin = Math.floor(diffMs / 60_000);
  const days = Math.floor(totalMin / (60 * 24));
  const hours = Math.floor((totalMin % (60 * 24)) / 60);
  const mins = totalMin % 60;
  if (days > 0) return `${days}天 ${hours}h 后重置`;
  if (hours > 0) return `${hours}h ${mins}m 后重置`;
  return `${Math.max(1, mins)}m 后重置`;
}

function windowLabel(bucket: AgyQuotaBucket): string {
  const w = bucket.window.toLowerCase();
  if (w === '5h' || bucket.name.toLowerCase().includes('5-hour')) return '5h 额度';
  if (w === 'weekly' || bucket.name.toLowerCase().includes('weekly')) return '每周额度';
  return bucket.name || bucket.window;
}

function groupDisplayName(name: string): string {
  const lower = name.toLowerCase();
  if (lower.includes('gemini')) return 'Gemini 系列';
  if (lower.includes('claude') || lower.includes('gpt')) return 'Claude / GPT 系列';
  return name;
}

function quotaTone(percent: number): { dot: string; bar: string; text: string } {
  if (percent >= 40) {
    return {
      dot: 'bg-emerald-500',
      bar: 'bg-emerald-500',
      text: 'text-emerald-400',
    };
  }
  if (percent >= 15) {
    return {
      dot: 'bg-amber-500',
      bar: 'bg-amber-500',
      text: 'text-amber-400',
    };
  }
  return {
    dot: 'bg-red-500',
    bar: 'bg-red-500',
    text: 'text-red-400',
  };
}

function pickPrimaryGroup(groups: AgyQuotaGroup[], selectedModel: string): AgyQuotaGroup | null {
  if (groups.length === 0) return null;
  const m = selectedModel.toLowerCase();
  if (m && (m.includes('claude') || m.includes('gpt') || m.includes('o1') || m.includes('o3'))) {
    const match = groups.find((g) => g.name.toLowerCase().includes('claude') || g.name.toLowerCase().includes('gpt'));
    if (match) return match;
  }
  const gemini = groups.find((g) => g.name.toLowerCase().includes('gemini'));
  return gemini || groups[0];
}

export function AgyQuotaPopover({
  nodeId,
  selectedModel,
}: {
  nodeId: string;
  selectedModel: string;
}) {
  const { quotaCache, loadNodeQuota } = useAppStore();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  useEscapeKey(open, () => setOpen(false));

  const entry = nodeId ? quotaCache[nodeId] : undefined;
  const quota = entry?.quota || null;
  const loading = Boolean(entry?.loading);
  const error = entry?.error || null;

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  // Auto-load once per node when agy is active; cached thereafter until manual refresh
  useEffect(() => {
    if (nodeId) {
      void loadNodeQuota(nodeId, false);
    }
  }, [nodeId, loadNodeQuota]);

  const primaryGroup = quota ? pickPrimaryGroup(quota.groups, selectedModel) : null;
  const b5h = primaryGroup?.buckets.find((b) => b.window.toLowerCase() === '5h') || primaryGroup?.buckets[0];
  const bWeekly = primaryGroup?.buckets.find((b) => b.window.toLowerCase() === 'weekly');
  const minPct = primaryGroup
    ? Math.min(...primaryGroup.buckets.map((b) => b.remainingPercent))
    : 100;
  const tone = quotaTone(minPct);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex h-8 shrink-0 whitespace-nowrap items-center gap-1.5 rounded-xl border border-white/[0.08] bg-white/[0.025] px-2.5 text-xs text-zinc-300 transition-colors hover:border-white/[0.16] hover:bg-white/[0.05] cursor-pointer"
      >
        {loading && !quota ? (
          <>
            <Loader2 className="h-3 w-3 animate-spin text-sky-400" />
            <span className="text-zinc-400">额度</span>
          </>
        ) : primaryGroup && b5h ? (
          <>
            <span className={`h-1.5 w-1.5 rounded-full ${tone.dot}`} />
            <span className="font-mono-code tabular-nums">
              5h {b5h.remainingPercent}%{bWeekly ? ` · 周 ${bWeekly.remainingPercent}%` : ''}
            </span>
          </>
        ) : (
          <>
            <Gauge className="h-3 w-3 text-zinc-400" />
            <span>额度</span>
          </>
        )}
        <ChevronDown className={`h-3 w-3 text-zinc-500 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: 6, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 4, scale: 0.98 }}
            transition={{ duration: 0.14 }}
            className="absolute left-0 top-full z-40 mt-2 w-72 overflow-hidden rounded-2xl border border-white/[0.1] bg-[#121216]/95 p-3 shadow-[0_24px_70px_rgba(0,0,0,0.75)] backdrop-blur-2xl"
          >
            <div className="mb-2.5 flex items-center justify-between">
              <span className="text-xs font-semibold text-zinc-100">agy 额度</span>
              <button
                type="button"
                onClick={() => void loadNodeQuota(nodeId, true)}
                disabled={loading}
                className="inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-200 cursor-pointer"
              >
                {loading ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
                <span>刷新</span>
              </button>
            </div>

            {error && !quota && (
              <div className="rounded-xl border border-red-500/25 bg-red-500/10 px-2.5 py-2 text-[11.5px] text-red-300">
                {error}
              </div>
            )}

            {loading && !quota && (
              <div className="flex items-center gap-2 py-4 text-xs text-zinc-500">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
                <span>读取中...</span>
              </div>
            )}

            {quota && (
              <div className="space-y-3">
                {quota.groups.map((group) => {
                  const isActiveGroup = primaryGroup?.name === group.name;
                  return (
                    <div
                      key={group.name}
                      className={`rounded-xl border p-2.5 space-y-2 ${
                        isActiveGroup
                          ? 'border-sky-400/25 bg-sky-400/[0.04]'
                          : 'border-white/[0.07] bg-white/[0.02]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11.5px] font-medium text-zinc-200">
                          {groupDisplayName(group.name)}
                        </span>
                        {isActiveGroup && (
                          <span className="rounded-full bg-sky-400/15 px-1.5 py-0.5 text-[10px] font-medium text-sky-300">
                            当前
                          </span>
                        )}
                      </div>

                      <div className="space-y-2">
                        {group.buckets.map((bucket) => {
                          const bt = quotaTone(bucket.remainingPercent);
                          const reset = formatResetCountdown(bucket.resetTime);
                          return (
                            <div key={bucket.id} className="space-y-1">
                              <div className="flex items-center justify-between text-[11px]">
                                <span className="text-zinc-400">{windowLabel(bucket)}</span>
                                <div className="flex items-center gap-2">
                                  {reset && <span className="text-[10px] text-zinc-500">{reset}</span>}
                                  <span className={`font-mono-code font-medium tabular-nums ${bt.text}`}>
                                    {bucket.remainingPercent}%
                                  </span>
                                </div>
                              </div>
                              <div className="meter-track h-1.5 w-full overflow-hidden rounded-full">
                                <div
                                  className={`h-full rounded-full transition-all duration-300 ${bt.bar}`}
                                  style={{ width: `${Math.max(2, bucket.remainingPercent)}%` }}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
