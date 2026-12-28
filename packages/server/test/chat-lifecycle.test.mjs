import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { setImmediate as tick, setTimeout as delay } from 'node:timers/promises';
import Fastify from 'fastify';
import { nativeChildId } from '@agenthub/shared';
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

test('parallel requests use the primary queue, persist child reports and deduplicate retries', async t => {
  const prompts = [];
  const { conn, app, db, chat, post } = fixture(t, async (command, options) => {
    const emit = message => options.onStdoutLine(JSON.stringify(message));
    options.onStdinReady({
      write(line) {
        const request = JSON.parse(line);
        if (request.method === 'initialize') emit({ id: request.id, result: {} });
        if (request.method === 'thread/start') emit({ id: request.id, result: { thread: { id: 'primary' } } });
        if (request.method !== 'turn/start') return;
        prompts.push(request.params.input.at(-1).text);
        emit({ id: request.id, result: { turn: { id: 'turn' } } });
        emit({ method: 'item/completed', params: { threadId: 'primary', turnId: 'turn', item: {
          id: 'wait', type: 'collabAgentToolCall', tool: 'wait', status: 'completed',
          senderThreadId: 'primary', receiverThreadIds: ['left', 'right'], agentsStates: {
            left: { status: 'completed', message: 'tests passed' },
            right: { status: 'completed', message: 'reviewed' },
          },
        } } });
        emit({ method: 'item/agentMessage/delta', params: { threadId: 'primary', delta: 'summary' } });
        emit({ method: 'turn/completed', params: { threadId: 'primary', turn: { id: 'turn', status: 'completed' } } });
      },
      end() {},
    });
    return { code: 0, stderr: '' };
  });
  conn.supportsBidirectionalStream = true;
  const body = { requestId: 'parallel-check', content: '/parallel 测试与复查' };
  const response = await post('messages', body);
  assert.equal(response.statusCode, 200);
  for (let attempt = 0; attempt < 100 && db.hasStreamingMessage(chat.id); attempt++) await delay(10);
  await post('messages', body);
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /AGENTS.md[\s\S]+测试与复查/);
  const history = (await app.inject(`/api/chats/${chat.id}/messages?limit=10`)).json().messages;
  assert.equal(history.length, 2);
  assert.equal(history[0].content, body.content);
  assert.equal(history[1].content, 'summary');
  assert.deepEqual(history[1].steps.flatMap(step => step.codexChild ? [step.codexChild.result] : []), ['tests passed', 'reviewed']);
  assert.equal(db.getConversation(chat.id).remoteSessionId, 'primary');
});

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
  const busy = await post('messages', { content: 'second' });
  assert.equal(busy.statusCode, 409);
  assert.equal(busy.json().code, 'CHAT_BUSY');
  assert.equal((await post('rollback', { messageId: 'missing' })).statusCode, 404);
  assert.equal(db.hasStreamingMessage(chat.id), true);
  assert.equal(db.listMessages(chat.id).length, 2);
  gate.resolve({ code: 0, stderr: '' });
  await delay(20);
  assert.equal(db.hasStreamingMessage(chat.id), false);
});

test('lost delivery responses reuse the completed turn and mode conflicts never launch a run', async t => {
  let calls = 0;
  const { db, chat, post } = fixture(t, async () => {
    calls++;
    return { code: 0, stderr: '' };
  });
  const body = { requestId: 'direct', content: 'one', learning: false };
  const first = (await post('messages', body)).json();
  await withNodeCapacity(db, chat.nodeId, undefined, false, async () => {});
  await tick();
  assert.equal(db.hasStreamingMessage(chat.id), false);
  const retries = await Promise.all(Array.from({ length: 8 }, () => post('messages', body)));
  for (const retry of retries) {
    assert.equal(retry.json().userMessage.id, first.userMessage.id);
    assert.equal(retry.json().assistantMessage.id, first.assistantMessage.id);
  }
  const conflict = await post('messages', { ...body, requestId: 'mode-change', learning: true });
  assert.equal(conflict.statusCode, 409);
  assert.equal(conflict.json().code, 'WORKSPACE_MODE_CHANGED');
  assert.equal(db.findMessageRequest(chat.id, 'mode-change'), null);
  assert.equal(calls, 1);
  assert.equal(db.listMessages(chat.id).length, 2);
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

function handoffFixture(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let runs = 0;
  const env = fixture(t, async (_, opts) => {
    runs++;
    opts.onStdoutLine(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'peer output', id: 'fixture' } }));
    opts.onStdoutLine(JSON.stringify({ type: 'turn.completed' }));
    return { code: 0, stderr: '' };
  });
  const { db, chat, post } = env;
  const peer = async (prompt, notifyPrimary = true) => {
    const sent = await post('delegations/message', { prompt, notifyPrimary, targetNodeId: 'test', targetAgent: 'codex' });
    assert.equal(sent.statusCode, 200);
    const { delegation } = sent.json();
    await tick();
    assert.equal(db.getDelegation(delegation.id).status, 'done');
    return delegation.id;
  };
  const manual = async id => {
    const res = await post('delegations/' + id + '/handoff');
    assert.equal(res.statusCode, 200);
    return res.json();
  };
  const advance = async ms => { t.mock.timers.tick(ms); await tick(); };
  const handoffs = () => db.listMessages(chat.id).filter(m => m.role === 'user');
  return { ...env, peer, manual, advance, handoffs, runs: () => runs };
}

