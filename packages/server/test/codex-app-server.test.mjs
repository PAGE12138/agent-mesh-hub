import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runCodexAppServer } from '../dist/chat/codex-app-server.js';
import { captureCodexChildren } from '../dist/chat/codex-children.js';
import { expandSlashCommandPrompt } from '../dist/ssh/remote-commands.js';

function createMockConn(handler) {
  const sent = [];
  const execCommands = [];
  const conn = {
    supportsBidirectionalStream: true,
    async exec(cmd, opts) {
      execCommands.push({ cmd, stdin: opts?.stdin });
      return { code: 0, stdout: '', stderr: '' };
    },
    async execStream(cmd, opts) {
      execCommands.push({ cmd });
      return new Promise((resolve) => {
        let ended = false;
        const emit = (obj) => {
          opts.onStdoutLine(typeof obj === 'string' ? obj : JSON.stringify(obj));
        };
        const finish = (code = 0, stderr = '') => {
          if (ended) return;
          ended = true;
          resolve({ code, stderr });
        };
        opts.signal?.addEventListener('abort', () => finish(130, 'Aborted'), { once: true });
        opts.onStdinReady?.({
          write(data) {
            for (const line of String(data).split('\n')) {
              if (!line.trim()) continue;
              const msg = JSON.parse(line);
              sent.push(msg);
              handler(msg, emit, finish);
            }
          },
          end() {
            finish(0, '');
          },
        });
      });
    },
  };
  return { conn, sent, execCommands };
}

test('spawn acknowledgement after an empty start is pending, not a completed task', () => {
  const steps = new Map();
  const update = (status, agentsStates = {}) => captureCodexChildren('parent', {
    type: 'collabAgentToolCall', tool: 'spawnAgent', senderThreadId: 'parent', receiverThreadIds: ['child'],
    status, agentsStates,
  }, key => steps.get(key), (key, step) => steps.set(key, step));
  update('inProgress');
  update('completed');
  assert.equal(steps.get('codex-child:child').codexChild.status, 'pending');
  update('completed', { child: { status: 'running' } });
  update('completed');
  assert.equal(steps.get('codex-child:child').codexChild.status, 'running');
});

test('parallel is Codex-only, requests isolated handoff and requires explicit commit opt-in', () => {
  const request = '/parallel 先测试\n再检查';
  assert.equal(expandSlashCommandPrompt('claude', request), request);
  const prompt = expandSlashCommandPrompt('codex', request);
  for (const instruction of ['先测试\n再检查', 'AGENTS.md', 'HANDOFF.md', 'worktree', '本次不提交 Git']) {
    assert.ok(prompt.includes(instruction));
  }
  assert.match(expandSlashCommandPrompt('codex', '/parallel --commit 一项功能'), /仅提交本任务文件/);
  assert.match(expandSlashCommandPrompt('codex', '/parallel --commit'), /不要执行任务/);
});

test('Codex children retain per-thread reports without leaking child output or completing the parent', async () => {
  const { conn } = createMockConn((msg, emit) => {
    if (msg.method === 'initialize') emit({ id: msg.id, result: {} });
    if (msg.method === 'thread/start') emit({ id: msg.id, result: { thread: { id: 'parent' } } });
    if (msg.method !== 'turn/start') return;
    emit({ id: msg.id, result: { turn: { id: 'main-turn' } } });
    const notification = (method, params) => emit({ method, params: { threadId: 'parent', ...params } });
    const tool = (name, targets, agentsStates, extra) => notification('item/completed', { item: {
      type: 'collabAgentToolCall', tool: name, senderThreadId: 'parent', id: name, status: 'completed',
      receiverThreadIds: targets, agentsStates, ...extra,
    } });
    tool('spawnAgent', ['child-1'], {}, { prompt: '测试', model: 'test-model' });
    tool('spawnAgent', ['child-2'], {}, { prompt: '检查' });
    tool('spawnAgent', ['child-3'], {});
    tool('spawnAgent', ['stray'], {}, { senderThreadId: 'other' });
    notification('item/completed', { item: { type: 'subAgentActivity', agentThreadId: 'child-1', agentPath: 'review', kind: 'started' } });
    notification('item/agentMessage/delta', { threadId: 'child-1', delta: 'child text' });
    notification('item/agentMessage/delta', { turnId: 'previous', delta: 'old text' });
    notification('turn/completed', { threadId: 'child-1', turn: { status: 'failed' } });
    tool('wait', ['child-1', 'child-2'], {
      'child-1': { status: 'completed', message: '通过' },
      'child-2': { status: 'errored', message: '错'.repeat(30000) },
    });
    tool('closeAgent', ['child-1'], { 'child-1': { status: 'shutdown' } });
    notification('item/agentMessage/delta', { delta: 'parent text' });
    notification('turn/completed', { turn: { id: 'main-turn', status: 'completed' } });
  });
  const res = await runCodexAppServer({
    conn, cwd: '/project', cdSafe: 'cd /project', envInit: '', pidWrap: '', memPrefix: '', tmpDir: '/tmp',
    prompt: 'parallel', model: '', effort: '', remoteSessionId: null, imagePaths: [], startedAt: Date.now(),
    isIsolated: true, onSessionId() {}, onUpdate() {},
  });
  assert.equal(res.error, null);
  assert.equal(res.content, 'parent text');
  const children = res.steps.map(step => step.codexChild).filter(Boolean);
  assert.deepEqual(children.map(child => [child.threadId, child.status]), [
    ['child-1', 'completed'], ['child-2', 'failed'], ['child-3', 'unknown'],
  ]);
  assert.equal(children[0].prompt, '测试');
  assert.equal(children[0].path, 'review');
  assert.equal(children[0].model, 'test-model');
  assert.equal(children[0].result, '通过');
  assert.ok(children[1].result.length < 17000);
});

