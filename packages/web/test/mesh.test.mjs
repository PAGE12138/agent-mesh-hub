import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

const vite = await createServer({
  root: fileURLToPath(new URL('../', import.meta.url)),
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
});
after(() => vite.close());
const { editMeshDraft, emptyFilters, filterMesh, meshFocus, meshRoutes, meshTargets } =
  await vite.ssrLoadModule('/src/lib/mesh.ts');

const nodes = [{ id: 'a', name: 'Studio' }, { id: 'b', name: 'Edge' }, { id: 'c', name: 'Lab' }];
const names = new Map(nodes.map(n => [n.id, n.name]));

test('child list groups thread updates by parent, preserves results and flags stale live snapshots', async () => {
  const { collectCodexChildren, CodexChildList } = await vite.ssrLoadModule('/src/components/CodexChildList.tsx');
  const turn = (parentThreadId, status, extra = {}, streaming = false) => ({
    nodeId: 'node', agent: 'codex', role: 'assistant', status: streaming ? 'streaming' : 'done',
    steps: [{ ts: 1234, codexChild: { threadId: 'child', parentThreadId, status, ...extra } }],
  });
  const rows = collectCodexChildren([
    turn('parent', 'completed', { prompt: 'review', result: '<test> passed' }),
    turn('parent', 'closed'), turn('other', 'running'), turn('live', 'pending', {}, true),
  ]);
  assert.deepEqual(rows.map(row => row.status), ['completed', 'unknown', 'pending']);
  const html = renderToStaticMarkup(createElement(CodexChildList, { chatId: 'chat', rows, codexNodeId: 'node', onOpen() {}, onOlder() {}, onPrepare() {} }));
  assert.equal(new Set(rows.map(row => row.key)).size, 3);
  assert.equal(html.match(/>继续对话<\/button>/g)?.length, 3);
  assert.equal(html.match(/disabled=""/g)?.length, 1);
  assert.equal(html.match(/<details/g)?.length, 3);
  for (const label of ['review', '&lt;test&gt; passed', '未确认', '并行任务', '加载更早记录']) assert.ok(html.includes(label));
});
test('archived child summaries keep their order across page jumps and merge with live reports only once', async () => {
  const { collectCodexChildren } = await vite.ssrLoadModule('/src/components/CodexChildList.tsx');
  const base = { nodeId: 'node', parentThreadId: 'parent', threadId: 'child', ts: 20 };
  const index = [
    { ...base, messageId: 'first', status: 'unknown', prompt: 'original' },
    { ...base, messageId: 'first', threadId: 'other', status: 'completed' },
    { ...base, messageId: 'second', status: 'completed' },
  ];
  const first = { id: 'first', agent: 'codex', nodeId: 'node', status: 'done', role: 'assistant', steps: [
    { ts: 20, codexChild: { ...base, status: 'running', prompt: 'original task' } },
    { ts: 20, codexChild: { ...base, threadId: 'other', status: 'completed', result: 'separate reply' } },
  ] };
  const second = { ...first, id: 'second', steps: [{ ts: 21, codexChild: { ...base, status: 'completed', result: 'reply' } }] };
  const tail = { ...first, id: 'tail', steps: [{ ts: 22, codexChild: { ...base, status: 'closed' } }] };
  for (const messages of [[], [first], [second], [first, second]]) {
    const rows = collectCodexChildren([...messages, tail], index);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].status, 'completed');
    assert.equal(rows[0].archived, messages.length < 2);
    assert.equal(rows[0].prompt, messages.includes(first) ? 'original task' : 'original');
    assert.equal(rows[0].result, messages.includes(second) ? 'reply' : undefined);
    assert.equal(rows[1].result, messages.includes(first) ? 'separate reply' : undefined);
  }
});

const record = (id, attrs = {}) => ({
  id, conversationId: 'one', fromNodeId: 'a', fromAgent: 'codex', toNodeId: 'b', toAgent: 'claude',
  prompt: 'review', resultText: 'ok', cwd: '/project', steps: [], status: 'done', startedAt: 1000,
  finishedAt: 2000, durationMs: 1000, ...attrs,
});

