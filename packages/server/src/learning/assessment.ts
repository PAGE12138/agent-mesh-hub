import type { DailyReport, GradingResult, QuizQuestion, RunResult, StudyContext, StudySession, TaskItem } from './types.js';
import type { Evaluation } from './model.js';

const algorithms: [string, string, NonNullable<TaskItem['cases']>][] = [
  ['count_positive', '统计正数个数', [{ input: [-1, 0, 2, 2], expected: 2 }, { input: [], expected: 0 }, { input: [-3], expected: 0 }]],
  ['unique_order', '去重且保持首次出现顺序', [{ input: [3, 1, 3, 2], expected: [3, 1, 2] }, { input: [], expected: [] }, { input: [1, 1], expected: [1] }]],
  ['prefix_sums', '返回每个位置的前缀和', [{ input: [2, -3, 4], expected: [2, -1, 3] }, { input: [], expected: [] }, { input: [0], expected: [0] }]],
  ['longest_run', '求最长连续相等段长度', [{ input: [1, 1, 2, 2, 2], expected: 3 }, { input: [], expected: 0 }, { input: [5], expected: 1 }]],
  ['first_repeat', '返回首个重复出现元素的第二次出现下标，没有则返回 -1', [{ input: [2, 4, 4, 2], expected: 2 }, { input: [], expected: -1 }, { input: [3], expected: -1 }]],
  ['reverse_items', '逆序返回新列表', [{ input: [3, 0, -2], expected: [-2, 0, 3] }, { input: [], expected: [] }, { input: [1], expected: [1] }]],
  ['even_indices', '返回所有偶数元素的下标', [{ input: [2, 3, 0, 4], expected: [0, 2, 3] }, { input: [], expected: [] }, { input: [-2], expected: [0] }]],
];

export function tasksFor(c: StudyContext): TaskItem[] {
  // A free-form lesson may be about anything. Only the four-week course
  // carries a standing two-algorithm requirement.
  if (!c.lesson.raw && !c.route.length) return [];
  const tasks = c.pending.map<TaskItem>((text, i) => ({ id: 'P' + (i + 1), text, kind: 'practice', done: false }));
  for (let i = 0; i < 2; i++) {
    const [fn, text, cases] = algorithms[((c.day - 1) * 2 + i) % algorithms.length];
    tasks.push({ id: 'A' + (i + 1), kind: 'algorithm', done: false, text, fn, cases });
  }
  return tasks;
}

export function assignments(s: StudySession, c: StudyContext) {
  return ['**今日待办**', ...s.tasks.map(t => {
    const label = '- [' + (t.done ? 'x' : ' ') + '] ' + t.id + ' · ' + t.text;
    if (!t.cases) return label;
    return label + ' · `' + t.fn + '(items)`\n  ' +
      t.cases.map(k => '`' + JSON.stringify(k.input) + ' → ' + JSON.stringify(k.expected) + '`').join('，') +
      '。分析时间与额外空间复杂度。';
  }), '', '**验收** ' + [...c.acceptance, ...c.lesson.rubric].join('；'),
  '在答题区任选一题，试跑后提交。'].join('\n');
}

export function issueFor(run: RunResult) {
  const e = run.stderr;
  if (run.timedOut) return '循环终止条件与运行时间';
  if (/TypeError/.test(e)) return '类型不匹配，核查字符串、列表和数字的运算';
  if (/IndexError/.test(e)) return '索引与空列表边界';
  if (/NameError/.test(e)) return '变量作用域与定义顺序';
  if (/SyntaxError|IndentationError/.test(e)) return '语法、冒号与缩进';
  if (/PermissionError/.test(e)) return '只读数据路径或受限操作';
  if (/ValueError/.test(e)) return '输入格式与类型转换';
  if (/ZeroDivisionError/.test(e)) return '除数为零的边界条件';
  return '异常 ' + (e.match(/\b\w+Error\b/)?.[0] || '与退出状态');
}