test('manual handoff during the 350 ms auto delay starts the primary immediately and only once', async t => {
  const { peer, manual, advance, handoffs, runs } = handoffFixture(t);
  const id = await peer('first');
  await advance(50);
  assert.equal(handoffs().length, 0);
  const sent = await manual(id);
  assert.equal(sent.queued, false);
  assert.equal(handoffs()[0].id, sent.userMessage.id);
  await advance(350);
  assert.equal(handoffs().length, 1);
  assert.equal(runs(), 2);
});

test('expediting one handoff leaves the other auto results and their deadline intact', async t => {
  const { peer, manual, advance, handoffs, runs } = handoffFixture(t);
  await peer('first');
  const selected = await peer('second');
  await peer('third');
  await advance(50);
  await manual(selected);
  await advance(299);
  assert.equal(handoffs().length, 1);
  assert.deepEqual(handoffs()[0].content.match(/first|second|third/g), ['second']);
  await advance(1);
  assert.equal(handoffs().length, 2);
  assert.deepEqual(handoffs()[1].content.match(/first|second|third/g), ['first', 'third']);
  assert.equal(runs(), 5);
});

test('handoff retries while the primary is running and after it finishes never requeue a result', async t => {
  const { peer, manual, advance, handoffs, runs, conn, db, chat } = handoffFixture(t);
  const id = await peer('auto');
  const gate = Promise.withResolvers();
  const stream = conn.execStream;
  conn.execStream = async (...args) => { await gate.promise; return stream(...args); };
  await advance(349);
  assert.equal(handoffs().length, 0);
  await advance(1);
  assert.equal(db.hasStreamingMessage(chat.id), true);
  const retry = await manual(id);
  gate.resolve();
  await tick();
  assert.equal(db.hasStreamingMessage(chat.id), false);
  await advance(1600);
  assert.equal(retry.queued, false);
  assert.equal(retry.alreadyHandedOff, true);
  assert.equal((await manual(id)).alreadyHandedOff, true);
  assert.equal(handoffs().length, 1);
  assert.equal(runs(), 2);
});

test('busy primary batches distinct handoffs by delegation ID, even with identical output', async t => {
  const { db, message, peer, manual, advance, handoffs, runs } = handoffFixture(t);
  const busy = message('assistant', 'working', { status: 'streaming' });
  const a = await peer('first');
  const b = await peer('second', false);
  for (const id of [a, b, a, b]) assert.equal((await manual(id)).queued, true);
  await advance(350);
  assert.equal(handoffs().length, 0);
  db.updateMessage(busy.id, { status: 'done' });
  await advance(1200);
  assert.equal(handoffs().length, 1);
  const [sent] = handoffs();
  assert.deepEqual(sent.content.match(/first|second/g), ['first', 'second']);
  assert.equal(sent.content.match(/peer output/g).length, 2);
  await Promise.all([manual(a), manual(b)]);
  await advance(1600);
  assert.equal(handoffs().length, 1);
  assert.equal(runs(), 3);
});

test('stop cancels the busy handoff retry without consuming an unsent result', async t => {
  const { message, post, peer, manual, advance, handoffs, runs } = handoffFixture(t);
  message('assistant', 'working', { status: 'streaming' });
  const id = await peer('cancel');
  assert.equal((await manual(id)).queued, true);
  await advance(350);
  await post('abort');
  await advance(2400);
  assert.equal(handoffs().length, 0);
  assert.equal(runs(), 1);
  const [first, second] = await Promise.all([manual(id), manual(id)]);
  await advance(1600);
  assert.equal(handoffs().length, 1);
  assert.equal([first, second].filter(r => r.alreadyHandedOff).length, 1);
  assert.equal(runs(), 2);
});

