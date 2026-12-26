import { memo } from 'react';
import { Gauge, Zap } from 'lucide-react';
import { formatCompactTokens, type ContextUsageStats, type TokenTelemetryStats } from '../lib/token-usage';

export interface TokenUsageSummaryProps {
  context: ContextUsageStats | null;
  telemetry: TokenTelemetryStats;
  isStreaming: boolean;
  onCompact: () => void;
}

export const TokenUsageSummary = memo(function TokenUsageSummary({
  context,
  telemetry,
  isStreaming,
  onCompact,
}: TokenUsageSummaryProps) {
  const visible = telemetry.hasData || Boolean(context && context.used > 0);
  const estimatedPrefix = telemetry.hasEstimated ? '~' : '';
  return (
    <div
      className={`font-mono-code mt-2 flex min-h-[24px] flex-wrap items-center justify-between gap-x-4 gap-y-1 px-1.5 text-[11px] text-zinc-500 tabular-nums transition-opacity duration-150 ${
        visible ? 'opacity-100' : 'pointer-events-none opacity-0'
      }`}
      role="group"
      aria-label="上下文与 Token 用量"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {telemetry.speed != null && telemetry.speed > 0 && (
          <span className={`inline-flex items-center gap-1 ${isStreaming ? 'text-sky-400' : 'text-zinc-400'}`} title="生成速度">
            <Zap className={`h-3 w-3 ${isStreaming ? 'animate-pulse' : ''}`} aria-hidden="true" />
            <span>{telemetry.speedEstimated ? '~' : ''}{telemetry.speed.toFixed(1)} tok/s</span>
          </span>
        )}
        {telemetry.totalTokens > 0 && (
          <span
            title={`累计输入 ${telemetry.totalInput.toLocaleString()} · 输出 ${telemetry.totalOutput.toLocaleString()}${
              telemetry.totalCached > 0 ? ` · 缓存 ${telemetry.totalCached.toLocaleString()}` : ''
            }${telemetry.totalThinking > 0 ? ` · 思考 ${telemetry.totalThinking.toLocaleString()}` : ''}`}
            className="inline-flex items-center gap-1.5 text-zinc-500"
          >
            <span>↑{telemetry.hasEstimatedInput ? '~' : ''}{formatCompactTokens(telemetry.totalInput)}</span>
            <span>↓{estimatedPrefix}{formatCompactTokens(telemetry.totalOutput)}</span>
            <span className="text-zinc-400">总 {formatCompactTokens(telemetry.totalTokens)}</span>
          </span>
        )}
      </div>

      {context && context.used > 0 && (
        <button
          type="button"
          onClick={onCompact}
          aria-label={`上下文占用 ${context.estimated ? '约 ' : ''}${context.used.toLocaleString()} / ${context.limit.toLocaleString()} tokens，${context.pct}%，点击输入 /compact`}
          title={`上下文 ${context.estimated ? '约 ' : ''}${context.used.toLocaleString()} / ${context.limit.toLocaleString()} tokens (${context.pct}%) · 剩余 ${context.remaining.toLocaleString()} · 点击输入 /compact`}
          className="inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 rounded-md px-1.5 py-0.5 text-[11px] transition-colors hover:bg-white/[0.06] hover:text-zinc-200 cursor-pointer"
        >
          <Gauge className="h-3 w-3 text-zinc-500" aria-hidden="true" />
          <span className="hidden text-zinc-500 sm:inline">上下文</span>
          <span className="meter-track h-1.5 w-10 overflow-hidden rounded-full" aria-hidden="true">
            <span
              className={`block h-full rounded-full transition-all duration-300 ${context.barClass}`}
              style={{ width: `${Math.max(4, context.pct)}%` }}
            />
          </span>
          <span className={context.textClass}>
            {context.estimated ? '~' : ''}{formatCompactTokens(context.used)} / {formatCompactTokens(context.limit)}
          </span>
          <span className="text-[11px] text-zinc-500">{context.pct}%</span>
        </button>
      )}
    </div>
  );
});
