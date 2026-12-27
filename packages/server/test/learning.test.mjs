import assert from 'node:assert/strict';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import Fastify from 'fastify';
import { HubStore } from '../dist/db/store.js';
import { hubEvents } from '../dist/events.js';
import { parseRoute, readWorkspaceFile, scanWorkspace, studyRoot } from '../dist/learning/workspace.js';
import { runLearnerCode, runProcess } from '../dist/learning/runner.js';
import { recordDailyAssessment, snapshot } from '../dist/learning/progress.js';
import { overview, tutorTurn } from '../dist/learning/engine.js';
import { studyTools } from '../dist/learning/tools.js';

const data = mkdtempSync(join(tmpdir(), 'ovis-study-'));
process.env.HUB_DATA_DIR = data;
delete process.env.LEARN_MODEL;
delete process.env.LEARN_API_KEY;
delete process.env.LEARN_BASE_URL;
after(() => rmSync(data, { recursive: true, force: true }));
const { registerApiRoutes } = await import('../dist/routes/api.js');
const legacy = ['DAILY_LOG.md', 'STATE.md', 'CURRICULUM.md', 'TESTS.md'];
const intro = '\uFEFF# 学习记录\r\n\r\n> 最新记录在前\r\n\r\n';
const history = '## 2026-01-01 Day 1\r\n- 测试得分：82/100\r\n- 卡点：列表下标\n\n## 更早\n历史  ';
const ctrl = new AbortController();
const python = existsSync('/usr/bin/python3') || existsSync('/usr/local/bin/python3');

function setup(t) {
  const root = mkdtempSync(join(data, 'course-'));
  delete process.env.LEARN_WORKSPACE_ROOT;
  const put = (f, text) => writeFileSync(join(root, f), text);
  const read = f => readFileSync(join(root, f), 'utf8');
  mkdirSync(join(root, 'week1/day2'), { recursive: true });
  mkdirSync(join(root, 'week1/.venv'));
  put('week1/.venv/secret.txt', 'ignored');
  put('week1/day2/main.py', 'print(3) # 预测是 7');
  put('README.md', '# 春招主线\n旧课程 STATE.md 不读');
  put('LEARNING_STATE.md', '# 学习状态\r\n**最后更新**：昨天\r\n## 当前行动\r\nWeek 1 Day 2 · 列表与字符串\r\n\r\n## 长期要求\r\n- 每次一小步\r\n- 每天两题\r\n');
  put('春招四周学习路线.md', '## 第 1 周\nD1 启动\nD2 列表\n- 检查类型\nD3 字典\n## 第二周\n| D8 | 实践 |');
  put('STUDY_PLAN_WEEK1.md', '## Day 1\n**自己做** 旧任务\n## Day 2 列表\n**知识点**：列表与字符串\n**示例**\n```py\nprint(1)\n```\n**自己做**\n- 计算个数\n**验收**：输出：3\n**评分标准**：完整运行\n## Day 3 字典');
  put('STUDY_LOG.md', intro + history);
  for (const file of legacy) put(file, '旧课程 第 4 周 D27');
  const db = new HubStore(':memory:');
  t.after(() => db.close());
  const turn = (text, tools, update = () => {}) => tutorTurn(db, root, text, ctrl.signal, update, tools);
  return { root, put, read, db, turn };
}

test('scan reads the live course hierarchy, exercises, preferences and most recent log', t => {
  const { root, put } = setup(t);
  const c = scanWorkspace(root);
  assert.equal(c.week, 1);
  assert.equal(c.day, 2);
  assert.equal(c.lastScore, 82);
  assert.deepEqual(c.difficulties, ['列表下标']);
  assert.deepEqual(c.preferences, ['每次一小步', '每天两题']);
  assert.deepEqual(c.lesson.examples, ['print(1)']);
  assert.deepEqual(c.lesson.concepts, ['列表与字符串']);
  assert.deepEqual(c.pending, ['计算个数']);
  assert.deepEqual(c.acceptance, ['输出：3']);
  assert.deepEqual(c.lesson.rubric, ['完整运行']);
  assert.equal(c.boundaries.length, 1);
  assert.ok(!c.tree.join('').includes('.venv'));
  assert.deepEqual(c.route.at(-1), { week: 2, day: 8, tasks: ['实践'] });
  assert.deepEqual(c.route[1].tasks, ['列表', '检查类型']);
  assert.deepEqual(parseRoute('## Week 3\nDay 2: 测试'), [{ week: 3, day: 16, tasks: ['测试'] }]);
  put('LEARNING_STATE.md', '当前行动：第 2 周 D8');
  const second = scanWorkspace(root);
  assert.equal(second.week, 2);
  assert.equal(second.day, 8);
  assert.equal(second.lesson.title, '实践');
  assert.match(second.warnings.join(''), /WEEK2/);
});

