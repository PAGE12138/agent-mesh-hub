import { randomUUID } from 'node:crypto';
import type { StudyAction, StudyOverview } from '@agenthub/shared';
import type { HubStore } from '../db/store.js';
import { assignments, formatReport, issueFor, makeQuiz, reportFor, showQuiz, tasksFor } from './assessment.js';
import { coach, composeQuiz, configuredTutor, evaluateQuiz, type TutorModel } from './model.js';
import { currentQuiz, exercise, selectedExercise } from './activities.js';
import { snapshot } from './progress.js';
import { studyTools } from './tools.js';
import { Phase, type RunResult, type StudyContext, type StudySession, type TaskItem } from './types.js';

const active = new Set<string>();

function resume(previous: StudySession | undefined, c: StudyContext): StudySession {
  if (previous?.phase === Phase.QUIZZING && previous.day !== c.day) {
    throw new Error('测评期间档案天数已变化，请先恢复 Day ' + previous.day + ' 的进度');
  }
  if (previous?.day === c.day) {
    if (previous.phase !== Phase.QUIZZING && previous.phase !== Phase.DAILY_REPORT) {
      const old = previous.tasks;
      previous.tasks = tasksFor(c).map(t => {
        const matched = old.find(x => x.kind === t.kind && x.text === t.text);
        return matched?.done ? { ...t, done: true, path: matched.path } : t;
      });
      previous.tasks.unshift(...old.filter(t => t.kind === 'guided'));
    }
    return previous;
  }
  return { phase: Phase.TEACHING, tutorProfileId: previous?.tutorProfileId, day: c.day, started: Date.now(), tasks: tasksFor(c),
    taught: [], mistakes: {}, runs: [], quiz: [], answers: {} };
}

export function overview(db: HubStore, root: string): StudyOverview {
  const c = studyTools(root, new AbortController().signal).get_current_progress();
  const s = resume(db.loadStudy(root), c);
  return { week: c.week, day: c.day, step: s.taught.at(-1) || c.step, phase: s.phase, lastScore: c.lastScore,
    hasPlan: Boolean(c.lesson.raw || c.route.length),
    tutor: configuredTutor(db, s.tutorProfileId)?.name ?? null, tutorProfileId: s.tutorProfileId,
    defaultTutor: configuredTutor(db)?.name ?? null, quiz: currentQuiz(s),
    exercises: s.phase === Phase.DAILY_REPORT ? [] : s.tasks.map(t => exercise(c, t)),
    pending: s.tasks.filter(t => !t.done).map(t => t.id + ' · ' + t.text),
    difficulties: [...new Set([...Object.keys(s.mistakes), ...c.difficulties])], warnings: c.warnings };
}

export function setTutor(db: HubStore, root: string, profileId?: string) {
  if (active.has(root)) throw new Error('请等待当前学习任务结束');
  if (profileId && !configuredTutor(db, profileId)) throw new Error('请选择配置了地址和模型的导师');
  const s = db.loadStudy(root) ?? resume(undefined, studyTools(root, new AbortController().signal).get_current_progress());
  s.tutorProfileId = profileId;
  db.saveStudy(root, s);
}

export async function tryExercise(db: HubStore, root: string, key: string, source: string, signal: AbortSignal) {
  if (active.has(root)) throw new Error('学习目录忙碌中，请稍后试跑');
  active.add(root);
  try {
    const tools = studyTools(root, signal);
    const c = tools.get_current_progress();
    const task = selectedExercise(resume(db.loadStudy(root), c), c, key);
    if (task.format === 'text') throw new Error('本题只需文字作答');
    return (await tools.run_inline_code(source, c.week, c.tree, task)).result;
  } finally { active.delete(root); }
}

function hintFor(text: string) {
  if (/字符串|列表|TypeError|list|str\b/i.test(text)) return '字符串是一串不可变字符，列表存放可替换的元素。先检查运算符两边的类型。';
  if (/优先级|加法|乘法/.test(text)) return '乘除先于加减，括号能改变顺序。先圈出第一个被计算的子表达式。';
  if (/csv|文件/i.test(text)) return '相对路径从工作目录开始解析。逐行读可以避免把全部数据同时放进内存，注意文件编码。';
  if (/索引|IndexError/.test(text)) return '索引从零开始，空列表没有第一个元素。先比较索引和长度。';
  if (/循环|遍历/.test(text)) return '每轮只访问一个元素，序列耗尽或主动跳出才停止。用两项输入手推一次。';
  if (/字典|dict/i.test(text)) return '字典按键取值，同一键再次赋值会覆盖旧值。先列出每次更新后的键。';
  return '实际运行后分别核对标准输出、标准错误和退出码。先记录输入，再解释一步操作如何改变它。';
}

