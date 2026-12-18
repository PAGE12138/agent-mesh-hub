import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertTriangle,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FilePenLine,
  FileText,
  Globe,
  Image as ImageIcon,
  Info,
  Loader2,
  Network,
  RefreshCw,
  Search,
  Square,
  Terminal,
  Wrench,
  XCircle,
} from 'lucide-react';
import type { ChatStep } from '@agenthub/shared';
import { Button } from './ui/primitives';

interface ToolMeta {
  label: string;
  icon: typeof Wrench;
  accentClass: string;
}

function classifyStep(st: ChatStep): ToolMeta {
  const tn = (st.toolName || st.title || '').toLowerCase();
  if (st.kind === 'thinking') {
    return { label: '深度思考', icon: Brain, accentClass: 'text-violet-400' };
  }
  if (st.kind === 'delegation' || tn.includes('dispatch')) {
    return { label: '跨机派发', icon: Network, accentClass: 'text-sky-400' };
  }
  if (st.kind === 'ssh' || tn.includes('remote_ssh')) {
    return { label: '远端 SSH', icon: Terminal, accentClass: 'text-sky-400' };
  }
  if (st.kind === 'info') {
    return { label: '连接状态', icon: Info, accentClass: 'text-zinc-400' };
  }
  if (
    tn.includes('bash') ||
    tn.includes('command') ||
    tn.includes('shell') ||
    tn.includes('exec')
  ) {
    return { label: '运行命令', icon: Terminal, accentClass: 'text-emerald-400' };
  }
  if (tn.includes('read') || tn.includes('view') || tn.includes('cat')) {
    return { label: '读取文件', icon: FileText, accentClass: 'text-sky-400' };
  }
  if (
    tn.includes('edit') ||
    tn.includes('write') ||
    tn.includes('patch') ||
    tn.includes('file_change') ||
    tn.includes('replace')
  ) {
    return { label: '编辑文件', icon: FilePenLine, accentClass: 'text-amber-400' };
  }
  if (tn.includes('grep') || tn.includes('glob') || tn.includes('find') || tn.includes('ls')) {
    return { label: '搜索定位', icon: Search, accentClass: 'text-cyan-400' };
  }
  if (tn.includes('web') || tn.includes('fetch') || tn.includes('browser')) {
    return { label: '联网检索', icon: Globe, accentClass: 'text-indigo-400' };
  }
  if (tn.includes('image') || tn.includes('view_image')) {
    return { label: '查看图片', icon: ImageIcon, accentClass: 'text-sky-400' };
  }
  return { label: st.toolName || '调用工具', icon: Wrench, accentClass: 'text-zinc-300' };
}