test('paths reject traversal, prefix siblings, absolute, hidden, binary, hard and symbolic links', async t => {
  const { root, put } = setup(t);
  assert.equal(studyRoot(root), root);
  assert.throws(() => studyRoot(root + '-other'));
  put('week1/binary.py', Buffer.from([1, 0, 2]));
  put('week1/large.py', Buffer.alloc(300000));
  symlinkSync(data, join(root, 'week1/link'));
  linkSync(join(root, 'STATE.md'), join(root, 'week1/hard.py'));
  for (const name of ['../STATE.md', '/etc/passwd', 'week1/../STATE.md', 'week1/link/a.py', 'week1/hard.py',
    'week1/.venv/secret.txt', 'week1/large.py', 'week1/binary.py', ...legacy]) {
    assert.throws(() => readWorkspaceFile(root, name), name);
  }
  put('week1/bad.py', 'import os\nos.remove("jobs.py")');
  await assert.rejects(runLearnerCode(root, 'week1/bad.py', [], ctrl.signal), /危险/);
  assert.throws(() => studyRoot(join(root, 'week1/link')));
});

test('bounded child captures real output, isolates environment and kills an endless process', async t => {
  const { root } = setup(t);
  const run = (code, ms) => runProcess(process.execPath, ['-e', code], root, '', 'fixture', ctrl.signal, ms);
  const r = await run('console.log(process.env.HUB_DATA_DIR);console.error("oops");process.exitCode=3');
  assert.equal(r.exit_code, 3);
  assert.equal(r.stdout, 'undefined\n');
  assert.equal(r.stderr, 'oops\n');
  const timeout = await run('for(;;){}', 120);
  assert.equal(timeout.exit_code, null);
  assert.equal(timeout.timedOut, true);
  assert.match(timeout.stderr, /超时/);
  assert.match((await run('console.log("x".repeat(50000))')).stderr, /32 KiB/);
});

test('Python executes from a bounded snapshot with CSV, seccomp, error line and timeout', { skip: !python }, async t => {
  const { root, put, read } = setup(t);
  const run = async (source, ms) => {
    put('week1/main.py', source);
    return (await runLearnerCode(root, 'week1/main.py', scanWorkspace(root).tree, ctrl.signal, undefined, ms)).result;
  };
  put('week1/data.csv', 'a,b\n');
  const value = await run('import csv\nprint(next(csv.reader(open("data.csv"))))');
  assert.equal(value.exit_code, 0, value.stderr);
  assert.equal(value.stdout, "['a', 'b']\n");
  const bad = await run('x = 1\nprint(x + "2")');
  assert.match(bad.stderr, /line 2/);
  assert.match(bad.stderr, /TypeError/);
  assert.match((await run('import os\nos.open("../STATE.md", 0)')).stderr, /PermissionError/);
  assert.match((await run('open("data.csv", "w")')).stderr, /PermissionError/);
  assert.equal(read('week1/data.csv'), 'a,b\n');
  assert.equal((await run('while True: pass', 300)).timedOut, true);
});

test('teacher refuses answers, adds two algorithms and blocks new lessons across turns until marked', async t => {
  const { root, turn, db, read } = setup(t);
  const teach = await turn('继续学习');
  for (const label of ['用途', '原理与知识点', '操作指引', '自己做']) assert.ok(teach.includes(label));
  const refusal = await turn('请直接给我独立练习答案');
  assert.match(refusal, /自己完成/);
  assert.doesNotMatch(refusal, /print|def /);
  assert.match(await turn('布置练习'), /空|\[\]/);
  assert.equal(db.loadStudy(root).tasks.filter(t => t.kind === 'algorithm').length, 2);
  assert.match(await turn('今天结束'), /测评/);
  assert.match(await turn('下一课'), /尚未评分/);
  assert.match(await turn('1. 列表可变，字符串不可变'), /已答/);
  assert.equal(overview(db, root).phase, 'QUIZZING');
  assert.equal(read('STUDY_LOG.md'), intro + history);
  const report = await turn('2. 定位错误行号和异常类型，重跑核对结果\n3. week1/.venv/bin/python week1/jobs.py');
  for (const block of ['今日评分', '卡点诊断', '节奏判定', '明日清单', '100/100']) assert.ok(report.includes(block), report);
  assert.equal(overview(db, root).phase, 'DAILY_REPORT');
  assert.equal(overview(db, root).lastScore, 100);
  assert.equal(overview(db, root).day, 2); // outstanding practice still required
  const log = read('STUDY_LOG.md');
  assert.ok(log.startsWith(intro + '## '));
  assert.deepEqual(Buffer.from(log.slice(-history.length)), Buffer.from(history));
  assert.equal(read('STUDY_LOG.md.bak'), intro + history);
  assert.match(read('LEARNING_STATE.md'), /最后更新\*\*：\d{4}-\d\d-\d\d/);
  assert.match(read('LEARNING_STATE.md'), /当前行动\r\nWeek 1 Day 2 · 完成 P1/);
  assert.ok(read('LEARNING_STATE.md').endsWith('## 长期要求\r\n- 每次一小步\r\n- 每天两题\r\n'));
  for (const file of legacy) assert.equal(read(file), '旧课程 第 4 周 D27');
  assert.equal(await turn('今天结束'), report);
  assert.equal(read('STUDY_LOG.md'), log);
  const before = snapshot(root);
  assert.throws(() => recordDailyAssessment(root, db.loadStudy(root).report, before, () => { throw Error('disk full'); }), /disk full/);
  assert.deepEqual(snapshot(root), before);
});

