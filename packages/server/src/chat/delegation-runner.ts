import type { AgentType, DelegationRecord, NodeRecord } from '@agenthub/shared';
import type { HubStore } from '../db/store.js';
import type { SshPoolManager } from '../ssh/node-pool.js';
import { hubEvents } from '../events.js';
import { withNodeCapacity } from './node-scheduler.js';
import { executeHeadlessInSlot } from './agent-runner.js';
import { runRegistry } from './run-registry.js';

// Transport loss and writer conflicts do not establish that the remote
// session is gone. A blind replay can execute a task twice.
function missingSession(error: string) {
  return /(?:session|thread|conversation|rollout).{0,80}(?:not found|does not exist|unknown|invalid|missing|deleted)/i.test(error)
    || /(?:no such|unknown|invalid|could not find|no saved|cannot find).{0,40}(?:session|thread|conversation|rollout)/i.test(error);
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
  newSession?: boolean;
  depth?: number;
}

function safeFallbackError(error: string, output: string) {
  if (output.trim()) return false;
  return /(?:设备已删除|并发上限|offline|ssh|connection|connect|disconnect|timed? out|timeout|econn|enotfound|transport)/i.test(error);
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
    fallbackNodes = [],
    prompt,
    newSession = false,
    depth = 1,
  } = input;

  const resolvedCwd = (input.cwd || '~').trim() || '~';
  const resolvedModel = (input.model || '').trim();

  const delegation = store.createDelegation({
    request: input.request,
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

      const runOnNode = async (node: NodeRecord) => {
        // A preceding turn may create or replace the session while this turn waits.
        const lookup = () => newSession ? null : store.getDelegationSession(conversationId, node.id, targetAgent);
        try {
          const result = await withNodeCapacity(store, node.id, subCtrl.signal, nested, async bindSession => {
          subCtrl.signal.throwIfAborted();
          if (newSession) store.clearDelegationSession(conversationId, node.id, targetAgent);
          const saved = lookup();
          const penguinMismatch = targetAgent === 'penguin' && saved &&
            ((resolvedModel && saved.model && resolvedModel !== saved.model) ||
              (resolvedCwd !== '~' && saved.cwd && resolvedCwd !== saved.cwd));
          const resumeSessionId = saved && !penguinMismatch ? saved.remoteSessionId : null;
          const effectiveCwd = resumeSessionId && resolvedCwd === '~' && saved?.cwd ? saved.cwd : resolvedCwd;
          const effectiveModel = resolvedModel || (resumeSessionId && saved?.model ? saved.model : undefined);

          let effectivePrompt = prompt;
          if (!resumeSessionId && !newSession) {
            const priorPeer = store.listRecentPeerDelegations(conversationId, node.id, targetAgent, delegation.id, 4);
            if (priorPeer.length > 0) {
              const transcript = priorPeer
                .map((d) => `[Request]: ${d.prompt.slice(0, 1000)}\n[Your Previous Reply]: ${d.resultText.slice(0, 1400)}`)
                .join('\n\n---\n\n');
              effectivePrompt = `<prior_collaboration_history>\n${transcript}\n</prior_collaboration_history>\n\nFollow-up Request:\n${prompt}`;
            }
          }

          const executeOnce = (sid: string | null, runPrompt: string) => executeHeadlessInSlot({
            store,
            pools,
            node,
            agent: targetAgent,
            model: effectiveModel,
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
                if (subCtrl.signal.aborted) return;
                store.setDelegationSession(conversationId, node.id, targetAgent, remoteSid, effectiveModel || '', effectiveCwd);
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
          if (resumeSessionId && !subCtrl.signal.aborted && runRes.error && !runRes.content.trim() && missingSession(runRes.error)) {
            store.clearDelegationSession(conversationId, node.id, targetAgent);
            runRes = await executeOnce(null, prompt);
          }
          if (runRes.sessionId && !subCtrl.signal.aborted) {
            store.setDelegationSession(conversationId, node.id, targetAgent, runRes.sessionId, effectiveModel || '', effectiveCwd);
          }
            return runRes;
          }, {
            conversationId, messageId: parentMessageId, delegationId: delegation.id,
            agent: targetAgent, lock: `peer:${conversationId}:${targetAgent}`, sessionId: () => lookup()?.remoteSessionId,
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
        try {
          result = await runOnNode(candidate);
        } catch (error) {
          lastError = error;
          if (subCtrl.signal.aborted || candidate === candidates.at(-1)
              || !safeFallbackError(error instanceof Error ? error.message : String(error), '')) throw error;
          continue;
        }
        if (!result.error || subCtrl.signal.aborted || candidate === candidates.at(-1)
            || !safeFallbackError(result.error, result.content)) break;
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