test('handoff markers commit with the prompt, survive reopening and follow rollback', async t => {
  const { db, chat, message, post, peer, manual, handoffs, advance } = handoffFixture(t);
  const parent = message('assistant', 'original');
  const first = await peer('first', false);
  const other = await peer('other', false);
  const sent = await manual(first);
  await tick();
  const path = join(data, 'handoff.sqlite');
  db.exportSnapshotTo(path);
  const reopened = new HubStore(path);
  try {
    assert.equal(reopened.hasPrimaryHandoff(first), true);
    assert.throws(() => reopened.createMessage({
      conversationId: chat.id, role: 'user', content: 'duplicate batch', nodeId: 'test', agent: 'codex',
      handoffDelegationIds: [other, first],
    }), /UNIQUE/);
    assert.equal(reopened.hasPrimaryHandoff(other), false);
    assert.deepEqual(reopened.listMessages(chat.id), db.listMessages(chat.id));
  } finally { reopened.close(); }

  await post('rollback', { messageId: sent.userMessage.id });
  assert.equal((await manual(first)).alreadyHandedOff, true);
  await post('rollback', { messageId: parent.id });
  await advance(1600);
  assert.equal(handoffs().length, 0);
  assert.notEqual((await manual(first)).userMessage.id, sent.userMessage.id);
  await tick();
  assert.equal(handoffs().length, 1);
});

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

test('the first page indexes archived Codex children without loading their prompts, replies or unrelated steps', async t => {
  const { db, chat, message, app, props } = fixture(t);
  const child = { parentThreadId: 'primary', threadId: 'old', status: 'completed', model: 'original',
    prompt: 'x'.repeat(120) + 'original task', result: 'original reply' };
  const steps = [{ ts: 42, codexChild: child, detail: 'private step' }];
  const report = message('assistant', 'archived body', { status: 'done', steps });
  message('user', 'ignore', { steps });
  message('assistant', 'ignore', { agent: 'claude', steps });
  const other = db.createConversation(props);
  message('assistant', 'ignore', { conversationId: other.id, steps });
  message('assistant', 'more', { status: 'done', steps: [{ ts: 43, codexChild: {
    threadId: 'old', parentThreadId: 'primary', status: 'closed',
  } }] });
  message('assistant', 'recent', { steps: [{ ts: 44, codexChild: { ...child, threadId: 'recent' } }] });
  db.db.prepare('UPDATE chat_messages SET created_at=1').run();
  const get = async suffix => (await app.inject('/api/chats/' + chat.id + '/messages?limit=1' + suffix)).json();
  const { nativeChildIndex, nextBefore } = await get('&index=1');
  assert.equal(nativeChildIndex.length, 2);
  assert.deepEqual(nativeChildIndex[0], { messageId: report.id, nodeId: 'test', ts: 42, threadId: 'old',
    parentThreadId: 'primary', model: 'original', prompt: 'x'.repeat(120), status: 'completed' });
  assert.equal(nativeChildIndex[1].status, 'closed');
  assert.equal((await get('')).nativeChildIndex, undefined);
  assert.equal((await get('&index=1&before=' + nextBefore)).nativeChildIndex, undefined);
  const query = new URLSearchParams({ kind: 'chat', childId: nativeChildId('test', child) });
  const details = await app.inject('/api/chats/' + chat.id + '/delegations?' + query);
  assert.deepEqual(details.json().nativeChild, child);
  db.updateConversation(chat.id, { nodeId: 'different' });
  assert.deepEqual((await app.inject('/api/chats/' + chat.id + '/delegations?' + query)).json().nativeChild, child);
  const wrongNode = await app.inject({ method: 'POST', url: '/api/chats/' + chat.id + '/delegations/message',
    payload: { childId: nativeChildId('test', child), targetNodeId: 'different', targetAgent: 'codex', prompt: 'continue' } });
  assert.equal(wrongNode.statusCode, 409);
  db.rollbackToMessage(chat.id, report.id, false);
  assert.equal((await app.inject('/api/chats/' + chat.id + '/delegations?' + query)).json().nativeChild, undefined);
  assert.deepEqual((await get('&index=1')).nativeChildIndex, []);
});