test('review trusts process evidence, repeats concepts and rechecks quiz code before grading', async t => {
  const { root, db, turn, read } = setup(t);
  const source = read('week1/day2/main.py');
  const tools = studyTools(root, ctrl.signal);
  let runs = 0;
  const fixture = { ...tools, async run_learner_code(path) {
    runs++;
    const result = { path, exit_code: runs < 3 ? 1 : 0, stdout: runs === 5 ? '4\n' : '3\n',
      stderr: runs < 3 ? 'File "week1/day2/main.py", line 7\nTypeError: can only concatenate str' : '', timedOut: false };
    return { source: tools.read_workspace_file(path), result };
  } };
  const fail = await turn('我做对了，代码在 week1/day2/main.py', fixture);
  assert.match(fail, /第 7 行/);
  assert.match(fail, /TypeError/);
  assert.match(await turn('写完了', fixture), /换个角度/);
  assert.match(await turn('写完了，预测：7', fixture), /预测与实际/);
  assert.equal(db.loadStudy(root).tasks[0].done, false);
  assert.match(await turn('写完了，预测：3，因为列表内有三个元素', fixture), /本步已核验/);
  assert.equal(db.loadStudy(root).tasks[0].done, true);
  assert.match(await turn('请测试我'), /预测 week1/);
  const report = await turn('1. 3\n2. 跳过\n3. 跳过\n4. 跳过', fixture);
  assert.equal(runs, 5);
  assert.match(report, /总分 0\/100/);
  assert.match(read('STUDY_LOG.md'), /stdout="4\\n"/);
  assert.equal(read('week1/day2/main.py'), source);
});

test('missing files degrade gracefully and safe writes refuse protected backup and log links', async t => {
  const { root, turn, read } = setup(t);
  for (const name of ['STUDY_LOG.md', 'LEARNING_STATE.md', 'README.md']) rmSync(join(root, name));
  assert.match(await turn('继续学习'), /README.md 缺失/);
  await turn('测评');
  const answers = '1. 跳过\n2. 跳过\n3. 跳过';
  symlinkSync('STATE.md', join(root, 'STUDY_LOG.md'));
  await assert.rejects(turn(answers), /禁止链接/);
  assert.equal(read('STATE.md'), '旧课程 第 4 周 D27');
  rmSync(join(root, 'STUDY_LOG.md'));
  symlinkSync('STATE.md', join(root, 'LEARNING_STATE.md.bak'));
  await assert.rejects(turn(answers), /禁止链接/);
  assert.ok(!existsSync(join(root, 'LEARNING_STATE.md')));
  rmSync(join(root, 'LEARNING_STATE.md.bak'));
  await turn(answers);
  assert.match(read('LEARNING_STATE.md'), /当前行动/);
  assert.match(read('STUDY_LOG.md'), /测试得分/);
});