test('runCodexAppServer handles initialize, thread/start, streaming deltas, steps, usage, and turn/completed', async () => {
  const updates = [];
  let capturedSid = null;
  const { conn, sent, execCommands } = createMockConn((msg, emit) => {
    if (msg.method === 'initialize') {
      emit({ jsonrpc: '2.0', id: msg.id, result: { userAgent: 'ovis/0.180.0' } });
    } else if (msg.method === 'thread/start') {
      emit({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr-123' } } });
    } else if (msg.method === 'turn/start') {
      emit({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 'turn-1' } } });
      emit({
        jsonrpc: '2.0',
        method: 'item/reasoning/summaryTextDelta',
        params: { threadId: 'thr-123', turnId: 'turn-1', itemId: 'rs-1', delta: 'Thinking...', summaryIndex: 0 },
      });
      emit({
        jsonrpc: '2.0',
        method: 'item/started',
        params: { threadId: 'thr-123', turnId: 'turn-1', item: { id: 'cmd-1', type: 'commandExecution', command: 'ls -la' } },
      });
      emit({
        jsonrpc: '2.0',
        method: 'item/commandExecution/outputDelta',
        params: { threadId: 'thr-123', turnId: 'turn-1', itemId: 'cmd-1', delta: 'README.md\n' },
      });
      emit({
        jsonrpc: '2.0',
        method: 'item/completed',
        params: {
          threadId: 'thr-123',
          turnId: 'turn-1',
          item: { id: 'cmd-1', type: 'commandExecution', command: 'ls -la', aggregatedOutput: 'README.md\n', exitCode: 0, status: 'completed' },
        },
      });
      emit({
        jsonrpc: '2.0',
        method: 'item/agentMessage/delta',
        params: { threadId: 'thr-123', turnId: 'turn-1', itemId: 'msg-1', delta: 'Hello ' },
      });
      emit({
        jsonrpc: '2.0',
        method: 'item/agentMessage/delta',
        params: { threadId: 'thr-123', turnId: 'turn-1', itemId: 'msg-1', delta: 'Ovis!' },
      });
      emit({
        jsonrpc: '2.0',
        method: 'thread/tokenUsage/updated',
        params: {
          threadId: 'thr-123',
          turnId: 'turn-1',
          tokenUsage: {
            last: { inputTokens: 120, cachedInputTokens: 20, outputTokens: 15, reasoningOutputTokens: 5, totalTokens: 140 },
            total: { inputTokens: 120, cachedInputTokens: 20, outputTokens: 15, reasoningOutputTokens: 5, totalTokens: 140 },
            modelContextWindow: 258400,
          },
        },
      });
      emit({
        jsonrpc: '2.0',
        method: 'turn/completed',
        params: { threadId: 'thr-123', turn: { id: 'turn-1', status: 'completed', error: null } },
      });
    }
  });

  const res = await runCodexAppServer({
    conn,
    winNode: false,
    envInit: '',
    cdSafe: 'cd /tmp',
    pidWrap: '',
    memPrefix: '',
    tmpDir: '/tmp/ovis-test-as',
    cwd: '/tmp',
    prompt: 'hi',
    model: 'gpt-6.3-astra',
    effort: 'medium',
    remoteSessionId: null,
    imagePaths: ['/tmp/ovis-test-as/img.png'],
    isIsolated: false,
    mcpUrl: 'http://127.0.0.1:8787/mcp',
    runToken: 'tok-abc',
    startedAt: Date.now(),
    onSessionId: (sid) => { capturedSid = sid; },
    onUpdate: (u) => updates.push(u),
  });

  assert.equal(res.unsupported, undefined);
  assert.equal(res.error, null);
  assert.equal(res.sessionId, 'thr-123');
  assert.equal(capturedSid, 'thr-123');
  assert.equal(res.content, 'Hello Ovis!');
  assert.equal(res.usage?.inputTokens, 120);
  assert.equal(res.usage?.outputTokens, 15);
  assert.equal(res.usage?.contextWindow, 258400);
  assert.ok(res.steps.some((s) => s.kind === 'thinking'));
  assert.ok(res.steps.some((s) => s.toolName === 'commandExecution' && s.outputPreview?.includes('README.md')));
  assert.ok(updates.length > 0);
  // Token piped via stdin, never in argv
  assert.ok(execCommands[0].cmd.includes('umask 077'));
  assert.ok(!execCommands.some((e) => e.cmd.includes('tok-abc')));
  const turnReq = sent.find((m) => m.method === 'turn/start');
  assert.equal(turnReq.params.input[0].type, 'localImage');
  assert.equal(turnReq.params.input[1].text, 'hi');
  const threadReq = sent.find((m) => m.method === 'thread/start');
  assert.equal(threadReq.params.config.mcp_servers.agenthub.env_http_headers.Authorization, 'AGENTHUB_AUTH');
});

