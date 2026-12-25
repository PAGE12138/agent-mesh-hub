import assert from 'node:assert/strict';
import test, { after, beforeEach } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const vite = await createServer({
  root: fileURLToPath(new URL('../', import.meta.url)),
  configFile: false,
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, hmr: false, watch: null },
});
after(() => vite.close());
const { useAppStore: store } = await vite.ssrLoadModule('/src/store.ts');
const { api } = await vite.ssrLoadModule('/src/api.ts');
const chat = { id: 'a' };
const message = id => ({ id, createdAt: 1, conversationId: chat.id, role: 'assistant', status: 'done' });
const snapshot = (ids, hasMore = true) => ({
  messages: ids.map(message), hasMore, nextBefore: hasMore ? ids[0] : null, conversation: chat,
});
const state = store.getState;
beforeEach(async () => {
  store.setState(store.getInitialState(), true);
  api.getChatMessages = async () => snapshot(['c', 'd']);
  await state().setActiveChatId(chat.id);
});

function pendingPage() {
  const pending = Promise.withResolvers();
  api.getChatMessages = () => pending.promise;
  const done = state().loadOlderMessages(chat.id);
  return { ...pending, done };
}

test('four pages preserve SQLite tie order and streaming updates', async () => {
  const ids = Array.from({ length: 400 }, (_, i) => String(i));
  api.getChatMessages = async (_, { limit, before }) => {
    const end = before ? ids.indexOf(before) : ids.length;
    return snapshot(ids.slice(Math.max(0, end - limit), end), end > limit);
  };
  await state().setActiveChatId(chat.id);
  for (let i = 0; i < 3; i++) {
    const loading = state().loadOlderMessages(chat.id);
    state().upsertMessageLocal({ ...message('live'), status: 'streaming', content: String(i) });
    await loading;
  }
  assert.deepEqual(state().messagesByChat.a.map(m => m.id), [...ids, 'live']);
  assert.equal(state().messagesByChat.a.at(-1).content, '2');
  assert.equal(state().messagePagesByChat.a.hasMore, false);
});

test('rollback replaces the cursor and invalidates a pending page', async () => {
  const pending = pendingPage();
  state().setMessagesLocal(chat.id, [message('a')]);
  pending.resolve(snapshot(['a', 'b'], false));
  await pending.done;
  assert.deepEqual(state().messagesByChat.a, [message('a')]);
  assert.equal(state().messagePagesByChat.a.hasMore, false);
});

for (const fail of [false, true]) {
  test('reconnect supersedes late page ' + (fail ? 'failure' : 'success'), async () => {
    const pending = pendingPage();
    api.listChats = async () => ({ conversations: [chat] });
    for (const name of ['Nodes', 'Workspaces', 'Delegations', 'Approvals']) {
      api['list' + name] = async () => ({ [name.toLowerCase()]: [] });
    }
    api.getHubHealth = async () => ({});
    api.getChatMessages = async () => snapshot(['e', 'f']);
    await state().refreshAll();
    if (fail) pending.reject(new Error('offline'));
    else pending.resolve(snapshot(['a', 'b'], false));
    await pending.done;
    assert.deepEqual(state().messagesByChat.a, snapshot(['e', 'f']).messages);
    assert.equal(state().messagePagesByChat.a.nextBefore, 'e');
  });
}

test('switching bounds idle history without evicting drafts or running state', async () => {
  state().setMessagesLocal('a', Array.from({ length: 400 }, (_, i) => message(String(i))));
  store.setState({ draftsByChat: { a: { text: 'draft' } }, runningChatIds: { a: true } });
  await state().setActiveChatId('b');
  assert.equal(state().messagesByChat.a.length, 120);
  assert.equal(state().messagePagesByChat.a.nextBefore, '280');
  for (let i = 0; i < 9; i++) {
    state().upsertMessageLocal({ ...message('new'), conversationId: 'other' + i, createdAt: i + 2 });
  }
  assert.equal(Object.keys(state().messagesByChat).length, 7);
  assert.equal(state().messagesByChat.a, undefined);
  assert.equal(state().messagePagesByChat.a, undefined);
  assert.equal(state().draftsByChat.a.text, 'draft');
  assert.equal(state().runningChatIds.a, true);
});
