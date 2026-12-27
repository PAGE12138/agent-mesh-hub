import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, after } from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { Client } from 'ssh2';
import Fastify from 'fastify';
import { HubStore } from '../dist/db/store.js';
import { SshPoolManager } from '../dist/ssh/node-pool.js';

const data = mkdtempSync(join(tmpdir(), 'ovis-capacity-'));
process.env.HUB_DATA_DIR = data;
process.env.OVIS_CODEX_EXEC_ONLY = '1';
after(() => rmSync(data, { recursive: true, force: true }));
const { registerApiRoutes } = await import('../dist/routes/api.js');

const agents = ['codex', 'claude', 'agy', 'penguin'];

// Only replace the SSH transport. Count live CLI channels after prompt preparation,
// not admissions to the scheduler or the HTTP requests that create the chats.
function fixture(t) {
  const db = new HubStore(':memory:');
  const app = Fastify();
  const pools = new SshPoolManager();
  const node = db.upsertNode({
    id: 'test', host: 'test.invalid', name: 'Test', username: 'fixture', agents,
    privateKeyPath: fileURLToPath(import.meta.url),
  });
  const spaces = ['/a', '/b'].map(path => db.createWorkspace({ nodeId: node.id, name: path, path }));
  const chats = Array.from({ length: 10 }, (_, i) => db.createConversation({
    nodeId: node.id, agent: agents[i % agents.length], title: 'Test ' + i,
    cwd: spaces[i % 2].path, workspaceId: spaces[i % 2].id,
  }));
  const live = new Set();
  const started = [];
  const clients = [];
  t.mock.method(Client.prototype, 'connect', function ({host}) {
    clients.push(this);
    this.end = () => this.emit('close');
    this.exec = (cmd, cb) => {
      const stream = Object.assign(new EventEmitter(), {
        stderr: new EventEmitter(), host, client: this, cmd,
        end() {}, signal() {}, destroy() {}, close(code = 0) { this.emit('close', code); },
      });
      if (cmd.startsWith('echo $$ >')) {
        started.push(stream);
        live.add(stream);
        stream.once('close', () => live.delete(stream));
      }
      cb(null, stream);
      if (!live.has(stream)) stream.close();
    };
    queueMicrotask(() => this.emit('ready'));
    return this;
  });
  registerApiRoutes(app, db, pools, new Set());
  t.after(async () => {
    for (const chat of db.listConversations()) {
      if (db.hasStreamingMessage(chat.id)) await post(chat, 'abort');
    }
    pools.closeAll();
    await tick();
    await app.close();
    db.close();
  });
  const post = (chat, action = 'messages', payload = { content: chat.title }) =>
    app.inject({ method: 'POST', url: '/api/chats/' + chat.id + '/' + action, payload });
  const limit = (maxConcurrency, id = node.id) =>
    app.inject({ method: 'PATCH', url: '/api/nodes/' + id, payload: {maxConcurrency} });
  const submit = async (count = 10) => {
    const results = await Promise.all(chats.slice(0, count).map(c => post(c)));
    for (const res of results) assert.equal(res.statusCode, 200, res.body);
    await tick();
    return results.map(res => res.json().assistantMessage);
  };
  return { app, db, pools, node, chats, live, started, clients, post, limit, submit };
}

for (const limit of [1, 2, 4, 8]) {
  test('10 conversations across 2 workspaces and 4 agents, limit ' + limit, async t => {
    const f = fixture(t);
    assert.equal((await f.limit(limit)).statusCode, 200);
    const messages = await f.submit();
    assert.equal(f.live.size, limit);
    assert.equal(new Set(f.started.map(s => s.client)).size, Math.ceil(limit / 5));
    for (let remaining = 10; remaining > 0; remaining--) {
      assert.equal(f.live.size, Math.min(limit, remaining));
      f.live.values().next().value.close();
      await tick();
    }
    assert.equal(f.live.size, 0);
    assert.equal(f.started.length, 10);
    for (const msg of messages) assert.equal(f.db.getMessage(msg.id).status, 'done');
  });
}

const { capacitySnapshot, withNodeCapacity } = await import('../dist/chat/node-scheduler.js');
const { startPeerDelegation } = await import('../dist/chat/delegation-runner.js');
const { quickConnectNode, DISCOVERY_SCRIPT } = await import('../dist/ssh/quick-connect.js');
const { hubEvents } = await import('../dist/events.js');

