import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const vite = await createServer({
  root: fileURLToPath(new URL('../', import.meta.url)),
  configFile: false,
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, hmr: false, watch: null },
});
after(() => vite.close());

const data = new Map();
const queue = 'ovis_queued_by_chat';
const pause = 'ovis_queue_paused_by_chat';
const save = (key, value) => data.set(key, JSON.stringify(value));
const read = key => JSON.parse(data.get(key));
globalThis.localStorage = {
  get length() { return data.size; },
  key: index => [...data.keys()][index] ?? null,
  removeItem: key => data.delete(key),
  getItem: key => data.get(key) ?? null,
  setItem: (key, value) => data.set(key, value),
};
globalThis.window = new EventTarget();
after(() => {
  delete globalThis.localStorage;
  delete globalThis.window;
});
const { useAppStore: store, restoreQueuedDraft, syncQueues, watchQueues } = await vite.ssrLoadModule('/src/store.ts');
const item = id => ({ id, content: id, attachments: [], createdAt: ({ one: 1, two: 2, three: 3 })[id] ?? 4 });
const reload = async name => (await vite.ssrLoadModule('/src/store.ts?tab=' + name)).useAppStore.getState();
const state = store.getState;

test('edits re-read other tabs before storage events and late responses remove only the sent ID', async () => {
  data.clear();
  save(queue, { a: [item('one')], b: [item('other')] });
  state().enqueueMessage('a', item('two'));
  assert.deepEqual((await reload('merged')).queuedByChat.a, [item('one'), item('two')]);
  save(queue, { ...read(queue), a: [item('two'), item('three')] });
  state().removeQueuedMessage('a', 'one');
  assert.deepEqual(state().queuedByChat, { a: [item('two'), item('three')], b: [item('other')] });
  assert.deepEqual((await reload('sent')).queuedByChat, state().queuedByChat);
});

test('cross-tab pause and removal sync without changing drafts or reapplying stale event data', async t => {
  data.clear();
  const drafts = { a: { text: 'local', attachments: [], pastedBlocks: [] } };
  store.setState({ draftsByChat: drafts });
  t.after(watchQueues());
  save(queue, { a: [item('next')] });
  save(pause, { a: true });
  window.dispatchEvent(Object.assign(new Event('storage'), { key: queue, newValue: '{}' }));
  assert.deepEqual(state().queuedByChat, { a: [item('next')] });
  assert.equal(state().queuePausedByChat.a, true);
  assert.equal(state().draftsByChat, drafts);
  save(pause, { a: true, b: true });
  state().setQueuePaused('a', false);
  assert.deepEqual((await reload('resumed')).queuePausedByChat, { b: true });
  data.clear();
  assert.deepEqual(syncQueues().queuedByChat, {});
  assert.deepEqual(state().queuePausedByChat, {});
});

test('legacy withdrawal survives reload and new storage events re-read the actual key', async t => {
  data.clear();
  save(queue, { a: [item('one')], b: [item('two')] });
  t.after(watchQueues());
  state().removeQueuedMessage('a', 'one');
  const other = await reload('withdrawn');
  assert.deepEqual(other.queuedByChat, { b: [item('two')] });
  other.enqueueMessage('a', item('three'));
  const key = [...data.keys()].find(name => name.includes('three'));
  assert.ok(key);
  window.dispatchEvent(Object.assign(new Event('storage'), { key, newValue: null }));
  assert.deepEqual(state().queuedByChat.a, [item('three')]);
  other.setQueuePaused('b', true);
  window.dispatchEvent(Object.assign(new Event('storage'), { key: 'ovis_queue_pause:b' }));
  assert.equal(state().queuePausedByChat.b, true);
  state().removeQueuedMessage('b', 'two');
  assert.equal(data.has(queue), false);
  assert.deepEqual((await reload('cleaned')).queuedByChat, { a: [item('three')] });
});

