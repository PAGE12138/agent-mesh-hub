import type { AgentType, CodexChildSession, DelegationRecord, NodeRecord } from '@agenthub/shared';
import type { HubStore } from '../db/store.js';
import type { SshPoolManager } from '../ssh/node-pool.js';
import { hubEvents } from '../events.js';
import { withNodeCapacity } from './node-scheduler.js';
import { executeHeadlessInSlot } from './agent-runner.js';
import { runRegistry } from './run-registry.js';

// Transport loss and writer conflicts do not establish that the remote
// session is gone. A blind replay can execute a task twice.
function missingSession(error: string, sessionId: string) {
  // Match the missing resource itself, never e.g. "thread/resume: model not found".
  const message = error.replaceAll(sessionId, '<id>');
  return /\b(?:session|thread|conversation|rollout)(?:\s+(?:with\s+)?id)?(?:[\s:=]+['"]?<id>['"]?)?[\s:]+(?:was |is )?(?:not found|does not exist|deleted)\b/i.test(message)
    || /\b(?:no such|could not find|cannot find) (?:a |the )?(?:session|thread|conversation|rollout)\b/i.test(message)
    || /\bno (?:saved )?(?:session|thread|conversation|rollout) found\b/i.test(message);
}

export interface PeerDelegationStartInput {
  request?: { id: string; hash: string };
  store: HubStore;
  pools: SshPoolManager;
  conversationId: string;
  parentMessageId: string;
  fromNodeId: string;
  fromAgent: AgentType;
  targetNode: NodeRecord;
  /** Ordered alternatives selected by the capability planner. */
  fallbackNodes?: NodeRecord[];
  targetAgent: AgentType;
  prompt: string;
  cwd?: string;
  model?: string;
  reasoningEffort?: string;
  childId?: string;
  nativeChild?: CodexChildSession;
  newSession?: boolean;
  depth?: number;
}

export function canFallbackBeforeExecution(executionStarted: boolean, aborted: boolean) {
  return !executionStarted && !aborted;
}

export interface PeerDelegationCompletion {
  delegation: DelegationRecord;
  resultText: string;
  error: string | null;
  durationMs: number;
}

export interface PeerDelegationHandle {
  delegation: DelegationRecord;
  completion: Promise<PeerDelegationCompletion>;
}

/**
 * Starts a cross-device peer Agent delegation with automatic per-(conversation, node, agent)
 * remote session reuse, serialized per-target locking, live SSE streaming, and stale-session fallback.
 * Shared by MCP `dispatch_to_agent` and direct Web UI follow-ups in the Collaboration Modal.
 */
export function startPeerDelegation(input: PeerDelegationStartInput): PeerDelegationHandle {
  const {
    store,
    pools,
    conversationId,
    parentMessageId,
    fromNodeId,
    fromAgent,
    targetNode,
    targetAgent,
    childId,
    nativeChild,
    fallbackNodes = [],
    prompt,
    newSession = false,
    depth = 1,
  } = input;

  const resolvedCwd = (input.cwd || '~').trim() || '~';
  const resolvedModel = (input.model || '').trim();
  const sessionKey = childId ? `${targetAgent}:child:${childId}` as const : targetAgent;

  const delegation = store.createDelegation({
    request: input.request,
    childId,
    model: resolvedModel,
    reasoningEffort: input.reasoningEffort,
    conversationId,
    parentMessageId,
    fromNodeId,
    fromAgent,
    toNodeId: targetNode.id,
    toAgent: targetAgent,
    prompt,
    cwd: resolvedCwd,
  });
  hubEvents.broadcast('delegation.updated', delegation);

  const subCtrl = new AbortController();
  runRegistry.registerDelegation(delegation.id, conversationId, subCtrl);
  const parentConv = store.getConversation(conversationId);
  const nested = fromNodeId !== '__user__';

  const completion: Promise<PeerDelegationCompletion> = (async () => {
    try {
      let liveDelegation = delegation;
      let activeNode = targetNode;
      const candidates = [targetNode, ...fallbackNodes.filter((node) => node.id !== targetNode.id)];

      const runOnNode = async (node: NodeRecord, markExecutionStarted: () => void) => {
        // A preceding turn may create or replace the session while this turn waits.
        const lookup = () => newSession ? null : store.getDelegationSession(conversationId, node.id, sessionKey);
        try {
          const result = await withNodeCapacity(store, node.id, subCtrl.signal, nested, async bindSession => {
          markExecutionStarted();
          subCtrl.signal.throwIfAborted();
          if (newSession) store.clearDelegationSession(conversationId, node.id, sessionKey);
          const saved = lookup();
          const penguinMismatch = targetAgent === 'penguin' && saved &&
            ((input.model !== undefined && resolvedModel !== saved.model) ||
              (resolvedCwd !== '~' && saved.cwd && resolvedCwd !== saved.cwd));
          const resumeSessionId = saved && !penguinMismatch ? saved.remoteSessionId : nativeChild?.threadId ?? null;
          const effectiveCwd = resumeSessionId && resolvedCwd === '~' && saved?.cwd ? saved.cwd : resolvedCwd;
          const effectiveModel = input.model === undefined && resumeSessionId ? saved?.model : resolvedModel;

          const replayPrompt = () => {
            const priorPeer = store.listRecentPeerDelegations(conversationId, node.id, targetAgent, delegation.id, 4, childId);
            const transcript = priorPeer.map((row) =>
              `[Request]: ${row.prompt.slice(0, 1000)}\n[Your Previous Reply]: ${row.resultText.slice(0, 1400)}`);
            if (nativeChild?.prompt || nativeChild?.result) {
              transcript.unshift(`[Original task]: ${nativeChild.prompt ?? ''}\n[Original reply]: ${nativeChild.result ?? ''}`);
            }
            if (!transcript.length) return prompt;
            return `<prior_collaboration_history>\n${transcript.join('\n\n---\n\n')}\n</prior_collaboration_history>\n\nFollow-up Request:\n${prompt}`;
          };
          const effectivePrompt = !resumeSessionId && !newSession ? replayPrompt() : prompt;

          let sessionOpened = false;
          const executeOnce = (sid: string | null, runPrompt: string) => executeHeadlessInSlot({
            store,
            pools,
            node,
            agent: targetAgent,
            model: effectiveModel,
            reasoningEffort: input.reasoningEffort,
            cwd: effectiveCwd,
            prompt: runPrompt,
            mentions: [],
            conversationId,
            messageId: parentMessageId,
            permissionMode: parentConv?.permissionMode || 'auto',
            remoteSessionId: sid,
            depth,
            signal: subCtrl.signal,
            callbacks: {
              onSessionId: (remoteSid) => {
                sessionOpened = true;
                if (subCtrl.signal.aborted) return;
                store.setDelegationSession(conversationId, node.id, sessionKey, remoteSid, effectiveModel || '', effectiveCwd);
              },
              onUpdate: ({ content, steps, stepsChanged }) => {
                if (subCtrl.signal.aborted) return;
                const patch: { resultText?: string; steps?: typeof steps } = {};
                if (content !== liveDelegation.resultText) patch.resultText = content;
                if (stepsChanged !== false) patch.steps = steps;
                if (patch.resultText === undefined && patch.steps === undefined) return;
                const live = store.updateDelegationLive(liveDelegation, patch, { persistThrottleMs: 1500 });
                if (live) {
                  liveDelegation = live;
                  hubEvents.broadcast('delegation.updated', live);
                }
              },
            },
          }, bindSession);

          let runRes = await executeOnce(resumeSessionId, effectivePrompt);
          // Legacy CLIs lack a separate resume response. Never replay after
          // they have acknowledged a session or emitted work for this turn.
          const rejected = !sessionOpened && (runRes.resumeRejected ?? runRes.steps.every(step => step.kind === 'info'));
          if (resumeSessionId && rejected && !subCtrl.signal.aborted && runRes.error &&
              !runRes.content.trim() && missingSession(runRes.error, resumeSessionId)) {
            store.clearDelegationSession(conversationId, node.id, sessionKey);
            runRes = await executeOnce(null, childId ? replayPrompt() : prompt);
          }
          if (runRes.sessionId && !subCtrl.signal.aborted) {
            store.setDelegationSession(conversationId, node.id, sessionKey, runRes.sessionId, effectiveModel || '', effectiveCwd);
          }
            return runRes;
          }, {
            conversationId, messageId: parentMessageId, delegationId: delegation.id,
            agent: targetAgent, lock: `peer:${conversationId}:${sessionKey}`, sessionId: () => lookup()?.remoteSessionId ?? nativeChild?.threadId,
          });
          store.recordNodeSchedulingOutcome(node.id, { success: !result.error, latencyMs: result.durationMs });
          return result;
        } catch (error) {
          store.recordNodeSchedulingOutcome(node.id, { success: false, latencyMs: Date.now() - delegation.startedAt });
          throw error;
        }
      };

      let result: Awaited<ReturnType<typeof executeHeadlessInSlot>> | null = null;
      let lastError: unknown = null;
      for (const candidate of candidates) {
        activeNode = candidate;
        let executionStarted = false;
        try {
          result = await runOnNode(candidate, () => { executionStarted = true; });
        } catch (error) {
          lastError = error;
          if (subCtrl.signal.aborted || candidate === candidates.at(-1)
              || !canFallbackBeforeExecution(executionStarted, subCtrl.signal.aborted)) throw error;
          continue;
        }
        break;
      }
      if (!result) throw lastError instanceof Error ? lastError : new Error(String(lastError || '任务执行失败'));

      const abortedError = subCtrl.signal.aborted ? '已手动停止该跨机任务' : result.error;
      const finalDelegation =
        store.updateDelegation(delegation.id, {
          ...(activeNode.id !== delegation.toNodeId ? { toNodeId: activeNode.id } : {}),
          status: abortedError ? 'error' : 'done',
          steps: result.steps,
          resultText: result.content,
          error: abortedError,
          finishedAt: Date.now(),
          durationMs: result.durationMs,
        }) || delegation;
      hubEvents.broadcast('delegation.updated', finalDelegation);

      return {
        delegation: finalDelegation,
        resultText: result.content,
        error: abortedError,
        durationMs: result.durationMs,
      };
    } catch (err) {
      const msg = subCtrl.signal.aborted
        ? '已手动停止该跨机任务'
        : err instanceof Error
          ? err.message
          : String(err);
      const durationMs = Date.now() - delegation.startedAt;
      const finalDelegation =
        store.updateDelegation(delegation.id, {
          status: 'error',
          error: msg,
          finishedAt: Date.now(),
          durationMs,
        }) || delegation;
      hubEvents.broadcast('delegation.updated', finalDelegation);
      return {
        delegation: finalDelegation,
        resultText: '',
        error: msg,
        durationMs,
      };
    } finally {
      runRegistry.unregisterDelegation(delegation.id);
    }
  })();

  return { delegation, completion };
}
