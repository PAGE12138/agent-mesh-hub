import { memo, useEffect, useMemo, useRef, useState } from 'react';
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

const VISIBLE_STEP_WINDOW = 20;

interface ToolMeta {
  label: string;
  icon: typeof Wrench;
  accentClass: string;
}

function classifyStep(st: ChatStep): ToolMeta {
  if (st.codexChild) {
    return { label: st.title, icon: Network, accentClass: 'text-sky-400' };
  }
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

const StepRow = memo(function StepRow({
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

  const primaryLine = (step.detail || step.title).replace(/\s+/g, ' ').slice(0, 140);

  return (
    <div className="ovis-tonal-well rounded-xl transition-colors hover:bg-white/[0.04]">
      <button
        type="button"
        onClick={() => hasExpandable && setExpanded((v) => !v)}
        className={`flex w-full items-center gap-2.5 px-3 py-2 text-left text-xs ${
          hasExpandable ? 'cursor-pointer' : 'cursor-default'
        }`}
      >
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-white/[0.04]">
          {isRunning ? (
            <Loader2 className="h-3 w-3 animate-spin text-sky-400" />
          ) : isError ? (
            <XCircle className="h-3 w-3 text-red-400" />
          ) : (
            <Icon className={`h-3 w-3 ${meta.accentClass}`} />
          )}
        </span>

        <span className="shrink-0 font-medium text-zinc-200">{meta.label}</span>

        <span className="font-mono-code min-w-0 flex-1 truncate text-[11.5px] text-zinc-400">
          {primaryLine}
        </span>

        <div className="flex shrink-0 items-center gap-1.5 text-[11px] text-zinc-500">
          {step.durationMs ? (
            <span className="font-mono-code tabular-nums">{formatDuration(step.durationMs)}</span>
          ) : null}
          {!isRunning && !isError && <CheckCircle2 className="h-3 w-3 text-emerald-400/80" />}
          {hasExpandable &&
            (expanded ? (
              <ChevronDown className="h-3 w-3 text-zinc-500" />
            ) : (
              <ChevronRight className="h-3 w-3 text-zinc-500" />
            ))}
        </div>
      </button>

      {/* Lazy-mount <pre> payloads only when expanded so rapid multi-command runs stay zero-bloat */}
      {hasExpandable && expanded && (
        <div className="space-y-2 border-t border-white/[0.06] px-3 py-2.5">
          {step.inputPreview && (
            <div>
              <div className="mb-1 text-[11px] font-medium text-zinc-500">
                {step.kind === 'thinking' ? '思考内容' : '调用参数 / 命令'}
              </div>
              <pre className="font-mono-code max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-[#0b0b0f] p-2.5 text-[11.5px] leading-relaxed text-zinc-300">
                {step.inputPreview}
              </pre>
            </div>
          )}
          {step.outputPreview && (
            <div>
              <div className="mb-1 text-[11px] font-medium text-zinc-500">工具返回</div>
              <pre className="font-mono-code max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-[#0b0b0f] p-2.5 text-[11.5px] leading-relaxed text-zinc-300">
                {step.outputPreview}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
});

/**
 * Live activity & tool execution feed.
 * - Expanded automatically while streaming; collapses into a compact summary bar when finished.
 * - Lazy-mounts step list & <pre> payloads and windows long runs to the latest 20 steps so rapid command bursts stay 60fps.
 */
export const AgentActivityFeed = memo(function AgentActivityFeed({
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
  const [showAllSteps, setShowAllSteps] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const lastActivityRef = useRef<number>(Date.now());
  const prevSigRef = useRef<string>('');

  // Live elapsed timer while streaming (1s tick keeps main thread quiet during rapid bursts)
  useEffect(() => {
    if (!isStreaming) return;
    setNowTick(Date.now());
    const t = setInterval(() => setNowTick(Date.now()), 1000);
    return () => clearInterval(t);
  }, [isStreaming]);

  useEffect(() => {
    if (isStreaming) {
      setUserToggled(null);
      setShowAllSteps(false);
    }
  }, [isStreaming]);

  const { nonStallSteps, backendStallStep, displaySteps, latestStepTs, sig, toolCount, thinkCount } = useMemo(() => {
    const src = steps || [];
    let stall: ChatStep | undefined;
    const nonStall: ChatStep[] = [];
    const substantive: ChatStep[] = [];
    let latestTs = 0;
    let tools = 0;
    let thinks = 0;

    for (let i = 0; i < src.length; i++) {
      const s = src[i];
      if (s.id === 'stall-warn') {
        stall = s;
        continue;
      }
      nonStall.push(s);
      const t = s.ts + (s.durationMs || 0);
      if (t > latestTs) latestTs = t;
      if (s.kind !== 'info') substantive.push(s);
    }

    const disp = substantive.length > 0 ? substantive : nonStall;
    for (let i = 0; i < disp.length; i++) {
      const k = disp[i].kind;
      if (k === 'tool' || k === 'delegation' || k === 'ssh') tools++;
      else if (k === 'thinking') thinks++;
    }

    const last = nonStall[nonStall.length - 1];
    const signature = `${contentLength}:${nonStall.length}:${last?.id || ''}:${last?.status || ''}:${last?.outputPreview?.length || 0}`;

    return {
      nonStallSteps: nonStall,
      backendStallStep: stall,
      displaySteps: disp,
      latestStepTs: latestTs,
      sig: signature,
      toolCount: tools,
      thinkCount: thinks,
    };
  }, [steps, contentLength]);

  useEffect(() => {
    if (sig !== prevSigRef.current) {
      prevSigRef.current = sig;
      lastActivityRef.current = Math.max(Date.now(), latestStepTs);
    }
  }, [sig, latestStepTs]);

  if (!steps || steps.length === 0) return null;

  let activeStep: ChatStep | undefined;
  for (let i = displaySteps.length - 1; i >= 0; i--) {
    if (displaySteps[i].status === 'running') {
      activeStep = displaySteps[i];
      break;
    }
  }
  if (!activeStep) activeStep = displaySteps[displaySteps.length - 1];
  const activeMeta = activeStep ? classifyStep(activeStep) : null;

  const latestKnownActivity = Math.max(lastActivityRef.current, latestStepTs);
  const clientSilentSec = isStreaming ? Math.max(0, Math.floor((nowTick - latestKnownActivity) / 1000)) : 0;
  const backendSilentSec =
    isStreaming && backendStallStep ? Math.max(0, Math.floor((nowTick - backendStallStep.ts) / 1000)) : 0;
  const silentSec = Math.max(clientSilentSec, backendSilentSec);
  const isStalled = isStreaming && (Boolean(backendStallStep) || silentSec >= 90);

  const isOpen = userToggled !== null ? userToggled : isStreaming;

  const firstTs = nonStallSteps[0]?.ts || nowTick;
  const elapsedSec = isStreaming
    ? `${Math.max(1, Math.round((nowTick - firstTs) / 1000))}s`
    : totalDurationMs
      ? `${(totalDurationMs / 1000).toFixed(1)}s`
      : '';

  const summaryBits: string[] = [];
  if (thinkCount > 0) summaryBits.push(`思考 ${thinkCount}`);
  if (toolCount > 0) summaryBits.push(`调用工具 ${toolCount} 次`);
  if (summaryBits.length === 0) summaryBits.push(`${displaySteps.length} 步`);

  const hiddenStepCount =
    !showAllSteps && displaySteps.length > VISIBLE_STEP_WINDOW
      ? displaySteps.length - VISIBLE_STEP_WINDOW
      : 0;
  const visibleSteps = hiddenStepCount > 0 ? displaySteps.slice(-VISIBLE_STEP_WINDOW) : displaySteps;

  return (
    <div className="ml-8 space-y-2">
      {/* Header / Summary Bar */}
      <button
        type="button"
        onClick={() => setUserToggled(!isOpen)}
        className={`inline-flex max-w-full items-center gap-2 rounded-xl px-3 py-1.5 text-xs transition-colors cursor-pointer active:scale-[0.985] ${
          isStalled
            ? 'bg-amber-400/12 text-amber-200'
            : isStreaming
              ? 'bg-sky-400/10 text-zinc-100'
              : 'ovis-pill-surface text-zinc-400 hover:text-zinc-200'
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
          <span className="font-mono-code shrink-0 text-[11px] text-zinc-500 tabular-nums">{elapsedSec}</span>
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

      {/* Live Timeline Feed — mounted only when expanded, windowed on long runs */}
      {isOpen && (
        <div
          className={`space-y-1.5 border-l-2 border-white/[0.08] pl-3 pt-0.5 ${
            displaySteps.length > 10 ? 'max-h-[420px] overflow-y-auto pr-1' : ''
          }`}
        >
          {hiddenStepCount > 0 && (
            <button
              type="button"
              onClick={() => setShowAllSteps(true)}
              className="ovis-pill-surface inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11.5px] text-zinc-400 transition-colors hover:text-zinc-100 cursor-pointer shrink-0 whitespace-nowrap"
            >
              <ChevronRight className="h-3 w-3" />
              <span>展开更早 {hiddenStepCount} 步</span>
            </button>
          )}
          {showAllSteps && displaySteps.length > VISIBLE_STEP_WINDOW && (
            <button
              type="button"
              onClick={() => setShowAllSteps(false)}
              className="ovis-pill-surface inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11.5px] text-zinc-400 transition-colors hover:text-zinc-100 cursor-pointer shrink-0 whitespace-nowrap"
            >
              <ChevronDown className="h-3 w-3" />
              <span>仅看最近 {VISIBLE_STEP_WINDOW} 步</span>
            </button>
          )}
          {visibleSteps.map((st) => (
            <StepRow key={st.id} step={st} isStreaming={isStreaming} />
          ))}
        </div>
      )}
    </div>
  );
});
