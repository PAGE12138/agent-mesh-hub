import type { StudyOverview } from '@agenthub/shared';
import type { HubStore } from '../db/store.js';
import { assignments, formatReport, issueFor, makeQuiz, reportFor, showQuiz, tasksFor } from './assessment.js';
import { coach } from './model.js';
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
    }
    return previous;
  }
  return { phase: Phase.TEACHING, day: c.day, started: Date.now(), tasks: tasksFor(c),
    taught: [], mistakes: {}, runs: [], quiz: [], answers: {} };
}

export function overview(db: HubStore, root: string): StudyOverview {
  const c = studyTools(root, new AbortController().signal).get_current_progress();
  const s = resume(db.loadStudy(root), c);
  return { week: c.week, day: c.day, step: s.taught.at(-1) || c.step, phase: s.phase, lastScore: c.lastScore,
    pending: s.tasks.filter(t => !t.done).map(t => t.id + ' · ' + t.text),
    difficulties: [...new Set([...Object.keys(s.mistakes), ...c.difficulties])], warnings: c.warnings };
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
const wantsQuiz = /今天(?:就到这|结束)|今日结束|结束(?:今天|学习)|收工|测评|测试我|出题|日测/;
const wantsReview = /写完|完成了|已完成|做完|做好了|做对|交作业|检查(?:代码|作业)|运行验证|\.py\b/i;
const wantsTask = /布置|练习|作业|待办|算法题|自己做/;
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
  return today.length === 1 ? today[0] : s.runs.at(-1)?.path || (choices.length === 1 ? choices[0] : undefined);
}