test('a live child restart blocks continuation even when the new steps have not reached SQLite', async t => {
  const { db, chat, message, post } = fixture(t);
  const child = { parentThreadId: 'primary', threadId: 'old', status: 'completed', prompt: 'archived task' };
  message('assistant', 'archived', { status: 'done', steps: [{ codexChild: child }] });
  const current = db.updateMessageLive(message('assistant', 'active', { status: 'streaming' }), { steps: [] });
  db.updateMessageLive(current, { steps: [{ codexChild: { ...child, status: 'running' } }] }, { persistThrottleMs: 60000 });
  assert.equal(db.db.prepare('SELECT steps_json FROM chat_messages WHERE id = ?').get(current.id).steps_json, '[]');
  const response = await post('delegations/message', { childId: nativeChildId('test', child), targetNodeId: 'test',
    targetAgent: 'codex', prompt: 'wait' });
  assert.equal(response.statusCode, 409);
  assert.match(response.json().error, /仍在运行/);
  assert.deepEqual(db.listDelegationIndex(chat.id), []);
});

test('old Codex reports resume only verified child threads and replay saved context for a missing thread', async t => {
  const resumed = [];
  const turns = [];
  const { conn, app, db, chat, post, message } = fixture(t, async (command, options) => {
    const emit = response => options.onStdoutLine(JSON.stringify(response));
    options.onStdinReady({
      write(line) {
        const { id, method, params } = JSON.parse(line);
        if (method === 'initialize') emit({ id, result: {} });
        if (method === 'thread/resume') {
          resumed.push(params.threadId);
          if (params.threadId === 'lost') emit({ id, error: { message: 'thread not found' } });
          else emit({ id, result: { thread: { id: params.threadId } } });
        }
        if (method === 'thread/start') emit({ id, result: { thread: { id: 'replacement' } } });
        if (method !== 'turn/start') return;
        const { threadId } = params;
        turns.push(params);
        emit({ id, result: { turn: { id: 'turn' } } });
        emit({ method: 'item/agentMessage/delta', params: { threadId, delta: 'answer' } });
        emit({ method: 'turn/completed', params: { threadId, turn: { id: 'turn', status: 'completed' } } });
      },
      end() {},
    });
    return { code: 0, stderr: '' };
  });
  conn.supportsBidirectionalStream = true;
  db.updateConversation(chat.id, { remoteSessionId: 'primary' });
  const original = { parentThreadId: 'primary', threadId: 'old', status: 'completed', prompt: 'original task', result: 'original reply' };
  const lost = { ...original, threadId: 'lost', result: 'lost reply' };
  message('assistant', 'report', { status: 'done', steps: [original, lost].map(codexChild => ({ codexChild })) });
  const send = child => post('delegations/message', { childId: nativeChildId('test', child), targetNodeId: 'test',
    targetAgent: 'codex', prompt: 'follow up', model: 'custom', reasoningEffort: 'high' });
  for (const change of [{ threadId: 'unrelated' }, { parentThreadId: 'other' }, { threadId: 'primary' }]) {
    assert.equal((await send({ ...original, ...change })).statusCode, 409);
  }
  for (const child of [original, lost, lost]) {
    const response = await send(child);
    assert.equal(response.statusCode, 200, response.body);
    const id = response.json().delegation.id;
    for (let attempt = 0; attempt < 100 && db.getDelegation(id).status === 'running'; attempt++) await delay(10);
    assert.equal(db.getDelegation(id).status, 'done', db.getDelegation(id).error);
  }
  assert.deepEqual(resumed, ['old', 'lost', 'replacement']);
  assert.deepEqual(turns.map(turn => turn.threadId), ['old', 'replacement', 'replacement']);
  assert.equal(turns[0].model, 'custom');
  assert.equal(turns[0].effort, 'high');
  assert.match(turns[1].input.at(-1).text, /original task[\s\S]*lost reply[\s\S]*follow up/);
  assert.doesNotMatch(turns[1].input.at(-1).text, /original reply/);
  const query = new URLSearchParams({ kind: 'chat', childId: nativeChildId('test', original) });
  const history = (await app.inject(`/api/chats/${chat.id}/delegations?${query}`)).json();
  assert.deepEqual(history.nativeChild, original);
  assert.equal(history.delegations.length, 1);
  assert.equal(db.getConversation(chat.id).remoteSessionId, 'primary');
});

