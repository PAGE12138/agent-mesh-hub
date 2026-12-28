import { pipeline } from 'node:stream/promises';
import { randomBytes } from 'node:crypto';
import { createReadStream, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import type { AgentType, ChatAttachment, ChatStep, MentionRef, MessageUsage, NodeRecord, PermissionMode } from '@agenthub/shared';
import type { HubStore } from '../db/store.js';
import type { SshPoolManager } from '../ssh/node-pool.js';
import { shellQuote } from '../ssh/node-pool.js';
import { posixPathExpr } from '../ssh/agent-comms.js';
import { encodePowerShell, isWindowsNode, psSingleQuote } from '../ssh/windows-ps.js';
import {
  extractInvokedCentralSkillIds,
  resolveEffectiveProjectSkills,
  syncSkillsToRemoteNode,
  type SyncedRemoteSkillInfo,
} from '../skills/hub-skills.js';
import { config } from '../config.js';
import { withNodeCapacity } from './node-scheduler.js';
import { runCodexAppServer } from './codex-app-server.js';

export interface HeadlessRunCallbacks {
  onSessionId?: (sid: string) => void;
  onCompactComplete?: () => void;
  onUpdate: (state: {
    content: string;
    steps: ChatStep[];
    stepsChanged?: boolean;
    usage?: MessageUsage | null;
    done?: boolean;
    durationMs?: number;
  }) => void;
}

export interface HeadlessRunResult {
  content: string;
  steps: ChatStep[];
  usage: MessageUsage | null;
  sessionId: string | null;
  durationMs: number;
  error: string | null;
  nativeCompacted?: boolean;
  /** When the protocol distinguishes a rejected resume from a failed turn. */
  resumeRejected?: boolean;
}

function inferContextWindow(agent: AgentType, model?: string): number {
  const m = (model || '').toLowerCase();
  if (/\[1m\]|\b1m\b|gemini-4|gemini-3|gemini-2\.5/.test(m)) return 1_000_000;
  if (/gpt-6|gpt-5|o3|o4/.test(m)) return 272_000;
  if (/deepseek/.test(m)) return 128_000;
  if (/claude/.test(m)) return 200_000;
  if (agent === 'agy') return 1_000_000;
  if (agent === 'codex') return 272_000;
  return 200_000;
}

function estimateTokensFloat(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0x4e00 && code <= 0x9fff) cjk++;
  }
  const other = text.length - cjk;
  return cjk * 0.65 + other * 0.28;
}

export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.max(1, Math.round(estimateTokensFloat(text)));
}

function formatTokensShort(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 10_000) return `${(n / 1000).toFixed(0)}k`;
  if (n >= 1_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  return `${Math.round(n)}`;
}

async function fetchCodexLastUsage(
  conn: ReturnType<SshPoolManager['get']>,
  winNode: boolean,
  sessionId: string,
  turnStartMs: number,
): Promise<{
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  contextWindow?: number;
} | null> {
  const safeSid = sessionId.replace(/[^a-zA-Z0-9._-]/g, '');
  if (!safeSid) return null;
  try {
    const cmd = winNode
      ? encodePowerShell(
          `$f = Get-ChildItem -Path (Join-Path $env:USERPROFILE '.codex\\sessions') -Recurse -Filter '*${safeSid}*.jsonl' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1\n` +
            `if ($f) {\n` +
            `  $tc = Get-Content -Path $f.FullName -Encoding UTF8 | Select-String -Pattern '"token_count"' | Select-Object -Last 1 | ForEach-Object { $_.Line }\n` +
            `  $tu = Get-Content -Path $f.FullName -Encoding UTF8 | Select-String -Pattern '"token_usage_record"' | Select-Object -Last 1 | ForEach-Object { $_.Line }\n` +
            `  if ($tc) { Write-Output ('TC:' + $tc) }\n` +
            `  if ($tu) { Write-Output ('TU:' + $tu) }\n` +
            `}`,
          false,
        )
      : `f=$(ls -t "$HOME"/.codex/sessions/*/*/*/*${safeSid}*.jsonl 2>/dev/null | head -n 1); if [ -n "$f" ]; then tc=$(grep -a '"token_count"' "$f" | tail -n 1); tu=$(grep -a '"token_usage_record"' "$f" | tail -n 1); [ -n "$tc" ] && printf 'TC:%s\\n' "$tc"; [ -n "$tu" ] && printf 'TU:%s\\n' "$tu"; fi`;
    const res = await conn.exec(cmd, { timeoutMs: 5000 });
    const lines = res.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const tcLine = lines.filter((l) => l.startsWith('TC:{')).pop()?.slice(3);
    const tuLine = lines.filter((l) => l.startsWith('TU:{')).pop()?.slice(3);

    let ctxInput = 0;
    let cached = 0;
    let lastOut = 0;
    let lastThink = 0;
    let ctxWin: number | undefined;

    if (tcLine) {
      const tcObj = JSON.parse(tcLine) as {
        payload?: { info?: { last_token_usage?: Record<string, unknown>; model_context_window?: number } };
        info?: { last_token_usage?: Record<string, unknown>; model_context_window?: number };
      };
      const info = tcObj.payload?.info || tcObj.info;
      const last = info?.last_token_usage;
      if (last && typeof last === 'object') {
        ctxInput = Number(last.input_tokens || 0);
        cached = Number(last.cached_input_tokens || 0);
        lastOut = Number(last.output_tokens || 0);
        lastThink = Number(last.reasoning_output_tokens || 0);
      }
      if (typeof info?.model_context_window === 'number' && info.model_context_window > 0) {
        ctxWin = Math.floor(info.model_context_window);
      }
    }

    let turnOut = lastOut;
    let turnThink = lastThink;
    if (tuLine) {
      try {
        const tuObj = JSON.parse(tuLine) as {
          timestamp?: string;
          payload?: { turn_token_usage?: Record<string, unknown> };
        };
        const tsMs = tuObj.timestamp ? Date.parse(tuObj.timestamp) : NaN;
        const turnUsage = tuObj.payload?.turn_token_usage;
        if (turnUsage && (!Number.isFinite(tsMs) || tsMs >= turnStartMs - 5000)) {
          const to = Number(turnUsage.output_tokens || 0);
          const tt = Number(turnUsage.reasoning_output_tokens || 0);
          if (to > 0) turnOut = to;
          if (tt >= 0) turnThink = tt;
        }
      } catch {}
    }

    if (ctxInput <= 0 && turnOut <= 0) return null;
    return {
      inputTokens: ctxInput,
      cachedTokens: cached,
      outputTokens: turnOut,
      thinkingTokens: turnThink,
      contextWindow: ctxWin,
    };
  } catch {
    return null;
  }
}

function cleanStderr(raw: string): string {
  return raw
    .replace(/#< CLIXML[\s\S]*?<\/Objs>/g, '')
    .split('\n')
    .filter((l) => !l.startsWith('[gpu-queue]') && !l.startsWith('** WARNING:'))
    .join('\n')
    .trim();
}

function summarizeToolInput(name: string, input: Record<string, unknown>): string {
  if (name.includes('dispatch_to_agent')) {
    return `-> ${String(input.target_node_id || '')}/${String(input.target_agent || 'agy')}: ${String(input.task_prompt || '').slice(0, 120)}`;
  }
  if (name.includes('remote_ssh_exec')) {
    return `${String(input.target_node_id || '')}: ${String(input.command || '').slice(0, 140)}`;
  }
  if (name.includes('remote_file_write') || name.includes('remote_file_read')) {
    return `${String(input.target_node_id || '')}:${String(input.remote_path || '')}`;
  }
  if (typeof input.command === 'string') return input.command.slice(0, 160);
  if (typeof input.CommandLine === 'string') return input.CommandLine.slice(0, 160);
  if (typeof input.file_path === 'string') return input.file_path;
  if (typeof input.Path === 'string') return input.Path;
  if (typeof input.path === 'string') return input.path;
  if (typeof input.pattern === 'string') return input.pattern;
  if (typeof input.query === 'string') return input.query.slice(0, 140);
  if (typeof input.url === 'string') return input.url.slice(0, 140);
  return JSON.stringify(input).slice(0, 140);
}

function formatToolInputPreview(input: Record<string, unknown>): string | undefined {
  if (!input || Object.keys(input).length === 0) return undefined;
  if (typeof input.command === 'string' && Object.keys(input).length <= 3) {
    return input.command.slice(0, 900);
  }
  if (typeof input.CommandLine === 'string' && Object.keys(input).length <= 3) {
    return input.CommandLine.slice(0, 900);
  }
  try {
    return JSON.stringify(input, null, 2).slice(0, 900);
  } catch {
    return undefined;
  }
}

function formatToolOutputPreview(raw: unknown): string | undefined {
  if (raw == null) return undefined;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    return trimmed ? trimmed.slice(0, 1200) : undefined;
  }
  if (Array.isArray(raw)) {
    const parts = raw
      .map((item) => {
        if (typeof item === 'string') return item;
        if (item && typeof item === 'object') {
          const rec = item as Record<string, unknown>;
          if (typeof rec.text === 'string') return rec.text;
          if (typeof rec.content === 'string') return rec.content;
        }
        return '';
      })
      .filter(Boolean);
    const joined = parts.join('\n').trim();
    return joined ? joined.slice(0, 1200) : undefined;
  }
  if (typeof raw === 'object') {
    try {
      const s = JSON.stringify(raw, null, 2).trim();
      return s && s !== '{}' ? s.slice(0, 1200) : undefined;
    } catch {
      return undefined;
    }
  }
  return String(raw).slice(0, 1200);
}

function extractInlineThinking(raw: string): { visible: string; thoughts: string[] } {
  const thoughts: string[] = [];
  let text = String(raw || '');
  text = text.replace(/<(?:thinking|think)>([\s\S]*?)<\/(?:thinking|think)>/gi, (_m, inner: string) => {
    const clean = inner.trim();
    if (clean) thoughts.push(clean);
    return '';
  });
  // Handle unclosed trailing <thinking>/<think> block while streaming
  const unclosedIdx = text.search(/<(?:thinking|think)>/i);
  if (unclosedIdx !== -1) {
    const tail = text.slice(unclosedIdx).replace(/^<(?:thinking|think)>/i, '').trim();
    if (tail) thoughts.push(tail);
    text = text.slice(0, unclosedIdx);
  }
  const visible = text.replace(/\n{3,}/g, '\n\n').trim();
  return { visible, thoughts };
}

interface ResolvedAttachment {
  localPath: string;
  remoteName: string;
  origName: string;
  isImage: boolean;
  size: number;
}

const IMAGE_EXT_RE = /\.(png|jpg|jpeg|webp|gif)$/i;
const SAFE_UPLOAD_NAME_RE = /^[a-zA-Z0-9._-]+$/;
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
const MAX_RAW_FALLBACK_BYTES = 64 * 1024;

