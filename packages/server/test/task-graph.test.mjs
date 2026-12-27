import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { after, test } from 'node:test';
import { HubStore } from '../dist/db/store.js';
import {
  validateTaskGraph,
  TaskGraphValidationError,
  taskGraphNodeDisposition,
  recoverInterruptedTaskGraphPlans,
} from '../dist/chat/task-graph.js';
import { registerApiRoutes } from '../dist/routes/api.js';

test('task graph validation rejects duplicate IDs, missing dependencies and cycles', () => {
  assert.throws(() => validateTaskGraph([
    { id: 'a', title: 'A', prompt: 'a', targetNodeId: 'n', targetAgent: 'agy' },
    { id: 'a', title: 'A2', prompt: 'a', targetNodeId: 'n', targetAgent: 'agy' },
  ]), TaskGraphValidationError);
  assert.throws(() => validateTaskGraph([
    { id: 'a', title: 'A', prompt: 'a', targetNodeId: 'n', targetAgent: 'agy', dependsOn: ['missing'] },
  ]), /不存在/);
  assert.throws(() => validateTaskGraph([
    { id: 'a', title: 'A', prompt: 'a', targetNodeId: 'n', targetAgent: 'agy', dependsOn: ['b'] },
    { id: 'b', title: 'B', prompt: 'b', targetNodeId: 'n', targetAgent: 'agy', dependsOn: ['a'] },
  ]), /循环依赖/);
  const valid = validateTaskGraph([
    { id: 'base', title: 'Base', prompt: 'base', targetNodeId: 'n', targetAgent: 'agy' },
    { id: 'fallback', title: 'Fallback', prompt: 'fallback', targetNodeId: 'n', targetAgent: 'agy', dependsOn: ['base'], condition: { taskId: 'base', status: 'error' } },
  ]);
  assert.deepEqual(valid[1].dependsOn, ['base']);
});

test('task graph plans persist node dependencies, conditions and status updates', () => {
  const db = new HubStore(':memory:');
  const node = db.upsertNode({ id: 'node-a', host: 'fixture.invalid', name: 'A', username: 'fixture', agents: ['agy'] });
  const chat = db.createConversation({ nodeId: node.id, agent: 'agy', cwd: '/tmp' });
  const plan = db.createTaskGraphPlan({
    conversationId: chat.id,
    parentMessageId: 'message-a',
    title: '并行构建',
    nodes: [
      { id: 'one', title: '第一步', prompt: 'one', targetNodeId: node.id, targetAgent: 'agy' },
      { id: 'two', title: '第二步', prompt: '{{one.result}}', targetNodeId: node.id, targetAgent: 'agy', dependsOn: ['one'], condition: { taskId: 'one', status: 'done' } },
    ],
  });
  assert.equal(plan.status, 'draft');
  assert.deepEqual(plan.nodes[1].dependsOn, ['one']);
  assert.deepEqual(plan.nodes[1].condition, { taskId: 'one', status: 'done' });
  const runningNode = db.updateTaskGraphNode('one', { status: 'running', startedAt: 10 });
  assert.equal(runningNode.status, 'running');
  const finished = db.updateTaskGraphNode('one', { status: 'done', resultText: 'ok', finishedAt: 20 });
  assert.equal(finished.resultText, 'ok');
  const updated = db.updateTaskGraphPlan(plan.id, { status: 'done', resultText: '汇聚' });
  assert.equal(updated.status, 'done');
  assert.equal(db.getTaskGraphPlan(plan.id).nodes[0].status, 'done');
  db.close();
});

test('conditional nodes still require every other dependency to succeed', () => {
  const branch = { id: 'branch', status: 'error' };
  const healthy = { id: 'healthy', status: 'done' };
  const failed = { id: 'failed', status: 'error' };
  const node = {
    id: 'fallback', dependsOn: ['branch', 'healthy'],
    condition: { taskId: 'branch', status: 'error' },
  };
  assert.equal(taskGraphNodeDisposition(node, new Map([
    ['branch', branch], ['healthy', healthy],
  ])), 'ready');
  assert.equal(taskGraphNodeDisposition(node, new Map([
    ['branch', branch], ['healthy', failed],
  ])), 'blocked');
});

test('interrupted plans become manually restartable without clearing completed nodes', () => {
  const db = new HubStore(':memory:');
  const node = db.upsertNode({ id: 'node-recovery', host: 'fixture.invalid', name: 'Recovery', username: 'fixture', agents: ['agy'] });
  const chat = db.createConversation({ nodeId: node.id, agent: 'agy', cwd: '/tmp' });
  const plan = db.createTaskGraphPlan({
    conversationId: chat.id,
    title: '恢复测试',
    nodes: [
      { id: 'finished', title: '已完成', prompt: 'first', targetNodeId: node.id, targetAgent: 'agy' },
      { id: 'interrupted', title: '中断', prompt: 'second', targetNodeId: node.id, targetAgent: 'agy' },
    ],
  });
  db.updateTaskGraphNode('finished', { status: 'done', resultText: 'kept', finishedAt: 1 });
  db.updateTaskGraphNode('interrupted', { status: 'running', startedAt: 2 });
  db.updateTaskGraphPlan(plan.id, { status: 'running' });

  assert.deepEqual(recoverInterruptedTaskGraphPlans(db), [plan.id]);
  const recovered = db.getTaskGraphPlan(plan.id);
  assert.equal(recovered.status, 'stopped');
  assert.equal(recovered.nodes[0].status, 'done');
  assert.equal(recovered.nodes[0].resultText, 'kept');
  assert.equal(recovered.nodes[1].status, 'error');
  assert.match(recovered.nodes[1].error, /结果可能不确定/);
  db.close();
});

test('task graph API creates a validated draft without contacting SSH', async t => {
  const db = new HubStore(':memory:');
  const node = db.upsertNode({ id: 'node-api', host: 'fixture.invalid', name: 'API', username: 'fixture', agents: ['agy'] });
  const chat = db.createConversation({ nodeId: node.id, agent: 'agy', cwd: '/tmp' });
  const app = Fastify();
  registerApiRoutes(app, db, { get: () => ({ exec: async () => ({ code: 0, stdout: '', stderr: '' }) }) }, new Set());
  t.after(async () => { await app.close(); db.close(); });
  const created = await app.inject({
    method: 'POST', url: `/api/chats/${chat.id}/task-plans`, payload: {
      title: '测试计划', autoStart: false,
      nodes: [{ id: 'first', prompt: '检查代码', targetNodeId: node.id, targetAgent: 'agy' }],
    },
  });
  assert.equal(created.statusCode, 200);
  const body = created.json();
  assert.equal(body.plan.status, 'draft');
  const listed = await app.inject({ method: 'GET', url: `/api/chats/${chat.id}/task-plans` });
  assert.equal(listed.json().plans.length, 1);
});
