PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
PRAGMA temp_store = MEMORY;
PRAGMA cache_size = -8000;
PRAGMA journal_size_limit = 8388608;
PRAGMA wal_autocheckpoint = 1000;

CREATE TABLE IF NOT EXISTS nodes (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  host TEXT NOT NULL,
  port INTEGER NOT NULL DEFAULT 22,
  username TEXT NOT NULL,
  private_key_path TEXT NOT NULL DEFAULT '',
  tags_json TEXT NOT NULL DEFAULT '[]',
  agents_json TEXT NOT NULL DEFAULT '["agy"]',
  capabilities_json TEXT NOT NULL DEFAULT '{}',
  max_concurrency INTEGER NOT NULL DEFAULT 1,
  concurrency_auto INTEGER NOT NULL DEFAULT 1,
  cpu_cores INTEGER,
  min_free_mem_mb INTEGER NOT NULL DEFAULT 180,
  low_memory_mode INTEGER NOT NULL DEFAULT 0,
  isolated INTEGER NOT NULL DEFAULT 0,
  worktree_root TEXT NOT NULL DEFAULT '~/agenthub',
  status TEXT NOT NULL DEFAULT 'offline',
  mem_total_mb INTEGER,
  mem_avail_mb INTEGER,
  load_avg TEXT,
  tmux_sessions_json TEXT NOT NULL DEFAULT '[]',
  has_tmux INTEGER NOT NULL DEFAULT 1,
  last_error TEXT,
  last_seen_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  node_id TEXT NOT NULL,
  path TEXT NOT NULL,
  default_agent TEXT NOT NULL DEFAULT 'agy',
  learning INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS workspace_notes (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  version INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, id)
);
CREATE INDEX IF NOT EXISTS idx_workspace_notes_recent ON workspace_notes(workspace_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS study_sessions (
  root TEXT PRIMARY KEY,
  session_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  workspace_id TEXT,
  node_id TEXT NOT NULL,
  agent TEXT NOT NULL DEFAULT 'agy',
  model TEXT NOT NULL DEFAULT '',
  cwd TEXT NOT NULL DEFAULT '~',
  permission_mode TEXT NOT NULL DEFAULT 'auto',
  pinned INTEGER NOT NULL DEFAULT 0,
  reasoning_effort TEXT NOT NULL DEFAULT '',
  remote_session_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS chat_messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  attachments_json TEXT NOT NULL DEFAULT '[]',
  mentions_json TEXT NOT NULL DEFAULT '[]',
  steps_json TEXT NOT NULL DEFAULT '[]',
  usage_json TEXT,
  status TEXT NOT NULL DEFAULT 'done',
  node_id TEXT NOT NULL,
  agent TEXT NOT NULL,
  model TEXT NOT NULL DEFAULT '',
  error TEXT,
  duration_ms INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS message_requests (
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  request_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
  assistant_id TEXT NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (conversation_id, request_id)
);

CREATE TABLE IF NOT EXISTS delegations (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  parent_message_id TEXT NOT NULL,
  request_id TEXT,
  request_hash TEXT,
  from_node_id TEXT NOT NULL,
  from_agent TEXT NOT NULL,
  to_node_id TEXT NOT NULL,
  to_agent TEXT NOT NULL,
  prompt TEXT NOT NULL,
  cwd TEXT NOT NULL DEFAULT '~',
  status TEXT NOT NULL DEFAULT 'running',
  steps_json TEXT NOT NULL DEFAULT '[]',
  result_text TEXT NOT NULL DEFAULT '',
  error TEXT,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  duration_ms INTEGER
);

-- A batch shares one user message. Removing that message on rollback
-- makes the surviving peer results eligible for a new manual handoff.
CREATE TABLE IF NOT EXISTS delegation_handoffs (
  delegation_id TEXT PRIMARY KEY REFERENCES delegations(id) ON DELETE CASCADE,
  user_message_id TEXT NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_delegation_handoffs_message ON delegation_handoffs(user_message_id);

CREATE TABLE IF NOT EXISTS delegation_sessions (
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  node_id TEXT NOT NULL,
  agent TEXT NOT NULL,
  remote_session_id TEXT NOT NULL,
  model TEXT NOT NULL DEFAULT '',
  cwd TEXT NOT NULL DEFAULT '~',
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (conversation_id, node_id, agent)
);

CREATE TABLE IF NOT EXISTS skill_settings (
  skill_id TEXT PRIMARY KEY,
  default_enabled INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'manual',
  source_ref TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS project_configs (
  node_id TEXT NOT NULL,
  cwd TEXT NOT NULL,
  enabled_skills_json TEXT NOT NULL DEFAULT '[]',
  disabled_skills_json TEXT NOT NULL DEFAULT '[]',
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (node_id, cwd)
);

CREATE TABLE IF NOT EXISTS model_cache (
  cache_key TEXT PRIMARY KEY,
  models_json TEXT NOT NULL DEFAULT '[]',
  live INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

-- Small persistent telemetry used by capability-aware scheduling. The EWMA and
-- counters survive Hub restarts, while a single bad run cannot permanently
-- blacklist a node because the score decays as successful work arrives.
CREATE TABLE IF NOT EXISTS node_schedule_metrics (
  node_id TEXT PRIMARY KEY REFERENCES nodes(id) ON DELETE CASCADE,
  latency_ewma_ms REAL,
  success_count INTEGER NOT NULL DEFAULT 0,
  failure_count INTEGER NOT NULL DEFAULT 0,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS agent_profiles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  agent TEXT NOT NULL,
  base_url TEXT NOT NULL DEFAULT '',
  api_key TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  one_m INTEGER NOT NULL DEFAULT 0,
  extra_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS favorite_models (
  agent TEXT NOT NULL,
  model TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (agent, model)
);

-- Browser drafts and queues can outlive the normal orphan grace period.
CREATE TABLE IF NOT EXISTS upload_leases (
  url TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);

-- Exact upload references. HubStore installs triggers and indexes legacy messages
-- together after the attachments_json column migration.
CREATE TABLE IF NOT EXISTS message_uploads (
  message_id TEXT NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  PRIMARY KEY (message_id, url)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_message_uploads_url ON message_uploads(url);

-- Core indexes (migrated-column indexes are ensured after ALTER TABLE in HubStore)
CREATE INDEX IF NOT EXISTS idx_messages_conv_time ON chat_messages(conversation_id, created_at);
CREATE INDEX IF NOT EXISTS idx_messages_streaming_conv ON chat_messages(conversation_id) WHERE status = 'streaming';
CREATE INDEX IF NOT EXISTS idx_delegations_conv_started ON delegations(conversation_id, started_at ASC);
CREATE INDEX IF NOT EXISTS idx_delegations_running_conv ON delegations(conversation_id, to_node_id, from_node_id) WHERE status = 'running';
CREATE INDEX IF NOT EXISTS idx_delegations_started ON delegations(started_at DESC);
CREATE INDEX IF NOT EXISTS idx_delegations_parent_msg ON delegations(parent_message_id);
CREATE INDEX IF NOT EXISTS idx_conversations_node ON conversations(node_id);
CREATE INDEX IF NOT EXISTS idx_message_requests_user ON message_requests(user_id);
CREATE INDEX IF NOT EXISTS idx_message_requests_assistant ON message_requests(assistant_id);
CREATE INDEX IF NOT EXISTS idx_upload_leases_expires ON upload_leases(expires_at);
CREATE INDEX IF NOT EXISTS idx_workspaces_node ON workspaces(node_id);

-- Persisted task dependency graphs. Nodes reference ordinary delegations once
-- scheduled, so existing stop, SSE and history paths remain the source of truth
-- for remote execution details.
CREATE TABLE IF NOT EXISTS task_graph_plans (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  parent_message_id TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  result_text TEXT NOT NULL DEFAULT '',
  error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS task_graph_nodes (
  id TEXT PRIMARY KEY,
  plan_id TEXT NOT NULL REFERENCES task_graph_plans(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  prompt TEXT NOT NULL,
  target_node_id TEXT NOT NULL,
  target_agent TEXT NOT NULL,
  cwd TEXT NOT NULL DEFAULT '~',
  model TEXT NOT NULL DEFAULT '',
  depends_on_json TEXT NOT NULL DEFAULT '[]',
  condition_json TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  delegation_id TEXT REFERENCES delegations(id) ON DELETE SET NULL,
  result_text TEXT NOT NULL DEFAULT '',
  error TEXT,
  started_at INTEGER,
  finished_at INTEGER,
  sort_order INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_task_graph_plans_conversation ON task_graph_plans(conversation_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_task_graph_nodes_plan_order ON task_graph_nodes(plan_id, sort_order, id);
CREATE INDEX IF NOT EXISTS idx_task_graph_nodes_delegation ON task_graph_nodes(delegation_id) WHERE delegation_id IS NOT NULL;
