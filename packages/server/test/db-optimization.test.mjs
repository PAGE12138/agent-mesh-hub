import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';
import { HubStore } from '../dist/db/store.js';

const workDir = mkdtempSync(join(tmpdir(), 'ovis-db-opt-'));
after(() => rmSync(workDir, { recursive: true, force: true }));

function explainDetails(db, sql, ...params) {
  return db
    .prepare(`EXPLAIN QUERY PLAN ${sql}`)
    .all(...params)
    .map((r) => String(r.detail || ''))
    .join(' | ');
}

test('SQLite PRAGMAs and query plans avoid full scans and temp sorts on growing tables', (t) => {
  const dbPath = join(workDir, 'plans.db');
  const store = new HubStore(dbPath);
  t.after(() => store.close());

  const node = store.upsertNode({ id: 'n1', name: 'Node1', host: '127.0.0.1', username: 'u', agents: ['codex'] });
  const ws = store.createWorkspace({ name: 'proj', nodeId: node.id, path: '/proj', defaultAgent: 'codex' });
  const conv = store.createConversation({ nodeId: node.id, agent: 'codex', workspaceId: ws.id, cwd: '/proj' });
  store.updateConversation(conv.id, { remoteSessionId: 'rs-1' });
  const m1 = store.createMessage({
    conversationId: conv.id,
    role: 'user',
    content: 'hi',
    attachments: [{ id: 'a1', name: 'x.png', mimeType: 'image/png', size: 10, url: '/api/uploads/x.png', kind: 'image' }],
    nodeId: node.id,
    agent: 'codex',
  });
  store.createDelegation({
    conversationId: conv.id,
    parentMessageId: m1.id,
    fromNodeId: node.id,
    fromAgent: 'codex',
    toNodeId: node.id,
    toAgent: 'codex',
    prompt: 'subtask',
  });

  const raw = store.db;
  assert.equal(raw.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
  assert.equal(raw.prepare('PRAGMA synchronous').get().synchronous, 1);
  assert.equal(raw.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
  assert.equal(raw.prepare('PRAGMA temp_store').get().temp_store, 2);
  assert.equal(raw.prepare('PRAGMA cache_size').get().cache_size, -8000);
  assert.equal(raw.prepare('PRAGMA journal_size_limit').get().journal_size_limit, 8388608);

  // Verify hot query plans use targeted & partial indexes without TEMP B-TREE sorts
  const convListPlan = explainDetails(
    raw,
    `SELECT c.*, w.path AS workspace_path FROM conversations c
     LEFT JOIN workspaces w ON w.id = c.workspace_id AND w.node_id = c.node_id
     ORDER BY c.pinned DESC, c.updated_at DESC`,
  );
  assert.match(convListPlan, /idx_conversations_pinned_updated/);
  assert.doesNotMatch(convListPlan, /TEMP B-TREE/);

  const remoteSidPlan = explainDetails(
    raw,
    `SELECT c.*, w.path AS workspace_path FROM conversations c
     LEFT JOIN workspaces w ON w.id = c.workspace_id AND w.node_id = c.node_id
     WHERE c.node_id = ? AND c.agent = ? AND c.remote_session_id = ?
     ORDER BY c.updated_at DESC LIMIT 1`,
    node.id,
    'codex',
    'rs-1',
  );
  assert.match(remoteSidPlan, /idx_conversations_remote_sid_updated/);
  assert.doesNotMatch(remoteSidPlan, /TEMP B-TREE/);

  const streamingPlan = explainDetails(
    raw,
    "SELECT 1 FROM chat_messages WHERE conversation_id = ? AND status = 'streaming' LIMIT 1",
    conv.id,
  );
  assert.match(streamingPlan, /idx_messages_streaming_conv/);

  const runningConvsPlan = explainDetails(
    raw,
    "SELECT DISTINCT conversation_id FROM chat_messages WHERE status = 'streaming'",
  );
  assert.match(runningConvsPlan, /idx_messages_streaming_conv/);
  assert.doesNotMatch(runningConvsPlan, /TEMP B-TREE/);

  const attachPlan = explainDetails(
    raw,
    `SELECT u.url FROM chat_messages m JOIN message_uploads u ON u.message_id = m.id
     WHERE m.conversation_id = ? AND m.attachments_json <> '[]' AND m.attachments_json <> ''`,
    conv.id,
  );
  assert.match(attachPlan, /idx_messages_has_attachments/);
  assert.match(attachPlan, /SEARCH u USING PRIMARY KEY/);

  const uploadPlan = explainDetails(
    raw,
    `SELECT candidate.value AS url FROM json_each(?) candidate
     WHERE EXISTS (SELECT 1 FROM upload_leases WHERE url = candidate.value AND expires_at > ?)
        OR EXISTS (SELECT 1 FROM message_uploads WHERE url = candidate.value)`,
    '["/api/uploads/x.png"]', Date.now(),
  );
  assert.match(uploadPlan, /SEARCH upload_leases USING/);
  assert.match(uploadPlan, /SEARCH message_uploads USING COVERING INDEX idx_message_uploads_url/);

  const delConvPlan = explainDetails(
    raw,
    'SELECT * FROM delegations WHERE conversation_id = ? ORDER BY started_at ASC',
    conv.id,
  );
  assert.match(delConvPlan, /idx_delegations_conv_started/);
  assert.doesNotMatch(delConvPlan, /TEMP B-TREE/);

  const delRunningPlan = explainDetails(
    raw,
    "SELECT COUNT(*) FROM delegations WHERE status = 'running'",
  );
  assert.match(delRunningPlan, /idx_delegations_running_conv/);

  const delNodePlan = explainDetails(
    raw,
    "SELECT id FROM delegations WHERE status = 'running' AND (to_node_id = ? OR from_node_id = ?)",
    node.id,
    node.id,
  );
  assert.match(delNodePlan, /idx_delegations_running_conv/);

  const delParentPlan = explainDetails(
    raw,
    'DELETE FROM delegations WHERE parent_message_id = ?',
    m1.id,
  );
  assert.match(delParentPlan, /idx_delegations_parent_msg/);

  const leaseExpirePlan = explainDetails(
    raw,
    'DELETE FROM upload_leases WHERE expires_at <= ?',
    Date.now(),
  );
  assert.match(leaseExpirePlan, /idx_upload_leases_expires/);

  const wsCleanupPlan = explainDetails(
    raw,
    'UPDATE conversations SET workspace_id = NULL WHERE workspace_id = ?',
    ws.id,
  );
  assert.match(wsCleanupPlan, /idx_conversations_workspace/);
});

test('legacy database upgrade drops obsolete indexes and empty v0.1 tables without losing data', (t) => {
  const legacyPath = join(workDir, 'legacy.db');
  const raw = new DatabaseSync(legacyPath);
  raw.exec(`
    CREATE TABLE nodes (id TEXT PRIMARY KEY, name TEXT NOT NULL, host TEXT NOT NULL, port INTEGER NOT NULL DEFAULT 22, username TEXT NOT NULL, created_at INTEGER NOT NULL);
    CREATE TABLE conversations (id TEXT PRIMARY KEY, title TEXT NOT NULL, node_id TEXT NOT NULL, agent TEXT NOT NULL DEFAULT 'agy', cwd TEXT NOT NULL DEFAULT '~', remote_session_id TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
    CREATE TABLE chat_messages (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL DEFAULT '', mentions_json TEXT NOT NULL DEFAULT '[]', steps_json TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'done', node_id TEXT NOT NULL, agent TEXT NOT NULL, error TEXT, duration_ms INTEGER, created_at INTEGER NOT NULL);
    CREATE TABLE message_requests (conversation_id TEXT NOT NULL, request_id TEXT NOT NULL, user_id TEXT NOT NULL, assistant_id TEXT NOT NULL, PRIMARY KEY (conversation_id, request_id));
    CREATE TABLE delegations (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, parent_message_id TEXT NOT NULL, from_node_id TEXT NOT NULL, from_agent TEXT NOT NULL, to_node_id TEXT NOT NULL, to_agent TEXT NOT NULL, prompt TEXT NOT NULL, cwd TEXT NOT NULL DEFAULT '~', status TEXT NOT NULL DEFAULT 'done', steps_json TEXT NOT NULL DEFAULT '[]', result_text TEXT NOT NULL DEFAULT '', error TEXT, started_at INTEGER NOT NULL, finished_at INTEGER, duration_ms INTEGER);
    CREATE INDEX idx_messages_status ON chat_messages(status);
    CREATE INDEX idx_delegations_conv_status ON delegations(conversation_id, status);
    CREATE INDEX idx_conversations_updated ON conversations(updated_at DESC);
    CREATE INDEX idx_conversations_remote_sid ON conversations(node_id, agent, remote_session_id);
    CREATE TABLE projects (id TEXT PRIMARY KEY);
    CREATE TABLE tickets (id TEXT PRIMARY KEY, project_id TEXT REFERENCES projects(id));
    CREATE TABLE merge_queue (id INTEGER PRIMARY KEY, ticket_id TEXT REFERENCES tickets(id));
    CREATE TABLE channel_messages (id INTEGER PRIMARY KEY);
    CREATE TABLE agent_directives (id INTEGER PRIMARY KEY, body TEXT);
    INSERT INTO agent_directives (body) VALUES ('keep-non-empty');
    INSERT INTO message_requests (conversation_id, request_id, user_id, assistant_id) VALUES ('c1', 'r1', 'u1', 'a1');
  `);
  raw.close();

  const store = new HubStore(legacyPath);
  t.after(() => store.close());

  const indexes = new Set(
    store.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index'")
      .all()
      .map((r) => String(r.name)),
  );
  for (const dropped of ['idx_messages_status', 'idx_delegations_conv_status', 'idx_conversations_updated', 'idx_conversations_remote_sid']) {
    assert.equal(indexes.has(dropped), false, `expected ${dropped} to be dropped`);
  }
  for (const created of ['idx_messages_streaming_conv', 'idx_messages_has_attachments', 'idx_delegations_running_conv', 'idx_conversations_pinned_updated', 'idx_message_requests_created']) {
    assert.equal(indexes.has(created), true, `expected ${created} to exist`);
  }

  const tables = new Set(
    store.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((r) => String(r.name)),
  );
  assert.equal(tables.has('merge_queue'), false);
  assert.equal(tables.has('tickets'), false);
  assert.equal(tables.has('projects'), false);
  assert.equal(tables.has('channel_messages'), false);
  assert.equal(tables.has('agent_directives'), true, 'non-empty legacy table must be preserved');

  // Legacy message_requests row got a non-zero created_at backfill so it ages out cleanly
  const mr = store.db.prepare('SELECT created_at FROM message_requests WHERE request_id = ?').get('r1');
  assert.ok(Number(mr.created_at) > 0);
});

test('targeted helpers, live streaming updates, and throttled node probes preserve exact behavior', (t) => {
  const dbPath = join(workDir, 'hotpaths.db');
  const store = new HubStore(dbPath);
  t.after(() => store.close());

  const node = store.upsertNode({ id: 'edge', name: 'Edge', host: '10.0.0.1', username: 'u', agents: ['codex'], lowMemoryMode: true });
  // Initial probe persists; minor delta within throttle window updates in-memory telemetry without disk write
  const p1 = store.updateNodeProbe(
    node.id,
    { status: 'online', memTotalMb: 891, memAvailMb: 500, loadAvg: '0.1 0.1 0.1', hasTmux: true, lastError: null },
    { persistThrottleMs: 120_000 },
  );
  assert.equal(p1.memAvailMb, 500);
  const p2 = store.updateNodeProbe(
    node.id,
    { status: 'online', memTotalMb: 891, memAvailMb: 492, loadAvg: '0.2 0.2 0.2', hasTmux: true, lastError: null },
    { persistThrottleMs: 120_000 },
  );
  assert.equal(p2.memAvailMb, 492);
  assert.equal(store.getNode(node.id).memAvailMb, 492);
  // Raw SQLite row still holds 500 because write was throttled
  assert.equal(store.db.prepare('SELECT mem_avail_mb FROM nodes WHERE id = ?').get(node.id).mem_avail_mb, 500);
  // Status change or snapshot flushes immediately
  const snapPath = join(workDir, 'snap.db');
  store.exportSnapshotTo(snapPath);
  assert.equal(store.db.prepare('SELECT mem_avail_mb FROM nodes WHERE id = ?').get(node.id).mem_avail_mb, 492);
  const snapDb = new DatabaseSync(snapPath, { readOnly: true });
  assert.equal(snapDb.prepare('SELECT mem_avail_mb FROM nodes WHERE id = ?').get(node.id).mem_avail_mb, 492);
  snapDb.close();

  const conv = store.createConversation({ nodeId: node.id, agent: 'codex', cwd: '/app' });
  assert.deepEqual(store.listConversationIdsByNode(node.id), [conv.id]);

  // Same-timestamp messages test rollback & branch tie-breaking by rowid
  const u1 = store.createMessage({
    conversationId: conv.id,
    role: 'user',
    content: 'q1',
    attachments: [{ id: 'a1', name: 'f.png', mimeType: 'image/png', size: 5, url: '/api/uploads/f.png', kind: 'image' }],
    nodeId: node.id,
    agent: 'codex',
  });
  const a1 = store.createMessage({
    conversationId: conv.id,
    role: 'assistant',
    content: 'a1',
    steps: [{ id: 's1', kind: 'tool', title: 'bash', status: 'done', ts: 1, outputPreview: 'big'.repeat(500) }],
    status: 'streaming',
    nodeId: node.id,
    agent: 'codex',
  });
  const u2 = store.createMessage({ conversationId: conv.id, role: 'user', content: 'q2', nodeId: node.id, agent: 'codex' });
  const a2 = store.createMessage({ conversationId: conv.id, role: 'assistant', content: 'a2', nodeId: node.id, agent: 'codex' });
  store.db.prepare('UPDATE chat_messages SET created_at = 1000 WHERE conversation_id = ?').run(conv.id);

  // updateMessageLive omits untouched steps_json while updating content
  const updated = store.updateMessageLive(a1, { content: 'a1-streamed', status: 'done' });
  assert.equal(updated.content, 'a1-streamed');
  assert.equal(updated.steps[0].outputPreview, 'big'.repeat(500));
  assert.equal(store.getMessage(a1.id).steps[0].outputPreview, 'big'.repeat(500));

  assert.equal(store.findPrecedingUserMessage(conv.id, a2.id)?.id, u2.id);
  assert.equal(store.getLatestMessageId(conv.id, 'assistant'), a2.id);
  assert.deepEqual([...store.listConversationUploadUrls(conv.id)], ['/api/uploads/f.png']);

  const replay = store.listRecentMessagesForReplay(conv.id, a2.id, 10);
  assert.deepEqual(replay.map((m) => m.id), [u1.id, a1.id, u2.id]);

  // Branch up to a1 preserves steps & attachments without re-parsing
  const branched = store.branchConversation(conv.id, a1.id, 'fork');
  assert.equal(branched.messages.length, 2);
  assert.equal(branched.messages[0].attachments[0].url, '/api/uploads/f.png');
  assert.equal(branched.messages[1].steps[0].outputPreview, 'big'.repeat(500));

  // Delegations & rollback cascade
  const d1 = store.createDelegation({
    conversationId: conv.id,
    parentMessageId: a1.id,
    fromNodeId: node.id,
    fromAgent: 'codex',
    toNodeId: node.id,
    toAgent: 'codex',
    prompt: 'peer-1',
    cwd: '/peer/dir',
  });
  const d2 = store.createDelegation({
    conversationId: conv.id,
    parentMessageId: a2.id,
    fromNodeId: node.id,
    fromAgent: 'codex',
    toNodeId: node.id,
    toAgent: 'codex',
    prompt: 'peer-2',
    cwd: '/peer/dir2',
  });
  assert.equal(store.countRunningDelegations(), 2);
  const d1Done = store.updateDelegationLive(d1, { status: 'done', resultText: 'done-1' });
  assert.equal(d1Done.status, 'done');
  assert.equal(store.countRunningDelegations(), 1);
  assert.equal(store.getLastPeerCwd(conv.id, node.id, 'codex'), '/peer/dir2');
  assert.deepEqual(store.listRecentPeerDelegations(conv.id, node.id, 'codex', d2.id, 4), [
    { prompt: 'peer-1', resultText: 'done-1' },
  ]);

  // Rollback keeping a1 deletes u2, a2, and delegation d2 attached to a2
  const remaining = store.rollbackToMessage(conv.id, a1.id, true);
  assert.deepEqual(remaining.map((m) => m.id), [u1.id, a1.id]);
  assert.equal(store.getDelegation(d1.id)?.id, d1.id);
  assert.equal(store.getDelegation(d2.id), null);
});

test('runMaintenance prunes expired records, truncates WAL when idle, and skips VACUUM during active runs', (t) => {
  const dbPath = join(workDir, 'maint.db');
  const store = new HubStore(dbPath);
  t.after(() => store.close());

  const node = store.upsertNode({ id: 'n1', name: 'N1', host: '127.0.0.1', username: 'u', agents: ['codex'] });
  const conv = store.createConversation({ nodeId: node.id, agent: 'codex' });
  const u = store.createMessage({ conversationId: conv.id, role: 'user', content: 'u', nodeId: node.id, agent: 'codex' });
  const a = store.createMessage({
    conversationId: conv.id,
    role: 'assistant',
    content: 'a',
    status: 'streaming',
    nodeId: node.id,
    agent: 'codex',
  });
  store.rememberMessageRequest(conv.id, 'old-req', u.id, a.id);
  store.db.prepare('UPDATE message_requests SET created_at = 1000 WHERE request_id = ?').run('old-req');
  store.renewUploadLeases(['/api/uploads/old.bin']);
  store.db.prepare('UPDATE upload_leases SET expires_at = 1000').run();

  // While streaming, maintenance must NOT vacuum and marks idle=false
  const busyReport = store.runMaintenance({ forceVacuum: true });
  assert.equal(busyReport.idle, false);
  assert.equal(busyReport.vacuumed, false);
  assert.equal(busyReport.expiredLeases, 1);
  assert.equal(busyReport.prunedRequests, 1);

  // Create bloat and delete it so freelist grows, then mark message done
  const bloat = 'x'.repeat(20_000);
  const tmpConv = store.createConversation({ nodeId: node.id, agent: 'codex' });
  for (let i = 0; i < 60; i++) {
    store.createMessage({ conversationId: tmpConv.id, role: 'assistant', content: bloat, nodeId: node.id, agent: 'codex' });
  }
  store.deleteConversation(tmpConv.id);
  store.updateMessage(a.id, { status: 'done' });

  // Force WAL into main DB file first to simulate long-running main-file fragmentation
  store.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  const before = store.getDbStats();
  assert.ok(before.freelistCount > 200, `expected freelist bloat, got ${before.freelistCount}`);

  const idleReport = store.runMaintenance({ vacuumMinFreePages: 100 });
  assert.equal(idleReport.idle, true);
  assert.equal(idleReport.walCheckpointed, true);
  assert.equal(idleReport.vacuumed, true);
  assert.equal(idleReport.freelistCount, 0);
  assert.equal(idleReport.walBytes, 0);
  assert.ok(idleReport.pageCount < before.pageCount, `expected pageCount shrink (${idleReport.pageCount} < ${before.pageCount})`);
  assert.ok(idleReport.dbBytes < before.dbBytes, `expected db size shrink (${idleReport.dbBytes} < ${before.dbBytes})`);
});

test("throttled live streaming coalesces WAL writes while keeping reads and terminal flushes exact", (t) => {
  const dbPath = join(workDir, "stream-throttle.db");
  const store = new HubStore(dbPath);
  t.after(() => store.close());

  const node = store.upsertNode({ id: "s1", name: "S1", host: "127.0.0.1", username: "u", agents: ["codex"] });
  const conv = store.createConversation({ nodeId: node.id, agent: "codex" });
  const bigSteps = Array.from({ length: 40 }, (_, i) => ({
    id: `st-${i}`,
    kind: "tool",
    title: "Bash",
    status: "done",
    ts: i,
    outputPreview: "z".repeat(400),
  }));
  let live = store.createMessage({
    conversationId: conv.id,
    role: "assistant",
    content: "",
    steps: bigSteps,
    status: "streaming",
    nodeId: node.id,
    agent: "codex",
  });
  // First chunk persists immediately; subsequent 50 rapid ticks within 1500ms stay coalesced in memory
  live = store.updateMessageLive(live, { content: "chunk-0" }, { persistThrottleMs: 1500 });
  for (let i = 1; i <= 50; i++) {
    live = store.updateMessageLive(live, { content: `chunk-${i}` }, { persistThrottleMs: 1500 });
  }
  // Live readers (getMessage & listMessagesPage) immediately see chunk-50
  assert.equal(store.getMessage(live.id).content, "chunk-50");
  assert.equal(store.listMessagesPage(conv.id, 10).messages.at(-1).content, "chunk-50");
  // Raw disk still holds chunk-0 (50 redundant 20KB row rewrites avoided!)
  assert.equal(store.db.prepare("SELECT content FROM chat_messages WHERE id = ?").get(live.id).content, "chunk-0");

  // Terminal transition flushes everything cleanly to disk
  live = store.updateMessageLive(live, { content: "chunk-final", status: "done" }, { persistThrottleMs: 1500 });
  assert.equal(store.db.prepare("SELECT content, status FROM chat_messages WHERE id = ?").get(live.id).content, "chunk-final");
  assert.equal(store.db.prepare("SELECT content, status FROM chat_messages WHERE id = ?").get(live.id).status, "done");
});
