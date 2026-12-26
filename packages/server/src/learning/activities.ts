import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { StudyAction, StudyExercise, StudyOverview } from '@agenthub/shared';
import type { StudyContext, StudySession, TaskItem } from './types.js';
import { Phase } from './types.js';

const key = z.string().min(1).max(80);
export const runInput = z.object({ key, source: z.string().min(1).max(16000) }).strict();
export const studyInput = z.union([
  z.object({
    kind: z.enum(['submit', 'hint']), key, answer: z.string().max(16000),
    prediction: z.string().max(2000).optional(), explanation: z.string().max(2000).optional(),
  }).strict().refine(a => a.kind === 'hint' || !!a.answer.trim()),
  z.object({ kind: z.literal('quiz'), key, answers: z.array(z.string().trim().min(1).max(2000)).min(1).max(5) }).strict(),
  z.object({ kind: z.literal('targeted') }).strict(),
]);

// The client selects a frozen activity. Never accept a function name, test
// case, solution, grade, or disk path from an editor form.
const fingerprint = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 24);
export function exercise(c: StudyContext, task: TaskItem): StudyExercise {
  const requirements = task.kind === 'algorithm' ? ['分析时间与额外空间复杂度并解释原因']
    : task.requirement ? [task.requirement] : c.acceptance;
  const item = {
    id: task.id, prompt: task.text, format: task.format ?? 'python',
    fn: task.fn, examples: task.cases, requirements,
  };
  return { ...item, key: fingerprint([c.day, item]), done: task.done };
}

export function selectedExercise(s: StudySession, c: StudyContext, key: string) {
  const task = s.tasks.find(t => exercise(c, t).key === key);
  if (!task || s.phase === Phase.QUIZZING || s.phase === Phase.DAILY_REPORT) {
    throw new Error('当前练习已变化，请刷新学习进度');
  }
  return task;
}

export function currentQuiz(s: StudySession): StudyOverview['quiz'] {
  if (s.phase !== Phase.QUIZZING) return;
  return {
    key: s.quizId || fingerprint([s.started, s.quiz]),
    passMark: s.passMark ?? 80,
    questions: s.quiz.map(({ prompt, points }, i) => ({ prompt, points, answer: s.answers[i + 1] ?? '' })),
    source: s.inline?.source,
  };
}

export function actionText(action: StudyAction) {
  if (action.kind === 'targeted') return '针对最近失分项进行复练';
  if (action.kind === 'quiz') return '提交测评\n\n' + action.answers.map((a, i) => (i + 1) + '. ' + a).join('\n');
  if (action.kind === 'hint') return '请结合我的草稿，给我一个提示。';
  return ['提交练习', action.answer, action.prediction && '预测：' + action.prediction,
    action.explanation && '解释：' + action.explanation].filter(Boolean).join('\n');
}