test('raising the limit starts waiters now, lowering it drains naturally, cancellation is message-scoped', async t => {
  const f = fixture(t);
  const frames = [];
  const listen = ev => { if (ev.type === 'node.capacity') frames.push(ev.payload); };
  hubEvents.on('event', listen);
  t.after(() => hubEvents.off('event', listen));
  for (const value of [0, 33, 1.5, '8']) assert.equal((await f.limit(value)).statusCode, 400);
  await f.limit(2);
  const messages = await f.submit();
  const queued = () => frames.at(-1).queued.map(q => q.messageId);
  assert.deepEqual(queued(), messages.slice(2).map(m => m.id));
  assert.deepEqual(capacitySnapshot(f.db), [frames.at(-1)]);
  const cancel = () => f.post(f.chats[2], 'abort', {messageId: messages[2].id});
  assert.equal((await cancel()).json().stoppedMessages, 1);
  assert.equal(f.db.getMessage(messages[2].id).error, '已取消排队');
  assert.deepEqual(queued(), messages.slice(3).map(m => m.id));
  await f.limit(8);
  await tick();
  assert.equal(f.live.size, 8);
  assert.deepEqual(queued(), [messages[9].id]);
  await f.limit(1);
  await tick();
  assert.equal(f.live.size, 8);
  assert.equal(frames.at(-1).running, 8);
  for (const stream of [...f.live]) {
    assert.equal(f.started.length, 8);
    stream.close();
    await tick();
  }
  assert.equal(f.started.length, 9);
  assert.equal(f.live.size, 1);
  f.started.at(-1).close();
  await tick();
  assert.deepEqual(capacitySnapshot(f.db), []);
  assert.equal(frames.at(-1).running, 0);
  assert.equal(f.db.getMessage(messages[9].id).status, 'done');
  await f.post(f.chats[2]);
  assert.equal((await cancel()).json().stoppedMessages, 0);
  assert.equal(f.db.hasStreamingMessage(f.chats[2].id), true);
});

test('a stop after promotion but before execution wins, including retries and thrown runs', async t => {
  const { db, node } = fixture(t);
  db.patchNode(node.id, { maxConcurrency: 1 });
  const gate = Promise.withResolvers();
  const held = withNodeCapacity(db, node.id, undefined, false, () => gate.promise);
  const ctrl = new AbortController();
  let calls = 0;
  const second = withNodeCapacity(db, node.id, ctrl.signal, false, async () => calls++);
  db.patchNode(node.id, {maxConcurrency: 2});
  ctrl.abort();
  await assert.rejects(second, /abort/i);
  await assert.rejects(withNodeCapacity(db, node.id, undefined, false, async () => { throw Error('crash'); }), /crash/);
  assert.equal(calls, 0);
  assert.equal(capacitySnapshot(db)[0].running, 1);
  gate.resolve();
  await held;
  assert.deepEqual(capacitySnapshot(db), []);
});

test('distinct chats sharing a native session serialize through CLI exit without blocking other agents', async t => {
  const f = fixture(t);
  await f.limit(4);
  const [a, b, c] = f.chats;
  for (const chat of [a, b]) f.db.updateConversation(chat.id, { agent: 'codex', remoteSessionId: 'shared' });
  await f.submit(3);
  assert.equal(f.live.size, 2);
  assert.match(f.started[0].cmd, /codex exec resume.*shared/);
  assert.match(f.started[1].cmd, /exec agy/);
  assert.equal(capacitySnapshot(f.db)[0].queued[0].reason, 'session');
  f.started[0].emit('data', Buffer.from('{"type":"turn.completed"}\n'));
  await tick();
  assert.equal((await f.post(a)).statusCode, 409);
  f.started[0].close();
  await tick();
  assert.match(f.started[2].cmd, /codex exec resume.*shared/);
  assert.equal(f.db.hasStreamingMessage(a.id), false);
  assert.equal(f.db.hasStreamingMessage(b.id), true);
  assert.equal(f.db.hasStreamingMessage(c.id), true);
});

