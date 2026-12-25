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
  getItem: key => data.get(key) ?? null,
  setItem: (key, value) => data.set(key, value),
};
globalThis.window = new EventTarget();
after(() => {
  delete globalThis.localStorage;
  delete globalThis.window;
});
const { useAppStore: store, syncQueues, watchQueues } = await vite.ssrLoadModule('/src/store.ts');
const item = id => ({ id, content: id, attachments: [] });
const state = store.getState;

test('edits re-read other tabs before storage events and late responses remove only the sent ID', () => {
  save(queue, { a: [item('one')], b: [item('other')] });
  state().enqueueMessage('a', item('two'));
  assert.deepEqual(read(queue).a, [item('one'), item('two')]);
  save(queue, { ...read(queue), a: [item('two'), item('three')] });
  state().removeQueuedMessage('a', 'one');
  assert.deepEqual(state().queuedByChat, { a: [item('two'), item('three')], b: [item('other')] });
  assert.deepEqual(read(queue), state().queuedByChat);
});

test('cross-tab pause and removal sync without changing drafts or reapplying stale event data', t => {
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
  assert.deepEqual(read(pause), { b: true });
  data.clear();
  assert.deepEqual(syncQueues().queuedByChat, {});
  assert.deepEqual(state().queuePausedByChat, {});
});

test('failed persistence keeps a queued message available in memory', t => {
  data.clear();
  syncQueues();
  t.mock.method(localStorage, 'setItem', () => { throw new Error('quota'); });
  state().enqueueMessage('a', item('keep'));
  assert.deepEqual(syncQueues().queuedByChat.a, [item('keep')]);
});
