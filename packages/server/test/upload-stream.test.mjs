import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';
import Fastify from 'fastify';
import { createDelegationDecoder, createDelegationEncoder, createMessageDecoder, createMessageEncoder } from '@agenthub/shared';
import { HubStore } from '../dist/db/store.js';
import { cleanupOrphanUploads } from '../dist/upload-cleanup.js';
import { hubEvents } from '../dist/events.js';

const data = mkdtempSync(join(tmpdir(), 'ovis-upload-'));
process.env.HUB_DATA_DIR = data;
after(() => rmSync(data, { recursive: true, force: true }));
const { registerApiRoutes } = await import('../dist/routes/api.js');

function setup(t) {
  const db = new HubStore(':memory:');
  const app = Fastify();
  registerApiRoutes(app, db, {}, new Set());
  t.after(async () => { await app.close(); db.close(); });
  const node = db.upsertNode({ id: 'mock', host: 'fixture.invalid', username: 'user', name: 'mock', agents: ['codex'] });
  const chat = db.createConversation({ nodeId: node.id, agent: 'codex' });
  const message = (extra = {}) => db.createMessage({
    conversationId: chat.id, nodeId: node.id, agent: 'codex', content: 'test', role: 'user', ...extra,
  });
  return { db, app, chat, message };
}

function upload(dir, name, old = true) {
  const path = join(dir, name);
  writeFileSync(path, 'file');
  if (old) utimesSync(path, 1, 1);
  return '/api/uploads/' + name;
}

test('cleanup respects branches, renewed drafts, queued files, expiry and fresh uploads', async t => {
  const { db, app, chat, message } = setup(t);
  const dir = join(data, 'uploads');
  mkdirSync(dir, { recursive: true });
  const shared = upload(dir, 'shared.bin');
  const draft = upload(dir, 'draft.png');
  const queue = upload(dir, 'queue.txt');
  upload(dir, 'fresh.txt', false);
  upload(dir, 'orphan.txt');
  const m = message({ attachments: [{ url: shared }, { url: draft }] });
  const branch = db.branchConversation(chat.id, m.id);
  const res = await app.inject({ method: 'POST', url: '/api/uploads/renew',
    payload: { urls: [draft, queue, '/api/uploads/../bad', '/api/uploads/missing.txt'] } });
  assert.deepEqual(res.json(), { renewed: 2 });
  db.deleteConversation(chat.id);
  assert.equal(await cleanupOrphanUploads(db, dir), 1);
  assert.equal(existsSync(join(dir, 'orphan.txt')), false);
  await app.inject({ method: 'DELETE', url: '/api/chats/' + branch.conversation.id });
  assert.equal(existsSync(join(dir, 'shared.bin')), false);
  for (const name of ['draft.png', 'queue.txt', 'fresh.txt']) assert.ok(existsSync(join(dir, name)));
  db.expireUploadLeases(Date.now() + 31 * 86_400_000);
  assert.equal(await cleanupOrphanUploads(db, dir), 2);
  assert.ok(existsSync(join(dir, 'fresh.txt')));
  const other = db.createConversation({ nodeId: 'mock', agent: 'codex' });
  const stale = await app.inject({ method: 'POST', url: '/api/chats/' + other.id + '/messages',
    payload: { content: 'test', attachments: [{ url: queue }] } });
  assert.equal(stale.statusCode, 400);
  assert.deepEqual(db.listMessages(other.id), []);
});

test('an invalid or oversized attachment list never sends a partial message', async t => {
  const { db, app, chat } = setup(t);
  const sent = await app.inject({
    method: 'POST', url: '/api/uploads/file?name=notes.txt',
    headers: { 'content-type': 'application/octet-stream' }, payload: Buffer.from('notes'),
  });
  assert.equal(sent.statusCode, 200);
  const { attachment } = sent.json();
  for (const attachments of [
    [attachment, null], [attachment, { url: '/elsewhere' }], Array(11).fill(attachment),
  ]) {
    const response = await app.inject({ method: 'POST', url: '/api/chats/' + chat.id + '/messages',
      payload: { content: 'test', attachments } });
    assert.equal(response.statusCode, 400);
    assert.match(response.json().error, /附件/);
    assert.deepEqual(db.listMessages(chat.id), []);
  }
  assert.equal((await app.inject(attachment.url)).body, 'notes');
});