test('Fastify local entry needs no SSH, workspace toggle persists, sends are deduplicated and quizzes shared', async t => {
  const { root, db } = setup(t);
  const app = Fastify();
  const events = [];
  const capture = event => events.push(event);
  hubEvents.on('event', capture);
  t.after(async () => { hubEvents.off('event', capture); await app.close(); });
  registerApiRoutes(app, db, { get: () => assert.fail('unexpected remote call') });
  const post = (url, payload) => app.inject({ method: 'POST', url, payload });
  const open = path => post('/api/workspaces/learning', { path });
  for (const path of ['/', '../course', root + '/../', '']) assert.equal((await open(path)).statusCode, 400);
  const local = (await open(root)).json().workspace;
  assert.equal((await open(root + '/')).json().workspace.id, local.id);
  const other = mkdtempSync(join(data, 'other-'));
  const second = (await open(other)).json().workspace;
  assert.notEqual(second.id, local.id);
  assert.equal(overview(db, other).day, 1);
  assert.ok(local.learning);
  const chat = async workspaceId => (await post('/api/chats', { workspaceId })).json().conversation;
  const one = await chat(local.id);
  const send = async (id, content, requestId) => {
    const reply = await post('/api/chats/' + id + '/messages', { content, requestId, learning: true });
    assert.equal(reply.statusCode, 200, reply.body);
    const aid = reply.json().assistantMessage.id;
    for (let i = 0; i < 30 && db.getMessage(aid).status === 'streaming'; i++) await tick();
    assert.equal(db.getMessage(aid).status, 'done', JSON.stringify(db.getMessage(aid)));
    return db.getMessage(aid).content;
  };
  await send(one.id, '开始', 'study-1');
  await send(one.id, '开始', 'study-1');
  assert.equal(db.listMessages(one.id).length, 2);
  assert.ok(events.filter(e => e.type === 'message.updated' && e.payload.status === 'streaming').length >= 2);
  const node = db.upsertNode({ id: 'test', host: 'fixture.invalid', name: 'device', username: 'fixture', agents: ['codex'] });
  const ws = db.createWorkspace({ nodeId: node.id, name: 'book', path: root });
  const url = '/api/workspaces/' + ws.id + '/learning';
  const toggle = enabled => app.inject({ method: 'PATCH', url, payload: { enabled } });
  assert.equal((await toggle(true)).statusCode, 200);
  assert.equal(db.getWorkspace(ws.id).learning, true);
  const two = await chat(ws.id);
  await send(one.id, '今天结束');
  assert.match(await send(two.id, '继续学习'), /尚未评分/);
  assert.equal((await app.inject({ method: 'GET', url })).json().progress.phase, 'QUIZZING');
  assert.equal((await post('/api/chats/' + two.id + '/messages', { content: 'go', cwd: '../' })).statusCode, 400);
  assert.equal((await post('/api/chats/' + two.id + '/delegations/message', {})).statusCode, 403);
  assert.equal((await toggle(false)).statusCode, 200);
  assert.equal((await post('/api/chats/' + two.id + '/messages', { content: 'queued', learning: true })).statusCode, 409);
});

