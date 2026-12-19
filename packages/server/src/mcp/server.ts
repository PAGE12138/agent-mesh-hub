import type { FastifyInstance } from 'fastify';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import type { AgentType } from '@agenthub/shared';
import type { HubStore } from '../db/store.js';
import type { SshPoolManager } from '../ssh/node-pool.js';
import { fastRemoteExec, fastRemoteReadFile, fastRemoteWriteFile } from '../ssh/agent-comms.js';
import { isWindowsNode } from '../ssh/windows-ps.js';
import { runHeadlessAgent } from '../chat/agent-runner.js';
import { runRegistry } from '../chat/run-registry.js';
import { approvalRegistry } from '../chat/approval-registry.js';
import { hubEvents } from '../events.js';

function inferRiskLevel(toolName: string, detail: string): 'low' | 'medium' | 'high' {
  const d = detail.toLowerCase();
  const t = toolName.toLowerCase();
  if (
    /\b(rm\s+-rf|sudo|mkfs|dd\s+if=|reboot|shutdown|drop\s+table|systemctl\s+(stop|restart)|kill\s+-9|chmod\s+777)\b/.test(d)
  ) {
    return 'high';
  }
  if (t.includes('read') || t.includes('glob') || t.includes('grep') || t.includes('list') || t.includes('search')) {
    return 'low';
  }
  return 'medium';
}

