import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { ClashManager } from '../dist/proxy/clash-manager.js';

const workDir = mkdtempSync(join(tmpdir(), 'ovis-clash-'));
after(() => rmSync(workDir, { recursive: true, force: true }));

test('ClashManager toggles host master proxy power, TUN, mode, group selection, and delay', async (t) => {
  const sockPath = join(workDir, 'mihomo.sock');
  let mode = 'rule';
  let tunEnable = true;
  let selected = 'Node-A';

  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (req.method === 'GET' && req.url === '/version') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ meta: true, version: 'v1.19.33' }));
      } else if (req.method === 'GET' && req.url === '/configs') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ mode, 'mixed-port': 7897, 'allow-lan': true, tun: { enable: tunEnable } }));
      } else if (req.method === 'PATCH' && req.url === '/configs') {
        const patch = JSON.parse(body);
        if (patch.mode) mode = patch.mode;
        if (patch.tun && typeof patch.tun.enable === 'boolean') tunEnable = patch.tun.enable;
        res.writeHead(204);
        res.end();
      } else if (req.method === 'GET' && req.url === '/proxies') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            proxies: {
              Proxy: { name: 'Proxy', type: 'Selector', now: selected, all: ['Node-A', 'Node-B'] },
              'Node-A': { name: 'Node-A', type: 'Shadowsocks', history: [{ delay: 88 }] },
            },
          }),
        );
      } else if (req.method === 'PUT' && req.url?.startsWith('/proxies/')) {
        selected = JSON.parse(body).name;
        res.writeHead(204);
        res.end();
      } else if (req.method === 'GET' && req.url?.includes('/delay')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ delay: 112 }));
      } else {
        res.writeHead(404);
        res.end();
      }
    });
  });

  await new Promise((resolve) => server.listen(sockPath, resolve));
  const prevSock = process.env.CLASH_SOCKET_PATH;
  process.env.CLASH_SOCKET_PATH = sockPath;

  t.after(() => {
    if (prevSock === undefined) delete process.env.CLASH_SOCKET_PATH;
    else process.env.CLASH_SOCKET_PATH = prevSock;
    server.close();
  });

  const mgr = new ClashManager();
  const init = await mgr.getOverview();
  assert.equal(init.available, true);
  assert.equal(init.tunEnabled, true);
  assert.equal(init.mode, 'rule');
  assert.equal(init.proxyActive, true);

  // Switch to global, then power OFF -> direct + TUN off; power ON -> restores global + TUN on
  await mgr.setMode('global');
  const off = await mgr.setMasterPower(false);
  assert.equal(off.mode, 'direct');
  assert.equal(off.tunEnabled, false);

  const on = await mgr.setMasterPower(true);
  assert.equal(on.mode, 'global');
  assert.equal(on.tunEnabled, true);

  const tunOff = await mgr.setTunEnabled(false);
  assert.equal(tunOff.tunEnabled, false);

  const switched = await mgr.selectProxy('Proxy', 'Node-B');
  assert.equal(switched.groups[0].now, 'Node-B');

  const delay = await mgr.testDelay('Node-B');
  assert.equal(delay.delayMs, 112);
});
