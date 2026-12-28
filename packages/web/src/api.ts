import type {
  AgentConfigData,
  AgentConfigProfileView,
  AgentConfigUpdateInput,
  AgentProfileExtra,
  AgentType,
  AgyQuotaReport,
  ApprovalRecord,
  ChatAttachment,
  ChatHistoryPage,
  ChatMessageRecord,
  ConversationRecord,
  DelegationPage,
  DelegationRecord,
  DelegationSummary,
  GitDiffSummary,
  GitWorktreeInfo,
  GitWorktreeListResponse,
  ClashMode,
  ClashOverview,
  HubDeployOverview,
  ProxyConnectivityResult,
  ProxyDelayResult,
  HubSkillRecord,
  HubSkillSummary,
  MentionRef,
  ModelOption,
  NativeChildSummary,
  NodeRecord,
  PermissionMode,
  ProjectConfigData,
  RemoteDirEntry,
  RemoteDiscoveredSkill,
  RemoteSessionMessage,
  RemoteSessionSummary,
  SlashCommandOption,
  TerminalSessionSummary,
  WorkspaceNote,
  WorkspaceRecord,
  StudyOverview,
  StudyAction,
  StudyRun,
  SchedulingCandidate,
  SchedulingRequirements,
  TaskGraphPlan,
} from '@agenthub/shared';

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {};
  if (init?.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(url, {
    ...init,
    headers: { ...headers, ...(init?.headers as Record<string, string> | undefined) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw Object.assign(new Error(data?.error || `HTTP ${res.status}`), { status: res.status, data });
  }
  return data as T;
}

export const api = {
  getHubPubkey: () =>
    req<{
      pubKey: string;
      oneLiner: string;
      commands?: { linux: string; macos: string; windows: string; windowsAdmin: string };
    }>('/api/hub/pubkey'),
  quickConnectNode: (body: { target: string; password?: string; name?: string; tags?: string[] }) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25_000);
    return req<{
      node: NodeRecord;
      discovered: {
        hostname?: string;
        memTotalMb?: number;
        cores?: number;
        hasGpu?: boolean;
        agents?: string[];
      };
    }>('/api/nodes/quick-connect', {
      method: 'POST',
      body: JSON.stringify(body),
      signal: controller.signal,
    }).finally(() => clearTimeout(timer));
  },

  listNodes: () => req<{ nodes: NodeRecord[] }>('/api/nodes'),
  schedulerCandidates: (requirements: SchedulingRequirements = {}) => {
    const query = new URLSearchParams();
    if (requirements.agent) query.set('agent', requirements.agent);
    if (requirements.model) query.set('model', requirements.model);
    if (requirements.cwd) query.set('cwd', requirements.cwd);
    if (requirements.requiredTags?.length) query.set('requiredTags', requirements.requiredTags.join(','));
    if (requirements.excludedTags?.length) query.set('excludedTags', requirements.excludedTags.join(','));
    if (requirements.nodeIds?.length) query.set('nodeIds', requirements.nodeIds.join(','));
    if (requirements.minFreeMemMb !== undefined) query.set('minFreeMemMb', String(requirements.minFreeMemMb));
    if (requirements.minCpuCores !== undefined) query.set('minCpuCores', String(requirements.minCpuCores));
    if (requirements.requireGpu) query.set('requireGpu', '1');
    return req<{
      requirements: SchedulingRequirements;
      selected: SchedulingCandidate | null;
      candidates: SchedulingCandidate[];
    }>(`/api/scheduler/candidates${query.toString() ? `?${query}` : ''}`);
  },
  patchNode: (id: string, body: { name?: string; tags?: string[]; agents?: string[]; maxConcurrency?: number | null; lowMemoryMode?: boolean; isolated?: boolean }) =>
    req<{ node: NodeRecord }>(`/api/nodes/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  discoverNode: (id: string) =>
    req<{ node: NodeRecord; discovered: { agents: string[]; memTotalMb: number } }>(
      `/api/nodes/${encodeURIComponent(id)}/discover`,
      { method: 'POST' },
    ),
  probeNode: (id: string) => req<{ node: NodeRecord }>(`/api/nodes/${encodeURIComponent(id)}/probe`, { method: 'POST' }),
  listNodeModels: (id: string, agent: AgentType, refresh = false) =>
    req<{ models: ModelOption[]; live: boolean; cached?: boolean }>(
      `/api/nodes/${encodeURIComponent(id)}/models?agent=${encodeURIComponent(agent)}${refresh ? '&refresh=1' : ''}`,
    ),
  getAgentConfig: (id: string, agent: AgentType) =>
    req<{ config: AgentConfigData }>(
      `/api/nodes/${encodeURIComponent(id)}/agent-config?agent=${encodeURIComponent(agent)}`,
    ),
  updateAgentConfig: (id: string, body: { agent: AgentType } & AgentConfigUpdateInput) =>
    req<{ config: AgentConfigData }>(
      `/api/nodes/${encodeURIComponent(id)}/agent-config`,
      { method: 'PUT', body: JSON.stringify(body) },
    ),
  fetchAgentConfigModels: (
    id: string,
    body: { agent: AgentType; baseUrl?: string; apiKey?: string; profileId?: string; provider?: string },
  ) =>
    req<{ models: ModelOption[]; sourceUrl: string }>(
      `/api/nodes/${encodeURIComponent(id)}/agent-config/fetch-models`,
      { method: 'POST', body: JSON.stringify(body) },
    ),
  snapshotAgentProfile: (id: string, body: { agent: AgentType; name?: string; provider?: string }) =>
    req<{ profile: AgentConfigProfileView; profiles: AgentConfigProfileView[] }>(
      `/api/nodes/${encodeURIComponent(id)}/agent-config/snapshot-profile`,
      { method: 'POST', body: JSON.stringify(body) },
    ),
  listAgentProfiles: () =>
    req<{ profiles: AgentConfigProfileView[]; favorites: Record<string, string[]> }>('/api/agent-profiles'),
  saveAgentProfile: (body: {
    id?: string;
    name: string;
    agent: string;
    baseUrl: string;
    apiKey?: string;
    clearApiKey?: boolean;
    model: string;
    oneM?: boolean;
    sourceNodeId?: string;
    extra?: AgentProfileExtra;
  }) =>
    req<{ profile: AgentConfigProfileView; profiles: AgentConfigProfileView[] }>('/api/agent-profiles', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  deleteAgentProfile: (id: string) =>
    req<{ ok: boolean; profiles: AgentConfigProfileView[] }>(`/api/agent-profiles/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  applyAgentProfile: (id: string, nodeId: string) =>
    req<{ config: AgentConfigData; profile: AgentConfigProfileView }>(
      `/api/agent-profiles/${encodeURIComponent(id)}/apply`,
      { method: 'POST', body: JSON.stringify({ nodeId }) },
    ),
  addFavoriteModel: (agent: string, model: string) =>
    req<{ favorites: Record<string, string[]> }>('/api/agent-favorites', {
      method: 'POST',
      body: JSON.stringify({ agent, model }),
    }),
  listTerminals: () => req<{ terminals: TerminalSessionSummary[] }>('/api/terminals'),
  createTerminal: (body: { nodeId: string; cwd?: string; cols?: number; rows?: number; title?: string }) =>
    req<{ terminal: TerminalSessionSummary }>('/api/terminals', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  reconnectTerminal: (id: string, body?: { cols?: number; rows?: number }) =>
    req<{ terminal: TerminalSessionSummary }>(`/api/terminals/${encodeURIComponent(id)}/reconnect`, {
      method: 'POST',
      body: JSON.stringify(body || {}),
    }),
  cdTerminal: (id: string, cwd: string) =>
    req<{ terminal: TerminalSessionSummary }>(`/api/terminals/${encodeURIComponent(id)}/cd`, {
      method: 'POST',
      body: JSON.stringify({ cwd }),
    }),
  closeTerminal: (id: string) =>
    req<{ ok: boolean; id: string }>(`/api/terminals/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
    removeFavoriteModel: (agent: string, model: string) =>
    req<{ favorites: Record<string, string[]> }>('/api/agent-favorites', {
      method: 'DELETE',
      body: JSON.stringify({ agent, model }),
    }),
  listNodeCommands: (id: string, agent: AgentType, cwd = '~', refresh = false) =>
    req<{ commands: SlashCommandOption[]; cached?: boolean }>(
      `/api/nodes/${encodeURIComponent(id)}/commands?agent=${encodeURIComponent(agent)}&cwd=${encodeURIComponent(cwd)}${
        refresh ? '&refresh=1' : ''
      }`,
    ),
  getNodeQuota: (id: string, refresh = false) =>
    req<{ quota: AgyQuotaReport; cached?: boolean }>(
      `/api/nodes/${encodeURIComponent(id)}/quota${refresh ? '?refresh=1' : ''}`,
    ),
  listRemoteDir: (nodeId: string, dirPath = '~') =>
    req<{ current: string; parent: string; entries: RemoteDirEntry[] }>(
      `/api/nodes/${encodeURIComponent(nodeId)}/ls?path=${encodeURIComponent(dirPath)}`,
    ),
  readRemoteFile: (nodeId: string, filePath: string) =>
    req<{ path: string; content: string }>(
      `/api/nodes/${encodeURIComponent(nodeId)}/file?path=${encodeURIComponent(filePath)}`,
    ),
  listRemoteHistory: (nodeId: string, agent: AgentType, limit = 30) =>
    req<{ sessions: RemoteSessionSummary[] }>(
      `/api/nodes/${encodeURIComponent(nodeId)}/history?agent=${encodeURIComponent(agent)}&limit=${limit}`,
    ),
  readRemoteHistorySession: (nodeId: string, agent: AgentType, sessionId: string, sourcePath?: string) =>
    req<{ session: RemoteSessionSummary; messages: RemoteSessionMessage[] }>(
      `/api/nodes/${encodeURIComponent(nodeId)}/history/${encodeURIComponent(sessionId)}?agent=${encodeURIComponent(agent)}${
        sourcePath ? `&sourcePath=${encodeURIComponent(sourcePath)}` : ''
      }`,
    ),
  importRemoteHistorySession: (
    nodeId: string,
    sessionId: string,
    body: {
      agent: AgentType;
      title?: string;
      cwd?: string;
      model?: string;
      sourcePath?: string;
      asCopy?: boolean;
    },
  ) =>
    req<{ conversation: ConversationRecord; messages: ChatMessageRecord[]; syncedExisting: boolean }>(
      `/api/nodes/${encodeURIComponent(nodeId)}/history/${encodeURIComponent(sessionId)}/import`,
      { method: 'POST', body: JSON.stringify(body) },
    ),
  deleteNode: (id: string) => req<{ ok: boolean }>(`/api/nodes/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  listWorkspaces: () => req<{ workspaces: WorkspaceRecord[] }>('/api/workspaces'),
  openLocalStudy: (path: string) =>
    req<{ workspace: WorkspaceRecord; progress: StudyOverview }>('/api/workspaces/learning',
      { method: 'POST', body: JSON.stringify({ path }) }),
  setLearning: (id: string, enabled: boolean) =>
    req<{ workspace: WorkspaceRecord; progress: StudyOverview | null }>(`/api/workspaces/${encodeURIComponent(id)}/learning`,
      { method: 'PATCH', body: JSON.stringify({ enabled }) }),
  studyOverview: (id: string) =>
    req<{ progress: StudyOverview | null }>(`/api/workspaces/${encodeURIComponent(id)}/learning`),
  setTutor: (id: string, profileId: string | null) =>
    req<{ progress: StudyOverview }>(`/api/workspaces/${encodeURIComponent(id)}/learning/tutor`,
      { method: 'PATCH', body: JSON.stringify({ profileId }) }),
  runPythonAnswer: (id: string, source: string, stdin: string, signal: AbortSignal) =>
    req<{ result: StudyRun }>('/api/chats/' + encodeURIComponent(id) + '/learning/python',
      { method: 'POST', signal, body: JSON.stringify({ source, stdin }) }),
  runExercise: (id: string, key: string, source: string, signal: AbortSignal) =>
    req<{ result: StudyRun }>(`/api/workspaces/${encodeURIComponent(id)}/learning/run`,
      { method: 'POST', signal, body: JSON.stringify({ key, source }) }),
  createWorkspace: (body: { name?: string; nodeId: string; path: string; defaultAgent?: AgentType; learning?: boolean }) =>
    req<{ workspace: WorkspaceRecord }>('/api/workspaces', { method: 'POST', body: JSON.stringify(body) }),
  deleteWorkspace: (id: string, deleteNotes = false) =>
    req<{ ok: boolean }>(`/api/workspaces/${encodeURIComponent(id)}${deleteNotes ? '?deleteNotes=1' : ''}`, { method: 'DELETE' }),
  listWorkspaceNotes: (id: string) =>
    req<{ notes: WorkspaceNote[] }>(`/api/workspaces/${encodeURIComponent(id)}/notes`, { signal: AbortSignal.timeout?.(15_000) }),
  saveWorkspaceNote: (id: string, { id: noteId, title, content, version }: WorkspaceNote) =>
    req<{ note: WorkspaceNote }>(`/api/workspaces/${encodeURIComponent(id)}/notes/${encodeURIComponent(noteId)}`, {
      method: 'PUT', body: JSON.stringify({ title, content, version }), signal: AbortSignal.timeout?.(15_000),
    }),
  deleteWorkspaceNote: (id: string, note: WorkspaceNote) =>
    req<{ ok: boolean }>(`/api/workspaces/${encodeURIComponent(id)}/notes/${encodeURIComponent(note.id)}?version=${note.version}`,
      { method: 'DELETE', signal: AbortSignal.timeout?.(15_000) }),

  listChats: () => req<{ conversations: ConversationRecord[]; runningChatIds?: string[] }>('/api/chats'),
  createChat: (body: {
    title?: string;
    workspaceId?: string | null;
    nodeId?: string;
    agent?: AgentType;
    model?: string;
    cwd?: string;
    permissionMode?: PermissionMode;
    pinned?: boolean;
    reasoningEffort?: string;
  }) => req<{ conversation: ConversationRecord }>('/api/chats', { method: 'POST', body: JSON.stringify(body) }),
  updateChat: (
    id: string,
    body: {
      title?: string;
      workspaceId?: string | null;
      nodeId?: string;
      agent?: AgentType;
      model?: string;
      cwd?: string;
      permissionMode?: PermissionMode;
      pinned?: boolean;
      reasoningEffort?: string;
      clearSession?: boolean;
    },
  ) =>
    req<{ conversation: ConversationRecord }>(`/api/chats/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  deleteChat: (id: string) => req<{ ok: boolean }>(`/api/chats/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  getChatMessages: (id: string, page?: { limit?: number; before?: string; index?: boolean }) => {
    const query = new URLSearchParams();
    if (page?.limit) query.set('limit', String(page.limit));
    if (page?.before) query.set('before', page.before);
    if (page?.index) query.set('index', '1');
    const suffix = query.toString() ? `?${query.toString()}` : '';
    return req<{
      conversation: ConversationRecord;
      messages: ChatMessageRecord[];
      hasMore?: boolean;
      nextBefore?: string | null;
      earlierPages?: ChatHistoryPage[];
      nativeChildIndex?: NativeChildSummary[];
      delegationIndex?: DelegationSummary[];
    }>(`/api/chats/${encodeURIComponent(id)}/messages${suffix}`);
  },
  sendMessage: (
    id: string,
    body: {
      requestId?: string;
      learning?: boolean;
      studyAction?: StudyAction;
      pythonAnswer?: boolean;
      content: string;
      attachments?: ChatAttachment[];
      mentions?: MentionRef[];
      nodeId?: string;
      agent?: AgentType;
      model?: string;
      cwd?: string;
      reasoningEffort?: string;
    },
  ) =>
    req<{ userMessage: ChatMessageRecord; assistantMessage: ChatMessageRecord }>(
      `/api/chats/${encodeURIComponent(id)}/messages`,
      { method: 'POST', body: JSON.stringify(body) },
    ),
  renewUploads: (urls: string[]) =>
    req<{ renewed: number }>('/api/uploads/renew', { method: 'POST', body: JSON.stringify({ urls }) }),
  uploadImage: (body: { name?: string; mimeType: string; dataBase64: string }) =>
    req<{ attachment: ChatAttachment }>('/api/uploads/image', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  uploadFile: async (file: File): Promise<{ attachment: ChatAttachment }> => {
    const qs = new URLSearchParams({
      name: file.name || 'attachment',
      mime: file.type || 'application/octet-stream',
    });
    const res = await fetch(`/api/uploads/file?${qs.toString()}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: file,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error((data as { error?: string }).error || `HTTP ${res.status}`);
    }
    return data as { attachment: ChatAttachment };
  },
  cancelQueuedRun: (id: string, messageId: string) =>
    req<{ message?: ChatMessageRecord }>(`/api/chats/${encodeURIComponent(id)}/abort`, {
      method: 'POST', body: JSON.stringify({ messageId }),
    }),
  abortChat: (id: string) => req<{ ok: boolean }>(`/api/chats/${encodeURIComponent(id)}/abort`, { method: 'POST' }),
  rollbackChat: (id: string, messageId: string, keepTarget = true) =>
    req<{ conversation: ConversationRecord; messages: ChatMessageRecord[] }>(
      `/api/chats/${encodeURIComponent(id)}/rollback`,
      { method: 'POST', body: JSON.stringify({ messageId, keepTarget }) },
    ),
  branchChat: (id: string, messageId: string, title?: string) =>
    req<{ conversation: ConversationRecord; messages: ChatMessageRecord[] }>(
      `/api/chats/${encodeURIComponent(id)}/branch`,
      { method: 'POST', body: JSON.stringify({ messageId, title }) },
    ),
  editRerunMessage: (id: string, msgId: string, content: string) =>
    req<{ conversation: ConversationRecord; messages: ChatMessageRecord[] }>(
      `/api/chats/${encodeURIComponent(id)}/messages/${encodeURIComponent(msgId)}/edit-rerun`,
      { method: 'POST', body: JSON.stringify({ content }) },
    ),
  regenerateMessage: (id: string, msgId: string) =>
    req<{ conversation: ConversationRecord; messages: ChatMessageRecord[] }>(
      `/api/chats/${encodeURIComponent(id)}/messages/${encodeURIComponent(msgId)}/regenerate`,
      { method: 'POST', body: JSON.stringify({}) },
    ),

  listApprovals: (conversationId?: string) =>
    req<{ approvals: ApprovalRecord[] }>(
      `/api/approvals${conversationId ? `?conversationId=${encodeURIComponent(conversationId)}` : ''}`,
    ),
  decideApproval: (id: string, decision: 'allow_once' | 'allow_always' | 'deny', note?: string) =>
    req<{ ok: boolean; approval: ApprovalRecord }>(`/api/approvals/${encodeURIComponent(id)}/decide`, {
      method: 'POST',
      body: JSON.stringify({ decision, ...(note ? { note } : {}) }),
    }),

  // Central Hub Skill Library & Per-Project AGENTS.md / Skills
  listSkills: () => req<{ skills: HubSkillSummary[] }>('/api/skills'),
  getSkill: (id: string) => req<{ skill: HubSkillRecord }>(`/api/skills/${encodeURIComponent(id)}`),
  createSkill: (body: { id: string; name?: string; description?: string; content: string; defaultEnabled?: boolean }) =>
    req<{ skill: HubSkillRecord }>('/api/skills', { method: 'POST', body: JSON.stringify(body) }),
  updateSkill: (id: string, body: { name?: string; description?: string; content?: string; defaultEnabled?: boolean }) =>
    req<{ skill: HubSkillRecord }>(`/api/skills/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  deleteSkill: (id: string) =>
    req<{ ok: boolean }>(`/api/skills/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  importSkillsFromGitHub: (url: string) =>
    req<{ imported: HubSkillSummary[] }>('/api/skills/import-github', {
      method: 'POST',
      body: JSON.stringify({ url }),
    }),
  discoverNodeSkills: (nodeId: string) =>
    req<{ skills: RemoteDiscoveredSkill[] }>(`/api/nodes/${encodeURIComponent(nodeId)}/skills/discover`),
  importSkillFromNode: (body: { nodeId: string; remoteDir: string; id?: string }) =>
    req<{ skill: HubSkillRecord }>('/api/skills/import-node', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  syncSkillToNodes: (id: string, body?: { nodeIds?: string[]; force?: boolean }) =>
    req<{ results: Array<{ nodeId: string; nodeName: string; ok: boolean; error?: string }> }>(
      `/api/skills/${encodeURIComponent(id)}/sync`,
      { method: 'POST', body: JSON.stringify(body || {}) },
    ),

  getProjectConfig: (nodeId: string, cwd: string) =>
    req<{ config: ProjectConfigData; skills: HubSkillSummary[] }>(
      `/api/projects/config?nodeId=${encodeURIComponent(nodeId)}&cwd=${encodeURIComponent(cwd || '~')}`,
    ),
  updateProjectAgentsMd: (body: {
    nodeId: string;
    cwd: string;
    content: string;
    version: string;
    filename?: 'AGENTS.md' | 'AGENT.md';
    syncClaudeMd?: boolean;
  }) =>
    req<{ config: ProjectConfigData }>('/api/projects/agents-md', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  updateProjectSkills: (body: {
    nodeId: string;
    cwd: string;
    enabledSkills: string[];
    disabledSkills: string[];
    syncNow?: boolean;
  }) =>
    req<{ config: ProjectConfigData }>('/api/projects/skills', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),

  listDelegations: () => req<{ delegations: DelegationRecord[] }>('/api/delegations?active=1&limit=200'),
  getChatDelegations: (chatId: string, options: {
    childId?: string;
    kind: 'chat' | 'ssh'; q: string; nodeId: string | null; before?: string; focus?: string;
    status: 'all' | 'running' | 'queued' | 'done' | 'error' | 'stopped';
  }, signal?: AbortSignal) => {
    const { kind, before, focus, q, nodeId, status } = options;
    const query = new URLSearchParams({ limit: '50', kind });
    if (options.childId) query.set('childId', options.childId);
    if (before) query.set('before', before);
    if (focus) query.set('focus', focus);
    if (nodeId) query.set('nodeId', nodeId);
    if (status !== 'all') query.set('status', status === 'queued' ? 'running' : status);
    if (q) {
      query.set('q', q);
      if (!before) query.set('index', '1');
    }
    return req<DelegationPage & { focus?: DelegationRecord }>(
      `/api/chats/${encodeURIComponent(chatId)}/delegations?${query}`, { signal });
  },
  stopDelegation: (id: string) =>
    req<{ ok: boolean; delegation: DelegationRecord }>(`/api/delegations/${encodeURIComponent(id)}/stop`, {
      method: 'POST',
    }),

  resetDelegationSessions: (chatId: string) =>
    req<{ ok: boolean; cleared: number }>(
      `/api/chats/${encodeURIComponent(chatId)}/delegations/reset-sessions`,
      { method: 'POST' },
    ),

  sendDelegationMessage: (
    chatId: string,
    body: {
      targetNodeId: string;
      targetAgent: AgentType;
      prompt: string;
      cwd?: string;
      model?: string;
      reasoningEffort?: string;
      childId?: string;
      newSession?: boolean;
      notifyPrimary?: boolean;
      requestId: string;
    },
  ) =>
    req<{ ok: boolean; delegation: DelegationRecord }>(
      `/api/chats/${encodeURIComponent(chatId)}/delegations/message`,
      { method: 'POST', body: JSON.stringify(body) },
    ),

  handoffDelegationToPrimary: (chatId: string, delegationId: string) =>
    req<{ ok: boolean; queued?: boolean; alreadyHandedOff?: boolean }>(
      `/api/chats/${encodeURIComponent(chatId)}/delegations/${encodeURIComponent(delegationId)}/handoff`,
      { method: 'POST', body: JSON.stringify({}) },
    ),

  listTaskGraphPlans: (chatId: string) =>
    req<{ plans: TaskGraphPlan[] }>(`/api/chats/${encodeURIComponent(chatId)}/task-plans`),
  createTaskGraphPlan: (chatId: string, body: {
    title: string;
    parentMessageId?: string;
    autoStart?: boolean;
    nodes: Array<{
      id: string;
      title?: string;
      prompt: string;
      targetNodeId: string;
      targetAgent?: AgentType;
      cwd?: string;
      model?: string;
      dependsOn?: string[];
      condition?: { taskId: string; status: 'done' | 'error' | 'skipped' | 'blocked' } | null;
    }>;
  }) => req<{ plan: TaskGraphPlan }>(`/api/chats/${encodeURIComponent(chatId)}/task-plans`, {
    method: 'POST', body: JSON.stringify(body),
  }),
  startTaskGraphPlan: (id: string) =>
    req<{ plan: TaskGraphPlan }>(`/api/task-plans/${encodeURIComponent(id)}/start`, { method: 'POST' }),
  stopTaskGraphPlan: (id: string) =>
    req<{ plan: TaskGraphPlan }>(`/api/task-plans/${encodeURIComponent(id)}/stop`, { method: 'POST' }),

  // Git Worktree & Diff (per node / cwd)
  checkGitRepository: (nodeId: string, cwd: string, signal: AbortSignal) =>
    req<{ isGitRepo: boolean }>(
      `/api/nodes/${encodeURIComponent(nodeId)}/git/repository?cwd=${encodeURIComponent(cwd)}`, { signal },
    ),
  listGitWorktrees: (nodeId: string, cwd = '~') =>
    req<GitWorktreeListResponse>(
      `/api/nodes/${encodeURIComponent(nodeId)}/git/worktrees?cwd=${encodeURIComponent(cwd || '~')}`,
    ),
  createGitWorktree: (
    nodeId: string,
    body: {
      cwd: string;
      branch: string;
      baseRef?: string;
      targetPath?: string;
      useExistingBranch?: boolean;
    },
  ) =>
    req<{ created: GitWorktreeInfo; state: GitWorktreeListResponse }>(
      `/api/nodes/${encodeURIComponent(nodeId)}/git/worktrees`,
      { method: 'POST', body: JSON.stringify(body) },
    ),
  removeGitWorktree: (
    nodeId: string,
    body: {
      cwd: string;
      worktreePath: string;
      force?: boolean;
      deleteBranch?: boolean;
    },
  ) =>
    req<{ state: GitWorktreeListResponse }>(
      `/api/nodes/${encodeURIComponent(nodeId)}/git/worktrees`,
      { method: 'DELETE', body: JSON.stringify(body) },
    ),
  getGitDiff: (nodeId: string, cwd = '~') =>
    req<GitDiffSummary>(
      `/api/nodes/${encodeURIComponent(nodeId)}/git/diff?cwd=${encodeURIComponent(cwd || '~')}`,
    ),

  // Preview (:8788) & Safe Live Deploy (:8787)
  getHubHealth: () =>
    req<{ ok: boolean; publicUrl: string; port?: number; isPreviewInstance?: boolean; now: number }>('/api/health'),
  getDeployStatus: () => req<HubDeployOverview>('/api/hub/deploy/status'),
  startPreview: (body?: { sourceDir?: string; build?: boolean; gitPull?: boolean; resetDb?: boolean }) =>
    req<HubDeployOverview>('/api/hub/preview/start', {
      method: 'POST',
      body: JSON.stringify(body || {}),
    }),
  stopPreview: () =>
    req<HubDeployOverview>('/api/hub/preview/stop', {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  deployLive: (body?: { sourceDir?: string; gitPull?: boolean }) =>
    req<HubDeployOverview>('/api/hub/deploy', {
      method: 'POST',
      body: JSON.stringify(body || {}),
    }),
  cancelDeployWait: () =>
    req<HubDeployOverview>('/api/hub/deploy/cancel-wait', {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  rollbackDeploy: () =>
    req<HubDeployOverview>('/api/hub/deploy/rollback', {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  // Deployment Host (3090) Clash Verge / Mihomo Proxy Master Controls
  getProxyStatus: () => req<ClashOverview>('/api/proxy/status'),
  setProxyPower: (enabled: boolean) =>
    req<ClashOverview>('/api/proxy/power', {
      method: 'POST',
      body: JSON.stringify({ enabled }),
    }),
  setProxyTun: (enabled: boolean) =>
    req<ClashOverview>('/api/proxy/tun', {
      method: 'PATCH',
      body: JSON.stringify({ enabled }),
    }),
  setSystemProxy: (enabled: boolean) =>
    req<ClashOverview>('/api/proxy/system-proxy', {
      method: 'PATCH',
      body: JSON.stringify({ enabled }),
    }),
  setProxyMode: (mode: ClashMode) =>
    req<ClashOverview>('/api/proxy/mode', {
      method: 'PATCH',
      body: JSON.stringify({ mode }),
    }),
  selectProxyGroupNode: (group: string, name: string) =>
    req<ClashOverview>('/api/proxy/group', {
      method: 'PUT',
      body: JSON.stringify({ group, name }),
    }),
  testProxyDelay: (target: string) =>
    req<ProxyDelayResult>('/api/proxy/delay', {
      method: 'POST',
      body: JSON.stringify({ target }),
    }),
  testHostProxyConnectivity: () =>
    req<ProxyConnectivityResult>('/api/proxy/test', {
      method: 'POST',
      body: JSON.stringify({}),
    }),
};