const wantsAnswer = /(?:直接|完整|给我|告诉我|代写|照抄|发我|求).{0,14}(?:答案|解法|写完|实现|写一)|(?:帮我|替我|直接|完整|给我|发我).{0,8}(?:写|实现|补全)|完整代码|给我代码|答案(?:给我|是什么)|^(?:答案|代写)|(?:solution|give me the code)/i;
const wantsQuiz = /今天(?:就到这|结束)|今日结束|结束(?:今天|学习)|收工|^(?:请)?(?:当日|开始|进入|来个|给我|做个)?(?:测评|测试|小测|日测)[吧一下。！!]*$|测试我|考考我|再测一次|(?:来|出|做|开始|给我).{0,8}(?:小测|测评|测试题|个测试)/;
const wantsReview = /写完|完成了|已完成|做完|做好了|做对|交作业|检查(?:代码|作业)|运行验证|\.py\b/i;
const wantsTask = /布置|出题|出(?:一|两|几|个|道|点){1,3}.{0,6}题|(?:来|做|给我|开始|想|换).{0,6}(?:练习|算法题)|^(?:今日)?(?:练习|作业|待办|算法题|自己做)$/;
const refusal = '独立练习需要你自己完成。我可以给一个提示，或检查你写的代码。';
const fence = (v: string) => '\n```text\n' + (v.trimEnd() || '（空）').replace(/```/g, '｀｀｀') + '\n```';
function evidence(run: RunResult) {
  return '**实际运行**　`' + run.path.replace(/`/g, '') + '` · exit_code ' + (run.exit_code ?? '中断') +
    '\n\nstdout' + fence(run.stdout) + '\n\nstderr' + fence(run.stderr);
}

function scriptPath(message: string, c: StudyContext, s: StudySession) {
  const explicit = message.replace(/(?:代码|路径|文件)(?:在|是|为)/g, ' ')
    .match(/(?:^|[\s：:，,`"'在是])([^\s：:，,`"']{1,395}?\.py)(?=$|[\s，。；,;`"'])/i)?.[1];
  if (explicit) {
    const file = explicit.replace(/^\.\//, '');
    return /^(?:day\d+\/|[^/]+$)/i.test(file) ? 'week' + c.week + '/' + file : file;
  }
  if (/\.py/i.test(message)) return;
  const choices = c.tree.filter(f => f.startsWith('week' + c.week + '/') && f.endsWith('.py'));
  const today = choices.filter(f => f.includes('/day' + ((c.day - 1) % 7 + 1) + '/'));
  return today.length === 1 ? today[0] : (!s.inline && s.runs.at(-1)?.path) || (choices.length === 1 ? choices[0] : undefined);
}

function reviewIssue(task: TaskItem | undefined, c: StudyContext, message: string, run: RunResult,
  source: string, verified?: boolean, form?: Extract<StudyAction, { kind: 'submit' | 'hint' }>) {
  if (run.exit_code !== 0) return issueFor(run);
  const predicted = /(?:预测|预期|预计)(?:输出|结果)?(?:是|为)?[：:\s]*([^\n，；。]+)/;
  const prediction = form ? form.prediction?.trim() : (message.match(predicted) ?? source.match(/#\s*(?:预测|预期|预计)(?:输出|结果)?(?:是|为)?[：:\s]*([^\n，；。]+)/))?.[1]?.trim();
  const output = run.stdout.split('OVIS_CASES=')[0].trim();
  if (task?.cases) {
    const expected = JSON.stringify(task.cases.map(k => k.expected));
    if (!run.stdout.trim().endsWith('OVIS_CASES=' + expected)) return '算法用例不符，请手推第一组与空列表';
    if (!/时间.{0,12}O\(.{1,30}?\)/i.test(message) || !/空间.{0,12}O\(.{1,30}?\)/i.test(message)) {
      return '用例吻合，还需说明时间与额外空间复杂度';
    }
    if (!/因为|由于|每个|遍历|循环|递归/.test(message)) return '解释循环次数与额外存储的关系';
    return;
  }
  if (prediction && prediction !== (output || '空')) return '预测与实际输出不一致，请检查运算顺序和数据类型';
  const target = task?.kind === 'guided' ? undefined : c.acceptance.join('\n').match(/(?:应输出|预期输出|输出应为|输出)[：:\s]+`?([^\n`，；。]+)/)?.[1]?.trim();
  if (target && output !== target) return '输出未达到讲义验收值';
  if (!source.replace(/#.*$/gm, '').trim() || !output && !/\bassert\b/.test(source)) return '没有可核对的实际输出或断言';
  if (verified === false) return '代码或复述尚未符合讲义验收，请对照原标准逐项说明';
  const explained = form ? !!form.explanation?.trim() : /(?:因为|原理|解释|复述|所以|由于)[：:]?.{5,}/.test(message);
  if (!explained || (!verified && !(target && prediction))) {
    return '运行成功，尚需明确验收值、预测和原理复述；开放题需配置导师模型核验';
  }
}

function remember(s: StudySession, run: RunResult) {
  s.runs = [...s.runs.slice(-9), { ...run, stdout: run.stdout.slice(0, 2000), stderr: run.stderr.slice(-2000) }];
}

function takeAnswers(s: StudySession, text: string) {
  const numbered = [...text.matchAll(/(?:^|\n)\s*(?:第\s*)?([1-5])\s*(?:题|[.．、:：)）])\s*/g)];
  for (const [i, match] of numbered.entries()) {
    const answer = text.slice(match.index! + match[0].length, numbered[i + 1]?.index).trim();
    if (answer && Number(match[1]) <= s.quiz.length) s.answers[match[1]] = answer.slice(0, 2000);
  }
}

type Advice = NonNullable<Awaited<ReturnType<typeof coach>>>;

function teachWith(s: StudySession, advice: Advice, replace: boolean) {
  const generated = advice.exercise;
  const current = s.tasks.find(t => t.kind === 'guided');
  let task = current?.done ? undefined : current;
  if (generated && (replace || !task)) {
    task = { id: '随堂题', kind: 'guided', done: false, text: generated.prompt, format: generated.format,
      requirement: generated.requirement };
    s.tasks = [task, ...s.tasks.filter(t => t.kind !== 'guided')];
  }
  return [advice.principle, advice.hint, task && '**随堂题**　' + task.text + '\n\n' + task.requirement].filter(Boolean).join('\n\n');
}

function localLesson(c: StudyContext, step: string, message: string) {
  const concept = hintFor(message + ' ' + step + ' ' + c.lesson.title);
  const example = c.lesson.examples.slice(0, 5).join('\n').trim();
  return ['**用途**　Week ' + c.week + ' · Day ' + c.day + '　' + (c.goal || c.lesson.title),
    '**原理与知识点**　' + concept, example && '**讲义示例**' + fence(example),
    '**操作指引**　' + step, '**自己做**　打开答题区，先预测运行结果，再试跑并解释差异。'].filter(Boolean).join('\n\n');
}

export async function tutorTurn(db: HubStore, root: string, message: string, signal: AbortSignal,
  progress: (title: string, content?: string) => void, tools = studyTools(root, signal),
  action?: StudyAction, model: TutorModel | undefined = configuredTutor(db, db.loadStudy(root)?.tutorProfileId)) {
  if (active.has(root)) throw new Error('同一学习目录正在处理另一条消息');
  active.add(root);
  try {
    signal.throwIfAborted();
    progress('读取讲义与学习档案');
    const c = tools.get_current_progress();
    const last = db.loadStudy(root);
    if (!action && last?.phase === Phase.DAILY_REPORT && last.report && !message.includes('再测一次') &&
        (wantsQuiz.test(message) || /报告|^\s*\d[.、：:]/.test(message))) return formatReport(last.report);
    const s = resume(last, c);
    const persist = () => { signal.throwIfAborted(); db.saveStudy(root, s); };
    const finish = (body: string) => {
      if (s.phase !== Phase.QUIZZING) {
        s.dialogue = [...(s.dialogue ?? []).slice(-5), { learner: message.slice(0, 1600), tutor: body.slice(-2400) }];
      }
      persist();
      const alerts = c.warnings.filter(w => w.startsWith('AI ') || (!model && w.startsWith('README.md')));
      return body + (alerts.length ? '\n\n> ' + alerts.join(' · ') : '');
    };
    if (action?.kind === 'quiz' && currentQuiz(s)?.key !== action.key) throw new Error('测评已变化或已交卷，请刷新学习进度');
    if (action?.kind === 'targeted') {
      const report = s.phase === Phase.DAILY_REPORT ? s.report : undefined;
      if (!report?.difficulties.length) throw new Error('当前没有可复练的卡点');
      const focus = report.difficulties.slice(0, 3).join('；');
      s.started = Date.now();
      s.taught = [...s.taught.slice(-4), '针对性复练：' + focus];
      s.answers = {};
      s.quiz = [];
      s.runs = [];
      delete s.inline;
      delete s.report;
      s.phase = Phase.ASSIGNING;
      progress('围绕失分项生成复练题');
      const advice = await coach(c, s, '请围绕学员最近的失分项生成一道循序渐进的新练习。失分项：' + focus,
        signal, { mode: 'assign', task: undefined }, model);
      if (advice?.exercise) return finish(teachWith(s, advice, true));
      s.phase = Phase.TEACHING;
      return finish('本次复练聚焦：' + focus + '\n\n' + localLesson(c, focus, focus));
    }
    const form = action && action.kind !== 'quiz' ? action : undefined;
    const selected = form ? selectedExercise(s, c, form.key) : undefined;
    const ask = !action && wantsAnswer.test(message);
    if (s.phase === Phase.QUIZZING) {
      if (ask) return finish(refusal + ' 请先独立作答。\n\n' + showQuiz(s));
      if (action?.kind === 'quiz') {
        if (s.quiz.length !== action.answers.length) throw new Error('答题数量与本次测评不符');
        s.answers = Object.fromEntries(action.answers.map((answer, i) => [i + 1, answer]));
      } else takeAnswers(s, message);
      if (!s.quiz.every((_, i) => s.answers[i + 1])) return finish('测评尚未评分，先完成本次答题。\n\n' + showQuiz(s));
      // Retain answers even if an interpreter or model is temporarily unavailable.
      persist();
      const before = snapshot(root);
      let rerun: RunResult | undefined;
      if (s.quiz.some(q => q.kind === 'run')) {
        progress('重新运行测评代码');
        const path = s.runs.at(-1)!.path;
        try {
          rerun = s.inline ? (await tools.run_inline_code(s.inline.source, s.inline.week, c.tree)).result
            : (await tools.run_learner_code(path, c.tree)).result;
        } catch {
          signal.throwIfAborted();
          if (s.answers[1] !== '跳过') throw new Error('无法复跑，测评未提交。修复后重交，或跳过第 1 题。');
          rerun = { path, exit_code: null, timedOut: false, stdout: '', stderr: '未验证，按跳过计零分' };
        }
      }
      progress('逐题批改');
      const evaluations = await evaluateQuiz(s, signal, model);
      signal.throwIfAborted();
      s.report = reportFor(s, c, rerun, evaluations);
      s.dialogue = [...(s.dialogue ?? []).slice(-5), {
        learner: '完成当日测评', tutor: JSON.stringify(s.report.grading).slice(0, 2400),
      }];
      s.phase = Phase.DAILY_REPORT;
      progress('核对评分并写入档案');
      tools.record_daily_assessment(s, before, persist);
      return formatReport(s.report) + (rerun ? '\n\n' + evidence(rerun) : '');
    }
    if (s.phase === Phase.DAILY_REPORT) {
      s.started = Date.now();
      s.taught = [];
      s.answers = {};
      s.quiz = [];
      s.runs = [];
      s.mistakes = {};
      delete s.inline;
      delete s.report;
      s.phase = Phase.TEACHING;
    }
    if (ask) return finish(refusal + '\n\n' + hintFor(c.step + c.lesson.title));
    if (!model && !c.lesson.raw && !c.route.length && !form) {
      return finish('当前没有课程讲义。请点击右上角「四格图标 → 选择 AI 导师」，然后告诉我你想学的主题和已有基础。');
    }
    if (!form && wantsQuiz.test(message)) {
      s.phase = Phase.QUIZZING;
      const mark = c.lesson.rubric.join(' ').match(/(?:通过线|及格线|达标线|至少(?=\s*\d{1,3}\s*分))[：: ]*(\d{1,3})(?!\d)/);
      s.passMark = mark && +mark[1] > 0 && +mark[1] <= 100 ? +mark[1] : 80;
      s.quizId = randomUUID();
      progress('根据本次学习内容出题');
      const questions = await composeQuiz(c, s, message, signal, model);
      if (!questions && !c.lesson.raw && !c.route.length) throw new Error('AI 出题失败，请检查导师配置后重试。');
      s.quiz = makeQuiz(s, c, questions);
      return finish(showQuiz(s));
    }
    if (form?.kind === 'hint' && selected) {
      const advice = await coach(c, s, message, signal, { mode: 'hint', task: selected, answer: form.answer }, model);
      return finish(advice ? [advice.principle, advice.hint].join('\n\n') : hintFor(selected.text + c.step));
    }
    const pending = () => s.tasks.find(t => !t.done);
    if (selected?.format === 'text' && form) {
      s.phase = Phase.REVIEWING;
      progress('对照题目检查你的思路');
      const advice = await coach(c, s, message, signal, { mode: 'review', task: selected, answer: form.answer }, model);
      if (!advice) return finish('本题需要 AI 导师批改，暂未验收。请连接导师后重新提交。');
      if (advice.verified) { selected.done = true; s.phase = Phase.TEACHING; }
      else s.mistakes[selected.text] = (s.mistakes[selected.text] || 0) + 1;
      return finish((advice.verified ? '**本步已核验**' : '**再想一步**') + '\n\n' + advice.principle + '\n\n' + advice.hint);
    }
    if (form || (wantsReview.test(message) && !(model && /[?？]|为什么|怎么/.test(message) && !/\.py\b/.test(message)))) {
      s.phase = Phase.REVIEWING;
      const name = form ? '练习.py' : scriptPath(message, c, s);
      if (!name) return finish('请在答题区直接提交代码，或告诉我已有脚本的相对路径。尚未验证。');
      const id = !form && message.match(/\b[PA]\d+\b/i)?.[0]?.toUpperCase();
      const task = selected || (id ? s.tasks.find(t => t.id === id) : s.tasks.find(t => t.kind === 'practice' && !t.done));
      if (id && !task) return finish('未找到该待办编号。\n\n' + assignments(s, c));
      progress('运行 ' + name);
      const review = form ? await tools.run_inline_code(form.answer, c.week, c.tree, task)
        : await tools.run_learner_code(name, c.tree, task);
      signal.throwIfAborted();
      const run = review.result;
      s.inline = form ? { source: review.source, week: c.week } : undefined;
      remember(s, run);
      const actual = evidence(run);
      progress('核对真实输出与验收标准', actual);
      const explanation = form ? form.explanation || '' : message;
      const advice = await coach(c, s, form ? '预测：' + (form.prediction || '') + '\n解释：' + explanation : message,
        signal, { mode: 'review', task, review }, model);
      const issue = reviewIssue(task, c, explanation, run, review.source, advice?.verified, form);
      const feedback = advice && [advice.principle, advice.hint].join('\n\n');
      if (issue) {
        const count = s.mistakes[issue] = (s.mistakes[issue] || 0) + 1;
        const line = run.stderr.match(/(?:line |行号\s*)(\d+)/g)?.at(-1)?.match(/\d+/)?.[0];
        return finish(actual + '\n\n**' + (line ? '第 ' + line + ' 行 · ' : '') + issue + '**\n\n' +
          (feedback || (count >= 2 ? '换个角度。先画两列“操作前 / 操作后”，只跟踪一个元素，写出它的类型与值，再用空输入验证。'
            : hintFor(issue))) + '\n\n在答题区修改后可以再次提交。');
      }
      if (task) { task.done = true; task.path = name; }
      s.phase = Phase.TEACHING;
      const step = pending()?.text || '按验收标准复盘，准备当日测评';
      s.taught = [...s.taught.slice(-19), step];
      return finish(actual + '\n\n**本步已核验**\n\n' + (feedback || localLesson(c, step, message)));
    }
    const assign = wantsTask.test(message);
    s.phase = assign ? Phase.ASSIGNING : Phase.TEACHING;
    const step = s.taught.at(-1) || c.step;
    if (!s.taught.length) s.taught.push(step);
    progress(assign ? '准备练习' : '准备讲解');
    const advice = await coach(c, s, message, signal, { mode: assign ? 'assign' : 'teach',
      task: s.tasks.find(t => t.kind === 'guided' && !t.done) }, model);
    if (advice && (!assign || advice.exercise)) return finish(teachWith(s, advice, assign));
    if (!c.lesson.raw && !c.route.length) throw new Error('AI 导师未返回有效内容，请检查模型配置后重试。');
    return finish(assign ? assignments(s, c) : localLesson(c, step, message));
  } finally { active.delete(root); }
}
