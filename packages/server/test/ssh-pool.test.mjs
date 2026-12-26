import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { Client } from 'ssh2';
import { SshNodeConnection } from '../dist/ssh/node-pool.js';

function fixture(t) {
  const clients = [];
  // Pause the transport before SSH readiness, without reading a real key or opening a socket.
  t.mock.method(Client.prototype, 'connect', function () {
    clients.push(this);
    this.ends = 0;
    this.handles = [];
    this.end = () => {
      this.ends++;
      this.emit('close');
    };
    this.sftp = callback => {
      const handle = { ends: 0, end() { this.ends++; } };
      this.handles.push(handle);
      callback(null, handle);
    };
    return this;
  });
  const conn = new SshNodeConnection({
    host: 'fixture.invalid', username: 'fixture', privateKeyPath: fileURLToPath(import.meta.url),
  });
  t.after(() => conn.closeAll());
  return { clients, conn };
}

test('10 cold SFTP requests share two handshakes and reuse released channels', async t => {
  const { clients, conn } = fixture(t);
  const requests = Array.from({ length: 10 }, () => conn.openSftp());
  assert.equal(clients.length, 1);
  clients[0].emit('ready');
  await tick();
  assert.equal(clients.length, 2);
  clients[1].emit('ready');
  const sessions = await Promise.all(requests);
  assert.deepEqual(clients.map(c => c.handles.length), [5, 5]);
  sessions[0].release();
  sessions[0].release();
  assert.equal(sessions[0].sftp.ends, 1);
  const next = await conn.openSftp();
  assert.deepEqual(clients.map(c => c.handles.length), [6, 5]);
  for (const session of [...sessions, next]) session.release();
  conn.closeAll();
  assert.deepEqual(clients.map(c => c.ends), [1, 1]);
});

test('closing during a handshake discards all waiters without disturbing the next connection', async t => {
  const { clients, conn } = fixture(t);
  const pending = Promise.allSettled(Array.from({ length: 10 }, () => conn.openSftp()));
  conn.closeAll();
  const fresh = conn.openSftp();
  clients[0].emit('ready');
  for (const result of await pending) {
    assert.equal(result.status, 'rejected');
    assert.match(result.reason.message, /connection changed/);
  }
  assert.equal(clients[0].ends, 1);
  assert.equal(clients[0].handles.length, 0);
  const second = conn.openSftp();
  assert.equal(clients.length, 2);
  clients[1].emit('ready');
  for (const session of await Promise.all([fresh, second])) session.release();
  assert.equal(clients[1].handles.length, 2);
});

test('transport close before ready rejects all waiters and permits another handshake', async t => {
  const { clients, conn } = fixture(t);
  const pending = Promise.allSettled([conn.openSftp(), conn.openSftp()]);
  clients[0].emit('close');
  await tick();
  assert.ok(await Promise.race([pending, Promise.resolve(null)]), 'waiters are still pending');
  for (const result of await pending) assert.equal(result.status, 'rejected');
  const fresh = conn.openSftp();
  clients[1].emit('ready');
  (await fresh).release();
});

test('an old control request failing after closeAll cannot close the new client', async t => {
  const { clients, conn } = fixture(t);
  const stale = conn.exec('before');
  let fail;
  clients[0].exec = (_, callback) => { fail = callback; };
  clients[0].emit('ready');
  await tick();
  conn.closeAll();
  const current = conn.exec('after');
  clients[1].exec = (_, callback) => {
    const stream = Object.assign(new EventEmitter(), { stderr: new EventEmitter(), destroy() {} });
    callback(null, stream);
    stream.emit('close', 0);
  };
  clients[1].emit('ready');
  assert.equal((await current).code, 0);
  fail(new Error('Socket closed'));
  await assert.rejects(stale, /Socket closed/);
  assert.deepEqual(clients.map(c => c.ends), [1, 0]);
  assert.equal((await conn.exec('reuse')).code, 0);
});