test('runCodexAppServer uses thread/resume and sends turn/interrupt on abort', async () => {
  const ac = new AbortController();
  let interrupted = false;
  const { conn, sent } = createMockConn((msg, emit) => {
    if (msg.method === 'initialize') {
      emit({ jsonrpc: '2.0', id: msg.id, result: {} });
    } else if (msg.method === 'thread/resume') {
      assert.equal(msg.params.threadId, 'existing-thread');
      emit({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'existing-thread' } } });
    } else if (msg.method === 'turn/start') {
      emit({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 'turn-abort' } } });
      setTimeout(() => ac.abort(), 20);
    } else if (msg.method === 'turn/interrupt') {
      assert.equal(msg.params.threadId, 'existing-thread');
      assert.equal(msg.params.turnId, 'turn-abort');
      interrupted = true;
    }
  });

  const res = await runCodexAppServer({
    conn,
    winNode: false,
    envInit: '',
    cdSafe: 'cd /tmp',
    pidWrap: '',
    memPrefix: '',
    tmpDir: '/tmp/ovis-test-as2',
    cwd: '/tmp',
    prompt: 'wait',
    model: '',
    effort: '',
    remoteSessionId: 'existing-thread',
    imagePaths: [],
    isIsolated: true,
    mcpUrl: '',
    runToken: '',
    startedAt: Date.now(),
    signal: ac.signal,
    onSessionId: () => {},
    onUpdate: () => {},
  });

  assert.equal(interrupted, true);
  assert.equal(res.error, '已手动停止运行');
  assert.ok(sent.some((m) => m.method === 'thread/resume'));
});

test('runCodexAppServer signals unsupported when CLI lacks app-server subcommand', async () => {
  const { conn } = createMockConn((_msg, _emit, finish) => {
    finish(2, "error: unrecognized subcommand 'app-server'");
  });

  const res = await runCodexAppServer({
    conn,
    winNode: false,
    envInit: '',
    cdSafe: 'cd /tmp',
    pidWrap: '',
    memPrefix: '',
    tmpDir: '/tmp/ovis-test-as3',
    cwd: '/tmp',
    prompt: 'hi',
    model: '',
    effort: '',
    remoteSessionId: null,
    imagePaths: [],
    isIsolated: true,
    mcpUrl: '',
    runToken: '',
    startedAt: Date.now(),
    onSessionId: () => {},
    onUpdate: () => {},
  });

  assert.equal(res.unsupported, true);
  assert.equal(res.error, null);
});