// Freeze both points and rubrics when asking. A subsequent message cannot
// change the questions, the pass mark, or the expected test cases.
export function makeQuiz(s: StudySession, c: StudyContext, questions?: Pick<QuizQuestion, 'prompt' | 'criteria'>[]): QuizQuestion[] {
  const topic = s.taught[0] || c.step;
  const last = s.runs.at(-1);
  const quiz: QuizQuestion[] = [];
  if (last) quiz.push({ kind: 'run', prompt: '预测 ' + (s.inline ? '上次提交的代码' : last.path) + ' 的实际标准输出（无输出写“空”）。交卷时将重新运行。', points: 25,
    criteria: ['进程正常退出且预测逐行一致'] });
  if (questions) {
    questions.forEach((q, i) => quiz.push({ ...q, kind: 'guided', points: last ? 25 : i === 0 ? 40 : 30 }));
    return quiz;
  }
  const lesson = [topic, ...s.taught, ...c.lesson.concepts, c.lesson.title].join(' ');
  const [ask, ...criteria] =
    /列表|字符串|list|str\b/i.test(lesson) ? ['比较列表与字符串的可变性。', '列表可变', '字符串不可变'] :
    /优先级|运算/.test(lesson) ? ['加法与乘法如何决定求值顺序？括号有什么作用？', '先乘后加', '括号优先'] :
    /循环|遍历/.test(lesson) ? ['说明遍历对象与终止条件。', '逐个访问元素', '元素耗尽或主动跳出'] :
    /字典|dict/i.test(lesson) ? ['说明字典如何查值以及重复键的处理。', '按键查值', '同键新值覆盖旧值'] :
    /csv|文件/i.test(lesson) ? ['为什么按行读数据？打开中文文件还要注意什么？', '逐行节约内存', '明确字符编码'] :
    ['如何证明这一步真的运行过？如何区分结果和错误？', '实际执行并检查退出码', '区分标准输出与标准错误'];
  quiz.push({ kind: 'concept', prompt: '结合「' + topic + '」用自己的话回答。' + ask, points: last ? 25 : 40, criteria });
  quiz.push({ kind: 'debug', prompt: '在「' + topic + '」遇到 ' + (last?.stderr.match(/\w+Error/)?.[0] || '异常') +
    '，怎样从 traceback 定位并确认修复？', points: last ? 25 : 30, criteria: ['定位错误行', '识别异常类型', '重跑核对'] });
  if (s.inline) quiz.push({ kind: 'concept', prompt: '一次运行后，如何区分程序的正常结果与错误信息？还需要检查什么？',
    points: 25, criteria: ['实际执行并检查退出码', '区分标准输出与标准错误'] });
  else quiz.push({ kind: 'command', prompt: '在工作区根目录，写出用虚拟环境解释器运行 ' +
    (last?.path || 'week1/jobs.py') + ' 的命令。', points: last ? 25 : 30,
    criteria: ['week1/.venv/bin/python ' + (last?.path || 'week1/jobs.py')] });
  return quiz;
}

export function showQuiz(s: StudySession) {
  return ['**当日测评 · 100 分**　通过线 ' + (s.passMark ?? 80) + ' 分', ...s.quiz.map((q, i) =>
    (i + 1) + '. ' + q.prompt + '（' + q.points + ' 分' + (s.answers[i + 1]?.trim() === '跳过' ? '，已跳过' : s.answers[i + 1]?.trim() ? '，已答' : '') + '）'),
  '', '在答题区逐题作答并交卷，也可以在对话中按题号分次回答。'].join('\n');
}

const checks: Record<string, RegExp> = {
  '列表可变': /(?:列表|list)(?:的元素)?(?:是|可以|可|能)(?:以)?(?:修改|改变|变|原地)/i,
  '字符串不可变': /(?:字符串|str)(?:是)?(?:不|无法|不能)(?:可|能|可以)?(?:修改|改变|变|原地)/i,
  '先乘后加': /先乘.{0,6}(?:再|后)加|乘.{0,6}(?:优先|高于).{0,4}加/,
  '括号优先': /括号.{0,6}(?:优先|先算|先执行)|先算.{0,4}括号/,
  '逐个访问元素': /逐[个一项]|依次|每个元素/,
  '元素耗尽或主动跳出': /耗尽|遍历完|break|跳出|没有.{0,4}元素/i,
  '按键查值': /(?:按|通过|用).{0,3}(?:键|key).{0,5}(?:查|取|值)/i,
  '同键新值覆盖旧值': /覆盖|替换/,
  '逐行节约内存': /(?:节[约省]|减[小少]|避免).{0,8}(?:内存|一次性)|内存.{0,4}(?:少|小)/,
  '明确字符编码': /编码|utf-?8/i,
  '实际执行并检查退出码': /(?:运行|执行|跑).{0,12}(?:退出码|返回码|exit)/i,
  '区分标准输出与标准错误': /stdout.{0,20}stderr|标准输出.{0,20}标准错误/i,
  '定位错误行': /行号|第\s*\d+\s*行|出错行|错误行|定位.{0,6}行/,
  '识别异常类型': /异常类型|错误类型|异常名|\w+Error/i,
  '重跑核对': /(?:重跑|复测|再(?:次)?运行|重新运行|重测).{0,12}(?:核对|对比|验证|比较|输出|确认)/,
};