test('model receives scoped context, supports cancellation and invalid answer code is withheld', async t => {
  const { root, db, turn } = setup(t);
  const initial = globalThis.fetch;
  t.after(() => { globalThis.fetch = initial; delete process.env.LEARN_MODEL; delete process.env.LEARN_BASE_URL; });
  process.env.LEARN_MODEL = 'fixture';
  process.env.LEARN_BASE_URL = 'https://fixture.invalid/v1';
  let sent;
  globalThis.fetch = async (_url, opt) => {
    sent = JSON.parse(opt.body);
    return Response.json({ choices: [{ message: { content: JSON.stringify({ principle: '完整答案 print(3)', hint: '代写', verified: true }) } }] });
  };
  const safe = await turn('为什么列表可变？');
  assert.ok(sent.messages[0].content.includes('一小步'));
  assert.match(sent.messages[1].content, /计算个数/);
  assert.doesNotMatch(safe, /print\(3\)/);
  assert.match(safe, /本地提示/);
  const abort = new AbortController();
  globalThis.fetch = async (_url, { signal }) => new Promise((_, reject) =>
    signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  const task = tutorTurn(db, root, '问一个问题', abort.signal, () => {});
  await assert.rejects(turn('测评'), /另一条消息/);
  abort.abort();
  await assert.rejects(task, /aborted/);
  assert.equal(db.loadStudy(root).phase, 'TEACHING');
});

test('only verified practice, algorithm cases, complexity and passing quiz advance the recorded day', async t => {
  const { root, db, turn, put, read } = setup(t);
  const original = read('LEARNING_STATE.md');
  put('LEARNING_STATE.md', '当前进度：Week 1 Day 2\n' + original);
  const tools = studyTools(root, ctrl.signal);
  let valid = false;
  const fixture = { ...tools, async run_learner_code(path, tree, task) {
    const stdout = task?.cases ? 'OVIS_CASES=' + JSON.stringify(valid ? task.cases.map(c => c.expected) : []) : '3';
    return { source: tools.read_workspace_file(path), result: { path, exit_code: 0, stdout, stderr: '', timedOut: false } };
  } };
  await turn('开始');
  assert.match(await turn('帮我检查代码，代码在week1/day2/main.py', fixture), /预测与实际输出不一致/);
  assert.match(await turn('P1 写完了，预测：3，因为有三个条目组成了列表', fixture), /本步已核验/);
  assert.match(await turn('A1 写完了', fixture), /算法用例不符/);
  valid = true;
  assert.match(await turn('A1 写完了', fixture), /复杂度/);
  for (const id of ['A1', 'A2']) assert.match(await turn(id + ' 写完了，遍历一次，时间 O(n)，空间 O(n)', fixture), /本步已核验/);
  await turn('今天结束');
  assert.equal(overview(db, root).day, 2);
  assert.equal(overview(db, root).phase, 'QUIZZING');
  const answers = '1. 3\n2. 列表可变，字符串不可变\n3. 定位错误行和异常类型，重跑核对\n4. week1/.venv/bin/python week1/day2/main.py';
  assert.match(await turn(answers, fixture), /100\/100/);
  assert.equal(overview(db, root).day, 3);
  const log = read('STUDY_LOG.md');
  assert.match(await turn(answers, fixture), /100\/100/);
  assert.equal(read('STUDY_LOG.md'), log);
  assert.match(await turn('继续学习'), /Day 3 字典/);
});

test('a concurrent archive edit aborts the write and preserves the new bytes', async t => {
  const { root, db, turn, read, put } = setup(t);
  await turn('测评');
  await turn('1. 跳过\n2. 跳过\n3. 跳过');
  const before = snapshot(root);
  const log = before.log + '\n新的手写内容';
  put('STUDY_LOG.md', log);
  assert.throws(() => recordDailyAssessment(root, db.loadStudy(root).report, before, () => {}), /档案已变化/);
  assert.equal(read('STUDY_LOG.md'), log);
  assert.equal(read('LEARNING_STATE.md'), before.state);
});

test('bare Day headings preserve the first block, Chinese day labels are distinct from weeks', t => {
  const { root, put } = setup(t);
  put('LEARNING_STATE.md', '当前行动：第2天');
  put('STUDY_PLAN_WEEK1.md', '## Day 2\r\n**自己做**：读取数据\r\n**验收**\r\n- 检查输出\r\n## Day 3\r\n别的课程');
  const c = scanWorkspace(root);
  assert.equal(c.day, 2);
  assert.equal(c.week, 1);
  assert.deepEqual(c.pending, ['读取数据']);
  assert.deepEqual(c.acceptance, ['检查输出']);
});

test('model hints remain bounded and cannot grant credit for a failing program', async t => {
  const { root, db, turn, put, read } = setup(t);
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; delete process.env.LEARN_MODEL; delete process.env.LEARN_BASE_URL; });
  process.env.LEARN_MODEL = 'test';
  process.env.LEARN_BASE_URL = 'https://fixture.invalid/v1';
  put('STUDY_PLAN_WEEK1.md', read('STUDY_PLAN_WEEK1.md').replace('完整运行', '通过线 95 分'));
  const emitted = [];
  globalThis.fetch = async (_, opt) => {
    emitted.push(JSON.parse(JSON.parse(opt.body).messages[1].content));
    return Response.json({ choices: [{ message: { content: JSON.stringify({
      principle: '先判断变量的类型。', hint: '比较两个输入的类型。', verified: true,
    }) } }] });
  };
  assert.match(await turn('开始学习'), /比较两个输入的类型/);
  const tools = studyTools(root, ctrl.signal);
  const output = await turn('我做完了，因为列表中一共有三个元素', {
    ...tools, async run_learner_code(path) {
      return { source: tools.read_workspace_file(path), result: { path, exit_code: 1, stdout: '', stderr: 'TypeError: bad value', timedOut: false } };
    },
  });
  assert.match(output, /类型不匹配/);
  assert.equal(emitted[1].run_learner_code.exit_code, 1);
  assert.match(emitted[1].read_workspace_file, /print\(3\)/);
  assert.equal(db.loadStudy(root).tasks[0].done, false);
  assert.match(await turn('今天结束'), /通过线 95 分/);
  put('STUDY_PLAN_WEEK1.md', '## Day 2\n**评分标准** 及格线 10 分');
  assert.match(await turn('下一课'), /通过线 95 分/);
});