test('a saturated node does not block peers, cyclic MCP and nested session waits fail fast', async t => {
  const f = fixture(t);
  const other = f.db.upsertNode({ ...f.node, host: 'other.invalid', id: 'other', maxConcurrency: 2 });
  await f.limit(1);
  const [parent] = await f.submit(2);
  const dispatch = (targetNode, fromNodeId, agent = 'codex') => startPeerDelegation({
    store: f.db, pools: f.pools, conversationId: parent.conversationId, parentMessageId: parent.id,
    fromNodeId, fromAgent: 'codex', targetNode, targetAgent: agent, prompt: 'fixture',
  });
  const peer = dispatch(other, f.node.id);
  await tick();
  assert.deepEqual(f.started.map(s => s.host), ['test.invalid', 'other.invalid']);
  assert.match((await dispatch(f.node, other.id).completion).error, /并发上限/);
  assert.match((await dispatch(other, f.node.id).completion).error, /协同会话/);
  const next = dispatch(other, '__user__');
  const independent = dispatch(other, '__user__', 'claude');
  await tick();
  const lane = capacitySnapshot(f.db).find(n => n.nodeId === other.id);
  assert.equal(lane.running, 2);
  assert.equal(lane.queued[0].delegationId, next.delegation.id);
  assert.equal(lane.queued[0].reason, 'session');
  await f.app.inject({ method: 'POST', url: '/api/delegations/' + next.delegation.id + '/stop' });
  assert.match((await next.completion).error, /停止/);
  f.started[1].close();
  f.started[2].close();
  assert.equal((await peer.completion).error, null);
  assert.equal((await independent.completion).error, null);
  assert.equal(f.started.length, 3);
  assert.equal(capacitySnapshot(f.db).length, 1);
});

test('transport loss releases all affected slots and queued work reconnects once', async t => {
  const f = fixture(t);
  await f.limit(8);
  const messages = await f.submit();
  const first = f.started[0].client;
  first.emit('close');
  await tick();
  assert.equal(f.started.length, 10);
  assert.equal(capacitySnapshot(f.db)[0].running, 5);
  assert.equal(capacitySnapshot(f.db)[0].queued.length, 0);
  for (let i = 0; i < messages.length; i++) {
    const msg = f.db.getMessage(messages[i].id);
    if (f.started[i].client === first) assert.match(msg.error, /disconnected/);
    else assert.equal(msg.status, 'streaming');
  }
  for (const stream of f.live) stream.close();
  await tick();
  assert.deepEqual(capacitySnapshot(f.db), []);
});

test('32 live CLI channels span 7 connections, control exec stays independent', async t => {
  const f = fixture(t);
  while (f.chats.length < 32) f.chats.push(f.db.createConversation({nodeId: 'test', agent: 'codex', cwd: '~'}));
  await f.limit(32);
  await f.submit(32);
  assert.equal(f.live.size, 32);
  const counts = new Map();
  for (const {client} of f.live) counts.set(client, (counts.get(client) ?? 0) + 1);
  assert.deepEqual([...counts.values()], [5,5,5,5,5,5,2]);
  assert.equal((await f.pools.get(f.node).exec('probe')).code, 0);
  assert.equal(f.clients.length, 8);
  await Promise.all(f.chats.map(chat => f.post(chat, 'abort')));
  await tick();
  assert.equal(f.live.size, 0);
  assert.deepEqual(capacitySnapshot(f.db), []);
  await f.submit(8);
  assert.equal(f.live.size, 8);
  assert.equal(f.clients.length, 8);
});

test('manual and automatic limits survive discovery, reconnect and reopening SQLite', async t => {
  const oldHome = process.env.HOME;
  process.env.HOME = data;
  t.after(() => { if (oldHome) process.env.HOME = oldHome; else delete process.env.HOME; });
  mkdirSync(join(data, '.ssh'), {recursive:true});
  for (const suffix of ['', '.pub']) writeFileSync(join(data, '.ssh/id_ed25519' + suffix), 'fixture');
  const path = join(data, 'fixture.db');
  let db = new HubStore(path);
  t.after(() => db.close());
  const info = { memTotalMb: 12288, memAvailMb: 8192, cores: 8, agents: 'codex' };
  const pools = { get: () => ({ exec: async cmd => {
    assert.equal(cmd, DISCOVERY_SCRIPT);
    assert.doesNotMatch(cmd, /[\r\n]|python3/);
    return {stdout: 'AGENTHUB_JSON:' + JSON.stringify(info)};
  } }) };
  const connect = async () => (await quickConnectNode({target: 'fixture@test.invalid'}, db, pools)).node;
  const { id, maxConcurrency, concurrencyAuto } = await connect();
  assert.equal(maxConcurrency, 6);
  assert.ok(concurrencyAuto);
  db.patchNode(id, {maxConcurrency: 6}); // Explicitly pin today's default.
  info.memTotalMb = 65536;
  info.cores = 16;
  assert.equal((await connect()).maxConcurrency, 6);
  db.close();
  db = new HubStore(path);
  assert.equal(db.getNode(id).concurrencyAuto, false);
  assert.equal(db.getNode(id).maxConcurrency, 6);
  assert.equal(db.getNode(id).recommendedConcurrency, 16);
  assert.equal(db.patchNode(id, {maxConcurrency: null}).maxConcurrency, 16);
  db.close();
  db = new HubStore(path);
  assert.ok(db.getNode(id).concurrencyAuto);
  info.memTotalMb = 970;
  const edge = await connect();
  assert.equal(edge.maxConcurrency, 1);
  assert.equal(edge.lowMemoryMode, true);
});

