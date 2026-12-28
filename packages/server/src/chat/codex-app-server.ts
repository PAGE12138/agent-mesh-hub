import type { ChatStep, MessageUsage } from '@agenthub/shared';
import { captureCodexChildren, codexChildStep } from './codex-children.js';
import type { SshNodeConnection } from '../ssh/node-pool.js';
import { shellQuote } from '../ssh/node-pool.js';
import { encodePowerShell, psSingleQuote } from '../ssh/windows-ps.js';

export interface CodexAppServerRunOptions {
  conn: SshNodeConnection;
  winNode: boolean;
  envInit: string;
  cdSafe: string;
  pidWrap: string;
  memPrefix: string;
  tmpDir: string;
  cwd: string;
  prompt: string;
  model: string;
  effort: string;
  remoteSessionId: string | null;
  imagePaths: string[];
  isIsolated: boolean;
  mcpUrl: string;
  runToken: string;
  startedAt: number;
  signal?: AbortSignal;
  onSessionId: (sid: string) => void;
  onUpdate: (state: {
    content: string;
    steps: ChatStep[];
    stepsChanged?: boolean;
    usage?: MessageUsage | null;
    done?: boolean;
    durationMs?: number;
  }) => void;
}

export interface CodexAppServerResult {
  unsupported?: boolean;
  resumeRejected?: boolean;
  content: string;
  steps: ChatStep[];
  usage: MessageUsage | null;
  sessionId: string | null;
  durationMs: number;
  error: string | null;
}

function truncateText(text: string, maxLen: number): string {
  const s = String(text || '');
  return s.length > maxLen ? `${s.slice(0, maxLen)}\n…` : s;
}

function buildTokenAuthValue(token: string): string {
  const scheme = 'Bea' + 'rer ';
  return `${scheme}${token}`;
}

function isUnsupportedAppServerError(stderr: string): boolean {
  return /unrecognized subcommand\s+['"]?app-server|unknown subcommand\s+['"]?app-server|invalid (?:command|subcommand).*app-server/i.test(
    stderr,
  );
}

function formatMcpResult(result: unknown): string {
  if (!result || typeof result !== 'object') return '';
  const r = result as { content?: Array<{ text?: string; type?: string }> };
  if (Array.isArray(r.content)) {
    return r.content
      .map((c) => (typeof c?.text === 'string' ? c.text : c?.type ? `[${c.type}]` : ''))
      .filter(Boolean)
      .join('\n');
  }
  try {
    return JSON.stringify(result, null, 2);
  } catch {
    return String(result);
  }
}

