#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const handoffPath = path.join(root, 'HANDOFF.md');
const manifestPath = path.join(root, '.orchestration', 'tasks.json');
const requiredFiles = ['AGENTS.md', 'PROJECT_STATUS.md', 'HANDOFF.md'];
const sections = [
  '当前总目标与验收标准',
  '已完成改动清单',
  '已运行验证与真实结果',
  '未完成事项与下一步第一条指令',
  '关键约束与已排雷结论',
];

function fail(message) {
  console.error(`ovis-orchestrator: ${message}`);
  process.exitCode = 1;
}

function usage() {
  console.log(`用法
  node scripts/ovis-orchestrator.mjs prompt --task "任务描述"
  node scripts/ovis-orchestrator.mjs validate
  node scripts/ovis-orchestrator.mjs archive
  node scripts/ovis-orchestrator.mjs compact [--apply]
  node scripts/ovis-orchestrator.mjs task add --id review --title "审查" --direction "回归测试"
  node scripts/ovis-orchestrator.mjs task start --id review
  node scripts/ovis-orchestrator.mjs task finish --id review --result "4/4" --note "已验证"
  node scripts/ovis-orchestrator.mjs task update --id review --status done --result "4/4"
  node scripts/ovis-orchestrator.mjs task prompt --id review
  node scripts/ovis-orchestrator.mjs task list

命令说明
  prompt    生成子对话启动提示，要求先读取三份项目文件
  validate  检查 HANDOFF.md 是否包含五段式交接结构
  archive   将当前 HANDOFF.md 保存到 .orchestration/handoffs
  compact   生成压缩候选文件。加 --apply 才会替换 HANDOFF.md
  task      维护主控任务清单，清单保存在 .orchestration/tasks.json
  task start/finish 记录子任务开始和完成，prompt 也会自动开始 planned 任务
`);
}

function option(args, name) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1]?.trim() : undefined;
}

function readTasks() {
  if (!fs.existsSync(manifestPath)) return [];
  const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (!Array.isArray(parsed)) throw new Error('任务清单格式无效');
  return parsed;
}

function writeTasks(tasks) {
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  fs.writeFileSync(manifestPath, `${JSON.stringify(tasks, null, 2)}\n`);
}

function taskCommand(args) {
  const action = args[0] || 'list';
  const tasks = readTasks();
  if (action === 'list') {
    if (!tasks.length) return console.log('暂无主控任务');
    for (const task of tasks) console.log(`${task.id}\t${task.status}\t${task.title}\t${task.direction}`);
    return;
  }
  const id = option(args, '--id');
  if (!id || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(id)) throw new Error('task 需要有效的 --id');
  const index = tasks.findIndex(task => task.id === id);
  if (action === 'add') {
    if (index >= 0) throw new Error(`任务已存在：${id}`);
    const title = option(args, '--title');
    const direction = option(args, '--direction');
    if (!title || !direction) throw new Error('task add 需要 --title 和 --direction');
    tasks.push({ id, title, direction, branch: option(args, '--branch') || '', status: 'planned', result: '', note: '', updatedAt: new Date().toISOString() });
    writeTasks(tasks);
    console.log(`已添加任务：${id}`);
    return;
  }
  if (action === 'update') {
    if (index < 0) throw new Error(`找不到任务：${id}`);
    const status = option(args, '--status');
    if (status && !['planned', 'running', 'done', 'blocked'].includes(status)) throw new Error('status 必须是 planned、running、done 或 blocked');
    const task = tasks[index];
    Object.assign(task, {
      ...(status ? { status } : {}),
      ...(option(args, '--branch') !== undefined ? { branch: option(args, '--branch') } : {}),
      ...(option(args, '--result') !== undefined ? { result: option(args, '--result') } : {}),
      ...(option(args, '--note') !== undefined ? { note: option(args, '--note') } : {}),
      updatedAt: new Date().toISOString(),
    });
    writeTasks(tasks);
    console.log(`已更新任务：${id}`);
    return;
  }
  if (action === 'start' || action === 'finish') {
    if (index < 0) throw new Error(`找不到任务：${id}`);
    const result = option(args, '--result');
    const note = option(args, '--note');
    if (action === 'finish' && !result && !note) throw new Error('task finish 需要 --result 或 --note');
    const task = tasks[index];
    Object.assign(task, {
      status: action === 'start' ? 'running' : 'done',
      ...(result !== undefined ? { result } : {}),
      ...(note !== undefined ? { note } : {}),
      updatedAt: new Date().toISOString(),
    });
    writeTasks(tasks);
    console.log(`${action === 'start' ? '已开始' : '已完成'}任务：${id}`);
    return;
  }
  if (action === 'prompt') {
    if (index < 0) throw new Error(`找不到任务：${id}`);
    const task = tasks[index];
    if (task.status === 'planned') {
      task.status = 'running';
      task.updatedAt = new Date().toISOString();
      writeTasks(tasks);
    }
    prompt(`${task.direction}。任务编号：${task.id}。标题：${task.title}。当前状态：${task.status}。分支：${task.branch || '未指定'}。已有结果：${task.result || '暂无'}。备注：${task.note || '暂无'}`);
    return;
  }
  throw new Error(`未知 task 操作：${action}`);
}

