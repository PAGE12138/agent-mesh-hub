import type { AgentType, ChatMessageRecord, MessageUsage } from '@agenthub/shared';

export interface ContextUsageStats {
  used: number;
  limit: number;
  pct: number;
  remaining: number;
  estimated: boolean;
  barClass: string;
  textClass: string;
}

export interface TokenTelemetryStats {
  totalInput: number;
  totalOutput: number;
  totalCached: number;
  totalThinking: number;
  totalTokens: number;
  hasEstimatedInput: boolean;
  hasEstimatedOutput: boolean;
  hasEstimated: boolean;
  speed: number | null;
  speedEstimated: boolean;
  hasData: boolean;
}

export interface TokenUsageSummary {
  context: ContextUsageStats | null;
  telemetry: TokenTelemetryStats;
}

export function formatCompactTokens(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n >= 1_000_000) {
    const v = n / 1_000_000;
    return `${v >= 10 || Number.isInteger(v) ? v.toFixed(0) : v.toFixed(1).replace(/\.0$/, '')}M`;
  }
  if (n >= 10_000) return `${(n / 1000).toFixed(0)}k`;
  if (n >= 1_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  return `${Math.round(n)}`;
}

export function inferClientContextWindow(agent: AgentType, model: string): number {
  const m = (model || '').toLowerCase();
  if (m.includes('gemini')) return 1_000_000;
  if (m.includes('claude')) return 200_000;
  if (m.includes('gpt-5') || m.includes('codex')) return 200_000;
  if (m.includes('gpt-4.1')) return 1_000_000;
  if (m.includes('o1') || m.includes('o3') || m.includes('o4')) return 200_000;
  if (agent === 'agy') return 1_000_000;
  if (agent === 'claude') return 200_000;
  if (agent === 'codex') return 200_000;
  return 128_000;
}

/** A deliberately conservative client estimate used before a provider reports usage. */
export function estimateClientTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0x4e00 && code <= 0x9fff) cjk++;
  }
  const rest = text.length - cjk;
  return Math.max(1, Math.round(cjk * 1.45 + rest / 3.7));
}

function finiteNonNegative(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
}

function contextLimit(usage: MessageUsage | undefined, fallback: number): number {
  const value = finiteNonNegative(usage?.contextWindow);
  return value > 0 ? value : fallback;
}

function plausible(value: number, limit: number, multiplier = 1): boolean {
  return value > 0 && value <= limit * multiplier;
}

function contextMeter(used: number, limit: number, estimated: boolean): ContextUsageStats {
  const safeLimit = Math.max(1, limit);
  const safeUsed = Math.max(0, used);
  const pct = Math.min(100, Math.round((safeUsed / safeLimit) * 100));
  return {
    used: safeUsed,
    limit: safeLimit,
    pct,
    remaining: Math.max(0, safeLimit - safeUsed),
    estimated,
    barClass: pct >= 88 ? 'bg-red-500' : pct >= 70 ? 'bg-amber-500' : 'bg-sky-500',
    textClass: pct >= 88 ? 'text-red-400' : pct >= 70 ? 'text-amber-400' : 'text-zinc-300',
  };
}

function latestSuccessfulCompactStart(messages: readonly ChatMessageRecord[]): number {
  let pendingCompact = -1;
  let start = 0;
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];
    if (message.role === 'user' && /^\/compact(?:\s|$)/i.test(message.content.trim())) {
      pendingCompact = i;
      continue;
    }
    if (pendingCompact >= 0 && message.role === 'assistant') {
      if (message.status !== 'error') start = pendingCompact + 1;
      pendingCompact = -1;
    }
  }
  return start;
}

function messageRecords(
  messages: readonly ChatMessageRecord[],
  streamingMessage?: ChatMessageRecord | null,
): readonly ChatMessageRecord[] {
  if (!streamingMessage) return messages;
  const index = messages.findIndex((message) => message.id === streamingMessage.id);
  if (index < 0) return [...messages, streamingMessage];
  if (messages[index] === streamingMessage) return messages;
  const next = messages.slice();
  next[index] = streamingMessage;
  return next;
}

export function deriveTokenUsageSummary(
  messages: readonly ChatMessageRecord[],
  agent: AgentType,
  model: string,
  streamingMessage?: ChatMessageRecord | null,
): TokenUsageSummary {
  const records = messageRecords(messages, streamingMessage);
  const defaultLimit = inferClientContextWindow(agent, model);
  const compactStart = latestSuccessfulCompactStart(records);
  let latestContext: { used: number; limit: number; estimated: boolean } | null = null;
  let estimatedContext = 0;

  let totalInput = 0;
  let totalOutput = 0;
  let totalCached = 0;
  let totalThinking = 0;
  let hasEstimatedInput = false;
  let hasEstimatedOutput = false;
  let speed: number | null = null;
  let speedEstimated = false;

  for (let i = 0; i < records.length; i++) {
    const message = records[i];
    if (i >= compactStart) estimatedContext += estimateClientTokens(message.content);
    if (message.role !== 'assistant' || !message.usage) continue;

    const usage = message.usage;
    const limit = contextLimit(usage, defaultLimit);
    const input = finiteNonNegative(usage.inputTokens);
    const output = finiteNonNegative(usage.outputTokens);
    const cached = finiteNonNegative(usage.cachedTokens);
    const thinking = finiteNonNegative(usage.thinkingTokens);
    const isEstimated = Boolean(usage.estimated);

    // Older Codex rows could contain cumulative thread totals. Ignore only values
    // that are clearly larger than one turn while retaining valid fields from the row.
    if (input > 0 && input <= limit * 3) {
      totalInput += input;
      if (isEstimated) hasEstimatedInput = true;
    }
    if (output > 0 && output <= limit) {
      totalOutput += output;
      if (isEstimated) hasEstimatedOutput = true;
    }
    if (cached > 0 && cached <= limit * 3) totalCached += cached;
    if (thinking > 0 && thinking <= limit) totalThinking += thinking;

    const failedCompactReply =
      message.status === 'error' &&
      i > 0 &&
      records[i - 1].role === 'user' &&
      /^\/compact(?:\s|$)/i.test(records[i - 1].content.trim());
    const reportedContext = finiteNonNegative(usage.contextTokens) || input;
    if (!failedCompactReply && i >= compactStart && plausible(reportedContext, limit, 1.5)) {
      latestContext = { used: reportedContext, limit, estimated: isEstimated };
    }
    const reportedSpeed = usage.tokensPerSec;
    if (reportedSpeed && Number.isFinite(reportedSpeed) && reportedSpeed > 0 && reportedSpeed < 5000) {
      speed = reportedSpeed;
      speedEstimated = isEstimated;
    }
  }

  const telemetry: TokenTelemetryStats = {
    totalInput,
    totalOutput,
    totalCached,
    totalThinking,
    totalTokens: totalInput + totalOutput,
    hasEstimatedInput,
    hasEstimatedOutput,
    hasEstimated: hasEstimatedInput || hasEstimatedOutput,
    speed,
    speedEstimated,
    hasData: speed !== null || totalInput > 0 || totalOutput > 0,
  };

  if (!latestContext && estimatedContext > 0) {
    latestContext = { used: estimatedContext, limit: defaultLimit, estimated: true };
  }
  return {
    context: latestContext ? contextMeter(latestContext.used, latestContext.limit, latestContext.estimated) : null,
    telemetry,
  };
}