for (const operation of ['append', 'withdraw', 'pause']) {
  test('concurrent queue edits survive an interleaved ' + operation, async t => {
    data.clear();
    syncQueues();
    const other = (await vite.ssrLoadModule('/src/store.ts?tab=' + operation)).useAppStore;
    if (operation === 'withdraw') state().enqueueMessage('a', item('old'));
    let pending = true;
    t.mock.method(localStorage, 'setItem', (key, value) => {
      if (pending) {
        pending = false;
        const tab = other.getState();
        if (operation === 'withdraw') tab.removeQueuedMessage('a', 'old');
        if (operation === 'append') tab.enqueueMessage('a', item('first'));
        if (operation === 'pause') tab.setQueuePaused('b', true);
      }
      data.set(key, value);
    });
    if (operation === 'pause') {
      state().setQueuePaused('a', true);
      assert.deepEqual(syncQueues().queuePausedByChat, { a: true, b: true });
    } else {
      state().enqueueMessage('a', item('second'));
      const expected = operation === 'append' ? ['first', 'second'] : ['second'];
      assert.deepEqual(syncQueues().queuedByChat.a.map(entry => entry.id), expected);
    }
  });
}

test('withdrawing a queued draft keeps all attachments or pauses without losing either message', async () => {
  data.clear();
  const files = Array.from({ length: 11 }, (_, i) => ({ id: String(i), url: '/api/uploads/' + i + '.bin' }));
  const draft = { text: 'draft', attachments: files.slice(0, 9), pastedBlocks: [{ text: 'A' }] };
  const queued = { ...item('one'), attachments: files.slice(9), pastedBlocks: [{ text: 'B' }] };
  state().setChatDraft('a', draft);
  state().enqueueMessage('a', queued);
  assert.equal(restoreQueuedDraft('a', queued.id), 'overflow');
  const paused = await reload('over-limit');
  assert.deepEqual(paused.draftsByChat.a, draft);
  assert.deepEqual(paused.queuedByChat.a, [queued]);
  assert.equal(paused.queuePausedByChat.a, true);

  state().setChatDraft('a', { attachments: files.slice(1, 9) });
  assert.equal(restoreQueuedDraft('a', queued.id), 'restored');
  assert.equal(restoreQueuedDraft('a', queued.id), 'missing');
  const restored = await reload('at-limit');
  assert.deepEqual(restored.draftsByChat.a, {
    text: 'draft\none', attachments: files.slice(1), pastedBlocks: [{ text: 'A' }, { text: 'B' }],
  });
  assert.equal(restored.queuedByChat.a, undefined);
});

test('failed persistence keeps a queued message available in memory', t => {
  data.clear();
  syncQueues();
  t.mock.method(localStorage, 'setItem', () => { throw new Error('quota'); });
  state().enqueueMessage('a', item('keep'));
  assert.deepEqual(syncQueues().queuedByChat.a, [item('keep')]);
});

test('device snapshots keep follow-up drafts independent and replace stale waits on reconnect', () => {
  const drafts = state().draftsByChat;
  const primary = { conversationId:'chat', messageId:'msg', reason:'capacity' };
  const peer = { ...primary, delegationId:'peer', reason:'session' };
  state().syncCapacity([{nodeId:'a', running:2, queued:[primary]}, {nodeId:'b', running:1, queued:[peer]}]);
  assert.equal(state().waitingChats.chat, primary);
  assert.equal(state().waitingPeers.peer, peer);
  state().syncCapacity({nodeId:'a', running:3, queued:[]});
  assert.deepEqual(state().waitingChats, {});
  assert.equal(state().waitingPeers.peer, peer);
  assert.equal(state().capacities.a.running, 3);
  state().syncCapacity([]);
  assert.deepEqual(state().capacities, {});
  assert.deepEqual(state().waitingPeers, {});
  assert.equal(state().draftsByChat, drafts);
});