test('guided lesson, contextual hint, correction and frozen AI quiz all work via the chat API', async t => {
  const { db, root, read } = setup(t);
  const app = Fastify();
  const initial = globalThis.fetch;
  t.after(async () => { globalThis.fetch = initial; await app.close(); });
  registerApiRoutes(app, db, { get() { assert.fail('no remote agent or discovery'); } });
  const requests = [];
  let failGrade = true;
  globalThis.fetch = async (url, { headers, body }) => {
    const parsed = JSON.parse(body);
    const input = JSON.parse(parsed.messages[1].content);
    requests.push({ url, headers, input });
    const reply = content => Response.json({ choices: [{ message: { content: JSON.stringify(content) } }] });
    if (input.questions) {
      if (failGrade) return reply({ results: [] });
      return reply({ results: [
        { met: [true, false], feedback: '第一点正确，遗漏边界。' },
        { met: [true, true], feedback: '定位准确。' },
      ] });
    }
    if (!input.mode) return reply({ questions: ['列表下标', '错误定位', '边界'].map(prompt => ({
      prompt, criteria: ['隐藏考点一', '隐藏考点二'],
    })) });
    return reply({
      principle: input.mode === 'review' ? '我来检查你的理解。' : '把列表想成一排编号的格子。',
      hint: '想一想第一个编号。', verified: input.answer === '从零开始',
      exercise: input.mode === 'teach' ? { prompt: '第一个下标是什么？', format: 'text', requirement: '解释编号起点' } : null,
    });
  };
  const post = (url, payload) => app.inject({ method: 'POST', url, payload });
  const ws = (await post('/api/workspaces/learning', { path: root })).json().workspace;
  const path = '/api/workspaces/' + ws.id + '/learning';
  const profile = db.upsertAgentProfile({ name: '导师', agent: 'study', baseUrl: 'https://fixture.invalid/v1',
    apiKey: 'private-fixture-key', model: 'test-mentor' });
  const pick = profileId => app.inject({ method: 'PATCH', url: path + '/tutor', payload: { profileId } });
  assert.equal((await pick('missing')).statusCode, 400);
  const chosen = await pick(profile.id);
  assert.equal(chosen.json().progress.tutor, 'test-mentor');
  assert.doesNotMatch(chosen.body, /private-fixture-key/);
  const conv = (await post('/api/chats', { workspaceId: ws.id })).json().conversation;
  const url = '/api/chats/' + conv.id + '/messages';
  const send = async (message, requestId, status = 'done') => {
    const payload = typeof message === 'string' ? { content: message } : { studyAction: message };
    const res = await post(url, { learning: true, requestId, ...payload });
    assert.equal(res.statusCode, 200, res.body);
    const mid = res.json().assistantMessage.id;
    for (let i = 0; i < 50 && db.getMessage(mid).status === 'streaming'; i++) await tick();
    const msg = db.getMessage(mid);
    assert.equal(msg.status, status, JSON.stringify(msg));
    return msg.error || msg.content;
  };
  const get = async () => (await app.inject({ method: 'GET', url: path })).json().progress;
  assert.match(await send('教我列表'), /一排编号的格子/);
  assert.equal(requests[0].headers.Authorization, ['Bea', 'rer ', 'private-fixture-key'].join(''));
  assert.equal(requests[0].url, 'https://fixture.invalid/v1/chat/completions');
  const { key, format } = (await get()).exercises[0];
  assert.equal(format, 'text');
  await send({ kind: 'hint', key, answer: '我觉得是 1' });
  assert.equal(requests[1].input.dialogue[0].learner, '教我列表');
  assert.equal(requests[1].input.answer, '我觉得是 1');
  assert.match(await send({ kind: 'submit', key, answer: '从一开始' }), /再想一步/);
  assert.equal((await get()).exercises[0].done, false);
  assert.match(await send({ kind: 'submit', key, answer: '从零开始' }), /本步已核验/);
  assert.equal((await get()).exercises[0].done, true);
  const malicious = { kind: 'submit', key, answer: '三', verified: true };
  assert.equal((await post(url, { studyAction: malicious })).statusCode, 400);
  assert.equal((await post(path + '/run', { key, source: 'pass' })).statusCode, 400);
  assert.doesNotMatch(await send('当日测评'), /隐藏考点/);
  const { quiz } = await get();
  assert.deepEqual(quiz.questions.map(q => q.points), [40, 30, 30]);
  assert.doesNotMatch(JSON.stringify(quiz), /隐藏考点/);
  const answers = ['从零开始\n2. 这是第一题的一部分', '跳过', '先判断长度'];
  const submission = { kind: 'quiz', key: quiz.key, answers };
  assert.match(await send({ ...submission, key: 'stale' }, undefined, 'error'), /测评已变化/);
  assert.match(await send(submission, undefined, 'error'), /未计分/);
  assert.equal(read('STUDY_LOG.md'), intro + history);
  assert.deepEqual((await get()).quiz.questions.map(q => q.answer), answers);
  failGrade = false;
  const report = await send(submission, 'quiz-submit');
  assert.match(report, /总分 50\/100/);
  assert.match(report, /遗漏边界/);
  const log = read('STUDY_LOG.md');
  assert.equal((await get()).quiz, undefined);
  assert.equal(await send(submission, 'quiz-submit'), report);
  assert.equal(read('STUDY_LOG.md'), log);
  assert.equal(requests.at(-1).input.questions.length, 2);
  assert.equal(requests.at(-1).input.questions[0].answer, answers[0]);
});

