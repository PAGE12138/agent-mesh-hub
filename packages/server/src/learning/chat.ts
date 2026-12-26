import { LOCAL_STUDY_NODE, type ConversationRecord, type StudyAction, type WorkspaceRecord } from '@agenthub/shared';
import type { FastifyInstance } from 'fastify';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { z } from 'zod';
import { runRegistry } from '../chat/run-registry.js';
import type { HubStore } from '../db/store.js';
import { hubEvents } from '../events.js';
import { overview, setTutor, tryExercise, tutorTurn } from './engine.js';
import { runPythonAnswer } from './runner.js';
import { runInput } from './activities.js';
import { configuredTutor } from './model.js';
import { studyRoot } from './workspace.js';

export function studyWorkspace(db: HubStore, conv: ConversationRecord) {
  const ws = conv.workspaceId && db.getWorkspace(conv.workspaceId);
  // Remote workspaces retain the learning badge but run through the ordinary
  // SSH agent path so the chosen Agent can teach, inspect, and edit its cwd.
  return ws && ws.learning && canUseLocalStudy(db, ws) ? ws : null;
}

// Keep old local fixtures and manually mounted offline nodes usable. Once a
// node is online, its learning chat always uses the selected remote Agent.
export function canUseLocalStudy(db: HubStore, ws: WorkspaceRecord) {
  if (ws.nodeId === LOCAL_STUDY_NODE) return true;
  const node = db.getNode(ws.nodeId);
  return node?.status === 'offline' && path.isAbsolute(ws.path) && existsSync(ws.path) &&
    Boolean(db.loadStudy(path.resolve(ws.path)));
}

export function workspaceRunning(db: HubStore, id: string) {
  return db.listConversations().some(c => c.workspaceId === id && (db.hasStreamingMessage(c.id) || db.hasRunningPeer(c.id)));
}

const message = (e: unknown) => e instanceof Error ? e.message : '学习工作区不可用';

export function registerStudyRoutes(app: FastifyInstance, db: HubStore) {
  const running = new Set<string>();
  app.post('/api/chats/:id/learning/python', async (request, reply) => {
    const id = (request.params as { id: string }).id;
    const conv = db.getConversation(id);
    const ws = conv?.workspaceId && db.getWorkspace(conv.workspaceId);
    if (!ws || !ws.learning || canUseLocalStudy(db, ws)) {
      return reply.code(400).send({ error: '请在设备学习工作区试跑' });
    }
    const input = z.object({
      source: z.string().max(16000).refine(s => !!s.trim() && !s.includes('\0')),
      stdin: z.string().max(4000),
    }).strict().safeParse(request.body);
    if (!input.success) return reply.code(400).send({ error: '代码或输入数据无效' });
    if (running.has(id) || running.size >= 2) return reply.code(429).send({ error: '试跑忙碌，请稍后再试' });
    const ctrl = new AbortController();
    const abort = () => ctrl.abort();
    running.add(id);
    reply.raw.once('close', abort);
    try {
      const { source, stdin } = input.data;
      const { result } = await runPythonAnswer(source, stdin, ctrl.signal);
      return { result };
    } catch (e) { return reply.code(400).send({ error: message(e) }); }
    finally { running.delete(id); reply.raw.off('close', abort); }
  });
  app.post('/api/workspaces/learning', async (request, reply) => {
    const input = z.object({ path: z.string().trim().min(1).max(4096) }).strict().safeParse(request.body);
    if (!input.success) return reply.code(400).send({ error: '请输入 Hub 本地学习目录' });
    try {
      const root = studyRoot(input.data.path);
      const progress = overview(db, root);
      const existing = db.listWorkspaces().find(w => w.nodeId === LOCAL_STUDY_NODE && path.resolve(w.path) === root);
      const ws = existing ?? db.createWorkspace({ nodeId: LOCAL_STUDY_NODE, name: path.basename(root), path: root });
      const workspace = db.setLearning(ws.id, true);
      hubEvents.broadcast('workspace.updated', workspace);
      return { workspace, progress };
    } catch (e) { return reply.code(400).send({ error: message(e) }); }
  });
  app.patch('/api/workspaces/:id/learning', async (request, reply) => {
    const ws = db.getWorkspace((request.params as { id: string }).id);
    if (!ws) return reply.code(404).send({ error: '工作区不存在' });
    const input = z.object({ enabled: z.boolean() }).strict().safeParse(request.body);
    if (!input.success) return reply.code(400).send({ error: '开关参数无效' });
    if (!input.data.enabled && ws.nodeId === LOCAL_STUDY_NODE) return reply.code(400).send({ error: '该本地工作区仅用于学习' });
    if (workspaceRunning(db, ws.id)) return reply.code(409).send({ error: '请先等待工作区任务结束' });
    try {
      // Remote learning workspaces use the selected node/agent as a normal
      // chat. The local exercise engine is only available to Hub-local paths.
      const progress = input.data.enabled && canUseLocalStudy(db, ws)
        ? overview(db, studyRoot(ws.path)) : null;
      const workspace = db.setLearning(ws.id, input.data.enabled);
      hubEvents.broadcast('workspace.updated', workspace);
      return { workspace, progress };
    } catch (e) { return reply.code(400).send({ error: message(e) }); }
  });
  app.get('/api/workspaces/:id/learning', async (request, reply) => {
    const ws = db.getWorkspace((request.params as { id: string }).id);
    if (!ws?.learning) return reply.code(404).send({ error: '未启用学习模式' });
    try {
      if (!canUseLocalStudy(db, ws)) return { progress: null };
      return { progress: overview(db, studyRoot(ws.path)) };
    }
    catch (e) { return reply.code(400).send({ error: message(e) }); }
  });
  app.patch('/api/workspaces/:id/learning/tutor', async (request, reply) => {
    const ws = db.getWorkspace((request.params as { id: string }).id);
    if (!ws?.learning) return reply.code(404).send({ error: '未启用学习模式' });
    const parsed = z.object({ profileId: z.string().min(1).max(100).nullable() }).strict().safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: '导师配置无效' });
    if (workspaceRunning(db, ws.id)) return reply.code(409).send({ error: '请等待当前任务结束' });
    try {
      const root = studyRoot(ws.path);
      setTutor(db, root, parsed.data.profileId ?? undefined);
      hubEvents.broadcast('workspace.updated', ws);
      return { progress: overview(db, root) };
    } catch (e) { return reply.code(400).send({ error: message(e) }); }
  });
  app.post('/api/workspaces/:id/learning/run', async (request, reply) => {
    const ws = db.getWorkspace((request.params as { id: string }).id);
    if (!ws?.learning) return reply.code(404).send({ error: '未启用学习模式' });
    const parsed = runInput.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: '练习代码或编号无效' });
    if (workspaceRunning(db, ws.id)) return reply.code(409).send({ error: '请等待当前任务结束' });
    const ctrl = new AbortController();
    const abort = () => ctrl.abort();
    reply.raw.once('close', abort);
    try {
      const { key, source } = parsed.data;
      return { result: await tryExercise(db, studyRoot(ws.path), key, source, ctrl.signal) };
    } catch (e) { return reply.code(400).send({ error: message(e) }); }
    finally { reply.raw.off('close', abort); }
  });
}