test('mesh search and status counts distinguish stale waits, cancellations and partial failures', () => {
  const rows = [
    record('done', { resultText: '检查 Passed' }), record('wait', { status: 'running' }),
    record('live', { status: 'running' }), record('other', { toNodeId: 'c' }),
    record('stop', { status: 'error', error: '已手动停止该跨机任务' }),
    record('failed', { status: 'error', error: 'Timeout waiting for input' }),
  ];
  const waiting = { done: {}, wait: {}, failed: {} };
  const filter = options => filterMesh(rows, names, waiting, { ...emptyFilters, ...options });
  assert.deepEqual(filter({ nodeId: 'b' }).counts, { all: 5, running: 1, queued: 1, stopped: 1, error: 1, done: 1 });
  const ids = options => filter(options).results.map(d => d.id);
  assert.deepEqual(ids({ query: ' EDGE ', status: 'queued' }), ['wait']);
  assert.deepEqual(ids({ query: 'passed' }), ['done']);
  assert.deepEqual(ids({ query: 'timeout', nodeId: 'a' }), ['failed']);
  assert.deepEqual(ids({ query: 'timeout', nodeId: 'c' }), []);
  assert.deepEqual(ids({ query: 'review', status: 'running' }), ['live']);
  assert.deepEqual(ids({ query: 'Claude', status: 'stopped' }), ['stop']);
});

test('mesh topology groups directed routes, counting active and queued work separately', () => {
  const rows = [record('done'), record('live', { status: 'running' }), record('wait', { status: 'running' }),
    record('reverse', { fromNodeId: 'b', toNodeId: 'a' }), record('nested', { fromNodeId: 'b', toNodeId: 'c' })];
  const routes = meshRoutes(rows, { wait: {} });
  assert.deepEqual(routes.get('a').get('b'), { total: 3, running: 1, queued: 1 });
  assert.equal(routes.get('b').get('a').total, 1);
  assert.equal(routes.get('b').get('c').total, 1);
  assert.equal(routes.get('a').has('c'), false);
});

test('card opens live commands before completed agents, and failures before successes', () => {
  const done = record('done');
  const stopped = record('stop', { status: 'error', error: '已手动停止运行' });
  const failed = record('failed', { status: 'error', error: 'timeout' });
  const command = record('ssh', { prompt: '[SSH] status', status: 'running' });
  assert.equal(meshFocus([done, stopped, failed, command]), command);
  assert.equal(meshFocus([done, stopped, failed]), failed);
  assert.equal(meshFocus([command, record('live', { status: 'running' })]).id, 'live');
});

test('peer choices retain agents sharing one node and exclude command-only nodes, the user and primary', () => {
  const rows = [
    record('first'), record('again', { fromNodeId: '__user__', toAgent: 'codex' }),
    record('ssh', { prompt: '[SSH] status', toNodeId: 'c' }), record('removed', { toNodeId: 'removed' }),
  ];
  assert.deepEqual(meshTargets(rows, nodes, 'a:codex').map(t => t.key), ['b:codex', 'b:claude']);
  assert.deepEqual(meshTargets([rows[2]], nodes, 'a:codex').map(t => t.key), ['c:claude']);
  const available = [{ ...nodes[0], agents: ['codex'] }, { ...nodes[1], agents: ['claude', 'codex'] },
    { ...nodes[2], agents: ['codex'], isolated: true }];
  assert.deepEqual(meshTargets([], available, 'a:codex', true).map(target => target.key), ['b:claude', 'b:codex']);
});