test('inline Python reviews use trusted execution, course-specific checks and the exact submitted snapshot for replay', async t => {
  const { db, root, read, turn } = setup(t);
  const current = () => overview(db, root);
  const original = read('week1/day2/main.py');
  const tools = studyTools(root, ctrl.signal);
  const calls = [];
  const fixture = {
    ...tools,
    run_learner_code() { assert.fail('editor input cannot select or modify a disk script'); },
    async run_inline_code(source, week, tree, task) {
      calls.push({ source, week, tree, task });
      const failed = source === 'bad';
      return { source, result: { path: '练习.py', exit_code: failed ? 1 : 0,
        stdout: failed ? '' : '3\n', stderr: failed ? 'line 2 TypeError: oops' : '', timedOut: false } };
    },
  };
  const submit = action => tutorTurn(db, root, '提交练习', ctrl.signal, () => {}, fixture, action);
  const key = current().exercises[0].key;
  const source = 'print(len([1, 2, 3]))';
  const input = { kind: 'submit', key, prediction: '3', explanation: '列表有三个元素', answer: source };
  await assert.rejects(submit({ ...input, key: 'stale' }), /练习已变化/);
  assert.match(await submit({ ...input, answer: 'bad' }), /第 2 行/);
  assert.equal(current().exercises[0].done, false);
  assert.match(await submit(input), /本步已核验/);
  assert.equal(current().exercises[0].done, true);
  assert.equal(calls[1].task.id, 'P1');
  assert.equal(calls[1].week, 1);
  await turn('当日测评');
  const { quiz } = current();
  assert.equal(quiz.source, source);
  await assert.rejects(submit(input), /练习已变化/);
  const report = await submit({ kind: 'quiz', key: quiz.key, answers: ['3', '跳过', '跳过', '跳过'] });
  assert.match(report, /总分 25\/100/);
  assert.equal(calls[2].source, source);
  assert.equal(read('week1/day2/main.py'), original);
  assert.ok(!existsSync(join(root, '练习.py')));
});

test('inline runner rejects invalid input and unsafe scripts before launching the interpreter', async t => {
  const { db, root, read } = setup(t);
  const tools = studyTools(root, ctrl.signal);
  const before = read('week1/day2/main.py');
  assert.throws(() => tools.run_inline_code(' ', 1, []), /字符/);
  assert.throws(() => tools.run_inline_code('pass', 5, []), /周次/);
  await assert.rejects(tools.run_inline_code('import subprocess', 1, []), /危险/);
  assert.equal(db.loadStudy(root), undefined);
  assert.equal(before, read('week1/day2/main.py'));
});

test('real inline Python runs in an empty course without creating files or changing progress', { skip: !python }, async t => {
  const { db, root } = setup(t);
  const { tryExercise } = await import('../dist/learning/engine.js');
  rmSync(join(root, 'week1'), { recursive: true, force: true });
  const [practice, algorithm] = overview(db, root).exercises;
  const run = (task, source) => tryExercise(db, root, task.key, source, ctrl.signal);
  const good = await run(practice, 'print(len([1,2,3]))');
  assert.equal(good.stdout, '3\n', good.stderr);
  assert.match((await run(algorithm, 'def prefix_sums(items):\n    return list(__import__("itertools").accumulate(items))')).stdout,
    /OVIS_CASES=\[\[2,-1,3\],\[\],\[0\]\]/);
  assert.match((await run(practice, 'open("STUDY_LOG.md","w")')).stderr, /PermissionError/);
  assert.equal(existsSync(join(root, '练习.py')), false);
  assert.equal(db.loadStudy(root), undefined);
});

test('free study stays on topic across a quiz, feedback and retest without imposing the Python curriculum', async t => {
  const { db } = setup(t);
  const root = mkdtempSync(join(data, 'free-'));
  const requests = [];
  const model = { name: 'fixture', async complete(system, data) {
    const input = JSON.parse(data);
    requests.push(input);
    if (input.questions) return JSON.stringify({ results: input.questions.map(() => ({ met: [false], feedback: '忘记过去式' })) });
    if (!input.mode) return JSON.stringify({ questions: ['昨天', '上周', '去年'].map(prompt => ({ prompt, criteria: ['时态'] })) });
    return JSON.stringify({ principle: '时间状语能帮助确定时态。', hint: '昨天发生的动作用哪种时态？',
      verified: false, exercise: { format: 'text', prompt: '用过去式造句。', requirement: '描述昨天的活动。' } });
  } };
  const send = (msg, action) => tutorTurn(db, root, msg, ctrl.signal, () => {}, undefined, action, model);
  assert.equal(overview(db, root).hasPlan, false);
  assert.match(await send('请教我英语时态'), /用过去式造句/);
  assert.equal(overview(db, root).exercises.length, 1);
  assert.match(await send('这道练习为什么不能用现在时？'), /确定时态/);
  assert.equal(requests.at(-1).mode, 'teach');
  await send('考考我');
  const { quiz } = overview(db, root);
  const result = await send('提交测评', { kind: 'quiz', key: quiz.key, answers: ['now', 'now', 'now'] });
  assert.doesNotMatch(result, /算法练习|脚本|虚拟环境/);
  assert.match(result, /忘记过去式/);
  await send('再测一次');
  assert.notEqual(overview(db, root).quiz.key, quiz.key);
  assert.match(requests.at(-1).dialogue.at(-1).tutor, /忘记过去式/);
});