test('rollback checks only the affected suffix and preserves kept, shared and leased uploads', async t => {
  const { db, app, chat, message } = setup(t);
  const dir = join(data, 'uploads');
  mkdirSync(dir, { recursive: true });
  const [before, shared, target, orphan, draft] = ['before', 'shared', 'target', 'orphan', 'draft']
    .map(key => upload(dir, 'rollback-' + key + '.bin'));
  const attach = (...urls) => message({ attachments: urls.map(url => ({ url })) });
  attach(before, shared);
  const kept = attach(target);
  attach(shared, orphan, draft);
  db.db.prepare('UPDATE chat_messages SET created_at = 1 WHERE conversation_id = ?').run(chat.id);
  assert.deepEqual(db.listConversationUploadUrls(chat.id, kept.id), new Set([target, shared, orphan, draft]));
  db.renewUploadLeases([draft]);
  const rollback = keepTarget => app.inject({
    method: 'POST', url: '/api/chats/' + chat.id + '/rollback', payload: { messageId: kept.id, keepTarget },
  });
  assert.equal((await rollback(true)).statusCode, 200);
  assert.equal((await app.inject(orphan)).statusCode, 404);
  assert.equal((await app.inject(target)).statusCode, 200);
  assert.equal((await rollback(false)).statusCode, 200);
  assert.equal((await app.inject(target)).statusCode, 404);
  for (const url of [before, shared, draft]) assert.equal((await app.inject(url)).body, 'file');
});

test('deleting a large chat rechecks message and draft references between batches', async t => {
  const { db, app, chat, message } = setup(t);
  const dir = join(data, 'uploads');
  mkdirSync(dir, { recursive: true });
  const urls = Array.from({ length: 130 }, (_, i) => upload(dir, 'delete-' + i + '.bin'));
  for (let i = 0; i < urls.length; i += 10) {
    message({ attachments: urls.slice(i, i + 10).map(url => ({ url })) });
  }
  const other = db.createConversation({ nodeId: 'mock', agent: 'codex' });
  const scan = db.referencedAttachmentUrls.bind(db);
  const batches = [];
  let late;
  db.referencedAttachmentUrls = batch => {
    batches.push(batch.length);
    if (!late) {
      late = urls.filter(url => !batch.includes(url));
      if (late.length === 2) setImmediate(() => {
        message({ conversationId: other.id, attachments: [{ url: late[0] }] });
        db.renewUploadLeases([late[1]]);
      });
    }
    return scan(batch);
  };
  const response = await app.inject({ method: 'DELETE', url: '/api/chats/' + chat.id });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(batches, [128, 2]);
  assert.deepEqual(urls.filter(url => existsSync(join(dir, url.split('/').pop()))), late);
  assert.equal(db.countAttachmentRefs(late[0]), 1);
  assert.equal(db.countAttachmentRefs(late[1]), 0);
});

test('references and renewals acquired between cleanup batches protect later candidates', async t => {
  const { db, message } = setup(t);
  const dir = mkdtempSync(join(data, 'batch-'));
  const urls = Array.from({ length: 130 }, (_, i) => upload(dir, i + '.txt'));
  db.renewUploadLeases(urls);
  db.db.exec('UPDATE upload_leases SET expires_at = 1');
  const scan = db.referencedAttachmentUrls.bind(db);
  let late;
  db.referencedAttachmentUrls = batch => {
    if (!late) {
      late = urls.filter(url => !batch.includes(url));
      assert.equal(late.length, 2);
      setImmediate(() => {
        message({ attachments: [{ url: late[0] }] });
        db.renewUploadLeases([late[1]]);
      });
    }
    return scan(batch);
  };
  assert.equal(await cleanupOrphanUploads(db, dir), 128);
  for (const url of late) assert.ok(existsSync(join(dir, url.split('/').pop())));
  assert.equal(db.expireUploadLeases(Date.now() + 31 * 86_400_000), 1);
  assert.equal(await cleanupOrphanUploads(db, dir), 1);
  assert.ok(existsSync(join(dir, late[0].split('/').pop())));
});