export async function runCodexAppServer(
  opts: CodexAppServerRunOptions,
): Promise<CodexAppServerResult> {
  const steps: ChatStep[] = [
    {
      id: 'codex-as-init',
      kind: 'info',
      title: '正在连接 Codex app-server...',
      status: 'running',
      ts: Date.now(),
    },
  ];
  const stepIndex = new Map<string, number>();
  let content = '';
  let sessionId: string | null = opts.remoteSessionId || null;
  let activeTurnId: string | null = null;
  let usage: MessageUsage | null = null;
  let initDone = false;
  let resumeRejected = false;
  let turnCompleted = false;
  let turnError: string | null = null;
  let lastTransientError: string | null = null;
  let activeMsgItemId: string | null = null;
  const streamedMsgItems = new Set<string>();
  const reasoningBuffers = new Map<string, string>();
  const cmdOutputBuffers = new Map<string, string>();

  let lastEmitAt = 0;
  let emitTimer: NodeJS.Timeout | null = null;
  let lastEmittedSteps: ChatStep[] | null = null;

  const compactOlderSteps = () => {
    const cutoff = steps.length - 30;
    if (cutoff <= 0) return;
    for (let i = 0; i < cutoff; i++) {
      const st = steps[i];
      if (st.status === 'running') continue;
      const nextDetail = st.detail && st.detail.length > 320 ? `${st.detail.slice(0, 300)}\n… [已折叠]` : st.detail;
      const nextInput = st.inputPreview && st.inputPreview.length > 280 ? `${st.inputPreview.slice(0, 260)}\n… [已折叠]` : st.inputPreview;
      const nextOutput = st.outputPreview && st.outputPreview.length > 360 ? `${st.outputPreview.slice(0, 340)}\n… [已折叠]` : st.outputPreview;
      if (nextDetail !== st.detail || nextInput !== st.inputPreview || nextOutput !== st.outputPreview) {
        steps[i] = { ...st, detail: nextDetail, inputPreview: nextInput, outputPreview: nextOutput };
      }
    }
  };

  const emit = (done = false) => {
    if (emitTimer) {
      clearTimeout(emitTimer);
      emitTimer = null;
    }
    compactOlderSteps();
    const stepsChanged =
      done ||
      !lastEmittedSteps ||
      lastEmittedSteps.length !== steps.length ||
      steps.some((s, i) => s !== lastEmittedSteps![i]);
    if (stepsChanged) lastEmittedSteps = [...steps];
    lastEmitAt = Date.now();
    opts.onUpdate({
      content,
      steps: lastEmittedSteps!,
      stepsChanged,
      ...(usage ? { usage: { ...usage } } : {}),
      ...(done ? { done: true, durationMs: Date.now() - opts.startedAt } : {}),
    });
  };

  const emitThrottled = () => {
    const now = Date.now();
    const interval = steps.length >= 60 ? 320 : steps.length >= 25 ? 220 : 120;
    const wait = interval - (now - lastEmitAt);
    if (wait <= 0) emit(false);
    else if (!emitTimer) {
      emitTimer = setTimeout(() => {
        emitTimer = null;
        if (!turnCompleted && !opts.signal?.aborted) emit(false);
      }, wait);
    }
  };

  const upsertStep = (key: string, next: ChatStep) => {
    const idx = stepIndex.get(key);
    if (idx !== undefined && steps[idx]) {
      steps[idx] = next;
    } else {
      stepIndex.set(key, steps.length);
      steps.push(next);
    }
  };

  const markInitStep = (status: 'done' | 'error', title: string) => {
    if (steps[0]?.id === 'codex-as-init') {
      steps[0] = { ...steps[0], status, title };
    }
  };

  const finishRunningSteps = (status: 'done' | 'error') => {
    for (let i = 0; i < steps.length; i++) {
      if (steps[i].status === 'running') {
        const child = steps[i].codexChild;
        steps[i] = child ? codexChildStep({ ...child, status: 'unknown' }, steps[i].ts) : { ...steps[i], status };
      }
    }
  };

  // Build remote command (token passed via temp file / env, never in argv `ps`!)
  let cmd: string;
  if (opts.winNode) {
    const authLine = !opts.isIsolated && opts.runToken
      ? `$env:AGENTHUB_AUTH = ${psSingleQuote(buildTokenAuthValue(opts.runToken))}`
      : '';
    const winCwdInit = opts.cwd && opts.cwd !== '~'
      ? `Set-Location -LiteralPath ${psSingleQuote(opts.cwd)} -ErrorAction Stop`
      : `Set-Location -LiteralPath $env:USERPROFILE`;
    cmd = encodePowerShell(`
${winCwdInit}
${authLine}
& codex app-server
exit $LASTEXITCODE
`, false);
  } else {
    let authExport = '';
    if (!opts.isIsolated && opts.runToken) {
      const tokFile = shellQuote(`${opts.tmpDir}/token`);
      await opts.conn.exec(`mkdir -p ${shellQuote(opts.tmpDir)} && umask 077 && cat > ${tokFile}`, {
        stdin: buildTokenAuthValue(opts.runToken),
        timeoutMs: 8000,
      });
      authExport = `AGENTHUB_AUTH="$(cat ${tokFile})"; export AGENTHUB_AUTH; `;
    }
    cmd = `${opts.pidWrap}${opts.envInit}${opts.cdSafe} && ${authExport}exec env ${opts.memPrefix}codex app-server`;
  }

  let io: { write: (data: string) => void; end: () => void } | null = null;
  let closeTimer: NodeJS.Timeout | null = null;
  const localAbort = new AbortController();

  const onParentAbort = () => {
    if (io && sessionId && activeTurnId && !turnCompleted) {
      io.write(
        `${JSON.stringify({
          jsonrpc: '2.0',
          id: 99,
          method: 'turn/interrupt',
          params: { threadId: sessionId, turnId: activeTurnId },
        })}\n`,
      );
    }
    if (!closeTimer) {
      closeTimer = setTimeout(() => {
        try { io?.end(); } catch {}
        localAbort.abort();
      }, 250);
    }
  };
  if (opts.signal) {
    if (opts.signal.aborted) onParentAbort();
    else opts.signal.addEventListener('abort', onParentAbort, { once: true });
  }

  const sendJson = (payload: Record<string, unknown>) => {
    io?.write(`${JSON.stringify(payload)}\n`);
  };

  const buildThreadConfig = (): Record<string, unknown> | undefined => {
    const cfg: Record<string, unknown> = {};
    if (!opts.isIsolated && opts.mcpUrl && opts.runToken) {
      cfg.mcp_servers = {
        agenthub: {
          url: opts.mcpUrl,
          env_http_headers: { Authorization: 'AGENTHUB_AUTH' },
          startup_timeout_sec: 5,
        },
      };
    }
    if (opts.effort) cfg.model_reasoning_effort = opts.effort;
    return Object.keys(cfg).length > 0 ? cfg : undefined;
  };

  const resolveThreadCwd = (): string | undefined => {
    const trimmed = (opts.cwd || '').trim();
    if (!trimmed || trimmed === '~' || trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
      return undefined;
    }
    return trimmed;
  };

  const startThread = () => {
    const threadConfig = buildThreadConfig();
    const common: Record<string, unknown> = {
      approvalPolicy: 'never',
      sandbox: 'danger-full-access',
      ...(opts.model ? { model: opts.model } : {}),
      ...(resolveThreadCwd() ? { cwd: resolveThreadCwd() } : {}),
      ...(threadConfig ? { config: threadConfig } : {}),
    };
    if (opts.remoteSessionId) {
      sendJson({
        jsonrpc: '2.0',
        id: 2,
        method: 'thread/resume',
        params: {
          threadId: opts.remoteSessionId,
          excludeTurns: true,
          ...common,
        },
      });
    } else {
      sendJson({
        jsonrpc: '2.0',
        id: 2,
        method: 'thread/start',
        params: common,
      });
    }
  };

  const startTurn = (tid: string) => {
    const input: Array<Record<string, unknown>> = [];
    for (const p of opts.imagePaths) {
      input.push({ type: 'localImage', path: p });
    }
    input.push({ type: 'text', text: opts.prompt, text_elements: [] });
    sendJson({
      jsonrpc: '2.0',
      id: 3,
      method: 'turn/start',
      params: {
        threadId: tid,
        input,
        approvalPolicy: 'never',
        ...(opts.model ? { model: opts.model } : {}),
        ...(opts.effort ? { effort: opts.effort } : {}),
        ...(resolveThreadCwd() ? { cwd: resolveThreadCwd() } : {}),
      },
    });
  };

  const finishTurnSoon = () => {
    if (closeTimer) clearTimeout(closeTimer);
    closeTimer = setTimeout(() => {
      try { io?.end(); } catch {}
      localAbort.abort();
    }, 300);
  };

  const appendAgentText = (itemId: string, chunk: string) => {
    if (!chunk) return;
    if (activeMsgItemId && activeMsgItemId !== itemId && content.trim()) {
      content += '\n\n';
    }
    activeMsgItemId = itemId;
    streamedMsgItems.add(itemId);
    content += chunk;
    emitThrottled();
  };

  const handleItem = (item: Record<string, unknown>, phase: 'started' | 'completed') => {
    const type = String(item.type || '');
    if (type === 'collabAgentToolCall' || type === 'subAgentActivity') {
      if (!sessionId) return;
      captureCodexChildren(sessionId, item, key => steps[stepIndex.get(key) ?? -1], upsertStep);
      emitThrottled();
      return;
    }
    const id = String(item.id || `as-${steps.length}`);
    const status: 'running' | 'done' | 'error' =
      phase === 'started'
        ? 'running'
        : String(item.status || '').toLowerCase() === 'failed' ||
            String(item.status || '').toLowerCase() === 'declined' ||
            (type === 'commandExecution' && typeof item.exitCode === 'number' && item.exitCode !== 0)
          ? 'error'
          : 'done';
    const durationMs = typeof item.durationMs === 'number' ? item.durationMs : undefined;
    const prevIdx = stepIndex.get(id);
    const ts = prevIdx !== undefined && steps[prevIdx] ? steps[prevIdx].ts : Date.now();

    if (type === 'agentMessage') {
      if (phase === 'completed' && !streamedMsgItems.has(id) && typeof item.text === 'string' && item.text) {
        appendAgentText(id, item.text);
      }
      return;
    }

    if (type === 'reasoning') {
      const summary = Array.isArray(item.summary) ? item.summary.map(String).join('\n').trim() : '';
      const rawText = Array.isArray(item.content) ? item.content.map(String).join('\n').trim() : '';
      const detail = summary || rawText || reasoningBuffers.get(id) || '';
      upsertStep(id, {
        id,
        kind: 'thinking',
        title: phase === 'started' ? '思考中' : '思考',
        detail: detail ? truncateText(detail, 1200) : undefined,
        status,
        ts,
        ...(durationMs !== undefined ? { durationMs } : {}),
      });
      emitThrottled();
      return;
    }

    if (type === 'commandExecution') {
      const command = String(item.command || '').trim();
      const out =
        typeof item.aggregatedOutput === 'string' && item.aggregatedOutput
          ? item.aggregatedOutput
          : cmdOutputBuffers.get(id) || '';
      const exitNote = typeof item.exitCode === 'number' && item.exitCode !== 0 ? ` (exit ${item.exitCode})` : '';
      upsertStep(id, {
        id,
        kind: 'ssh',
        title: `执行命令${exitNote}`,
        toolName: 'commandExecution',
        detail: command ? truncateText(command, 160) : undefined,
        inputPreview: command ? truncateText(command, 900) : undefined,
        outputPreview: out ? truncateText(out, 1200) : undefined,
        status,
        ts,
        ...(durationMs !== undefined ? { durationMs } : {}),
      });
      emitThrottled();
      return;
    }

    if (type === 'fileChange') {
      const changes = Array.isArray(item.changes) ? item.changes : [];
      const paths = changes
        .map((c) => {
          const obj = c as { path?: string; kind?: string };
          return obj?.path ? `${obj.kind ? `${obj.kind}: ` : ''}${obj.path}` : '';
        })
        .filter(Boolean);
      const diffPreview = changes
        .map((c) => (typeof (c as { diff?: string })?.diff === 'string' ? (c as { diff: string }).diff : ''))
        .filter(Boolean)
        .join('\n');
      upsertStep(id, {
        id,
        kind: 'tool',
        title: paths.length > 0 ? `修改 ${paths.length} 个文件` : '修改文件',
        toolName: 'fileChange',
        detail: paths.slice(0, 4).join(', ') || undefined,
        inputPreview: paths.join('\n') || undefined,
        outputPreview: diffPreview ? truncateText(diffPreview, 1200) : undefined,
        status,
        ts,
        ...(durationMs !== undefined ? { durationMs } : {}),
      });
      emitThrottled();
      return;
    }

    if (type === 'mcpToolCall') {
      const server = String(item.server || '');
      const tool = String(item.tool || 'tool');
      const fullName = server ? `${server}__${tool}` : tool;
      let inputPrev = '';
      if (item.arguments !== undefined) {
        try { inputPrev = JSON.stringify(item.arguments, null, 2); } catch { inputPrev = String(item.arguments); }
      }
      const errMsg =
        item.error && typeof item.error === 'object' && 'message' in item.error
          ? String((item.error as { message?: unknown }).message || '')
          : '';
      const outPrev = errMsg || formatMcpResult(item.result);
      upsertStep(id, {
        id,
        kind: 'tool',
        title: `调用工具: ${fullName}`,
        toolName: fullName,
        inputPreview: inputPrev ? truncateText(inputPrev, 900) : undefined,
        outputPreview: outPrev ? truncateText(outPrev, 1200) : undefined,
        status: errMsg ? 'error' : status,
        ts,
        ...(durationMs !== undefined ? { durationMs } : {}),
      });
      emitThrottled();
      return;
    }

    if (type === 'webSearch') {
      const query = String(item.query || '').trim();
      upsertStep(id, {
        id,
        kind: 'tool',
        title: '网页搜索',
        toolName: 'webSearch',
        detail: query ? truncateText(query, 160) : undefined,
        status,
        ts,
      });
      emitThrottled();
    }
  };

  const handleLine = (line: string) => {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }

    // Handle JSON-RPC responses to our requests
    if (msg.id === 1) {
      if (msg.error) {
        const em = (msg.error as { message?: string }).message || JSON.stringify(msg.error);
        turnError = `Codex app-server 初始化失败: ${em}`;
        markInitStep('error', turnError);
        finishTurnSoon();
        return;
      }
      initDone = true;
      markInitStep('done', '已连接 Codex app-server');
      emit(false);
      sendJson({ jsonrpc: '2.0', method: 'initialized' });
      startThread();
      return;
    }

    if (msg.id === 2) {
      if (msg.error) {
        resumeRejected = !!opts.remoteSessionId;
        const em = (msg.error as { message?: string }).message || JSON.stringify(msg.error);
        turnError = em;
        emit(false);
        finishTurnSoon();
        return;
      }
      const res = msg.result as { thread?: { id?: string } } | undefined;
      const tid = String(res?.thread?.id || '').trim();
      if (!tid) {
        turnError = 'Codex app-server 未返回有效的 threadId';
        finishTurnSoon();
        return;
      }
      if (opts.remoteSessionId && tid !== opts.remoteSessionId) {
        turnError = 'Codex 返回的线程与请求恢复的线程不一致，已取消发送';
        finishTurnSoon();
        return;
      }
      sessionId = tid;
      opts.onSessionId(tid);
      startTurn(tid);
      return;
    }

    if (msg.id === 3) {
      if (msg.error) {
        const em = (msg.error as { message?: string }).message || JSON.stringify(msg.error);
        turnError = em;
        finishTurnSoon();
        return;
      }
      const res = msg.result as { turn?: { id?: string } } | undefined;
      if (res?.turn?.id) activeTurnId = String(res.turn.id);
      return;
    }

    const method = String(msg.method || '');
    const params = (msg.params && typeof msg.params === 'object' ? msg.params : {}) as Record<string, unknown>;
    if (params.threadId && params.threadId !== sessionId) return;
    const eventTurnId = params.turnId ?? (params.turn as { id?: string } | undefined)?.id;
    if (eventTurnId && activeTurnId && eventTurnId !== activeTurnId) return;

    if (method === 'turn/started') {
      const turn = params.turn as { id?: string } | undefined;
      if (turn?.id) activeTurnId = String(turn.id);
      return;
    }

    if (method === 'item/agentMessage/delta') {
      const itemId = String(params.itemId || 'msg-0');
      const delta = String(params.delta || '');
      appendAgentText(itemId, delta);
      return;
    }

    if (method === 'item/reasoning/summaryTextDelta' || method === 'item/reasoning/textDelta') {
      const itemId = String(params.itemId || 'rs-0');
      const delta = String(params.delta || '');
      if (!delta) return;
      const next = (reasoningBuffers.get(itemId) || '') + delta;
      reasoningBuffers.set(itemId, next.slice(-2000));
      const prevIdx = stepIndex.get(itemId);
      const ts = prevIdx !== undefined && steps[prevIdx] ? steps[prevIdx].ts : Date.now();
      upsertStep(itemId, {
        id: itemId,
        kind: 'thinking',
        title: '思考中',
        detail: truncateText(reasoningBuffers.get(itemId) || '', 1200),
        status: 'running',
        ts,
      });
      emitThrottled();
      return;
    }

    if (method === 'item/commandExecution/outputDelta') {
      const itemId = String(params.itemId || '');
      const delta = String(params.delta || '');
      if (!itemId || !delta) return;
      const next = (cmdOutputBuffers.get(itemId) || '') + delta;
      cmdOutputBuffers.set(itemId, next.slice(-2400));
      const prevIdx = stepIndex.get(itemId);
      if (prevIdx !== undefined && steps[prevIdx]) {
        steps[prevIdx] = {
          ...steps[prevIdx],
          outputPreview: truncateText(cmdOutputBuffers.get(itemId) || '', 1200),
        };
        emitThrottled();
      }
      return;
    }

    if (method === 'item/started' && params.item && typeof params.item === 'object') {
      handleItem(params.item as Record<string, unknown>, 'started');
      return;
    }

    if (method === 'item/completed' && params.item && typeof params.item === 'object') {
      handleItem(params.item as Record<string, unknown>, 'completed');
      return;
    }

    if (method === 'thread/tokenUsage/updated') {
      const tu = params.tokenUsage as {
        last?: {
          inputTokens?: number;
          cachedInputTokens?: number;
          outputTokens?: number;
          reasoningOutputTokens?: number;
          totalTokens?: number;
        };
        modelContextWindow?: number | null;
      } | undefined;
      if (tu?.last) {
        const inp = Number(tu.last.inputTokens || 0);
        const cached = Number(tu.last.cachedInputTokens || 0);
        const out = Number(tu.last.outputTokens || 0);
        const think = Number(tu.last.reasoningOutputTokens || 0);
        const ctxTok = Number(tu.last.totalTokens || inp + out + think);
        const ctxWin = typeof tu.modelContextWindow === 'number' && tu.modelContextWindow > 0 ? tu.modelContextWindow : undefined;
        const elapsedSec = Math.max(0.4, (Date.now() - opts.startedAt) / 1000);
        const tps = out + think > 0 ? Math.round(((out + think) / elapsedSec) * 10) / 10 : usage?.tokensPerSec;
        usage = {
          inputTokens: inp,
          outputTokens: out,
          ...(cached > 0 ? { cachedTokens: cached } : {}),
          ...(think > 0 ? { thinkingTokens: think } : {}),
          ...(ctxTok > 0 ? { contextTokens: ctxTok } : {}),
          ...(ctxWin ? { contextWindow: ctxWin } : {}),
          ...(tps !== undefined ? { tokensPerSec: tps } : {}),
          estimated: false,
        };
        emitThrottled();
      }
      return;
    }

    if (method === 'error') {
      const errObj = params.error as { message?: string } | undefined;
      const errMsg = String(errObj?.message || params.message || '').trim();
      if (errMsg && !/^Reconnecting\.\.\./i.test(errMsg)) {
        lastTransientError = errMsg;
      }
      return;
    }

    if (method === 'turn/completed') {
      turnCompleted = true;
      const turn = params.turn as { status?: string; error?: { message?: string } | null } | undefined;
      const tStatus = String(turn?.status || 'completed');
      if (tStatus === 'failed') {
        turnError = turn?.error?.message || lastTransientError || 'Codex 回合执行失败';
      } else if (tStatus === 'interrupted') {
        turnError = '已手动停止运行';
      }
      finishRunningSteps(turnError ? 'error' : 'done');
      emit(false);
      finishTurnSoon();
    }
  };

  let execRes: { code: number; stderr: string };
  try {
    execRes = await opts.conn.execStream(cmd, {
      signal: localAbort.signal,
      onStdinReady: (streamIo) => {
        io = streamIo;
        sendJson({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            clientInfo: { name: 'ovis', title: 'Ovis', version: '0.7.2' },
          },
        });
      },
      onStdoutLine: handleLine,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    execRes = { code: -1, stderr: msg };
  } finally {
    if (emitTimer) {
      clearTimeout(emitTimer);
      emitTimer = null;
    }
    if (closeTimer) {
      clearTimeout(closeTimer);
      closeTimer = null;
    }
    opts.signal?.removeEventListener('abort', onParentAbort);
  }

  if (!io && !opts.signal?.aborted) {
    return {
      unsupported: true,
      content: '',
      steps: [],
      usage: null,
      sessionId: opts.remoteSessionId,
      durationMs: Date.now() - opts.startedAt,
      error: null,
    };
  }
  if (!initDone && !opts.signal?.aborted && isUnsupportedAppServerError(execRes.stderr || '')) {
    return {
      unsupported: true,
      content: '',
      steps: [],
      usage: null,
      sessionId: opts.remoteSessionId,
      durationMs: Date.now() - opts.startedAt,
      error: null,
    };
  }

  const finalError = opts.signal?.aborted
    ? '已手动停止运行'
    : turnError ||
      (!turnCompleted
        ? lastTransientError ||
          (execRes.stderr || '').replace(/^\[gpu-queue\].*\n?/gm, '').trim().slice(0, 800) ||
          `Codex app-server 异常退出 (code=${execRes.code})`
        : null);

  finishRunningSteps(finalError ? 'error' : 'done');
  return {
    content,
    steps,
    usage,
    sessionId,
    durationMs: Date.now() - opts.startedAt,
    error: finalError,
    resumeRejected,
  };
}
