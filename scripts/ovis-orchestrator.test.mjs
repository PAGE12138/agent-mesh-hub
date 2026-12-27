import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import test from 'node:test';
import { promisify } from 'node:util';

const script = path.join(process.cwd(), 'scripts', 'ovis-orchestrator.mjs');
const exec = promisify(execFile);
const headings = [
  '当前总目标与验收标准',
  '已完成改动清单',
  '已运行验证与真实结果',
  '未完成事项与下一步第一条指令',
  '关键约束与已排雷结论',
];

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovis-orchestrator-'));
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# rules\n');
  fs.writeFileSync(path.join(dir, 'PROJECT_STATUS.md'), '# status\n');
  fs.writeFileSync(path.join(dir, 'HANDOFF.md'), [
    '# handoff',
    ...headings.map((heading, index) => `## ${index + 1}. ${heading}\n- item ${index}`),
    '',
  ].join('\n'));
  return dir;
}

function run(cwd, args) {
  return spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8' });
}

test('validates, prompts and archives a five-section handoff', () => {
  const cwd = fixture();
  const valid = run(cwd, ['validate']);
  assert.equal(valid.status, 0);
  assert.match(valid.stdout, /五段式结构有效/);

  const prompt = run(cwd, ['prompt', '--task', '拆分恢复测试']);
  assert.equal(prompt.status, 0);
  assert.match(prompt.stdout, /读取 AGENTS\.md、PROJECT_STATUS\.md、HANDOFF\.md/);
  assert.match(prompt.stdout, /拆分恢复测试/);

  const archived = run(cwd, ['archive']);
  assert.equal(archived.status, 0);
  const archives = fs.readdirSync(path.join(cwd, '.orchestration', 'handoffs'));
  assert.equal(archives.length, 1);
  assert.equal(fs.readFileSync(path.join(cwd, '.orchestration', 'handoffs', archives[0]), 'utf8'), fs.readFileSync(path.join(cwd, 'HANDOFF.md'), 'utf8'));
});

test('compact creates a candidate without changing the source', () => {
  const cwd = fixture();
  const before = fs.readFileSync(path.join(cwd, 'HANDOFF.md'), 'utf8');
  const result = run(cwd, ['compact']);
  assert.equal(result.status, 0);
  assert.equal(fs.readFileSync(path.join(cwd, 'HANDOFF.md'), 'utf8'), before);
  assert.ok(fs.existsSync(path.join(cwd, '.orchestration', 'HANDOFF.compact.md')));
});

test('rejects a handoff with a missing required section', () => {
  const cwd = fixture();
  fs.writeFileSync(path.join(cwd, 'HANDOFF.md'), '# incomplete\n## 1. 当前总目标与验收标准\n');
  const result = run(cwd, ['validate']);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /缺少段落/);
});

test('package entry points to the same command', () => {
  const cwd = fixture();
  const result = execFileSync('npm', ['run', 'orchestrate', '--', 'validate'], { cwd: process.cwd(), encoding: 'utf8' });
  assert.match(result, /五段式结构有效/);
});

test('task manifest records and updates independent child directions', () => {
  const cwd = fixture();
  const added = run(cwd, ['task', 'add', '--id', 'review', '--title', '审查', '--direction', '回归测试', '--branch', 'task/review']);
  assert.equal(added.status, 0);
  const updated = run(cwd, ['task', 'update', '--id', 'review', '--status', 'done', '--result', '4/4', '--note', '已验证']);
  assert.equal(updated.status, 0);
  const manifest = JSON.parse(fs.readFileSync(path.join(cwd, '.orchestration', 'tasks.json'), 'utf8'));
  assert.deepEqual(manifest[0].status, 'done');
  assert.deepEqual(manifest[0].branch, 'task/review');
  assert.deepEqual(manifest[0].result, '4/4');
  const listed = run(cwd, ['task', 'list']);
  assert.match(listed.stdout, /review\tdone\t审查\t回归测试/);
  const prompt = run(cwd, ['task', 'prompt', '--id', 'review']);
  assert.equal(prompt.status, 0);
  assert.match(prompt.stdout, /任务编号：review/);
  assert.match(prompt.stdout, /分支：task\/review/);
});

test('task lifecycle starts from prompt and finishes with a recorded result', () => {
  const cwd = fixture();
  assert.equal(run(cwd, ['task', 'add', '--id', 'recovery', '--title', '恢复', '--direction', '断线恢复']).status, 0);
  const prompt = run(cwd, ['task', 'prompt', '--id', 'recovery']);
  assert.equal(prompt.status, 0);
  assert.match(prompt.stdout, /当前状态：running/);
  let manifest = JSON.parse(fs.readFileSync(path.join(cwd, '.orchestration', 'tasks.json'), 'utf8'));
  assert.equal(manifest[0].status, 'running');
  assert.equal(run(cwd, ['task', 'finish', '--id', 'recovery', '--result', '断线后续跑通过', '--note', '未访问真实设备']).status, 0);
  manifest = JSON.parse(fs.readFileSync(path.join(cwd, '.orchestration', 'tasks.json'), 'utf8'));
  assert.equal(manifest[0].status, 'done');
  assert.equal(manifest[0].result, '断线后续跑通过');
  assert.equal(manifest[0].note, '未访问真实设备');
});

test('task finish refuses an empty verification record', () => {
  const cwd = fixture();
  assert.equal(run(cwd, ['task', 'add', '--id', 'empty', '--title', '空任务', '--direction', '检查']).status, 0);
  const result = run(cwd, ['task', 'finish', '--id', 'empty']);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /需要 --result 或 --note/);
});

