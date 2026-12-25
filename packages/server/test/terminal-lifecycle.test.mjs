import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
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
    if (String(data).includes('ovis-cd-')) {
      const marker = String(data).match(/ovis-cd-[a-f0-9]+/)?.[0];
      queueMicrotask(() => this.emit('data', Buffer.from(`\n${marker}\n`)));
    }
    return true;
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

function setup() {
  const pending = [];
  const streams = [];
  const closes = [];
  const pool = {
    get() {
      return {
        openShell: () => new Promise((resolve) => pending.push({ resolve })),
      };
    },
  };
  const store = { getNode: (id) => (id === node.id ? node : null) };
  const manager = new TerminalManager(store, pool);
  return {
    manager,
    pending,
    streams,
    closes,
    resolveNext() {
      const stream = new FakeStream();
      streams.push(stream);
      const request = pending.shift();
      assert.ok(request, 'expected a pending shell connection');
      request.resolve({ stream, close: () => { closes.push(stream); stream.close(); } });
      return stream;
    },
  };
}

test('terminal reconnect discards stale shell and confirms directory changes', async (t) => {
  const fixture = setup();
  t.after(() => fixture.manager.closeAll());

  const first = await fixture.manager.create({ nodeId: node.id, cwd: '/srv/old' });
  await new Promise((resolve) => setImmediate(resolve));
  const reconnect = fixture.manager.reconnect(first.id);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(fixture.pending.length, 2);

  const stale = fixture.resolveNext();
  const current = fixture.resolveNext();
  await reconnect;
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(stale.closed, true);
  assert.equal(fixture.manager.get(first.id)?.status, 'running');

  const changed = await fixture.manager.cd(first.id, '/srv/new');
  assert.equal(changed.cwd, '/srv/new');
  assert.ok(current.writes.some((line) => line.includes('cd')));

  current.emit('close');
  assert.equal(fixture.manager.get(first.id)?.status, 'exited');
  assert.equal(fixture.manager.closeForNode(node.id), 1);
  assert.equal(fixture.manager.get(first.id), null);
});
