import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { after, test } from 'node:test';
import { HubStore } from '../dist/db/store.js';

// Load config only after isolating the skill directory. No network or live database.
const data = mkdtempSync(join(tmpdir(), 'ovis-rules-'));
process.env.HUB_DATA_DIR = data;
after(() => rmSync(data, { recursive: true, force: true }));
const { readProjectConfig, writeProjectAgentsMd } = await import('../dist/skills/hub-skills.js');

function fixture(t) {
  const store = new HubStore(':memory:');
  t.after(() => store.close());
  const node = { id: 'device-a', tags: [] };
  const workspace = store.createWorkspace({ name: 'Project', nodeId: node.id, path: '/project' });
  return { store, node, workspace };
}

test('legacy home directory follows a same-device workspace across chat reads', (t) => {
  const { store, node, workspace } = fixture(t);
  const chat = store.createConversation({ nodeId: node.id, workspaceId: workspace.id, agent: 'codex', cwd: '~' });
  assert.equal(chat.cwd, workspace.path);
  assert.equal(store.listConversations()[0].cwd, workspace.path);
  store.updateConversation(chat.id, { remoteSessionId: 'fixture-session' });
  assert.equal(store.findConversationByRemoteSession(node.id, 'codex', 'fixture-session').cwd, workspace.path);
  assert.equal(store.updateConversation(chat.id, { cwd: '/project/subdir' }).cwd, '/project/subdir');
  assert.equal(store.updateConversation(chat.id, { workspaceId: null, cwd: '~' }).cwd, '~');
});

test('sidebar moves update cwd on the same device and never transfer paths between devices', (t) => {
  const { store, node, workspace } = fixture(t);
  const local = store.createConversation({ nodeId: node.id, agent: 'penguin', cwd: '/old' });
  store.updateConversation(local.id, { remoteSessionId: 'fixture-session' });
  const moved = store.updateConversation(local.id, { workspaceId: workspace.id });
  assert.equal(moved.cwd, workspace.path);
  assert.equal(moved.remoteSessionId, null);
  assert.equal(store.updateConversation(local.id, { workspaceId: null }).cwd, workspace.path);
  const other = store.createConversation({ nodeId: 'device-b', agent: 'codex', cwd: '~' });
  assert.equal(store.updateConversation(other.id, { workspaceId: workspace.id }).cwd, '~');
  assert.equal(store.getConversation(other.id).nodeId, 'device-b');
});

function remote(files, home = '/base') {
  const sftp = {
    readFile(name, done) {
      if (files.has(name)) done(null, Buffer.from(files.get(name)));
      else done(Object.assign(new Error('missing'), { code: 2 }));
    },
    createWriteStream(name) {
      return new Writable({
        write(chunk, encoding, done) {
          files.set(name, chunk.toString());
          done();
        },
      });
    },
    chmod(name, mode, done) { done(); },
  };
  return {
    async exec() { return { stdout: home }; },
    async openSftp() { return { sftp, release() {} }; },
  };
}

test('read and save an existing AGENT.md beside the project, leaving home untouched', async (t) => {
  const { store, node, workspace } = fixture(t);
  const files = new Map([['/base/AGENTS.md', 'global'], ['/project/AGENT.md', 'local']]);
  const conn = remote(files);
  const cfg = await readProjectConfig(store, node, conn, workspace.path);
  assert.equal(cfg.agentsMdPath, '/project/AGENT.md');
  assert.equal(cfg.agentsMdContent, 'local');
  await writeProjectAgentsMd(store, node, conn, workspace.path, 'edited', { filename: cfg.agentsMdFile });
  assert.equal(files.get('/project/AGENT.md'), 'edited\n');
  assert.equal(files.get('/base/AGENTS.md'), 'global');
  assert.equal(files.size, 2);
  files.set('/project/AGENTS.md', '');
  const both = await readProjectConfig(store, node, conn, workspace.path);
  assert.equal(both.agentsMdFile, 'AGENTS.md');
  assert.equal(both.agentsMdContent, '');
});

test('SFTP paths handle home aliases, roots, spaces and Windows drive letters', async (t) => {
  const { store, node } = fixture(t);
  const files = new Map([['/C:/work dir/AGENT.md', 'windows']]);
  const conn = remote(files);
  for (const [cwd, expected] of [['~/repo/', '/base/repo'], ['./repo', '/base/repo'], ['/', '']]) {
    const cfg = await readProjectConfig(store, node, conn, cwd);
    assert.equal(cfg.agentsMdPath, expected + '/AGENTS.md');
    assert.equal(cfg.agentsMdExists, false);
  }
  const win = { ...node, tags: ['windows'] };
  const cfg = await readProjectConfig(store, win, conn, 'C:\\work dir\\');
  assert.equal(cfg.agentsMdContent, 'windows');
  assert.equal((await readProjectConfig(store, win, conn, 'C:\\')).agentsMdPath, 'C:/AGENTS.md');
});
