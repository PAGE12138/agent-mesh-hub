import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import Fastify from 'fastify';
import { registerTerminalRoutes } from '../dist/routes/terminals-routes.js';
import { TerminalManager } from '../dist/terminal/terminal-manager.js';

class FakeStream extends EventEmitter {
  constructor() {
    super();
    this.stderr = new EventEmitter();
    this.writes = [];
    this.closed = false;
  }

  write(data) {
    this.writes.push(String(data));
    return true;
  }

  acknowledge() {
    const marker = this.writes.at(-1).match(/ovis-cd-[a-f0-9]+/)[0];
    this.emit('data', Buffer.from('\r\n' + marker.slice(0, 10)));
    this.emit('data', Buffer.from(marker.slice(10) + '\r\n'));
  }

  setWindow() {}
  close() {
    this.closed = true;
    this.emit('close');
  }
}

const node = {
  id: 'node-1',
  name: 'Fixture node',
  host: 'fixture.invalid',
  port: 22,
  username: 'fixture',
  privateKeyPath: '',
  agents: ['codex'],
  tags: [],
  status: 'online',
};

function setup(t, tags = []) {
  const pending = [];
  const closes = [];
  const pool = {
    get() {
      return {
        openShell: () => new Promise((resolve) => pending.push({ resolve })),
      };
    },
  };
  const store = { getNode: (id) => (id === node.id ? { ...node, tags } : null) };
  const manager = new TerminalManager(store, pool);
  t.after(() => manager.closeAll());
  return {
    manager,
    pending,
    closes,
    resolveNext(index = 0) {
      const stream = new FakeStream();
      const [request] = pending.splice(index, 1);
      assert.ok(request, 'expected a pending shell connection');
      request.resolve({ stream, close: () => { closes.push(stream); stream.close(); } });
      return stream;
    },
  };
}

test('terminal reconnect discards a stale shell arriving after its replacement', async t => {
  const fixture = setup(t);

  const first = await fixture.manager.create({ nodeId: node.id, cwd: '/srv/old' });
  await fixture.manager.reconnect(first.id);
  assert.equal(fixture.pending.length, 2);

  const current = fixture.resolveNext(1);
  await tick();
  const stale = fixture.resolveNext();
  await tick();

  assert.equal(stale.closed, true);
  assert.equal(fixture.manager.get(first.id)?.status, 'running');

  assert.equal(fixture.manager.closeForNode(node.id), 1);
  assert.deepEqual(fixture.closes, [stale, current]);
  assert.equal(fixture.manager.get(first.id), null);
});

for (const windows of [false, true]) {
  test('cd waits for a standalone acknowledgement, windows=' + windows, async t => {
    const fixture = setup(t, windows ? ['windows'] : []);
    const { manager } = fixture;
    const { id } = await manager.create({ nodeId: node.id });
    const stream = fixture.resolveNext();
    await tick();
    const cwd = windows ? 'C:/project/new' : '/project/new';
    const pending = manager.cd(id, cwd);
    stream.emit('data', Buffer.from(stream.writes.at(-1) + '\r\n'));
    await tick();
    assert.equal(manager.get(id).cwd, '~');
    await assert.rejects(manager.cd(id, '/other'), /正在切换目录/);
    stream.acknowledge();
    const changed = await pending;
    assert.equal(changed.cwd, cwd);
    assert.equal(changed.title, 'new');
  });
}

test('reconnect cancels pending cd and ignores late acknowledgements from the old shell', async t => {
  const fixture = setup(t);
  const { manager } = fixture;
  const { id } = await manager.create({ nodeId: node.id });
  const old = fixture.resolveNext();
  await tick();
  const pending = manager.cd(id, '/old');
  await manager.reconnect(id);
  await assert.rejects(pending, /连接已变更/);
  const current = fixture.resolveNext();
  await tick();
  const fresh = manager.cd(id, '/new');
  old.acknowledge();
  await tick();
  assert.equal(manager.get(id).cwd, '~');
  current.acknowledge();
  assert.equal((await fresh).cwd, '/new');
});

test('exit cancels pending cd and rejects HTTP sync before and after channel close', async t => {
  const fixture = setup(t);
  const { manager } = fixture;
  const app = Fastify();
  registerTerminalRoutes(app, manager);
  t.after(() => app.close());
  const { id } = await manager.create({ nodeId: node.id });
  const stream = fixture.resolveNext();
  await tick();
  const pending = manager.cd(id, '/late');
  stream.emit('exit', 7);
  stream.acknowledge();
  await assert.rejects(pending, /连接已变更/);
  for (const closed of [false, true]) {
    if (closed) stream.close();
    const response = await app.inject({
      method: 'POST', url: '/api/terminals/' + id + '/cd', payload: { cwd: '/ignored' },
    });
    assert.ok(response.statusCode >= 400 && response.statusCode < 500);
    assert.match(response.json().error, /未连接/);
    assert.equal(manager.get(id).status, 'exited');
    assert.equal(manager.get(id).exitCode, 7);
    assert.equal(manager.get(id).cwd, '~');
    assert.equal(manager.get(id).title, '~');
  }
  assert.equal(stream.writes.length, 1);
});