test('manual children have distinct drafts, model choices, retry identities and list entries', async t => {
  const { manualChildren, meshAttempt } = await vite.ssrLoadModule('/src/lib/mesh.ts');
  const { readMeshDraft, saveMeshDraft } = await vite.ssrLoadModule('/src/lib/mesh-drafts.ts');
  const storage = new Map();
  globalThis.sessionStorage = { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) };
  t.after(() => { delete globalThis.sessionStorage; });
  const key = 'child:left';
  const settings = { model: 'custom', reasoningEffort: 'high' };
  let state = {};
  const act = action => { state = editMeshDraft(state, { chatId: 'one', key, ...action }); };
  act({ kind: 'settings', settings });
  act({ kind: 'childNotify', enabled: true });
  act({ kind: 'edit', key: 'child:right', text: 'separate draft' });
  const attempt = meshAttempt('check', true, undefined, settings);
  act({ kind: 'send', attempt });
  act({ kind: 'settings', settings: { model: 'new', reasoningEffort: 'low' } });
  saveMeshDraft('one', state.one);
  const restored = readMeshDraft('one');
  assert.deepEqual(restored.peers[key].pending, attempt);
  assert.equal(restored.peers[key].settings.model, 'new');
  assert.equal(restored.peers[key].notify, true);
  assert.equal(restored.notify, undefined);
  assert.equal(meshAttempt('check', true, attempt, settings), attempt);
  for (const change of [{ model: '' }, { reasoningEffort: 'medium' }]) {
    assert.notEqual(meshAttempt('check', true, attempt, { ...settings, ...change }).requestId, attempt.requestId);
  }
  act({ kind: 'finish', text: '' });
  assert.equal(state.one.peers[key].settings.model, 'new');
  const rows = [record('first', { childId: 'left' }), record('next', { childId: 'left', prompt: 'follow-up' }),
    record('peer', { toNodeId: 'c', model: 'remote', reasoningEffort: 'max' })];
  const manual = manualChildren(rows, state.one);
  assert.deepEqual(manual.map(item => [item.id, item.title, item.count]), [['right', 'separate draft', 0], ['left', 'review', 2]]);
  const targets = meshTargets(rows, nodes, 'a:codex');
  assert.deepEqual(targets.map(target => [target.key, target.model, target.reasoningEffort]), [['c:claude', 'remote', 'max']]);
});

test('a late send result only updates its originating conversation and peer, preserving new typing', () => {
  const key = 'b:codex';
  const other = 'b:claude';
  let state = {};
  const act = action => { state = editMeshDraft(state, { chatId: 'one', key, ...action }); };
  act({ kind: 'select' });
  act({ kind: 'notify', enabled: false });
  act({ kind: 'edit', text: 'first' });
  act({ kind: 'send' });
  assert.equal(state.one.peers[key].sending, true);
  act({ kind: 'edit', text: 'second' });
  act({ kind: 'select', key: other });
  act({ kind: 'edit', key: other, text: 'other agent' });
  act({ kind: 'edit', chatId: 'two', text: 'other chat' });
  act({ kind: 'finish', text: 'first' });
  assert.equal(state.one.target, other);
  assert.equal(state.one.notify, false);
  assert.equal(state.two.notify, undefined);
  assert.equal(state.two.peers[key].text, 'other chat');
  assert.equal(state.one.peers[other].text, 'other agent');
  assert.deepEqual(state.one.peers[key], { sending: false, text: 'first\nsecond' });
  act({ kind: 'send' });
  act({ kind: 'edit', text: 'third' });
  act({ kind: 'finish', text: '' });
  assert.deepEqual(state.one.peers[key], { sending: false, text: 'third' });
});

