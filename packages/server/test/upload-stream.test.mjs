import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import Fastify from 'fastify';
import { createMessageDecoder, createMessageEncoder } from '@agenthub/shared';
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
  mkdirSync(dir);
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

test('references acquired between cleanup batches protect later candidates', async t => {
  const { db, message } = setup(t);
  const dir = mkdtempSync(join(data, 'batch-'));
  const urls = Array.from({ length: 129 }, (_, i) => upload(dir, i + '.txt'));
  const scan = db.referencedAttachmentUrls.bind(db);
  let late;
  db.referencedAttachmentUrls = batch => {
    if (!late) {
      late = urls.find(url => !batch.includes(url));
      setImmediate(() => message({ attachments: [{ url: late }] }));
    }
    return scan(batch);
  };
  assert.equal(await cleanupOrphanUploads(db, dir), 128);
  assert.ok(existsSync(join(dir, late.split('/').pop())));
});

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
    const fresh = await connect('?delta=1');
    const next = { ...initial, content: initial.content + ' added' };
    hubEvents.broadcast('message.updated', next);
    assert.deepEqual((await legacy()).payload, next);
    assert.equal((await modern()).payload.append, ' added');
    assert.deepEqual((await fresh()).payload, next);
  } finally {
    controller.abort();
    app.server.closeAllConnections();
  }
});
