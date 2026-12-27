import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { after, test } from 'node:test';
import { HubStore } from '../dist/db/store.js';
import { validateTaskGraph, TaskGraphValidationError } from '../dist/chat/task-graph.js';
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
