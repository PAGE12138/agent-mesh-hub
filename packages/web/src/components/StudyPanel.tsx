import { useEffect, useRef, useState } from 'react';
import { Check, Lightbulb, Loader2, Play, X } from 'lucide-react';
import type { StudyAction, StudyExercise, StudyOverview, StudyRun } from '@agenthub/shared';
import { practiceFeedback, quizProgress } from '../lib/study-practice';
import { api } from '../api';
import { PythonEditor } from './PythonEditor';
import { Button } from './ui/primitives';

type Send = (action: StudyAction) => void;
type PanelProps = {
  workspaceId: string;
  overview: StudyOverview;
  busy: boolean;
  send: Send;
  close: () => void;
};

const field = 'w-full rounded-xl border border-[var(--ovis-card-border)] bg-[var(--ovis-canvas)] px-3 py-2.5 text-sm leading-relaxed text-zinc-100 outline-none placeholder:text-zinc-500 focus:border-[var(--ovis-active-bar)]';
const label = 'block space-y-1.5 text-xs font-medium text-zinc-400';

// One tab keeps its own unsent work across chat switches and reloads. Scope by
// activity, so a replacement question never inherits a previous answer.
function useDraft(key: string, initial: string) {
  const [value, setValue] = useState(() => {
    try { return sessionStorage.getItem(key) ?? initial; } catch { return initial; }
  });
  return [value, (next: string) => {
    setValue(next);
    try { sessionStorage.setItem(key, next); } catch { /* keep the in-memory draft */ }
  }] as const;
}

