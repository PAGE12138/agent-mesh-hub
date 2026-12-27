#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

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
  node scripts/ovis-orchestrator.mjs task add --id review --title "审查" --direction "回归测试" [--branch task/review] [--worktree PATH] [--scope "允许修改范围"] [--verify "验证命令"]
  node scripts/ovis-orchestrator.mjs task start --id review
  node scripts/ovis-orchestrator.mjs task finish --id review --result "4/4" --note "已验证"
  node scripts/ovis-orchestrator.mjs task finish --id review --report .orchestration/review.json
  node scripts/ovis-orchestrator.mjs task update --id review --status done --result "4/4"
  node scripts/ovis-orchestrator.mjs task prompt --id review
  node scripts/ovis-orchestrator.mjs task list

命令说明
  prompt    生成子对话启动提示，要求先读取三份项目文件
  validate  检查 HANDOFF.md 是否包含五段式交接结构
  archive   将当前 HANDOFF.md 保存到 .orchestration/handoffs
  compact   生成压缩候选文件。加 --apply 才会替换 HANDOFF.md
  task      维护主控任务清单，清单保存在 .orchestration/tasks.json
  task start/finish 记录人工子任务的开始和结果，prompt 会将 planned 标为 running，不创建会话
`);
}

function option(args, name) {
  const index = args.indexOf(name);
  if (index < 0) return undefined;
  const value = args[index + 1]?.trim();
  if (value === undefined || value.startsWith('--')) throw new Error(`${name} 缺少参数值`);
  return value;
}

function readTasks() {
  if (!fs.existsSync(manifestPath)) return [];
  const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (!Array.isArray(parsed)) throw new Error('任务清单格式无效');
  return parsed;
}

function writeTasks(tasks) {
  const temporary = `${manifestPath}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, `${JSON.stringify(tasks, null, 2)}\n`, { flag: 'wx', mode: 0o600, flush: true });
    fs.renameSync(temporary, manifestPath);
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    throw error;
  }
}

async function withTaskLock(callback) {
  const lock = `${manifestPath}.lock`;
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  const deadline = Date.now() + 3000;
  for (;;) {
    try {
      fs.mkdirSync(lock);
      break;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (Date.now() >= deadline) throw new Error(`任务清单写入锁超时，请核对是否仍有写入进程：${lock}`);
      await delay(25);
    }
  }
  try {
    return callback();
  } finally {
    fs.rmdirSync(lock);
  }
}

function readReport(file, id) {
  const limit = 64 * 1024;
  const stat = fs.statSync(file);
  if (!stat.isFile() || stat.size > limit) throw new Error('报告必须是 64 KiB 以内的 JSON 文件');
  const content = fs.readFileSync(file);
  if (content.length > limit) throw new Error('报告超过 64 KiB');
  let report;
  try {
    report = JSON.parse(content.toString('utf8'));
  } catch {
    throw new Error('报告不是有效的 JSON');
  }
  if (report?.taskId !== id) throw new Error('报告 taskId 与任务编号不一致');
  const { status, summary, files, verification, remaining } = report;
  const nonempty = value => typeof value === 'string' && value.trim().length > 0;
  const strings = value => Array.isArray(value) && value.every(nonempty);
  if (!['done', 'failed', 'blocked'].includes(status) || !nonempty(summary)
    || !strings(files) || !strings(verification) || !verification.length || !strings(remaining)) {
    throw new Error('报告需要 status（done、failed 或 blocked）、summary、files、非空 verification 和 remaining');
  }
  return { taskId: id, status, summary, files, verification, remaining };
}

