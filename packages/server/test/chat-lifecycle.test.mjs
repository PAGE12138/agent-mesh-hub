import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { setImmediate as tick, setTimeout as delay } from 'node:timers/promises';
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

test('queued chats and peer runs can be stopped independently while a second node runs', async t => {
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  let calls = 0;
  const { db, app, node, props, post } = fixture(t, async () => {
    if (++calls === 1) {
      started.resolve();
      await gate.promise;
      throw new Error('fixture disconnect');
    }
    return { code: 0, stderr: '' };
  });
  db.patchNode(node.id, { maxConcurrency: 1, lowMemoryMode: true });
  const waiting = db.createConversation(props);
  const peer = prompt => post('delegations/message', {
    targetNodeId: node.id, targetAgent: 'codex', prompt, notifyPrimary: false,
  });
  const send = (url, payload) => app.inject({ method: 'POST', url, payload });
  const first = await post('messages', { content: 'occupy' });
  assert.equal(first.statusCode, 200);
  await started.promise;
  await send('/api/chats/' + waiting.id + '/messages', { content: 'cancel this chat' });
  const canceled = (await peer('cancel this peer')).json().delegation;
  await tick();
  assert.equal(db.hasStreamingMessage(waiting.id), true);
  assert.equal(db.getDelegation(canceled.id).status, 'running');
  assert.equal(calls, 1);
  const other = db.upsertNode({ ...node, id: 'other' });
  await withNodeCapacity(db, other.id, undefined, false, async () => {
    assert.equal((await send('/api/chats/' + waiting.id + '/abort')).json().stoppedMessages, 1);
    assert.equal((await send('/api/delegations/' + canceled.id + '/stop')).statusCode, 200);
  });
  const next = (await peer('keep this peer')).json().delegation;
  await tick();
  assert.equal(calls, 1);
  gate.resolve();
  await withNodeCapacity(db, node.id, undefined, false, async () => {});
  await tick();
  assert.equal(calls, 2);
  assert.equal(db.listMessages(waiting.id).at(-1).status, 'error');
  assert.equal(db.getDelegation(canceled.id).status, 'error');
  assert.equal(db.getDelegation(next.id).status, 'done');
  assert.match(db.getMessage(first.json().assistantMessage.id).error, /fixture disconnect/);
});