test('late SFTP open after closeAll disposes the channel instead of returning it', async t => {
  const { clients, conn } = fixture(t);
  const pending = conn.openSftp();
  let grant;
  clients[0].sftp = callback => { grant = callback; };
  clients[0].emit('ready');
  await tick();
  conn.closeAll();
  let ends = 0;
  grant(null, { end() { ends++; } });
  await assert.rejects(pending, /connection changed/);
  assert.equal(ends, 1);
  assert.equal(clients.length, 1);
});

for (const streaming of [true, false]) {
  test('late exec after closeAll cannot send stdin, streaming=' + streaming, async t => {
    const { clients, conn } = fixture(t);
    const lines = [];
    const pending = streaming
      ? conn.execStream('fixture', { stdin: 'input', onStdoutLine: line => lines.push(line) })
      : conn.exec('fixture', { stdin: 'input' });
    let grant;
    clients[0].exec = (_, callback) => { grant = callback; };
    clients[0].emit('ready');
    await tick();
    conn.closeAll();
    const stream = Object.assign(new EventEmitter(), {
      stderr: new EventEmitter(), close: t.mock.fn(), end: t.mock.fn(), destroy() {}, signal() {},
    });
    grant(null, stream);
    stream.emit('data', Buffer.from('late\n'));
    stream.emit('close', 0);
    if (streaming) assert.equal((await pending).code, 130);
    else await assert.rejects(pending, /connection removed/);
    assert.equal(stream.end.mock.callCount(), 0);
    assert.equal(stream.close.mock.callCount(), 1);
    assert.deepEqual(lines, []);
  });
}

test('aborting an active stream discards unfinished lines and trailing data', async t => {
  const { clients, conn } = fixture(t);
  const controller = new AbortController();
  const lines = [];
  const stream = Object.assign(new EventEmitter(), {
    stderr: new EventEmitter(), close() { this.emit('close', 0); }, destroy() {}, signal() {},
  });
  const pending = conn.execStream('fixture', {
    signal: controller.signal,
    onStdoutLine: line => lines.push(line),
    onStderrChunk: chunk => lines.push(chunk),
  });
  clients[0].exec = (_, callback) => callback(null, stream);
  clients[0].emit('ready');
  await tick();
  stream.emit('data', Buffer.from('ok\npartial'));
  controller.abort();
  stream.emit('data', Buffer.from('late\n'));
  stream.stderr.emit('data', Buffer.from('late error'));
  assert.equal((await pending).code, 130);
  assert.deepEqual(lines, ['ok']);
});

for (const kind of ['sftp', 'exec']) {
  test(kind + ' synchronous open failure drains the old client only after its last channel closes', async t => {
    const { clients, conn } = fixture(t);
    const first = conn.openSftp();
    const client = clients[0];
    client.emit('ready');
    const held = await first;
    client[kind] = () => { throw new Error('Not connected'); };
    const pending = kind === 'sftp' ? conn.openSftp() : conn.execStream('fixture', { onStdoutLine() {} });
    await tick();
    assert.equal(client.ends, 0);
    assert.equal(clients.length, 2);
    // Even the last allowed retry must retire a broken connection.
    clients[1][kind] = () => { throw new Error('Not connected'); };
    clients[1].emit('ready');
    await assert.rejects(pending, /Not connected/);
    held.release();
    assert.deepEqual(clients.map(c => c.ends), [1, 1]);
    assert.equal(clients.length, 2);
  });
}

test('cancelled handshake and late channel grants never leak input or starve other streams', async t => {
  const { clients, conn } = fixture(t);
  const ctrl = new AbortController();
  const first = conn.execStream('stop', {signal: ctrl.signal, onStdoutLine() {}});
  const shared = conn.openSftp();
  ctrl.abort();
  assert.equal((await first).code, 130);
  assert.equal(clients.length, 1);
  clients[0].emit('ready');
  const held = await shared;
  let grant;
  clients[0].exec = (_cmd, cb) => { grant = cb; };
  const next = new AbortController();
  const pending = conn.execStream('pending', {signal: next.signal, stdin:'input', onStdoutLine() {}});
  await tick();
  next.abort();
  assert.equal((await pending).code, 130);
  const late = Object.assign(new EventEmitter(), { close: t.mock.fn(), signal() {}, destroy() {}, end: t.mock.fn() });
  grant(null, late);
  assert.equal(late.end.mock.callCount(), 0);
  assert.equal(late.close.mock.callCount(), 1);
  const more = await Promise.all(Array.from({length: 4}, () => conn.openSftp()));
  assert.equal(clients.length, 1);
  for (const item of [held, ...more]) item.release();
});

