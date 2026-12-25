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
const { useAppStore: store, compactHistory } = await vite.ssrLoadModule('/src/store.ts');
const { conversationMarkdown } = await vite.ssrLoadModule('/src/lib/conversation-markdown.ts');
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

function longHistory() {
  const records = Array.from({ length: 1200 }, (_, index) => ({
    ...message(String(index)), role: index % 2 ? 'assistant' : 'user', content: 'row-' + index, agent: 'codex',
  }));
  api.getChatMessages = async (_, { limit, before }) => {
    const end = before ? Number(before) : records.length;
    const start = Math.max(0, end - limit);
    return { messages: records.slice(start, end), hasMore: start > 0, nextBefore: start ? String(start) : null };
  };
  return records;
}

test('active history evicts distant pages, retains editors and live tail, and reloads evicted turns', async () => {
  const records = longHistory();
  state().setMessagesLocal('a', records);
  compactHistory('a', new Set(['2']));
  assert.equal(state().messagesByChat.a.length, 480);
  assert.equal(state().messagesByChat.a[2].id, '2');
  assert.equal(state().messagePagesByChat.a.earlierPages[1].turns[0].label, 'row-120');
  state().upsertMessageLocal({ ...message('live'), status: 'streaming' });
  for (const cursor of [240, 600, 840, 360, 240]) {
    assert.equal(await state().loadOlderMessages('a', String(cursor)), true);
    compactHistory('a', new Set(['2']));
    const current = state().messagesByChat.a;
    assert.equal(current.length, 481);
    assert.equal(current.at(-1).id, 'live');
    assert.equal(current[2].id, '2');
    assert.ok(current.includes(records[cursor - 120]));
    assert.deepEqual(current.slice(-121, -1), records.slice(-120));
    assert.deepEqual(current.slice(0, -1), records.filter(record => current.includes(record)));
  }
});

test('Markdown reads every page in order without repopulating the cache or accepting missing history', async () => {
  const records = longHistory();
  const cached = state().messagesByChat.a;
  const markdown = await conversationMarkdown({ ...chat, title: 'Chat', agent: 'codex', cwd: '/' }, 'Device');
  assert.deepEqual(markdown.match(/row-\d+/g), records.map(record => record.content));
  assert.equal(state().messagesByChat.a, cached);
  const getPage = api.getChatMessages;
  api.getChatMessages = (id, opts) => opts.before ? snapshot([], false) : getPage(id, opts);
  await assert.rejects(conversationMarkdown(chat, 'Device'), /对话已变化/);
});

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

async function indexedChat() {
  const earlierPages = ['a', 'b', 'c'].map((firstId, i) => ({
    before: 'bcd'[i], firstId, turns: [{ id: firstId, label: firstId }],
  }));
  api.getChatMessages = async (_, opts) => {
    assert.equal(opts.index, true);
    return { ...snapshot(['d', 'e']), earlierPages };
  };
  await state().setActiveChatId(chat.id);
}

test('jump fetches one indexed page, then fills gaps without losing the live tail', async () => {
  await indexedChat();
  const requests = [];
  api.getChatMessages = async (_, { before }) => {
    requests.push(before);
    return snapshot([{ b: 'a', c: 'b', d: 'c' }[before]], before !== 'b');
  };
  const loading = state().loadOlderMessages('a', 'b');
  state().upsertMessageLocal({ ...message('live'), status: 'streaming' });
  assert.equal(await loading, true);
  assert.deepEqual(requests, ['b']);
  assert.deepEqual(state().messagesByChat.a.map(m => m.id), ['a', 'd', 'e', 'live']);
  assert.equal(state().messagePagesByChat.a.hasMore, true);
  assert.equal(await state().loadOlderMessages('a', 'b'), false);
  await state().loadOlderMessages('a');
  await state().loadOlderMessages('a');
  assert.deepEqual(requests, ['b', 'd', 'c']);
  assert.deepEqual(state().messagesByChat.a.map(m => m.id), ['a', 'b', 'c', 'd', 'e', 'live']);
  assert.equal(state().messagePagesByChat.a.hasMore, false);
});

test('only the latest indexed request commits, including after rollback or selection changes', async () => {
  await indexedChat();
  const pending = Promise.withResolvers();
  api.getChatMessages = () => pending.promise;
  const old = state().loadOlderMessages('a', 'b');
  api.getChatMessages = async () => snapshot(['b']);
  assert.equal(await state().loadOlderMessages('a', 'c'), true);
  pending.resolve(snapshot(['a'], false));
  assert.equal(await old, false);
  assert.deepEqual(state().messagesByChat.a.map(m => m.id), ['b', 'd', 'e']);
  const late = state().loadOlderMessages('a', 'd');
  state().setMessagesLocal('a', [message('a')]);
  assert.equal(await late, false);
  assert.equal(state().messagePagesByChat.a.earlierPages, undefined);
  await indexedChat();
  api.getChatMessages = async () => snapshot(['a']);
  const switched = state().loadOlderMessages('a', 'b');
  await state().setActiveChatId('other');
  assert.equal(await switched, false);
  assert.equal(state().messagePagesByChat.a.earlierPages, undefined);
});

test('a stale indexed cursor leaves its gap available for retry', async () => {
  await indexedChat();
  const messages = state().messagesByChat.a;
  const directory = state().messagePagesByChat.a.earlierPages;
  api.getChatMessages = async () => snapshot(['wrong-page']);
  assert.equal(await state().loadOlderMessages('a', 'b'), false);
  assert.equal(state().messagesByChat.a, messages);
  assert.equal(state().messagePagesByChat.a.earlierPages, directory);
  assert.equal(state().messagePagesByChat.a.loading, false);
  api.getChatMessages = async () => snapshot(['a'], false);
  assert.equal(await state().loadOlderMessages('a', 'b'), true);
  assert.deepEqual(state().messagesByChat.a.map(m => m.id), ['a', 'd', 'e']);
});