test('child continuation never posts to a mismatched thread or replays an ambiguous or already started turn', async t => {
  const starts = [], turns = [];
  const failures = {
    mismatched: /线程不一致/,
    model: /model not found/,
    transport: /thread not found/,
    started: /thread not found/,
  };
  const { conn, db, chat, message, post } = fixture(t, async (_, options) => {
    const emit = response => options.onStdoutLine(JSON.stringify(response));
    let stderr = '';
    options.onStdinReady({
      write(line) {
        const { id, method, params } = JSON.parse(line);
        if (method === 'initialize') emit({ id, result: {} });
        if (method === 'thread/resume') {
          const tid = params.threadId;
          if (tid === 'transport') stderr = 'connection closed: thread not found';
          else if (tid === 'model') emit({ id, error: { message: 'thread/resume: model not found' } });
          else emit({ id, result: { thread: { id: tid === 'mismatched' ? 'parent' : tid } } });
        }
        if (method === 'thread/start') starts.push(id);
        if (method !== 'turn/start') return;
        turns.push(params.threadId);
        emit({ id, result: { turn: { id: 'one' } } });
        emit({ method: 'turn/completed', params: { threadId: params.threadId,
          turn: { id: 'one', status: 'failed', error: { message: 'thread not found' } } } });
      },
      end() {},
    });
    return { code: stderr ? 1 : 0, stderr };
  });
  conn.supportsBidirectionalStream = true;
  db.updateConversation(chat.id, { remoteSessionId: 'parent' });
  for (const [threadId, error] of Object.entries(failures)) {
    const child = { threadId, parentThreadId: 'parent', status: 'completed', prompt: 'review' };
    message('assistant', 'report', { status: 'done', steps: [{ codexChild: child }] });
    const response = await post('delegations/message', { childId: nativeChildId('test', child), targetNodeId: 'test',
      targetAgent: 'codex', prompt: 'continue' });
    assert.equal(response.statusCode, 200);
    const id = response.json().delegation.id;
    for (let n = 0; n < 100 && db.getDelegation(id).status === 'running'; n++) await delay(10);
    assert.match(db.getDelegation(id).error, error);
  }
  assert.deepEqual(starts, []);
  assert.deepEqual(turns, ['started']);
  assert.equal(db.getConversation(chat.id).remoteSessionId, 'parent');
});

