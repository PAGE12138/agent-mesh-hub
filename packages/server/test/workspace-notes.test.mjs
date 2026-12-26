import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';
import Fastify from 'fastify';
import { HubStore } from '../dist/db/store.js';

const data = mkdtempSync(join(tmpdir(), 'ovis-notes-'));
process.env.HUB_DATA_DIR = data;
after(() => rmSync(data, { recursive: true, force: true }));
const { registerApiRoutes } = await import('../dist/routes/api.js');

function fixture(t) {
  const db = new HubStore(':memory:');
  const app = Fastify();
  registerApiRoutes(app, db, { get: () => assert.fail('notes must not contact a device') }, new Set());
  t.after(async () => { await app.close(); db.close(); });
  const props = { name: 'Same path', nodeId: 'offline', path: '/study' };
  const ws = db.setLearning(db.createWorkspace(props).id, true);
  const other = db.setLearning(db.createWorkspace(props).id, true);
  const url = '/api/workspaces/' + ws.id;
  const notes = url + '/notes';
  const put = (payload, path = notes + '/first') => app.inject({ method: 'PUT', url: path, payload });
  const get = (path = notes) => app.inject({ method: 'GET', url: path });
  const del = path => app.inject({ method: 'DELETE', url: path });
  const setLearning = enabled => app.inject({ method: 'PATCH', url: url + '/learning', payload: { enabled } });
  return { db, ws, other, url, notes, put, get, del, setLearning };
}

const draft = { title: '项目约定', content: '  你好\n  keep spaces  \n', version: 0 };

test('disabling learning hides notes and blocks writes and deletes without losing saved content', async t => {
  const { notes, put, get, del, setLearning } = fixture(t);
  const { note } = (await put(draft)).json();
  assert.equal((await setLearning(false)).statusCode, 200);
  assert.equal((await get()).statusCode, 403);
  assert.equal((await put({ ...note, content: 'replacement' })).statusCode, 403);
  assert.equal((await put(draft, notes + '/new')).statusCode, 403);
  assert.equal((await del(notes + '/first?version=1')).statusCode, 403);
  assert.equal((await setLearning(true)).statusCode, 200);
  assert.deepEqual((await get()).json().notes, [note]);
});

test('notes are scoped by learning workspace and separate from workspace metadata', async t => {
  const { other, notes, put, get, del } = fixture(t);
  const otherNotes = '/api/workspaces/' + other.id + '/notes';
  const { note } = (await put(draft)).json();
  assert.equal(note.version, 1);
  assert.equal(note.content, draft.content);
  assert.deepEqual((await get(otherNotes)).json().notes, []);
  assert.equal((await put({ ...note, content: 'overwrite' }, otherNotes + '/first')).statusCode, 409);
  assert.equal((await del(otherNotes + '/first?version=1')).statusCode, 409);
  assert.equal((await put({ ...draft, title: '', content: '课程' }, otherNotes + '/first')).statusCode, 200);
  assert.equal((await put({ ...draft, content: '' }, notes + '/second')).statusCode, 200);
  assert.deepEqual((await get()).json().notes.map(n => n.id), ['second', 'first']);
  assert.ok(!(await get('/api/workspaces')).body.includes(draft.title));
  assert.equal((await del(notes + '/first?version=1')).statusCode, 200);
  assert.deepEqual((await get()).json().notes.map(n => n.id), ['second']);
  assert.equal((await get(otherNotes)).json().notes[0].content, '课程');
});

test('a retry is idempotent and stale writes and deletes cannot replace a newer version', async t => {
  const { notes, put, get, del } = fixture(t);
  const { note } = (await put(draft)).json();
  assert.deepEqual((await put(draft)).json().note, note);
  assert.equal((await put({ ...draft, content: 'other' })).statusCode, 409);
  const edit = { ...note, content: 'revision' };
  const { note: edited } = (await put(edit)).json();
  assert.equal(edited.version, 2);
  assert.deepEqual((await put(edit)).json().note, edited);
  assert.equal((await put({ ...note, content: 'stale' })).statusCode, 409);
  assert.equal((await del(notes + '/first?version=1')).statusCode, 409);
  assert.deepEqual((await get()).json().notes, [edited]);
  assert.equal((await del(notes + '/first?version=2')).statusCode, 200);
  assert.equal((await put(edit)).statusCode, 409);
  assert.deepEqual((await get()).json().notes, []);
});

test('removing a workspace with notes needs explicit confirmation and keeps its conversations', async t => {
  const { db, ws, url, notes, put, get, del } = fixture(t);
  const chat = db.createConversation({ nodeId: ws.nodeId, workspaceId: ws.id, agent: 'codex' });
  await put(draft);
  const blocked = await del(url);
  assert.equal(blocked.statusCode, 409);
  assert.equal(blocked.json().remainingNotes, 1);
  assert.equal(db.getConversation(chat.id).workspaceId, ws.id);
  assert.equal((await get()).json().notes.length, 1);
  assert.equal((await del(url + '?deleteNotes=1')).statusCode, 200);
  assert.equal(db.getConversation(chat.id).workspaceId, null);
  assert.deepEqual(db.listWorkspaceNotes(ws.id), []);
  assert.equal((await get()).statusCode, 404);
  assert.equal((await put(draft)).statusCode, 404);
  assert.equal((await del(notes + '/first?version=1')).statusCode, 404);
});

test('invalid data and versionless deletes are rejected', async t => {
  const { notes, put, get, del } = fixture(t);
  for (const patch of [
    { version: -1 }, { version: 0.5 }, { title: ' ', content: '\n' }, { title: 'x'.repeat(161) },
    { content: null }, { content: 'a\0b' }, { content: '文'.repeat(100001) },
  ]) assert.equal((await put({ ...draft, ...patch })).statusCode, 400);
  assert.equal((await del(notes + '/first')).statusCode, 400);
  assert.deepEqual((await get()).json().notes, []);
});

test('opening a pre-notes database preserves its workspace and persists new notes across restarts', () => {
  const path = join(data, 'upgrade.db');
  const old = new DatabaseSync(path);
  old.exec(`CREATE TABLE workspaces(id TEXT PRIMARY KEY, name TEXT, node_id TEXT, path TEXT, default_agent TEXT, created_at INTEGER);
    INSERT INTO workspaces VALUES('existing', 'Original', 'offline', '/study', 'agy', 1);`);
  old.close();
  const first = new HubStore(path);
  const note = first.saveWorkspaceNote('existing', { ...draft, id: 'note' });
  first.close();
  const second = new HubStore(path);
  try {
    assert.equal(second.getWorkspace('existing').name, 'Original');
    assert.deepEqual({ ...second.listWorkspaceNotes('existing')[0] }, note);
  } finally { second.close(); }
});