test('only explicit refresh contacts SSH for models and the POSIX probe is a single line', async t => {
  const { app, conn } = fixture(t);
  const commands = [];
  conn.exec = async cmd => {
    commands.push(cmd);
    const stdout = cmd.includes('agy models')
      ? 'fixture-model\tFixture\n'
      : '[gpu-queue] wrapper\nAGENTHUB_JSON:{"memTotalMb":891,"memAvailMb":300,"load":"0 0 0","hasTmux":1}\n';
    return { stdout, stderr: '[gpu-queue] wrapper', code: 0 };
  };
  const models = async (suffix = '') => (await app.inject('/api/nodes/test/models?agent=agy' + suffix)).json();
  assert.equal((await models()).cached, false);
  assert.equal((await models('&refresh=0')).live, false);
  assert.equal(commands.length, 0);
  const refreshed = await models('&refresh=1');
  assert.deepEqual(refreshed.models, [{ id: 'fixture-model', label: 'Fixture' }]);
  const cached = await models();
  assert.equal(cached.cached, true);
  assert.deepEqual(cached.models, refreshed.models);
  assert.equal(commands.length, 1);
  const probe = await app.inject({ method: 'POST', url: '/api/nodes/test/probe' });
  assert.equal(probe.json().node.memTotalMb, 891);
  assert.equal(commands.length, 2);
  for (const cmd of commands) assert.doesNotMatch(cmd, /[\r\n]|python3/);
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

test('opt-in navigation indexes only older turns and points directly to bounded pages', async t => {
  const { db, chat, message, app } = fixture(t);
  const all = Array.from({ length: 400 }, (_, i) =>
    message(i % 2 ? 'assistant' : 'user', i === 2 ? '' : 'row\n   ' + i + ' ' + 'x'.repeat(1000), {
      attachments: [{ kind: 'file', name: 'report.txt', url: 'excluded-url' }],
      steps: [{ detail: 'excluded-step' }],
    }));
  db.db.prepare('UPDATE chat_messages SET created_at=1 WHERE conversation_id=?').run(chat.id);
  const get = async query => (await app.inject('/api/chats/' + chat.id + '/messages?limit=120' + query)).json();
  assert.equal((await get('')).earlierPages, undefined);
  const { earlierPages, messages } = await get('&index=1');
  assert.equal(messages.length, 120);
  assert.deepEqual(earlierPages.map(p => p.before), [40, 160, 280].map(i => all[i].id));
  assert.deepEqual(earlierPages.flatMap(p => p.turns.map(t => t.id)), all.slice(0, 280).filter(m => m.role === 'user').map(m => m.id));
  assert.doesNotMatch(JSON.stringify(earlierPages), /excluded|row 1 /);
  assert.equal(earlierPages[0].turns[1].label, '[附件] report.txt');
  assert.equal(earlierPages[0].turns[0].label.length, 72);
  assert.match(earlierPages[0].turns[0].label, /^row 0 x/);
  for (const p of earlierPages) {
    const result = await get('&index=1&before=' + p.before);
    assert.equal(result.earlierPages, undefined);
    assert.ok(result.messages.length <= 120);
    assert.equal(result.messages[0].id, p.firstId);
    assert.deepEqual(result.messages.map(m => m.id), all.slice(all.findIndex(m => m.id === p.firstId), all.findIndex(m => m.id === p.before)).map(m => m.id));
  }
});

test('navigation directory reuses stable pages and invalidates changes to user turns and boundaries', t => {
  const { db, chat, message } = fixture(t);
  const first = message('user', '\n\t', { attachments: [{ kind: 'file', name: 'file.txt' }] });
  const reply = message('assistant', 'working');
  const tail = message('user', 'tail');
  message('assistant', 'end');
  const directory = (size = 2) => db.listEarlierPages(chat.id, size, db.listMessagesPage(chat.id, size).nextBefore);
  const original = directory();
  assert.equal(original[0].turns[0].label, '[附件] file.txt');
  db.updateMessage(reply.id, { content: 'finished' });
  assert.equal(directory(), original);
  db.updateMessage(first.id, { content: '文'.repeat(71) + '𠮷extra' });
  assert.equal(directory()[0].turns[0].label, '文'.repeat(71) + '𠮷');
  assert.equal(directory(1).length, 3);
  assert.equal(directory().length, 1);
  // An out-of-order insert can leave the newest page cursor unchanged.
  const inserted = message('user', 'earliest');
  db.db.prepare('UPDATE chat_messages SET created_at = 1 WHERE id = ?').run(inserted.id);
  assert.equal(directory()[0].firstId, inserted.id);
  db.rollbackToMessage(chat.id, tail.id);
  assert.equal(directory()[0].before, reply.id);
  db.deleteConversation(chat.id);
  assert.equal(db.historyDirectories.size, 0);
});

test('navigation cache evicts least recently read chats and skips oversized histories', t => {
  const { db, props } = fixture(t);
  const make = count => {
    const chat = db.createConversation(props);
    db.db.prepare(`WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i < ?)
      INSERT INTO chat_messages (id, conversation_id, role, content, status, node_id, agent, created_at)
      SELECT ? || i, ?, 'user', 'turn', 'done', ?, 'codex', i FROM seq`)
      .run(count, chat.id, chat.id, props.nodeId);
    return () => db.listEarlierPages(chat.id, 1, chat.id + count);
  };
  const reads = Array.from({ length: 7 }, () => make(2));
  const first = reads.slice(0, 6).map(read => read());
  assert.throws(() => { first[0][0].turns[0].label = 'changed'; }, TypeError);
  assert.equal(reads[0](), first[0]);
  reads[6]();
  assert.equal(reads[0](), first[0]);
  assert.notEqual(reads[1](), first[1]);
  const large = make(12_001);
  const full = large();
  assert.equal(db.historyDirectories.size, 1);
  const oversize = make(12_002);
  assert.equal(oversize().length, 12_001);
  assert.equal(large(), full);
});
