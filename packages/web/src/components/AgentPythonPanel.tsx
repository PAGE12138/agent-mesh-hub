import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Code2, Lightbulb, Play, Square, X } from 'lucide-react';
import type { ChatMessageRecord, StudyRun } from '@agenthub/shared';
import { api } from '../api';
import { Button } from './ui/primitives';
import { PythonEditor } from './PythonEditor';
import {
  PYTHON_EXERCISE_REQUEST,
  listPythonQuestions,
  questionPosition,
  readPythonDraft,
  writePythonDraft,
} from '../lib/python-practice';

type Props = {
  chatId: string;
  messages: ChatMessageRecord[];
  busy: boolean;
  send: (text: string) => Promise<void>;
  close: () => void;
};

export function AgentPythonPanel({ chatId, messages, busy, send, close }: Props) {
  const questions = useMemo(() => listPythonQuestions(messages), [messages]);
  const selectionKey = 'ovis-python:' + chatId + ':selection';
  const [selected, setSelected] = useState(() => {
    return readPythonDraft(selectionKey);
  });
  function select(id: string) {
    setSelected(id);
    writePythonDraft(selectionKey, id);
  }
  const current = questionPosition(questions, selected);
  const question = questions[current];
  useEffect(() => {
    if (selected && current >= 0 && questions[current]?.id !== selected) select('');
  }, [current, questions, selected]);
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  async function submit(text: string) {
    if (sending) return;
    setSending(true);
    setError('');
    try {
      await send(text);
      if (text === PYTHON_EXERCISE_REQUEST) select('');
      else if (!window.matchMedia('(min-width: 1024px)').matches) close();
    } catch (e) { setError((e as Error).message); }
    finally { setSending(false); }
  }
  const draftKey = 'ovis-python:' + chatId + ':' + (question?.id || 'free');
  return (
    <aside aria-label="Python 答题区" className="absolute inset-0 z-10 flex min-h-0 min-w-0 flex-col gap-3 overflow-y-auto border-l border-[var(--ovis-divider)] bg-[var(--ovis-rail)] p-3 lg:static lg:w-[45%] lg:max-w-2xl lg:shrink-0 lg:p-4">
      <header className="flex shrink-0 items-center justify-between gap-1">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-zinc-100"><Code2 className="h-4 w-4 text-sky-400" />Python 答题区</h2>
        <div className="flex items-center gap-1">
          <Button size="sm" disabled={busy || sending} onClick={() => void submit(PYTHON_EXERCISE_REQUEST)}>{busy || sending ? '等待回复' : question ? '再出一题' : '请 Agent 出题'}</Button>
          <Button size="sm" variant="ghost" aria-label="收起答题区" onClick={close}><X className="h-4 w-4" /></Button>
        </div>
      </header>
      {questions.length > 0 && (
        <div className="flex shrink-0 items-center gap-1 text-xs text-zinc-400">
          <Button size="sm" variant="ghost" aria-label="上一题" disabled={current <= 0}
            onClick={() => current > 0 && select(questions[current - 1].id)}><ChevronLeft className="h-4 w-4" /></Button>
          {question ? '第 ' + (current + 1) + ' / ' + questions.length + ' 题' : '自由练习'}
          <Button size="sm" variant="ghost" aria-label="下一题" disabled={current >= questions.length - 1}
            onClick={() => current < questions.length - 1 && select(questions[current + 1].id)}><ChevronRight className="h-4 w-4" /></Button>
          {question && <Button size="sm" variant="ghost" className="ml-auto" onClick={() => select('free')}>自由练习</Button>}
        </div>
      )}
      {question && <details open key={question.id} className="shrink-0 text-sm text-zinc-200">
        <summary className="cursor-pointer text-xs text-sky-400">题目与样例</summary>
        <div className="mt-2 max-h-[22dvh] overflow-y-auto whitespace-pre-wrap break-words leading-relaxed">{question.content.replace('【Python 练习】', '').trim()}</div>
      </details>}
      {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
      <Answer key={draftKey} draftKey={draftKey} chatId={chatId} question={question?.content} busy={busy || sending} submit={submit} />
    </aside>
  );
}

function Answer({ draftKey, chatId, question, busy, submit }: {
  draftKey: string; chatId: string; question?: string; busy: boolean; submit: (text: string) => Promise<void>;
}) {
  function saved(key: string) {
    return readPythonDraft(key);
  }
  const [source, code] = useState(() => saved(draftKey));
  const [stdin, input] = useState(() => saved(draftKey + ':input'));
  const [result, output] = useState<StudyRun>();
  const [error, setError] = useState('');
  const [running, setRunning] = useState(false);
  const ctrl = useRef<AbortController | null>(null);
  useEffect(() => () => ctrl.current?.abort(), []);
  function change(value: string, isInput = false) {
    (isInput ? input : code)(value);
    writePythonDraft(draftKey + (isInput ? ':input' : ''), value);
    output(undefined);
    setError('');
  }
  async function run() {
    if (ctrl.current || !source.trim()) return;
    const controller = new AbortController();
    ctrl.current = controller;
    setRunning(true);
    setError('');
    output(undefined);
    try {
      const response = await api.runPythonAnswer(chatId, source, stdin, controller.signal);
      if (!controller.signal.aborted) output(response.result);
    } catch (e) {
      if (!controller.signal.aborted) setError((e as Error).message);
    } finally { setRunning(false); ctrl.current = null; }
  }
  function review(hint: boolean) {
    const fence = '`'.repeat(Math.max(3, ...(source.match(/`+/g) || []).map(s => s.length + 1)));
    const text = [
      hint ? '请根据我的 Python 草稿只给一步提示，不给完整答案。' : '请批改我的 Python 答案，指出正确性、边界情况和改进方向，先不要代写。',
      '只分析下面的材料，不执行代码、不修改文件。',
      question ? '题目：' + question.slice(0, 4000) : '请结合当前对话中的练习。',
      source && fence + 'python\n' + source + '\n' + fence,
      stdin && '测试输入：\n' + stdin,
      result && 'Hub 试跑结果（退出码 ' + (result.exit_code ?? '—') + '）：\n' + (result.stdout + result.stderr).slice(0, 3000),
    ].filter(Boolean).join('\n\n');
    void submit(text);
  }
  return <>
    <div className="flex shrink-0 items-center justify-between text-xs text-zinc-400">
      <span className="font-mono-code">main.py</span>
      <Button size="sm" disabled={!source.trim()} title="Hub 试跑 · Ctrl / ⌘ + Enter"
        onClick={() => running ? ctrl.current?.abort() : void run()}>
        {running ? <Square className="h-3 w-3" /> : <Play className="h-3 w-3" />}{running ? '停止' : '运行'}
      </Button>
    </div>
    <PythonEditor className="min-h-44 flex-1" value={source} change={change} readOnly={running} run={run} />
    <textarea className="font-mono-code min-h-14 shrink-0 resize-y rounded-xl border border-[var(--ovis-divider)] bg-[var(--ovis-canvas)] p-2 text-sm text-zinc-200"
      rows={2} aria-label="测试输入" maxLength={4000} placeholder="测试输入 · 每行一次 input()" value={stdin}
      readOnly={running} onChange={e => change(e.target.value, true)} />
    {(error || result) && <div role="status" className="max-h-[21dvh] shrink-0 overflow-auto rounded-xl bg-[var(--ovis-tonal)] p-3 text-xs">
      {result && <div className="mb-1 text-zinc-400">{result.timedOut ? '运行超时' : result.exit_code === 0 ? '运行完成' : '运行出错'} · 退出码 {result.exit_code ?? '—'}</div>}
      {result && <pre className="whitespace-pre-wrap break-all text-zinc-200">{result.stdout || (!result.stderr && '无输出')}</pre>}
      <pre className="whitespace-pre-wrap break-all text-red-400">{error || result?.stderr}</pre>
    </div>}
    <footer className="flex shrink-0 items-center justify-between gap-2">
      <Button variant="ghost" disabled={busy || running} onClick={() => review(true)}><Lightbulb className="h-4 w-4" />给个提示</Button>
      <Button variant="primary" disabled={busy || running || !source.trim()} onClick={() => review(false)}>提交批改</Button>
    </footer>
  </>;
}
