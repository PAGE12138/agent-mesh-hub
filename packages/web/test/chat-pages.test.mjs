import assert from 'node:assert/strict';
import test, { after, beforeEach } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const vite = await createServer({
  root: fileURLToPath(new URL('../', import.meta.url)),
  configFile: false,
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
});
after(() => vite.close());
const { useAppStore: store, compactHistory } = await vite.ssrLoadModule('/src/store.ts');
const { conversationMarkdown } = await vite.ssrLoadModule('/src/lib/conversation-markdown.ts');
const { api } = await vite.ssrLoadModule('/src/api.ts');
const { createChatEventBuffer } = await vite.ssrLoadModule('/src/lib/chat-events.ts');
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

test('evicting and reloading older pages preserves a compact child index without duplicating it', async () => {
  const records = longHistory();
  const child = { threadId: 'child', parentThreadId: 'parent', status: 'completed', prompt: 'review', result: 'report' };
  Object.assign(records[121], { nodeId: 'test', steps: [{ ts: 123, codexChild: child }] });
  state().setMessagesLocal('a', records);
  compactHistory('a', new Set(['2']));
  assert.ok(!state().messagesByChat.a.includes(records[121]));
  const index = state().messagePagesByChat.a.nativeChildIndex;
  assert.equal(index.length, 1);
  assert.equal(index[0].messageId, '121');
  assert.equal(index[0].prompt, 'review');
  assert.equal(index[0].result, undefined);
  for (const cursor of [240, 600, 840]) {
    assert.equal(await state().loadOlderMessages('a', String(cursor)), true);
    compactHistory('a', new Set(['2']));
    assert.deepEqual(state().messagePagesByChat.a.nativeChildIndex, index);
  }
  state().setMessagesLocal('a', records.slice(0, 40));
  assert.equal(state().messagePagesByChat.a.nativeChildIndex, undefined);
});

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

test('ten background chats publish one consistent update without changing the open history', t => {
  const events = createChatEventBuffer();
  t.after(events.reset);
  const current = { id: 'a', updatedAt: 1 };
  const pinned = { id: 'pin', updatedAt: 1, pinned: true };
  store.setState({ conversations: [pinned, current], delegations: [{ id: 'active', conversationId: 'a' }] });
  const before = state();
  const updates = [];
  t.after(store.subscribe(s => updates.push(s)));
  for (let i = 0; i < 10; i++) {
    const conversationId = 'chat-' + i;
    const id = 'reply-' + i;
    const queued = [{ conversationId, messageId: id, reason: 'capacity' }];
    events.capacity({ nodeId: 'node-' + i, running: 1, queued: [] });
    events.capacity({ nodeId: 'node-' + i, running: 1, queued });
    events.conversation({ id: conversationId, updatedAt: i + 2 });
    events.conversation({ id: conversationId, updatedAt: i + 2, title: 'new' });
    for (let n = 0; n < 5; n++) {
      events.message({ ...message(id), conversationId, status: 'streaming', content: String(n) });
      events.delegation({ id: 'peer-' + i, conversationId, status: 'running', resultText: String(n) });
    }
  }
  assert.equal(updates.length, 0);
  events.flush();
  assert.equal(updates.length, 1);
  const [s] = updates;
  assert.equal(Object.keys(s.waitingChats).length, 10);
  assert.equal(Object.values(s.runningChatIds).filter(Boolean).length, 10);
  assert.equal(Object.keys(s.messagesByChat).length, 7);
  assert.equal(s.messagesByChat.a, before.messagesByChat.a);
  assert.equal(s.conversations.at(-1), current);
  assert.equal(s.conversations[0], pinned);
  assert.equal(s.conversations[1].id, 'chat-9');
  assert.equal(s.conversations[1].title, 'new');
  assert.equal(s.delegations[0].id, 'peer-9');
  assert.equal(s.delegations.at(-1), before.delegations[0]);
  assert.equal(s.delegations.filter(d => d.resultText === '4').length, 10);
  assert.equal(s.messagesByChat['chat-0'].at(-1).content, '4');
});