test('opening the mesh mounts only nearby replies and honors an explicit command jump just once', async () => {
  const { useAppStore } = await vite.ssrLoadModule('/src/store.ts');
  const { MeshDrawer } = await vite.ssrLoadModule('/src/components/MeshDrawer.tsx');
  const state = useAppStore.getState;
  const delegations = Array.from({ length: 120 }, (_, i) => record('agent' + i, { startedAt: i, resultText: 'Reply ' + i }));
  delegations.push(record('command', { prompt: '[SSH] example', resultText: 'command result' }));
  useAppStore.setState({ activeChatId: 'one', conversations: [{ id: 'one', nodeId: 'a', agent: 'codex' }], nodes, delegations });
  // Zustand uses the initial snapshot when rendering on the server.
  const render = () => {
    const initial = useAppStore.getInitialState();
    const saved = { ...initial };
    Object.assign(initial, state());
    try { return renderToStaticMarkup(createElement(MeshDrawer)); }
    finally { Object.assign(initial, saved); }
  };
  state().openDelegationDrawer('command');
  assert.match(render(), /command result/);
  state().setMeshDrawerOpen(false);
  assert.equal(state().selectedDelegationId, null);
  state().setMeshDrawerOpen(true);
  const html = render();
  assert.match(html, /Reply 119/);
  assert.doesNotMatch(html, /command result|Reply 0</);
  assert.ok((html.match(/data-row=/g) || []).length < 10);
  state().openDelegationDrawer('agent2');
  assert.match(render(), /data-row="agent2"/);
});

test('peer retry retains the original request only for an unchanged failed send to that peer', async () => {
  const { meshAttempt } = await vite.ssrLoadModule('/src/lib/mesh.ts');
  const key = 'b:codex';
  let state = {};
  const act = action => { state = editMeshDraft(state, { chatId: 'one', key, ...action }); };
  const attempt = (chat = 'one', target = key, text = 'check', notify = true) =>
    meshAttempt(text, notify, state[chat]?.peers[target]?.retry);
  act({ kind: 'edit', text: 'check' });
  const first = attempt();
  act({ kind: 'send' });
  act({ kind: 'select', key: 'b:claude' });
  act({ kind: 'finish', text: 'check', retry: first });
  assert.notEqual(attempt('two').requestId, first.requestId);
  assert.notEqual(attempt('one', 'b:claude').requestId, first.requestId);
  act({ kind: 'select' });
  assert.deepEqual(attempt(), first);
  assert.notEqual(attempt('one', key, 'changed').requestId, first.requestId);
  assert.notEqual(attempt('one', key, 'check', false).requestId, first.requestId);
  act({ kind: 'send' });
  act({ kind: 'edit', text: 'check' });
  act({ kind: 'finish', text: '' });
  assert.notEqual(attempt().requestId, first.requestId);
});

test('mesh pages preserve directory ties, count unloaded hits and prefer live state over stale HTTP', async () => {
  const { meshPageView } = await vite.ssrLoadModule('/src/lib/use-mesh-history.ts');
  const rows = [record('old', { status: 'error' }), record('active', { status: 'running' }),
    record('miss'), record('ended'), record('recent', { resultText: 'KEY' })];
  const directory = rows.map(({ resultText, steps, cwd, ...summary }) => summary);
  const records = new Map([['recent', rows[4]], ['active', rows[1]], ['ended', { ...rows[3], status: 'running' }]]);
  const live = [{ ...rows[3], resultText: 'key completed' }, { ...rows[1], resultText: 'new KEY' }];
  const view = meshPageView(directory, records, live, names, { active: {} },
    { ...emptyFilters, query: 'key' }, new Set(['old', 'recent']));
  assert.deepEqual(view.counts, { all: 4, queued: 1, running: 0, stopped: 0, error: 1, done: 2 });
  assert.deepEqual(view.results, [live[1], live[0], rows[4]]);
  assert.deepEqual(meshPageView(directory, records, [], names, {}, emptyFilters).results, [rows[1], rows[4]]);
});

