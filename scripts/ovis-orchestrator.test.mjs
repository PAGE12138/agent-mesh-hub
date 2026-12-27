import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import test from 'node:test';

const script = path.join(process.cwd(), 'scripts', 'ovis-orchestrator.mjs');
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
