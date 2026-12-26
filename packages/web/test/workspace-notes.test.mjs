import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const vite = await createServer({
  root: fileURLToPath(new URL('../', import.meta.url)),
  configFile: false,
  resolve: { alias: { '@agenthub/shared': fileURLToPath(new URL('../../shared/src/index.ts', import.meta.url)) } },
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
});
test.after(() => vite.close());
const { createWorkspaceNotes, searchNotes, hasChanges } = await vite.ssrLoadModule('/src/lib/workspace-notes.ts');
const { api } = await vite.ssrLoadModule('/src/api.ts');
const saved = { id: 'old', title: '项目', content: 'Release plan', version: 2, updatedAt: 1000 };

test('search matches titles and body literally without changing the saved order', () => {
  const notes = [saved, { title: '计划', content: '100% ready' }];
  assert.deepEqual(searchNotes(notes, '项'), [saved]);
  assert.deepEqual(searchNotes(notes, '  PLAN  '), [saved]);
  assert.deepEqual(searchNotes(notes, '%'), [notes[1]]);
  assert.deepEqual(searchNotes(notes, '  '), notes);
});

test('a long paste is kept intact and blocks saving until shortened', async t => {
  t.mock.method(api, 'listWorkspaceNotes', async () => ({ notes: [] }));
  t.mock.method(api, 'saveWorkspaceNote', async () => assert.fail('unexpected save'));
  const editor = createWorkspaceNotes('alpha');
  await editor.load();
  const content = '文'.repeat(100001);
  editor.edit({ content });
  assert.equal(await editor.flush(), false);
  assert.equal(editor.store.getState().draft.content, content);
  assert.match(editor.store.getState().error, /不能超过/);
});

test('a learning mode change only restores the unsaved draft in the original workspace', async t => {
  t.mock.method(api, 'listWorkspaceNotes', async () => ({ notes: [saved] }));
  const editor = createWorkspaceNotes('course');
  await editor.load();
  editor.edit({ content: 'unfinished' });
  editor.suspend();

  const other = createWorkspaceNotes('different-course');
  await other.load();
  assert.equal(other.store.getState().draft, saved);
  const resumed = createWorkspaceNotes('course');
  await resumed.load();
  assert.equal(resumed.store.getState().draft.content, 'unfinished');
  assert.equal(hasChanges(resumed.store.getState()), true);

  resumed.discard();
  resumed.suspend();
  const reopened = createWorkspaceNotes('course');
  await reopened.load();
  assert.equal(reopened.store.getState().draft, saved);
});

test('resuming after a save reached the server adopts the stored version without another write', async t => {
  let notes = [];
  t.mock.method(api, 'listWorkspaceNotes', async () => ({ notes }));
  const editor = createWorkspaceNotes('switch-during-save');
  await editor.load();
  editor.edit({ title: '草稿', content: '新内容' });
  editor.suspend();
  notes = [{ ...editor.store.getState().draft, version: 1, updatedAt: 100 }];
  const resumed = createWorkspaceNotes('switch-during-save');
  await resumed.load();
  assert.equal(resumed.store.getState().draft, notes[0]);
  assert.equal(hasChanges(resumed.store.getState()), false);
  resumed.suspend();
});

test('switching while saving flushes newer typing using the returned version and the same note ID', async t => {
  const gate = Promise.withResolvers();
  const writes = [];
  t.mock.method(api, 'listWorkspaceNotes', async () => ({ notes: [saved] }));
  t.mock.method(api, 'saveWorkspaceNote', async (ws, draft) => {
    writes.push([ws, draft.id, draft.version, draft.content]);
    await gate.promise;
    return { note: { ...draft, version: draft.version + 1, updatedAt: Date.now() } };
  });
  const editor = createWorkspaceNotes('alpha');
  const read = editor.store.getState;
  await editor.load();
  await editor.select();
  const id = read().draft.id;
  assert.equal(hasChanges(read()), false);
  editor.edit({ content: 'first' });
  const autosave = editor.save();
  editor.edit({ content: 'latest' });
  const switching = editor.select('old');
  assert.equal(read().locked, true);
  assert.equal(await editor.select(), false);
  gate.resolve();
  assert.equal(await autosave, true);
  assert.equal(await switching, true);
  assert.deepEqual(writes, [['alpha', id, 0, 'first'], ['alpha', id, 1, 'latest']]);
  assert.equal(read().draft, saved);
  assert.equal(read().notes[0].content, 'latest');
  assert.equal(hasChanges(read()), false);
});

test('temporary failure blocks navigation, preserves the draft for retry and permits offline discard', async t => {
  let offline = false;
  const writes = [];
  t.mock.method(api, 'listWorkspaceNotes', async () => {
    if (offline) throw Error('offline');
    return { notes: [] };
  });
  t.mock.method(api, 'saveWorkspaceNote', async (_, draft) => {
    writes.push(draft.id);
    if (offline) throw Error('offline');
    return { note: { ...draft, version: 1 } };
  });
  const editor = createWorkspaceNotes('beta');
  const read = editor.store.getState;
  await editor.load();
  editor.edit({ content: 'keep this' });
  offline = true;
  assert.equal(await editor.select(), false);
  assert.equal(read().draft.content, 'keep this');
  assert.equal(read().error, 'offline');
  offline = false;
  assert.equal(await editor.save(), true);
  assert.equal(writes[0], writes[1]);
  offline = true;
  editor.edit({ content: 'discard this' });
  assert.equal(await editor.flush(), false);
  editor.discard();
  assert.equal(read().draft.content, 'keep this');
  assert.equal(await editor.flush(), true);
});

test('a conflict keeps local edits until saved separately and refreshes the other writer’s note', async t => {
  let notes = [saved];
  const writes = [];
  t.mock.method(api, 'listWorkspaceNotes', async () => ({ notes }));
  t.mock.method(api, 'saveWorkspaceNote', async (_, draft) => {
    writes.push(draft.id);
    if (draft.id === saved.id) throw Object.assign(Error('changed elsewhere'), { status: 409 });
    const note = { ...draft, version: 1 };
    notes = [note, ...notes];
    return { note };
  });
  const editor = createWorkspaceNotes('gamma');
  const read = editor.store.getState;
  await editor.load();
  notes = [{ ...saved, content: 'remote', version: 3 }];
  editor.edit({ content: 'local' });
  assert.equal(await editor.flush(), false);
  assert.equal(read().conflict, true);
  editor.edit({ content: 'local continued' });
  assert.equal(await editor.select(), false);
  await editor.saveCopy();
  assert.equal(writes.length, 2);
  assert.notEqual(writes[0], writes[1]);
  assert.equal(read().draft.content, 'local continued');
  assert.equal(read().notes[1].content, 'remote');
  assert.equal(hasChanges(read()), false);
});

test('deleting the last note leaves a fresh blank editor and never resaves the deleted note', async t => {
  t.mock.method(api, 'listWorkspaceNotes', async () => ({ notes: [saved] }));
  t.mock.method(api, 'deleteWorkspaceNote', async (ws, note) => {
    assert.equal(ws, 'delta');
    assert.equal(note, saved);
    return { ok: true };
  });
  const editor = createWorkspaceNotes('delta');
  await editor.load();
  await editor.remove();
  const state = editor.store.getState();
  assert.equal(state.notes.length, 0);
  assert.notEqual(state.draft.id, saved.id);
  assert.equal(state.draft.version, 0);
  assert.equal(hasChanges(state), false);
});