function reviewIssue(task: TaskItem | undefined, c: StudyContext, message: string, run: RunResult,
  source: string, verified?: boolean) {
  if (run.exit_code !== 0) return issueFor(run);
  const predicted = /(?:预测|预期|预计)(?:输出|结果)?(?:是|为)?[：:\s]*([^\n，；。]+)/;
  const prediction = (message.match(predicted) ?? source.match(/#\s*(?:预测|预期|预计)(?:输出|结果)?(?:是|为)?[：:\s]*([^\n，；。]+)/))?.[1]?.trim();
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
  const target = c.acceptance.join('\n').match(/(?:应输出|预期输出|输出应为|输出)[：:\s]+`?([^\n`，；。]+)/)?.[1]?.trim();
  if (target && output !== target) return '输出未达到讲义验收值';
  if (!source.replace(/#.*$/gm, '').trim() || !output && !/\bassert\b/.test(source)) return '没有可核对的实际输出或断言';
  if (verified === false) return '代码或复述尚未符合讲义验收，请对照原标准逐项说明';
  if (!/(?:因为|原理|解释|复述|所以|由于)[：:]?.{5,}/.test(message) || (!verified && !(target && prediction))) {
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

export async function tutorTurn(db: HubStore, root: string, message: string, signal: AbortSignal,
  progress: (title: string, content?: string) => void, tools = studyTools(root, signal)) {
  if (active.has(root)) throw new Error('同一学习目录正在处理另一条消息');
  active.add(root);
  try {
    signal.throwIfAborted();
    progress('读取讲义与学习档案');
    const c = tools.get_current_progress();
    const last = db.loadStudy(root);
    if (last?.phase === Phase.DAILY_REPORT && last.report &&
        (wantsQuiz.test(message) || /报告|^\s*\d[.、：:]/.test(message))) return formatReport(last.report);
    const s = resume(last, c);
    const persist = () => { signal.throwIfAborted(); db.saveStudy(root, s); };
    const finish = (body: string) => {
      persist();
      return body + (c.warnings.length ? '\n\n> ' + c.warnings.join(' · ') : '');
    };
    const ask = wantsAnswer.test(message);
    if (s.phase === Phase.QUIZZING) {
      if (ask) return finish(refusal + ' 请先独立作答。\n\n' + showQuiz(s));
      takeAnswers(s, message);
      if (!s.quiz.every((_, i) => s.answers[i + 1])) return finish('测评尚未评分，先完成本次答题。\n\n' + showQuiz(s));
      const before = snapshot(root);
      let rerun: RunResult | undefined;
      if (s.quiz.some(q => q.kind === 'run')) {
        progress('重新运行测评脚本');
        const path = s.runs.at(-1)!.path;
        try {
          rerun = (await tools.run_learner_code(path, c.tree)).result;
        } catch {
          signal.throwIfAborted();
          if (s.answers[1] !== '跳过') throw new Error('无法复跑，测评未提交。修复后重交，或第 1 题填“跳过”。');
          rerun = { path, exit_code: null, timedOut: false, stdout: '', stderr: '未验证，按跳过计零分' };
        }
      }
      signal.throwIfAborted();
      s.report = reportFor(s, c, rerun);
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
      delete s.report;
      s.phase = Phase.TEACHING;
    }
    if (ask) return finish(refusal + '\n\n' + hintFor(c.step + c.lesson.title));
    if (wantsQuiz.test(message)) {
      s.phase = Phase.QUIZZING;
      const mark = c.lesson.rubric.join(' ').match(/(?:通过线|及格线|达标线|至少(?=\s*\d{1,3}\s*分))[：: ]*(\d{1,3})(?!\d)/);
      s.passMark = mark && +mark[1] > 0 && +mark[1] <= 100 ? +mark[1] : 80;
      s.quiz = makeQuiz(s, c);
      return finish(showQuiz(s));
    }
    if (wantsReview.test(message)) {
      s.phase = Phase.REVIEWING;
      const name = scriptPath(message, c, s);
      if (!name) return finish('请指明本次脚本的相对路径，例如 `week1/day1/main.py`。尚未验证。');
      const id = message.match(/\b[PA]\d+\b/i)?.[0]?.toUpperCase();
      const task = id ? s.tasks.find(t => t.id === id) : s.tasks.find(t => t.kind === 'practice' && !t.done);
      if (id && !task) return finish('未找到该待办编号。\n\n' + assignments(s, c));
      progress('读取并运行 ' + name);
      const review = await tools.run_learner_code(name, c.tree, task);
      signal.throwIfAborted();
      const run = review.result;
      remember(s, run);
      const actual = evidence(run);
      progress('核对真实输出与验收标准', actual);
      const advice = await coach(c, s, message, signal, review);
      const issue = reviewIssue(task, c, message, run, review.source, advice?.verified);
      if (issue) {
        const count = s.mistakes[issue] = (s.mistakes[issue] || 0) + 1;
        const line = run.stderr.match(/(?:line |行号\s*)(\d+)/g)?.at(-1)?.match(/\d+/)?.[0];
        return finish(actual + '\n\n**' + (line ? '第 ' + line + ' 行 · ' : '') + issue + '**\n\n' +
          (count >= 2 ? '换个角度。先画两列“操作前 / 操作后”，只跟踪一个元素，写出它的类型与值，再用空输入验证。验收标准不变。'
            : advice?.hint || hintFor(issue)) + '\n\n改好后请重新提交路径、预测和你的解释。');
      }
      if (task) { task.done = true; task.path = name; }
      s.phase = Phase.TEACHING;
      const next = s.tasks.find(t => !t.done);
      const step = next?.text || '按验收标准复盘，准备当日测评';
      s.taught = [...s.taught.slice(-19), step];
      return finish(actual + '\n\n**本步已核验**\n\n' + teaching(c, step, advice?.principle, next?.fn));
    }
    if (wantsTask.test(message)) {
      s.phase = Phase.ASSIGNING;
      return finish(assignments(s, c));
    }
    s.phase = Phase.TEACHING;
    const step = s.taught.at(-1) || c.step;
    if (!s.taught.length) s.taught.push(step);
    progress('准备 Week ' + c.week + ' · Day ' + c.day + ' 的当前小步', purpose(c));
    const advice = await coach(c, s, message, signal);
    return finish(teaching(c, step, advice?.principle || hintFor(message + ' ' + step + ' ' + c.lesson.title),
      undefined, advice?.hint));
  } finally { active.delete(root); }
}

function purpose(c: StudyContext) {
  return '**用途**　Week ' + c.week + ' · Day ' + c.day + '　' + (c.goal || c.lesson.title);
}

function teaching(c: StudyContext, step: string, principle?: string, fn?: string, hint?: string) {
  return [purpose(c),
    '**原理与知识点**　' + (principle || hintFor(step)),
    '**操作指引**　' + step + (fn ? ' · ' + fn + '(items)' : '') + '。' + (hint || '先选一个最小输入预测结果。'),
    '**自己做**　自己敲代码并运行，贴脚本路径、真实输出和预测，用自己的话复述原因。'].join('\n\n');
}
