export { createMessageEncoder, createMessageDecoder, createDelegationEncoder, createDelegationDecoder } from './message-stream.js';

export type NodeStatus = 'online' | 'offline' | 'degraded';
export type AgentType = 'agy' | 'claude' | 'codex' | 'penguin';
export type PermissionMode = 'auto' | 'ask';
export type ApprovalStatus = 'pending' | 'approved' | 'denied';

/** Optional, declarative capabilities used by the automatic task scheduler. */
export interface NodeCapabilities {
  os?: 'linux' | 'macos' | 'windows' | string;
  gpu?: boolean;
  /** When present, remote working directories must be inside one of these roots. */
  allowedCwds?: string[];
}

export interface SchedulingRequirements {
  agent?: AgentType;
  model?: string;
  cwd?: string;
  requiredTags?: string[];
  excludedTags?: string[];
  minFreeMemMb?: number;
  minCpuCores?: number;
  requireGpu?: boolean;
  nodeIds?: string[];
}

export interface SchedulingCandidate {
  nodeId: string;
  agent: AgentType;
  score: number;
  eligible: boolean;
  reasons: string[];
  rejections: string[];
  running: number;
  queued: number;
  capacity: number;
}

export interface ModelOption {
  id: string;
  label: string;
}

export interface QueuedRun {
  conversationId: string;
  messageId: string;
  delegationId?: string;
  reason: 'capacity' | 'session';
}

export interface NodeCapacity {
  nodeId: string;
  running: number;
  queued: QueuedRun[];
}

export interface NodeRecord {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  privateKeyPath: string;
  tags: string[];
  agents: string[];
  capabilities?: NodeCapabilities;
  maxConcurrency: number;
  concurrencyAuto: boolean;
  recommendedConcurrency: number;
  cpuCores: number | null;
  minFreeMemMb: number;
  lowMemoryMode: boolean;
  isolated?: boolean;
  worktreeRoot: string;
  status: NodeStatus;
  memTotalMb: number | null;
  memAvailMb: number | null;
  loadAvg: string | null;
  hasTmux: boolean;
  lastError: string | null;
  lastSeenAt: number | null;
  createdAt: number;
}

export interface MentionRef {
  nodeId: string;
  nodeName: string;
  agent: AgentType;
  model?: string;
  token: string;
}

export interface ChatAttachment {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  url: string;
  kind?: 'image' | 'file';
}

export interface PastedTextBlock {
  id: string;
  text: string;
  lines: number;
  chars: number;
  createdAt: number;
}

export interface CodexChildSession {
  threadId: string;
  parentThreadId: string;
  path?: string;
  model?: string;
  prompt?: string;
  result?: string;
  status: 'pending' | 'running' | 'completed' | 'failed' | 'interrupted' | 'closed' | 'unknown';
}

export function nativeChildId(nodeId: string, child: CodexChildSession) {
  return 'native:' + JSON.stringify([nodeId, child.parentThreadId, child.threadId]);
}

export interface NativeChildSummary extends Omit<CodexChildSession, 'result'> {
  messageId: string;
  nodeId: string;
  ts: number;
}

// Earlier pages retain titles and routing information only. The complete
// report stays in the assistant steps until a reader opens that child.
export function summarizeNativeChildren(message: Pick<ChatMessageRecord, 'id' | 'nodeId' | 'createdAt' | 'status' | 'steps'>) {
  const summaries: NativeChildSummary[] = [];
  for (const step of message.steps) {
    const child = step.codexChild;
    if (!child) continue;
    summaries.push({
      messageId: message.id, nodeId: message.nodeId, ts: step.ts ?? message.createdAt,
      threadId: child.threadId, parentThreadId: child.parentThreadId,
      prompt: child.prompt?.slice(0, 120), model: child.model, path: child.path,
      status: childStatus(child, message.status),
    });
  }
  return summaries;
}

export function childStatus(child: CodexChildSession, messageStatus: ChatMessageRecord['status']) {
  const busy = child.status === 'running' || child.status === 'pending';
  return busy && messageStatus !== 'streaming' ? 'unknown' : child.status;
}

export function mergeNativeChild(previous: CodexChildSession | undefined, child: CodexChildSession): CodexChildSession {
  return {
    ...child, prompt: previous?.prompt || child.prompt, result: child.result || previous?.result,
    model: child.model || previous?.model, path: child.path || previous?.path,
    status: child.status === 'closed' && previous && ['completed', 'failed', 'interrupted'].includes(previous.status)
      ? previous.status : child.status,
  };
}