function sanitizeRemoteFileName(raw: string, idx: number, fallbackExt: string): string {
  const base = path.basename(raw || '').replace(/[\r\n\0/\\:*?"<>|]/g, '_').trim();
  const safe = base.replace(/\s+/g, '_').slice(0, 80);
  if (!safe || safe === '.' || safe === '..') return `file-${idx + 1}${fallbackExt}`;
  return `att-${idx + 1}-${safe}`;
}

function resolveLocalAttachments(attachments?: ChatAttachment[]): ResolvedAttachment[] {
  if (!Array.isArray(attachments) || attachments.length === 0) return [];
  const uploadsDir = path.join(config.dataDir, 'uploads');
  const out: ResolvedAttachment[] = [];
  let imgIdx = 0;
  for (let i = 0; i < Math.min(attachments.length, 10); i++) {
    const att = attachments[i];
    if (!att || typeof att.url !== 'string') continue;
    const base = path.basename(att.url);
    if (!SAFE_UPLOAD_NAME_RE.test(base) || base.includes('..')) continue;
    const fullPath = path.join(uploadsDir, base);
    if (!existsSync(fullPath)) continue;
    let st: ReturnType<typeof statSync>;
    try {
      st = statSync(fullPath);
    } catch {
      continue;
    }
    if (!st.isFile() || st.size <= 0 || st.size > MAX_UPLOAD_BYTES) continue;
    const ext = path.extname(base).toLowerCase() || '.bin';
    const isImage = att.kind === 'image' || IMAGE_EXT_RE.test(base);
    if (isImage) {
      imgIdx++;
      out.push({
        localPath: fullPath,
        remoteName: `img-${imgIdx}${ext}`,
        origName: att.name || base,
        isImage: true,
        size: st.size,
      });
    } else {
      out.push({
        localPath: fullPath,
        remoteName: sanitizeRemoteFileName(att.name || base, i, ext),
        origName: att.name || base,
        isImage: false,
        size: st.size,
      });
    }
  }
  return out;
}

async function uploadAttachmentsViaSftp(
  conn: ReturnType<SshPoolManager['get']>,
  remoteDir: string,
  winNode: boolean,
  files: ResolvedAttachment[],
  signal?: AbortSignal,
): Promise<void> {
  if (files.length === 0) return;
  let sftpDir = remoteDir.replace(/\\/g, '/').replace(/\/+$/, '');
  if (winNode && /^[a-zA-Z]:\//.test(sftpDir)) sftpDir = `/${sftpDir}`;
  const session = await conn.openSftp(0, signal);
  try {
    for (const f of files) {
      const targetPath = `${sftpDir}/${f.remoteName}`;
      signal?.throwIfAborted();
      await pipeline(createReadStream(f.localPath), session.sftp.createWriteStream(targetPath), { signal });
    }
  } finally {
    session.release();
  }
}

function buildSystemPrompt(opts: {
  node: NodeRecord;
  agent: AgentType;
  allNodes: NodeRecord[];
  mentions: MentionRef[];
  permissionMode: PermissionMode;
  depth: number;
  mcpServerName: string;
  enabledSkills?: SyncedRemoteSkillInfo[];
  invokedSkillIds?: string[];
}): string {
  if (opts.node.isolated) {
    return [
      `# Ovis Isolated Sandbox Context`,
      `You are running as "${opts.agent}" inside an ISOLATED sandbox node "${opts.node.name}".`,
      'Cross-device MCP tools and host machine access are strictly disabled. Work strictly within your local container filesystem and project directory.',
      opts.enabledSkills && opts.enabledSkills.length > 0
        ? [
            '',
            '## Central Skills (Synced Locally)',
            ...(opts.invokedSkillIds && opts.invokedSkillIds.length > 0
              ? [
                  `IMPORTANT: The user explicitly invoked skill(s) via slash command: ${opts.invokedSkillIds.map((id) => `\`/${id}\``).join(', ')}. Read the corresponding \`SKILL.md\` file(s) below first and follow their instructions.`,
                ]
              : [
                  'The following skills are enabled for this project and synced locally. Read the corresponding `SKILL.md` when relevant:',
                ]),
            ...opts.enabledSkills.map((sk) => {
              const explicit = opts.invokedSkillIds?.includes(sk.id) ? ' [EXPLICITLY INVOKED - READ FIRST]' : '';
              return `- \`/${sk.id}\`${sk.name && sk.name !== sk.id ? ` (${sk.name})` : ''}${explicit}${sk.description ? `: ${sk.description}` : ''} => Read \`${sk.remoteSkillMdPath}\``;
            }),
          ].join('\n')
        : '',
    ]
      .filter(Boolean)
      .join('\n');
  }

  const fleetLines = opts.allNodes.map(
    (n) =>
      `- node_id="${n.id}" | name="${n.name}" | host=${n.host} | status=${n.status} | mem=${n.memAvailMb ?? '?'}MB/${n.memTotalMb ?? '?'}MB | agents=[${n.agents.join(',')}] | tags=[${n.tags.join(',')}]`,
  );

  const mentionInstructions =
    opts.mentions.length > 0
      ? [
          '',
          '## IMPORTANT: User explicitly @mentioned peer device agent(s) in this message!',
          ...opts.mentions.map(
            (m) =>
              `- Mentioned ${m.token} => target_node_id="${m.nodeId}", target_agent="${m.agent}"${m.model ? `, model="${m.model}"` : ''} (${m.nodeName})`,
          ),
          `You MUST use the MCP tool \`dispatch_to_agent(target_node_id, target_agent, task_prompt, cwd?, model?)\` from MCP server \`${opts.mcpServerName}\` to delegate the corresponding part of the task to each mentioned peer agent via SSH (pass \`model\` if specified above), wait for their returned result, and synthesize a clear final response for the user.`,
        ]
      : [];

  return [
    `# Ovis Multi-Device Collaboration Context`,
    `You are running as "${opts.agent}" on EasyTier server "${opts.node.name}" (node_id="${opts.node.id}", host=${opts.node.host}).`,
    '',
    '## Available EasyTier Fleet Nodes',
    ...fleetLines,
    '',
    `## Cross-Device MCP Tools (MCP server: ${opts.mcpServerName})`,
    '- `dispatch_to_agent(target_node_id, target_agent, task_prompt, cwd?, model?, new_session?)`: Delegate a task via SSH to another server\'s Agent and receive its full result. Within the same conversation, repeated calls to the same `(target_node_id, target_agent)` AUTOMATICALLY REUSE the same remote agent session to preserve context — do NOT pass `new_session: true` unless the user explicitly asks to start a new/fresh session on that peer agent! Note: each server has its OWN separate filesystem — keep `cwd` as `"~"` unless you know the directory exists on the TARGET server! If you need the remote agent to write a file back to YOUR server, tell it to either return the content or call `remote_file_write(target_node_id="' + opts.node.id + '", remote_path=..., content=...)`.',
    '- `remote_ssh_exec(target_node_id, command, cwd?)`: Run shell commands directly on any EasyTier server.',
    '- `remote_file_read(target_node_id, remote_path)` / `remote_file_write(target_node_id, remote_path, content)`: Read/write files directly on any EasyTier server.',
    '- `fleet_nodes()`: Refresh current online nodes and available memory.',
    '- `request_user_approval(tool_name, summary, command_or_detail?, risk_level?)`: Pause and request explicit interactive approval from the user in the Web UI before risky or high-impact actions.',
    opts.permissionMode === 'ask'
      ? `\n## IMPORTANT: Interactive Approval Mode is ENABLED\nBefore executing shell commands that modify files, install packages, restart services, delete data, or write/overwrite files, you MUST call MCP tool \`request_user_approval\` (from MCP server \`${opts.mcpServerName}\`) first and wait for the user's explicit decision in the Web UI. If denied, do NOT execute the action and explain cleanly.`
      : '',
    opts.enabledSkills && opts.enabledSkills.length > 0
      ? [
          '',
          '## Central Skills (Managed by Ovis Hub & Synced on This Server)',
          ...(opts.invokedSkillIds && opts.invokedSkillIds.length > 0
            ? [
                `IMPORTANT: The user explicitly invoked skill(s) via slash command: ${opts.invokedSkillIds.map((id) => `\`/${id}\``).join(', ')}. You MUST read the corresponding \`SKILL.md\` file(s) below first and strictly follow their instructions!`,
              ]
            : [
                'The following central skills are enabled for this project and synced locally on this server. Read the corresponding `SKILL.md` when relevant:',
              ]),
          ...opts.enabledSkills.map((sk) => {
            const explicit = opts.invokedSkillIds?.includes(sk.id) ? ' [EXPLICITLY INVOKED - READ FIRST]' : '';
            return `- \`/${sk.id}\`${sk.name && sk.name !== sk.id ? ` (${sk.name})` : ''}${explicit}${sk.description ? `: ${sk.description}` : ''} => Read \`${sk.remoteSkillMdPath}\``;
          }),
        ].join('\n')
      : '',
    opts.depth > 0
      ? '\nNote: You are currently executing a delegated subtask. Focus concisely on completing your assigned task and return clear, verified results.'
      : '',
    ...mentionInstructions,
  ]
    .filter(Boolean)
    .join('\n');
}

interface HeadlessOptions {
  store: HubStore;
  pools: SshPoolManager;
  node: NodeRecord;
  agent: AgentType;
  model?: string;
  cwd: string;
  prompt: string;
  attachments?: ChatAttachment[];
  mentions: MentionRef[];
  conversationId: string;
  messageId: string;
  permissionMode?: PermissionMode;
  reasoningEffort?: string;
  remoteSessionId?: string | null;
  isCompactCmd?: boolean;
  depth?: number;
  signal?: AbortSignal;
  callbacks: HeadlessRunCallbacks;
}

export function runHeadlessAgent(opts: HeadlessOptions): Promise<HeadlessRunResult> {
  const { conversationId, messageId, remoteSessionId, agent } = opts;
  const startedAt = Date.now();
  return withNodeCapacity(opts.store, opts.node.id, opts.signal, false,
    async bindSession => {
      try {
        const result = await executeHeadlessInSlot(opts, bindSession);
        opts.store.recordNodeSchedulingOutcome(opts.node.id, {
          success: !result.error,
          latencyMs: result.durationMs ?? Date.now() - startedAt,
        });
        return result;
      } catch (error) {
        opts.store.recordNodeSchedulingOutcome(opts.node.id, {
          success: false,
          latencyMs: Date.now() - startedAt,
        });
        throw error;
      }
    }, {
      conversationId, messageId, agent, lock: 'chat:' + conversationId, sessionId: () => remoteSessionId,
    });
}

