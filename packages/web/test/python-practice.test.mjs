import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const vite = await createServer({
  root: fileURLToPath(new URL('../', import.meta.url)),
  configFile: false,
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
});
const {
  PYTHON_EXERCISE_REQUEST,
  listPythonQuestions,
  questionPosition,
  readPythonDraft,
  writePythonDraft,
} = await vite.ssrLoadModule('/src/lib/python-practice.ts');
test.after(() => vite.close());

const message = (id, role, content, status = 'done') => ({ id, role, content, status });

test('question discovery requires a completed assistant answer and accepts the request pair', () => {
  const questions = listPythonQuestions([
    message('u1', 'user', PYTHON_EXERCISE_REQUEST),
    message('a1', 'assistant', '【Python 练习】\n统计字符'),
    message('u2', 'user', '普通问题'),
    message('a2', 'assistant', '【Python 练习】未完成', 'streaming'),
    message('u3', 'user', PYTHON_EXERCISE_REQUEST),
    message('a3', 'assistant', '模型没有使用标题'),
  ]);
  assert.deepEqual(questions.map(q => q.id), ['a1', 'a3']);
});

test('selection falls back to the latest loaded question after history is evicted', () => {
  const questions = [message('a1', 'assistant', '【Python 练习】1'), message('a2', 'assistant', '【Python 练习】2')];
  assert.equal(questionPosition(questions, ''), 1);
  assert.equal(questionPosition(questions, 'a1'), 0);
  assert.equal(questionPosition(questions, 'evicted'), 1);
  assert.equal(questionPosition([], 'evicted'), -1);
});

test('drafts remain available when sessionStorage is unavailable', () => {
  const key = 'test-python-draft-' + Date.now();
  writePythonDraft(key, 'print(42)');
  assert.equal(readPythonDraft(key), 'print(42)');
  assert.equal(readPythonDraft(key + '-missing', '# fallback'), '# fallback');
});
