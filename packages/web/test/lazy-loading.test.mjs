import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { text } from 'node:stream/consumers';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToPipeableStream } from 'react-dom/server';
import { createServer } from 'vite';

const loaded = new Set();
const vite = await createServer({
  root: fileURLToPath(new URL('../', import.meta.url)),
  plugins: [{
    name: 'record-panel-loads',
    transform(_, id) {
      const match = id.match(/\/components\/(TerminalPanel|MeshDrawer|RemoteHistoryModal|MarkdownView)\.tsx$/);
      if (match) loaded.add(match[1]);
    },
  }],
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
});
after(() => vite.close());

// Wait for any lazy imports started by the render, including panels returning null.
function render(element) {
  return new Promise((resolve, reject) => {
    const stream = renderToPipeableStream(element, {
      onAllReady: () => resolve(text(stream.pipe(new PassThrough()))),
      onError: reject,
    });
  });
}

test('the initial chat defers both closed panels and the rich message renderer', async () => {
  const { App } = await vite.ssrLoadModule('/src/App.tsx');
  await render(createElement(App));
  assert.deepEqual([...loaded], []);

  const { UserMessageBlock } = await vite.ssrLoadModule('/src/components/ChatMessageBlocks.tsx');
  const message = content => createElement(UserMessageBlock, { msg: { id: 'a', content } });
  assert.match(await render(message('plain text')), /plain text/);
  assert.deepEqual([...loaded], []);
  assert.match(await render(message('# Heading')), /<h1>Heading<\/h1>/);
  assert.deepEqual([...loaded], ['MarkdownView']);
});

test('the terminal chunk isolates the CJS core required for DECRQM', async () => {
  const chunks = vite.config.build.rollupOptions.output.manualChunks;
  const [entry] = chunks['vendor-xterm'];
  assert.equal(chunks['vendor-xterm'].length, 1);
  const resolver = vite.environments.client.pluginContainer;
  const core = await resolver.resolveId('@xterm/xterm');
  assert.match(core.id.split('?')[0], /\/@xterm\/xterm\/lib\/xterm\.js$/);
  assert.equal((await resolver.resolveId(entry)).id, core.id);
});
