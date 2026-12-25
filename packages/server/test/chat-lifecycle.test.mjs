import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import Fastify from 'fastify';
import { HubStore } from '../dist/db/store.js';

const data = mkdtempSync(join(tmpdir(), 'ovis-chat-'));
process.env.HUB_DATA_DIR = data;
after(() => rmSync(data, { recursive: true, force: true }));
const { registerApiRoutes } = await import('../dist/routes/api.js');
const { withNodeCapacity } = await import('../dist/chat/node-scheduler.js');

function fixture(t, stream = async () => ({ code: 0, stderr: '' })) {
  const db = new HubStore(':memory:');
  const app = Fastify();
  const node = db.upsertNode({ id: 'test', host: 'fixture.invalid', name: 'Test', username: 'fixture', agents: ['codex'] });
  const props = { nodeId: node.id, agent: 'codex', cwd: '/project' };
  const chat = db.createConversation(props);
  const conn = { exec: async () => ({ code: 0, stdout: '', stderr: '' }), execStream: stream };
  registerApiRoutes(app, db, { get: () => conn }, new Set());
  t.after(async () => { await app.close(); db.close(); });
  const post = (route, payload) => app.inject({ method: 'POST', url: '/api/chats/' + chat.id + '/' + route, payload });
  const message = (role, content, extra) => db.createMessage({ ...props, conversationId: chat.id, role, content, ...extra });
  return { db, app, node, props, chat, conn, post, message };
}

test('bounded history sync keeps message IDs, metadata, workspace and prior turns', t => {
  const { db, props, chat, message } = fixture(t);
  const remoteSessionId = 'test-session';
  db.updateConversation(chat.id, { remoteSessionId });
  const all = Array.from({ length: 240 }, (_, i) => message(i % 2 ? 'assistant' : 'user', 'record ' + i,
    i === 228 ? { attachments: [{ url: '/api/uploads/sample.bin' }] } : { steps: [{ id: 'step' }] }));
  const sync = (messages, asCopy) => db.importRemoteSession({ ...props, cwd: '~', title: 'history', remoteSessionId, messages, asCopy });
  const tail = all.slice(-200);
  const saved = sync(tail);
  assert.deepEqual(saved.messages, all);
  assert.equal(saved.conversation.cwd, chat.cwd);
  const latest = [...tail.slice(1), { role: 'user', content: 'new' }];
  assert.equal(sync(latest).messages.length, 241);
  assert.equal(sync(latest).messages.length, 241);
  assert.throws(() => sync([]));
  assert.throws(() => sync([{ role: 'user', content: 'unrelated' }]));
  assert.equal(sync(tail, true).conversation.remoteSessionId, null);
  message('assistant', 'busy', { status: 'streaming' });
  assert.throws(() => sync(tail), /运行/);
  assert.equal(db.listMessages(chat.id).length, 242);
});

test('message history pages newest-first with a stable cursor', t => {
  const { db, chat, message } = fixture(t);
  const all = Array.from({ length: 255 }, (_, i) => message(i % 2 ? 'assistant' : 'user', 'page ' + i));
  const first = db.listMessagesPage(chat.id, 120);
  assert.equal(first.messages.length, 120);
  assert.equal(first.hasMore, true);
  assert.deepEqual(first.messages.map((m) => m.id), all.slice(-120).map((m) => m.id));

  const second = db.listMessagesPage(chat.id, 120, first.nextBefore);
  assert.equal(second.messages.length, 120);
  assert.equal(second.hasMore, true);
  assert.deepEqual(second.messages.map((m) => m.id), all.slice(-240, -120).map((m) => m.id));

  const third = db.listMessagesPage(chat.id, 120, second.nextBefore);
  assert.equal(third.messages.length, 15);
  assert.equal(third.hasMore, false);
  assert.deepEqual(third.messages.map((m) => m.id), all.slice(0, 15).map((m) => m.id));
});

test('node scheduler enforces capacity and rejects nested saturation', async () => {
  const node = { maxConcurrency: 1 };
  const store = { getNode: () => node };
  let active = 0;
  let peak = 0;
  let started = 0;
  const firstGate = Promise.withResolvers();
  const run = async () => {
    started++;
    active++;
    peak = Math.max(peak, active);
    await firstGate.promise;
    active--;
  };

  const first = withNodeCapacity(store, 'node', undefined, false, run);
  await delay(5);
  const second = withNodeCapacity(store, 'node', undefined, false, run);
  await delay(10);
  assert.equal(started, 1);
  assert.equal(peak, 1);
  firstGate.resolve();
  await Promise.all([first, second]);
  assert.equal(peak, 1);

  const nestedGate = Promise.withResolvers();
  const running = withNodeCapacity(store, 'node', undefined, false, async () => nestedGate.promise);
  await delay(5);
  await assert.rejects(
    withNodeCapacity(store, 'node', undefined, true, async () => undefined),
    /并发上限/,
  );
  nestedGate.resolve();
  await running;
});

test('a queued request is idempotent and invalid rollback cannot stop a live turn', async t => {
  const gate = Promise.withResolvers();
  const { db, chat, post } = fixture(t, async () => gate.promise);
  const send = () => post('messages', { requestId: 'q-test', content: 'one' });
  const first = (await send()).json();
  assert.equal((await send()).json().assistantMessage.id, first.assistantMessage.id);
  assert.equal((await post('messages', { content: 'second' })).statusCode, 409);
  assert.equal((await post('rollback', { messageId: 'missing' })).statusCode, 404);
  assert.equal(db.hasStreamingMessage(chat.id), true);
  assert.equal(db.listMessages(chat.id).length, 2);
  gate.resolve({ code: 0, stderr: '' });
  await delay(20);
  assert.equal(db.hasStreamingMessage(chat.id), false);
});

test('failed turn retains partial output and late session ID cannot bind to another agent', async t => {
  const gate = Promise.withResolvers();
  const { db, app, chat, post } = fixture(t, async (cmd, opts) => {
    await gate.promise;
    const emit = o => opts.onStdoutLine(JSON.stringify(o));
    emit({ type: 'thread.started', thread_id: 'old-thread' });
    emit({ type: 'item.completed', item: { type: 'agent_message', text: 'partial', id: 'item' } });
    emit({ type: 'turn.failed', error: { message: 'fixture failure' } });
    return { code: 1, stderr: '' };
  });
  await post('messages', { content: 'hello' });
  await app.inject({ method: 'PATCH', url: '/api/chats/' + chat.id, payload: { agent: 'claude' } });
  gate.resolve();
  await delay(25);
  const last = db.listMessages(chat.id).at(-1);
  assert.equal(last.status, 'error');
  assert.equal(last.content, 'partial');
  assert.match(last.error, /fixture failure/);
  assert.equal(db.getConversation(chat.id).remoteSessionId, null);
});

for (const stop of [true, false]) {
  test('completed peer handoff, stop=' + stop, async t => {
    let runs = 0;
    const { db, chat, post, message } = fixture(t, async (cmd, opts) => {
      runs++;
      opts.onStdoutLine(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'ok', id: 'fixture' } }));
      opts.onStdoutLine(JSON.stringify({ type: 'turn.completed' }));
      return { code: 0, stderr: '' };
    });
    message('user', 'test');
    const sent = await post('delegations/message', { prompt: 'test', targetNodeId: 'test', targetAgent: 'codex' });
    assert.equal(sent.statusCode, 200);
    await delay(25);
    assert.equal(db.listDelegationsByConversation(chat.id)[0].status, 'done');
    if (stop) await post('abort');
    await delay(440);
    assert.equal(runs, stop ? 1 : 2);
  });
}