test('legacy default detection is applied once and an explicit matching value stays pinned', t => {
  const path = join(data, 'legacy.db');
  const original = new HubStore(path);
  for (const [id, limit] of [['auto', 2], ['manual', 11], ['edge', 1]]) {
    original.upsertNode({id, name:id, username:'fixture', host:id + '.invalid', maxConcurrency:limit});
    original.updateNodeProbe(id, {status:'online', memTotalMb:id === 'edge' ? 960 : 12288});
  }
  // Strip only the new columns in this disposable fixture to exercise the real migration.
  original.db.exec('ALTER TABLE nodes DROP COLUMN concurrency_auto; ALTER TABLE nodes DROP COLUMN cpu_cores');
  original.close();
  let db = new HubStore(path);
  t.after(() => db.close());
  const probe = {status:'online', cpuCores:16};
  assert.equal(db.updateNodeProbe('manual', probe).maxConcurrency, 11);
  assert.equal(db.updateNodeProbe('auto', probe).maxConcurrency, 6);
  assert.equal(db.updateNodeProbe('edge', probe).maxConcurrency, 1);
  db.patchNode('auto', {maxConcurrency:2});
  db.close();
  db = new HubStore(path);
  assert.equal(db.updateNodeProbe('auto', probe).maxConcurrency, 2);
});

test('a peer protects its newly learned session ID until exit, and session loss retries only once', async t => {
  const f = fixture(t);
  await f.limit(4);
  const [parent, imported] = f.chats;
  const peer = () => startPeerDelegation({
    store:f.db, pools:f.pools, conversationId:parent.id, parentMessageId:'',
    fromNodeId:'__user__', fromAgent:'codex', targetNode:f.node, targetAgent:'codex', prompt:'task',
  });
  const first = peer();
  await tick();
  f.started[0].emit('data', Buffer.from('{"type":"thread.started","thread_id":"peer-session"}\n'));
  f.db.updateConversation(imported.id, { agent:'codex', remoteSessionId:'peer-session' });
  await f.post(imported);
  await tick();
  assert.equal(f.started.length, 1);
  assert.equal(capacitySnapshot(f.db)[0].queued[0].reason, 'session');
  f.started[0].close();
  await first.completion;
  await tick();
  assert.match(f.started[1].cmd, /resume.*peer-session/);
  f.started[1].close();
  await tick();
  const retry = peer();
  await tick();
  assert.match(f.started[2].cmd, /resume.*peer-session/);
  f.started[2].stderr.emit('data', Buffer.from('session not found'));
  f.started[2].close(1);
  await tick();
  assert.equal(f.live.size, 1);
  assert.doesNotMatch(f.started[3].cmd, /resume/);
  f.started[3].close(1);
  assert.ok((await retry.completion).error);
  assert.equal(f.started.length, 4);
  assert.deepEqual(capacitySnapshot(f.db), []);
});

test('resuming a peer never replays a command after ambiguous transport loss', async t => {
  const f = fixture(t);
  const conversationId = f.chats[0].id;
  f.db.setDelegationSession(conversationId, f.node.id, 'codex', 'saved', '', '~');
  const peer = startPeerDelegation({
    store:f.db, pools:f.pools, conversationId, parentMessageId:'', fromNodeId:'__user__',
    fromAgent:'codex', targetNode:f.node, targetAgent:'codex', prompt:'task',
  });
  await tick();
  f.started[0].client.emit('close');
  await tick();
  assert.equal(f.started.length, 1);
  assert.match((await peer.completion).error, /disconnected/);
  assert.equal(f.db.getDelegationSession(conversationId, f.node.id, 'codex').remoteSessionId, 'saved');
});