test('foreground and queued chats become busy immediately and never replay a buffered chunk after completion', t => {
  const events = createChatEventBuffer();
  t.after(events.reset);
  store.setState({ queuedByChat: { other: [{ id: 'next' }] } });
  for (const conversationId of ['a', 'other']) {
    const start = { ...message('reply-' + conversationId), conversationId, status: 'streaming' };
    const user = { ...message('user-' + conversationId), conversationId, role: 'user' };
    events.message(user);
    events.message(start);
    assert.equal(state().runningChatIds[conversationId], true);
    assert.deepEqual(state().messagesByChat[conversationId].slice(-2), [user, start]);
    events.message({ ...start, content: 'partial' });
    events.message({ ...start, status: 'done', content: 'complete' });
    assert.equal(state().runningChatIds[conversationId], false);
    events.flush();
    assert.equal(state().messagesByChat[conversationId].at(-1).content, 'complete');
  }
  assert.deepEqual(state().unreadChatIds, { other: true });
});

test('a short background reply keeps its unread transition and terminal peer state', t => {
  const events = createChatEventBuffer();
  t.after(events.reset);
  const start = { ...message('reply'), conversationId: 'b', status: 'streaming' };
  const peer = { id: 'peer', conversationId: 'b', status: 'running' };
  events.message(start);
  events.message({ ...start, status: 'done' });
  events.message({ ...start, status: 'error', error: 'exit' });
  events.message(start);
  events.delegation(peer);
  events.delegation({ ...peer, status: 'done' });
  events.delegation(peer);
  events.flush();
  assert.equal(state().messagesByChat.b[0].error, 'exit');
  assert.equal(state().runningChatIds.b, false);
  assert.equal(state().unreadChatIds.b, true);
  events.delegation(peer);
  events.flush();
  assert.equal(state().delegations[0].status, 'done');
});

test('reconnect discards pending frames and repetitive capacity reports retain unchanged waiters', t => {
  const events = createChatEventBuffer();
  t.after(events.reset);
  const task = { conversationId: 'a', messageId: 'a-1', reason: 'capacity' };
  const frame = { nodeId: 'node', running: 2, queued: [task] };
  state().syncCapacity([frame]);
  const before = state();
  events.capacity({ ...frame, running: 1, queued: [{ ...task }] });
  events.flush();
  assert.equal(state().capacities.node.running, 1);
  assert.equal(state().waitingChats, before.waitingChats);
  events.capacity({ ...frame, queued: [{ ...task, reason: 'session' }] });
  events.flush();
  assert.equal(state().waitingChats.a.reason, 'session');
  events.capacity(frame);
  events.message({ ...message('stale'), conversationId: 'b' });
  events.delegation({ id: 'stale', status: 'running' });
  events.conversation({ id: 'b', updatedAt: 2 });
  events.reset();
  state().syncCapacity([]);
  const snapshot = state();
  events.flush();
  assert.equal(state(), snapshot);
  assert.deepEqual(state().waitingChats, {});
});

test('buffered background metadata cannot undo a local delete or newer edit', t => {
  const events = createChatEventBuffer();
  t.after(events.reset);
  const b = { id: 'b', updatedAt: 1 };
  const c = { id: 'c', updatedAt: 1 };
  store.setState({ conversations: [b, c] });
  events.conversation({ ...b, updatedAt: 2 });
  events.conversation({ ...c, updatedAt: 2 });
  state().removeConversationLocal('b');
  state().upsertConversationLocal({ ...c, updatedAt: 3, title: 'edited' });
  events.flush();
  assert.deepEqual(state().conversations, [{ ...c, updatedAt: 3, title: 'edited' }]);
});

test('a late send response fills missing messages once without overwriting a newer stream', t => {
  const userMessage = { ...message('user'), role: 'user' };
  const assistantMessage = { ...message('assistant'), status: 'streaming', content: '' };
  let count = 0;
  t.after(store.subscribe(() => count++));
  state().acceptSentTurn({ userMessage, assistantMessage });
  assert.equal(count, 1);
  assert.deepEqual(state().messagesByChat.a.slice(-2), [userMessage, assistantMessage]);
  state().upsertMessageLocal({ ...assistantMessage, content: 'newer' });
  state().acceptSentTurn({ userMessage, assistantMessage });
  assert.equal(state().messagesByChat.a.at(-1).content, 'newer');
  assert.equal(count, 2);
  state().acceptSentTurn({ userMessage, assistantMessage: { ...assistantMessage, content: 'finished', status: 'done' } });
  assert.equal(state().runningChatIds.a, false);
  assert.equal(state().messagesByChat.a.at(-1).content, 'finished');
});

