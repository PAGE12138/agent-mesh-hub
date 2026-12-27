import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { after, test } from 'node:test';

const data = mkdtempSync(join(tmpdir(), 'ovis-capability-'));
after(() => rmSync(data, { recursive: true, force: true }));

const { HubStore } = await import('../dist/db/store.js');
const { rankCapabilityCandidates, selectCapabilityCandidate, pathAllowed } = await import('../dist/chat/capability-scheduler.js');

test('allowed working directories normalize traversal before checking roots', () => {
  assert.equal(pathAllowed('/srv/projects/ovis', ['/srv/projects']), true);
  assert.equal(pathAllowed('/srv/projects/../../etc', ['/srv/projects']), false);
  assert.equal(pathAllowed('C:\\Allowed\\repo', ['c:/allowed']), true);
  assert.equal(pathAllowed('C:\\Allowed\\..\\Windows', ['C:/Allowed']), false);
});

function node(db, id, extra = {}) {
  return db.upsertNode({
    id,
    name: id,
    host: `${id}.invalid`,
    username: 'fixture',
    agents: ['codex'],
    ...extra,
  });
}

test('capability ranking matches agent, cached model, directory, tags and resources', () => {
  const db = new HubStore(':memory:');
  const strong = node(db, 'strong', {
    tags: ['gpu', 'linux'],
    capabilities: { gpu: true, allowedCwds: ['/srv/projects'] },
  });
  node(db, 'weak', { tags: ['linux'] });
  db.updateNodeProbe(strong.id, {
    status: 'online', cpuCores: 8, memTotalMb: 16_000, memAvailMb: 12_000, loadAvg: '0.5 0.5 0.5',
  });
  db.updateNodeProbe('weak', {
    status: 'online', cpuCores: 2, memTotalMb: 4_000, memAvailMb: 512, loadAvg: '3.5 3.5 3.5',
  });
  db.setCachedModels(strong.id, 'codex', [{ id: 'gpt-5-codex', label: 'GPT-5 Codex' }], true);

  const ranked = rankCapabilityCandidates(db, {
    agent: 'codex', model: 'gpt-5-codex', cwd: '/srv/projects/ovis',
    requiredTags: ['gpu'], requireGpu: true, minFreeMemMb: 2_000,
  });
  assert.equal(ranked[0].nodeId, 'strong');
  assert.equal(ranked[0].eligible, true);
  assert.match(ranked[1].rejections.join(' '), /没有 GPU 能力/);
  assert.equal(selectCapabilityCandidate(db, { agent: 'codex', cwd: '/srv/projects/ovis', requireGpu: true })?.nodeId, 'strong');

  const outside = rankCapabilityCandidates(db, {
    agent: 'codex', cwd: '/tmp', requireGpu: true,
  }).find((candidate) => candidate.nodeId === 'strong');
  assert.equal(outside?.eligible, false);
  assert.match(outside?.rejections.join(' ') || '', /工作目录/);
  db.close();
});

test('scheduling telemetry persists and failure history affects ranking', () => {
  const path = join(data, 'metrics.sqlite');
  let db = new HubStore(path);
  node(db, 'fast');
  node(db, 'slow');
  db.updateNodeProbe('fast', { status: 'online', cpuCores: 8, memTotalMb: 16_000, memAvailMb: 12_000, loadAvg: '0 0 0' });
  db.updateNodeProbe('slow', { status: 'online', cpuCores: 8, memTotalMb: 16_000, memAvailMb: 12_000, loadAvg: '0 0 0' });
  db.recordNodeSchedulingOutcome('fast', { success: false, latencyMs: 8_000 });
  db.recordNodeSchedulingOutcome('fast', { success: false, latencyMs: 8_000 });
  db.recordNodeSchedulingOutcome('fast', { success: false, latencyMs: 8_000 });
  db.recordNodeSchedulingOutcome('slow', { success: true, latencyMs: 100 });
  assert.equal(db.getNodeSchedulingMetrics('fast').consecutiveFailures, 3);
  db.close();
  db = new HubStore(path);
  assert.equal(db.getNodeSchedulingMetrics('fast').failureCount, 3);
  const ranked = rankCapabilityCandidates(db, { agent: 'codex' });
  assert.equal(ranked.find((candidate) => candidate.eligible)?.nodeId, 'slow');
  db.close();
});