export interface ChatStep {
  id: string;
  kind: 'thinking' | 'tool' | 'delegation' | 'ssh' | 'info';
  title: string;
  detail?: string;
  toolName?: string;
  inputPreview?: string;
  outputPreview?: string;
  durationMs?: number;
  status: 'running' | 'done' | 'error';
  delegationId?: string;
  codexChild?: CodexChildSession;
  targetNodeId?: string;
  ts: number;
}

export const LOCAL_STUDY_NODE = 'ovis-local-study';
export interface StudyExercise {
  key: string;
  id: string;
  prompt: string;
  format: 'python' | 'text';
  done: boolean;
  fn?: string;
  examples?: { input: number[]; expected: number | number[] }[];
  requirements: string[];
}

export type StudyAction =
  | { kind: 'submit' | 'hint'; key: string; answer: string; prediction?: string; explanation?: string }
  | { kind: 'quiz'; key: string; answers: string[] }
  | { kind: 'targeted' };

export interface StudyRun {
  exit_code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  path: string;
}

export interface StudyOverview {
  week: number;
  day: number;
  step: string;
  phase: string;
  lastScore: number | null;
  pending: string[];
  difficulties: string[];
  warnings: string[];
  tutor: string | null;
  hasPlan: boolean;
  tutorProfileId?: string;
  defaultTutor: string | null;
  exercises: StudyExercise[];
  quiz?: {
    key: string;
    passMark: number;
    questions: { prompt: string; points: number; answer: string }[];
    source?: string;
  };
}

export interface WorkspaceRecord {
  id: string;
  name: string;
  nodeId: string;
  path: string;
  defaultAgent: AgentType;
  learning?: boolean;
  createdAt: number;
}

export const NOTE_TITLE_LIMIT = 160;
export const NOTE_CONTENT_LIMIT = 100_000;

export interface WorkspaceNote {
  id: string;
  title: string;
  content: string;
  /** Zero for a new draft. Updates and deletes must match the saved version. */
  version: number;
  updatedAt: number;
}

export interface RemoteDirEntry {
  name: string;
  path: string;
  isDir: boolean;
}