test('reconnect retains fresh peer results and new chats received during the snapshot', async t => {
  const events = createChatEventBuffer();
  t.after(events.reset);
  const peer = { id: 'peer', conversationId: 'a', status: 'running' };
  const existing = { id: 'a', updatedAt: 1 };
  store.setState({ delegations: [peer], conversations: [existing] });
  const pending = Promise.withResolvers();
  api.listChats = async () => ({ conversations: [existing] });
  api.listDelegations = async () => ({ delegations: [peer] });
  for (const name of ['Nodes', 'Workspaces', 'Approvals']) {
    api['list' + name] = async () => ({ [name.toLowerCase()]: [] });
  }
  api.getHubHealth = async () => null;
  api.getChatMessages = () => pending.promise;
  const refresh = state().refreshAll();
  events.conversation({ id: 'new', updatedAt: 2 });
  events.delegation({ ...peer, status: 'done' });
  events.delegation({ id: 'next', conversationId: 'new', status: 'running' });
  events.flush();
  pending.resolve(snapshot(['c', 'd']));
  await refresh;
  assert.deepEqual(state().delegations.map(d => [d.id, d.status]), [['next', 'running'], ['peer', 'done']]);
  assert.deepEqual(state().conversations.map(c => c.id), ['new', 'a']);
});

test('global churn cannot evict active peers, their cancellations or the current chat directory', t => {
  const events = createChatEventBuffer();
  t.after(events.reset);
  const peer = { id: 'old', prompt: 'task', conversationId: 'a', status: 'running', startedAt: 1 };
  const remote = { ...peer, id: 'remote', conversationId: 'b' };
  store.setState({ delegations: [remote, peer], delegationIndex: [peer] });
  const churn = prefix => {
    for (let i = 0; i < 301; i++) events.delegation({ ...remote, id: prefix + i, status: 'done' });
    events.flush();
  };
  const index = state().delegationIndex;
  churn('first');
  assert.equal(state().delegations.length, 302);
  assert.ok(state().delegations.includes(remote));
  assert.ok(state().delegations.includes(peer));
  assert.equal(state().delegationIndex, index);
  const ended = { ...peer, status: 'error', error: '已手动停止该跨机任务' };
  state().upsertDelegationLocal(ended);
  churn('second');
  events.delegation(peer);
  events.flush();
  assert.equal(state().delegations.find(d => d.id === peer.id), ended);
  assert.equal(state().delegationIndex[0].status, 'error');
  assert.equal(state().delegations.length, 301);
  // A run that started before 300 results in its own conversation must
  // also retain the final result when it releases its active slot.
  const same = { ...peer, id: 'slow' };
  state().upsertDelegationLocal(same);
  for (let i = 0; i < 305; i++) events.delegation({ ...peer, id: 'same' + i, status: 'done' });
  events.flush();
  state().upsertDelegationLocal({ ...same, status: 'done', resultText: 'final' });
  assert.equal(state().delegations.find(d => d.id === same.id)?.resultText, 'final');
  assert.equal(state().delegations.length, 301);
});

test('indexed chat selection replays live changes, drops stale switches and prunes rolled-back cards', async () => {
  const old = { id: 'old', prompt: 'task', conversationId: 'a', status: 'running', parentMessageId: 'd' };
  const active = { ...old, id: 'active', parentMessageId: '' };
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  api.getChatMessages = id => (id === 'b' ? first : second).promise;
  const abandoned = state().setActiveChatId('b');
  const selected = state().setActiveChatId('a');
  state().upsertDelegationLocal(active);
  state().upsertDelegationLocal({ ...old, status: 'done', resultText: 'latest', steps: [] });
  second.resolve({ ...snapshot(['c', 'd']), delegationIndex: [old] });
  await selected;
  first.resolve({ ...snapshot(['other']), conversation: { id: 'b' }, delegationIndex: [] });
  await abandoned;
  assert.deepEqual(state().delegationIndex.map(d => [d.id, d.status]), [['old', 'done'], ['active', 'running']]);
  assert.ok(state().delegationIndex.every(d => !('resultText' in d || 'steps' in d)));
  state().setMessagesLocal('a', [message('c')], true);
  assert.equal(state().delegationIndex.length, 2);
  state().setMessagesLocal('a', [message('c')]);
  assert.deepEqual(state().delegationIndex.map(d => d.id), ['active']);
  assert.deepEqual(state().delegations.map(d => d.id), ['active']);
});