function formatDuration(ms?: number): string {
  if (!ms || ms < 50) return '';
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function StepRow({
  step,
  isStreaming,
}: {
  step: ChatStep;
  isStreaming: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const meta = classifyStep(step);
  const Icon = meta.icon;
  const isRunning = isStreaming && step.status === 'running';
  const isError = step.status === 'error' || (!isStreaming && step.status === 'running');
  const hasExpandable = Boolean(step.inputPreview || step.outputPreview);

  const primaryLine =
    step.kind === 'thinking'
      ? (step.detail || step.title).replace(/\s+/g, ' ').slice(0, 140)
      : (step.detail || step.title).replace(/\s+/g, ' ').slice(0, 140);

  return (
    <div className="rounded-xl border border-white/[0.06] bg-white/[0.02] transition-colors hover:border-white/[0.11]">
      <button
        type="button"
        onClick={() => hasExpandable && setExpanded((v) => !v)}
        className={`flex w-full items-center gap-2.5 px-3 py-2 text-left text-xs ${
          hasExpandable ? 'cursor-pointer' : 'cursor-default'
        }`}
      >
        {/* Status / Category Icon */}
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-white/[0.04]">
          {isRunning ? (
            <Loader2 className="h-3 w-3 animate-spin text-sky-400" />
          ) : isError ? (
            <XCircle className="h-3 w-3 text-red-400" />
          ) : (
            <Icon className={`h-3 w-3 ${meta.accentClass}`} />
          )}
        </span>

        {/* Action Pill */}
        <span className="shrink-0 font-medium text-zinc-200">
          {meta.label}
        </span>

        {/* Concise Target / Argument */}
        <span className="font-mono-code min-w-0 flex-1 truncate text-[11.5px] text-zinc-400">
          {primaryLine}
        </span>

        {/* Right: Duration + Status + Chevron */}
        <div className="flex shrink-0 items-center gap-1.5 text-[10.5px] text-zinc-500">
          {step.durationMs ? <span className="font-mono-code">{formatDuration(step.durationMs)}</span> : null}
          {!isRunning && !isError && <CheckCircle2 className="h-3 w-3 text-emerald-400/80" />}
          {hasExpandable &&
            (expanded ? (
              <ChevronDown className="h-3 w-3 text-zinc-500" />
            ) : (
              <ChevronRight className="h-3 w-3 text-zinc-500" />
            ))}
        </div>
      </button>

      <AnimatePresence initial={false}>
        {expanded && hasExpandable && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.14 }}
            className="overflow-hidden border-t border-white/[0.05]"
          >
            <div className="space-y-2 px-3 py-2.5">
              {step.inputPreview && (
                <div>
                  <div className="mb-1 text-[10px] font-medium uppercase tracking-wider text-zinc-500">
                    {step.kind === 'thinking' ? '思考内容' : '调用参数 / 命令'}
                  </div>
                  <pre className="font-mono-code max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-white/[0.06] bg-[#0b0b0f] p-2.5 text-[11px] leading-relaxed text-zinc-300">
                    {step.inputPreview}
                  </pre>
                </div>
              )}
              {step.outputPreview && (
                <div>
                  <div className="mb-1 text-[10px] font-medium uppercase tracking-wider text-zinc-500">
                    工具返回
                  </div>
                  <pre className="font-mono-code max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-white/[0.06] bg-[#0b0b0f] p-2.5 text-[11px] leading-relaxed text-zinc-300">
                    {step.outputPreview}
                  </pre>
                </div>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/**
 * dsh / DeepSeek Agent-style live activity & tool execution feed.
 * - Expanded automatically while the agent is streaming so users see live thinking & tool calls in real time.
 * - Collapses neatly into a crisp single-line summary bar once completed (click to inspect anytime).
 */
export function AgentActivityFeed({
  steps,
  isStreaming,
  totalDurationMs,
  contentLength = 0,
  onAbort,
  onRetryStalled,
}: {
  steps: ChatStep[];
  isStreaming: boolean;
  totalDurationMs?: number | null;
  contentLength?: number;
  onAbort?: () => void;
  onRetryStalled?: () => void;
}) {
  const [userToggled, setUserToggled] = useState<boolean | null>(null);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const lastActivityRef = useRef<number>(Date.now());
  const prevSigRef = useRef<string>('');

  // Live elapsed timer while streaming
  useEffect(() => {
    if (!isStreaming) return;
    const t = setInterval(() => setNowTick(Date.now()), 500);
    return () => clearInterval(t);
  }, [isStreaming]);

  // Reset user override when a new streaming run starts
  useEffect(() => {
    if (isStreaming) setUserToggled(null);
  }, [isStreaming]);

  // Track last meaningful activity timestamp (ignoring periodic stall-warn updates)
  const nonStallSteps = (steps || []).filter((s) => s.id !== 'stall-warn');
  const sig = `${contentLength}:${nonStallSteps.map((s) => `${s.id}:${s.status}:${s.outputPreview?.length || 0}`).join('|')}`;
  useEffect(() => {
    if (sig !== prevSigRef.current) {
      prevSigRef.current = sig;
      const latestStepTs = nonStallSteps.reduce((acc, s) => Math.max(acc, s.ts + (s.durationMs || 0)), 0);
      lastActivityRef.current = Math.max(Date.now(), latestStepTs);
    }
  }, [sig, nonStallSteps]);

  if (!steps || steps.length === 0) return null;

  const backendStallStep = steps.find((s) => s.id === 'stall-warn');
  // Filter out redundant pure ssh-init & stall-warn rows from the tool timeline
  const substantive = nonStallSteps.filter((s) => s.kind !== 'info');
  const displaySteps = substantive.length > 0 ? substantive : nonStallSteps;
  const activeStep = [...displaySteps].reverse().find((s) => s.status === 'running') || displaySteps[displaySteps.length - 1];
  const activeMeta = activeStep ? classifyStep(activeStep) : null;

  const latestKnownActivity = Math.max(
    lastActivityRef.current,
    nonStallSteps.reduce((acc, s) => Math.max(acc, s.ts + (s.durationMs || 0)), 0),
  );
  const clientSilentSec = isStreaming ? Math.max(0, Math.floor((nowTick - latestKnownActivity) / 1000)) : 0;
  const backendSilentSec =
    isStreaming && backendStallStep ? Math.max(0, Math.floor((nowTick - backendStallStep.ts) / 1000)) : 0;
  const silentSec = Math.max(clientSilentSec, backendSilentSec);
  const isStalled = isStreaming && (Boolean(backendStallStep) || silentSec >= 90);

  const isOpen = userToggled !== null ? userToggled : isStreaming;

  const toolCount = displaySteps.filter((s) => s.kind === 'tool' || s.kind === 'delegation' || s.kind === 'ssh').length;
  const thinkCount = displaySteps.filter((s) => s.kind === 'thinking').length;
  const firstTs = nonStallSteps[0]?.ts || nowTick;
  const elapsedSec = isStreaming
    ? `${Math.max(0.1, (nowTick - firstTs) / 1000).toFixed(1)}s`
    : totalDurationMs
      ? `${(totalDurationMs / 1000).toFixed(1)}s`
      : '';

  const summaryBits: string[] = [];
  if (thinkCount > 0) summaryBits.push(`思考 ${thinkCount}`);
  if (toolCount > 0) summaryBits.push(`调用工具 ${toolCount} 次`);
  if (summaryBits.length === 0) summaryBits.push(`${displaySteps.length} 步`);

  return (
    <div className="ml-8 space-y-2">
      {/* Header / Summary Bar */}
      <button
        type="button"
        onClick={() => setUserToggled(!isOpen)}
        className={`inline-flex max-w-full items-center gap-2 rounded-xl border px-3 py-1.5 text-xs transition-colors cursor-pointer ${
          isStalled
            ? 'border-amber-400/40 bg-amber-400/12 text-amber-200'
            : isStreaming
              ? 'border-sky-400/30 bg-sky-400/10 text-zinc-100'
              : 'border-white/[0.08] bg-white/[0.025] text-zinc-400 hover:border-white/[0.15] hover:text-zinc-200'
        }`}
      >
        {isStalled ? (
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" />
        ) : isStreaming ? (
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-sky-400" />
        ) : (
          <Wrench className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
        )}

        <span className="truncate font-medium">
          {isStalled
            ? `已静默等待上游模型 ${silentSec}s`
            : isStreaming && activeMeta
              ? `正在${activeMeta.label}${activeStep?.detail ? ` · ${activeStep.detail.slice(0, 42)}` : ''}`
              : `执行轨迹 · ${summaryBits.join(' · ')}`}
        </span>

        {elapsedSec && (
          <span className="font-mono-code shrink-0 text-[10.5px] opacity-75">{elapsedSec}</span>
        )}

        {isOpen ? (
          <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-65" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 shrink-0 opacity-65" />
        )}
      </button>

      {/* Silent Stall Recovery Banner */}
      {isStalled && (
        <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-amber-400/35 bg-amber-400/[0.07] px-3.5 py-2.5 text-xs">
          <div className="flex items-center gap-2 text-amber-200">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" />
            <span>上游模型已静默无响应 {silentSec} 秒，可能已卡住</span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {onRetryStalled && (
              <Button size="sm" variant="primary" onClick={onRetryStalled}>
                <RefreshCw className="h-3 w-3" /> 停止并重试
              </Button>
            )}
            {onAbort && (
              <Button size="sm" variant="danger" onClick={onAbort}>
                <Square className="h-3 w-3" /> 停止
              </Button>
            )}
          </div>
        </div>
      )}

      {/* Live Timeline Feed */}
      <AnimatePresence initial={false}>
        {isOpen && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.16 }}
            className="overflow-hidden"
          >
            <div className="space-y-1.5 border-l-2 border-white/[0.08] pl-3">
              {displaySteps.map((st) => (
                <StepRow key={st.id} step={st} isStreaming={isStreaming} />
              ))}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