export function startStudyTurn(db: HubStore, conv: ConversationRecord, ws: WorkspaceRecord, text: string,
  action?: StudyAction) {
  const model = configuredTutor(db, db.loadStudy(path.resolve(ws.path))?.tutorProfileId);
  const ctrl = new AbortController();
  const start = Date.now();
  let live = db.createMessage({
    conversationId: conv.id, role: 'assistant', nodeId: conv.nodeId, agent: conv.agent,
    model: model?.name || '本地练习 · 未连接 AI', content: '', status: 'streaming',
    steps: [{ id: 'study', title: '打开学习工作区', kind: 'info', ts: start, status: 'running' }],
  });
  runRegistry.register(conv.id, ctrl);
  hubEvents.broadcast('message.updated', live);
  const progress = (title: string, content = live.content) => {
    ctrl.signal.throwIfAborted();
    const updated = db.updateMessageLive(live, {
      content, steps: [{ ...live.steps[0], title }],
    }, { persistThrottleMs: 1500 });
    if (updated) { live = updated; hubEvents.broadcast('message.updated', live); }
  };
  const complete = (content: string, error: string | null) => {
    if (ctrl.signal.aborted) return;
    const updated = db.updateMessage(live.id, {
      content, status: error ? 'error' : 'done', error, durationMs: Date.now() - start,
      steps: [{ ...live.steps[0], status: error ? 'error' : 'done', title: error ? '学习任务未完成' : '学习陪练' }],
    });
    if (updated) hubEvents.broadcast('message.updated', updated);
  };
  // Let the POST return its streaming placeholder before sending SSE updates.
  setImmediate(async () => {
    try {
      ctrl.signal.throwIfAborted();
      const result = await tutorTurn(db, studyRoot(ws.path), text, ctrl.signal, progress, undefined, action, model);
      complete(result, null);
    } catch (e) {
      complete(live.content, message(e));
    } finally { runRegistry.unregister(conv.id, ctrl); }
  });
  return live;
}