function RunOutput({ run, task, prediction }: { run: StudyRun; task: StudyExercise; prediction: string }) {
  const { output, cases, predictionMatches } = practiceFeedback(run, task.examples, prediction);
  return (
    <div role="status" className="space-y-2 break-words whitespace-pre-wrap rounded-xl bg-[var(--ovis-tonal)] p-3 text-xs">
      <div className="flex items-center justify-between gap-2 font-medium">
        <span className={run.exit_code === 0 ? 'text-sky-400' : 'text-red-400'}>
          {run.exit_code === 0 ? '运行完成' : run.timedOut ? '运行超时' : '运行出错'}
        </span>
        <span className="text-zinc-400">退出码 {run.exit_code ?? '—'}</span>
      </div>
      {predictionMatches !== undefined && (
        <p className={predictionMatches ? 'text-emerald-400' : 'text-amber-400'}>
          {predictionMatches ? '预测与输出一致' : '预测与输出不同'} · 你的预测　{prediction}
        </p>
      )}
      {cases && <>
        <p>样例通过 {cases.filter(c => c.passed).length} / {cases.length}</p>
        {cases.map((c, i) => !c.passed && (
          <div key={i} className="space-y-1 break-all rounded-lg bg-[var(--ovis-canvas)] p-2">
            <p className="text-amber-400">第 {i + 1} 组 · 输入 {JSON.stringify(c.input)}</p>
            <p>预期　{JSON.stringify(c.expected)}</p>
            <p>实际　{JSON.stringify(c.actual)}</p>
          </div>
        ))}
      </>}
      {(output || !cases) && <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all font-mono-code text-zinc-200">{output || '无输出'}</pre>}
      {run.stderr && <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all font-mono-code text-red-400">{run.stderr}</pre>}
    </div>
  );
}

function Editor({ task, workspaceId, busy, send }: Pick<PanelProps, 'workspaceId' | 'busy' | 'send'> & { task: StudyExercise }) {
  const prefix = 'ovis-study:' + workspaceId + ':' + task.key;
  const python = task.format === 'python';
  const [answer, setAnswer] = useDraft(prefix, task.fn ? 'def ' + task.fn + '(items):\n    ' : '');
  const [prediction, setPrediction] = useDraft(prefix + ':prediction', '');
  const [explanation, setExplanation] = useDraft(prefix + ':explanation', '');
  const [result, setResult] = useState<{ run: StudyRun; prediction: string }>();
  const [error, setError] = useState('');
  const [running, setRunning] = useState(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);

  const run = async () => {
    if (controller.current || !answer.trim()) return;
    const ctrl = new AbortController();
    controller.current = ctrl;
    setRunning(true);
    setResult(undefined);
    setError('');
    try {
      const { result } = await api.runExercise(workspaceId, task.key, answer, ctrl.signal);
      if (!ctrl.signal.aborted) setResult({ run: result, prediction });
    } catch (err) {
      if (!ctrl.signal.aborted) setError((err as Error).message);
    } finally { controller.current = null; setRunning(false); }
  };
  const change = (value: string) => {
    setAnswer(value);
    setResult(undefined);
    setError('');
  };
  const disabled = running || busy;
  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <h3 className="whitespace-pre-wrap break-words text-[15px] font-medium leading-relaxed text-zinc-100">{task.prompt}</h3>
        {task.fn && <code className="block text-sm text-sky-400">{task.fn}(items)</code>}
        {task.examples?.map((ex, i) => (
          <div key={i} className="font-mono-code text-xs text-zinc-300">{JSON.stringify(ex.input)} → {JSON.stringify(ex.expected)}</div>
        ))}
        {task.requirements.map((r, i) => <p key={i} className="whitespace-pre-wrap break-words text-[13px] leading-relaxed text-zinc-400">{r}</p>)}
      </div>
      {python ? <PythonEditor className="h-64" value={answer} readOnly={running} change={change}
        run={disabled ? undefined : () => void run()} /> : (
        <label className={label}>
          <span>我的回答</span>
          <textarea className={field} aria-label="我的回答" rows={6} maxLength={16000} value={answer}
            placeholder="用自己的话回答…" onChange={e => change(e.target.value)} />
        </label>
      )}
      {python && !task.fn && (
        <label className={label}>
          <span>预测输出</span>
          <textarea rows={1} maxLength={2000} className={field} placeholder="你觉得会输出什么？" value={prediction}
            onChange={e => setPrediction(e.target.value)} />
        </label>
      )}
      {python && (
        <div className="space-y-3">
          <Button disabled={disabled || !answer.trim()} onClick={() => void run()}>
            {running ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />} 运行
          </Button>
          {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
          {result && <RunOutput run={result.run} task={task} prediction={result.prediction} />}
          <label className={label}>
            <span>{task.fn ? '复杂度分析' : '我的思路'}</span>
            <textarea rows={2} maxLength={2000} className={field} value={explanation}
              placeholder={task.fn ? '时间 O(…)，空间 O(…)，因为…' : '为什么会得到这个结果？'}
              onChange={e => setExplanation(e.target.value)} />
          </label>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button variant="ghost" disabled={disabled} onClick={() => send({ kind: 'hint', key: task.key, answer })}>
          <Lightbulb className="h-4 w-4" /> 给个提示
        </Button>
        <Button variant="primary" disabled={disabled || !answer.trim()}
          onClick={() => send({ kind: 'submit', key: task.key, answer, prediction, explanation })}>
          {task.done ? '再次提交' : '提交练习'}
        </Button>
      </div>
    </div>
  );
}

type Quiz = NonNullable<StudyOverview['quiz']>;
function QuizForm({ workspaceId, quiz, busy, send }: Pick<PanelProps, 'workspaceId' | 'busy' | 'send'> & { quiz: Quiz }) {
  const prefix = 'ovis-study:' + workspaceId + ':' + quiz.key + ':';
  const [drafts, setDrafts] = useState(() => quiz.questions.map((_, i) => {
    try { return sessionStorage.getItem(prefix + i); } catch { return null; }
  }));
  const answers = quiz.questions.map((q, i) => drafts[i] ?? q.answer);
  const { answered, skipped, empty } = quizProgress(answers);
  const fields = useRef<(HTMLTextAreaElement | null)[]>([]);
  const [review, setReview] = useState(false);
  const jump = (index: number) => {
    fields.current[index]?.focus({ preventScroll: true });
    fields.current[index]?.scrollIntoView({ block: 'center' });
  };
  const change = (i: number, value: string) => {
    setReview(false);
    setDrafts(old => old.map((d, j) => i === j ? value : d));
    try { sessionStorage.setItem(prefix + i, value); } catch { /* in-memory only */ }
  };
  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between text-xs text-zinc-400">
        <span>通过线 {quiz.passMark} 分</span>
        <span className="tabular-nums text-sky-400">已答 {answered} / {answers.length} · 跳过 {skipped.length}</span>
      </div>
      <nav aria-label="测评题目" className="flex flex-wrap gap-2">
        {answers.map((_, i) => (
          <Button key={i} size="sm" variant={skipped.includes(i) ? 'danger' : 'secondary'}
            aria-label={'第 ' + (i + 1) + ' 题，' + (empty.includes(i) ? '未答' : skipped.includes(i) ? '已跳过' : '已答')}
            onClick={() => jump(i)}>
            {i + 1}{skipped.includes(i) ? ' 跳过' : !empty.includes(i) && <Check size={12} />}
          </Button>
        ))}
      </nav>
      {quiz.questions.map((q, i) => (
        <div key={i} className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-sky-400">第 {i + 1} 题 · {q.points} 分</span>
            {(empty.includes(i) || skipped.includes(i)) && (
              <Button variant="ghost" size="sm" onClick={() => change(i, skipped.includes(i) ? '' : '跳过')}>{skipped.includes(i) ? '恢复作答' : '跳过'}</Button>
            )}
          </div>
          <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-zinc-100">{q.prompt}</p>
          {!i && quiz.source && <pre className="max-h-48 overflow-auto rounded-xl bg-[var(--ovis-tonal)] p-3 font-mono-code text-xs text-zinc-200">{quiz.source}</pre>}
          <textarea ref={el => { fields.current[i] = el; }} onFocus={e => { if (skipped.includes(i)) e.target.select(); }} className={field} aria-label={'第 ' + (i + 1) + ' 题答案'} placeholder="写下答案…" rows={3}
            maxLength={2000} value={answers[i]} onChange={e => change(i, e.target.value)} />
        </div>
      ))}
      {empty.length > 0 && <Button className="w-full" onClick={() => jump(empty[0])}>继续第 {empty[0] + 1} 题</Button>}
      {review && skipped.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-300">
          <span>第 {skipped.map(i => i + 1).join('、')} 题跳过，计 0 分</span>
          <Button size="sm" onClick={() => jump(skipped[0])}>回去补答</Button>
        </div>
      )}
      <Button variant="primary" className="w-full" disabled={busy || !!empty.length}
        onClick={() => {
          if (skipped.length && !review) setReview(true);
          else send({ kind: 'quiz', key: quiz.key, answers });
        }}>{review ? '确认交卷' : '交卷'}</Button>
    </div>
  );
}

export function StudyPanel({ workspaceId, overview, busy, send, close }: PanelProps) {
  const { quiz, exercises } = overview;
  const selectionKey = 'ovis-study:' + workspaceId + ':selected:' + exercises[0]?.key;
  const [selected, select] = useDraft(selectionKey, '');
  const task = exercises.find(t => t.key === selected) ?? exercises.find(t => !t.done) ?? exercises[0];
  const scroll = useRef<HTMLDivElement>(null);
  useEffect(() => { scroll.current?.scrollTo(0, 0); }, [task?.key, quiz?.key]);
  return (
    <aside aria-label="答题区" className="absolute inset-0 z-10 flex min-h-0 min-w-0 flex-col border-l border-[var(--ovis-divider)] bg-[var(--ovis-rail)] lg:static lg:w-[42%] lg:max-w-[540px] lg:shrink-0">
      <div className="flex shrink-0 items-center justify-between border-b border-[var(--ovis-divider)] px-4 py-3">
        <h2 className="text-sm font-semibold text-zinc-100">{quiz ? '当日测评' : '练习'}{!quiz && <span className="ml-2 text-xs font-normal tabular-nums text-zinc-400">已通过 {exercises.filter(t => t.done).length} / {exercises.length}</span>}</h2>
        <Button size="sm" variant="ghost" aria-label="收起答题区" onClick={close}><X className="h-4 w-4" /></Button>
      </div>
      <div ref={scroll} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-5 sm:px-5">
        {quiz ? <QuizForm key={quiz.key} workspaceId={workspaceId} quiz={quiz} busy={busy} send={send} /> : task && (
          <>
            <div className="mb-5 flex flex-wrap gap-1.5">
              {exercises.map(item => (
                <Button size="sm" key={item.key} variant={task.key === item.key ? 'primary' : 'secondary'}
                  aria-pressed={task.key === item.key} title={item.prompt} onClick={() => select(item.key)}>
                  {item.done && <Check className="h-3 w-3" />}{item.id}
                </Button>
              ))}
            </div>
            <Editor key={task.key} workspaceId={workspaceId} task={task} busy={busy} send={send} />
          </>
        )}
      </div>
    </aside>
  );
}