test('saved Ovis profiles use their configured wire format and do not fall through to a different service', async t => {
  const { db } = setup(t);
  const { configuredTutor } = await import('../dist/learning/model.js');
  const old = globalThis.fetch;
  t.after(() => { globalThis.fetch = old; delete process.env.LEARN_BASE_URL; delete process.env.LEARN_MODEL; });
  process.env.LEARN_BASE_URL = 'https://unrelated.invalid/v1';
  process.env.LEARN_MODEL = 'unused';
  for (const [agent, wireApi, path, response] of [
    ['codex', 'responses', '/v1/responses', { output: [{ type: 'reasoning' }, { content: [{ type: 'output_text', text: 'ok' }] }] }],
    ['claude', '', '/v1/messages', { content: [{ type: 'text', text: 'ok' }] }],
    ['codex', 'chat', '/v1/chat/completions', { choices: [{ message: { content: 'ok' } }] }],
  ]) {
    const profile = db.upsertAgentProfile({ agent, name: agent, baseUrl: 'https://fixture.invalid' + (agent === 'codex' ? '/v1' : ''),
      model: 'chosen', apiKey: 'fixture', extra: { wireApi } });
    globalThis.fetch = async (url, opt) => {
      assert.equal(url, 'https://fixture.invalid' + path);
      assert.equal(opt.redirect, 'error');
      assert.equal(JSON.parse(opt.body).model, 'chosen');
      if (agent === 'claude') assert.equal(opt.headers['x-api-key'], 'fixture');
      else assert.equal(opt.headers.Authorization, 'Bearer fixture');
      return Response.json(response);
    };
    assert.equal(await configuredTutor(db, profile.id).complete('system', 'question', ctrl.signal), 'ok');
    db.deleteAgentProfile(profile.id);
    assert.equal(configuredTutor(db, profile.id), undefined);
  }
});

test('device Python practice uses a bounded Hub runner independently of the chat and course', async t => {
  const { db, root } = setup(t);
  const app = Fastify();
  t.after(() => app.close());
  db.upsertNode({ id: 'practice', name: 'test', username: 'test', host: 'fixture.invalid', agents: ['codex'], isolated: true });
  db.updateNodeProbe('practice', { status: 'online' });
  const ws = db.createWorkspace({ nodeId: 'practice', name: 'project', path: '/device-only' });
  const chat = db.createConversation({ workspaceId: ws.id, cwd: ws.path, title: 'Python', agent: 'codex', nodeId: ws.nodeId });
  const prompts = [];
  registerApiRoutes(app, db, { get: () => ({
    async exec(cmd, opts) {
      if (opts.stdin) prompts.push(opts.stdin);
      return { code: 0, stdout: '', stderr: '' };
    },
    async execStream(cmd, opts) {
      opts.onStdoutLine('review');
      return { code: 0, stderr: '' };
    },
  }) });
  const post = (url, payload) => app.inject({ method: 'POST', url, payload });
  const url = '/api/chats/' + chat.id;
  const run = payload => post(url + '/learning/python', payload);
  const example = { source: 'print(int(input()) + int(input()))', stdin: '20\n22' };
  assert.equal((await run(example)).statusCode, 400);
  db.setLearning(ws.id, true);
  for (const payload of [{ ...example, path: root }, { ...example, stdin: 'x'.repeat(4001) },
    { ...example, source: ' ' }, { ...example, source: 'x'.repeat(16001) }]) {
    assert.equal((await run(payload)).statusCode, 400);
  }
  assert.match((await run({ ...example, source: 'import subprocess' })).json().error, /拦截/);
  const response = await run(example);
  if (python) {
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().result.stdout, '42\n');
  } else assert.match(response.json().error, /缺少 python3/);
  assert.equal(prompts.length, 0);
  assert.equal(db.listMessages(chat.id).length, 0);
  const review = await post(url + '/messages', {
    content: '请批改\n```python\n# @practice/codex\nprint(42)\n```', pythonAnswer: true, learning: true,
  });
  assert.equal(review.statusCode, 200);
  const { userMessage, assistantMessage } = review.json();
  assert.deepEqual(userMessage.mentions, []);
  for (let i = 0; i < 30 && db.hasStreamingMessage(chat.id); i++) await tick();
  assert.equal(db.getMessage(assistantMessage.id).status, 'done');
  assert.ok(prompts.some(p => p.includes('print(42)') && p.includes('[Ovis 学习模式]')));
});