export function registerCoordinationMcp(app: FastifyInstance, store: HubStore, pools: SshPoolManager) {
  // MCP Streamable HTTP stateless spec: GET / DELETE return 405 Method Not Allowed (not 404)
  app.get('/mcp', async (_request, reply) =>
    reply.code(405).header('Allow', 'POST').send({
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Method not allowed on stateless MCP server.' },
      id: null,
    }),
  );
  app.delete('/mcp', async (_request, reply) =>
    reply.code(405).header('Allow', 'POST').send({
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Session termination not supported on stateless MCP server.' },
      id: null,
    }),
  );

  app.post('/mcp', async (request, reply) => {
    const auth = request.headers.authorization || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    const ctx = store.resolveRunToken(token);
    if (!ctx) {
      return reply.code(401).send({ error: 'Invalid or expired run Bearer token' });
    }

    const mcp = new McpServer({ name: 'agenthub', version: '0.3.0' });

    const requireApprovalIfAsk = async (
      toolName: string,
      title: string,
      detail: string,
      riskLevel?: 'low' | 'medium' | 'high',
    ) => {
      const conv = store.getConversation(ctx.conversationId);
      if (!conv) {
        return { approved: false, note: '会话已不存在，已拒绝操作' };
      }
      if (conv.permissionMode !== 'ask') {
        return { approved: true };
      }
      const outcome = await approvalRegistry.request({
        conversationId: ctx.conversationId,
        messageId: ctx.messageId,
        nodeId: ctx.nodeId,
        agent: ctx.agent,
        toolName,
        title,
        detail,
        riskLevel: riskLevel || inferRiskLevel(toolName, detail),
      });
      if (!store.resolveRunToken(token)) {
        return { approved: false, note: '当前任务已停止或结束' };
      }
      if (outcome.allowAlways) {
        const updated = store.updateConversation(ctx.conversationId, { permissionMode: 'auto' });
        if (updated) hubEvents.broadcast('conversation.updated', updated);
      }
      return outcome;
    };

    // Native Claude Code `--permission-prompt-tool mcp__agenthub__permission_prompt` bridge
    mcp.tool(
      'permission_prompt',
      'Interactive Web UI permission prompt handler for CLI agents',
      {
        tool_name: z.string(),
        input: z.record(z.unknown()).optional(),
        tool_use_id: z.string().optional(),
      },
      async ({ tool_name, input }) => {
        const cleanInput = input || {};
        const detail =
          typeof cleanInput.command === 'string'
            ? cleanInput.command
            : typeof cleanInput.file_path === 'string'
              ? `${cleanInput.file_path}${typeof cleanInput.new_string === 'string' ? `\n---\n${cleanInput.new_string.slice(0, 500)}` : ''}`
              : JSON.stringify(cleanInput, null, 2).slice(0, 1200);
        const outcome = await requireApprovalIfAsk(
          tool_name,
          `请求执行 ${tool_name}`,
          detail,
          inferRiskLevel(tool_name, detail),
        );
        if (outcome.approved) {
          return {
            content: [{ type: 'text', text: JSON.stringify({ behavior: 'allow', updatedInput: cleanInput }) }],
          };
        }
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                behavior: 'deny',
                message: outcome.note || '用户在 AgentMesh 网页端拒绝了该操作权限',
              }),
            },
          ],
        };
      },
    );

    // Universal approval gate tool callable by agy / codex / penguin / claude when user confirmation is needed
    mcp.tool(
      'request_user_approval',
      'Pause and ask the user in the AgentMesh Web UI to explicitly approve or deny a potentially impactful command, file edit, or action',
      {
        tool_name: z.string().describe('Name of action or tool (e.g. Bash, Edit, Deploy, Delete)'),
        summary: z.string().describe('Short clear description of what you are about to do'),
        command_or_detail: z.string().optional().describe('Exact command, file path, or details for the user to inspect'),
        risk_level: z.enum(['low', 'medium', 'high']).optional(),
      },
      async ({ tool_name, summary, command_or_detail, risk_level }) => {
        const detail = (command_or_detail || summary).slice(0, 1800);
        const outcome = await approvalRegistry.request({
          conversationId: ctx.conversationId,
          messageId: ctx.messageId,
          nodeId: ctx.nodeId,
          agent: ctx.agent,
          toolName: tool_name,
          title: summary,
          detail,
          riskLevel: risk_level || inferRiskLevel(tool_name, detail),
        });
        if (outcome.allowAlways) {
          const updated = store.updateConversation(ctx.conversationId, { permissionMode: 'auto' });
          if (updated) hubEvents.broadcast('conversation.updated', updated);
        }
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                approved: outcome.approved,
                allow_always: Boolean(outcome.allowAlways),
                note: outcome.note || (outcome.approved ? '用户已批准' : '用户已拒绝该操作，请勿执行'),
              }),
            },
          ],
        };
      },
    );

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

        const approval = await requireApprovalIfAsk(
          'dispatch_to_agent',
          `跨机派发任务至 ${targetNode.name} (${resolvedAgent})`,
          `目录: ${cwd || '~'}\n任务: ${task_prompt}`,
          'medium',
        );
        if (!approval.approved) {
          return {
            content: [{ type: 'text', text: `Denied by user in Web UI: ${approval.note || '用户拒绝跨机派发'}` }],
          };
        }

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
        const parentConv = store.getConversation(ctx.conversationId);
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
            permissionMode: parentConv?.permissionMode || 'auto',
            depth: ctx.depth + 1,
            signal: subCtrl.signal,
            callbacks: {
              onUpdate: ({ content, steps }) => {
                if (subCtrl.signal.aborted) return;
                const live = store.updateDelegation(delegation.id, {
                  resultText: content,
                  steps,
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

        const approval = await requireApprovalIfAsk(
          'remote_ssh_exec',
          `在 ${node.name} 上执行 SSH 命令`,
          `${cwd ? `cd ${cwd} && ` : ''}${command}`,
          inferRiskLevel('remote_ssh_exec', command),
        );
        if (!approval.approved) {
          return {
            content: [{ type: 'text', text: `Denied by user in Web UI: ${approval.note || '用户拒绝执行该 SSH 命令'}` }],
          };
        }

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
          const res = await fastRemoteExec(pools.get(node), command, cwd, timeout_sec * 1000, isWindowsNode(node));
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
        const approval = await requireApprovalIfAsk(
          'remote_file_read',
          `从 ${node.name} 读取文件`,
          `路径: ${remote_path}`,
          'low',
        );
        if (!approval.approved) {
          return {
            content: [{ type: 'text', text: `Denied by user in Web UI: ${approval.note || '用户拒绝读取该远端文件'}` }],
          };
        }
        try {
          const text = await fastRemoteReadFile(pools.get(node), remote_path, 120_000, isWindowsNode(node));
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

        const approval = await requireApprovalIfAsk(
          'remote_file_write',
          `向 ${node.name} 写入文件`,
          `路径: ${remote_path}\n长度: ${content.length} 字符\n---\n${content.slice(0, 600)}`,
          'medium',
        );
        if (!approval.approved) {
          return {
            content: [{ type: 'text', text: `Denied by user in Web UI: ${approval.note || '用户拒绝写入该远端文件'}` }],
          };
        }
        try {
          await fastRemoteWriteFile(pools.get(node), remote_path, content, isWindowsNode(node));
          return {
            content: [{ type: 'text', text: `Wrote ${Buffer.byteLength(content, 'utf8')} bytes to ${node.id}:${remote_path}` }],
          };
        } catch (err) {
          return { content: [{ type: 'text', text: `Write failed: ${(err as Error).message}` }] };
        }
      },
    );

    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    let closed = false;
    const closeMcp = () => {
      if (closed) return;
      closed = true;
      void transport.close().catch(() => {});
      void mcp.close().catch(() => {});
    };

    reply.hijack();
    reply.raw.once('close', closeMcp);
    try {
      await mcp.connect(transport);
      await transport.handleRequest(request.raw, reply.raw, request.body);
    } catch (err) {
      app.log.error({ err }, 'MCP handleRequest failed');
      if (!reply.raw.headersSent) {
        reply.raw.writeHead(500, { 'Content-Type': 'application/json' });
        reply.raw.end(
          JSON.stringify({
            jsonrpc: '2.0',
            error: { code: -32603, message: err instanceof Error ? err.message : 'Internal MCP error' },
            id: null,
          }),
        );
      } else if (!reply.raw.writableEnded) {
        reply.raw.end();
      }
      closeMcp();
    }
  });
}