export interface ConversationRecord {
  id: string;
  title: string;
  workspaceId: string | null;
  nodeId: string;
  agent: AgentType;
  model: string;
  cwd: string;
  permissionMode?: PermissionMode;
  pinned?: boolean;
  reasoningEffort?: string;
  remoteSessionId: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface MessageUsage {
  inputTokens: number;
  outputTokens: number;
  cachedTokens?: number;
  thinkingTokens?: number;
  contextTokens?: number;
  contextWindow?: number;
  tokensPerSec?: number;
  estimated?: boolean;
}

/** One earlier message page, in the same order as the history cursor. */
export interface ChatHistoryPage {
  firstId: string;
  before: string;
  turns: { id: string; label: string }[];
}

export function chatTurnLabel(content: string, file?: ChatAttachment): string {
  const text = content.slice(0, 256).replace(/\s+/g, ' ').trim();
  const image = file?.kind === 'image' || (!file?.kind &&
    (file?.mimeType?.startsWith('image/') || /\.(png|jpe?g|webp|gif)$/i.test(file?.name || file?.url || '')));
  const label = text || (image ? '[图片]' : file?.name ? `[附件] ${file.name}` : '未命名提问');
  // Match at most 72 Unicode code points without allocating an array per turn.
  return label.match(/^.{0,72}/su)![0];
}

export interface ChatMessageRecord {
  id: string;
  conversationId: string;
  role: 'user' | 'assistant';
  content: string;
  attachments?: ChatAttachment[];
  mentions: MentionRef[];
  steps: ChatStep[];
  usage?: MessageUsage | null;
  status: 'streaming' | 'done' | 'error';
  nodeId: string;
  agent: AgentType;
  model: string;
  error: string | null;
  durationMs: number | null;
  createdAt: number;
}

export interface DelegationRecord {
  id: string;
  childId?: string | null;
  model?: string;
  reasoningEffort?: string;
  conversationId: string;
  parentMessageId: string;
  fromNodeId: string;
  fromAgent: AgentType;
  toNodeId: string;
  toAgent: AgentType;
  prompt: string;
  cwd: string;
  status: 'running' | 'done' | 'error';
  steps: ChatStep[];
  resultText: string;
  error: string | null;
  startedAt: number;
  finishedAt: number | null;
  durationMs: number | null;
}

// The active chat keeps its card and route metadata without retaining replies or traces.
export type DelegationSummary = Omit<DelegationRecord, 'steps' | 'resultText' | 'cwd'>;

export interface DelegationPage {
  nativeChild?: CodexChildSession;
  delegations: DelegationRecord[];
  hasMore: boolean;
  nextBefore: string | null;
  matchIds?: string[];
}

export type TaskGraphNodeStatus = 'pending' | 'running' | 'done' | 'error' | 'skipped' | 'blocked';
export type TaskGraphPlanStatus = 'draft' | 'running' | 'done' | 'error' | 'stopped';

/** A branch is evaluated only after the referenced dependency reaches a terminal state. */
export interface TaskGraphCondition {
  taskId: string;
  status: 'done' | 'error' | 'skipped' | 'blocked';
}

export interface TaskGraphNode {
  id: string;
  planId: string;
  title: string;
  prompt: string;
  targetNodeId: string;
  targetAgent: AgentType;
  cwd: string;
  model: string;
  dependsOn: string[];
  condition: TaskGraphCondition | null;
  status: TaskGraphNodeStatus;
  delegationId: string | null;
  resultText: string;
  error: string | null;
  startedAt: number | null;
  finishedAt: number | null;
}

export interface TaskGraphPlan {
  id: string;
  conversationId: string;
  parentMessageId: string;
  title: string;
  status: TaskGraphPlanStatus;
  resultText: string;
  error: string | null;
  createdAt: number;
  updatedAt: number;
  nodes: TaskGraphNode[];
}

export interface RemoteSessionSummary {
  sessionId: string;
  nodeId: string;
  agent: AgentType;
  title: string;
  cwd: string;
  model?: string;
  updatedAt: number;
  messageCount?: number;
  sizeLabel?: string;
  sourcePath?: string;
  importedConversationId?: string | null;
}

export interface RemoteSessionMessage {
  role: 'user' | 'assistant';
  content: string;
  model?: string;
  createdAt: number;
}

export interface ApprovalRecord {
  id: string;
  conversationId: string;
  messageId: string;
  nodeId: string;
  agent: AgentType;
  toolName: string;
  title: string;
  detail: string;
  riskLevel: 'low' | 'medium' | 'high';
  status: ApprovalStatus;
  decisionNote?: string | null;
  createdAt: number;
  decidedAt: number | null;
}

export interface SlashCommandOption {
  name: string;
  label: string;
  category: 'ovis' | 'native' | 'custom' | 'skill';
  argsHint?: string;
  insertOnly?: boolean;
  sourcePath?: string;
}

export interface AgyQuotaBucket {
  id: string;
  name: string;
  window: string;
  remainingPercent: number;
  resetTime?: string;
}

export interface AgyQuotaGroup {
  name: string;
  buckets: AgyQuotaBucket[];
}

export interface AgyQuotaReport {
  nodeId: string;
  groups: AgyQuotaGroup[];
  updatedAt: number;
}

export interface PenguinGroupConfig {
  name: string;
  baseUrl: string;
  clientType: string;
  hasApiKey: boolean;
  apiKeyPreview: string;
}

export interface AgentConfigData {
  nodeId: string;
  agent: AgentType;
  configPath: string;
  baseUrl: string;
  hasApiKey: boolean;
  apiKeyPreview: string;
  model: string;
  oneM?: boolean;
  rawSlotModel?: string;
  wireApi?: string;
  reasoningEffort?: string;
  provider?: string;
  clientType?: string;
  useExperimentalToken?: boolean;
  hasOfficialAuth?: boolean;
  apiKeyEnvKey?: 'ANTHROPIC_AUTH_TOKEN' | 'ANTHROPIC_API_KEY';
  claudeModels?: {
    sonnet?: string;
    opus?: string;
    haiku?: string;
  };
  penguinGroups?: PenguinGroupConfig[];
  penguinModels?: Array<{ provider: string; modelId: string; isDefault?: boolean }>;
  note?: string;
}

export interface AgentConfigUpdateInput {
  baseUrl?: string;
  apiKey?: string;
  clearApiKey?: boolean;
  profileId?: string;
  model?: string;
  oneM?: boolean;
  wireApi?: string;
  reasoningEffort?: string;
  provider?: string;
  clientType?: string;
  useExperimentalToken?: boolean;
  apiKeyEnvKey?: 'ANTHROPIC_AUTH_TOKEN' | 'ANTHROPIC_API_KEY';
  claudeModels?: {
    sonnet?: string;
    opus?: string;
    haiku?: string;
  };
}

export interface AgentProfileExtra {
  provider?: string;
  wireApi?: string;
  reasoningEffort?: string;
  useExperimentalToken?: boolean;
  clientType?: string;
  apiKeyEnvKey?: 'ANTHROPIC_AUTH_TOKEN' | 'ANTHROPIC_API_KEY';
  claudeModels?: {
    sonnet?: string;
    opus?: string;
    haiku?: string;
  };
}

export interface AgentConfigProfileView {
  id: string;
  name: string;
  agent: string;
  baseUrl: string;
  hasApiKey: boolean;
  apiKeyPreview: string;
  model: string;
  oneM: boolean;
  extra: AgentProfileExtra;
  createdAt: number;
  updatedAt: number;
}

export type HubSkillSource = 'manual' | 'github' | 'node';

export interface HubSkillSummary {
  id: string;
  name: string;
  description: string;
  source: HubSkillSource;
  sourceRef: string;
  defaultEnabled: boolean;
  files: string[];
  hash: string;
  updatedAt: number;
}

export interface HubSkillRecord extends HubSkillSummary {
  content: string;
}

export interface RemoteDiscoveredSkill {
  id: string;
  name: string;
  description: string;
  remoteDir: string;
  sourceLabel: string;
}

export interface ProjectConfigData {
  nodeId: string;
  cwd: string;
  resolvedCwd: string;
  agentsMdFile: string;
  agentsMdPath: string;
  agentsMdExists: boolean;
  agentsMdContent: string;
  rulesVersion: string;
  claudeMdExists: boolean;
  claudeMdSynced: boolean;
  enabledSkills: string[];
  disabledSkills: string[];
  effectiveSkills: string[];
}

export interface TerminalSessionSummary {
  id: string;
  nodeId: string;
  nodeName: string;
  cwd: string;
  title: string;
  cols: number;
  rows: number;
  status: 'connecting' | 'running' | 'exited' | 'error';
  exitCode?: number | null;
  error?: string | null;
  createdAt: number;
  lastActiveAt: number;
}

export interface GitWorktreeInfo {
  path: string;
  head: string;
  branch: string | null;
  detached: boolean;
  isMain: boolean;
  isBare: boolean;
  locked: boolean;
  prunable: boolean;
  dirtyCount: number;
}

export interface GitWorktreeListResponse {
  nodeId: string;
  cwd: string;
  isGitRepo: boolean;
  repoRoot: string;
  mainRepoRoot: string;
  currentBranch: string | null;
  currentPath: string;
  defaultWorktreeBase: string;
  branches: string[];
  worktrees: GitWorktreeInfo[];
}

export interface GitDiffSummary {
  nodeId: string;
  cwd: string;
  isGitRepo: boolean;
  branch: string | null;
  stagedCount: number;
  unstagedCount: number;
  untrackedCount: number;
  statusLines: string[];
  statText: string;
  diffText: string;
  truncated: boolean;
}

export interface DeploySourceCandidate {
  label: string;
  path: string;
  branch: string | null;
  commit: string | null;
  dirtyCount: number;
  isWorktree?: boolean;
}

export interface PreviewInstanceStatus {
  running: boolean;
  pid: number | null;
  port: number;
  url: string;
  sourceDir: string;
  branch: string | null;
  commit: string | null;
  startedAt: number | null;
  healthy: boolean;
}

export interface DeployJobState {
  status: 'idle' | 'building' | 'syncing' | 'restarting' | 'waiting_idle' | 'done' | 'error';
  action: 'preview' | 'deploy' | 'rollback' | null;
  sourceDir: string;
  startedAt: number | null;
  finishedAt: number | null;
  logs: string[];
  error: string | null;
  frontendOnly?: boolean;
  needsRefresh?: boolean;
  canRollback: boolean;
  backupMeta: { createdAt: number; commit: string | null } | null;
}

export interface HubDeployOverview {
  hubRoot: string;
  currentPort: number;
  isPreviewInstance: boolean;
  defaultSourceDir: string;
  sourceCandidates: DeploySourceCandidate[];
  liveCommit: string | null;
  activeRuns: { streamingMessages: number; runningDelegations: number };
  preview: PreviewInstanceStatus;
  job: DeployJobState;
}

export type ClashMode = 'rule' | 'global' | 'direct';

export interface ClashProxyGroup {
  name: string;
  type: string;
  now: string;
  all: string[];
  delayMap: Record<string, number | null>;
}

export interface ClashOverview {
  available: boolean;
  transport: 'unix' | 'http' | 'none';
  version: string | null;
  error: string | null;
  mixedPort: number;
  allowLan: boolean;
  mode: ClashMode | null;
  tunEnabled: boolean;
  systemProxySupported: boolean;
  systemProxyEnabled: boolean;
  proxyActive: boolean;
  groups: ClashProxyGroup[];
}

export interface ProxyDelayResult {
  target: string;
  delayMs: number | null;
  error?: string;
}

export interface ProxyConnectivityResult {
  ok: boolean;
  httpCode: number;
  latencyMs: number;
  proxyUrl: string;
  error?: string;
}