test('an uncertain peer send stays separate from newer typing through retries and dismissal', async () => {
  const { meshAttempt } = await vite.ssrLoadModule('/src/lib/mesh.ts');
  const key = 'b:codex';
  let state = {};
  const act = action => { state = editMeshDraft(state, { chatId: 'one', key, ...action }); };
  const peer = () => state.one.peers[key];
  const first = meshAttempt('first', true);
  const fail = () => act({ kind: 'finish', text: first.prompt, retry: first });
  act({ kind: 'edit', text: 'first' });
  act({ kind: 'send' });
  act({ kind: 'edit', text: 'second' });
  fail();
  assert.equal(peer().text, 'second');
  assert.equal(peer().pending, first);
  const { MeshComposer } = await vite.ssrLoadModule('/src/components/MeshComposer.tsx');
  const target = { key, nodeId: 'b', nodeName: 'Edge', agent: 'codex' };
  const render = () => renderToStaticMarkup(createElement(MeshComposer, {
    chatId: 'one', targets: [target], target, busy: false, draft: state.one,
    edit: act, input: { current: null }, onSend() {},
  }));
  assert.match(render(), /重试原追问/);
  assert.match(render(), /<textarea[^>]*>second<\/textarea>/);
  assert.match(render(), /aria-label="发送给远端 Agent"[^>]* disabled=/);
  act({ kind: 'edit', text: '' });
  assert.equal(peer().pending, first);
  act({ kind: 'edit', text: 'second' });
  act({ kind: 'notify', enabled: false });
  act({ kind: 'send' });
  assert.equal(peer().text, 'second');
  fail();
  assert.equal(peer().pending, first);
  const failed = state;
  act({ kind: 'send' });
  act({ kind: 'edit', text: 'second revised' });
  act({ kind: 'finish', text: '' });
  assert.deepEqual(peer(), { sending: false, text: 'second revised' });
  state = failed;
  act({ kind: 'dismiss' });
  assert.deepEqual(peer(), { sending: false, text: 'second' });
  assert.doesNotMatch(render(), /重试原追问|aria-label="发送给远端 Agent"[^>]* disabled=/);
});

test('reloading a sending peer restores a manual retry with its ID and keeps newer drafts separate', async t => {
  const { meshAttempt } = await vite.ssrLoadModule('/src/lib/mesh.ts');
  const { readMeshDraft, saveMeshDraft } = await vite.ssrLoadModule('/src/lib/mesh-drafts.ts');
  const { useAppStore } = await vite.ssrLoadModule('/src/store.ts');
  const storage = new Map();
  globalThis.sessionStorage = {
    getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key),
  };
  t.after(() => { delete globalThis.sessionStorage; });
  const key = 'b:codex';
  const attempt = meshAttempt('first', false);
  let state = {};
  const act = action => { state = editMeshDraft(state, { chatId: 'one', key, ...action }); };
  act({ kind: 'select' });
  act({ kind: 'notify', enabled: false });
  act({ kind: 'edit', text: 'first' });
  act({ kind: 'send', attempt });
  act({ kind: 'edit', text: 'second' });
  act({ kind: 'edit', key: 'b:claude', text: 'another agent' });
  saveMeshDraft('one', state.one);
  saveMeshDraft('two', { peers: { [key]: { text: 'other chat', sending: false } } });
  const restored = readMeshDraft('one');
  assert.equal(restored.target, key);
  assert.equal(restored.notify, false);
  assert.deepEqual(restored.peers[key], { text: 'second', pending: attempt, sending: false });
  assert.equal(restored.peers['b:claude'].text, 'another agent');
  assert.equal(readMeshDraft('two').peers[key].text, 'other chat');
  state = { one: restored };
  act({ kind: 'send', attempt });
  act({ kind: 'finish', text: '' });
  saveMeshDraft('one', state.one);
  assert.deepEqual(readMeshDraft('one').peers[key], { text: 'second', sending: false });
  useAppStore.setState({ activeChatId: null, meshDraftsByChat: state });
  useAppStore.getState().removeConversationLocal('one');
  assert.equal(useAppStore.getState().meshDraftsByChat.one, undefined);
  assert.equal(readMeshDraft('one'), undefined);
  assert.ok(readMeshDraft('two'));
  saveMeshDraft('two', { peers: {} });
  assert.equal(storage.size, 0);
  globalThis.sessionStorage.getItem = () => 'broken';
  assert.equal(readMeshDraft('one'), undefined);
  globalThis.sessionStorage.setItem = () => { throw new Error('quota'); };
  assert.doesNotThrow(() => saveMeshDraft('one', state.one));
});
