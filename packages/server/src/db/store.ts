import { DatabaseSync } from 'node:sqlite';
import { readFileSync, statSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { refreshNodeCapacity } from '../chat/node-scheduler.js';
import { chatTurnLabel, childStatus, mergeNativeChild, nativeChildId, summarizeNativeChildren } from '@agenthub/shared';
import type { StudySession } from '../learning/types.js';
import type {
  AgentConfigProfileView,
  AgentProfileExtra,
  AgentType,
  ChatAttachment,
  ChatHistoryPage,
  ChatMessageRecord,
  ChatStep,
  CodexChildSession,
  ConversationRecord,
  DelegationPage,
  DelegationRecord,
  DelegationSummary,
  MentionRef,
  MessageUsage,
  ModelOption,
  NativeChildSummary,
  NodeCapabilities,
  NodeRecord,
  NodeStatus,
  PermissionMode,
  RemoteSessionMessage,
  TaskGraphCondition,
  TaskGraphNode,
  TaskGraphNodeStatus,
  TaskGraphPlan,
  TaskGraphPlanStatus,
  WorkspaceNote,
  WorkspaceRecord,
} from '@agenthub/shared';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const nativeReportFilter = `role = 'assistant' AND agent = 'codex' AND instr(steps_json, '"codexChild"') > 0`;

type PreparedStmt = ReturnType<DatabaseSync['prepare']>;
type DelegationSessionKey = AgentType | `${AgentType}:child:${string}`;

function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

interface LiveNodeTelemetry {
  status: NodeStatus;
  memTotalMb: number | null;
  memAvailMb: number | null;
  loadAvg: string | null;
  hasTmux: boolean;
  lastError: string | null;
  lastSeenAt: number | null;
  persistedAt: number;
  persistedMemAvailMb: number | null;
  dirty: boolean;
}

export interface DbStats {
  pageSize: number;
  pageCount: number;
  freelistCount: number;
  dbBytes: number;
  walBytes: number;
}

export interface DbMaintenanceReport extends DbStats {
  idle: boolean;
  expiredLeases: number;
  prunedRequests: number;
  walCheckpointed: boolean;
  vacuumed: boolean;
}

export interface NodeSchedulingMetrics {
  nodeId: string;
  latencyEwmaMs: number | null;
  successCount: number;
  failureCount: number;
  consecutiveFailures: number;
  updatedAt: number;
}

export interface ReplayMessageLite {
  id: string;
  role: 'user' | 'assistant';
  agent: AgentType;
  status: 'streaming' | 'done' | 'error';
  content: string;
}

// Reserve roughly 2 GiB per CLI on larger machines. Retain the edge-device
// limit and avoid scaling on RAM alone when the CPU probe is unavailable.
export function recommendedConcurrency(mb: number | null, cores: number | null, lowMemory: boolean) {
  if (lowMemory || !mb || mb < 2048) return 1;
  return Math.min(32, cores || 4, Math.max(2, Math.round(mb / 2048)));
}

function rowToNode(row: Record<string, unknown>, live?: LiveNodeTelemetry): NodeRecord {
  const memTotalMb = live ? live.memTotalMb : row.mem_total_mb == null ? null : Number(row.mem_total_mb);
  const cpuCores = row.cpu_cores == null ? null : Number(row.cpu_cores);
  return {
    id: String(row.id),
    name: String(row.name),
    host: String(row.host),
    port: Number(row.port),
    username: String(row.username),
    privateKeyPath: String(row.private_key_path || ''),
    tags: parseJson<string[]>(row.tags_json, []),
    agents: parseJson<string[]>(row.agents_json, ['agy']),
    capabilities: parseJson<NodeCapabilities>(row.capabilities_json, {}),
    maxConcurrency: Number(row.max_concurrency),
    concurrencyAuto: Boolean(row.concurrency_auto),
    recommendedConcurrency: recommendedConcurrency(memTotalMb, cpuCores, Boolean(row.low_memory_mode)),
    cpuCores,
    minFreeMemMb: Number(row.min_free_mem_mb),
    lowMemoryMode: Boolean(row.low_memory_mode),
    isolated: Boolean(row.isolated),
    worktreeRoot: String(row.worktree_root || '~/agenthub'),
    status: live ? live.status : (String(row.status) as NodeStatus),
    memTotalMb,
    memAvailMb: live ? live.memAvailMb : row.mem_avail_mb == null ? null : Number(row.mem_avail_mb),
    loadAvg: live ? live.loadAvg : row.load_avg == null ? null : String(row.load_avg),
    hasTmux: live ? live.hasTmux : Boolean(row.has_tmux),
    lastError: live ? live.lastError : row.last_error == null ? null : String(row.last_error),
    lastSeenAt: live ? live.lastSeenAt : row.last_seen_at == null ? null : Number(row.last_seen_at),
    createdAt: Number(row.created_at),
  };
}

function rowToWorkspace(row: Record<string, unknown>): WorkspaceRecord {
  return {
    id: String(row.id),
    name: String(row.name),
    nodeId: String(row.node_id),
    path: String(row.path),
    defaultAgent: String(row.default_agent || 'agy') as AgentType,
    learning: Boolean(row.learning),
    createdAt: Number(row.created_at),
  };
}

// Older sidebar moves only changed workspace_id. Resolve a default cwd on read
// without rewriting history or applying a path from a different device.
const conversationSelect = `SELECT c.*, w.path AS workspace_path FROM conversations c
  LEFT JOIN workspaces w ON w.id = c.workspace_id AND w.node_id = c.node_id`;

function rowToConv(row: Record<string, unknown>): ConversationRecord {
  const cwd = String(row.cwd || '').trim();
  return {
    id: String(row.id),
    title: String(row.title),
    workspaceId: row.workspace_id == null ? null : String(row.workspace_id),
    nodeId: String(row.node_id),
    agent: String(row.agent) as AgentType,
    model: String(row.model || ''),
    cwd: !cwd || cwd === '~' ? String(row.workspace_path || '~') : cwd,
    permissionMode: (row.permission_mode === 'ask' ? 'ask' : 'auto') as PermissionMode,
    pinned: Boolean(row.pinned),
    reasoningEffort: String(row.reasoning_effort || ''),
    remoteSessionId: row.remote_session_id == null ? null : String(row.remote_session_id),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

function rowToMsg(row: Record<string, unknown>): ChatMessageRecord {
  return {
    id: String(row.id),
    conversationId: String(row.conversation_id),
    role: String(row.role) as 'user' | 'assistant',
    content: String(row.content || ''),
    attachments: parseJson<ChatAttachment[]>(row.attachments_json, []),
    mentions: parseJson<MentionRef[]>(row.mentions_json, []),
    steps: parseJson<ChatStep[]>(row.steps_json, []),
    usage: parseJson<MessageUsage | null>(row.usage_json, null),
    status: String(row.status) as 'streaming' | 'done' | 'error',
    nodeId: String(row.node_id),
    agent: String(row.agent) as AgentType,
    model: String(row.model || ''),
    error: row.error == null ? null : String(row.error),
    durationMs: row.duration_ms == null ? null : Number(row.duration_ms),
    createdAt: Number(row.created_at),
  };
}

function rowToDelegation(row: Record<string, unknown>): DelegationRecord {
  return {
    id: String(row.id),
    childId: row.child_id == null ? null : String(row.child_id),
    model: String(row.model || ''),
    reasoningEffort: String(row.reasoning_effort || ''),
    conversationId: String(row.conversation_id),
    parentMessageId: String(row.parent_message_id),
    fromNodeId: String(row.from_node_id),
    fromAgent: String(row.from_agent) as AgentType,
    toNodeId: String(row.to_node_id),
    toAgent: String(row.to_agent) as AgentType,
    prompt: String(row.prompt),
    cwd: String(row.cwd || '~'),
    status: String(row.status) as 'running' | 'done' | 'error',
    steps: parseJson<ChatStep[]>(row.steps_json, []),
    resultText: String(row.result_text || ''),
    error: row.error == null ? null : String(row.error),
    startedAt: Number(row.started_at),
    finishedAt: row.finished_at == null ? null : Number(row.finished_at),
    durationMs: row.duration_ms == null ? null : Number(row.duration_ms),
  };
}

function rowToTaskGraphNode(row: Record<string, unknown>): TaskGraphNode {
  return {
    id: String(row.id),
    planId: String(row.plan_id),
    title: String(row.title),
    prompt: String(row.prompt),
    targetNodeId: String(row.target_node_id),
    targetAgent: String(row.target_agent) as AgentType,
    cwd: String(row.cwd || '~'),
    model: String(row.model || ''),
    dependsOn: parseJson<string[]>(row.depends_on_json, []),
    condition: parseJson<TaskGraphCondition | null>(row.condition_json, null),
    status: String(row.status || 'pending') as TaskGraphNodeStatus,
    delegationId: row.delegation_id == null ? null : String(row.delegation_id),
    resultText: String(row.result_text || ''),
    error: row.error == null ? null : String(row.error),
    startedAt: row.started_at == null ? null : Number(row.started_at),
    finishedAt: row.finished_at == null ? null : Number(row.finished_at),
  };
}

function rowToTaskGraphPlan(row: Record<string, unknown>, nodes: TaskGraphNode[]): TaskGraphPlan {
  return {
    id: String(row.id),
    conversationId: String(row.conversation_id),
    parentMessageId: String(row.parent_message_id || ''),
    title: String(row.title),
    status: String(row.status || 'draft') as TaskGraphPlanStatus,
    resultText: String(row.result_text || ''),
    error: row.error == null ? null : String(row.error),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    nodes,
  };
}

export interface RunTokenContext {
  token: string;
  conversationId: string;
  messageId: string;
  nodeId: string;
  agent: AgentType;
  depth: number;
}

export class HubStore {
  private readonly db: DatabaseSync;
  private readonly dbPath: string;
  private readonly isMemoryDb: boolean;
  private readonly stmts = new Map<string, PreparedStmt>();
  // One page layout per chat, bounded across all chats by both rows and count.
  private readonly historyDirectories = new Map<string, {
    size: number; cursor: string; rows: number; pages: ChatHistoryPage[];
  }>();
  private readonly runTokens = new Map<string, RunTokenContext>();
  private readonly liveNodeTelemetry = new Map<string, LiveNodeTelemetry>();
  private readonly liveStreamingMessages = new Map<
    string,
    { record: ChatMessageRecord; persistedAt: number; dirty: boolean }
  >();
  private readonly liveRunningDelegations = new Map<
    string,
    { record: DelegationRecord; persistedAt: number; dirty: boolean }
  >();

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    this.isMemoryDb = !dbPath || dbPath === ':memory:' || dbPath.startsWith('file::memory:');
    this.db = new DatabaseSync(dbPath);
    const schema = readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
    this.db.exec(schema);
    // Safe idempotent column migrations for existing databases
    for (const ddl of [
      "ALTER TABLE conversations ADD COLUMN model TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE chat_messages ADD COLUMN model TEXT NOT NULL DEFAULT ''",
      'ALTER TABLE conversations ADD COLUMN workspace_id TEXT',
      "ALTER TABLE chat_messages ADD COLUMN attachments_json TEXT NOT NULL DEFAULT '[]'",
      "ALTER TABLE conversations ADD COLUMN permission_mode TEXT NOT NULL DEFAULT 'auto'",
      'ALTER TABLE chat_messages ADD COLUMN usage_json TEXT',
      'ALTER TABLE conversations ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0',
      "ALTER TABLE conversations ADD COLUMN reasoning_effort TEXT NOT NULL DEFAULT ''",
      'ALTER TABLE nodes ADD COLUMN max_concurrency INTEGER NOT NULL DEFAULT 1',
      "ALTER TABLE nodes ADD COLUMN capabilities_json TEXT NOT NULL DEFAULT '{}'",
      'ALTER TABLE nodes ADD COLUMN mem_total_mb INTEGER',
      'ALTER TABLE nodes ADD COLUMN cpu_cores INTEGER',
      'ALTER TABLE delegations ADD COLUMN request_id TEXT',
      'ALTER TABLE delegations ADD COLUMN request_hash TEXT',
      'ALTER TABLE delegations ADD COLUMN child_id TEXT',
      "ALTER TABLE delegations ADD COLUMN model TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE delegations ADD COLUMN reasoning_effort TEXT NOT NULL DEFAULT ''",
      'ALTER TABLE nodes ADD COLUMN isolated INTEGER NOT NULL DEFAULT 0',
      'ALTER TABLE workspaces ADD COLUMN learning INTEGER NOT NULL DEFAULT 0',
      'ALTER TABLE message_requests ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0',
    ]) {
      try {
        this.db.exec(ddl);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!/duplicate column/i.test(msg)) throw err;
      }
    }
    // Legacy rows had no override flag. Only recognize the old quick-connect
    // default when RAM was probed. Preserve every other saved limit.
    if (!this.db.prepare("SELECT 1 FROM pragma_table_info('nodes') WHERE name='concurrency_auto'").get()) {
      this.runInTx(() => {
        this.db.exec(`ALTER TABLE nodes ADD COLUMN concurrency_auto INTEGER NOT NULL DEFAULT 1;
          UPDATE nodes SET concurrency_auto = CASE WHEN mem_total_mb > 0 AND
            max_concurrency = CASE WHEN mem_total_mb < 2048 THEN 1 WHEN mem_total_mb >= 16384 THEN 4 ELSE 2 END
            THEN 1 ELSE 0 END;`);
      });
    }
    // Backfill legacy message_requests rows so maintenance can prune them after the retention window
    this.db.prepare('UPDATE message_requests SET created_at = ? WHERE created_at = 0').run(Date.now());
    this.ensureIndexes();
    this.ensureUploadReferences();

    // Drop obsolete v0.1 tables strictly when completely empty (child tables before parent FK targets)
    for (const legacyTable of [
      'merge_queue',
      'channel_messages',
      'agent_directives',
      'tickets',
      'projects',
      'channels',
      'memories',
    ]) {
      try {
        const row = this.db.prepare(`SELECT COUNT(*) AS cnt FROM ${legacyTable}`).get() as { cnt?: number } | undefined;
        if (row && Number(row.cnt) === 0) {
          this.db.exec(`DROP TABLE IF EXISTS ${legacyTable}`);
        }
      } catch {
        // Table already absent or blocked by non-empty FK child
      }
    }
    // Recover any orphaned streaming/running rows left over from a server restart
    this.db.exec(
      "UPDATE chat_messages SET status = 'error', error = COALESCE(error, '服务已重启，上一次运行已中断') WHERE status = 'streaming'",
    );
    this.db.exec(
      "UPDATE delegations SET status = 'error', error = COALESCE(error, '服务已重启，任务已中断'), finished_at = COALESCE(finished_at, started_at) WHERE status = 'running'",
    );
    this.optimizePlanner(true);
  }

  private ensureIndexes() {
    // Create indexes that depend on migrated columns, then drop superseded legacy indexes
    for (const ddl of [
      'CREATE INDEX IF NOT EXISTS idx_conversations_pinned_updated ON conversations(pinned DESC, updated_at DESC)',
      'CREATE INDEX IF NOT EXISTS idx_conversations_remote_sid_updated ON conversations(node_id, agent, remote_session_id, updated_at DESC) WHERE remote_session_id IS NOT NULL',
      'CREATE INDEX IF NOT EXISTS idx_conversations_workspace ON conversations(workspace_id) WHERE workspace_id IS NOT NULL',
      "CREATE INDEX IF NOT EXISTS idx_messages_has_attachments ON chat_messages(conversation_id) WHERE attachments_json <> '[]' AND attachments_json <> ''",
      `CREATE INDEX IF NOT EXISTS idx_messages_native_children ON chat_messages(conversation_id, created_at) WHERE ${nativeReportFilter}`,
      'CREATE INDEX IF NOT EXISTS idx_message_requests_created ON message_requests(created_at)',
      'CREATE UNIQUE INDEX IF NOT EXISTS idx_delegations_request ON delegations(conversation_id, request_id) WHERE request_id IS NOT NULL',
      'CREATE INDEX IF NOT EXISTS idx_delegations_child ON delegations(conversation_id, child_id, started_at) WHERE child_id IS NOT NULL',
      'DROP INDEX IF EXISTS idx_messages_status',
      'DROP INDEX IF EXISTS idx_delegations_conv_status',
      'DROP INDEX IF EXISTS idx_conversations_updated',
      'DROP INDEX IF EXISTS idx_conversations_remote_sid',
    ]) {
      this.db.exec(ddl);
    }
  }

  private ensureUploadReferences() {
    // Both triggers and the backfill commit together. A restart after an
    // interrupted upgrade will retry before any cleanup can run.
    if (this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'trigger' AND name = 'message_uploads_insert'").get()) return;
    const indexRows = `
      INSERT OR IGNORE INTO message_uploads (message_id, url)
      SELECT m.id, json_extract(a.value, '$.url')
      FROM chat_messages m, json_each(CASE WHEN json_valid(m.attachments_json) THEN m.attachments_json ELSE '[]' END) a
      WHERE m.attachments_json <> '[]' AND m.attachments_json <> ''
        AND a.type = 'object' AND json_extract(a.value, '$.url') GLOB '/api/uploads/*'`;
    this.runInTx(() => {
      this.db.exec(`
        CREATE TRIGGER IF NOT EXISTS message_uploads_insert AFTER INSERT ON chat_messages
        WHEN NEW.attachments_json <> '[]' AND NEW.attachments_json <> ''
        BEGIN
          ${indexRows} AND m.id = NEW.id;
        END;
        CREATE TRIGGER IF NOT EXISTS message_uploads_update AFTER UPDATE OF attachments_json ON chat_messages
        WHEN OLD.attachments_json IS NOT NEW.attachments_json
        BEGIN
          DELETE FROM message_uploads WHERE message_id = OLD.id;
          ${indexRows} AND m.id = NEW.id;
        END;
        ${indexRows};
      `);
    });
  }

  private stmt(sql: string): PreparedStmt {
    let cached = this.stmts.get(sql);
    if (!cached) {
      cached = this.db.prepare(sql);
      if (this.stmts.size > 256) this.stmts.clear();
      this.stmts.set(sql, cached);
    }
    return cached;
  }

  private optimizePlanner(initial = false) {
    try {
      this.db.exec(initial ? 'PRAGMA optimize(0x10002)' : 'PRAGMA optimize');
    } catch {
      try {
        this.db.exec('PRAGMA optimize');
      } catch {}
    }
  }

  private flushLiveNodeTelemetry() {
    const dirtyEntries: Array<[string, LiveNodeTelemetry]> = [];
    for (const [id, entry] of this.liveNodeTelemetry) {
      if (entry.dirty) dirtyEntries.push([id, entry]);
    }
    if (dirtyEntries.length === 0) return;
    const upd = this.stmt(
      `UPDATE nodes SET
        status = ?,
        mem_total_mb = COALESCE(?, mem_total_mb),
        mem_avail_mb = COALESCE(?, mem_avail_mb),
        load_avg = COALESCE(?, load_avg),
        has_tmux = ?,
        last_error = ?,
        last_seen_at = COALESCE(?, last_seen_at)
       WHERE id = ?`,
    );
    const now = Date.now();
    this.runInTx(() => {
      for (const [id, entry] of dirtyEntries) {
        upd.run(
          entry.status,
          entry.memTotalMb,
          entry.memAvailMb,
          entry.loadAvg,
          entry.hasTmux ? 1 : 0,
          entry.lastError,
          entry.lastSeenAt,
          id,
        );
        entry.dirty = false;
        entry.persistedAt = now;
        entry.persistedMemAvailMb = entry.memAvailMb;
      }
    });
  }

  private flushLiveStreamingState(conversationId?: string) {
    for (const [id, entry] of this.liveStreamingMessages) {
      if (conversationId && entry.record.conversationId !== conversationId) continue;
      if (!entry.dirty) continue;
      this.execMessagePatch(id, {
        content: entry.record.content,
        steps: entry.record.steps,
        usage: entry.record.usage,
        status: entry.record.status,
        error: entry.record.error,
        durationMs: entry.record.durationMs,
      });
      entry.dirty = false;
      entry.persistedAt = Date.now();
    }
    for (const [id, entry] of this.liveRunningDelegations) {
      if (conversationId && entry.record.conversationId !== conversationId) continue;
      if (!entry.dirty) continue;
      this.execDelegationPatch(id, {
        status: entry.record.status,
        steps: entry.record.steps,
        resultText: entry.record.resultText,
        error: entry.record.error,
        finishedAt: entry.record.finishedAt,
        durationMs: entry.record.durationMs,
      });
      entry.dirty = false;
      entry.persistedAt = Date.now();
    }
  }

  private clearLiveStreamingForConversation(conversationId: string) {
    for (const [id, entry] of this.liveStreamingMessages) {
      if (entry.record.conversationId === conversationId) this.liveStreamingMessages.delete(id);
    }
    for (const [id, entry] of this.liveRunningDelegations) {
      if (entry.record.conversationId === conversationId) this.liveRunningDelegations.delete(id);
    }
  }

  private hydrateMsgRow(row: Record<string, unknown>): ChatMessageRecord {
    const live = this.liveStreamingMessages.get(String(row.id));
    return live ? live.record : rowToMsg(row);
  }

  private hydrateDelegationRow(row: Record<string, unknown>): DelegationRecord {
    const live = this.liveRunningDelegations.get(String(row.id));
    return live ? live.record : rowToDelegation(row);
  }

  exportSnapshotTo(destPath: string) {
    this.flushLiveNodeTelemetry();
    this.flushLiveStreamingState();
    const escaped = destPath.replace(/'/g, "''");
    this.db.exec(`VACUUM INTO '${escaped}'`);
  }

  getDbStats(): DbStats {
    const pageSize = Number(
      (this.db.prepare('PRAGMA page_size').get() as { page_size?: number } | undefined)?.page_size || 4096,
    );
    const pageCount = Number(
      (this.db.prepare('PRAGMA page_count').get() as { page_count?: number } | undefined)?.page_count || 0,
    );
    const freelistCount = Number(
      (this.db.prepare('PRAGMA freelist_count').get() as { freelist_count?: number } | undefined)?.freelist_count || 0,
    );
    let dbBytes = pageSize * pageCount;
    let walBytes = 0;
    if (!this.isMemoryDb) {
      try {
        dbBytes = statSync(this.dbPath).size;
      } catch {}
      try {
        walBytes = statSync(`${this.dbPath}-wal`).size;
      } catch {
        walBytes = 0;
      }
    }
    return { pageSize, pageCount, freelistCount, dbBytes, walBytes };
  }

  hasAnyActiveRuns(): boolean {
    const streaming = this.stmt("SELECT 1 FROM chat_messages WHERE status = 'streaming' LIMIT 1").get();
    if (streaming) return true;
    const running = this.stmt("SELECT 1 FROM delegations WHERE status = 'running' LIMIT 1").get();
    return Boolean(running);
  }

  pruneMessageRequests(cutoffMs: number): number {
    const res = this.stmt('DELETE FROM message_requests WHERE created_at > 0 AND created_at <= ?').run(cutoffMs);
    return Number(res.changes || 0);
  }

  runMaintenance(opts?: {
    now?: number;
    pruneRequestMaxAgeMs?: number;
    vacuumMinFreePages?: number;
    forceVacuum?: boolean;
  }): DbMaintenanceReport {
    const now = opts?.now ?? Date.now();
    const requestMaxAgeMs = opts?.pruneRequestMaxAgeMs ?? 7 * 86_400_000;
    const minFreePages = opts?.vacuumMinFreePages ?? 256;

    this.flushLiveNodeTelemetry();
    const expiredLeases = this.expireUploadLeases(now);
    const prunedRequests = this.pruneMessageRequests(now - requestMaxAgeMs);
    this.optimizePlanner(false);

    const idle = !this.hasAnyActiveRuns();
    let walCheckpointed = false;
    let vacuumed = false;

    if (!this.isMemoryDb) {
      try {
        this.db.exec(idle ? 'PRAGMA wal_checkpoint(TRUNCATE)' : 'PRAGMA wal_checkpoint(PASSIVE)');
        walCheckpointed = true;
      } catch {}

      if (idle) {
        const before = this.getDbStats();
        const freeRatio = before.pageCount > 0 ? before.freelistCount / before.pageCount : 0;
        if (opts?.forceVacuum || (before.freelistCount >= minFreePages && freeRatio >= 0.2)) {
          try {
            this.db.exec('VACUUM');
            this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
            vacuumed = true;
          } catch {}
        }
      }
    }

    const stats = this.getDbStats();
    return {
      ...stats,
      idle,
      expiredLeases,
      prunedRequests,
      walCheckpointed,
      vacuumed,
    };
  }

  close() {
    this.historyDirectories.clear();
    try {
      this.flushLiveNodeTelemetry();
      this.flushLiveStreamingState();
    } catch {}
    this.stmts.clear();
    this.optimizePlanner(false);
    if (!this.isMemoryDb) {
      try {
        this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      } catch {}
    }
    this.db.close();
  }

  // ---------- Ephemeral Run Tokens ----------
  issueRunToken(ctx: Omit<RunTokenContext, 'token'>): string {
    const token = randomBytes(24).toString('hex');
    this.runTokens.set(token, { ...ctx, token });
    return token;
  }

  resolveRunToken(token: string): RunTokenContext | null {
    return this.runTokens.get(token) || null;
  }

  revokeRunToken(token: string) {
    this.runTokens.delete(token);
  }

  // ---------- Nodes ----------
  listNodes(): NodeRecord[] {
    const rows = this.stmt('SELECT * FROM nodes ORDER BY created_at ASC').all() as Record<string, unknown>[];
    return rows.map((r) => rowToNode(r, this.liveNodeTelemetry.get(String(r.id))));
  }

  getNode(id: string): NodeRecord | null {
    const row = this.stmt('SELECT * FROM nodes WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return row ? rowToNode(row, this.liveNodeTelemetry.get(id)) : null;
  }

  upsertNode(input: {
    id: string;
    name: string;
    host: string;
    port?: number;
    username: string;
    privateKeyPath?: string;
    tags?: string[];
    agents?: string[];
    capabilities?: NodeCapabilities;
    maxConcurrency?: number;
    minFreeMemMb?: number;
    lowMemoryMode?: boolean;
    isolated?: boolean;
    worktreeRoot?: string;
  }): NodeRecord {
    const now = Date.now();
    const existing = this.getNode(input.id);
    const auto = input.maxConcurrency === undefined && (existing?.concurrencyAuto ?? true);
    const lowMemory = input.lowMemoryMode ?? existing?.lowMemoryMode ?? false;
    const limit = auto
      ? recommendedConcurrency(existing?.memTotalMb ?? null, existing?.cpuCores ?? null, lowMemory)
      : input.maxConcurrency ?? existing!.maxConcurrency;
    if (existing) {
      this.stmt(
        `UPDATE nodes SET
          name = ?, host = ?, port = ?, username = ?, private_key_path = ?,
          tags_json = ?, agents_json = ?, capabilities_json = ?, max_concurrency = ?, concurrency_auto = ?, min_free_mem_mb = ?,
          low_memory_mode = ?, isolated = ?, worktree_root = ?
         WHERE id = ?`,
      ).run(
        input.name,
        input.host,
        input.port ?? existing.port,
        input.username,
        input.privateKeyPath ?? existing.privateKeyPath,
        JSON.stringify(input.tags ?? existing.tags),
        JSON.stringify(input.agents ?? existing.agents),
        JSON.stringify(input.capabilities ?? existing.capabilities ?? {}),
        limit, auto ? 1 : 0,
        input.minFreeMemMb ?? existing.minFreeMemMb,
        (input.lowMemoryMode ?? existing.lowMemoryMode) ? 1 : 0,
        (input.isolated ?? existing.isolated) ? 1 : 0,
        input.worktreeRoot ?? existing.worktreeRoot,
        input.id,
      );
    } else {
      this.stmt(
        `INSERT INTO nodes (
          id, name, host, port, username, private_key_path, tags_json, agents_json,
          max_concurrency, concurrency_auto, min_free_mem_mb, low_memory_mode, isolated, worktree_root, capabilities_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        input.id,
        input.name,
        input.host,
        input.port ?? 22,
        input.username,
        input.privateKeyPath ?? '',
        JSON.stringify(input.tags ?? []),
        JSON.stringify(input.agents ?? ['agy']),
        limit, auto ? 1 : 0,
        input.minFreeMemMb ?? 180,
        input.lowMemoryMode ? 1 : 0,
        input.isolated ? 1 : 0,
        input.worktreeRoot ?? '~/agenthub',
        JSON.stringify(input.capabilities ?? {}),
        now,
      );
    }
    if (existing && limit !== existing.maxConcurrency) refreshNodeCapacity(this, input.id);
    return this.getNode(input.id)!;
  }

  patchNode(
    id: string,
    patch: Partial<{ name: string; tags: string[]; agents: string[]; capabilities: NodeCapabilities; maxConcurrency: number | null; lowMemoryMode: boolean; isolated: boolean }>,
  ): NodeRecord | null {
    const existing = this.getNode(id);
    if (!existing) return null;
    const auto = patch.maxConcurrency === undefined ? existing.concurrencyAuto : patch.maxConcurrency === null;
    const lowMemory = patch.lowMemoryMode ?? existing.lowMemoryMode;
    const limit = auto
      ? recommendedConcurrency(existing.memTotalMb, existing.cpuCores, lowMemory)
      : patch.maxConcurrency ?? existing.maxConcurrency;
    this.stmt(
      `UPDATE nodes SET name = ?, tags_json = ?, agents_json = ?, capabilities_json = ?, max_concurrency = ?, concurrency_auto = ?, low_memory_mode = ?, isolated = ? WHERE id = ?`,
    ).run(
      patch.name ?? existing.name,
      JSON.stringify(patch.tags ?? existing.tags),
      JSON.stringify(patch.agents ?? existing.agents),
      JSON.stringify(patch.capabilities ?? existing.capabilities ?? {}),
      limit, auto ? 1 : 0,
      lowMemory ? 1 : 0,
      (patch.isolated ?? existing.isolated) ? 1 : 0,
      id,
    );
    if (limit !== existing.maxConcurrency) refreshNodeCapacity(this, id);
    return this.getNode(id);
  }

  deleteNode(id: string) {
    this.liveNodeTelemetry.delete(id);
    this.stmt('DELETE FROM nodes WHERE id = ?').run(id);
  }

  updateNodeProbe(
    id: string,
    probe: {
      status: NodeStatus;
      cpuCores?: number;
      memTotalMb?: number | null;
      memAvailMb?: number | null;
      loadAvg?: string | null;
      hasTmux?: boolean;
      lastError?: string | null;
    },
    opts?: { persistThrottleMs?: number },
  ): NodeRecord | null {
    const existing = this.getNode(id);
    if (!existing) return null;
    const now = Date.now();
    const prevLive = this.liveNodeTelemetry.get(id);

    const nextMemTotal = probe.memTotalMb ?? existing.memTotalMb;
    const cpuCores = probe.cpuCores && Number.isSafeInteger(probe.cpuCores) && probe.cpuCores > 0
      ? probe.cpuCores : existing.cpuCores;
    const recommended = recommendedConcurrency(nextMemTotal, cpuCores, existing.lowMemoryMode);
    const limit = existing.concurrencyAuto ? recommended : existing.maxConcurrency;
    const nextMemAvail = probe.memAvailMb ?? existing.memAvailMb;
    const nextLoad = probe.loadAvg ?? existing.loadAvg;
    const nextHasTmux = probe.hasTmux === undefined ? existing.hasTmux : probe.hasTmux;
    const nextLastError = probe.lastError ?? null;
    const nextLastSeenAt = probe.status === 'online' ? now : existing.lastSeenAt;

    const throttleMs = opts?.persistThrottleMs ?? 0;
    const lastPersistedAt = prevLive?.persistedAt ?? 0;
    const lastPersistedAvail = prevLive?.persistedMemAvailMb ?? existing.memAvailMb;
    const memDelta =
      nextMemAvail != null && lastPersistedAvail != null ? Math.abs(nextMemAvail - lastPersistedAvail) : Infinity;
    const memThreshold = existing.lowMemoryMode ? 32 : 64;

    const mustPersist =
      throttleMs <= 0 ||
      !prevLive ||
      existing.status !== probe.status ||
      existing.lastError !== nextLastError ||
      existing.hasTmux !== nextHasTmux ||
      cpuCores !== existing.cpuCores ||
      limit !== existing.maxConcurrency ||
      existing.memTotalMb !== nextMemTotal ||
      memDelta >= memThreshold ||
      now - lastPersistedAt >= throttleMs;

    if (mustPersist) {
      this.stmt(
        `UPDATE nodes SET
          status = ?, cpu_cores = ?, max_concurrency = ?,
          mem_total_mb = COALESCE(?, mem_total_mb),
          mem_avail_mb = COALESCE(?, mem_avail_mb),
          load_avg = COALESCE(?, load_avg),
          has_tmux = COALESCE(?, has_tmux),
          last_error = ?,
          last_seen_at = CASE WHEN ? = 'online' THEN ? ELSE last_seen_at END
         WHERE id = ?`,
      ).run(
        probe.status, cpuCores, limit,
        probe.memTotalMb ?? null,
        probe.memAvailMb ?? null,
        probe.loadAvg ?? null,
        probe.hasTmux === undefined ? null : probe.hasTmux ? 1 : 0,
        nextLastError,
        probe.status,
        now,
        id,
      );
    }

    const live: LiveNodeTelemetry = {
      status: probe.status,
      memTotalMb: nextMemTotal,
      memAvailMb: nextMemAvail,
      loadAvg: nextLoad,
      hasTmux: nextHasTmux,
      lastError: nextLastError,
      lastSeenAt: nextLastSeenAt,
      persistedAt: mustPersist ? now : lastPersistedAt,
      persistedMemAvailMb: mustPersist ? nextMemAvail : lastPersistedAvail,
      dirty: !mustPersist,
    };
    this.liveNodeTelemetry.set(id, live);
    if (limit !== existing.maxConcurrency) refreshNodeCapacity(this, id);

    return {
      ...existing,
      cpuCores,
      maxConcurrency: limit,
      recommendedConcurrency: recommended,
      status: live.status,
      memTotalMb: live.memTotalMb,
      memAvailMb: live.memAvailMb,
      loadAvg: live.loadAvg,
      hasTmux: live.hasTmux,
      lastError: live.lastError,
      lastSeenAt: live.lastSeenAt,
    };
  }

  // ---------- Workspaces (Per-Server Directories) ----------
  listWorkspaces(): WorkspaceRecord[] {
    const rows = this.stmt('SELECT * FROM workspaces ORDER BY created_at ASC').all() as Record<string, unknown>[];
    return rows.map(rowToWorkspace);
  }

  getWorkspace(id: string): WorkspaceRecord | null {
    const row = this.stmt('SELECT * FROM workspaces WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return row ? rowToWorkspace(row) : null;
  }

  createWorkspace(input: { name: string; nodeId: string; path: string; defaultAgent?: AgentType }): WorkspaceRecord {
    const id = `ws-${randomBytes(4).toString('hex')}`;
    const now = Date.now();
    this.stmt('INSERT INTO workspaces (id, name, node_id, path, default_agent, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, input.name, input.nodeId, input.path, input.defaultAgent || 'agy', now);
    return this.getWorkspace(id)!;
  }

  setLearning(id: string, enabled: boolean) {
    this.stmt('UPDATE workspaces SET learning = ? WHERE id = ?').run(Number(enabled), id);
    return this.getWorkspace(id)!;
  }

  loadStudy(root: string): StudySession | undefined {
    const row = this.stmt('SELECT session_json FROM study_sessions WHERE root = ?').get(root);
    return row ? JSON.parse(String(row.session_json)) as StudySession : undefined;
  }

  saveStudy(root: string, session: StudySession) {
    this.stmt('INSERT INTO study_sessions VALUES (?, ?) ON CONFLICT(root) DO UPDATE SET session_json = excluded.session_json')
      .run(root, JSON.stringify(session));
  }

  listWorkspaceNotes(workspaceId: string): WorkspaceNote[] {
    return this.stmt(`SELECT id, title, content, version, updated_at AS updatedAt FROM workspace_notes
      WHERE workspace_id = ? ORDER BY updated_at DESC, rowid DESC`).all(workspaceId) as unknown as WorkspaceNote[];
  }

  saveWorkspaceNote(workspaceId: string, note: Omit<WorkspaceNote, 'updatedAt'>): WorkspaceNote | null {
    const { id, title, content, version } = note;
    const updatedAt = Date.now();
    const result = version === 0
      ? this.stmt(`INSERT INTO workspace_notes (workspace_id, id, title, content, version, updated_at)
          VALUES (?, ?, ?, ?, 1, ?) ON CONFLICT(workspace_id, id) DO NOTHING`)
        .run(workspaceId, id, title, content, updatedAt)
      : this.stmt(`UPDATE workspace_notes SET title = ?, content = ?, version = version + 1, updated_at = ?
          WHERE workspace_id = ? AND id = ? AND version = ?`)
        .run(title, content, updatedAt, workspaceId, id, version);
    if (result.changes) return { id, title, content, version: version + 1, updatedAt };

    // A lost response can cause the same write to arrive twice.
    const saved = this.stmt(`SELECT updated_at FROM workspace_notes
      WHERE workspace_id = ? AND id = ? AND version = ? AND title = ? AND content = ?`)
      .get(workspaceId, id, version + 1, title, content);
    return saved ? { id, title, content, version: version + 1, updatedAt: Number(saved.updated_at) } : null;
  }

  deleteWorkspaceNote(workspaceId: string, id: string, version: number): boolean {
    return Boolean(this.stmt('DELETE FROM workspace_notes WHERE workspace_id = ? AND id = ? AND version = ?')
      .run(workspaceId, id, version).changes);
  }

  deleteWorkspace(id: string, deleteNotes = false) {
    return this.runInTx(() => {
      if (!deleteNotes) {
        const count = Number(this.stmt('SELECT count(*) AS n FROM workspace_notes WHERE workspace_id = ?').get(id)!.n);
        if (count) return { remainingNotes: count };
      }
      this.stmt('UPDATE conversations SET workspace_id = NULL WHERE workspace_id = ?').run(id);
      this.stmt('DELETE FROM workspaces WHERE id = ?').run(id);
      return { remainingNotes: 0 };
    });
  }

  // ---------- Conversations ----------
  listConversations(): ConversationRecord[] {
    const rows = this.stmt(`${conversationSelect} ORDER BY c.pinned DESC, c.updated_at DESC`).all() as Record<string, unknown>[];
    return rows.map(rowToConv);
  }

  listConversationIdsByNode(nodeId: string): string[] {
    const rows = this.stmt('SELECT id FROM conversations WHERE node_id = ?').all(nodeId) as Array<{ id?: string }>;
    return rows.map((r) => String(r.id || '')).filter(Boolean);
  }

  hasStreamingMessage(id: string): boolean {
    return !!this.stmt("SELECT 1 FROM chat_messages WHERE conversation_id = ? AND status = 'streaming' LIMIT 1").get(id);
  }

  runningDelegationsOnNode(nodeId: string) {
    return this.stmt("SELECT id FROM delegations WHERE status = 'running' AND (to_node_id = ? OR from_node_id = ?)")
      .all(nodeId, nodeId)
      .map((row) => String(row.id));
  }

  countRunningDelegations(): number {
    const row = this.stmt("SELECT COUNT(*) AS cnt FROM delegations WHERE status = 'running'").get() as
      | { cnt?: number }
      | undefined;
    return Number(row?.cnt || 0);
  }

  hasRunningPeer(id: string): boolean {
    return !!this.stmt("SELECT 1 FROM delegations WHERE conversation_id = ? AND status = 'running' AND (child_id IS NOT NULL OR prompt NOT LIKE '[SSH] %') LIMIT 1").get(id);
  }

  listRunningConversationIds(): string[] {
    const rows = this.stmt("SELECT DISTINCT conversation_id FROM chat_messages WHERE status = 'streaming'")
      .all() as Array<{ conversation_id?: string }>;
    return rows.map((r) => String(r.conversation_id || '')).filter(Boolean);
  }

  getConversation(id: string): ConversationRecord | null {
    const row = this.stmt(`${conversationSelect} WHERE c.id = ?`).get(id) as Record<string, unknown> | undefined;
    return row ? rowToConv(row) : null;
  }

  createConversation(input: {
    title?: string;
    workspaceId?: string | null;
    nodeId: string;
    agent: AgentType;
    model?: string;
    cwd?: string;
    permissionMode?: PermissionMode;
    pinned?: boolean;
    reasoningEffort?: string;
  }): ConversationRecord {
    const id = `c-${randomBytes(5).toString('hex')}`;
    const now = Date.now();
    this.stmt(
      `INSERT INTO conversations (id, title, workspace_id, node_id, agent, model, cwd, permission_mode, pinned, reasoning_effort, remote_session_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
    ).run(
      id,
      input.title || '新对话',
      input.workspaceId ?? null,
      input.nodeId,
      input.agent,
      input.model || '',
      input.cwd || '~',
      input.permissionMode === 'ask' ? 'ask' : 'auto',
      input.pinned ? 1 : 0,
      (input.reasoningEffort || '').trim(),
      now,
      now,
    );
    return this.getConversation(id)!;
  }

  updateConversation(
    id: string,
    patch: Partial<{
      title: string;
      workspaceId: string | null;
      nodeId: string;
      agent: AgentType;
      model: string;
      cwd: string;
      permissionMode: PermissionMode;
      pinned: boolean;
      reasoningEffort: string;
      remoteSessionId: string | null;
    }>,
  ): ConversationRecord | null {
    const existing = this.getConversation(id);
    if (!existing) return null;
    const switchingNode = Boolean(patch.nodeId && patch.nodeId !== existing.nodeId);
    const switchingTarget =
      switchingNode || (patch.agent && patch.agent !== existing.agent);
    const nextAgent = patch.agent ?? existing.agent;
    const workspace = patch.workspaceId && patch.cwd === undefined ? this.getWorkspace(patch.workspaceId) : null;
    const workspaceCwd = workspace?.nodeId === (patch.nodeId ?? existing.nodeId) ? workspace.path : undefined;
    const nextCwd = patch.cwd ?? workspaceCwd ?? (switchingNode ? '~' : existing.cwd);
    // penguin locks workspace & model onto its session; reset remote_session_id when model or cwd changes
    const penguinReset =
      nextAgent === 'penguin' &&
      ((patch.model !== undefined && patch.model !== existing.model) ||
        nextCwd !== existing.cwd);
    const nextSessionId =
      patch.remoteSessionId !== undefined
        ? patch.remoteSessionId
        : switchingTarget || penguinReset
          ? null
          : existing.remoteSessionId;
    const nextModel =
      patch.model !== undefined ? patch.model : switchingTarget ? '' : existing.model;
    const nextWorkspaceId =
      patch.workspaceId !== undefined ? patch.workspaceId : switchingNode ? null : existing.workspaceId;

    const nextPermissionMode: PermissionMode =
      patch.permissionMode === 'ask' || patch.permissionMode === 'auto'
        ? patch.permissionMode
        : existing.permissionMode || 'auto';

    const nextPinned = patch.pinned !== undefined ? Boolean(patch.pinned) : Boolean(existing.pinned);
    let nextEffort =
      patch.reasoningEffort !== undefined ? patch.reasoningEffort.trim() : existing.reasoningEffort || '';
    if (patch.reasoningEffort === undefined && patch.agent && patch.agent !== existing.agent) {
      if (nextAgent === 'claude' && nextEffort === 'xhigh') nextEffort = 'max';
      else if (nextAgent === 'codex' && nextEffort === 'max') nextEffort = 'xhigh';
      else if (nextAgent !== 'claude' && nextAgent !== 'codex') nextEffort = '';
    }

    const patchKeys = Object.keys(patch).filter((k) => (patch as Record<string, unknown>)[k] !== undefined);
    const onlyPinToggle = patchKeys.length === 1 && patchKeys[0] === 'pinned';
    const nextUpdatedAt = onlyPinToggle ? existing.updatedAt : Date.now();

    this.stmt(
      `UPDATE conversations SET title = ?, workspace_id = ?, node_id = ?, agent = ?, model = ?, cwd = ?, permission_mode = ?, pinned = ?, reasoning_effort = ?, remote_session_id = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      patch.title ?? existing.title,
      nextWorkspaceId,
      patch.nodeId ?? existing.nodeId,
      patch.agent ?? existing.agent,
      nextModel,
      nextCwd,
      nextPermissionMode,
      nextPinned ? 1 : 0,
      nextEffort,
      nextSessionId,
      nextUpdatedAt,
      id,
    );
    return this.getConversation(id);
  }

  deleteConversation(id: string) {
    this.historyDirectories.delete(id);
    this.clearLiveStreamingForConversation(id);
    this.stmt('DELETE FROM conversations WHERE id = ?').run(id);
  }

  // ---------- Messages ----------
  listMessages(conversationId: string): ChatMessageRecord[] {
    const rows = this.stmt('SELECT * FROM chat_messages WHERE conversation_id = ? ORDER BY created_at ASC, rowid ASC')
      .all(conversationId) as Record<string, unknown>[];
    return rows.map((r) => this.hydrateMsgRow(r));
  }

  listMessagesPage(conversationId: string, limit = 120, beforeId?: string): {
    messages: ChatMessageRecord[];
    hasMore: boolean;
    nextBefore: string | null;
  } {
    const size = Math.max(1, Math.min(300, Math.floor(limit) || 120));
    const cursor = beforeId
      ? (this.stmt('SELECT rowid, created_at FROM chat_messages WHERE conversation_id = ? AND id = ?')
          .get(conversationId, beforeId) as { rowid?: number; created_at?: number } | undefined)
      : undefined;
    if (beforeId && !cursor) return { messages: [], hasMore: false, nextBefore: null };

    const rows = cursor
      ? (this.stmt(
          `SELECT * FROM chat_messages
           WHERE conversation_id = ?
             AND (created_at < ? OR (created_at = ? AND rowid < ?))
           ORDER BY created_at DESC, rowid DESC LIMIT ?`,
        ).all(conversationId, Number(cursor.created_at), Number(cursor.created_at), Number(cursor.rowid), size + 1) as Record<
          string,
          unknown
        >[])
      : (this.stmt(
          'SELECT * FROM chat_messages WHERE conversation_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?',
        ).all(conversationId, size + 1) as Record<string, unknown>[]);
    const hasMore = rows.length > size;
    const page = rows.slice(0, size).reverse().map((r) => this.hydrateMsgRow(r));
    return {
      messages: page,
      hasMore,
      nextBefore: hasMore ? page[0]?.id || null : null,
    };
  }

  // Only the initial, newest page needs this directory. Count assistant rows
  // for cursor boundaries without reading their content, tools or usage.
  listEarlierPages(conversationId: string, size: number, cursor: string): ChatHistoryPage[] {
    let before = cursor;
    const cached = this.historyDirectories.get(conversationId);
    this.historyDirectories.delete(conversationId);
    if (cached && cached.size === size && cached.cursor === cursor) {
      this.historyDirectories.set(conversationId, cached);
      return cached.pages;
    }
    const rows = this.stmt(
      `SELECT id, CASE WHEN role = 'user' THEN substr(content, 1, 256) END AS preview,
              CASE WHEN role = 'user' AND attachments_json <> '[]' THEN attachments_json END AS attachments
       FROM chat_messages WHERE conversation_id = ?
       ORDER BY created_at DESC, rowid DESC LIMIT -1 OFFSET ?`,
    ).iterate(conversationId, size);
    const pages: ChatHistoryPage[] = [];
    let count = 0;
    for (const row of rows) {
      const id = String(row.id);
      if (count++ % size === 0) pages.push({ before, firstId: id, turns: [] });
      const page = pages[pages.length - 1];
      page.firstId = id;
      before = id;
      if (row.preview == null) continue;
      const preview = String(row.preview);
      const file = row.attachments != null && !preview.slice(0, 256).trim()
        ? parseJson<ChatAttachment[]>(row.attachments, [])?.[0] : undefined;
      page.turns.push({ id, label: chatTurnLabel(preview, file) });
    }
    for (const page of pages) page.turns.reverse();
    pages.reverse();
    const maxRows = 12_000;
    if (count && count <= maxRows) {
      // Shared by subsequent responses. A caller must not mutate another request's index.
      for (const page of pages) {
        for (const turn of page.turns) Object.freeze(turn);
        Object.freeze(page.turns);
        Object.freeze(page);
      }
      Object.freeze(pages);
      let total = count;
      for (const entry of this.historyDirectories.values()) total += entry.rows;
      for (const [id, entry] of this.historyDirectories) {
        if (total <= maxRows && this.historyDirectories.size < 6) break;
        this.historyDirectories.delete(id);
        total -= entry.rows;
      }
      this.historyDirectories.set(conversationId, { size, cursor, rows: count, pages });
    }
    return pages;
  }

  // Lightweight projection for context replay (skips large steps_json/attachments_json/usage_json columns)
  listRecentMessagesForReplay(conversationId: string, excludeMessageId: string, limit = 60): ReplayMessageLite[] {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit) || 60));
    const rows = this.stmt(
      `SELECT id, role, agent, status, content
       FROM chat_messages
       WHERE conversation_id = ? AND id <> ? AND status <> 'streaming' AND trim(content) <> ''
       ORDER BY created_at DESC, rowid DESC LIMIT ?`,
    ).all(conversationId, excludeMessageId, safeLimit) as Array<{
      id?: string;
      role?: string;
      agent?: string;
      status?: string;
      content?: string;
    }>;
    return rows.reverse().map((r) => ({
      id: String(r.id || ''),
      role: (r.role === 'user' ? 'user' : 'assistant') as 'user' | 'assistant',
      agent: String(r.agent || 'agy') as AgentType,
      status: String(r.status || 'done') as 'streaming' | 'done' | 'error',
      content: String(r.content || ''),
    }));
  }

  getLatestMessageId(conversationId: string, preferredRole?: 'user' | 'assistant'): string | null {
    if (preferredRole) {
      const preferred = this.stmt(
        'SELECT id FROM chat_messages WHERE conversation_id = ? AND role = ? ORDER BY created_at DESC, rowid DESC LIMIT 1',
      ).get(conversationId, preferredRole) as { id?: string } | undefined;
      if (preferred?.id) return String(preferred.id);
    }
    const latest = this.stmt(
      'SELECT id FROM chat_messages WHERE conversation_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1',
    ).get(conversationId) as { id?: string } | undefined;
    return latest?.id ? String(latest.id) : null;
  }

  findPrecedingUserMessage(conversationId: string, messageId: string): ChatMessageRecord | null {
    const target = this.stmt('SELECT rowid, created_at FROM chat_messages WHERE conversation_id = ? AND id = ?')
      .get(conversationId, messageId) as { rowid?: number; created_at?: number } | undefined;
    if (!target) return null;
    const row = this.stmt(
      `SELECT * FROM chat_messages
       WHERE conversation_id = ? AND role = 'user'
         AND (created_at < ? OR (created_at = ? AND rowid <= ?))
       ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    ).get(conversationId, Number(target.created_at), Number(target.created_at), Number(target.rowid)) as
      | Record<string, unknown>
      | undefined;
    return row ? rowToMsg(row) : null;
  }

  listConversationUploadUrls(conversationId: string, fromMessageId?: string): Set<string> {
    // A rollback can detach only the target and its suffix. The final reference
    // check covers kept or re-created targets, including same-timestamp turns.
    const suffix = fromMessageId
      ? 'AND (m.created_at, m.rowid) >= (SELECT created_at, rowid FROM chat_messages WHERE id = ?)'
      : '';
    const rows = this.stmt(
      `SELECT u.url FROM chat_messages m JOIN message_uploads u ON u.message_id = m.id
       WHERE m.conversation_id = ? AND m.attachments_json <> '[]' AND m.attachments_json <> '' ${suffix}`,
    ).iterate(conversationId, ...(fromMessageId ? [fromMessageId] : []));
    const urls = new Set<string>();
    for (const row of rows) urls.add(String(row.url));
    return urls;
  }

  getMessage(id: string): ChatMessageRecord | null {
    const live = this.liveStreamingMessages.get(id);
    if (live) return live.record;
    const row = this.stmt('SELECT * FROM chat_messages WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return row ? rowToMsg(row) : null;
  }

  findMessageRequest(chatId: string, requestId: string) {
    const row = this.stmt('SELECT user_id, assistant_id FROM message_requests WHERE conversation_id = ? AND request_id = ?')
      .get(chatId, requestId);
    if (!row) return null;
    return { userMessage: this.getMessage(String(row.user_id))!, assistantMessage: this.getMessage(String(row.assistant_id))! };
  }

  rememberMessageRequest(chatId: string, requestId: string, userId: string, assistantId: string) {
    this.stmt(
      'INSERT INTO message_requests (conversation_id, request_id, user_id, assistant_id, created_at) VALUES (?, ?, ?, ?, ?)',
    ).run(chatId, requestId, userId, assistantId, Date.now());
  }

  hasPrimaryHandoff(delegationId: string): boolean {
    return !!this.stmt('SELECT 1 FROM delegation_handoffs WHERE delegation_id = ?').get(delegationId);
  }

  createMessage(input: {
    conversationId: string;
    role: 'user' | 'assistant';
    content: string;
    handoffDelegationIds?: string[];
    attachments?: ChatAttachment[];
    mentions?: MentionRef[];
    steps?: ChatStep[];
    status?: 'streaming' | 'done' | 'error';
    nodeId: string;
    agent: AgentType;
    model?: string;
  }): ChatMessageRecord {
    const id = `m-${randomBytes(5).toString('hex')}`;
    this.historyDirectories.delete(input.conversationId);
    const now = Date.now();
    const attachments = input.attachments || [];
    const mentions = input.mentions || [];
    const steps = input.steps || [];
    const status = input.status || 'done';
    const model = input.model || '';
    this.runInTx(() => {
      this.stmt(
        `INSERT INTO chat_messages (
          id, conversation_id, role, content, attachments_json, mentions_json, steps_json, status, node_id, agent, model, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        input.conversationId,
        input.role,
        input.content,
        JSON.stringify(attachments),
        JSON.stringify(mentions),
        JSON.stringify(steps),
        status,
        input.nodeId,
        input.agent,
        model,
        now,
      );
      // Commit the entire batch with its prompt before broadcasting or starting the primary.
      if (input.handoffDelegationIds?.length) {
        const record = this.stmt('INSERT INTO delegation_handoffs (delegation_id, user_message_id) VALUES (?, ?)');
        for (const delegationId of input.handoffDelegationIds) record.run(delegationId, id);
      }
      this.stmt('UPDATE conversations SET updated_at = ? WHERE id = ?').run(now, input.conversationId);
    });
    return {
      id,
      conversationId: input.conversationId,
      role: input.role,
      content: input.content,
      attachments,
      mentions,
      steps,
      usage: null,
      status,
      nodeId: input.nodeId,
      agent: input.agent,
      model,
      error: null,
      durationMs: null,
      createdAt: now,
    };
  }

  private execMessagePatch(
    id: string,
    patch: Partial<{
      content: string;
      steps: ChatStep[];
      usage: MessageUsage | null;
      status: 'streaming' | 'done' | 'error';
      error: string | null;
      durationMs: number | null;
    }>,
  ): number {
    // Leave omitted fields untouched in SQLite, especially large steps_json payloads.
    const fields: string[] = [];
    const values: Array<string | number | null> = [];
    const add = (column: string, value: string | number | null) => {
      fields.push(`${column} = ?`);
      values.push(value);
    };
    if (patch.content !== undefined) add('content', patch.content);
    if (patch.steps !== undefined) add('steps_json', JSON.stringify(patch.steps));
    if (patch.usage !== undefined) add('usage_json', patch.usage ? JSON.stringify(patch.usage) : null);
    if (patch.status !== undefined) add('status', patch.status);
    if (patch.error !== undefined) add('error', patch.error);
    if (patch.durationMs !== undefined) add('duration_ms', patch.durationMs);
    if (!fields.length) return -1;
    const sql = `UPDATE chat_messages SET ${fields.join(', ')} WHERE id = ?`;
    const res = this.stmt(sql).run(...values, id);
    return Number(res.changes || 0);
  }

  updateMessage(
    id: string,
    patch: Partial<{
      content: string;
      steps: ChatStep[];
      usage: MessageUsage | null;
      status: 'streaming' | 'done' | 'error';
      error: string | null;
      durationMs: number | null;
    }>,
  ): ChatMessageRecord | null {
    const live = this.liveStreamingMessages.get(id);
    if (live?.dirty) {
      this.execMessagePatch(id, {
        content: patch.content !== undefined ? patch.content : live.record.content,
        steps: patch.steps !== undefined ? patch.steps : live.record.steps,
        usage: patch.usage !== undefined ? patch.usage : live.record.usage,
        status: patch.status !== undefined ? patch.status : live.record.status,
        error: patch.error !== undefined ? patch.error : live.record.error,
        durationMs: patch.durationMs !== undefined ? patch.durationMs : live.record.durationMs,
      });
    } else {
      this.execMessagePatch(id, patch);
    }
    this.liveStreamingMessages.delete(id);
    const message = this.getMessage(id);
    if (message?.role === 'user' && patch.content !== undefined) {
      this.historyDirectories.delete(message.conversationId);
    }
    return message;
  }

  // Hot-path streaming updater: coalesces high-frequency 120ms streaming writes into
  // periodic SQLite checkpoints (avoiding rewriting 100KB+ steps_json overflow pages on
  // every text token) while keeping in-memory reads & SSE broadcasts 100% real-time.
  updateMessageLive(
    current: ChatMessageRecord,
    patch: Partial<{
      content: string;
      steps: ChatStep[];
      usage: MessageUsage | null;
      status: 'streaming' | 'done' | 'error';
      error: string | null;
      durationMs: number | null;
    }>,
    opts?: { persistThrottleMs?: number },
  ): ChatMessageRecord | null {
    if (current.role === 'user') return this.updateMessage(current.id, patch);
    const next: ChatMessageRecord = {
      ...current,
      ...(patch.content !== undefined ? { content: patch.content } : {}),
      ...(patch.steps !== undefined ? { steps: patch.steps } : {}),
      ...(patch.usage !== undefined ? { usage: patch.usage } : {}),
      ...(patch.status !== undefined ? { status: patch.status } : {}),
      ...(patch.error !== undefined ? { error: patch.error } : {}),
      ...(patch.durationMs !== undefined ? { durationMs: patch.durationMs } : {}),
    };
    const now = Date.now();
    const throttleMs = opts?.persistThrottleMs ?? 0;
    const prevLive = this.liveStreamingMessages.get(current.id);
    const isTerminal = next.status !== 'streaming';
    const mustPersist =
      throttleMs <= 0 ||
      isTerminal ||
      patch.error !== undefined ||
      (!current.content && Boolean(patch.content)) ||
      !prevLive ||
      now - prevLive.persistedAt >= throttleMs;

    if (mustPersist) {
      const dbPatch = prevLive?.dirty
        ? {
            content: next.content,
            steps: next.steps,
            usage: next.usage,
            status: next.status,
            error: next.error,
            durationMs: next.durationMs,
          }
        : patch;
      const changes = this.execMessagePatch(current.id, dbPatch);
      if (changes === 0) {
        this.liveStreamingMessages.delete(current.id);
        return null;
      }
      if (isTerminal) {
        this.liveStreamingMessages.delete(current.id);
      } else {
        this.liveStreamingMessages.set(current.id, { record: next, persistedAt: now, dirty: false });
      }
    } else {
      this.liveStreamingMessages.set(current.id, {
        record: next,
        persistedAt: prevLive.persistedAt,
        dirty: true,
      });
    }
    return next;
  }

  // ---------- Delegations ----------
  listDelegations(limit = 60, activeOnly = false): DelegationRecord[] {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(Number(limit) || 60)));
    // Keep the legacy recent feed, plus any older tasks that can still be stopped.
    const rows = this.stmt(`SELECT * FROM delegations WHERE rowid IN (
      SELECT rowid FROM delegations WHERE status = 'running'
      UNION SELECT rowid FROM (SELECT rowid FROM delegations ORDER BY started_at DESC, rowid DESC LIMIT ?)
    ) ORDER BY started_at DESC, rowid DESC`).all(activeOnly ? 0 : safeLimit) as Record<string, unknown>[];
    return rows.map((r) => this.hydrateDelegationRow(r));
  }

  listDelegationIndex(conversationId: string): DelegationSummary[] {
    return this.stmt(`SELECT id, conversation_id AS conversationId, parent_message_id AS parentMessageId,
      from_node_id AS fromNodeId, from_agent AS fromAgent, to_node_id AS toNodeId, to_agent AS toAgent,
      child_id AS childId, model, reasoning_effort AS reasoningEffort,
      substr(prompt, 1, CASE WHEN child_id IS NULL THEN 6 ELSE 80 END) AS prompt, status, substr(error, 1, 32) AS error,
      started_at AS startedAt, finished_at AS finishedAt, duration_ms AS durationMs
      FROM delegations WHERE conversation_id = ? ORDER BY started_at, rowid`)
      .all(conversationId) as unknown as DelegationSummary[];
  }

  listDelegationsPage(conversationId: string, options: {
    limit: number; before?: string; q?: string; kind?: 'chat' | 'ssh'; nodeId?: string; childId?: string;
    status?: 'done' | 'error' | 'stopped' | 'running'; index?: boolean;
  }): DelegationPage {
    const { before, kind, nodeId, status } = options;
    const limit = Math.max(1, Math.min(200, Math.floor(options.limit) || 50));
    const query = options.q?.trim().toLowerCase();
    const where = ['d.conversation_id = ?'];
    const args: (string | number)[] = [conversationId];
    if (before) {
      const cursor = this.stmt('SELECT started_at, rowid FROM delegations WHERE conversation_id = ? AND id = ?')
        .get(conversationId, before);
      if (!cursor) return { delegations: [], hasMore: false, nextBefore: null };
      where.push('(d.started_at, d.rowid) < (?, ?)');
      args.push(Number(cursor.started_at), Number(cursor.rowid));
    }
    const command = "substr(d.prompt, 1, 6) = '[SSH] '";
    if (options.childId) {
      where.push('d.child_id = ?');
      args.push(options.childId);
    } else if (kind) {
      where.push('d.child_id IS NULL', kind === 'ssh' ? command : `NOT (${command})`);
    }
    if (nodeId) {
      where.push('(d.from_node_id = ? OR d.to_node_id = ?)');
      args.push(nodeId, nodeId);
    }

    // Search the whole conversation before applying the page cut. Never read
    // steps_json for non-hits. Live replies may be ahead of the SQLite flush.
    const matchIds = query && options.index && !before ? [] as string[] : undefined;
    const stopped = "COALESCE(d.error, '') IN ('已手动停止该跨机任务', '已手动停止运行')";
    const statusExpr = `CASE WHEN d.status = 'error' AND ${stopped} THEN 'stopped' ELSE d.status END`;
    if (status && !matchIds) {
      where.push(statusExpr + ' = ?');
      args.push(status);
    }
    const source = `FROM delegations d WHERE ${where.join(' AND ')} ORDER BY d.started_at DESC, d.rowid DESC`;
    if (!query) {
      const rows = this.stmt(`SELECT d.* ${source} LIMIT ?`).all(...args, limit + 1);
      const hasMore = rows.length > limit;
      const delegations = rows.slice(0, limit).reverse().map(row => this.hydrateDelegationRow(row));
      return { delegations, hasMore, nextBefore: hasMore ? delegations[0].id : null };
    }
    const sql = `SELECT d.id, d.prompt, d.result_text, d.cwd, d.error, d.from_node_id, d.to_node_id,
      d.from_agent, d.to_agent, ${statusExpr} AS state ${source}`;
    const names = new Map<string, string>();
    for (const n of this.stmt('SELECT id, name FROM nodes').all()) names.set(String(n.id), String(n.name));
    names.set('__user__', '你');
    const ids: string[] = [];
    for (const row of this.stmt(sql).iterate(...args)) {
      const id = String(row.id);
      const live = this.liveRunningDelegations.get(id)?.record;
      const values = [names.get(String(row.from_node_id)), names.get(String(row.to_node_id)),
        row.prompt, row.cwd, live?.error ?? row.error, live?.resultText ?? row.result_text];
      if (!String(row.prompt).startsWith('[SSH] ')) values.push(row.from_agent, row.to_agent);
      if (!values.some(v => typeof v === 'string' && v.toLowerCase().includes(query))) continue;
      matchIds?.push(id);
      if (status && row.state !== status) continue;
      if (ids.length <= limit) ids.push(id);
      if (!matchIds && ids.length > limit) break;
    }
    const hasMore = ids.length > limit;
    const delegations = ids.slice(0, limit).reverse().map(id => this.getDelegation(id)!);
    return { delegations, hasMore, nextBefore: hasMore ? delegations[0].id : null, matchIds };
  }

  listDelegationsByConversation(conversationId: string): DelegationRecord[] {
    const rows = this.stmt('SELECT * FROM delegations WHERE conversation_id = ? ORDER BY started_at ASC')
      .all(conversationId) as Record<string, unknown>[];
    return rows.map((r) => this.hydrateDelegationRow(r));
  }

  listRecentPeerDelegations(
    conversationId: string,
    toNodeId: string,
    toAgent: AgentType,
    excludeId: string,
    limit = 4,
    childId?: string,
  ): Array<{ prompt: string; resultText: string }> {
    const safeLimit = Math.max(1, Math.min(20, Math.floor(limit) || 4));
    const rows = this.stmt(
      `SELECT prompt, result_text FROM delegations
       WHERE conversation_id = ? AND to_node_id = ? AND to_agent = ? AND id <> ?
         AND child_id IS ? AND status = 'done' AND (child_id IS NOT NULL OR prompt NOT LIKE '[SSH] %')
         AND (trim(prompt) <> '' OR trim(result_text) <> '')
       ORDER BY started_at DESC LIMIT ?`,
    ).all(conversationId, toNodeId, toAgent, excludeId, childId ?? null, safeLimit) as Array<{
      prompt?: string;
      result_text?: string;
    }>;
    return rows.reverse().map((r) => ({
      prompt: String(r.prompt || ''),
      resultText: String(r.result_text || ''),
    }));
  }

  listEarlierNativeChildren(conversationId: string, before: string) {
    const summaries: NativeChildSummary[] = [];
    const rows = this.stmt(`SELECT id, node_id, created_at, status, steps_json FROM chat_messages
      WHERE conversation_id = ? AND ${nativeReportFilter}
        AND (created_at, rowid) < (SELECT created_at, rowid FROM chat_messages WHERE conversation_id = ? AND id = ?)
      ORDER BY created_at, rowid`).iterate(conversationId, conversationId, before);
    for (const row of rows) {
      const message = this.liveStreamingMessages.get(String(row.id))?.record ?? {
        id: String(row.id), nodeId: String(row.node_id), createdAt: Number(row.created_at),
        status: row.status as ChatMessageRecord['status'], steps: parseJson<ChatStep[]>(row.steps_json, []),
      };
      summaries.push(...summarizeNativeChildren(message));
    }
    return summaries;
  }

  getNativeChild(conversationId: string, expectedNodeId: string | undefined, childId: string) {
    const key = parseJson<unknown>(childId.slice('native:'.length), null);
    if (!Array.isArray(key) || key.length !== 3 || typeof key[0] !== 'string' ||
        (expectedNodeId !== undefined && key[0] !== expectedNodeId) || key[1] === key[2] ||
        typeof key[2] !== 'string' || !/^[a-zA-Z0-9_-]{1,160}$/.test(key[2])) return;
    const nodeId = key[0];
    let found: CodexChildSession | undefined;
    const collect = (steps: ChatStep[], status: ChatMessageRecord['status']) => {
      for (const { codexChild: child } of steps) {
        if (!child || nativeChildId(nodeId, child) !== childId) continue;
        found = mergeNativeChild(found, { ...child, status: childStatus(child, status) });
      }
    };
    const rows = this.stmt(`SELECT id, steps_json, status FROM chat_messages
      WHERE conversation_id = ? AND node_id = ? AND ${nativeReportFilter}
        AND instr(steps_json, ?) > 0 ORDER BY created_at, rowid`).iterate(conversationId, nodeId, JSON.stringify(key[2]));
    for (const row of rows) {
      if (this.liveStreamingMessages.has(String(row.id))) continue;
      collect(parseJson<ChatStep[]>(row.steps_json, []), row.status as ChatMessageRecord['status']);
    }
    // A running turn can restart an older child between SQLite checkpoints.
    for (const { record } of this.liveStreamingMessages.values()) {
      if (record.conversationId === conversationId && record.nodeId === nodeId &&
          record.role === 'assistant' && record.agent === 'codex') {
        collect(record.steps, record.status);
      }
    }
    return found;
  }

  getChildTarget(conversationId: string, childId: string) {
    return this.stmt(`SELECT to_node_id AS nodeId, to_agent AS agent, cwd FROM delegations
      WHERE conversation_id = ? AND child_id = ? LIMIT 1`).get(conversationId, childId);
  }

  getLastPeerCwd(conversationId: string, toNodeId: string, toAgent: AgentType): string | null {
    const row = this.stmt(
      `SELECT cwd FROM delegations
       WHERE conversation_id = ? AND to_node_id = ? AND to_agent = ? AND child_id IS NULL AND prompt NOT LIKE '[SSH] %'
       ORDER BY started_at DESC LIMIT 1`,
    ).get(conversationId, toNodeId, toAgent) as { cwd?: string } | undefined;
    return row?.cwd ? String(row.cwd) : null;
  }

  getDelegation(id: string): DelegationRecord | null {
    const live = this.liveRunningDelegations.get(id);
    if (live) return live.record;
    const row = this.stmt('SELECT * FROM delegations WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return row ? rowToDelegation(row) : null;
  }

  findDelegationRequest(conversationId: string, requestId: string) {
    const row = this.stmt('SELECT * FROM delegations WHERE conversation_id = ? AND request_id = ?')
      .get(conversationId, requestId);
    return row ? { delegation: this.hydrateDelegationRow(row), hash: row.request_hash } : null;
  }

  createDelegation(input: {
    request?: { id: string; hash: string };
    childId?: string;
    model?: string;
    reasoningEffort?: string;
    conversationId: string;
    parentMessageId: string;
    fromNodeId: string;
    fromAgent: AgentType;
    toNodeId: string;
    toAgent: AgentType;
    prompt: string;
    cwd?: string;
  }): DelegationRecord {
    const id = `d-${randomBytes(4).toString('hex')}`;
    const now = Date.now();
    const cwd = input.cwd || '~';
    this.stmt(
      `INSERT INTO delegations (
        id, conversation_id, parent_message_id, from_node_id, from_agent,
        to_node_id, to_agent, prompt, cwd, status, steps_json, result_text, started_at, request_id, request_hash,
        child_id, model, reasoning_effort
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', '[]', '', ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      input.conversationId,
      input.parentMessageId,
      input.fromNodeId,
      input.fromAgent,
      input.toNodeId,
      input.toAgent,
      input.prompt,
      cwd,
      now,
      input.request?.id ?? null,
      input.request?.hash ?? null,
      input.childId ?? null,
      input.model ?? '',
      input.reasoningEffort ?? '',
    );
    return {
      id,
      childId: input.childId ?? null,
      model: input.model ?? '',
      reasoningEffort: input.reasoningEffort ?? '',
      conversationId: input.conversationId,
      parentMessageId: input.parentMessageId,
      fromNodeId: input.fromNodeId,
      fromAgent: input.fromAgent,
      toNodeId: input.toNodeId,
      toAgent: input.toAgent,
      prompt: input.prompt,
      cwd,
      status: 'running',
      steps: [],
      resultText: '',
      error: null,
      startedAt: now,
      finishedAt: null,
      durationMs: null,
    };
  }

  private execDelegationPatch(
    id: string,
    patch: Partial<{
      toNodeId: string;
      status: 'running' | 'done' | 'error';
      steps: ChatStep[];
      resultText: string;
      error: string | null;
      finishedAt: number | null;
      durationMs: number | null;
    }>,
  ): number {
    const fields: string[] = [];
    const values: Array<string | number | null> = [];
    const add = (column: string, value: string | number | null) => {
      fields.push(`${column} = ?`);
      values.push(value);
    };
    if (patch.toNodeId !== undefined) add('to_node_id', patch.toNodeId);
    if (patch.status !== undefined) add('status', patch.status);
    if (patch.steps !== undefined) add('steps_json', JSON.stringify(patch.steps));
    if (patch.resultText !== undefined) add('result_text', patch.resultText);
    if (patch.error !== undefined) add('error', patch.error);
    if (patch.finishedAt !== undefined) add('finished_at', patch.finishedAt);
    if (patch.durationMs !== undefined) add('duration_ms', patch.durationMs);
    if (!fields.length) return -1;
    const sql = `UPDATE delegations SET ${fields.join(', ')} WHERE id = ?`;
    const res = this.stmt(sql).run(...values, id);
    return Number(res.changes || 0);
  }

  updateDelegation(
    id: string,
    patch: Partial<{
      toNodeId: string;
      status: 'running' | 'done' | 'error';
      steps: ChatStep[];
      resultText: string;
      error: string | null;
      finishedAt: number | null;
      durationMs: number | null;
    }>,
  ): DelegationRecord | null {
    const live = this.liveRunningDelegations.get(id);
    const changes = live?.dirty
      ? this.execDelegationPatch(id, {
          toNodeId: patch.toNodeId !== undefined ? patch.toNodeId : live.record.toNodeId,
          status: patch.status !== undefined ? patch.status : live.record.status,
          steps: patch.steps !== undefined ? patch.steps : live.record.steps,
          resultText: patch.resultText !== undefined ? patch.resultText : live.record.resultText,
          error: patch.error !== undefined ? patch.error : live.record.error,
          finishedAt: patch.finishedAt !== undefined ? patch.finishedAt : live.record.finishedAt,
          durationMs: patch.durationMs !== undefined ? patch.durationMs : live.record.durationMs,
        })
      : this.execDelegationPatch(id, patch);
    this.liveRunningDelegations.delete(id);
    if (changes === 0) return null;
    return this.getDelegation(id);
  }

  updateDelegationLive(
    current: DelegationRecord,
    patch: Partial<{
      toNodeId: string;
      status: 'running' | 'done' | 'error';
      steps: ChatStep[];
      resultText: string;
      error: string | null;
      finishedAt: number | null;
      durationMs: number | null;
    }>,
    opts?: { persistThrottleMs?: number },
  ): DelegationRecord | null {
    const next: DelegationRecord = {
      ...current,
      ...(patch.toNodeId !== undefined ? { toNodeId: patch.toNodeId } : {}),
      ...(patch.status !== undefined ? { status: patch.status } : {}),
      ...(patch.steps !== undefined ? { steps: patch.steps } : {}),
      ...(patch.resultText !== undefined ? { resultText: patch.resultText } : {}),
      ...(patch.error !== undefined ? { error: patch.error } : {}),
      ...(patch.finishedAt !== undefined ? { finishedAt: patch.finishedAt } : {}),
      ...(patch.durationMs !== undefined ? { durationMs: patch.durationMs } : {}),
    };
    const now = Date.now();
    const throttleMs = opts?.persistThrottleMs ?? 0;
    const prevLive = this.liveRunningDelegations.get(current.id);
    const isTerminal = next.status !== 'running';
    const mustPersist =
      throttleMs <= 0 ||
      isTerminal ||
      patch.error !== undefined ||
      (!current.resultText && Boolean(patch.resultText)) ||
      !prevLive ||
      now - prevLive.persistedAt >= throttleMs;

    if (mustPersist) {
      const dbPatch = prevLive?.dirty
        ? {
            status: next.status,
            steps: next.steps,
            resultText: next.resultText,
            error: next.error,
            finishedAt: next.finishedAt,
            durationMs: next.durationMs,
          }
        : patch;
      const changes = this.execDelegationPatch(current.id, dbPatch);
      if (changes === 0) {
        this.liveRunningDelegations.delete(current.id);
        return null;
      }
      if (isTerminal) {
        this.liveRunningDelegations.delete(current.id);
      } else {
        this.liveRunningDelegations.set(current.id, { record: next, persistedAt: now, dirty: false });
      }
    } else {
      this.liveRunningDelegations.set(current.id, {
        record: next,
        persistedAt: prevLive.persistedAt,
        dirty: true,
      });
    }
    return next;
  }

  abortConversationRunningState(conversationId: string): {
    messages: ChatMessageRecord[];
    delegations: DelegationRecord[];
  } {
    const now = Date.now();
    const stopSteps = (steps: ChatStep[]): ChatStep[] =>
      steps.map((st) => (st.status === 'running' ? { ...st, status: 'error' } : st));

    return this.runInTx(() => {
      this.flushLiveStreamingState(conversationId);
      const msgs = (
        this.stmt("SELECT * FROM chat_messages WHERE conversation_id = ? AND status = 'streaming'").all(
          conversationId,
        ) as Record<string, unknown>[]
      ).map((r) => this.hydrateMsgRow(r));
      const updatedMsgs: ChatMessageRecord[] = [];
      for (const m of msgs) {
        const u = this.updateMessageLive(m, {
          status: 'error',
          steps: stopSteps(m.steps),
          error: m.content ? null : '已手动停止运行',
          durationMs: now - m.createdAt,
        });
        if (u) updatedMsgs.push(u);
      }
      const dels = this.stmt("SELECT * FROM delegations WHERE conversation_id = ? AND status = 'running'").all(
        conversationId,
      ) as Record<string, unknown>[];
      const updatedDels: DelegationRecord[] = [];
      for (const row of dels) {
        const d = this.hydrateDelegationRow(row);
        const u = this.updateDelegationLive(d, {
          status: 'error',
          steps: stopSteps(d.steps),
          error: '已手动停止运行',
          finishedAt: now,
          durationMs: now - d.startedAt,
        });
        if (u) updatedDels.push(u);
      }
      this.clearLiveStreamingForConversation(conversationId);
      return { messages: updatedMsgs, delegations: updatedDels };
    });
  }

  private runInTx<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      this.db.exec('COMMIT');
      return out;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {}
      throw err;
    }
  }

  rollbackToMessage(conversationId: string, messageId: string, keepTarget = true): ChatMessageRecord[] {
    this.historyDirectories.delete(conversationId);
    return this.runInTx(() => {
      this.flushLiveStreamingState(conversationId);
      this.clearLiveStreamingForConversation(conversationId);
      const target = this.stmt('SELECT rowid, created_at FROM chat_messages WHERE conversation_id = ? AND id = ?')
        .get(conversationId, messageId) as { rowid?: number; created_at?: number } | undefined;
      if (!target) return this.listMessages(conversationId);
      const createdAt = Number(target.created_at);
      const rowid = Number(target.rowid);
      const cmp = keepTarget ? '>' : '>=';
      this.stmt(
        `DELETE FROM delegations
         WHERE parent_message_id IN (
           SELECT id FROM chat_messages
           WHERE conversation_id = ?
             AND (created_at > ? OR (created_at = ? AND rowid ${cmp} ?))
         )`,
      ).run(conversationId, createdAt, createdAt, rowid);
      this.stmt(
        `DELETE FROM chat_messages
         WHERE conversation_id = ?
           AND (created_at > ? OR (created_at = ? AND rowid ${cmp} ?))`,
      ).run(conversationId, createdAt, createdAt, rowid);
      this.stmt('UPDATE conversations SET remote_session_id = NULL, updated_at = ? WHERE id = ?')
        .run(Date.now(), conversationId);
      this.stmt('DELETE FROM delegation_sessions WHERE conversation_id = ?')
        .run(conversationId);
      return this.listMessages(conversationId);
    });
  }

  branchConversation(
    sourceConversationId: string,
    upToMessageId: string,
    customTitle?: string,
  ): { conversation: ConversationRecord; messages: ChatMessageRecord[] } | null {
    const src = this.getConversation(sourceConversationId);
    if (!src) return null;
    const target = this.stmt('SELECT rowid, created_at FROM chat_messages WHERE conversation_id = ? AND id = ?')
      .get(sourceConversationId, upToMessageId) as { rowid?: number; created_at?: number } | undefined;
    if (!target) return null;

    return this.runInTx(() => {
      this.flushLiveStreamingState(sourceConversationId);
      const slice = this.stmt(
        `SELECT role, content, attachments_json, mentions_json, steps_json, usage_json, status, node_id, agent, model, error, duration_ms
         FROM chat_messages
         WHERE conversation_id = ?
           AND (created_at < ? OR (created_at = ? AND rowid <= ?))
         ORDER BY created_at ASC, rowid ASC`,
      ).all(sourceConversationId, Number(target.created_at), Number(target.created_at), Number(target.rowid)) as Array<
        Record<string, unknown>
      >;
      const baseTitle = src.title.replace(/\s*·\s*分支\d*$/, '');
      const nextTitle = customTitle?.trim() || `${baseTitle} · 分支`;
      const created = this.createConversation({
        title: nextTitle,
        workspaceId: src.workspaceId,
        nodeId: src.nodeId,
        agent: src.agent,
        model: src.model,
        cwd: src.cwd,
        permissionMode: src.permissionMode || 'auto',
        reasoningEffort: src.reasoningEffort || '',
      });

      const baseTime = Date.now() - slice.length * 10;
      const ins = this.stmt(
        `INSERT INTO chat_messages (
          id, conversation_id, role, content, attachments_json, mentions_json, steps_json, usage_json, status, node_id, agent, model, error, duration_ms, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (let i = 0; i < slice.length; i++) {
        const m = slice[i];
        const newId = `m-${randomBytes(6).toString('hex')}`;
        ins.run(
          newId,
          created.id,
          String(m.role),
          String(m.content || ''),
          String(m.attachments_json || '[]'),
          String(m.mentions_json || '[]'),
          String(m.steps_json || '[]'),
          m.usage_json == null ? null : String(m.usage_json),
          m.status === 'streaming' ? 'done' : String(m.status || 'done'),
          String(m.node_id),
          String(m.agent),
          String(m.model || ''),
          m.error == null ? null : String(m.error),
          m.duration_ms == null ? null : Number(m.duration_ms),
          baseTime + i * 10,
        );
      }
      return { conversation: this.getConversation(created.id)!, messages: this.listMessages(created.id) };
    });
  }

  // ---------- Task dependency graphs ----------
  createTaskGraphPlan(input: {
    conversationId: string;
    parentMessageId?: string;
    title: string;
    nodes: Array<{
      id: string;
      title: string;
      prompt: string;
      targetNodeId: string;
      targetAgent: AgentType;
      cwd?: string;
      model?: string;
      dependsOn?: string[];
      condition?: TaskGraphCondition | null;
    }>;
  }): TaskGraphPlan {
    const id = `plan-${randomBytes(5).toString('hex')}`;
    const now = Date.now();
    const parentMessageId = input.parentMessageId || '';
    this.runInTx(() => {
      this.stmt(`INSERT INTO task_graph_plans
        (id, conversation_id, parent_message_id, title, status, result_text, created_at, updated_at)
        VALUES (?, ?, ?, ?, 'draft', '', ?, ?)`)
        .run(id, input.conversationId, parentMessageId, input.title, now, now);
      const insert = this.stmt(`INSERT INTO task_graph_nodes
        (id, plan_id, title, prompt, target_node_id, target_agent, cwd, model, depends_on_json, condition_json, status, sort_order)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`);
      input.nodes.forEach((node, index) => insert.run(
        node.id,
        id,
        node.title,
        node.prompt,
        node.targetNodeId,
        node.targetAgent,
        node.cwd || '~',
        node.model || '',
        JSON.stringify(node.dependsOn || []),
        node.condition ? JSON.stringify(node.condition) : null,
        index,
      ));
    });
    return this.getTaskGraphPlan(id)!;
  }

  getTaskGraphPlan(id: string): TaskGraphPlan | null {
    const row = this.stmt('SELECT * FROM task_graph_plans WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!row) return null;
    const nodes = this.stmt('SELECT * FROM task_graph_nodes WHERE plan_id = ? ORDER BY sort_order, id')
      .all(id).map((item) => rowToTaskGraphNode(item as Record<string, unknown>));
    return rowToTaskGraphPlan(row, nodes);
  }

  listTaskGraphPlans(conversationId: string): TaskGraphPlan[] {
    const rows = this.stmt('SELECT * FROM task_graph_plans WHERE conversation_id = ? ORDER BY updated_at DESC, rowid DESC')
      .all(conversationId) as Record<string, unknown>[];
    const nodes = this.stmt('SELECT * FROM task_graph_nodes WHERE plan_id = ? ORDER BY sort_order, id');
    return rows.map((row) => rowToTaskGraphPlan(row, nodes.all(String(row.id))
      .map((item) => rowToTaskGraphNode(item as Record<string, unknown>))));
  }

  listRunningTaskGraphPlans(): TaskGraphPlan[] {
    const rows = this.stmt("SELECT id FROM task_graph_plans WHERE status = 'running' ORDER BY updated_at")
      .all() as Array<{ id: string }>;
    return rows.map((row) => this.getTaskGraphPlan(String(row.id))).filter(Boolean) as TaskGraphPlan[];
  }

  updateTaskGraphPlan(
    id: string,
    patch: Partial<{
      status: TaskGraphPlanStatus;
      resultText: string;
      error: string | null;
      parentMessageId: string;
    }>,
  ): TaskGraphPlan | null {
    const fields: string[] = [];
    const values: Array<string | number | null> = [];
    if (patch.status !== undefined) { fields.push('status = ?'); values.push(patch.status); }
    if (patch.resultText !== undefined) { fields.push('result_text = ?'); values.push(patch.resultText); }
    if (patch.error !== undefined) { fields.push('error = ?'); values.push(patch.error); }
    if (patch.parentMessageId !== undefined) { fields.push('parent_message_id = ?'); values.push(patch.parentMessageId); }
    if (!fields.length) return this.getTaskGraphPlan(id);
    fields.push('updated_at = ?'); values.push(Date.now()); values.push(id);
    const result = this.stmt(`UPDATE task_graph_plans SET ${fields.join(', ')} WHERE id = ?`).run(...values);
    return Number(result.changes || 0) ? this.getTaskGraphPlan(id) : null;
  }

  updateTaskGraphNode(
    id: string,
    patch: Partial<{
      status: TaskGraphNodeStatus;
      delegationId: string | null;
      resultText: string;
      error: string | null;
      startedAt: number | null;
      finishedAt: number | null;
    }>,
  ): TaskGraphNode | null {
    const fields: string[] = [];
    const values: Array<string | number | null> = [];
    const add = (column: string, value: string | number | null) => { fields.push(`${column} = ?`); values.push(value); };
    if (patch.status !== undefined) add('status', patch.status);
    if (patch.delegationId !== undefined) add('delegation_id', patch.delegationId);
    if (patch.resultText !== undefined) add('result_text', patch.resultText);
    if (patch.error !== undefined) add('error', patch.error);
    if (patch.startedAt !== undefined) add('started_at', patch.startedAt);
    if (patch.finishedAt !== undefined) add('finished_at', patch.finishedAt);
    if (!fields.length) return this.getTaskGraphNode(id);
    const changed = this.stmt(`UPDATE task_graph_nodes SET ${fields.join(', ')} WHERE id = ?`).run(...values, id);
    if (Number(changed.changes || 0)) {
      this.stmt('UPDATE task_graph_plans SET updated_at = ? WHERE id = (SELECT plan_id FROM task_graph_nodes WHERE id = ?)')
        .run(Date.now(), id);
    }
    return Number(changed.changes || 0) ? this.getTaskGraphNode(id) : null;
  }

  getTaskGraphNode(id: string): TaskGraphNode | null {
    const row = this.stmt('SELECT * FROM task_graph_nodes WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return row ? rowToTaskGraphNode(row) : null;
  }

  findConversationByRemoteSession(
    nodeId: string,
    agent: AgentType,
    remoteSessionId: string,
  ): ConversationRecord | null {
    const row = this.stmt(
      `${conversationSelect}
       WHERE c.node_id = ? AND c.agent = ? AND c.remote_session_id = ?
       ORDER BY c.updated_at DESC LIMIT 1`,
    ).get(nodeId, agent, remoteSessionId) as Record<string, unknown> | undefined;
    return row ? rowToConv(row) : null;
  }

  importRemoteSession(input: {
    nodeId: string;
    agent: AgentType;
    remoteSessionId: string;
    title: string;
    cwd: string;
    model?: string;
    messages: RemoteSessionMessage[];
    asCopy?: boolean;
  }): { conversation: ConversationRecord; messages: ChatMessageRecord[]; syncedExisting: boolean } {
    return this.runInTx(() => {
      if (!input.messages.length) throw new Error('远端历史为空，已保留原对话');
      const existing = input.asCopy ? null : this.findConversationByRemoteSession(input.nodeId, input.agent, input.remoteSessionId);
      const now = Date.now();
      const cleanTitle = (input.title || '').trim() || `远端会话 ${input.remoteSessionId.slice(0, 8)}`;
      const cleanCwd = (input.cwd || '').trim() || '~';
      const cleanModel = (input.model || '').trim();

      let convId: string;
      const syncedExisting = !!existing;
      let incoming = input.messages;
      let lastTs = 0;

      if (existing) {
        convId = existing.id;
        if (this.hasStreamingMessage(convId) || this.hasRunningPeer(convId)) {
          throw new Error('对话仍在运行，请在结束后同步');
        }
        // Remote CLIs expose bounded tails without shared message IDs. Append only
        // after a matching local suffix. Never replace existing rows or their metadata.
        const tail = this.stmt(
          'SELECT role, content, created_at FROM chat_messages WHERE conversation_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?',
        ).all(convId, incoming.length).reverse();
        if (tail.length) {
          lastTs = Number(tail.at(-1)!.created_at);
          const matches = (n: number) => tail.slice(-n).every((m, i) =>
            m.role === incoming[i].role && String(m.content).trim() === incoming[i].content.trim());
          let overlap = tail.length;
          while (overlap && !matches(overlap)) overlap--;
          if (!overlap || (overlap < tail.length && overlap < incoming.length && overlap < 2)) {
            throw new Error('历史记录无法对齐，原对话已保留，可导入副本');
          }
          incoming = incoming.slice(overlap);
          if (!incoming.length) return { conversation: existing, messages: this.listMessages(convId), syncedExisting };
        }
      } else {
        convId = `c-${randomBytes(6).toString('hex')}`;
        this.stmt(
          `INSERT INTO conversations (id, title, workspace_id, node_id, agent, model, cwd, permission_mode, remote_session_id, created_at, updated_at)
           VALUES (?, ?, NULL, ?, ?, ?, ?, 'auto', ?, ?, ?)`,
        ).run(
          convId,
          input.asCopy ? cleanTitle + ' · 副本' : cleanTitle,
          input.nodeId,
          input.agent,
          cleanModel,
          cleanCwd,
          input.asCopy ? null : input.remoteSessionId,
          now,
          now,
        );
      }

      const baseTime = now - Math.max(incoming.length, 1) * 10;
      this.historyDirectories.delete(convId);
      const insertMsg = this.stmt(
        `INSERT INTO chat_messages (
          id, conversation_id, role, content, attachments_json, mentions_json, steps_json, status, node_id, agent, model, error, duration_ms, created_at
        ) VALUES (?, ?, ?, ?, '[]', '[]', '[]', 'done', ?, ?, ?, NULL, NULL, ?)`,
      );
      for (let i = 0; i < incoming.length; i++) {
        const m = incoming[i];
        const msgId = `m-${randomBytes(6).toString('hex')}`;
        let ts = Number.isFinite(m.createdAt) && m.createdAt > 0 ? Math.floor(m.createdAt) : baseTime + i * 10;
        if (ts <= lastTs) ts = lastTs + 1;
        lastTs = ts;
        insertMsg.run(
          msgId,
          convId,
          m.role,
          m.content,
          input.nodeId,
          input.agent,
          m.model || cleanModel,
          ts,
        );
      }

      const finalUpdatedAt = lastTs > 0 ? Math.max(now, lastTs) : now;
      this.stmt('UPDATE conversations SET updated_at = ? WHERE id = ?').run(finalUpdatedAt, convId);
      return {
        conversation: this.getConversation(convId)!,
        messages: this.listMessages(convId),
        syncedExisting,
      };
    });
  }

  deleteModelCacheForNode(nodeId: string) {
    this.stmt('DELETE FROM model_cache WHERE cache_key LIKE ?').run(`${nodeId}:%`);
  }

  deleteModelCache(nodeId: string, agent: AgentType) {
    this.stmt('DELETE FROM model_cache WHERE cache_key = ?').run(`${nodeId}:${agent}`);
  }

  countAttachmentRefs(url: string): number {
    return Number(this.stmt('SELECT COUNT(*) AS cnt FROM message_uploads WHERE url = ?').get(url)?.cnt);
  }

  renewUploadLeases(urls: string[]) {
    const expires = Date.now() + 30 * 86_400_000;
    const renew = this.stmt(
      'INSERT INTO upload_leases (url, expires_at) VALUES (?, ?) ON CONFLICT(url) DO UPDATE SET expires_at = excluded.expires_at',
    );
    this.runInTx(() => {
      for (const url of urls) renew.run(url, expires);
    });
  }

  expireUploadLeases(now: number): number {
    const res = this.stmt('DELETE FROM upload_leases WHERE expires_at <= ?').run(now);
    return Number(res.changes || 0);
  }

  referencedAttachmentUrls(urls: Iterable<string>): Set<string> {
    const wanted = Array.from(urls);
    const found = new Set<string>();
    if (wanted.length === 0) return found;
    // Probe the two indexes for each candidate, even if one URL has many branches.
    const rows = this.stmt(
      `SELECT candidate.value AS url FROM json_each(?) candidate
       WHERE EXISTS (SELECT 1 FROM upload_leases WHERE url = candidate.value AND expires_at > ?)
          OR EXISTS (SELECT 1 FROM message_uploads WHERE url = candidate.value)`,
    ).iterate(JSON.stringify(wanted), Date.now());
    for (const row of rows) found.add(String(row.url));
    return found;
  }

  // ---------- Persistent Peer Delegation Sessions (per conversation + node + agent) ----------
  getDelegationSession(
    conversationId: string,
    nodeId: string,
    agent: DelegationSessionKey,
  ): { remoteSessionId: string; model: string; cwd: string; updatedAt: number } | null {
    const row = this.stmt(
      `SELECT remote_session_id, model, cwd, updated_at
       FROM delegation_sessions
       WHERE conversation_id = ? AND node_id = ? AND agent = ?`,
    ).get(conversationId, nodeId, agent) as
      | { remote_session_id?: string; model?: string; cwd?: string; updated_at?: number }
      | undefined;
    if (!row?.remote_session_id) return null;
    return {
      remoteSessionId: String(row.remote_session_id),
      model: String(row.model || ''),
      cwd: String(row.cwd || '~'),
      updatedAt: Number(row.updated_at || 0),
    };
  }

  setDelegationSession(
    conversationId: string,
    nodeId: string,
    agent: DelegationSessionKey,
    remoteSessionId: string,
    model = '',
    cwd = '~',
  ) {
    if (!remoteSessionId.trim()) return;
    this.stmt(
      `INSERT INTO delegation_sessions (conversation_id, node_id, agent, remote_session_id, model, cwd, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(conversation_id, node_id, agent) DO UPDATE SET
         remote_session_id = excluded.remote_session_id,
         model = excluded.model,
         cwd = excluded.cwd,
         updated_at = excluded.updated_at`,
    ).run(conversationId, nodeId, agent, remoteSessionId.trim(), model || '', cwd || '~', Date.now());
  }

  clearDelegationSession(conversationId: string, nodeId: string, agent: DelegationSessionKey) {
    this.stmt('DELETE FROM delegation_sessions WHERE conversation_id = ? AND node_id = ? AND agent = ?')
      .run(conversationId, nodeId, agent);
  }

  clearDelegationSessions(conversationId: string, peersOnly = false): number {
    const res = this.stmt("DELETE FROM delegation_sessions WHERE conversation_id = ? AND (? = 0 OR agent NOT LIKE '%:child:%')")
      .run(conversationId, Number(peersOnly));
    return Number(res.changes || 0);
  }

  // ---------- Central Skill Settings & Per-Project Skill Configs ----------
  normalizeProjectCwd(cwd: string): string {
    const clean = (cwd || '~').trim();
    if (!clean || clean === '~') return '~';
    if (clean === '/' || /^[a-zA-Z]:[\/]?$/.test(clean)) return clean;
    return clean.replace(/[\/]+$/, '');
  }

  getSkillSetting(skillId: string): {
    skillId: string;
    defaultEnabled: boolean;
    source: 'manual' | 'github' | 'node';
    sourceRef: string;
    updatedAt: number;
  } | null {
    const row = this.stmt('SELECT skill_id, default_enabled, source, source_ref, updated_at FROM skill_settings WHERE skill_id = ?')
      .get(skillId) as
      | { skill_id?: string; default_enabled?: number; source?: string; source_ref?: string; updated_at?: number }
      | undefined;
    if (!row?.skill_id) return null;
    const src = row.source === 'github' || row.source === 'node' ? row.source : 'manual';
    return {
      skillId: String(row.skill_id),
      defaultEnabled: Boolean(row.default_enabled),
      source: src,
      sourceRef: String(row.source_ref || ''),
      updatedAt: Number(row.updated_at || 0),
    };
  }

  listSkillSettings(): Map<
    string,
    { defaultEnabled: boolean; source: 'manual' | 'github' | 'node'; sourceRef: string; updatedAt: number }
  > {
    const rows = this.stmt('SELECT skill_id, default_enabled, source, source_ref, updated_at FROM skill_settings')
      .all() as Array<{
      skill_id?: string;
      default_enabled?: number;
      source?: string;
      source_ref?: string;
      updated_at?: number;
    }>;
    const map = new Map<
      string,
      { defaultEnabled: boolean; source: 'manual' | 'github' | 'node'; sourceRef: string; updatedAt: number }
    >();
    for (const r of rows) {
      if (!r.skill_id) continue;
      const src = r.source === 'github' || r.source === 'node' ? r.source : 'manual';
      map.set(String(r.skill_id), {
        defaultEnabled: Boolean(r.default_enabled),
        source: src,
        sourceRef: String(r.source_ref || ''),
        updatedAt: Number(r.updated_at || 0),
      });
    }
    return map;
  }

  upsertSkillSetting(input: {
    skillId: string;
    defaultEnabled?: boolean;
    source?: 'manual' | 'github' | 'node';
    sourceRef?: string;
  }) {
    const existing = this.getSkillSetting(input.skillId);
    const defaultEnabled = input.defaultEnabled ?? existing?.defaultEnabled ?? false;
    const source = input.source ?? existing?.source ?? 'manual';
    const sourceRef = input.sourceRef ?? existing?.sourceRef ?? '';
    this.stmt(
      `INSERT INTO skill_settings (skill_id, default_enabled, source, source_ref, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(skill_id) DO UPDATE SET
         default_enabled = excluded.default_enabled,
         source = excluded.source,
         source_ref = excluded.source_ref,
         updated_at = excluded.updated_at`,
    ).run(input.skillId, defaultEnabled ? 1 : 0, source, sourceRef, Date.now());
  }

  deleteSkillSetting(skillId: string) {
    this.runInTx(() => {
      this.stmt('DELETE FROM skill_settings WHERE skill_id = ?').run(skillId);
      const rows = this.stmt('SELECT node_id, cwd, enabled_skills_json, disabled_skills_json FROM project_configs')
        .all() as Array<{
        node_id?: string;
        cwd?: string;
        enabled_skills_json?: string;
        disabled_skills_json?: string;
      }>;
      const upd = this.stmt(
        'UPDATE project_configs SET enabled_skills_json = ?, disabled_skills_json = ?, updated_at = ? WHERE node_id = ? AND cwd = ?',
      );
      const now = Date.now();
      for (const r of rows) {
        if (!r.node_id || !r.cwd) continue;
        const en = parseJson<string[]>(r.enabled_skills_json, []);
        const dis = parseJson<string[]>(r.disabled_skills_json, []);
        const nextEn = en.filter((x) => x !== skillId);
        const nextDis = dis.filter((x) => x !== skillId);
        if (nextEn.length !== en.length || nextDis.length !== dis.length) {
          upd.run(JSON.stringify(nextEn), JSON.stringify(nextDis), now, r.node_id, r.cwd);
        }
      }
    });
  }

  getProjectSkillConfig(nodeId: string, cwd: string): { enabledSkills: string[]; disabledSkills: string[] } {
    const normCwd = this.normalizeProjectCwd(cwd);
    const row = this.stmt('SELECT enabled_skills_json, disabled_skills_json FROM project_configs WHERE node_id = ? AND cwd = ?')
      .get(nodeId, normCwd) as { enabled_skills_json?: string; disabled_skills_json?: string } | undefined;
    if (!row) return { enabledSkills: [], disabledSkills: [] };
    return {
      enabledSkills: parseJson<string[]>(row.enabled_skills_json, []),
      disabledSkills: parseJson<string[]>(row.disabled_skills_json, []),
    };
  }

  setProjectSkillConfig(nodeId: string, cwd: string, enabledSkills: string[], disabledSkills: string[]) {
    const normCwd = this.normalizeProjectCwd(cwd);
    const cleanEn = Array.from(new Set(enabledSkills.filter(Boolean)));
    const cleanDis = Array.from(new Set(disabledSkills.filter((x) => x && !cleanEn.includes(x))));
    this.stmt(
      `INSERT INTO project_configs (node_id, cwd, enabled_skills_json, disabled_skills_json, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(node_id, cwd) DO UPDATE SET
         enabled_skills_json = excluded.enabled_skills_json,
         disabled_skills_json = excluded.disabled_skills_json,
         updated_at = excluded.updated_at`,
    ).run(nodeId, normCwd, JSON.stringify(cleanEn), JSON.stringify(cleanDis), Date.now());
  }

  // ---------- Persistent Model Cache ----------
  getCachedModels(nodeId: string, agent: AgentType): { models: ModelOption[]; live: boolean; updatedAt: number } | null {
    const key = `${nodeId}:${agent}`;
    const row = this.stmt('SELECT models_json, live, updated_at FROM model_cache WHERE cache_key = ?')
      .get(key) as { models_json?: string; live?: number; updated_at?: number } | undefined;
    if (!row) return null;
    const models = parseJson<ModelOption[]>(row.models_json, []);
    if (models.length === 0) return null;
    return { models, live: Boolean(row.live), updatedAt: Number(row.updated_at || 0) };
  }

  setCachedModels(nodeId: string, agent: AgentType, models: ModelOption[], live: boolean) {
    const key = `${nodeId}:${agent}`;
    this.stmt(
      `INSERT INTO model_cache (cache_key, models_json, live, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(cache_key) DO UPDATE SET
         models_json = excluded.models_json,
         live = excluded.live,
         updated_at = excluded.updated_at`,
    ).run(key, JSON.stringify(models), live ? 1 : 0, Date.now());
  }

  getNodeSchedulingMetrics(nodeId: string): NodeSchedulingMetrics {
    const row = this.stmt(`SELECT latency_ewma_ms, success_count, failure_count,
      consecutive_failures, updated_at FROM node_schedule_metrics WHERE node_id = ?`).get(nodeId) as
      | { latency_ewma_ms?: number | null; success_count?: number; failure_count?: number;
          consecutive_failures?: number; updated_at?: number }
      | undefined;
    return {
      nodeId,
      latencyEwmaMs: row?.latency_ewma_ms == null ? null : Number(row.latency_ewma_ms),
      successCount: Number(row?.success_count || 0),
      failureCount: Number(row?.failure_count || 0),
      consecutiveFailures: Number(row?.consecutive_failures || 0),
      updatedAt: Number(row?.updated_at || 0),
    };
  }

  recordNodeSchedulingOutcome(nodeId: string, outcome: { success: boolean; latencyMs?: number | null }) {
    const previous = this.getNodeSchedulingMetrics(nodeId);
    const latency = Number(outcome.latencyMs);
    const nextLatency = Number.isFinite(latency) && latency >= 0
      ? previous.latencyEwmaMs == null ? latency : previous.latencyEwmaMs * 0.8 + latency * 0.2
      : previous.latencyEwmaMs;
    const now = Date.now();
    this.stmt(`INSERT INTO node_schedule_metrics
      (node_id, latency_ewma_ms, success_count, failure_count, consecutive_failures, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(node_id) DO UPDATE SET latency_ewma_ms = excluded.latency_ewma_ms,
        success_count = excluded.success_count, failure_count = excluded.failure_count,
        consecutive_failures = excluded.consecutive_failures, updated_at = excluded.updated_at`).run(
      nodeId,
      nextLatency,
      previous.successCount + (outcome.success ? 1 : 0),
      previous.failureCount + (outcome.success ? 0 : 1),
      outcome.success ? 0 : previous.consecutiveFailures + 1,
      now,
    );
    return this.getNodeSchedulingMetrics(nodeId);
  }

  // ---------- Saved Agent Config Profiles & Favorite Models ----------
  private maskProfileKey(secret: string): string {
    const s = String(secret || '').trim();
    if (!s) return '';
    if (s.length <= 8) return `${s.slice(0, 2)}••••`;
    return `${s.slice(0, 6)}••••${s.slice(-4)}`;
  }

  private rowToProfileView(r: Record<string, unknown>): AgentConfigProfileView {
    const rawKey = String(r.api_key || '').trim();
    return {
      id: String(r.id),
      name: String(r.name || '未命名配置'),
      agent: String(r.agent || 'claude'),
      baseUrl: String(r.base_url || ''),
      hasApiKey: Boolean(rawKey),
      apiKeyPreview: this.maskProfileKey(rawKey),
      model: String(r.model || ''),
      oneM: Boolean(r.one_m),
      extra: parseJson<AgentProfileExtra>(r.extra_json, {}),
      createdAt: Number(r.created_at || 0),
      updatedAt: Number(r.updated_at || 0),
    };
  }

  listAgentProfiles(): AgentConfigProfileView[] {
    const rows = this.stmt('SELECT * FROM agent_profiles ORDER BY updated_at DESC, created_at DESC')
      .all() as Record<string, unknown>[];
    return rows.map((r) => this.rowToProfileView(r));
  }

  getAgentProfileWithSecret(id: string): (AgentConfigProfileView & { apiKey: string }) | null {
    const row = this.stmt('SELECT * FROM agent_profiles WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!row) return null;
    return {
      ...this.rowToProfileView(row),
      apiKey: String(row.api_key || '').trim(),
    };
  }

  upsertAgentProfile(input: {
    id?: string;
    name: string;
    agent: string;
    baseUrl: string;
    apiKey?: string;
    clearApiKey?: boolean;
    model: string;
    oneM?: boolean;
    extra?: AgentProfileExtra;
  }): AgentConfigProfileView {
    const now = Date.now();
    const existing = input.id ? this.getAgentProfileWithSecret(input.id) : null;
    const id = existing ? existing.id : (input.id?.trim() || `ap-${randomBytes(5).toString('hex')}`);
    const agent = String(input.agent || 'claude').trim().toLowerCase() || 'claude';
    const rawModel = String(input.model || '').trim();
    const hasOneMSuffix = agent === 'claude' && /\[1m\]$/i.test(rawModel);
    const cleanModel = hasOneMSuffix ? rawModel.replace(/\[1m\]$/i, '').trim() : rawModel;
    const oneM = agent === 'claude' ? Boolean(input.oneM || hasOneMSuffix) : false;

    const nextKey = input.clearApiKey
      ? ''
      : input.apiKey && input.apiKey.trim()
        ? input.apiKey.trim()
        : existing?.apiKey || '';
    const nextExtra: AgentProfileExtra = {
      ...(existing?.extra || {}),
      ...(input.extra || {}),
    };

    if (existing) {
      this.stmt(
        `UPDATE agent_profiles
         SET name = ?, agent = ?, base_url = ?, api_key = ?, model = ?, one_m = ?, extra_json = ?, updated_at = ?
         WHERE id = ?`,
      ).run(
        input.name.trim() || '未命名配置',
        agent,
        input.baseUrl.trim(),
        nextKey,
        cleanModel,
        oneM ? 1 : 0,
        JSON.stringify(nextExtra),
        now,
        id,
      );
    } else {
      this.stmt(
        `INSERT INTO agent_profiles (id, name, agent, base_url, api_key, model, one_m, extra_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        input.name.trim() || '未命名配置',
        agent,
        input.baseUrl.trim(),
        nextKey,
        cleanModel,
        oneM ? 1 : 0,
        JSON.stringify(nextExtra),
        now,
        now,
      );
    }
    return this.getAgentProfileWithSecret(id)!;
  }

  deleteAgentProfile(id: string): boolean {
    const res = this.stmt('DELETE FROM agent_profiles WHERE id = ?').run(id);
    return Number(res.changes || 0) > 0;
  }

  listFavoriteModels(): Record<string, string[]> {
    const rows = this.stmt('SELECT agent, model FROM favorite_models ORDER BY created_at ASC')
      .all() as Array<{ agent?: string; model?: string }>;
    const out: Record<string, string[]> = {};
    for (const r of rows) {
      const ag = String(r.agent || '').trim().toLowerCase();
      const m = String(r.model || '').trim();
      if (!ag || !m) continue;
      if (!out[ag]) out[ag] = [];
      if (!out[ag].includes(m)) out[ag].push(m);
    }
    return out;
  }

  addFavoriteModel(agent: string, model: string): Record<string, string[]> {
    const ag = String(agent || '').trim().toLowerCase();
    const clean = ag === 'claude' ? String(model || '').trim().replace(/\[1m\]$/i, '').trim() : String(model || '').trim();
    if (!ag || !clean) return this.listFavoriteModels();
    this.stmt('INSERT OR IGNORE INTO favorite_models (agent, model, created_at) VALUES (?, ?, ?)')
      .run(ag, clean, Date.now());
    return this.listFavoriteModels();
  }

  removeFavoriteModel(agent: string, model: string): Record<string, string[]> {
    const ag = String(agent || '').trim().toLowerCase();
    const clean = ag === 'claude' ? String(model || '').trim().replace(/\[1m\]$/i, '').trim() : String(model || '').trim();
    if (!ag || !clean) return this.listFavoriteModels();
    this.stmt('DELETE FROM favorite_models WHERE agent = ? AND model = ?').run(ag, clean);
    return this.listFavoriteModels();
  }
}