test('collapsed groups count each busy chat once, including pinned chats and independent peers', async () => {
  const { collectActivity, activityLabel } = await vite.ssrLoadModule('/src/lib/activity.ts');
  const chats = ['active', 'waiting', 'peer', 'queued', 'idle'].map(id => ({ id, workspaceId: 'group', pinned: id === 'peer' }));
  const result = collectActivity(chats, { active: true, waiting: true, idle: false }, { waiting: { reason: 'session' } }, {
    one: { conversationId: 'queued' }, two: { conversationId: 'queued' }, three: { conversationId: 'active' },
  }, ['peer', 'peer', 'active']);
  assert.deepEqual(result.byWorkspace.get('group'), { running: 2, waiting: 2 });
  assert.equal(activityLabel(result.total), '2 个会话运行中，2 个会话排队中');
  assert.equal(activityLabel(result.pinned), '1 个会话运行中');
  assert.equal(result.byChat.get('waiting'), '等待会话');
  assert.equal(result.byChat.get('queued'), '协同排队');
  assert.equal(result.byChat.has('idle'), false);
  assert.equal(collectActivity(chats, {}, {}, {}, []).byWorkspace.size, 0);
});

test('header counts child threads separately from mesh tasks, independent of snapshot order', async () => {
  const { collectToolActivity } = await vite.ssrLoadModule('/src/lib/activity.ts');
  const rows = [
    { id: 'live', status: 'running' }, { id: 'old', status: 'done' },
    { id: 'second', childId: 'one', status: 'running', startedAt: 2 },
    { id: 'first', childId: 'one', status: 'done', startedAt: 1 },
    { id: 'other', childId: 'two', status: 'running', startedAt: 3 },
  ];
  const expected = { mesh: { count: 2, running: 1, queued: 0 }, children: { count: 2, running: 1, queued: 1 } };
  assert.deepEqual(collectToolActivity(rows, { second: {} }), expected);
  assert.deepEqual(collectToolActivity(rows.reverse(), { second: {} }), expected);
});

test('candidate confirmation is distinct from a normal keyboard shortcut', async () => {
  const { isComposing } = await vite.ssrLoadModule('/src/lib/keyboard.ts');
  assert.equal(isComposing({ isComposing: true, keyCode: 13 }), true);
  assert.equal(isComposing({ isComposing: false, keyCode: 229 }), true);
  assert.equal(isComposing({ isComposing: false, keyCode: 13 }), false);
});

test('chat popovers stay inside the visible stage on narrow screens and with the keyboard open', async () => {
  const { popoverPosition } = await vite.ssrLoadModule('/src/lib/use-popover-bounds.ts');
  const phone = { left: 8, right: 352, top: 8, bottom: 792 };
  const folder = { left: 233, right: 336, top: 8, bottom: 40 };
  const model = { left: 166, right: 211, top: 689, bottom: 717 };
  assert.equal(folder.left + popoverPosition(folder, phone, 344, 'bottom').left, 8);
  const tools = { left: 284, right: 348, top: 12, bottom: 44 };
  const menu = popoverPosition(tools, phone, 224, 'bottom-end');
  assert.equal(tools.left + menu.left + 224, tools.right);
  assert.equal(menu.maxHeight, phone.bottom - tools.bottom - 8);
  assert.equal(tools.left + popoverPosition(tools, phone, 344, 'bottom-end').left, phone.left);
  assert.equal(model.left + popoverPosition(model, phone, 320, 'top').left, 8);
  const keyboard = popoverPosition(model, { ...phone, bottom: 408 }, 320, 'top');
  assert.equal(model.top - keyboard.shift, 408);
  assert.equal(keyboard.maxHeight, 392);
  const desktop = { left: 284, right: 1432, top: 8, bottom: 892 };
  const anchor = { ...model, left: 1058, right: 1102 };
  assert.equal(anchor.left + popoverPosition(anchor, desktop, 320, 'top').left, 782);
});