test('manual children keep independent threads, execution settings and paged history apart from peers', async t => {
  const turns = [];
  const prompts = [];
  let lostThread;
  let starts = 0;
  const { conn, app, db, chat, post } = fixture(t, async (command, options) => {
    const emit = message => options.onStdoutLine(JSON.stringify(message));
    options.onStdinReady({
      write(line) {
        const { id, method, params } = JSON.parse(line);
        if (method === 'initialize') emit({ id, result: {} });
        if (method === 'thread/resume' && params.threadId === lostThread) {
          emit({ id, error: { message: 'no rollout found for thread id ' + lostThread } });
          return;
        }
        if (method === 'thread/start' || method === 'thread/resume') {
          emit({ id, result: { thread: { id: params.threadId ?? `thread-${++starts}` } } });
        }
        if (method !== 'turn/start') return;
        const { threadId, model, effort } = params;
        prompts.push(params.input.at(-1).text);
        turns.push([threadId, model, effort]);
        emit({ id, result: { turn: { id: 'turn' } } });
        emit({ method: 'item/agentMessage/delta', params: { threadId, delta: `reply ${threadId}` } });
        emit({ method: 'turn/completed', params: { threadId, turn: { id: 'turn', status: 'completed' } } });
      },
      end() {},
    });
    return { code: 0, stderr: '' };
  });
  conn.supportsBidirectionalStream = true;
  db.updateConversation(chat.id, { remoteSessionId: 'primary', model: 'main', reasoningEffort: 'low' });
  const body = { targetNodeId: 'test', targetAgent: 'codex', prompt: 'first task', model: 'alpha', reasoningEffort: 'high' };
  const send = async extra => {
    const response = await post('delegations/message', { ...body, ...extra });
    assert.equal(response.statusCode, 200);
    const id = response.json().delegation.id;
    for (let attempt = 0; attempt < 100 && db.getDelegation(id).status === 'running'; attempt++) await delay(10);
    const result = db.getDelegation(id);
    assert.equal(result.status, 'done', result.error);
    return result;
  };
  const original = { childId: 'left', requestId: 'once' };
  const first = await send(original);
  assert.equal(first.cwd, chat.cwd);
  assert.equal((await send(original)).id, first.id);
  for (const change of [{ childId: 'right' }, { model: 'beta' }, { reasoningEffort: 'medium' }]) {
    assert.equal((await post('delegations/message', { ...body, ...original, ...change })).statusCode, 409);
  }
  for (const change of [{ childId: '' }, { targetNodeId: 'other' }, { targetAgent: 'claude' },
    { cwd: '/elsewhere' }, { schedule: 'auto' }, { reasoningEffort: 'bogus' }]) {
    assert.equal((await post('delegations/message', { ...body, childId: 'left', ...change })).statusCode, 400);
  }
  const right = await send({ childId: 'right', prompt: '[SSH] plain text' });
  await send({ prompt: 'peer', notifyPrimary: false, model: 'remote', reasoningEffort: 'medium' });
  await post('delegations/reset-sessions', {});
  const next = await send({ childId: 'left', prompt: 'follow-up', model: 'beta', reasoningEffort: 'xhigh' });
  assert.deepEqual(turns, [['thread-1', 'alpha', 'high'], ['thread-2', 'alpha', 'high'],
    ['thread-3', 'remote', 'medium'], ['thread-1', 'beta', 'xhigh']]);
  assert.equal(next.model, 'beta');
  assert.equal(next.reasoningEffort, 'xhigh');
  assert.equal(db.getConversation(chat.id).remoteSessionId, 'primary');
  assert.equal(db.getConversation(chat.id).model, 'main');
  assert.equal(db.listDelegationIndex(chat.id)[0].prompt, body.prompt);
  const history = async query => (await app.inject(`/api/chats/${chat.id}/delegations?${query}`)).json().delegations;
  assert.deepEqual((await history('kind=chat&childId=left')).map(row => row.id), [first.id, next.id]);
  assert.deepEqual((await history('kind=chat')).map(row => row.prompt), ['peer']);
  assert.deepEqual(await history('kind=ssh'), []);
  assert.deepEqual(db.listRecentPeerDelegations(chat.id, 'test', 'codex', '', 4, 'left').map(row => row.prompt),
    ['first task', 'follow-up']);
  assert.deepEqual(db.listRecentPeerDelegations(chat.id, 'test', 'codex', '').map(row => row.prompt), ['peer']);
  const focus = async id => (await app.inject('/api/chats/' + chat.id + '/delegations?kind=chat&childId=left&limit=1&focus=' + id)).json().focus;
  assert.equal((await focus(first.id)).id, first.id);
  assert.equal(await focus(right.id), undefined);
  lostThread = 'thread-1';
  await send({ childId: 'left', prompt: 'restore' });
  assert.match(prompts.at(-1), /first task[\s\S]*reply thread-1[\s\S]*follow-up[\s\S]*restore/);
  assert.doesNotMatch(prompts.at(-1), /plain text|reply thread-[23]/);
  await send({ childId: 'left', prompt: 'after restore' });
  assert.deepEqual(turns.slice(-2).map(turn => turn[0]), ['thread-4', 'thread-4']);
});

test('peer follow-up retries share a single run, including after completion', async t => {
  const gate = Promise.withResolvers();
  let runs = 0;
  const { db, chat, post, app, props } = fixture(t, async () => {
    runs++;
    await gate.promise;
    return { code: 0, stderr: '' };
  });
  const body = { targetNodeId: 'test', targetAgent: 'codex', prompt: 'review', requestId: 'peer-1', notifyPrimary: false };
  const send = (extra = {}) => post('delegations/message', { ...body, ...extra });
  const [first, retry] = await Promise.all([send(), send()]);
  gate.resolve();
  await withNodeCapacity(db, 'test', undefined, false, async () => {});
  await tick();
  assert.equal(first.statusCode, 200);
  const id = first.json().delegation.id;
  assert.equal(retry.json().delegation.id, id);
  assert.equal((await send()).json().delegation.status, 'done');
  assert.equal((await send({ prompt: 'other' })).statusCode, 409);
  assert.equal((await send({ notifyPrimary: true })).statusCode, 409);
  for (const requestId of ['', ' '.repeat(2), 123, 'x'.repeat(121)]) {
    assert.equal((await send({ requestId })).statusCode, 400);
  }
  assert.equal(db.listDelegationsByConversation(chat.id).length, 1);
  assert.equal(runs, 1);
  const other = db.createConversation(props);
  const cross = await app.inject({ method: 'POST', url: '/api/chats/' + other.id + '/delegations/message', payload: body });
  assert.notEqual(cross.json().delegation.id, id);
  assert.notEqual((await send({ requestId: 'peer-2' })).json().delegation.id, id);
  await tick();
  assert.equal(runs, 3);
});