function taskCommand(args) {
  const action = args[0] || 'list';
  if (action !== 'finish' && args.includes('--report')) throw new Error('--report 仅用于 task finish');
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
    const now = new Date().toISOString();
    tasks.push({
      id, title, direction, provider: 'manual', status: 'planned', result: '', note: '',
      branch: option(args, '--branch') || '', worktree: option(args, '--worktree') || '',
      scope: option(args, '--scope') || '', verify: option(args, '--verify') || '',
      createdAt: now, updatedAt: now,
    });
    writeTasks(tasks);
    console.log(`已添加任务：${id}`);
    return;
  }
  if (action === 'update') {
    if (index < 0) throw new Error(`找不到任务：${id}`);
    const status = option(args, '--status');
    if (status && !['planned', 'running', 'done', 'failed', 'blocked'].includes(status)) throw new Error('status 必须是 planned、running、done、failed 或 blocked');
    const task = tasks[index];
    const result = option(args, '--result');
    if (task.report && ((status && status !== task.status) || result !== undefined)) delete task.report;
    Object.assign(task, {
      ...(status ? { status } : {}),
      ...(option(args, '--branch') !== undefined ? { branch: option(args, '--branch') } : {}),
      ...(result !== undefined ? { result } : {}),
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
    const file = option(args, '--report');
    if (file !== undefined && (!file || result !== undefined)) throw new Error('--report 需要文件路径，且不能与 --result 同用');
    if (action === 'finish' && !result && !note && !file) throw new Error('task finish 需要 --result 或 --note 或 --report');
    const report = file ? readReport(file, id) : undefined;
    const task = tasks[index];
    Object.assign(task, {
      status: report?.status ?? (action === 'start' ? 'running' : 'done'),
      report,
      result: report?.summary ?? result ?? (action === 'start' ? task.result : ''),
      ...(note !== undefined ? { note } : {}),
      updatedAt: new Date().toISOString(),
    });
    writeTasks(tasks);
    console.log(report ? `已记录任务：${id}（${report.status}）` : `${action === 'start' ? '已开始' : '已完成'}任务：${id}`);
    return;
  }
  if (action === 'prompt') {
    if (index < 0) throw new Error(`找不到任务：${id}`);
    const task = tasks[index];
    const start = task.status === 'planned';
    if (start) {
      task.status = 'running';
      task.updatedAt = new Date().toISOString();
    }
    const output = prompt(`${task.direction}。任务编号：${task.id}。标题：${task.title}。当前状态：${task.status}。
分支：${task.branch || '未指定'}。工作目录：${task.worktree || '未指定'}。并行修改前确认工作目录独立。
允许修改范围：${task.scope || '仅当前任务所需文件'}
验证命令：${task.verify || '运行最小可行验证'}
已有结果：${task.result || '暂无'}。备注：${task.note || '暂无'}`, task.id);
    if (start) writeTasks(tasks);
    console.log(output);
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

function prompt(task, id) {
  if (!task?.trim()) throw new Error('prompt 需要 --task "任务描述"');
  const missing = requiredFiles.filter(file => !fs.existsSync(path.join(root, file)));
  if (missing.length) throw new Error(`缺少项目文件：${missing.join('、')}`);
  const delivery = id ? `最终只返回一个不超过 64 KiB 的 JSON 对象，不要使用代码围栏。status 取 done、failed 或 blocked。未验证时写明原因，无改动或未完成项时对应数组填 []。
{"taskId":"${id}","status":"done","summary":"摘要","files":["修改路径"],"verification":["命令及真实结果"],"remaining":["未完成项"]}`
    : '在回复中给出改动文件、验证结果、失败点和下一步建议。';
  return `你是 Ovis 的子任务 Agent。

开始前依次读取 AGENTS.md、PROJECT_STATUS.md、HANDOFF.md。
当前子任务是：${task.trim()}

只修改当前子任务所需文件。完成后运行验证。${delivery}
接近 60～75 轮时停止扩展范围，先把进度写回 HANDOFF.md，再结束本次子任务。
不要删除 data/agenthub.db，不要推送 Git，不要重启 Hub。
`;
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
    console.log(prompt(taskIndex >= 0 ? args.slice(taskIndex + 1).join(' ') : ''));
  } else if (command === 'task') {
    if (!args.length || args[0] === 'list') taskCommand(args);
    else await withTaskLock(() => taskCommand(args));
  } else throw new Error(`未知命令：${command}`);
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
