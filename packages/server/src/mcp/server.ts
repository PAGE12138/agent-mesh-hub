import type { FastifyInstance } from 'fastify';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import type { AgentType } from '@agenthub/shared';
import type { HubStore } from '../db/store.js';
import type { SshPoolManager } from '../ssh/node-pool.js';
import { fastRemoteExec, fastRemoteReadFile, fastRemoteWriteFile } from '../ssh/agent-comms.js';
import { runHeadlessAgent } from '../chat/agent-runner.js';
import { runRegistry } from '../chat/run-registry.js';
import { hubEvents } from '../events.js';

export function registerCoordinationMcp(app: FastifyInstance, store: HubStore, pools: SshPoolManager) {
  app.post('/mcp', async (request, reply) => {
    const auth = request.headers.authorization || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    const ctx = store.resolveRunToken(token);
    if (!ctx) {
      return reply.code(401).send({ error: 'Invalid or expired run Bearer token' });
    }

    const mcp = new McpServer({ name: 'agenthub', version: '0.3.0' });

    mcp.tool('fleet_nodes', 'List all online EasyTier servers, memory, tags, and available agents', {}, async () => {
      const nodes = store.listNodes();
      const lines = nodes.map(
        (n) =>
          `- node_id="${n.id}" | name="${n.name}" | host=${n.host} | status=${n.status} | mem=${n.memAvailMb ?? '?'}MB/${n.memTotalMb ?? '?'}MB | agents=[${n.agents.join(',')}] | tags=[${n.tags.join(',')}]`,
      );
      return { content: [{ type: 'text', text: lines.join('\n') || '(no nodes)' }] };
    });

    mcp.tool(
      'dispatch_to_agent',
      'Delegate a task via SSH to an Agent on a target EasyTier server, stream its execution to the visual topology page, and return its completed answer',
      {
        target_node_id: z.string().describe('Target server node_id from fleet_nodes'),
        target_agent: z.enum(['agy', 'claude', 'codex', 'penguin']).optional(),
        task_prompt: z.string().describe('Clear instructions for the remote agent. Note: the target server has its own filesystem; if the output needs to be saved on your server, ask the remote agent to return the content or call remote_file_write back to your node_id.'),
        cwd: z.string().default('~').describe('Working directory ON THE TARGET SERVER (defaults to "~"; falls back to $HOME if absent)'),
        model: z.string().optional().describe('Optional model ID override on the target agent'),
      },
      async ({ target_node_id, target_agent, task_prompt, cwd, model }) => {
        if (ctx.depth >= 2) {
          return { content: [{ type: 'text', text: 'Denied: max cross-agent delegation depth (2) reached.' }] };
        }
        const targetNode = store.getNode(target_node_id);
        if (!targetNode) {
          return { content: [{ type: 'text', text: `Error: target node "${target_node_id}" not found.` }] };
        }
        const resolvedAgent = (target_agent || targetNode.agents[0] || 'agy') as AgentType;

        const delegation = store.createDelegation({
          conversationId: ctx.conversationId,
          parentMessageId: ctx.messageId,
          fromNodeId: ctx.nodeId,
          fromAgent: ctx.agent,
          toNodeId: targetNode.id,
          toAgent: resolvedAgent,
          prompt: task_prompt,
          cwd: cwd || '~',
        });
        hubEvents.broadcast('delegation.updated', delegation);

        const subCtrl = new AbortController();
        runRegistry.registerDelegation(delegation.id, ctx.conversationId, subCtrl);
        let result;
        try {
          result = await runHeadlessAgent({
            store,
            pools,
            node: targetNode,
            agent: resolvedAgent,
            model,
            cwd: cwd || '~',
            prompt: task_prompt,
            mentions: [],
            conversationId: ctx.conversationId,
            messageId: ctx.messageId,
            depth: ctx.depth + 1,
            signal: subCtrl.signal,
            callbacks: {
              onUpdate: ({ content, steps, done, durationMs }) => {
                if (subCtrl.signal.aborted) return;
                const live = store.updateDelegation(delegation.id, {
                  resultText: content,
                  steps,
                  ...(done ? { status: 'done', finishedAt: Date.now(), durationMs } : {}),
                });
                if (live) hubEvents.broadcast('delegation.updated', live);
              },
            },
          });
        } finally {
          runRegistry.unregisterDelegation(delegation.id);
        }

        const abortedError = subCtrl.signal.aborted ? '已手动停止该跨机任务' : result.error;
        const finalDelegation = store.updateDelegation(delegation.id, {
          status: abortedError ? 'error' : 'done',
          steps: result.steps,
          resultText: result.content,
          error: abortedError,
          finishedAt: Date.now(),
          durationMs: result.durationMs,
        });
        if (finalDelegation) hubEvents.broadcast('delegation.updated', finalDelegation);

        if (abortedError) {
          return {
            content: [
              {
                type: 'text',
                text: `Delegation ${delegation.id} to ${targetNode.id}/${resolvedAgent} stopped/failed: ${abortedError}`,
              },
            ],
          };
        }

        return {
          content: [
            {
              type: 'text',
              text: `[Delegated Agent Result from ${targetNode.name} (${targetNode.id}/${resolvedAgent}) in ${(result.durationMs / 1000).toFixed(1)}s]\n\n${result.content || '(completed with no text output)'}`,
            },
          ],
        };
      },
    );

    mcp.tool(
      'remote_ssh_exec',
      'Execute a shell command directly on any EasyTier server via pre-warmed SSH',
      {
        target_node_id: z.string(),
        command: z.string(),
        cwd: z.string().optional(),
        timeout_sec: z.number().int().min(2).max(180).default(30),
      },
      async ({ target_node_id, command, cwd, timeout_sec }) => {
        const node = store.getNode(target_node_id);
        if (!node) return { content: [{ type: 'text', text: `Node "${target_node_id}" not found.` }] };

        const delegation = store.createDelegation({
          conversationId: ctx.conversationId,
          parentMessageId: ctx.messageId,
          fromNodeId: ctx.nodeId,
          fromAgent: ctx.agent,
          toNodeId: node.id,
          toAgent: (node.agents[0] || 'agy') as AgentType,
          prompt: `[SSH] ${cwd ? `cd ${cwd} && ` : ''}${command}`,
          cwd: cwd || '~',
        });
        hubEvents.broadcast('delegation.updated', delegation);
        const t0 = Date.now();

        try {
          const res = await fastRemoteExec(pools.get(node), command, cwd, timeout_sec * 1000);
          const out = `exitCode=${res.code}\n${res.stdout.slice(0, 30_000)}${res.stderr ? `\nSTDERR:\n${res.stderr.slice(0, 8000)}` : ''}`;
          const done = store.updateDelegation(delegation.id, {
            status: res.code === 0 ? 'done' : 'error',
            resultText: out.slice(0, 8000),
            finishedAt: Date.now(),
            durationMs: Date.now() - t0,
          });
          if (done) hubEvents.broadcast('delegation.updated', done);
          return { content: [{ type: 'text', text: out }] };
        } catch (err) {
          const msg = (err as Error).message;
          const fail = store.updateDelegation(delegation.id, {
            status: 'error',
            error: msg,
            finishedAt: Date.now(),
            durationMs: Date.now() - t0,
          });
          if (fail) hubEvents.broadcast('delegation.updated', fail);
          return { content: [{ type: 'text', text: `SSH exec failed: ${msg}` }] };
        }
      },
    );

    mcp.tool(
      'remote_file_read',
      'Read a text file from any EasyTier server via SSH',
      { target_node_id: z.string(), remote_path: z.string() },
      async ({ target_node_id, remote_path }) => {
        const node = store.getNode(target_node_id);
        if (!node) return { content: [{ type: 'text', text: `Node "${target_node_id}" not found.` }] };
        try {
          const text = await fastRemoteReadFile(pools.get(node), remote_path);
          return { content: [{ type: 'text', text }] };
        } catch (err) {
          return { content: [{ type: 'text', text: `Read failed: ${(err as Error).message}` }] };
        }
      },
    );

    mcp.tool(
      'remote_file_write',
      'Write text content to a file on any EasyTier server via SSH stdin',
      { target_node_id: z.string(), remote_path: z.string(), content: z.string() },
      async ({ target_node_id, remote_path, content }) => {
        const node = store.getNode(target_node_id);
        if (!node) return { content: [{ type: 'text', text: `Node "${target_node_id}" not found.` }] };
        try {
          await fastRemoteWriteFile(pools.get(node), remote_path, content);
          return { content: [{ type: 'text', text: `Wrote ${content.length} bytes to ${node.id}:${remote_path}` }] };
        } catch (err) {
          return { content: [{ type: 'text', text: `Write failed: ${(err as Error).message}` }] };
        }
      },
    );

    reply.hijack();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await mcp.connect(transport);
    await transport.handleRequest(request.raw, reply.raw, request.body);
    reply.raw.on('close', () => {
      void transport.close();
      void mcp.close();
    });
  });
}