function readHandoff() {
  if (!fs.existsSync(handoffPath)) throw new Error('找不到 HANDOFF.md');
  return fs.readFileSync(handoffPath, 'utf8');
}

function validateHandoff(content = readHandoff()) {
  const missing = sections.filter((title, index) => {
    const escaped = title.replace(/[.*+?^${}()|[\\]\\]/g, '\\$&');
    const pattern = new RegExp(`^##\\s+${index + 1}\\.\\s+${escaped}(?:（[^\\n]*）)?\\s*$`, 'm');
    return !pattern.test(content);
  });
  if (missing.length) throw new Error(`HANDOFF.md 缺少段落：${missing.join('、')}`);
  return true;
}

function timestamp() {
  return new Date().toISOString().replaceAll(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

function archive() {
  const content = readHandoff();
  validateHandoff(content);
  const dir = path.join(root, '.orchestration', 'handoffs');
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, `${timestamp()}.md`);
  fs.writeFileSync(target, content);
  console.log(`已归档 ${path.relative(root, target)}`);
}

function compactCandidate(content) {
  const matches = [...content.matchAll(/^##\s+\d+\.\s+.+$/gm)];
  if (!matches.length) return content;
  const output = [content.slice(0, matches[0].index).trimEnd()];
  for (let index = 0; index < matches.length; index += 1) {
    const start = matches[index].index;
    const end = matches[index + 1]?.index ?? content.length;
    const block = content.slice(start, end).trim();
    const lines = block.split('\n');
    if (lines.length <= 27) {
      output.push(block);
      continue;
    }
    output.push([
      lines.slice(0, 14).join('\n'),
      `\n> 已压缩 ${lines.length - 26} 行。完整版本见 .orchestration/handoffs。`,
      lines.slice(-12).join('\n'),
    ].join('\n'));
  }
  return `${output.join('\n\n').trim()}\n`;
}

function prompt(task) {
  if (!task?.trim()) throw new Error('prompt 需要 --task "任务描述"');
  const missing = requiredFiles.filter(file => !fs.existsSync(path.join(root, file)));
  if (missing.length) throw new Error(`缺少项目文件：${missing.join('、')}`);
  console.log(`你是 Ovis 的子任务 Agent。

开始前依次读取 AGENTS.md、PROJECT_STATUS.md、HANDOFF.md。
当前子任务是：${task.trim()}

只修改当前子任务所需文件。完成后运行最小可行验证，并在回复中给出改动文件、验证结果、失败点和下一步建议。
接近 60～75 轮时停止扩展范围，先把进度写回 HANDOFF.md，再结束本次子任务。
不要删除 data/agenthub.db，不要推送 Git，不要重启 Hub。
`);
}

const [command, ...args] = process.argv.slice(2);
try {
  if (!command || command === 'help' || command === '--help') usage();
  else if (command === 'validate') {
    validateHandoff();
    console.log('HANDOFF.md 五段式结构有效');
  } else if (command === 'archive') archive();
  else if (command === 'compact') {
    const content = readHandoff();
    validateHandoff(content);
    const candidate = compactCandidate(content);
    const target = path.join(root, '.orchestration', 'HANDOFF.compact.md');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, candidate);
    if (args.includes('--apply')) {
      archive();
      fs.copyFileSync(target, handoffPath);
      console.log('已应用压缩候选，原文已先归档');
    } else console.log(`已生成 ${path.relative(root, target)}。检查后加 --apply 才会替换 HANDOFF.md`);
  } else if (command === 'prompt') {
    const taskIndex = args.indexOf('--task');
    prompt(taskIndex >= 0 ? args.slice(taskIndex + 1).join(' ') : '');
  } else if (command === 'task') taskCommand(args);
  else throw new Error(`未知命令：${command}`);
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
