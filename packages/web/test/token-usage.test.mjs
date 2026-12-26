import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const vite = await createServer({
  root: fileURLToPath(new URL('../', import.meta.url)),
  configFile: false,
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, hmr: false, watch: null },
});
const { deriveTokenUsageSummary, estimateClientTokens, formatCompactTokens } =
  await vite.ssrLoadModule('/src/lib/token-usage.ts');
test.after(() => vite.close());

const message = (id, role, content, extra = {}) => ({
  id,
  conversationId: 'chat',
  role,
  content,
  mentions: [],
  steps: [],
  status: 'done',
  nodeId: 'node',
  agent: 'codex',
  model: 'gpt-5',
  error: null,
  durationMs: null,
  createdAt: Number(id.replace(/\D/g, '')) || 1,
  ...extra,
});

test('formats compact values and estimates mixed CJK content', () => {
  assert.equal(formatCompactTokens(999), '999');
  assert.equal(formatCompactTokens(12_400), '12k');
  assert.equal(formatCompactTokens(1_250_000), '1.3M');
  assert.ok(estimateClientTokens('中文内容') > estimateClientTokens('abcd'));
});

test('derives context and cumulative telemetry in one summary', () => {
  const records = [
    message('1', 'user', 'hello'),
    message('2', 'assistant', 'answer', {
      usage: {
        inputTokens: 1200,
        outputTokens: 300,
        cachedTokens: 400,
        thinkingTokens: 50,
        contextTokens: 1200,
        contextWindow: 200_000,
        tokensPerSec: 44.5,
        estimated: false,
      },
    }),
  ];
  const result = deriveTokenUsageSummary(records, 'codex', 'gpt-5');
  assert.deepEqual(result.context && {
    used: result.context.used,
    limit: result.context.limit,
    pct: result.context.pct,
    remaining: result.context.remaining,
    estimated: result.context.estimated,
  }, { used: 1200, limit: 200_000, pct: 1, remaining: 198_800, estimated: false });
  assert.equal(result.telemetry.totalInput, 1200);
  assert.equal(result.telemetry.totalOutput, 300);
  assert.equal(result.telemetry.totalCached, 400);
  assert.equal(result.telemetry.totalThinking, 50);
  assert.equal(result.telemetry.totalTokens, 1500);
  assert.equal(result.telemetry.speed, 44.5);
  assert.equal(result.telemetry.hasEstimated, false);
});

test('successful compaction resets context while a failed compaction keeps prior context', () => {
  const base = [
    message('1', 'assistant', 'old', { usage: { inputTokens: 5000, outputTokens: 100, contextTokens: 5000, contextWindow: 200_000 } }),
    message('2', 'user', '/compact'),
    message('3', 'assistant', 'summary', { usage: { inputTokens: 800, outputTokens: 40, contextTokens: 800, contextWindow: 200_000 } }),
    message('4', 'user', 'new question'),
  ];
  const compacted = deriveTokenUsageSummary(base, 'codex', 'gpt-5');
  assert.equal(compacted.context?.used, 800);

  const failed = [...base];
  failed[2] = { ...failed[2], status: 'error', error: 'failed' };
  const retained = deriveTokenUsageSummary(failed, 'codex', 'gpt-5');
  assert.equal(retained.context?.used, 5000);
});

test('uses a separate streaming record once and marks mixed estimates', () => {
  const done = message('1', 'assistant', 'done', {
    usage: { inputTokens: 100, outputTokens: 20, contextTokens: 100, contextWindow: 1000, estimated: false },
  });
  const streaming = message('2', 'assistant', 'streaming', {
    status: 'streaming',
    usage: { inputTokens: 200, outputTokens: 30, contextTokens: 200, contextWindow: 1000, estimated: true },
  });
  const result = deriveTokenUsageSummary([done], 'codex', 'gpt-5', streaming);
  assert.equal(result.telemetry.totalInput, 300);
  assert.equal(result.telemetry.totalOutput, 50);
  assert.equal(result.telemetry.hasEstimatedInput, true);
  assert.equal(result.telemetry.hasEstimatedOutput, true);
  assert.equal(result.context?.used, 200);

  const duplicate = deriveTokenUsageSummary([done, streaming], 'codex', 'gpt-5', streaming);
  assert.equal(duplicate.telemetry.totalTokens, result.telemetry.totalTokens);
});

test('ignores clearly cumulative legacy input while retaining valid output', () => {
  const result = deriveTokenUsageSummary([
    message('1', 'assistant', 'legacy', {
      usage: { inputTokens: 700_000, outputTokens: 40, contextTokens: 700_000, contextWindow: 200_000 },
    }),
  ], 'codex', 'gpt-5');
  assert.equal(result.telemetry.totalInput, 0);
  assert.equal(result.telemetry.totalOutput, 40);
  assert.ok(result.context?.estimated);
  assert.ok(result.context.used < 100);
});