test('legacy attachment references survive migration, restarts, edits, branches and rollback', t => {
  const path = join(data, 'legacy.db');
  const legacy = new DatabaseSync(path);
  legacy.exec(`
    CREATE TABLE chat_messages (
      id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      role TEXT NOT NULL, content TEXT DEFAULT '', attachments_json TEXT DEFAULT '[]',
      mentions_json TEXT DEFAULT '[]', steps_json TEXT DEFAULT '[]', status TEXT DEFAULT 'done',
      node_id TEXT DEFAULT 'mock', agent TEXT DEFAULT 'codex', error TEXT, duration_ms INTEGER, created_at INTEGER
    );
    CREATE TABLE conversations (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, node_id TEXT NOT NULL, agent TEXT DEFAULT 'codex',
      cwd TEXT DEFAULT '~', remote_session_id TEXT, created_at INTEGER, updated_at INTEGER
    );
    INSERT INTO conversations (id, title, node_id) VALUES ('original', 'test', 'mock');
  `);
  const insert = legacy.prepare("INSERT INTO chat_messages (id, conversation_id, role, attachments_json, created_at) VALUES (?, 'original', 'user', ?, ?)");
  const first = '/api/uploads/a_1.bin';
  const second = '/api/uploads/a21.bin';
  insert.run('m1', JSON.stringify([{ url: first }, { url: first }]).replaceAll('/', '\\/'), 1);
  insert.run('m2', JSON.stringify([null, 'bad', { name: first, url: second }]), 2);
  insert.run('m3', '{invalid', 3);
  legacy.close();

  const initial = new HubStore(path);
  const urls = [first, second];
  try {
    assert.deepEqual(initial.referencedAttachmentUrls(urls), new Set(urls));
    assert.equal(initial.countAttachmentRefs(first), 1);
    assert.equal(initial.countAttachmentRefs('/api/uploads/a21'), 0);
    assert.deepEqual(initial.listConversationUploadUrls('original'), new Set(urls));
  } finally { initial.close(); }

  const db = new HubStore(path);
  t.after(() => db.close());
  const fork = db.branchConversation('original', 'm1').conversation;
  assert.equal(db.countAttachmentRefs(first), 2);
  db.rollbackToMessage('original', 'm1');
  assert.deepEqual(db.referencedAttachmentUrls(urls), new Set([first]));
  db.db.prepare("UPDATE chat_messages SET attachments_json = ? WHERE id = 'm1'").run(JSON.stringify([{ url: second }]));
  assert.deepEqual(db.referencedAttachmentUrls(urls), new Set(urls));
  db.deleteConversation(fork.id);
  assert.deepEqual(db.referencedAttachmentUrls(urls), new Set([second]));
  db.deleteConversation('original');
  assert.deepEqual(db.referencedAttachmentUrls(urls), new Set());
  assert.deepEqual(db.db.prepare('PRAGMA foreign_key_check').all(), []);
});

for (const action of ['edit-rerun', 'regenerate']) {
  test(action + ' rejects a missing attachment before stopping the run or truncating history', async t => {
    const { db, app, chat, message } = setup(t);
    const user = message({ attachments: [{ url: '/api/uploads/expired.txt' }] });
    const reply = message({ role: 'assistant' });
    message({ content: 'keep this' });
    message({ role: 'assistant', status: 'streaming' });
    const before = db.listMessages(chat.id);
    const target = action === 'edit-rerun' ? user : reply;
    const response = await app.inject({
      method: 'POST', url: `/api/chats/${chat.id}/messages/${target.id}/${action}`, payload: { content: 'new' },
    });
    assert.equal(response.statusCode, 400);
    assert.match(response.json().error, /附件/);
    assert.deepEqual(db.listMessages(chat.id), before);
    assert.equal(db.hasStreamingMessage(chat.id), true);
  });
}

test('stream frames round-trip appends, rewrites, changed steps and terminal errors', t => {
  const { db, message } = setup(t);
  const initial = message({ role: 'assistant', status: 'streaming' });
  const encode = createMessageEncoder();
  const decode = createMessageDecoder();
  let bytes = 0, full = 0;
  for (let i = 0; i < 100; i++) {
    const current = db.updateMessage(initial.id, {
      content: (i < 50 ? 'a' : 'b').repeat(1024 * (i + 1)),
      steps: [{ id: 'tool', outputPreview: i < 20 ? 'start' : 'end' }],
    });
    const wire = JSON.stringify(encode(current));
    full += JSON.stringify(current).length;
    bytes += wire.length;
    assert.deepEqual(decode(JSON.parse(wire)), current);
    if (i % 50 === 0) assert.ok('content' in JSON.parse(wire));
  }
  assert.ok(bytes < full / 4);
  const failed = db.updateMessage(initial.id, { status: 'error', error: 'offline' });
  assert.equal(failed.content.length, 102400);
  assert.equal(failed.steps[0].outputPreview, 'end');
  assert.deepEqual(createMessageDecoder()(encode(failed)), failed);
  assert.equal(db.updateMessage(initial.id, { error: null }).error, null);
});