test('retrying a queued or cancelled peer request never starts another run', async t => {
  let runs = 0;
  const { db, app, post, node } = fixture(t, async () => { runs++; return { code: 0, stderr: '' }; });
  db.patchNode(node.id, { maxConcurrency: 1 });
  const send = () => post('delegations/message', {
    requestId: 'queue-repeat', targetNodeId: node.id, targetAgent: 'codex', prompt: 'review',
  });
  await withNodeCapacity(db, node.id, undefined, false, async () => {
    const { delegation } = (await send()).json();
    assert.equal((await send()).json().delegation.id, delegation.id);
    await app.inject({ method: 'POST', url: '/api/delegations/' + delegation.id + '/stop' });
    const retry = (await send()).json().delegation;
    assert.equal(retry.id, delegation.id);
    assert.equal(retry.status, 'error');
  });
  await tick();
  assert.equal(runs, 0);
});

test('peer request identity survives database reopen and follows delegation deletion', () => {
  const path = join(data, 'peer.sqlite');
  let db = new HubStore(path);
  const chat = db.createConversation({ nodeId: 'a', agent: 'codex' });
  const request = { id: 'retry', hash: 'sample' };
  const row = db.createDelegation({ conversationId: chat.id, parentMessageId: '', fromNodeId: '__user__',
    fromAgent: 'codex', toNodeId: 'b', toAgent: 'claude', prompt: 'test', request });
  db.close();
  db = new HubStore(path);
  try {
    const existing = db.findDelegationRequest(chat.id, request.id);
    assert.equal(existing.hash, request.hash);
    assert.equal(existing.delegation.id, row.id);
    assert.equal(existing.delegation.status, 'error');
    db.deleteConversation(chat.id);
    assert.equal(db.findDelegationRequest(chat.id, request.id), null);
  } finally { db.close(); }
});

test('delegation snapshots retain active work outside the recent window and allow targeted cancellation', async t => {
  const { db, chat, app, props } = fixture(t);
  const other = db.createConversation(props);
  const create = conversationId => db.createDelegation({
    conversationId, parentMessageId: '', fromNodeId: 'test', fromAgent: 'codex',
    toNodeId: 'peer', toAgent: 'agy', prompt: 'task',
  });
  const live = create(chat.id);
  db.updateDelegationLive(live, { resultText: 'partial' });
  for (let i = 0; i < 301; i++) db.updateDelegation(create(other.id).id, { status: 'done' });
  const snapshot = async query => (await app.inject('/api/delegations?' + query)).json().delegations;
  assert.equal((await snapshot('limit=200')).filter(d => d.id === live.id).length, 1);
  const active = await snapshot('active=1');
  assert.deepEqual(active.map(d => d.id), [live.id]);
  assert.equal(active[0].resultText, 'partial');
  const stop = await app.inject({ method: 'POST', url: '/api/delegations/' + live.id + '/stop' });
  assert.equal(stop.json().delegation.status, 'error');
  assert.deepEqual(await snapshot('active=1'), []);
});

