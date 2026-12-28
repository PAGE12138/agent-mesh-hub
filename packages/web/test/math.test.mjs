import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

const vite = await createServer({
  root: fileURLToPath(new URL('../', import.meta.url)),
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
});
after(() => vite.close());
const { MarkdownView } = await vite.ssrLoadModule('/src/components/MarkdownView.tsx');
const { hasRichMarkdown } = await vite.ssrLoadModule('/src/components/ChatMessageBlocks.tsx');
const render = (content, streaming = false) => renderToStaticMarkup(createElement(MarkdownView, { content, streaming }));

test('inline and display math in Chinese retain the same structure while streaming', () => {
  const content = String.raw`设$x_i$，则\(a^2+b^2=c^2\)。

$$\frac{1}{2}$$

\[\sqrt{x}\]

$$
\begin{pmatrix}1 & 2 \\ 3 & 4\end{pmatrix}
$$`;
  for (const streaming of [true, false]) {
    const html = render(content, streaming);
    assert.equal(html.match(/title="复制公式到 Word"/g)?.length, 5);
    assert.equal(html.match(/class="katex-display"/g)?.length, 3);
    for (const tag of ['msub', 'msup', 'mfrac', 'msqrt', 'mtable']) assert.ok(html.includes('<' + tag));
    assert.doesNotMatch(html, /katex-error/);
  }
});

test('prices, escapes, code samples and unfinished expressions stay literal', () => {
  assert.equal(hasRichMarkdown('价格 $5–$10 或 $5 和 $10'), false);
  assert.equal(hasRichMarkdown('结果为$x^2$。'), true);
  const content = [
    '价格 $5–$10 或 $5 和 $10，\\$x\\$。待补全 $y',
    '', '`$x$` 和 `\\(a\\)`', '', '~~~text', '$$x$$', '\\[a\\]', '~~~',
    '', '```js', 'const sample = "$b$";',
  ].join('\n');
  const html = render(content, true);
  assert.doesNotMatch(html, /katex|<math/);
  assert.match(html, /价格 \$5–\$10 或 \$5 和 \$10，\$x\$。待补全 \$y/);
});

test('tables, mixed dollars and an invalid equation preserve the valid copy targets', () => {
  const html = render(String.raw`价格 $5 和 $10，公式 $x+y$ 与 $z$。

| a | b |
|---|---|
| $r$ | \(s\) |

$\frac{1}{$`);
  assert.match(html, /<table>/);
  assert.match(html, /katex-error/);
  assert.deepEqual([...html.matchAll(/<annotation[^>]*>([^<]*)<\/annotation>/g)].map(m => m[1]), ['x+y', 'z', 'r', 's']);
  assert.equal(html.match(/title="复制公式到 Word"/g)?.length, 4);
});