test('SSE deltas require opt-in and a fresh connection starts with a snapshot', { timeout: 10000 }, async t => {
  const { app, message } = setup(t);
  const url = await app.listen({ port: 0, host: '127.0.0.1' });
  const controller = new AbortController();
  async function connect(query) {
    const response = await fetch(url + '/api/events' + query, { signal: controller.signal });
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    async function next() {
      while (!buffer.includes('\n\n')) {
        const chunk = await reader.read();
        assert.equal(chunk.done, false);
        buffer += chunk.value;
      }
      const end = buffer.indexOf('\n\n');
      const event = JSON.parse(buffer.slice(6, end));
      buffer = buffer.slice(end + 2);
      return event;
    }
    assert.equal((await next()).type, 'connected');
    return next;
  }
  try {
    const legacy = await connect('');
    const modern = await connect('?delta=1');
    const initial = message({ role: 'assistant', status: 'streaming' });
    hubEvents.broadcast('message.updated', initial);
    assert.deepEqual((await legacy()).payload, initial);
    assert.deepEqual((await modern()).payload, initial);
    const fresh = await connect('?delta=1&delegationDelta=1');
    const next = { ...initial, content: initial.content + ' added' };
    hubEvents.broadcast('message.updated', next);
    assert.deepEqual((await legacy()).payload, next);
    assert.equal((await modern()).payload.append, ' added');
    assert.deepEqual((await fresh()).payload, next);
    const peer = { id: initial.id, status: 'running', resultText: '开始', steps: [] };
    hubEvents.broadcast('delegation.updated', peer);
    for (const receive of [legacy, modern, fresh]) assert.deepEqual((await receive()).payload, peer);
    const reconnected = await connect('?delegationDelta=1');
    const update = { ...peer, resultText: '开始检查' };
    hubEvents.broadcast('delegation.updated', update);
    for (const receive of [legacy, modern, reconnected]) assert.deepEqual((await receive()).payload, update);
    assert.deepEqual((await fresh()).payload, { id: peer.id, status: 'running', offset: 2, append: '检查' });
  } finally {
    controller.abort();
    app.server.closeAllConnections();
  }
});

test('delegation deltas restore every update and cut repeated SSE bytes by at least 90%', t => {
  const { db, chat } = setup(t);
  const task = db.createDelegation({ conversationId: chat.id, parentMessageId: '', fromNodeId: 'mock',
    fromAgent: 'codex', toNodeId: 'mock', toAgent: 'agy', prompt: 'fixture' });
  const steps = Array.from({ length: 5 }, (_, i) => ({
    id: 's' + i, kind: 'tool', title: 'check', status: 'done', ts: 1, detail: 'x'.repeat(800),
  }));
  const encode = createDelegationEncoder();
  const decode = createDelegationDecoder();
  const sse = payload => 'data: ' + JSON.stringify({ type: 'delegation.updated', payload, ts: Date.now() }) + '\n\n';
  let bytes = 0, full = 0;
  for (let i = 1; i <= 256; i++) {
    const current = { ...task, steps, resultText: 'x'.repeat(1024 * i) };
    const frame = encode(current);
    full += Buffer.byteLength(sse(current));
    bytes += Buffer.byteLength(sse(frame));
    assert.deepEqual(decode(JSON.parse(JSON.stringify(frame))), current);
    assert.equal('resultText' in frame, (i - 1) % 32 === 0);
  }
  assert.ok(bytes < full * 0.1, JSON.stringify({ bytes, full }));
  const rewrite = { ...task, resultText: '正文改写', steps };
  assert.equal(encode(rewrite), rewrite);
  assert.deepEqual(decode(rewrite), rewrite);
  const cleared = { ...rewrite, steps: [] };
  assert.deepEqual(decode(encode(cleared)), cleared);
  const delta = encode({ ...cleared, resultText: '正文改写后' });
  assert.equal(createDelegationDecoder()(delta), null);
  assert.equal(decode({ ...delta, offset: 0 }), null);
  assert.equal(decode(delta), null);
  for (const status of ['done', 'error']) {
    const final = { ...cleared, status, error: status === 'error' ? 'offline' : null };
    assert.deepEqual(decode(encode(final)), final);
    assert.equal(encode(rewrite), rewrite);
  }
});