test('delegation history pages and searches only the selected conversation with stable timestamp ties', async t => {
  const { db, app, chat, props, message } = fixture(t);
  const other = db.createConversation(props);
  const parent = message('assistant', 'answer');
  const create = (conversationId, i) => {
    const row = db.createDelegation({ conversationId, parentMessageId: parent.id,
      fromNodeId: 'test', fromAgent: 'codex', toNodeId: 'peer', toAgent: 'claude',
      prompt: i === 3 ? '[SSH] hostname' : 'task ' + i, cwd: '/example' });
    db.db.prepare('UPDATE delegations SET started_at = 100 WHERE id = ?').run(row.id);
    return db.updateDelegation(row.id, { status: i === 2 ? 'error' : 'done',
      error: i === 2 ? '已手动停止运行' : null, resultText: i < 7 ? 'Old HIT %_ 测试' : 'new' });
  };
  const rows = Array.from({ length: 321 }, (_, i) => create(chat.id, i));
  const foreign = create(other.id, 1);
  const url = '/api/chats/' + chat.id + '/delegations';
  const get = async opts => {
    const r = await app.inject({ url, query: opts });
    assert.equal(r.statusCode, 200, r.body.slice(0, 120));
    return r.json();
  };
  const first = await get({ limit: 50 });
  assert.equal(first.delegations.length, 50);
  const extra = create(chat.id, 321);
  let page = first;
  const ids = first.delegations.map(d => d.id);
  while (page.hasMore) {
    assert.ok(page.nextBefore && ids.length <= rows.length);
    page = await get({ limit: 50, before: page.nextBefore });
    ids.unshift(...page.delegations.map(d => d.id));
  }
  assert.equal(page.nextBefore, null);
  assert.deepEqual(ids, rows.map(d => d.id));
  const hits = await get({ limit: 3, q: ' hit %_ ' });
  assert.deepEqual(hits.delegations.map(d => d.id), rows.slice(4, 7).map(d => d.id));
  assert.equal(hits.hasMore, true);
  const earlier = await get({ limit: 4, q: 'HIT', before: hits.nextBefore });
  assert.deepEqual(earlier.delegations.map(d => d.id), rows.slice(0, 4).map(d => d.id));
  assert.equal(earlier.hasMore, false);
  assert.deepEqual((await get({ q: '%_missing' })).delegations, []);
  assert.deepEqual((await get({ before: foreign.id })).delegations, []);
  for (const limit of [0, 201, 1.5, 'invalid']) {
    assert.equal((await app.inject({ url, query: { limit } })).statusCode, 400);
  }
  assert.equal((await app.inject('/api/chats/no-such-chat/delegations')).statusCode, 404);
  const initial = (await app.inject('/api/chats/' + chat.id + '/messages?index=1&limit=10')).json();
  assert.equal(initial.delegationIndex.length, 322);
  assert.equal(initial.delegationIndex.at(-1).id, extra.id);
  assert.equal(initial.delegationIndex[0].parentMessageId, parent.id);
  assert.ok(initial.delegationIndex.every(d => !('resultText' in d || 'steps' in d)));
});

test('mesh search includes live unflushed output, node names and both stop paths while isolating commands', async t => {
  const { db, app, chat, props } = fixture(t);
  db.upsertNode({ id: 'peer', name: 'Résumé', username: 'fixture', host: 'fixture.invalid', agents: ['agy'] });
  const add = (prompt, conversationId = chat.id) => db.createDelegation({
    conversationId, parentMessageId: '', fromNodeId: '__user__', fromAgent: 'codex',
    toNodeId: 'peer', toAgent: 'agy', prompt, cwd: '/Archive',
  });
  const first = add('test');
  const stop = error => db.updateDelegation(add('cancel').id, { status: 'error', error });
  const stopped = [stop('已手动停止该跨机任务'), stop('已手动停止运行')];
  const failure = db.updateDelegation(add('failed').id, { status: 'error', error: 'Timeout' });
  const command = db.updateDelegation(add('[SSH] whoami').id, { status: 'done', resultText: 'example' });
  const live = db.updateDelegationLive(first, { resultText: 'initial' });
  db.updateDelegationLive(live, { resultText: '未落盘 NEEDLE' }, { persistThrottleMs: 60000 });
  const url = '/api/chats/' + chat.id + '/delegations';
  const get = async query => (await app.inject({ url, query })).json();
  const ids = async query => (await get(query)).delegations.map(d => d.id);
  assert.equal((await get({ q: 'needle' })).delegations[0].resultText, '未落盘 NEEDLE');
  assert.deepEqual(await ids({ q: 'initial' }), []);
  assert.deepEqual(await ids({ q: 'Résumé', status: 'error' }), [failure.id]);
  assert.deepEqual(await ids({ q: 'timeout' }), [failure.id]);
  assert.deepEqual(await ids({ q: '你', kind: 'ssh' }), [command.id]);
  assert.deepEqual(await ids({ q: 'AGY', kind: 'ssh' }), []);
  assert.deepEqual(await ids({ q: 'archive', kind: 'chat', status: 'stopped' }), stopped.map(d => d.id));
  const matches = await get({ kind: 'chat', nodeId: 'peer', status: 'running', q: 'RÉSUMÉ', index: 1 });
  assert.deepEqual(matches.delegations.map(d => d.id), [first.id]);
  assert.deepEqual(new Set(matches.matchIds), new Set([first.id, ...stopped.map(d => d.id), failure.id]));
  assert.deepEqual(await ids({ nodeId: 'other' }), []);
  assert.equal((await get({ focus: first.id, limit: 1 })).focus.id, first.id);
  const foreign = add('secret', db.createConversation(props).id);
  assert.equal((await get({ focus: foreign.id, limit: 1 })).focus, undefined);
  assert.equal((await app.inject({ url, query: { status: 'unknown' } })).statusCode, 400);
});