export function grade(s: StudySession, rerun?: RunResult, evaluations: Evaluation[] = []): GradingResult {
  let reviewed = 0;
  const scores = s.quiz.map(({ prompt, criteria, kind, points }, i) => {
    const a = s.answers[i + 1].trim();
    if (kind === 'guided' && a !== '跳过') {
      const result = evaluations[reviewed++];
      if (result?.met.length !== criteria.length) throw new Error('测评要点未批改完整');
      const earned = Math.floor(points * result.met.filter(Boolean).length / criteria.length);
      return { question: prompt, points, earned, feedback: result.feedback };
    }
    const missing = criteria.filter(k => {
      if (a === '跳过') return true;
      if (kind === 'run') return rerun?.exit_code !== 0 || a !== (rerun.stdout.trim() || '空');
      if (kind === 'command') return a.replace(/^`|`$/g, '').replace(/^\.\//, '').replace(/\s+/g, ' ') !== k;
      return !checks[k]?.test(a);
    });
    const earned = Math.floor(points * (criteria.length - missing.length) / criteria.length);
    return { question: prompt, points, earned, feedback: missing.length ? '未满足 ' + missing.join('、') : '要点齐全' };
  });
  const total = scores.reduce((sum, q) => sum + q.earned, 0);
  return { scores, total, comment: total >= 85 ? '主要概念已掌握，试着把它用在一个新例子里。'
    : total >= 60 ? '主线已有进展，仍需补齐失分要点。' : '先复盘具体失分项，再按原标准重测。' };
}

export function reportFor(s: StudySession, c: StudyContext, rerun?: RunResult, evaluations?: Evaluation[]): DailyReport {
  const grading = grade(s, rerun, evaluations);
  const done = s.tasks.filter(t => t.done);
  const missed = grading.scores.filter(x => x.earned < x.points).map(x => x.feedback);
  const difficulties = [...new Set([...missed, ...Object.keys(s.mistakes)])];
  if (rerun && rerun.exit_code !== 0) difficulties.push(issueFor(rerun));
  const pending = s.tasks.find(t => !t.done);
  const course = Boolean(c.lesson.raw || c.route.length);
  const advance = course && !pending && grading.total >= (s.passMark ?? 80) && (!rerun || rerun.exit_code === 0) && c.day < 28;
  const day = c.day + Number(advance);
  const first = advance ? c.route.find(d => d.day === day)?.tasks[0] || '打开当日讲义，复述第一个知识点'
    : pending ? '完成 ' + pending.id + ' ' + pending.text
    : !course && !missed.length ? '用一个新例子巩固「' + s.quiz[0].prompt + '」' : '复盘本课验收并重测';
  const minutes = Math.max(1, Math.round((Date.now() - s.started) / 60000));
  const pace = grading.total < 60 || (done.length === 0 && pending) ? '慢' :
    grading.total >= 90 && !pending && minutes <= 60 ? '快' : '正常';
  return {
    date: new Date().toLocaleDateString('sv-SE'), day: c.day, week: c.week, minutes, grading, pace,
    basis: '已验收 ' + done.length + '/' + s.tasks.length + ' 项，测评 ' + grading.total + ' 分，历时 ' + minutes + ' 分钟',
    outputs: rerun ? [...s.runs, rerun] : s.runs,
    independent: done.map(t => t.id + ' ' + t.text),
    difficulties: difficulties.length ? difficulties : ['本次未发现明确概念错误'],
    nextAction: 'Week ' + Math.ceil(day / 7) + ' Day ' + day + ' · ' + first,
    next: course ? [first + '（15 分钟）', '口述并举例说明' + (difficulties[0] || s.taught.at(-1) || c.step) + '（10 分钟）',
      '运行正常与空输入两组用例，核对退出码和输出（10 分钟）', '完成两道算法练习并记录复杂度（20 分钟）']
      : [first, ...grading.scores.filter(q => q.earned < q.points).map(q => '再试一次 · ' + q.question)],
  };
}

export function formatReport(r: DailyReport) {
  return ['**今日评分**', ...r.grading.scores.map((x, i) => '- 第 ' + (i + 1) + ' 题 ' + x.earned + '/' + x.points + ' · ' + x.feedback),
    '**总分 ' + r.grading.total + '/100**　' + r.grading.comment, '', '**卡点诊断**', ...r.difficulties.map(x => '- ' + x),
    '', '**节奏判定**', r.pace + ' · ' + r.basis, '', '**明日清单**', ...r.next.map(x => '- ' + x)].join('\n');
}
