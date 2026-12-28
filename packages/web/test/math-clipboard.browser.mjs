// Optional browser check. Set CHROMIUM_PATH and make playwright-core available to Node.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const content = [
  '正文 $x^2$ 和 \\(a+b\\)。',
  '$$\\frac{1}{\\sqrt{2}}$$',
  '\\[\\begin{pmatrix}1&2\\\\3&4\\end{pmatrix}\\]',
  '价格 $5–$10，`$x$`。',
  '```js\nconst example = "$var$";\n```',
  '$$' + 'x+'.repeat(50) + 'y$$',
  '$$\\begin{pmatrix}1&2\\\\3&4\\end{pmatrix}\\tag{2.1}$$',
  '$$' + 'x+'.repeat(50) + 'y$$ #（3）',
].join('\n\n');

test('copy equations, selections and complete responses on secure and plain HTTP origins', {
  skip: !process.env.CHROMIUM_PATH,
}, async t => {
  const { chromium } = createRequire(import.meta.url)('playwright-core');
  const server = await createServer({
    root: fileURLToPath(new URL('../', import.meta.url)),
    server: { host: '127.0.0.1', port: 0, hmr: false, watch: null, allowedHosts: ['ovis.test'] },
    plugins: [{
      name: 'render-fixture', enforce: 'pre',
      load(id) {
        if (!id.endsWith('/src/main.tsx')) return;
        return `
          import { createRoot } from 'react-dom/client';
          import { AssistantMessageBlock } from './components/ChatMessageBlocks';
          import { copyToClipboard } from './lib/clipboard';
          import { useAppStore } from './store';
          import './index.css';
          useAppStore.subscribe(({ toast }) => { window.copyResult = toast; });
          const msg = { agent: 'codex', status: 'done', steps: [], content: ${JSON.stringify(content)} };
          createRoot(document.getElementById('root')).render(
            <AssistantMessageBlock msg={msg} nodes={[]} relatedApprovals={[]} relatedDelegations={[]} onCopy={copyToClipboard} />
          );
          document.addEventListener('paste', e => {
            e.preventDefault();
            window.pasted = ['text/html','text/plain'].map(type => e.clipboardData.getData(type));
          });
        `;
      },
    }],
  });
  t.after(() => server.close());
  await server.listen();
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ['--host-resolver-rules=MAP ovis.test 127.0.0.1', '--no-proxy-server'],
  });
  t.after(() => browser.close());

  for (const secure of [true, false]) {
    const page = await browser.newPage({ viewport: { width: secure ? 1200 : 320, height: 800 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`http://${secure ? '127.0.0.1' : 'ovis.test'}:${server.httpServer.address().port}`);
    const formulas = page.locator('.prose-chat .katex');
    await formulas.last().waitFor();
    assert.equal(await formulas.count(), 7);
    assert.equal(await page.evaluate(() => window.isSecureContext), secure);
    await page.evaluate(async theme => {
      document.documentElement.dataset.theme = theme;
      await document.fonts.ready;
    }, secure ? 'dark' : 'light');
    assert.ok(await page.locator('.katex-display').nth(2).evaluate(el =>
      el.scrollWidth > el.clientWidth && document.documentElement.scrollWidth <= innerWidth));
    const numbered = page.locator('.numbered-equation');
    assert.equal(await numbered.count(), 2);
    const layouts = await numbered.evaluateAll(rows => rows.map(row => {
      const rect = row.getBoundingClientRect();
      const body = row.querySelector('.equation-body');
      const eq = body.getBoundingClientRect();
      const label = row.querySelector('.tag');
      const tag = label.getBoundingClientRect();
      const separator = getComputedStyle(label, '::before');
      return {
        centered: Math.abs(eq.left + eq.right - rect.left - rect.right) < 2,
        aligned: Math.abs(tag.right - rect.right) < 1 && eq.right <= tag.left + 1,
        divider: parseFloat(separator.height) > 0 && parseFloat(separator.borderLeftWidth) > 0,
        scrollable: body.scrollWidth > body.clientWidth,
      };
    }));
    assert.ok(layouts[0].centered);
    assert.ok(layouts.every(layout => layout.aligned && layout.divider));
    assert.ok(layouts[1].scrollable);

    const paste = async () => {
      await page.evaluate(() => { window.pasted = null; });
      await page.keyboard.press('Control+v');
      await page.waitForFunction(() => window.pasted);
      return page.evaluate(() => window.pasted);
    };
    // A click/keypress can finish before the browser commits the clipboard write.
    const copyFormula = async action => {
      await page.evaluate(() => { window.copyResult = null; });
      await action();
      await page.waitForFunction(() => window.copyResult);
      assert.equal(await page.evaluate(() => window.copyResult), '已复制公式');
    };
    await copyFormula(() => formulas.nth(2).click());
    const [html, xml] = await paste();
    const namespace = await page.evaluate(source => {
      const doc = new DOMParser().parseFromString(source, 'application/xml');
      return doc.querySelector('math > mrow > mfrac > msqrt')?.namespaceURI;
    }, xml);
    assert.equal(namespace, 'http://www.w3.org/1998/Math/MathML');
    for (const data of [html, xml]) {
      assert.match(data, /<math xmlns="http:\/\/www.w3.org\/1998\/Math\/MathML"/);
      assert.match(data, /<mfrac>/);
      assert.match(data, /<msqrt>/);
      assert.doesNotMatch(data, /katex|annotation|semantics/);
    }
    await copyFormula(() => formulas.nth(3).press('Enter'));
    assert.match((await paste())[0], /<mtable/);
    await copyFormula(() => formulas.nth(5).click());
    const [numberedHtml, numberedXml] = await paste();
    assert.match(numberedHtml, /<table[^>]*width="100%"/);
    assert.match(numberedHtml, /align="center"[^>]*><math/);
    assert.match(numberedHtml, /align="right"[^>]*><span[^>]*border-left/);
    assert.equal(numberedHtml.match(/\(2\.1\)/g)?.length, 1);
    assert.equal(numberedHtml.match(/<mtable/g)?.length, 1);
    assert.match(numberedXml, /<mo>#<\/mo><mtext>\(2\.1\)<\/mtext>/);
    await page.evaluate(() => {
      const root = document.querySelector('.prose-chat');
      const range = document.createRange();
      range.setStart(root.querySelector('p').firstChild, 1);
      range.setEnd(root.querySelector('.katex-html .mathnormal').firstChild, 1);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
    });
    await page.keyboard.press('Control+c');
    const [part, plain] = await paste();
    assert.match(part, /<msup>/);
    assert.equal(plain, '文 x^2');

    await page.evaluate(() => window.getSelection().selectAllChildren(document.querySelector('.prose-chat')));
    await page.keyboard.press('Control+c');
    const [mixed, selected] = await paste();
    assert.equal(mixed.match(/<math /g)?.length, 7);
    assert.equal(mixed.match(/align="right"/g)?.length, 2);
    assert.equal(mixed.match(/（3）/g)?.length, 1);
    assert.doesNotMatch(mixed, /katex|annotation|<button|<svg|复制/);
    assert.match(selected, /正文 x\^2 和 a\+b。/);
    assert.match(selected, /价格 \$5–\$10/);
    assert.match(selected, /const example/);

    await page.getByRole('button', { name: '复制输出' }).click();
    await page.locator('[aria-label="已复制"]').waitFor();
    const [whole, markdown] = await paste();
    assert.equal(whole.match(/<math /g)?.length, 7);
    assert.equal(whole.match(/align="right"/g)?.length, 2);
    assert.equal(markdown, content);
    assert.equal(await formulas.locator('annotation').count(), 7);

    await page.getByRole('button', { name: '复制', exact: true }).click();
    await page.locator('.prose-chat button').filter({ hasText: '已复制' }).waitFor();
    assert.equal((await paste())[1], 'const example = "$var$";');
    assert.deepEqual(errors, []);
    await page.close();
  }
});