test('manual prompt specifies scope, verification and a task-bound JSON report', () => {
  const cwd = fixture();
  const manifest = path.join(cwd, '.orchestration', 'tasks.json');
  const added = run(cwd, ['task', 'add', '--id', 'review', '--title', '审查', '--direction', '回归',
    '--branch', 'task/review', '--worktree', 'review-tree', '--scope', 'scripts/', '--verify', 'npm run test:orchestrate']);
  assert.equal(added.status, 0, added.stderr);
  const prompt = run(cwd, ['task', 'prompt', '--id', 'review']);
  assert.equal(prompt.status, 0, prompt.stderr);
  assert.match(prompt.stdout, /分支：task\/review。工作目录：review-tree/);
  assert.match(prompt.stdout, /允许修改范围：scripts\//);
  assert.match(prompt.stdout, /验证命令：npm run test:orchestrate/);
  assert.equal(fs.existsSync(path.join(cwd, 'review-tree')), false);
  const template = JSON.parse(prompt.stdout.split('\n').find(line => line.startsWith('{')));
  assert.equal(template.taskId, 'review');
  const file = path.join(cwd, 'report.json');
  for (const status of ['blocked', 'failed', 'done']) {
    const report = { ...template, status, summary: `回归：${status}`, files: [], verification: ['测试记录'], remaining: [] };
    fs.writeFileSync(file, JSON.stringify({ ...report, branch: 'other', provider: 'untrusted' }));
    const finished = run(cwd, ['task', 'finish', '--id', 'review', '--report', file]);
    assert.equal(finished.status, 0, finished.stderr);
    const [task] = JSON.parse(fs.readFileSync(manifest, 'utf8'));
    assert.equal(task.status, status);
    assert.equal(task.provider, 'manual');
    assert.equal(task.branch, 'task/review');
    assert.ok(task.createdAt <= task.updatedAt);
    assert.deepEqual(task.report, report);
    assert.equal(task.result, report.summary);
  }
});

test('invalid, mismatched and oversized reports leave the manifest intact and unlock the writer', () => {
  const cwd = fixture();
  const dir = path.join(cwd, '.orchestration');
  const manifest = path.join(dir, 'tasks.json');
  const file = path.join(cwd, 'report.json');
  assert.equal(run(cwd, ['task', 'add', '--id', 'review', '--title', '审查', '--direction', '回归']).status, 0);
  const before = fs.readFileSync(manifest, 'utf8');
  const report = { taskId: 'review', status: 'done', summary: '通过', files: [], verification: ['测试通过'], remaining: [] };
  for (const [input, message] of [
    ['{', /有效的 JSON/],
    [{ taskId: 'wrong' }, /taskId/],
    [{ status: 'running' }, /status/],
    [{ verification: [] }, /verification/],
    [{ verification: [' '] }, /verification/],
    [{ files: [42] }, /files/],
    [{ summary: '验'.repeat(22000) }, /64 KiB/],
  ]) {
    fs.writeFileSync(file, typeof input === 'string' ? input : JSON.stringify({ ...report, ...input }));
    const result = run(cwd, ['task', 'finish', '--id', 'review', '--report', file]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, message);
    assert.equal(fs.readFileSync(manifest, 'utf8'), before);
    assert.deepEqual(fs.readdirSync(dir), ['tasks.json']);
  }
});

test('failed prompt generation does not start a legacy task', () => {
  const cwd = fixture();
  const dir = path.join(cwd, '.orchestration');
  fs.mkdirSync(dir);
  const manifest = path.join(dir, 'tasks.json');
  const before = JSON.stringify([{ id: 'old', title: '旧任务', direction: '检查', status: 'planned' }]);
  fs.writeFileSync(manifest, before);
  fs.unlinkSync(path.join(cwd, 'AGENTS.md'));
  const args = ['task', 'prompt', '--id', 'old'];
  assert.match(run(cwd, args).stderr, /缺少项目文件/);
  assert.equal(fs.readFileSync(manifest, 'utf8'), before);
  fs.writeFileSync(path.join(cwd, 'AGENTS.md'), '# rules');
  assert.match(run(cwd, args).stdout, /当前状态：running/);
});

test('parallel commands preserve independent tasks and serialize duplicate IDs', async () => {
  const cwd = fixture();
  const dir = path.join(cwd, '.orchestration');
  const ids = Array.from({ length: 8 }, (_, index) => `job-${index}`);
  const add = id => exec(process.execPath, [script, 'task', 'add', '--id', id, '--title', id, '--direction', '回归'], { cwd });
  const results = await Promise.allSettled([...ids, ids[0]].map(add));
  const failures = results.filter(result => result.status === 'rejected');
  assert.equal(failures.length, 1);
  assert.match(failures[0].reason.stderr, /任务已存在/);
  const manifest = path.join(dir, 'tasks.json');
  const snapshot = path.join(cwd, 'snapshot.json');
  fs.linkSync(manifest, snapshot);
  await Promise.all(ids.map(id => exec(process.execPath, [script, 'task', 'finish', '--id', id, '--result', id], { cwd })));
  assert.ok(JSON.parse(fs.readFileSync(snapshot, 'utf8')).every(task => task.status === 'planned'));
  const tasks = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  assert.deepEqual(tasks.map(task => task.id).sort(), ids);
  assert.ok(tasks.every(task => task.status === 'done' && task.result === task.id));
  assert.deepEqual(fs.readdirSync(dir), ['tasks.json']);
});