// Delegations hold a single reservation across session lookup and stale-session retry.
export async function executeHeadlessInSlot(
  input: HeadlessOptions, bindSession: (sid: string) => void,
): Promise<HeadlessRunResult> {
  input.signal?.throwIfAborted();
  const node = input.store.getNode(input.node.id);
  if (!node) throw new Error('设备已删除');
  const opts = {
    ...input, node,
    callbacks: {
      ...input.callbacks,
      onSessionId(sid: string) {
        if (input.signal?.aborted) return;
        bindSession(sid);
        input.callbacks.onSessionId?.(sid);
      },
    },
  };
  const startedAt = Date.now();
  const runId = randomBytes(5).toString('hex');
  const tmpDir = `/tmp/agenthub-chat/${runId}`;
  const depth = opts.depth ?? 0;
  const model = (opts.model || '').trim();
  const rawEffort = (opts.reasoningEffort || '').trim().toLowerCase();
  const claudeEffort =
    rawEffort === 'xhigh'
      ? 'max'
      : ['low', 'medium', 'high', 'max'].includes(rawEffort)
        ? rawEffort
        : '';
  const codexEffort =
    rawEffort === 'max'
      ? 'xhigh'
      : ['low', 'medium', 'high', 'xhigh'].includes(rawEffort)
        ? rawEffort
        : '';
  const conn = opts.pools.get(opts.node);

  const isIsolated = Boolean(opts.node.isolated);
  const runToken = isIsolated
    ? ''
    : opts.store.issueRunToken({
        conversationId: opts.conversationId,
        messageId: opts.messageId,
        nodeId: opts.node.id,
        agent: opts.agent,
        depth,
      });

  const mcpUrl = `${config.publicUrl}/mcp`;
  const mcpServerName = opts.agent === 'agy' ? `agenthub-${runId}` : 'agenthub';
  const allNodes = isIsolated ? [] : opts.store.listNodes();
  const permissionMode: PermissionMode = opts.permissionMode === 'ask' ? 'ask' : 'auto';
  let syncedSkills: SyncedRemoteSkillInfo[] = [];
  const invokedSkillIds = extractInvokedCentralSkillIds(opts.store, opts.prompt);
  try {
    const activeSkills = resolveEffectiveProjectSkills(opts.store, opts.node.id, opts.cwd);
    const mergedSkillIds = Array.from(
      new Set([...invokedSkillIds, ...activeSkills.map((s) => s.id)]),
    );
    if (mergedSkillIds.length > 0) {
      syncedSkills = await syncSkillsToRemoteNode(opts.store, opts.node, conn, mergedSkillIds);
    }
  } catch {
    // Non-fatal: continue agent execution even if optional skill sync transiently fails
  }
  const sysPrompt = buildSystemPrompt({
    node: opts.node,
    agent: opts.agent,
    allNodes,
    mentions: opts.mentions,
    permissionMode,
    depth,
    mcpServerName,
    enabledSkills: syncedSkills,
    invokedSkillIds,
  });

  const steps: ChatStep[] = [
    {
      id: 'ssh-init',
      kind: 'info',
      title: `正在启动 ${opts.node.name} · ${opts.agent}${model ? ` (${model})` : ''}`,
      status: 'running',
      ts: Date.now(),
    },
  ];
  let content = '';
  let sessionId: string | null = opts.remoteSessionId || null;
  const defaultCtxWindow = inferContextWindow(opts.agent, model);
  let firstOutputAt: number | null = null;
  let lastTokenAt = 0;
  let activeGenMs = 0;
  let liveTokensFloat = 0;
  let speedSamples: Array<{ ts: number; total: number }> = [];
  let usage: MessageUsage | null = null;

  const recordStreamDelta = (deltaText: string) => {
    if (!deltaText) return;
    const now = Date.now();
    const deltaTok = estimateTokensFloat(deltaText);
    if (deltaTok <= 0) return;

    if (!firstOutputAt) {
      firstOutputAt = now;
      speedSamples = [{ ts: now, total: 0 }];
    } else if (lastTokenAt > 0) {
      const gap = now - lastTokenAt;
      if (gap <= 2500) {
        activeGenMs += gap;
      } else {
        // New generation burst after tool execution pause
        speedSamples = [{ ts: now, total: liveTokensFloat }];
      }
    }
    lastTokenAt = now;
    liveTokensFloat += deltaTok;
    speedSamples.push({ ts: now, total: liveTokensFloat });

    // Keep a ~3.5s sliding window for smooth real-time instantaneous tok/s
    const cutoff = now - 3500;
    while (speedSamples.length > 2 && speedSamples[1].ts < cutoff) {
      speedSamples.shift();
    }
    const anchor = speedSamples[0];
    const winSec = Math.max(0.25, (now - anchor.ts) / 1000);
    const winTok = liveTokensFloat - anchor.total;
    const liveTps =
      winTok > 0
        ? Math.round((winTok / winSec) * 10) / 10
        : Math.round((liveTokensFloat / Math.max(0.3, (now - firstOutputAt) / 1000)) * 10) / 10;

    const estOut = Math.max(1, Math.round(liveTokensFloat));
    const prevOut = usage && !usage.estimated ? usage.outputTokens : 0;
    usage = {
      inputTokens: usage?.inputTokens || 0,
      outputTokens: Math.max(prevOut, estOut),
      ...(usage?.cachedTokens ? { cachedTokens: usage.cachedTokens } : {}),
      ...(usage?.thinkingTokens ? { thinkingTokens: usage.thinkingTokens } : {}),
      ...(usage?.contextTokens ? { contextTokens: usage.contextTokens } : {}),
      contextWindow: usage?.contextWindow || defaultCtxWindow,
      tokensPerSec: liveTps,
      estimated: usage ? usage.estimated : true,
    };
  };

  const updateLiveEstimatedSpeed = () => {
    if (!content) return;
    const targetFloat = estimateTokensFloat(content);
    if (targetFloat > liveTokensFloat) {
      const now = Date.now();
      if (!firstOutputAt) {
        firstOutputAt = now;
        speedSamples = [{ ts: now, total: 0 }];
      } else if (lastTokenAt > 0) {
        const gap = now - lastTokenAt;
        if (gap <= 2500) activeGenMs += gap;
        else speedSamples = [{ ts: now, total: liveTokensFloat }];
      }
      lastTokenAt = now;
      liveTokensFloat = targetFloat;
      speedSamples.push({ ts: now, total: liveTokensFloat });
      const cutoff = now - 3500;
      while (speedSamples.length > 2 && speedSamples[1].ts < cutoff) speedSamples.shift();
    }
    const now = Date.now();
    const anchor = speedSamples[0] || { ts: firstOutputAt || now, total: 0 };
    const winSec = Math.max(0.3, (now - anchor.ts) / 1000);
    const winTok = Math.max(0, liveTokensFloat - anchor.total);
    const tps =
      winTok > 0
        ? Math.round((winTok / winSec) * 10) / 10
        : Math.round((Math.max(1, liveTokensFloat) / Math.max(0.35, (now - (firstOutputAt || startedAt)) / 1000)) * 10) / 10;
    const estOut = Math.max(1, Math.round(liveTokensFloat));
    const prevOut = usage && !usage.estimated ? usage.outputTokens : 0;
    usage = {
      inputTokens: usage?.inputTokens || 0,
      outputTokens: Math.max(prevOut, estOut),
      ...(usage?.cachedTokens ? { cachedTokens: usage.cachedTokens } : {}),
      ...(usage?.thinkingTokens ? { thinkingTokens: usage.thinkingTokens } : {}),
      ...(usage?.contextTokens ? { contextTokens: usage.contextTokens } : {}),
      contextWindow: usage?.contextWindow || defaultCtxWindow,
      tokensPerSec: tps,
      estimated: usage ? usage.estimated : true,
    };
  };

  const applyReportedUsage = (u: {
    inputTokens?: number;
    outputTokens?: number;
    cachedTokens?: number;
    thinkingTokens?: number;
    contextTokens?: number;
    contextWindow?: number;
    durationSecOverride?: number;
  }) => {
    const now = Date.now();
    const out = Math.max(0, Math.floor(u.outputTokens ?? usage?.outputTokens ?? 0));
    const think = Math.max(0, Math.floor(u.thinkingTokens ?? usage?.thinkingTokens ?? 0));
    const inp = Math.max(0, Math.floor(u.inputTokens ?? usage?.inputTokens ?? 0));
    const cached = Math.max(0, Math.floor(u.cachedTokens ?? usage?.cachedTokens ?? 0));
    const ctxTok = Math.max(0, Math.floor(u.contextTokens ?? (inp > 0 ? inp : usage?.contextTokens ?? 0)));
    const ctxWin = u.contextWindow && u.contextWindow > 0 ? Math.floor(u.contextWindow) : usage?.contextWindow || defaultCtxWindow;
    const genMs =
      u.durationSecOverride && u.durationSecOverride > 0
        ? u.durationSecOverride * 1000
        : activeGenMs >= 300
          ? activeGenMs
          : firstOutputAt && now - firstOutputAt >= 400
            ? now - firstOutputAt
            : now - startedAt;
    const elapsedSec = Math.max(0.4, genMs / 1000);
    const effectiveOut = out + think;
    const tps = effectiveOut > 0 ? Math.round((effectiveOut / elapsedSec) * 10) / 10 : usage?.tokensPerSec;
    usage = {
      inputTokens: inp,
      outputTokens: out,
      ...(cached > 0 ? { cachedTokens: cached } : {}),
      ...(think > 0 ? { thinkingTokens: think } : {}),
      ...(ctxTok > 0 ? { contextTokens: ctxTok } : {}),
      contextWindow: ctxWin,
      ...(tps !== undefined ? { tokensPerSec: tps } : {}),
      estimated: false,
    };
  };

  const KEEP_FULL_RECENT_STEPS = 30;
  const compactOlderSteps = () => {
    const cutoff = steps.length - KEEP_FULL_RECENT_STEPS;
    if (cutoff <= 0) return;
    for (let i = 0; i < cutoff; i++) {
      const st = steps[i];
      if (st.status === 'running') continue;
      let nextDetail = st.detail;
      let nextInput = st.inputPreview;
      let nextOutput = st.outputPreview;
      if (nextDetail && nextDetail.length > 320) {
        nextDetail = `${nextDetail.slice(0, 300)}\n… [已折叠]`;
      }
      if (nextInput && nextInput.length > 280) {
        nextInput = `${nextInput.slice(0, 260)}\n… [已折叠]`;
      }
      if (nextOutput && nextOutput.length > 360) {
        nextOutput = `${nextOutput.slice(0, 340)}\n… [已折叠]`;
      }
      if (nextDetail !== st.detail || nextInput !== st.inputPreview || nextOutput !== st.outputPreview) {
        steps[i] = { ...st, detail: nextDetail, inputPreview: nextInput, outputPreview: nextOutput };
      }
    }
  };

  let lastEmitAt = 0;
  let emitTimer: NodeJS.Timeout | null = null;
  let lastEmittedSteps: ChatStep[] | null = null;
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
    if (stepsChanged) {
      lastEmittedSteps = [...steps];
    }
    lastEmitAt = Date.now();
    opts.callbacks.onUpdate({
      content,
      steps: lastEmittedSteps!,
      stepsChanged,
      ...(usage ? { usage: { ...usage } } : {}),
      ...(done ? { done: true, durationMs: Date.now() - startedAt } : {}),
    });
  };

  const emitThrottled = () => {
    const now = Date.now();
    const interval = steps.length >= 60 ? 320 : steps.length >= 25 ? 220 : 120;
    const wait = interval - (now - lastEmitAt);
    if (wait <= 0) {
      emit(false);
    } else if (!emitTimer) {
      emitTimer = setTimeout(() => {
        emitTimer = null;
        if (!terminalReceived && !internalAbort.signal.aborted) emit(false);
      }, wait);
    }
  };

  let terminalReceived = false;
  let terminalFailure: string | null = null;
  let graceTimer: NodeJS.Timeout | null = null;
  let claudeNativeCompacted = false;
  let codexToolMs = 0;
  let codexFirstEventAt: number | null = null;
  let codexSawLastTokenCount = false;
  let codexUsageFetched = false;
  let codexUsagePromise: Promise<void> | null = null;
  let compactFinalized = false;
  const winNode = isWindowsNode(opts.node);
  const internalAbort = new AbortController();
  let launched = false;
  let stopping: Promise<unknown> | undefined;
  const killRemoteProcess = () => {
    if (winNode) {
      const psKill = `
$pf = Join-Path $env:TEMP ${psSingleQuote(`agenthub-chat\\${runId}\\pid`)}
if (Test-Path $pf) {
  $p = (Get-Content $pf -Raw).Trim()
  if ($p) { & taskkill /PID $p /T /F 2>$null | Out-Null }
}
`;
      return conn.exec(encodePowerShell(psKill, false), { timeoutMs: 5000, urgent: true }).catch(() => {});
    }
    const pidFile = shellQuote(`${tmpDir}/pid`);
    return conn
      .exec(
        `PID=$(cat ${pidFile} 2>/dev/null || true); if [ -n "$PID" ]; then pkill -TERM -P "$PID" 2>/dev/null || true; kill -TERM -- -"$PID" "$PID" 2>/dev/null || true; sleep 0.2; pkill -KILL -P "$PID" 2>/dev/null || true; kill -KILL -- -"$PID" "$PID" 2>/dev/null || true; fi`,
        { timeoutMs: 5000, urgent: true },
      )
      .catch(() => {});
  };
  const onParentAbort = () => {
    internalAbort.abort();
    if (launched && !terminalReceived) stopping = killRemoteProcess();
  };

  try {
    if (opts.signal) {
      if (opts.signal.aborted) onParentAbort();
      else opts.signal.addEventListener('abort', onParentAbort);
    }

    opts.signal?.throwIfAborted();
    emit(false);
    const prepare = async (cmd: string, options: { stdin?: string; timeoutMs: number }) => {
      opts.signal?.throwIfAborted();
      const res = await conn.exec(cmd, { ...options, signal: opts.signal });
      if (res.code !== 0) throw new Error(`任务准备失败 (exit ${res.code}): ${cleanStderr(res.stderr).slice(0, 300)}`);
      return res;
    };

    const applyNonNativeCompact = () => {
      if (compactFinalized) return;
      if (opts.isCompactCmd && !claudeNativeCompacted && content.trim()) {
        compactFinalized = true;
        opts.callbacks.onCompactComplete?.();
        const cTok = estimateTokens(content);
        usage = {
          inputTokens: usage?.inputTokens || 0,
          outputTokens: usage?.outputTokens || cTok,
          ...(usage?.cachedTokens ? { cachedTokens: usage.cachedTokens } : {}),
          ...(usage?.thinkingTokens ? { thinkingTokens: usage.thinkingTokens } : {}),
          contextTokens: cTok,
          contextWindow: usage?.contextWindow || defaultCtxWindow,
          ...(usage?.tokensPerSec !== undefined ? { tokensPerSec: usage.tokensPerSec } : {}),
          estimated: true,
        };
      }
    };

    const ensureCodexUsageFetched = (sidSnapshot: string) => {
      if (codexUsagePromise) return codexUsagePromise;
      codexUsagePromise = fetchCodexLastUsage(conn, winNode, sidSnapshot, startedAt)
        .then((exactLast) => {
          const codexGenSec = Math.max(
            0.5,
            ((Date.now() - (codexFirstEventAt || startedAt)) - codexToolMs) / 1000,
          );
          if (exactLast) {
            applyReportedUsage({
              inputTokens: exactLast.inputTokens,
              outputTokens: exactLast.outputTokens,
              cachedTokens: exactLast.cachedTokens,
              thinkingTokens: exactLast.thinkingTokens,
              contextTokens: exactLast.inputTokens,
              contextWindow: exactLast.contextWindow,
              durationSecOverride: codexGenSec,
            });
          }
        })
        .finally(() => {
          codexUsageFetched = true;
        });
      return codexUsagePromise;
    };

    const markTurnComplete = () => {
      for (let i = 0; i < steps.length; i++) {
        if (steps[i].status === 'running') steps[i] = { ...steps[i], status: 'done' };
      }
      if (!terminalReceived) {
        terminalReceived = true;
        // Allow 2s for remote CLI (e.g. Codex SQLite thread-store) to flush & release writer lock cleanly
        graceTimer = setTimeout(() => {
          internalAbort.abort();
        }, 2000);

        if (opts.agent === 'codex' && !codexSawLastTokenCount && sessionId) {
          void ensureCodexUsageFetched(sessionId);
        } else if (!opts.signal?.aborted) {
          applyNonNativeCompact();
        }
        // Surface the output now, but keep the conversation busy until SSH
        // closes and session/usage updates have finished.
        if (!opts.signal?.aborted) emit(false);
      }
    };

    const safeCwd = posixPathExpr(opts.cwd);
    const cdSafe = `TARGET_CWD=${safeCwd}; [ -d "$TARGET_CWD" ] && cd "$TARGET_CWD" || { echo "工作目录不存在或无法进入: $TARGET_CWD" >&2; exit 72; }`;
    const pidWrap = `echo $$ > ${shellQuote(`${tmpDir}/pid`)}; `;
    const memPrefix = opts.node.lowMemoryMode ? 'NODE_OPTIONS="--max-old-space-size=256" ' : '';
    const envInit =
      '[ -f "$HOME/.profile" ] && . "$HOME/.profile" 2>/dev/null || true; ' +
      'export PATH="$HOME/.local/bin:$HOME/.local/node/bin:$HOME/.npm-global/bin:/usr/local/bin:/opt/homebrew/bin:$PATH"; ' +
      'for d in "$HOME"/.nvm/versions/node/*/bin; do [ -d "$d" ] && export PATH="$d:$PATH"; done; ';

    let cmd = '';
    const resolvedAtts = resolveLocalAttachments(opts.attachments);
    const imageAtts = resolvedAtts.filter((a) => a.isImage);
    const genericAtts = resolvedAtts.filter((a) => !a.isImage);
    const posixRemoteImagePaths = imageAtts.map((img) => `${tmpDir}/${img.remoteName}`);
    const buildAttHint = (dirPrefix: string, sep: '/' | '\\') => {
      const blocks: string[] = [];
      if (imageAtts.length > 0) {
        const lines = imageAtts.map((a, idx) => `- 图片 ${idx + 1} (${a.origName}): ${dirPrefix}${sep}${a.remoteName}`);
        blocks.push(`[用户附带了 ${imageAtts.length} 张图片，已上传至本机临时路径，请直接读取查看图片内容后作答：\n${lines.join('\n')}\n]`);
      }
      if (genericAtts.length > 0) {
        const lines = genericAtts.map((a, idx) => `- 文件 ${idx + 1} (${a.origName}, ${Math.max(1, Math.round(a.size / 1024))} KB): ${dirPrefix}${sep}${a.remoteName}`);
        blocks.push(`[用户附带了 ${genericAtts.length} 个文件，已上传至本机临时路径，请按需读取并分析：\n${lines.join('\n')}\n]`);
      }
      return blocks.length > 0 ? `\n\n${blocks.join('\n\n')}` : '';
    };
    let effectiveUserPrompt = opts.prompt;
    if (invokedSkillIds.length > 0 && syncedSkills.length > 0) {
      const invokedSynced = syncedSkills.filter((sk) => invokedSkillIds.includes(sk.id));
      if (invokedSynced.length > 0) {
        const skillDirectives = invokedSynced
          .map((sk) => `- /${sk.id}: 请先读取并严格遵循 \`${sk.remoteSkillMdPath}\``)
          .join('\n');
        effectiveUserPrompt = `[用户通过斜杠命令主动调用了以下中央 Skill（已同步至本机，请先读取对应 SKILL.md 再执行）:\n${skillDirectives}\n]\n\n${effectiveUserPrompt}`;
      }
    }

    if (!winNode && resolvedAtts.length > 0) {
      await prepare(`mkdir -p ${shellQuote(tmpDir)}`, { timeoutMs: 8000 });
      await uploadAttachmentsViaSftp(conn, tmpDir, false, resolvedAtts, opts.signal);
      effectiveUserPrompt = `${opts.prompt}${buildAttHint(tmpDir, '/')}`;
    }

    // Prefer official Codex app-server (JSON-RPC over stdio) so interactive-only providers
    // work natively inside the Ovis chat box; automatically falls back to codex exec when unsupported.
    if (opts.agent === 'codex' && process.env.OVIS_CODEX_EXEC_ONLY !== '1' && conn.supportsBidirectionalStream) {
      const attHint = winNode
        ? (resolvedAtts.length > 0 ? buildAttHint(`%TEMP%\\agenthub-chat\\${runId}`, '\\') : '')
        : buildAttHint(tmpDir, '/');
      const userPromptWithAtts = attHint ? `${attHint}\n\n${opts.prompt}` : opts.prompt;
      const combinedPrompt = opts.remoteSessionId
        ? opts.mentions.length > 0
          ? `${sysPrompt}\n\n---\n\n${userPromptWithAtts}`
          : userPromptWithAtts
        : `${sysPrompt}\n\n---\n\nUser Request:\n${userPromptWithAtts}`;
      let appImagePaths: string[] = [];
      if (!opts.remoteSessionId && imageAtts.length > 0) {
        if (!winNode) {
          const sftp = await conn.openSftp().catch(() => null);
          if (sftp) {
            try {
              await conn.exec(`mkdir -p ${shellQuote(tmpDir)}`, { timeoutMs: 5000 }).catch(() => {});
              for (const img of imageAtts) {
                const remoteP = `${tmpDir}/${img.remoteName}`;
                await new Promise<void>((resolve, reject) => {
                  const rs = createReadStream(img.localPath);
                  const ws = sftp.sftp.createWriteStream(remoteP);
                  rs.on('error', reject);
                  ws.on('error', reject);
                  ws.on('close', () => resolve());
                  rs.pipe(ws);
                });
                appImagePaths.push(remoteP);
              }
            } catch {
              appImagePaths = [];
            } finally {
              sftp.release();
            }
          }
        }
      }
      const asRes = await runCodexAppServer({
        conn,
        winNode,
        envInit,
        cdSafe,
        pidWrap,
        memPrefix,
        tmpDir,
        cwd: opts.cwd,
        prompt: combinedPrompt,
        model,
        effort: codexEffort,
        remoteSessionId: opts.remoteSessionId || null,
        imagePaths: appImagePaths,
        isIsolated,
        mcpUrl,
        runToken,
        startedAt,
        signal: internalAbort.signal,
        onSessionId: (sid) => {
          sessionId = sid;
          opts.callbacks.onSessionId?.(sid);
        },
        onUpdate: opts.callbacks.onUpdate,
      });
      if (!asRes.unsupported) {
        if (opts.isCompactCmd && !asRes.error && asRes.content.trim()) {
          opts.callbacks.onCompactComplete?.();
        }
        return {
          content: asRes.content,
          steps: asRes.steps,
          usage: asRes.usage,
          sessionId: asRes.sessionId,
          durationMs: asRes.durationMs,
          error: asRes.error,
          resumeRejected: asRes.resumeRejected,
        };
      }
    }

    if (winNode) {
      const winUserPrompt = `${opts.prompt}${buildAttHint(`%TEMP%\\agenthub-chat\\${runId}`, '\\')}`;
      const combinedPrompt = opts.remoteSessionId
        ? opts.mentions.length > 0
          ? `${sysPrompt}\n\n---\n\n${winUserPrompt}`
          : winUserPrompt
        : `${sysPrompt}\n\n---\n\nUser Request:\n${winUserPrompt}`;

      const authScheme = 'Bea' + 'rer';
      const mcpJson = JSON.stringify(
        {
          mcpServers: {
            agenthub: {
              type: 'http',
              url: mcpUrl,
              headers: { Authorization: `${authScheme} ${runToken}` },
            },
          },
        },
        null,
        2,
      );

      // Stream small metadata JSON bundle via stdin; upload images/files via SFTP (no Base64 / PS 5.1 2MB cap!)
      const bundleJson = JSON.stringify({
        sys: sysPrompt,
        prompt: winUserPrompt,
        combined: combinedPrompt,
        mcp: mcpJson,
      });

      const prepPs = `
$dir = Join-Path $env:TEMP ${psSingleQuote(`agenthub-chat\\${runId}`)}
New-Item -ItemType Directory -Force -Path $dir | Out-Null
$utf8 = New-Object System.Text.UTF8Encoding($false)
$raw = [Console]::In.ReadToEnd()
$b = $raw | ConvertFrom-Json
[System.IO.File]::WriteAllText((Join-Path $dir 'sys.md'), [string]$b.sys, $utf8)
[System.IO.File]::WriteAllText((Join-Path $dir 'prompt.md'), [string]$b.prompt, $utf8)
[System.IO.File]::WriteAllText((Join-Path $dir 'combined.md'), [string]$b.combined, $utf8)
[System.IO.File]::WriteAllText((Join-Path $dir 'mcp.json'), [string]$b.mcp, $utf8)
Write-Output ('AGENTHUB_DIR:' + $dir)
${opts.agent === 'agy' && !isIsolated ? `try { & agy mcp add --type http --header ${psSingleQuote([ 'Authorization', ': ', authScheme, ' ', runToken ].join(''))} ${psSingleQuote(mcpServerName)} ${psSingleQuote(mcpUrl)} *> $null } catch {}` : ''}
`;
      const prepRes = await prepare(encodePowerShell(prepPs), { stdin: bundleJson, timeoutMs: 18_000 });
      if (resolvedAtts.length > 0) {
        const dirLine = prepRes.stdout
          .split(/\r?\n/)
          .find((l) => l.startsWith('AGENTHUB_DIR:'));
        const resolvedWinDir = dirLine ? dirLine.slice('AGENTHUB_DIR:'.length).trim() : '';
        if (!resolvedWinDir) {
          throw new Error('Windows 临时目录路径解析失败，无法通过 SFTP 上传附件');
        }
        await uploadAttachmentsViaSftp(conn, resolvedWinDir, true, resolvedAtts, opts.signal);
      }

      const winCwdInit = [
        `$dir = Join-Path $env:TEMP ${psSingleQuote(`agenthub-chat\\${runId}`)}`,
        `New-Item -ItemType Directory -Force -Path $dir | Out-Null`,
        `[System.IO.File]::WriteAllText((Join-Path $dir 'pid'), [string]$PID)`,
        `$reqCwd = ${psSingleQuote(opts.cwd || '~')}`,
        `if ($reqCwd -eq '~' -or [string]::IsNullOrWhiteSpace($reqCwd)) { $targetCwd = $env:USERPROFILE } elseif ($reqCwd.StartsWith('~/') -or $reqCwd.StartsWith('~\\')) { $targetCwd = Join-Path $env:USERPROFILE $reqCwd.Substring(2) } else { $targetCwd = $reqCwd }`,
        `if (-not (Test-Path -LiteralPath $targetCwd -PathType Container)) { throw "工作目录不存在: $targetCwd" }`,
        `Set-Location -LiteralPath $targetCwd -ErrorAction Stop`,
      ].join('\n');

      if (opts.agent === 'agy') {
        const argParts = [`'--output-format=stream-json'`, `'--dangerously-skip-permissions'`];
        if (model) argParts.push(psSingleQuote(`--model=${model}`));
        if (opts.remoteSessionId) argParts.push(psSingleQuote(`--resume=${opts.remoteSessionId}`));
        cmd = encodePowerShell(`
${winCwdInit}
$promptText = [System.IO.File]::ReadAllText((Join-Path $dir 'combined.md'), [System.Text.Encoding]::UTF8)
& agy ${argParts.join(' ')} "-p=$promptText"
exit $LASTEXITCODE
`);
      } else if (opts.agent === 'claude') {
        const argParts = [
          `'-p'`,
          `'--output-format'`, `'stream-json'`,
          `'--verbose'`,
          `'--include-partial-messages'`,
          ...(permissionMode === 'ask' && !isIsolated
            ? [`'--permission-prompt-tool'`, `'mcp__agenthub__permission_prompt'`]
            : [`'--dangerously-skip-permissions'`]),
          ...(!isIsolated ? [`'--mcp-config'`, `(Join-Path $dir 'mcp.json')`] : []),
          `'--append-system-prompt-file'`, `(Join-Path $dir 'sys.md')`,
        ];
        if (model) argParts.push(`'--model'`, psSingleQuote(model));
        if (claudeEffort) argParts.push(`'--effort'`, psSingleQuote(claudeEffort));
        if (opts.remoteSessionId) argParts.push(`'--resume'`, psSingleQuote(opts.remoteSessionId));
        cmd = encodePowerShell(`
${winCwdInit}
$promptText = [System.IO.File]::ReadAllText((Join-Path $dir 'prompt.md'), [System.Text.Encoding]::UTF8)
& claude ${argParts.join(' ')} $promptText
exit $LASTEXITCODE
`);
      } else if (opts.agent === 'codex') {
        // PowerShell 5.1 strips bare inner quotes when passing args to external executables;
        // use backslash-escaped \" and env_http_headers so TOML parses cleanly as a map.
        const mcpUrlCfg = psSingleQuote(`mcp_servers.agenthub.url=\\"${mcpUrl}\\"`);
        const mcpHdrCfg = psSingleQuote(`mcp_servers.agenthub.env_http_headers.Authorization=\\"AGENTHUB_AUTH\\"`);
        const mcpTimeoutCfg = psSingleQuote('mcp_servers.agenthub.startup_timeout_sec=5');
        const winImgArgs = !opts.remoteSessionId
          ? imageAtts.flatMap((img) => [`'-i'`, `(Join-Path $dir ${psSingleQuote(img.remoteName)})`])
          : [];
        const baseArgs = [
          `'--json'`,
          `'--skip-git-repo-check'`,
          `'--dangerously-bypass-approvals-and-sandbox'`,
          ...(model ? [`'-m'`, psSingleQuote(model)] : []),
          ...(codexEffort ? [`'-c'`, psSingleQuote(`model_reasoning_effort=\"${codexEffort}\"`)] : []),
          ...winImgArgs,
          ...(!isIsolated
            ? [`'-c'`, mcpUrlCfg, `'-c'`, mcpHdrCfg, `'-c'`, mcpTimeoutCfg]
            : []),
        ];
        const subCmd = opts.remoteSessionId
          ? `exec resume ${baseArgs.join(' ')} ${psSingleQuote(opts.remoteSessionId)} '-'`
          : `exec ${baseArgs.join(' ')} '-'`;
        cmd = encodePowerShell(`
${winCwdInit}
${!isIsolated ? `$env:AGENTHUB_AUTH = ${psSingleQuote(`Bearer ${runToken}`)}` : ''}
$promptText = [System.IO.File]::ReadAllText((Join-Path $dir 'combined.md'), [System.Text.Encoding]::UTF8)
$promptText | & codex ${subCmd}
exit $LASTEXITCODE
`);
      } else {
        // penguin forbids combining --session with --workspace / --model-id / --provider
        const penguinArgs = opts.remoteSessionId
          ? [`'--approve'`, `'allow-all'`, `'--json'`, `'--session'`, psSingleQuote(opts.remoteSessionId)]
          : [
              `'--workspace'`,
              `$targetCwd`,
              `'--approve'`,
              `'allow-all'`,
              `'--json'`,
              ...(model
                ? model.indexOf('::') > 0
                  ? [
                      `'--provider'`,
                      psSingleQuote(model.slice(0, model.indexOf('::'))),
                      `'--model-id'`,
                      psSingleQuote(model.slice(model.indexOf('::') + 2)),
                    ]
                  : [`'--model-id'`, psSingleQuote(model)]
                : []),
            ];
        cmd = encodePowerShell(`
${winCwdInit}
$promptText = [System.IO.File]::ReadAllText((Join-Path $dir 'combined.md'), [System.Text.Encoding]::UTF8)
& penguin run ${penguinArgs.join(' ')} -m $promptText
exit $LASTEXITCODE
`);
      }
    } else if (opts.agent === 'agy') {
      const combinedPrompt = opts.remoteSessionId
        ? opts.mentions.length > 0
          ? `${sysPrompt}\n\n---\n\n${effectiveUserPrompt}`
          : effectiveUserPrompt
        : `${sysPrompt}\n\n---\n\nUser Request:\n${effectiveUserPrompt}`;

      // Write prompt immediately with per-run MCP name so concurrent agy runs never overwrite each other
      const prepCmd = isIsolated
        ? `mkdir -p ${shellQuote(tmpDir)} && cat > ${shellQuote(`${tmpDir}/agy-prompt.md`)}`
        : `mkdir -p ${shellQuote(tmpDir)} && cat > ${shellQuote(`${tmpDir}/agy-prompt.md`)} && ` +
          `(${envInit}(command -v timeout >/dev/null 2>&1 && timeout 12 agy mcp add --type http --header ${shellQuote(['Authorization', ': ', 'Bea', 'rer ', runToken].join(''))} ${shellQuote(mcpServerName)} ${shellQuote(mcpUrl)} || agy mcp add --type http --header ${shellQuote(['Authorization', ': ', 'Bea', 'rer ', runToken].join(''))} ${shellQuote(mcpServerName)} ${shellQuote(mcpUrl)}) >/dev/null 2>&1 || true)`;
      await prepare(prepCmd, { stdin: combinedPrompt, timeoutMs: 25_000 });

      const flags = ['--output-format=stream-json', '--dangerously-skip-permissions'];
      if (model) flags.push(`--model=${shellQuote(model)}`);
      if (opts.remoteSessionId) flags.push(`--resume=${shellQuote(opts.remoteSessionId)}`);

      cmd = `${pidWrap}${envInit}${cdSafe} && exec agy ${flags.join(' ')} -p="$(cat ${shellQuote(`${tmpDir}/agy-prompt.md`)})" < /dev/null`;
    } else if (opts.agent === 'claude') {
      const mcpAuthScheme = 'Bea' + 'rer';
      const mcpJson = JSON.stringify(
        {
          mcpServers: {
            agenthub: {
              type: 'http',
              url: mcpUrl,
              headers: { Authorization: `${mcpAuthScheme} ${runToken}` },
            },
          },
        },
        null,
        2,
      );
      // Pure POSIX sh + base64 (ZERO python3 startup -> immune to [gpu-queue] GPU allocation wait!)
      const b64Lines = [
        Buffer.from(sysPrompt, 'utf8').toString('base64'),
        Buffer.from(effectiveUserPrompt, 'utf8').toString('base64'),
        Buffer.from(mcpJson, 'utf8').toString('base64'),
      ].join('\n') + '\n';
      await prepare(
        `mkdir -p ${shellQuote(tmpDir)} && { IFS= read -r a; printf '%s' "$a" | (base64 -d 2>/dev/null || base64 -D) > ${shellQuote(`${tmpDir}/sys.md`)}; IFS= read -r b; printf '%s' "$b" | (base64 -d 2>/dev/null || base64 -D) > ${shellQuote(`${tmpDir}/prompt.md`)}; IFS= read -r c; printf '%s' "$c" | (base64 -d 2>/dev/null || base64 -D) > ${shellQuote(`${tmpDir}/mcp.json`)}; }`,
        { stdin: b64Lines, timeoutMs: 12_000 },
      );

      const flags = [
        '-p',
        '--output-format stream-json',
        '--verbose',
        '--include-partial-messages',
        permissionMode === 'ask' && !isIsolated
          ? '--permission-prompt-tool mcp__agenthub__permission_prompt'
          : '--dangerously-skip-permissions',
        ...(!isIsolated ? [`--mcp-config ${shellQuote(`${tmpDir}/mcp.json`)}`] : []),
        `--append-system-prompt-file ${shellQuote(`${tmpDir}/sys.md`)}`,
      ];
      if (model) flags.push(`--model ${shellQuote(model)}`);
      if (claudeEffort) flags.push(`--effort ${shellQuote(claudeEffort)}`);
      if (opts.node.lowMemoryMode) flags.push('--bare');
      if (opts.remoteSessionId) flags.push(`--resume ${shellQuote(opts.remoteSessionId)}`);

      cmd = `${pidWrap}${envInit}${cdSafe} && exec env IS_SANDBOX=1 ${memPrefix}claude ${flags.join(' ')} "$(cat ${shellQuote(`${tmpDir}/prompt.md`)})" < /dev/null`;
    } else if (opts.agent === 'codex') {
      const combinedPrompt = opts.remoteSessionId
        ? opts.mentions.length > 0
          ? `${sysPrompt}\n\n---\n\n${effectiveUserPrompt}`
          : effectiveUserPrompt
        : `${sysPrompt}\n\n---\n\nUser Request:\n${effectiveUserPrompt}`;

      // Pipe prompt & Bearer token to temp files so neither appears in process argv (`ps`)!
      const mcpUrlCfg = shellQuote(`mcp_servers.agenthub.url="${mcpUrl}"`);
      const mcpHdrCfg = shellQuote('mcp_servers.agenthub.env_http_headers.Authorization="AGENTHUB_AUTH"');
      const mcpTimeoutCfg = shellQuote('mcp_servers.agenthub.startup_timeout_sec=5');
      const modelFlag = model ? `-m ${shellQuote(model)}` : '';
      const effortFlag = codexEffort ? `-c ${shellQuote(`model_reasoning_effort="${codexEffort}"`)}` : '';
      const imgFlags =
        !opts.remoteSessionId && posixRemoteImagePaths.length > 0
          ? posixRemoteImagePaths.map((p) => `-i ${shellQuote(p)}`).join(' ')
          : '';

      const codexArgs = [
        '--json',
        '--skip-git-repo-check',
        '--dangerously-bypass-approvals-and-sandbox',
        modelFlag,
        effortFlag,
        imgFlags,
        ...(!isIsolated ? [`-c ${mcpUrlCfg}`, `-c ${mcpHdrCfg}`, `-c ${mcpTimeoutCfg}`] : []),
      ]
        .filter(Boolean)
        .join(' ');

      const tokFile = shellQuote(`${tmpDir}/token`);
      const promptFile = shellQuote(`${tmpDir}/codex-prompt.md`);
      if (isIsolated) {
        await prepare(`mkdir -p ${shellQuote(tmpDir)} && umask 077 && cat > ${promptFile}`, {
          stdin: combinedPrompt,
          timeoutMs: 8000,
        });
      } else {
        await prepare(
          `mkdir -p ${shellQuote(tmpDir)} && umask 077 && { IFS= read -r t; printf '%s' "$t" > ${tokFile}; cat > ${promptFile}; }`,
          {
            stdin: `Bearer ${runToken}\n${combinedPrompt}`,
            timeoutMs: 8000,
          },
        );
      }
      const authExport = isIsolated ? '' : `AGENTHUB_AUTH="$(cat ${tokFile})"; export AGENTHUB_AUTH; `;
      if (opts.remoteSessionId) {
        cmd = `${pidWrap}${envInit}${cdSafe} && ${authExport}exec env ${memPrefix}codex exec resume ${codexArgs} ${shellQuote(opts.remoteSessionId)} - < ${promptFile}`;
      } else {
        cmd = `${pidWrap}${envInit}${cdSafe} && ${authExport}exec env ${memPrefix}codex exec ${codexArgs} - < ${promptFile}`;
      }
    } else {
      const combinedPrompt = `${sysPrompt}\n\n---\n\nUser Request:\n${effectiveUserPrompt}`;
      await prepare(`mkdir -p ${shellQuote(tmpDir)} && cat > ${shellQuote(`${tmpDir}/penguin-prompt.md`)}`, {
        stdin: combinedPrompt,
        timeoutMs: 8000,
      });
      // penguin forbids combining --session with --workspace / --model-id / --provider
      let penguinRunFlags = '';
      if (opts.remoteSessionId) {
        penguinRunFlags = `--approve allow-all --json --session ${shellQuote(opts.remoteSessionId)}`;
      } else {
        let modelFlags = '';
        if (model) {
          const sepIdx = model.indexOf('::');
          if (sepIdx > 0) {
            modelFlags = `--provider ${shellQuote(model.slice(0, sepIdx))} --model-id ${shellQuote(model.slice(sepIdx + 2))}`;
          } else {
            modelFlags = `--model-id ${shellQuote(model)}`;
          }
        }
        penguinRunFlags = `--workspace "$TARGET_CWD" --approve allow-all --json ${modelFlags}`.trim();
      }
      // Prefer the machine's own local penguin server (auto-reads ~/.penguin/data/api-token);
      // if SSH user (e.g. root) lacks ~/.penguin/data/api-token, fall back to a readable /home/*/.penguin/data/api-token.
      const penguinTokenInit =
        'if [ ! -f "$HOME/.penguin/data/api-token" ]; then ' +
        'for tf in /home/*/.penguin/data/api-token; do ' +
        'if [ -r "$tf" ]; then export PENGUIN_API_TOKEN="$(cat "$tf")"; export PENGUIN_API_URL="http://127.0.0.1:7364"; break; fi; ' +
        'done; fi; ';
      cmd = `${pidWrap}${envInit}${penguinTokenInit}${cdSafe} && exec env ${memPrefix}penguin run ${penguinRunFlags} -m "$(cat ${shellQuote(`${tmpDir}/penguin-prompt.md`)})" < /dev/null`;
    }

    if (internalAbort.signal.aborted || opts.signal?.aborted) {
      return { content, steps, usage, sessionId, durationMs: Date.now() - startedAt, error: '已手动停止运行' };
    }

    const toolStepMap = new Map<string, number>();
    const seenThoughtHashes = new Set<string>();
    const rawFallbackLines: string[] = [];
    let rawFallbackBytes = 0;
    let lastEventAt = Date.now();

    // Claude partial stream state (for live token-by-token streaming + tok/s without duplication)
    let claudeTurnSeq = 0;
    let claudeTurnBaseContent = '';
    let claudeTurnStreamedText = false;
    let claudeActiveThinkingIdx: number | null = null;
    let claudeTurnHadStreamedThinking = false;
    let claudeBaseOutputTokens = 0;
    let claudeLastMsgOutTokens = 0;
    let claudeCompactPostTokens: number | null = null;
    let agyGenSec = 0;
    let agySawStepUsage = false;
    let agyTurnOutSum = 0;
    let agyTurnThinkSum = 0;
    const agyThoughtLens = new Map<string, number>();
    const agyAgentStepTexts = new Map<string, string>();
    const codexItemTextLens = new Map<string, number>();
    const codexToolStarts = new Map<string, number>();
    let codexTurnCompletedRaw: { inputTokens: number; outputTokens: number; cachedTokens: number } | null = null;

    const clearStallWarn = () => {
      const idx = steps.findIndex((s) => s.id === 'stall-warn');
      if (idx !== -1) steps.splice(idx, 1);
    };

    const appendInlineThoughts = (thoughts: string[]) => {
      for (const th of thoughts) {
        const key = th.slice(0, 120);
        if (seenThoughtHashes.has(key)) continue;
        seenThoughtHashes.add(key);
        steps.push({
          id: `inl-th-${steps.length}`,
          kind: 'thinking',
          title: '深度思考',
          detail: th.slice(0, 260),
          inputPreview: th.slice(0, 1400),
          status: 'done',
          ts: Date.now(),
        });
      }
    };

    const appendVisibleText = (rawText: string, mode: 'append' | 'replace' = 'append') => {
      const { visible, thoughts } = extractInlineThinking(rawText);
      if (thoughts.length > 0) appendInlineThoughts(thoughts);
      if (visible) {
        if (!firstOutputAt) firstOutputAt = Date.now();
        if (mode === 'replace') content = visible;
        else content = content ? `${content}\n\n${visible}` : visible;
        updateLiveEstimatedSpeed();
      }
    };

    const markInitDone = (nextTitle?: string) => {
      if (steps[0]?.id === 'ssh-init') {
        steps[0] = { ...steps[0], status: 'done', title: nextTitle || steps[0].title };
      }
    };

    // Silent-stall watchdog: alert UI if remote CLI emits zero events for >= 90s
    const stallTimer = setInterval(() => {
      if (terminalReceived || internalAbort.signal.aborted) return;
      const idleSec = Math.floor((Date.now() - lastEventAt) / 1000);
      if (idleSec >= 90) {
        const warnStep: ChatStep = {
          id: 'stall-warn',
          kind: 'info',
          title: `上游模型已静默无响应 ${idleSec}s，可能已卡住`,
          detail: '可点击下方按钮停止并重试，或继续等待',
          status: 'error',
          ts: lastEventAt,
        };
        const idx = steps.findIndex((s) => s.id === 'stall-warn');
        if (idx !== -1) steps[idx] = warnStep;
        else steps.push(warnStep);
        emit();
      }
    }, 10_000);

    let res: { code: number; stderr: string };
    try {
      launched = true;
      res = await conn.execStream(cmd, {
      signal: internalAbort.signal,
      onStdoutLine: (line) => {
        let obj: Record<string, unknown> | null = null;
        try {
          obj = JSON.parse(line) as Record<string, unknown>;
        } catch {
          if (rawFallbackBytes < MAX_RAW_FALLBACK_BYTES) {
            const room = MAX_RAW_FALLBACK_BYTES - rawFallbackBytes;
            const clipped = line.length > room ? line.slice(0, room) : line;
            rawFallbackLines.push(clipped);
            rawFallbackBytes += clipped.length;
          }
          return;
        }
        if (!obj) return;
        lastEventAt = Date.now();
        clearStallWarn();

        // ---- 1. Antigravity (agy) ----
        if (obj.event === 'init' && typeof obj.conversation_id === 'string') {
          sessionId = obj.conversation_id;
          opts.callbacks.onSessionId?.(sessionId);
          markInitDone(`已接入 ${opts.node.name} (agy)`);
          emit();
          return;
        }

        if (obj.event === 'step_update' && obj.step_update && typeof obj.step_update === 'object') {
          const su = obj.step_update as Record<string, unknown>;
          if (typeof su.conversation_id === 'string' && !sessionId) {
            sessionId = su.conversation_id;
            opts.callbacks.onSessionId?.(sessionId);
          }
          const stepType = String(su.step_type || '');
          const state = String(su.state || '');
          const stepKey = `agy-${String(su.step_index ?? steps.length)}`;

          if (stepType === 'agent_response') {
            if (state === 'DONE' && typeof su.duration_seconds === 'number' && su.duration_seconds > 0) {
              agyGenSec += su.duration_seconds;
            }
            if (typeof su.text_delta === 'string') {
              content += su.text_delta;
              recordStreamDelta(su.text_delta);
              emitThrottled();
            } else if (typeof su.text === 'string' && su.text) {
              const prevStepText = agyAgentStepTexts.get(stepKey) || '';
              if (su.text.startsWith(prevStepText)) {
                const delta = su.text.slice(prevStepText.length);
                if (delta) {
                  content += prevStepText === '' && content ? `\n\n${delta}` : delta;
                  recordStreamDelta(delta);
                }
              } else if (su.text !== prevStepText) {
                content = prevStepText && content.endsWith(prevStepText)
                  ? content.slice(0, -prevStepText.length) + su.text
                  : content
                    ? `${content}\n\n${su.text}`
                    : su.text;
                updateLiveEstimatedSpeed();
              }
              agyAgentStepTexts.set(stepKey, su.text);
              emitThrottled();
            }
            if (state === 'DONE' && su.usage && typeof su.usage === 'object') {
              const u = su.usage as Record<string, unknown>;
              const inp = Number(u.input_tokens || 0);
              const cached = Number(u.cache_read_tokens || 0);
              const out = Number(u.output_tokens || 0);
              const think = Number(u.thinking_tokens || 0);
              if (inp > 0 || out > 0 || cached > 0) {
                agySawStepUsage = true;
                agyTurnOutSum += out;
                agyTurnThinkSum += think;
                applyReportedUsage({
                  inputTokens: inp + cached,
                  outputTokens: agyTurnOutSum,
                  cachedTokens: cached,
                  thinkingTokens: agyTurnThinkSum,
                  contextTokens: inp + cached,
                  durationSecOverride: agyGenSec > 0 ? agyGenSec : undefined,
                });
                emitThrottled();
              }
            }
            return;
          }

          if (stepType === 'user_input') return;

          const status: ChatStep['status'] =
            state === 'DONE' ? 'done' : state === 'ERROR' || state === 'FAILED' ? 'error' : 'running';
          const rawToolName = typeof su.tool_name === 'string' ? su.tool_name : stepType;
          const cleanToolName = rawToolName.replace(/^mcp__agenthub(?:-[a-f0-9]+)?__/, '');
          const isDelegation = stepType.includes('mcp') || cleanToolName.includes('dispatch');
          const isThinking = stepType === 'thought' || stepType === 'thinking';
          const stepTitle = su.tool_name
            ? `调用工具: ${cleanToolName}`
            : isThinking
              ? '思考推理'
              : `执行步骤: ${stepType || 'action'}`;

          const inputObj =
            su.tool_input && typeof su.tool_input === 'object'
              ? (su.tool_input as Record<string, unknown>)
              : undefined;

          const detailRaw =
            typeof su.command === 'string'
              ? su.command
              : typeof su.file_path === 'string'
                ? su.file_path
                : typeof su.path === 'string'
                  ? su.path
                  : typeof su.summary === 'string'
                    ? su.summary
                    : typeof su.thought === 'string'
                      ? su.thought
                      : typeof su.text === 'string'
                        ? su.text
                        : inputObj
                          ? summarizeToolInput(cleanToolName, inputObj)
                          : undefined;

          const inputPreview =
            typeof su.command === 'string'
              ? su.command.slice(0, 900)
              : inputObj
                ? formatToolInputPreview(inputObj)
                : typeof su.thought === 'string'
                  ? su.thought.slice(0, 900)
                  : undefined;

          const outputPreview = formatToolOutputPreview(su.output ?? su.result ?? su.stdout ?? su.stderr);
          const existingIdx = toolStepMap.get(stepKey);
          const prev = existingIdx !== undefined ? steps[existingIdx] : undefined;
          const startTs = prev?.ts || Date.now();
          const st: ChatStep = {
            id: stepKey,
            kind: isDelegation ? 'delegation' : isThinking ? 'thinking' : 'tool',
            title: stepTitle,
            detail: detailRaw ? detailRaw.slice(0, 260) : prev?.detail,
            toolName: isThinking ? undefined : cleanToolName,
            inputPreview: inputPreview || prev?.inputPreview,
            outputPreview: outputPreview || prev?.outputPreview,
            durationMs: status !== 'running' ? Date.now() - startTs : undefined,
            status,
            ts: startTs,
          };
          if (isThinking) {
            const thoughtDelta =
              typeof su.thought_delta === 'string'
                ? su.thought_delta
                : typeof su.text_delta === 'string'
                  ? su.text_delta
                  : '';
            if (thoughtDelta) {
              recordStreamDelta(thoughtDelta);
            } else {
              const fullThought = typeof su.thought === 'string' ? su.thought : typeof su.text === 'string' ? su.text : '';
              const prevLen = agyThoughtLens.get(stepKey) || 0;
              if (fullThought.length > prevLen) {
                recordStreamDelta(fullThought.slice(prevLen));
                agyThoughtLens.set(stepKey, fullThought.length);
              }
            }
          }
          if (existingIdx !== undefined) steps[existingIdx] = st;
          else {
            toolStepMap.set(stepKey, steps.length);
            steps.push(st);
          }
          emitThrottled();
          return;
        }

        if (obj.event === 'result' && obj.result && typeof obj.result === 'object') {
          const r = obj.result as Record<string, unknown>;
          if (typeof r.conversation_id === 'string') {
            sessionId = r.conversation_id;
            opts.callbacks.onSessionId?.(sessionId);
          }
          if (typeof r.response === 'string' && r.response.trim()) {
            content = r.response.trim();
          }
          const u = (r.usage || obj.usage) as Record<string, unknown> | undefined;
          if (!agySawStepUsage && u && typeof u === 'object') {
            const inp = Number(u.input_tokens || 0);
            const cached = Number(u.cache_read_tokens || 0);
            const out = Number(u.output_tokens || 0);
            const think = Number(u.thinking_tokens || 0);
            if (inp > 0 || out > 0 || cached > 0) {
              // Note: result.duration_seconds on resumed sessions is total conversation age, not turn latency!
              const rDur =
                !opts.remoteSessionId && typeof r.duration_seconds === 'number' && r.duration_seconds > 0
                  ? r.duration_seconds
                  : undefined;
              applyReportedUsage({
                inputTokens: inp + cached,
                outputTokens: out,
                cachedTokens: cached,
                thinkingTokens: think,
                contextTokens: inp + cached,
                durationSecOverride: agyGenSec > 0 ? agyGenSec : rDur,
              });
            }
          }
          markTurnComplete();
          return;
        }

        // ---- 2. Claude Code ----
        if (obj.type === 'system' && obj.subtype === 'status' && obj.status === 'compacting') {
          const cid = 'claude-compact';
          if (!toolStepMap.has(cid)) {
            toolStepMap.set(cid, steps.length);
            steps.push({
              id: cid,
              kind: 'info',
              title: '正在压缩会话上下文...',
              status: 'running',
              ts: Date.now(),
            });
            emit();
          }
          return;
        }

        if (obj.type === 'system' && obj.subtype === 'compact_boundary') {
          const meta = (obj.compact_metadata && typeof obj.compact_metadata === 'object'
            ? obj.compact_metadata
            : {}) as Record<string, unknown>;
          const preTok = Math.max(0, Math.floor(Number(meta.pre_tokens || 0)));
          const postTok = Math.max(0, Math.floor(Number(meta.post_tokens || 0)));
          const dropped = Math.max(0, Math.floor(Number(meta.cumulative_dropped_tokens || Math.max(0, preTok - postTok))));
          const durMs = typeof meta.duration_ms === 'number' && meta.duration_ms > 0 ? Math.floor(meta.duration_ms) : undefined;
          claudeNativeCompacted = true;
          claudeCompactPostTokens = postTok > 0 ? postTok : null;

          const summaryLabel =
            preTok > 0 && postTok > 0
              ? `上下文已压缩：${formatTokensShort(preTok)} → ${formatTokensShort(postTok)} tokens（释放 ${formatTokensShort(dropped)}）`
              : '上下文已压缩';
          const cIdx = toolStepMap.get('claude-compact');
          const cStep: ChatStep = {
            id: 'claude-compact',
            kind: 'info',
            title: summaryLabel,
            durationMs: durMs,
            status: 'done',
            ts: cIdx !== undefined ? steps[cIdx].ts : Date.now(),
          };
          if (cIdx !== undefined) steps[cIdx] = cStep;
          else steps.push(cStep);
          if (!content.trim()) content = summaryLabel;
          usage = {
            inputTokens: preTok,
            outputTokens: 0,
            ...(postTok > 0 ? { contextTokens: postTok } : {}),
            contextWindow: usage?.contextWindow || defaultCtxWindow,
            estimated: false,
          };
          emit();
          return;
        }

        if (obj.type === 'system' && typeof obj.session_id === 'string') {
          sessionId = obj.session_id;
          opts.callbacks.onSessionId?.(sessionId);
          if (typeof obj.model === 'string' && obj.model) {
            const detectedWin = inferContextWindow('claude', obj.model);
            if (detectedWin > 0) {
              usage = {
                inputTokens: usage?.inputTokens || 0,
                outputTokens: usage?.outputTokens || 0,
                ...(usage?.cachedTokens ? { cachedTokens: usage.cachedTokens } : {}),
                ...(usage?.thinkingTokens ? { thinkingTokens: usage.thinkingTokens } : {}),
                ...(usage?.contextTokens ? { contextTokens: usage.contextTokens } : {}),
                contextWindow: detectedWin,
                ...(usage?.tokensPerSec !== undefined ? { tokensPerSec: usage.tokensPerSec } : {}),
                estimated: usage ? usage.estimated : true,
              };
            }
          }
          markInitDone(`已接入 ${opts.node.name} (claude)`);
          emit();
          return;
        }

        // Live partial streaming events from `claude --include-partial-messages`
        if (obj.type === 'stream_event' && obj.event && typeof obj.event === 'object') {
          const ev = obj.event as Record<string, unknown>;
          const evType = String(ev.type || '');

          if (evType === 'message_start') {
            claudeTurnSeq++;
            claudeBaseOutputTokens += claudeLastMsgOutTokens;
            claudeLastMsgOutTokens = 0;
            claudeTurnBaseContent = content;
            claudeTurnStreamedText = false;
            claudeActiveThinkingIdx = null;
            claudeTurnHadStreamedThinking = false;
            const msgObj = ev.message as { usage?: Record<string, unknown> } | undefined;
            if (msgObj?.usage && typeof msgObj.usage === 'object') {
              const u = msgObj.usage;
              const inp = Number(u.input_tokens || 0);
              const cacheCreate = Number(u.cache_creation_input_tokens || 0);
              const cacheRead = Number(u.cache_read_input_tokens || 0);
              const ctxTok = inp + cacheCreate + cacheRead;
              if (ctxTok > 0) {
                usage = {
                  inputTokens: ctxTok,
                  outputTokens: usage?.outputTokens || 0,
                  ...(cacheRead > 0 ? { cachedTokens: cacheRead } : {}),
                  ...(usage?.thinkingTokens ? { thinkingTokens: usage.thinkingTokens } : {}),
                  contextTokens: ctxTok,
                  contextWindow: usage?.contextWindow || defaultCtxWindow,
                  ...(usage?.tokensPerSec !== undefined ? { tokensPerSec: usage.tokensPerSec } : {}),
                  estimated: true,
                };
                emitThrottled();
              }
            }
            return;
          }

          if (evType === 'content_block_start') {
            const cb = ev.content_block as Record<string, unknown> | undefined;
            if (cb?.type === 'thinking') {
              claudeTurnHadStreamedThinking = true;
              const stId = `cl-th-${claudeTurnSeq}-${String(ev.index ?? steps.length)}`;
              const st: ChatStep = {
                id: stId,
                kind: 'thinking',
                title: '思考推理',
                detail: '',
                inputPreview: '',
                status: 'running',
                ts: Date.now(),
              };
              claudeActiveThinkingIdx = steps.length;
              steps.push(st);
              emitThrottled();
            } else if (cb?.type === 'text') {
              if (!claudeTurnStreamedText) {
                claudeTurnBaseContent = content;
                claudeTurnStreamedText = true;
                if (content) content = `${content}\n\n`;
              }
            }
            return;
          }

          if (evType === 'content_block_delta') {
            const delta = ev.delta as Record<string, unknown> | undefined;
            if (delta?.type === 'text_delta' && typeof delta.text === 'string' && delta.text) {
              if (!claudeTurnStreamedText) {
                claudeTurnBaseContent = content;
                claudeTurnStreamedText = true;
                if (content) content = `${content}\n\n`;
              }
              content += delta.text;
              recordStreamDelta(delta.text);
              emitThrottled();
            } else if (delta?.type === 'thinking_delta' && typeof delta.thinking === 'string' && delta.thinking) {
              if (claudeActiveThinkingIdx !== null && steps[claudeActiveThinkingIdx]) {
                const cur = steps[claudeActiveThinkingIdx];
                const nextFull = `${cur.inputPreview || ''}${delta.thinking}`;
                steps[claudeActiveThinkingIdx] = {
                  ...cur,
                  detail: nextFull.slice(0, 260),
                  inputPreview: nextFull.slice(0, 1400),
                };
              }
              recordStreamDelta(delta.thinking);
              emitThrottled();
            } else if (delta?.type === 'input_json_delta' && typeof delta.partial_json === 'string' && delta.partial_json) {
              recordStreamDelta(delta.partial_json);
              emitThrottled();
            }
            return;
          }

          if (evType === 'content_block_stop') {
            if (claudeActiveThinkingIdx !== null && steps[claudeActiveThinkingIdx]) {
              const cur = steps[claudeActiveThinkingIdx];
              steps[claudeActiveThinkingIdx] = {
                ...cur,
                status: 'done',
                durationMs: Date.now() - cur.ts,
              };
              claudeActiveThinkingIdx = null;
              emitThrottled();
            }
            return;
          }

          if (evType === 'message_delta') {
            const u = ev.usage as Record<string, unknown> | undefined;
            if (u && typeof u === 'object') {
              const out = Number(u.output_tokens || 0);
              if (out > 0) {
                claudeLastMsgOutTokens = Math.max(claudeLastMsgOutTokens, out);
                applyReportedUsage({ outputTokens: claudeBaseOutputTokens + claudeLastMsgOutTokens });
                emitThrottled();
              }
            }
            return;
          }
          return;
        }

        if (obj.type === 'assistant' && obj.message && typeof obj.message === 'object') {
          const msg = obj.message as { content?: Array<Record<string, unknown>>; usage?: Record<string, unknown> };
          if (msg.usage && typeof msg.usage === 'object') {
            const inp = Number(msg.usage.input_tokens || 0);
            const cacheCreate = Number(msg.usage.cache_creation_input_tokens || 0);
            const cacheRead = Number(msg.usage.cache_read_input_tokens || 0);
            const out = Number(msg.usage.output_tokens || 0);
            const ctxTok = inp + cacheCreate + cacheRead;
            if (ctxTok > 0 || out > 0) {
              if (out > 0) claudeLastMsgOutTokens = Math.max(claudeLastMsgOutTokens, out);
              applyReportedUsage({
                inputTokens: ctxTok,
                outputTokens: claudeBaseOutputTokens + claudeLastMsgOutTokens,
                cachedTokens: cacheRead,
                contextTokens: ctxTok,
              });
            }
          }
          if (Array.isArray(msg.content)) {
            const hasTextBlock = msg.content.some((b) => b.type === 'text' && typeof b.text === 'string' && b.text.trim());
            if (hasTextBlock && claudeTurnStreamedText) {
              content = claudeTurnBaseContent;
              claudeTurnStreamedText = false;
            }
            const skipThinkingDup = claudeTurnHadStreamedThinking;
            claudeTurnHadStreamedThinking = false;
            for (const block of msg.content) {
              if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
                appendVisibleText(block.text, 'append');
              } else if (block.type === 'thinking' && typeof block.thinking === 'string' && !skipThinkingDup) {
                steps.push({
                  id: `th-${steps.length}`,
                  kind: 'thinking',
                  title: '思考推理',
                  detail: block.thinking.slice(0, 260),
                  inputPreview: block.thinking.slice(0, 1200),
                  status: 'done',
                  ts: Date.now(),
                });
              } else if (block.type === 'tool_use') {
                const toolId = String(block.id || `t-${steps.length}`);
                const rawName = String(block.name || 'tool');
                const cleanName = rawName.replace(/^mcp__agenthub__/, '');
                const input = (block.input && typeof block.input === 'object' ? block.input : {}) as Record<string, unknown>;
                const isDelegation = cleanName === 'dispatch_to_agent';
                const isSsh = cleanName.startsWith('remote_');
                const step: ChatStep = {
                  id: toolId,
                  kind: isDelegation ? 'delegation' : isSsh ? 'ssh' : 'tool',
                  title: isDelegation
                    ? `SSH 派发任务给 ${String(input.target_node_id || '远端节点')}/${String(input.target_agent || 'agy')}`
                    : isSsh
                      ? `跨机 SSH: ${cleanName}`
                      : `调用工具: ${cleanName}`,
                  detail: summarizeToolInput(cleanName, input),
                  toolName: cleanName,
                  inputPreview: formatToolInputPreview(input),
                  targetNodeId: typeof input.target_node_id === 'string' ? input.target_node_id : undefined,
                  status: 'running',
                  ts: Date.now(),
                };
                toolStepMap.set(toolId, steps.length);
                steps.push(step);
              }
            }
            emitThrottled();
          }
          return;
        }

        if (obj.type === 'user' && obj.message && typeof obj.message === 'object') {
          const msg = obj.message as { content?: Array<Record<string, unknown>> };
          if (Array.isArray(msg.content)) {
            for (const block of msg.content) {
              if (block.type === 'tool_result') {
                const tid = String(block.tool_use_id || '');
                const idx = toolStepMap.get(tid);
                if (idx !== undefined && steps[idx]) {
                  const outPrev = formatToolOutputPreview(block.content);
                  steps[idx] = {
                    ...steps[idx],
                    status: block.is_error ? 'error' : 'done',
                    outputPreview: outPrev || steps[idx].outputPreview,
                    durationMs: Date.now() - steps[idx].ts,
                  };
                }
              }
            }
            emitThrottled();
          }
          return;
        }

        if (obj.type === 'result') {
          if (typeof obj.session_id === 'string') {
            sessionId = obj.session_id;
            opts.callbacks.onSessionId?.(sessionId);
          }
          if (typeof obj.result === 'string' && obj.result.trim()) {
            appendVisibleText(obj.result, 'replace');
          }
          let reportedCtxWin: number | undefined;
          if (obj.modelUsage && typeof obj.modelUsage === 'object') {
            for (const entry of Object.values(obj.modelUsage as Record<string, Record<string, unknown>>)) {
              if (entry && typeof entry.contextWindow === 'number' && entry.contextWindow > 0) {
                reportedCtxWin = entry.contextWindow;
                break;
              }
            }
          }
          if (obj.local_command === 'compact' || claudeNativeCompacted) {
            if (claudeCompactPostTokens !== null) {
              usage = {
                inputTokens: usage?.inputTokens || 0,
                outputTokens: usage?.outputTokens || 0,
                contextTokens: claudeCompactPostTokens,
                contextWindow: reportedCtxWin || usage?.contextWindow || defaultCtxWindow,
                estimated: false,
              };
            } else if (reportedCtxWin && usage) {
              usage = { ...usage, contextWindow: reportedCtxWin };
            }
            markTurnComplete();
            return;
          }
          if (obj.usage && typeof obj.usage === 'object') {
            const u = obj.usage as Record<string, unknown>;
            const inp = Number(u.input_tokens || 0);
            const cacheCreate = Number(u.cache_creation_input_tokens || 0);
            const cacheRead = Number(u.cache_read_input_tokens || 0);
            const out = Number(u.output_tokens || 0);
            const finalOut = Math.max(out, claudeBaseOutputTokens + claudeLastMsgOutTokens);
            applyReportedUsage({
              inputTokens: inp + cacheCreate + cacheRead,
              outputTokens: finalOut,
              cachedTokens: cacheRead,
              contextTokens: usage?.contextTokens || inp + cacheCreate + cacheRead,
              contextWindow: reportedCtxWin,
            });
          }
          markTurnComplete();
          return;
        }

        // ---- 3. Codex JSONL ----
        if (obj.type === 'thread.started' && typeof obj.thread_id === 'string') {
          sessionId = obj.thread_id;
          opts.callbacks.onSessionId?.(sessionId);
          markInitDone(`已接入 ${opts.node.name} (codex)`);
          emit();
          return;
        }

        if (obj.type === 'turn.started') {
          if (!codexFirstEventAt) codexFirstEventAt = Date.now();
          const waitId = 'codex-turn';
          if (!toolStepMap.has(waitId)) {
            toolStepMap.set(waitId, steps.length);
            steps.push({
              id: waitId,
              kind: 'thinking',
              title: '等待上游模型响应与推理...',
              status: 'running',
              ts: Date.now(),
            });
            emit();
          }
          return;
        }

        if (obj.type === 'turn.failed' || obj.type === 'error') {
          const errObj = (obj.error && typeof obj.error === 'object' ? obj.error : null) as Record<string, unknown> | null;
          const errMsg = String(errObj?.message || obj.message || '').trim();
          if (obj.type === 'turn.failed') terminalFailure = errMsg || 'Codex 执行失败';
          if (errMsg) {
            steps.push({
              id: `cx-err-${steps.length}`,
              kind: 'info',
              title: `Codex 报错: ${errMsg.slice(0, 120)}`,
              detail: errMsg.slice(0, 320),
              inputPreview: errMsg.slice(0, 1200),
              status: 'error',
              ts: Date.now(),
            });
            emitThrottled();
          }
          return;
        }

        if (obj.type === 'turn.completed') {
          if (obj.usage && typeof obj.usage === 'object') {
            const u = obj.usage as Record<string, unknown>;
            const inp = Number(u.input_tokens || 0);
            const cached = Number(u.cached_input_tokens || 0);
            const out = Number(u.output_tokens || 0);
            if (inp > 0 || out > 0) {
              // Note: Codex CLI's turn.completed.usage reports session-lifetime cumulative totals
              // (total_token_usage), NOT single-turn context size. Save as fallback only; we read
              // exact last_token_usage from the rollout JSONL right after the stream completes.
              codexTurnCompletedRaw = { inputTokens: inp, outputTokens: out, cachedTokens: cached };
            }
          }
          markTurnComplete();
          return;
        }

        if (obj.type === 'token_count' && obj.info && typeof obj.info === 'object') {
          const info = obj.info as Record<string, unknown>;
          const last = info.last_token_usage as Record<string, unknown> | undefined;
          const ctxWin = typeof info.model_context_window === 'number' ? info.model_context_window : undefined;
          if (last && typeof last === 'object') {
            codexSawLastTokenCount = true;
            const inp = Number(last.input_tokens || 0);
            const cached = Number(last.cached_input_tokens || 0);
            const out = Number(last.output_tokens || 0);
            const think = Number(last.reasoning_output_tokens || 0);
            applyReportedUsage({
              inputTokens: inp,
              outputTokens: out,
              cachedTokens: cached,
              thinkingTokens: think,
              contextTokens: inp,
              contextWindow: ctxWin,
            });
            emitThrottled();
          }
          return;
        }

        if (
          (obj.type === 'item.completed' || obj.type === 'item.started' || obj.type === 'item.updated') &&
          obj.item &&
          typeof obj.item === 'object'
        ) {
          const item = obj.item as Record<string, unknown>;
          const turnIdx = toolStepMap.get('codex-turn');
          if (turnIdx !== undefined && steps[turnIdx]?.status === 'running') {
            steps[turnIdx] = { ...steps[turnIdx], status: 'done' };
          }

          if (item.type === 'agent_message' && typeof item.text === 'string') {
            const itemId = String(item.id || 'cx-msg');
            const prevLen = codexItemTextLens.get(itemId) || 0;
            if (obj.type === 'item.updated') {
              if (item.text.length > prevLen) {
                const delta = item.text.slice(prevLen);
                codexItemTextLens.set(itemId, item.text.length);
                content += prevLen === 0 && content ? `\n\n${delta}` : delta;
                recordStreamDelta(delta);
                emitThrottled();
              }
            } else if (obj.type === 'item.completed') {
              if (prevLen === 0) {
                appendVisibleText(item.text, 'append');
              } else if (item.text.length > prevLen) {
                const delta = item.text.slice(prevLen);
                content += delta;
                recordStreamDelta(delta);
              }
              codexItemTextLens.set(itemId, item.text.length);
              emitThrottled();
            }
          } else if (item.type === 'reasoning' && typeof item.text === 'string') {
            const id = String(item.id || `rs-${steps.length}`);
            const prevLen = codexItemTextLens.get(id) || 0;
            if (item.text.length > prevLen) {
              recordStreamDelta(item.text.slice(prevLen));
              codexItemTextLens.set(id, item.text.length);
            }
            const existingIdx = toolStepMap.get(id);
            const startTs = existingIdx !== undefined ? steps[existingIdx].ts : Date.now();
            const isDone = obj.type === 'item.completed';
            const st: ChatStep = {
              id,
              kind: 'thinking',
              title: '推理思考',
              detail: item.text.slice(0, 260),
              inputPreview: item.text.slice(0, 1200),
              durationMs: isDone ? Date.now() - startTs : undefined,
              status: isDone ? 'done' : 'running',
              ts: startTs,
            };
            if (existingIdx !== undefined) steps[existingIdx] = st;
            else {
              toolStepMap.set(id, steps.length);
              steps.push(st);
            }
            emitThrottled();
          } else if (item.type === 'error') {
            // Codex CLI emits non-fatal startup/MCP warnings as item.type="error" — surface as info, NOT a tool call!
            const errMsg = String(item.message || item.text || '').trim() || '远端提示';
            const id = String(item.id || `cx-warn-${steps.length}`);
            const st: ChatStep = {
              id,
              kind: 'info',
              title: '远端环境提示',
              detail: errMsg.slice(0, 220),
              inputPreview: errMsg.slice(0, 1200),
              status: 'done',
              ts: Date.now(),
            };
            const existingIdx = toolStepMap.get(id);
            if (existingIdx !== undefined) steps[existingIdx] = st;
            else {
              toolStepMap.set(id, steps.length);
              steps.push(st);
            }
            emitThrottled();
          } else if (
            typeof item.type === 'string' &&
            item.type !== 'user_message' &&
            item.type !== 'UserMessage'
          ) {
            const id = String(item.id || `cx-${steps.length}`);
            const existingIdx = toolStepMap.get(id);
            const prev = existingIdx !== undefined ? steps[existingIdx] : undefined;
            const startTs = prev?.ts || Date.now();
            const isDone = obj.type === 'item.completed';
            if (obj.type === 'item.started') {
              codexToolStarts.set(id, Date.now());
            } else if (isDone) {
              const t0 = codexToolStarts.get(id);
              if (t0) {
                codexToolMs += Math.max(0, Date.now() - t0);
                codexToolStarts.delete(id);
              }
            }
            const isErr = item.status === 'failed' || (typeof item.exit_code === 'number' && item.exit_code !== 0);

            let toolName = String(item.name || item.tool || item.type);
            let title = `调用工具: ${toolName}`;
            let detail: string | undefined;
            let inputPreview: string | undefined;
            let outputPreview: string | undefined;
            let kind: ChatStep['kind'] = 'tool';

            if (item.type === 'command_execution') {
              toolName = 'Bash';
              const cmdStr = String(item.command || '').trim();
              title = `运行命令: ${cmdStr.slice(0, 90)}`;
              detail = cmdStr.slice(0, 200);
              inputPreview = cmdStr.slice(0, 900);
              outputPreview = formatToolOutputPreview(item.aggregated_output);
            } else if (item.type === 'mcp_tool_call') {
              toolName = String(item.tool || item.name || 'mcp_tool').replace(/^mcp__agenthub__/, '');
              kind = toolName.includes('dispatch') ? 'delegation' : toolName.startsWith('remote_') ? 'ssh' : 'tool';
              const args = (item.arguments && typeof item.arguments === 'object' ? item.arguments : {}) as Record<string, unknown>;
              title = `MCP: ${toolName}`;
              detail = summarizeToolInput(toolName, args);
              inputPreview = formatToolInputPreview(args);
              outputPreview = formatToolOutputPreview(item.result ?? item.error);
            } else if (item.type === 'file_change') {
              toolName = 'Edit';
              const changes = Array.isArray(item.changes) ? (item.changes as Array<{ path?: string; kind?: string }>) : [];
              const paths = changes.map((c) => `${c.kind ? `[${c.kind}] ` : ''}${c.path || ''}`).filter(Boolean);
              title = `修改文件 (${changes.length || 1})`;
              detail = paths.slice(0, 3).join(', ') || '更新工作区文件';
              inputPreview = paths.join('\n').slice(0, 900);
            } else if (item.type === 'web_search') {
              toolName = 'WebSearch';
              const q = String(item.query || '').trim();
              title = `联网搜索: ${q.slice(0, 80)}`;
              detail = q;
              inputPreview = q;
            } else if (
              item.type === 'view_image' ||
              item.type === 'image_view' ||
              item.type === 'local_image' ||
              toolName === 'view_image'
            ) {
              toolName = 'view_image';
              const imgPath = String(item.path || item.image_path || item.file_path || '').trim();
              title = `查看图片: ${imgPath || 'image'}`;
              detail = imgPath || undefined;
              inputPreview = imgPath || undefined;
            } else {
              // Generic Codex tool item (e.g. function_call / write_stdin / apply_patch / custom_tool_call)
              let parsedArgs: Record<string, unknown> = {};
              if (item.arguments && typeof item.arguments === 'object') {
                parsedArgs = item.arguments as Record<string, unknown>;
              } else if (typeof item.arguments === 'string') {
                try {
                  parsedArgs = JSON.parse(item.arguments) as Record<string, unknown>;
                } catch {
                  inputPreview = item.arguments.slice(0, 900);
                }
              } else if (item.input && typeof item.input === 'object') {
                parsedArgs = item.input as Record<string, unknown>;
              }
              detail =
                (typeof item.command === 'string' && item.command.slice(0, 180)) ||
                (typeof item.path === 'string' && item.path) ||
                (Object.keys(parsedArgs).length > 0 ? summarizeToolInput(toolName, parsedArgs) : undefined);
              inputPreview = inputPreview || formatToolInputPreview(parsedArgs);
              outputPreview = formatToolOutputPreview(item.output ?? item.result ?? item.aggregated_output);
              title = `调用工具: ${toolName}`;
            }

            const st: ChatStep = {
              id,
              kind,
              title,
              detail: detail || prev?.detail,
              toolName,
              inputPreview: inputPreview || prev?.inputPreview,
              outputPreview: outputPreview || prev?.outputPreview,
              durationMs: isDone ? Date.now() - startTs : undefined,
              status: isDone ? (isErr ? 'error' : 'done') : 'running',
              ts: startTs,
            };
            if (existingIdx !== undefined) steps[existingIdx] = st;
            else {
              toolStepMap.set(id, steps.length);
              steps.push(st);
            }
            emitThrottled();
          }
          return;
        }

        // ---- 4. Penguin JSON & Generic fallback ----
        if (typeof obj.sessionId === 'string' && obj.sessionId !== sessionId) {
          sessionId = obj.sessionId;
          opts.callbacks.onSessionId?.(sessionId);
          markInitDone(`已接入 ${opts.node.name} (penguin)`);
        }
        if (obj.type === 'tool_call' || obj.type === 'tool_use') {
          const tid = String(obj.id || obj.callId || `pg-${steps.length}`);
          const tname = String(obj.tool || obj.name || 'tool');
          const args = (obj.arguments || obj.input || {}) as Record<string, unknown>;
          const st: ChatStep = {
            id: tid,
            kind: tname.includes('dispatch') ? 'delegation' : 'tool',
            title: `调用工具: ${tname}`,
            detail: summarizeToolInput(tname, args),
            toolName: tname,
            inputPreview: formatToolInputPreview(args),
            status: 'running',
            ts: Date.now(),
          };
          toolStepMap.set(tid, steps.length);
          steps.push(st);
          emitThrottled();
          return;
        }
        if (obj.type === 'tool_result') {
          const tid = String(obj.id || obj.callId || '');
          const idx = toolStepMap.get(tid);
          if (idx !== undefined && steps[idx]) {
            steps[idx] = {
              ...steps[idx],
              status: obj.error || obj.isError ? 'error' : 'done',
              outputPreview: formatToolOutputPreview(obj.output ?? obj.result ?? obj.content),
              durationMs: Date.now() - steps[idx].ts,
            };
            emitThrottled();
          }
          return;
        }
        if (typeof obj.content === 'string' && obj.content.trim()) {
          appendVisibleText(obj.content, 'replace');
          emitThrottled();
        } else if (typeof obj.text === 'string' && obj.text.trim()) {
          appendVisibleText(obj.text, obj.status === 'completed' ? 'replace' : 'append');
          emitThrottled();
        }
        if (obj.status === 'completed' || obj.status === 'done') {
          markTurnComplete();
        }
      },
    });
    } finally {
      clearInterval(stallTimer);
      if (emitTimer) clearTimeout(emitTimer);
    }

    if (graceTimer) clearTimeout(graceTimer);
    clearStallWarn();
    if (!content && rawFallbackLines.length > 0) {
      content = rawFallbackLines.join('\n').trim();
    }

    const durationMs = Date.now() - startedAt;
    const cleanedErr = cleanStderr(res.stderr);
    let err: string | null = terminalFailure;
    if (!err && !terminalReceived) {
      if (res.code === 130) {
        err = '已手动停止生成（若长时间无响应，请检查该服务器 Codex/Claude 的 API 代理与模型配置）';
      } else if (res.code !== 0) {
        err = `远端 Agent 退出码 ${res.code}${res.code === 137 ? ' (OOM 内存不足)' : ''}${cleanedErr ? `: ${cleanedErr.slice(0, 400)}` : ''}`;
      }
    }

    // For Codex, await the deduplicated single-request rollout JSONL fetch so context meter
    // never shows cumulative thread totals and never executes two parallel SSH reads.
    if (!err && opts.agent === 'codex' && !codexSawLastTokenCount && sessionId) {
      if (codexUsagePromise) {
        await codexUsagePromise;
      } else if (!codexUsageFetched) {
        await ensureCodexUsageFetched(sessionId);
      }
      const curUsage = usage as MessageUsage | null;
      if (!curUsage || curUsage.estimated) {
        const codexFallback = codexTurnCompletedRaw as {
          inputTokens: number;
          outputTokens: number;
          cachedTokens: number;
        } | null;
        if (codexFallback && codexFallback.inputTokens <= defaultCtxWindow) {
          const codexGenSec = Math.max(
            0.5,
            ((Date.now() - (codexFirstEventAt || startedAt)) - codexToolMs) / 1000,
          );
          applyReportedUsage({
            inputTokens: codexFallback.inputTokens,
            outputTokens: codexFallback.outputTokens,
            cachedTokens: codexFallback.cachedTokens,
            contextTokens: codexFallback.inputTokens,
            durationSecOverride: codexGenSec,
          });
        }
      }
      applyNonNativeCompact();
    }

    for (let i = 0; i < steps.length; i++) {
      if (steps[i].status === 'running') steps[i] = { ...steps[i], status: err ? 'error' : 'done' };
    }
    if (!err) emit(true);

    return { content, steps, usage, sessionId, durationMs, error: err, nativeCompacted: claudeNativeCompacted };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return {
      content,
      steps,
      usage,
      sessionId,
      durationMs: Date.now() - startedAt,
      error: terminalFailure || (terminalReceived ? null : msg),
    };
  } finally {
    if (graceTimer) clearTimeout(graceTimer);
    if (opts.signal) opts.signal.removeEventListener('abort', onParentAbort);
    if (runToken) opts.store.revokeRunToken(runToken);
    // Don't remove the PID file or yield the session to Retry before Stop finishes.
    if (stopping) await stopping;
    if (winNode) {
      if (opts.agent === 'agy' && !isIsolated) {
        void conn.exec(encodePowerShell(`try { & agy mcp remove ${psSingleQuote(mcpServerName)} *> $null } catch {}`), { timeoutMs: 5000 }).catch(() => {});
      }
      void conn
        .exec(
          encodePowerShell(`Remove-Item -LiteralPath (Join-Path $env:TEMP ${psSingleQuote(`agenthub-chat\\${runId}`)}) -Recurse -Force -ErrorAction SilentlyContinue`, false),
          { timeoutMs: 5000 },
        )
        .catch(() => {});
    } else {
      if (opts.agent === 'agy' && !isIsolated) {
        // Remove only THIS run's ephemeral MCP entry so concurrent agy runs keep working
        void conn
          .exec(`export PATH="$HOME/.local/bin:$PATH"; agy mcp remove ${shellQuote(mcpServerName)} >/dev/null 2>&1 || true`, {
            timeoutMs: 5000,
          })
          .catch(() => {});
      }
      void conn.exec(`rm -rf ${shellQuote(tmpDir)}`, { timeoutMs: 5000 }).catch(() => {});
    }
  }
}