test('cancelled preparations leave the control queue and stop commands take priority', async t => {
  const { clients, conn } = fixture(t);
  const signals = Array.from({ length: 6 }, () => new AbortController());
  const settled = Promise.allSettled(signals.map((ctrl, i) => conn.exec('prep' + i, { signal: ctrl.signal })));
  const urgent = conn.exec('stop', {urgent:true});
  const seen = [];
  const channels = [];
  clients[0].exec = (cmd, cb) => {
    seen.push(cmd);
    const stream = Object.assign(new EventEmitter(), {
      stderr: new EventEmitter(), destroy() {}, signal() {}, close() { this.emit('close', 0); },
    });
    channels.push(stream);
    cb(null, stream);
  };
  clients[0].emit('ready');
  await tick();
  assert.equal(seen.length, 4);
  signals[4].abort();
  signals[1].abort();
  await tick();
  assert.equal(seen[4], 'stop');
  channels[4].close();
  await urgent;
  await tick();
  assert.deepEqual(seen, ['prep0','prep1','prep2','prep3','stop','prep5']);
  for (const channel of channels) channel.close();
  assert.equal((await settled).filter(r => r.status === 'rejected').length, 2);
});

test('channel open deadlines reclaim capacity even when the transport never calls back', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const {clients, conn} = fixture(t);
  const run = conn.execStream('agent', {onStdoutLine() {}});
  const sftp = conn.openSftp();
  clients[0].exec = clients[0].sftp = () => {};
  clients[0].emit('ready');
  const ctrl = conn.exec('prep', {timeoutMs:100});
  clients[1].exec = () => {};
  clients[1].emit('ready');
  await tick();
  const result = Promise.allSettled([run, sftp, ctrl]);
  t.mock.timers.tick(16_000);
  for (const item of await result) {
    assert.equal(item.status, 'rejected');
    assert.match(item.reason.message, /timeout/);
  }
  assert.equal(clients[0].ends, 1);
});

test('an explicit channel rejection retries once on a fresh connection', async t => {
  const {clients, conn} = fixture(t);
  const pending = conn.execStream('agent', {onStdoutLine() {}});
  clients[0].exec = (_, cb) => cb(new Error('Channel open failure'));
  clients[0].emit('ready');
  await tick();
  assert.equal(clients.length, 2);
  clients[1].exec = (_, cb) => {
    const stream = Object.assign(new EventEmitter(), {stderr: new EventEmitter(), destroy() {}});
    cb(null, stream);
    stream.emit('close', 0);
  };
  clients[1].emit('ready');
  assert.equal((await pending).code, 0);
  assert.equal(clients[0].ends, 1);
});

test('a refused control channel retries without closing other active preparations', async t => {
  const {clients, conn} = fixture(t);
  const held = conn.exec('held');
  const retry = conn.exec('rejected');
  const channel = () => Object.assign(new EventEmitter(), {stderr:new EventEmitter(), destroy() {}});
  const first = channel();
  clients[0].exec = (cmd, cb) => cmd === 'held' ? cb(null, first) : cb(new Error('Channel open failure'));
  clients[0].emit('ready');
  await tick();
  assert.equal(clients[0].ends, 0);
  clients[1].exec = (_, cb) => {
    const stream = channel();
    cb(null, stream);
    stream.emit('close', 0);
  };
  clients[1].emit('ready');
  assert.equal((await retry).code, 0);
  first.emit('close', 0);
  assert.equal((await held).code, 0);
  assert.deepEqual(clients.map(c => c.ends), [1, 0]);
});
