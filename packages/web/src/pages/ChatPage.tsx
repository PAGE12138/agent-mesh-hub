import { isComposing } from '../lib/keyboard';
import { collectToolActivity } from '../lib/activity';
import { useShallow } from 'zustand/react/shallow';
import { lazy, memo, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowUp,
  ArrowUpRight,
  AtSign,
  BookOpen,
  ChevronDown,
  Copy,
  FileCode2,
  FileText,
  GitBranch,
  GraduationCap,
  Loader2,
  MessagesSquare,
  Network,
  NotebookPen,
  PanelLeftOpen,
  Paperclip,
  Play,
  Shield,
  ShieldCheck,
  Sigma,
  Slash,
  Square,
  TerminalSquare,
  X,
} from 'lucide-react';
import { LOCAL_STUDY_NODE, type AgentType, type ApprovalRecord, type ChatAttachment, type ChatMessageRecord, type DelegationSummary, type MentionRef, type PastedTextBlock, type PermissionMode, type SlashCommandOption } from '@agenthub/shared';
import { api } from '../api';
import type { StudyAction, StudyOverview } from '@agenthub/shared';
import { composeOutgoingContent, dispatchQueueHead, submitChatMessage } from '../lib/chat-delivery';
import { uploadDraftFiles } from '../lib/draft-uploads';
import { conversationMarkdown } from '../lib/conversation-markdown';
import { EMPTY_DRAFT, MAX_ATTACHMENTS, restoreQueuedDraft, syncQueues, useAppStore } from '../store';
import { ChatToolsMenu, type ChatTool } from '../components/ChatToolsMenu';
import { collectCodexChildren } from '../components/CodexChildList';
import { AgentPickerPopover } from '../components/AgentPickerPopover';
import { ModelPickerPopover } from '../components/ModelPickerPopover';
import { ReasoningEffortPopover } from '../components/ReasoningEffortPopover';
import { AgyQuotaPopover } from '../components/AgyQuotaPopover';
import { FolderPickerPopover, type FolderPickerProps } from '../components/FolderPickerPopover';
import {
  AssistantMessageBlock,
  UserMessageBlock,
  formatCharCount,
  formatFileSize,
  isImageAttachment,
} from '../components/ChatMessageBlocks';
import type { PreviewArtifact } from '../lib/preview-doc';

const loadTerminalPanel = () => import('../components/TerminalPanel').then(m => m.TerminalPanel);
const loadWorkspaceNotes = () => import('../components/WorkspaceNotes').then(m => m.WorkspaceNotes);
const AgentPythonPanel = lazy(() => import('../components/AgentPythonPanel').then(m => ({ default: m.AgentPythonPanel })));
const StudyPanel = lazy(() => import('../components/StudyPanel').then(m => ({ default: m.StudyPanel })));
const TutorPicker = lazy(() => import('../components/TutorPicker').then(m => ({ default: m.TutorPicker })));
const ArtifactPreviewModal = lazy(() =>
  import('../components/ArtifactPreviewModal').then((m) => ({ default: m.ArtifactPreviewModal })),
);
const ProjectConfigModal = lazy(() =>
  import('../components/ProjectConfigModal').then((m) => ({ default: m.ProjectConfigModal })),
);
const WorktreeModal = lazy(() =>
  import('../components/WorktreeModal').then((m) => ({ default: m.WorktreeModal })),
);
import { ChatTimeline, type TimelineHandle } from '../components/ChatTimeline';
import { TokenUsageSummary } from '../components/TokenUsageSummary';
import { MentionCascadeMenu, type MentionSelection } from '../components/MentionCascadeMenu';
import { SlashCommandMenu } from '../components/SlashCommandMenu';
import { SheepLogo } from '../components/SheepLogo';
import { Button, Modal, useBackdropClose, useEscapeKey } from '../components/ui/primitives';
import { useDeferredPanel } from '../lib/use-deferred-panel';
import { copyToClipboard } from '../lib/clipboard';
import { deriveTokenUsageSummary } from '../lib/token-usage';

const PASTE_CHIP_MIN_CHARS = 600;
const PASTE_CHIP_MIN_LINES = 12;
const EMPTY_DELEGATIONS: DelegationSummary[] = [];
const EMPTY_APPROVALS: ApprovalRecord[] = [];

function htmlTableToMarkdown(table: Element): string {
  const trs = Array.from(table.querySelectorAll('tr'));
  if (trs.length === 0) return '';
  const rows = trs.map((tr) =>
    Array.from(tr.querySelectorAll('th, td')).map((cell) =>
      (cell.textContent || '').replace(/\s+/g, ' ').trim().replace(/\|/g, '\\|'),
    ),
  );
  const maxCols = Math.max(...rows.map((r) => r.length));
  if (maxCols === 0) return '';
  const normalized = rows.map((r, idx) => {
    if (idx === 0 && r.length === maxCols - 1) return ['', ...r];
    while (r.length < maxCols) r.push('');
    return r;
  });
  const header = `| ${normalized[0].join(' | ')} |`;
  const sep = `| ${Array(maxCols).fill('---').join(' | ')} |`;
  const body = normalized.slice(1).map((r) => `| ${r.join(' | ')} |`);
  return `\n${[header, sep, ...body].join('\n')}\n`;
}

function convertPastedHtmlWithTables(html: string): string | null {
  if (!/<table[\s>]/i.test(html)) return null;
  try {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const tables = Array.from(doc.body.querySelectorAll('table'));
    if (tables.length === 0) return null;
    for (const t of tables) {
      const mdTable = htmlTableToMarkdown(t);
      const pre = doc.createTextNode(`\n${mdTable}\n`);
      t.replaceWith(pre);
    }
    const blockTags = new Set(['P', 'DIV', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE']);
    const walk = (node: Node): string => {
      if (node.nodeType === Node.TEXT_NODE) return node.textContent || '';
      if (node.nodeType !== Node.ELEMENT_NODE) return '';
      const el = node as Element;
      if (el.tagName === 'BR') return '\n';
      const inner = Array.from(el.childNodes).map(walk).join('');
      return blockTags.has(el.tagName) ? `${inner}\n\n` : inner;
    };
    return walk(doc.body)
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  } catch {
    return null;
  }
}

function ChatLoading() {
  return (
    <div role="status" className="flex items-center justify-center py-24 text-xs text-zinc-500">
      <Loader2 className="mr-2 h-4 w-4 animate-spin text-zinc-400" />
      <span>加载对话...</span>
    </div>
  );
}

export const ChatPage = memo(function ChatPage({
  onOpenConnect,
  onOpenHistory,
  onOpenSkills,
  onOpenMobileMenu,
}: {
  onOpenConnect: () => void;
  onOpenHistory?: (nodeId?: string, agent?: AgentType) => void;
  onOpenSkills?: () => void;
  onOpenMobileMenu?: () => void;
}) {
  const {
    bootstrapped, loadingChat, loadFailed, sseConnected, nodes, workspaces, activeConv, activeChatId,
    activeMessages, messagePage, running, waiting, queue, queuePaused, sendingId, activeDraft, uploadingFiles, commandsCache, meshDrawerOpen,
  } = useAppStore(useShallow(s => ({
    bootstrapped: s.bootstrapped, loadingChat: s.loadingChat, loadFailed: s.loadFailed, sseConnected: s.sseConnected,
    nodes: s.nodes, workspaces: s.workspaces, activeChatId: s.activeChatId,
    activeConv: s.conversations.find(c => c.id === s.activeChatId),
    activeMessages: s.activeChatId ? s.messagesByChat[s.activeChatId] : undefined,
    messagePage: s.activeChatId ? s.messagePagesByChat[s.activeChatId] : undefined,
    running: s.activeChatId && s.runningChatIds[s.activeChatId],
    waiting: s.activeChatId ? s.waitingChats[s.activeChatId] : undefined,
    queue: s.activeChatId ? s.queuedByChat[s.activeChatId] : undefined,
    sendingId: s.activeChatId ? s.sendingByChat[s.activeChatId] : undefined,
    queuePaused: Boolean(s.activeChatId && s.queuePausedByChat[s.activeChatId]),
    uploadingFiles: Boolean(s.uploadsByChat[s.activeChatId || '__new__']),
    activeDraft: s.draftsByChat[s.activeChatId || '__new__'] ?? EMPTY_DRAFT,
    commandsCache: s.commandsCache, meshDrawerOpen: s.meshDrawerOpen,
  })));
  const chatDelegations = useAppStore(useShallow(s => s.delegationIndex ?? s.delegations.filter(d => d.conversationId === s.activeChatId)));
  const chatApprovals = useAppStore(useShallow(s => s.approvals.filter(a => a.conversationId === s.activeChatId)));
  const {
    refreshAll, setChatDraft, loadNodeCommands, setMeshDrawerOpen, openDelegationDrawer,
    createNewChat, setActiveChatId, loadOlderMessages, setMessagesLocal, upsertMessageLocal, acceptSentTurn,
    removeQueuedMessage, setQueuePaused, upsertConversationLocal, showToast,
  } = useAppStore.getState();

  const draftKey = activeChatId || '__new__';
  const input = activeDraft.text;
  const pendingAttachments = activeDraft.attachments;
  const pastedBlocks = activeDraft.pastedBlocks;

  const setInput = useCallback(
    (val: string | ((prev: string) => string), targetKey: string = draftKey) => {
      setChatDraft(targetKey, (prev) => ({
        ...prev,
        text: typeof val === 'function' ? val(prev.text) : val,
      }));
    },
    [draftKey, setChatDraft],
  );
  const removeAttachment = (id: string) => {
    setChatDraft(draftKey, prev => ({ ...prev, attachments: prev.attachments.filter(a => a.id !== id) }));
  };
  const setPastedBlocks = useCallback(
    (
      val: PastedTextBlock[] | ((prev: PastedTextBlock[]) => PastedTextBlock[]),
      targetKey: string = draftKey,
    ) => {
      setChatDraft(targetKey, (prev) => ({
        ...prev,
        pastedBlocks: typeof val === 'function' ? val(prev.pastedBlocks) : val,
      }));
    },
    [draftKey, setChatDraft],
  );

  const hasLoadedChatMessages = !activeChatId || activeMessages !== undefined;
  const isLoadingInitialView = !bootstrapped || (Boolean(activeChatId) && !hasLoadedChatMessages);
  const messages = activeMessages ?? [];
  const chatQueue = queue ?? [];
  const streamingMsg = messages.find((m) => m.status === 'streaming') || null;
  const isStreaming = Boolean(waiting || streamingMsg || running);
  const canDispatch = !!activeConv && !loadingChat && !loadFailed && !isLoadingInitialView && sseConnected;

  const defaultNode =
    nodes.find((n) => n.status === 'online' && n.agents.includes('agy')) ||
    nodes.find((n) => n.status === 'online') ||
    nodes[0];

  const [draftNodeId, setDraftNodeId] = useState(defaultNode?.id || '');
  const [draftAgent, setDraftAgent] = useState<AgentType>((defaultNode?.agents[0] as AgentType) || 'agy');
  const [draftModel, setDraftModel] = useState('');
  const [draftCwd, setDraftCwd] = useState('~');
  const [draftWorkspaceId, setDraftWorkspaceId] = useState<string | null>(null);
  const [draftPermissionMode, setDraftPermissionMode] = useState<PermissionMode>('auto');
  const [draftReasoningEffort, setDraftReasoningEffort] = useState<string>('');
  const [previewArtifact, setPreviewArtifact] = useState<PreviewArtifact | null>(null);
  const [projectConfigOpen, setProjectConfigOpen] = useState(false);
  const [worktreeOpen, setWorktreeOpen] = useState(false);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [runningTerminals, setRunningTerminals] = useState(0);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isComposing(e) && e.ctrlKey && !e.altKey && !e.shiftKey && e.code === 'Backquote') {
        e.preventDefault();
        setTerminalOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const [lightboxImage, setLightboxImage] = useState<ChatAttachment | null>(null);
  const lightboxBackdropClose = useBackdropClose(() => setLightboxImage(null));
  const [editingPasteId, setEditingPasteId] = useState<string | null>(null);
  const [editingPasteDraft, setEditingPasteDraft] = useState('');
  const [confirmAction, setConfirmAction] = useState<{
    kind: 'rollback' | 'regenerate';
    messageId: string;
  } | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [showScrollDown, setShowScrollDown] = useState(false);
  const timelineRef = useRef<TimelineHandle>(null);
  const dragDepthRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const slashToggleBtnRef = useRef<HTMLButtonElement | null>(null);
  const creatingChat = useRef(false);

  useEscapeKey(Boolean(lightboxImage), () => setLightboxImage(null));

  const selectedNodeId = activeConv?.nodeId || draftNodeId || defaultNode?.id || '';
  const selectedAgent = activeConv?.agent || draftAgent;
  const selectedModel = activeConv ? activeConv.model : draftModel;
  const selectedCwd = (activeConv ? activeConv.cwd : draftCwd).trim() || '~';
  const selectedWorkspaceId = activeChatId ? activeConv?.workspaceId ?? null : draftWorkspaceId;
  const study = workspaces.find(w => w.id === selectedWorkspaceId && w.learning);
  const localStudy = study?.nodeId === LOCAL_STUDY_NODE;
  const [notesId, setNotesId] = useState<string | null>(null);
  const closeNotes = useCallback(() => setNotesId(null), []);
  const notesVisible = study?.id === notesId;
  const WorkspaceNotes = useDeferredPanel(notesVisible, loadWorkspaceNotes, closeNotes);
  const [overview, setOverview] = useState<StudyOverview | null>(null);
  const [progressOpen, setProgressOpen] = useState(false);
  const [tutorOpen, setTutorOpen] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const [studySending, setStudySending] = useState(false);
  const quizKey = overview?.quiz?.key;
  const exerciseKey = overview?.exercises[0]?.key;
  const resumePractice = overview?.exercises.some(t => !t.done && (t.id === '随堂题' ||
    overview.phase === 'ASSIGNING' || overview.phase === 'REVIEWING'));
  const [pythonChat, setPythonChat] = useState<string | null>(null);
  const pythonVisible = !!study && !localStudy && !!activeConv && pythonChat === activeConv.id;
  const panelVisible = !!(panelOpen && localStudy && study && overview && (quizKey || exerciseKey));
  useEffect(() => {
    setNotesId(null);
    setPythonChat(null);
    setProgressOpen(false);
    setTutorOpen(false);
    setPanelOpen(false);
    setOverview(null);
    if (localStudy) {
      setSlashQuery(null);
      setMentionQuery(null);
      setTerminalOpen(false);
      setWorktreeOpen(false);
      setProjectConfigOpen(false);
    }
  }, [localStudy, study?.id]);
  useEffect(() => {
    if (quizKey || (exerciseKey && overview?.phase === 'ASSIGNING')) setPanelOpen(true);
    else if (overview?.phase === 'DAILY_REPORT') setPanelOpen(false);
    else if (overview?.exercises[0]?.id === '随堂题' && window.matchMedia('(min-width: 1024px)').matches) setPanelOpen(true);
  }, [quizKey, exerciseKey, overview?.phase]);
  const lastMessage = messages.at(-1);
  useEffect(() => {
    let stale = false;
    if (!localStudy) { setOverview(null); return; }
    if (!isStreaming) void api.studyOverview(study.id).then(({ progress }) => {
      if (!stale) setOverview(progress);
    }).catch(err => { if (!stale) { setOverview(null); showToast(err.message); } });
    return () => { stale = true; };
  }, [localStudy, study, activeChatId, lastMessage?.id, isStreaming, showToast]);
  const selectedPermissionMode: PermissionMode = activeConv?.permissionMode || draftPermissionMode;
  const selectedReasoningEffort = activeConv ? activeConv.reasoningEffort || '' : draftReasoningEffort;

  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [slashQuery, setSlashQuery] = useState<string | null>(null);
  const [slashIndex, setSlashIndex] = useState(0);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const cmdCacheKey = `${selectedNodeId}:${selectedAgent}:${selectedCwd || '~'}`;
  const cmdCacheEntry = commandsCache[cmdCacheKey];
  const filteredSlashCommands = useMemo<SlashCommandOption[]>(() => {
    const all = cmdCacheEntry?.commands || [];
    if (slashQuery === null) return all;
    const q = slashQuery.trim().toLowerCase();
    if (!q) return all;
    return all.filter(
      (c) => c.name.toLowerCase().includes(q) || c.label.toLowerCase().includes(q),
    );
  }, [cmdCacheEntry?.commands, slashQuery]);

  useEffect(() => {
    if (!localStudy && slashQuery !== null && selectedNodeId) {
      void loadNodeCommands(selectedNodeId, selectedAgent, selectedCwd || '~');
    }
  }, [localStudy, slashQuery, selectedNodeId, selectedAgent, selectedCwd, loadNodeCommands]);

  useEffect(() => {
    setSlashIndex(0);
  }, [slashQuery, selectedNodeId, selectedAgent]);

  const delegationsByMsgId = useMemo(() => {
    const map = new Map<string, DelegationSummary[]>();
    for (const d of chatDelegations) {
      if (!d.parentMessageId) continue;
      const arr = map.get(d.parentMessageId);
      if (arr) arr.push(d);
      else map.set(d.parentMessageId, [d]);
    }
    return map;
  }, [chatDelegations]);

  const approvalsByMsgId = useMemo(() => {
    const map = new Map<string, ApprovalRecord[]>();
    for (const a of chatApprovals) {
      if (!a.messageId) continue;
      const arr = map.get(a.messageId);
      if (arr) arr.push(a);
      else map.set(a.messageId, [a]);
    }
    return map;
  }, [chatApprovals]);

  // Reset transient overlays & resize textarea whenever switching conversations
  useLayoutEffect(() => {
    setShowScrollDown(false);
    setMentionQuery(null);
    setSlashQuery(null);
    setEditingPasteId(null);
    setConfirmAction(null);
    const ta = textareaRef.current;
    if (ta) {
      ta.style.height = 'auto';
      ta.style.height = `${Math.min(ta.scrollHeight, 220)}px`;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeChatId]);

  const handleSelectAgent = async (nodeId: string, agent: AgentType) => {
    const switchingNode = nodeId !== selectedNodeId;
    const nodeWs = workspaces.find((w) => w.nodeId === nodeId);
    const nextCwd = switchingNode ? nodeWs?.path || '~' : selectedCwd;
    const nextWsId = switchingNode ? nodeWs?.id || null : selectedWorkspaceId;

    setDraftNodeId(nodeId);
    setDraftAgent(agent);
    setDraftModel('');
    setDraftCwd(nextCwd);
    setDraftWorkspaceId(nextWsId);

    if (activeConv) {
      try {
        const { conversation } = await api.updateChat(activeConv.id, {
          nodeId,
          agent,
          model: '',
          ...(switchingNode ? { cwd: nextCwd, workspaceId: nextWsId } : {}),
        });
        upsertConversationLocal(conversation);
        showToast(`已切换 -> ${nodeId} / ${agent}（目录：${nextCwd}）`);
      } catch (err) {
        showToast(`切换失败: ${(err as Error).message}`);
      }
    }
  };

  const handleSelectModel = async (model: string) => {
    setDraftModel(model);
    if (activeConv) {
      try {
        const { conversation } = await api.updateChat(activeConv.id, { model });
        upsertConversationLocal(conversation);
        showToast(model ? `已切换模型：${model}` : '已恢复远端默认模型');
      } catch (err) {
        showToast(`模型切换失败: ${(err as Error).message}`);
      }
      return;
    }
    showToast(model ? `已切换模型：${model}` : '已恢复远端默认模型');
  };

  const handleSelectReasoningEffort = async (effort: string) => {
    setDraftReasoningEffort(effort);
    if (activeConv) {
      try {
        const { conversation } = await api.updateChat(activeConv.id, { reasoningEffort: effort });
        upsertConversationLocal(conversation);
      } catch (err) {
        showToast(`推理强度切换失败: ${(err as Error).message}`);
        return;
      }
    }
    showToast(effort ? `思考推理强度已设为 ${effort}` : '思考推理强度已恢复默认');
  };

  const handleTogglePermissionMode = async () => {
    const next: PermissionMode = selectedPermissionMode === 'ask' ? 'auto' : 'ask';
    setDraftPermissionMode(next);
    if (activeConv) {
      try {
        const { conversation } = await api.updateChat(activeConv.id, { permissionMode: next });
        upsertConversationLocal(conversation);
      } catch (err) {
        showToast(`权限模式切换失败: ${(err as Error).message}`);
        return;
      }
    }
    showToast(
      next === 'ask'
        ? '已开启审批确认模式：Agent 执行敏感命令或跨机操作时会在网页端弹窗等待你批准'
        : '已切换为自动执行模式：Agent 将自动放行常规工具操作',
    );
  };

  const handleSaveCwd = async (nextCwd: string, workspaceId: string | null = null) => {
    const clean = nextCwd.trim() || '~';
    if (activeConv) {
      try {
        const { conversation } = await api.updateChat(activeConv.id, { cwd: clean, workspaceId });
        upsertConversationLocal(conversation);
      } catch (err) {
        showToast(`目录更新失败: ${(err as Error).message}`);
        return;
      }
    } else {
      setDraftNodeId(selectedNodeId);
      setDraftCwd(clean);
      setDraftWorkspaceId(workspaceId);
    }
    showToast(`工作目录已更新为 ${clean}`);
  };

  const handleSelectWorkspace = async (ws: (typeof workspaces)[number]) => {
    setDraftWorkspaceId(ws.id);
    setDraftNodeId(ws.nodeId);
    setDraftAgent(ws.defaultAgent);
    setDraftCwd(ws.path);
    setDraftModel('');
    if (activeConv) {
      try {
        const { conversation } = await api.updateChat(activeConv.id, {
          workspaceId: ws.id,
          nodeId: ws.nodeId,
          agent: ws.defaultAgent,
          cwd: ws.path,
          model: '',
        });
        upsertConversationLocal(conversation);
      } catch (err) {
        showToast(`切换工作区失败: ${(err as Error).message}`);
        return;
      }
    }
    showToast(`已切换工作区：${ws.name} (${ws.path})`);
  };

  const handleRollback = async (messageId: string, keepTarget = true) => {
    if (!activeConv) return;
    try {
      const res = await api.rollbackChat(activeConv.id, messageId, keepTarget);
      upsertConversationLocal(res.conversation);
      setMessagesLocal(activeConv.id, res.messages);
      showToast('已回滚历史对话到此处（后续对话将基于此上下文继续）');
    } catch (err) {
      showToast(`回滚失败: ${(err as Error).message}`);
    }
  };

  const handleBranch = async (messageId: string) => {
    if (!activeConv) return;
    try {
      const res = await api.branchChat(activeConv.id, messageId);
      upsertConversationLocal(res.conversation);
      setMessagesLocal(res.conversation.id, res.messages);
      await setActiveChatId(res.conversation.id);
      showToast(`已创建新对话分支：${res.conversation.title}`);
    } catch (err) {
      showToast(`分支创建失败: ${(err as Error).message}`);
    }
  };

  const handleEditRerun = async (messageId: string, nextContent: string) => {
    if (!activeConv) return;
    try {
      const res = await api.editRerunMessage(activeConv.id, messageId, nextContent);
      upsertConversationLocal(res.conversation);
      setMessagesLocal(activeConv.id, res.messages);
      showToast('已更新该条消息并重新运行');
    } catch (err) {
      showToast(`重跑失败: ${(err as Error).message}`);
      throw err;
    }
  };

  const handleRegenerate = async (messageId: string) => {
    if (!activeConv) return;
    try {
      const res = await api.regenerateMessage(activeConv.id, messageId);
      upsertConversationLocal(res.conversation);
      setMessagesLocal(activeConv.id, res.messages);
      showToast('正在重新生成回复...');
    } catch (err) {
      showToast(`重新生成失败: ${(err as Error).message}`);
    }
  };

  const handleInputChange = (val: string) => {
    setInput(val);
    if (localStudy) return;
    const cursor = textareaRef.current?.selectionStart ?? val.length;
    const before = val.slice(0, cursor);
    const leadingSlashM = before.match(/^\/([^\s]*)$/);
    if (leadingSlashM) {
      setSlashQuery(leadingSlashM[1]);
      setMentionQuery(null);
      return;
    }
    const inlineSlashM = before.match(/\s\/([a-zA-Z0-9._-]*)$/);
    if (inlineSlashM) {
      setSlashQuery(inlineSlashM[1]);
      setMentionQuery(null);
      return;
    }
    setSlashQuery(null);

    const m = before.match(/(?:^|\s)@([^\s]*)$/);
    if (m) {
      setMentionQuery(m[1]);
    } else {
      setMentionQuery(null);
    }
  };

  const readMarkdown = async () => {
    if (!activeConv) return;
    try {
      const device = nodes.find(node => node.id === activeConv.nodeId)?.name || activeConv.nodeId;
      return await conversationMarkdown(activeConv, device);
    } catch (error) {
      showToast(`读取完整对话失败: ${(error as Error).message}`);
    }
  };

  const copyConversationMarkdown = async () => {
    if (!activeConv || messages.length === 0) {
      showToast('当前对话暂无可复制的消息');
      return;
    }
    const markdown = await readMarkdown();
    if (!markdown) return;
    const ok = await copyToClipboard(markdown);
    showToast(ok ? '已复制当前对话 Markdown' : '复制失败，请手动选中复制');
  };

  const tryExecuteOvisSlashCommand = async (rawText: string): Promise<boolean> => {
    const match = rawText.trim().match(/^(\/[a-zA-Z0-9._-]+)(?:\s+([\s\S]*))?$/);
    if (!match) return false;
    const cmd = match[1].toLowerCase();
    const arg = (match[2] || '').trim();

    if (cmd === '/clear') {
      if (!activeConv) {
        showToast('当前尚无已建立的远端会话');
        return true;
      }
      try {
        const { conversation } = await api.updateChat(activeConv.id, { clearSession: true });
        upsertConversationLocal(conversation);
        showToast('已重置远端上下文记忆，下条消息将以新会话开始');
      } catch (err) {
        showToast(`重置失败: ${(err as Error).message}`);
      }
      return true;
    }

    if (cmd === '/rename') {
      if (!activeConv) {
        showToast('请先发起对话后再重命名');
        return true;
      }
      if (!arg) {
        showToast('用法：/rename <新标题>');
        return true;
      }
      try {
        const { conversation } = await api.updateChat(activeConv.id, { title: arg.slice(0, 60) });
        upsertConversationLocal(conversation);
        showToast(`已重命名为：${conversation.title}`);
      } catch (err) {
        showToast(`重命名失败: ${(err as Error).message}`);
      }
      return true;
    }

    if (cmd === '/cwd') {
      if (!arg) {
        showToast('用法：/cwd <目录路径>');
        return true;
      }
      await handleSaveCwd(arg);
      return true;
    }

    if (cmd === '/model') {
      await handleSelectModel(arg);
      return true;
    }

    if (cmd === '/mode') {
      await handleTogglePermissionMode();
      return true;
    }

    if (cmd === '/history') {
      onOpenHistory?.(selectedNodeId, selectedAgent);
      return true;
    }

    if (cmd === '/export') {
      if (!activeConv || messages.length === 0) {
        showToast('当前对话暂无可导出的消息');
        return true;
      }
      const markdown = await readMarkdown();
      if (!markdown) return true;
      const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const safeFile = activeConv.title.replace(/[\\/:*?"<>|]+/g, '_').slice(0, 48) || 'conversation';
      a.download = `${safeFile}.md`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast(`已导出 ${safeFile}.md`);
      return true;
    }

    return false;
  };

  const selectSlashCommand = (cmd: SlashCommandOption) => {
    setSlashQuery(null);
    const el = textareaRef.current;
    const cursor = el?.selectionStart ?? input.length;
    const before = input.slice(0, cursor);
    const after = input.slice(cursor);
    const isStartOfInput = /^\/[^\s]*$/.test(before);
    // Standalone Ovis built-in commands without required args execute immediately at start of input
    if (isStartOfInput && cmd.category === 'ovis' && !cmd.insertOnly) {
      setInput('');
      if (el) el.style.height = 'auto';
      void tryExecuteOvisSlashCommand(cmd.name);
      return;
    }
    const replaced = before.replace(/(^|\s)\/[^\s]*$/, `$1${cmd.name} `);
    const next = replaced + after;
    setInput(next);
    setTimeout(() => {
      if (el) {
        el.focus();
        el.setSelectionRange(replaced.length, replaced.length);
      }
    }, 0);
  };

  const triggerSlashButton = () => {
    if (slashQuery !== null) {
      setSlashQuery(null);
      return;
    }
    const needsSpace = input.length > 0 && !/\s$/.test(input);
    const next = `${input}${needsSpace ? ' ' : ''}/`;
    setInput(next);
    setSlashQuery('');
    setMentionQuery(null);
    if (selectedNodeId) {
      void loadNodeCommands(selectedNodeId, selectedAgent, selectedCwd || '~', true);
    }
    setTimeout(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(next.length, next.length);
      }
    }, 0);
  };

  const insertMention = (sel: MentionSelection) => {
    const el = textareaRef.current;
    const cursor = el?.selectionStart ?? input.length;
    const before = input.slice(0, cursor);
    const after = input.slice(cursor);
    const replaced = before.replace(/@([^\s]*)$/, `${sel.token} `);
    setInput(replaced + after);
    setMentionQuery(null);
    setTimeout(() => {
      if (el) {
        el.focus();
        el.setSelectionRange(replaced.length, replaced.length);
      }
    }, 0);
  };

  const triggerAtButton = () => {
    const needsSpace = input.length > 0 && !input.endsWith(' ');
    const next = `${input}${needsSpace ? ' ' : ''}@`;
    setInput(next);
    setMentionQuery('');
    setTimeout(() => textareaRef.current?.focus(), 0);
  };

  const addPastedTextBlock = (rawText: string) => {
    const lineCount = rawText.split(/\r?\n/).length;
    const block: PastedTextBlock = {
      id: `paste-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      text: rawText,
      lines: lineCount,
      chars: rawText.length,
      createdAt: Date.now(),
    };
    setPastedBlocks((prev) => [...prev, block]);
  };

  const uploadFiles = (files: File[]) => {
    if (localStudy) { showToast('请在答题区粘贴代码或直接作答'); return; }
    return uploadDraftFiles(draftKey, files);
  };

  const queueHeadId = chatQueue[0]?.id;
  const pendingConfirmation = chatQueue[0]?.awaitingConfirmation;
  const visibleQueue = sendingId ? chatQueue.filter(item => item.id !== sendingId) : chatQueue;

  const sendHead = useCallback((chatId: string, id: string, retry = false) => {
    void dispatchQueueHead(chatId, id, retry).then(sent => {
      if (sent && useAppStore.getState().activeChatId === chatId) timelineRef.current?.scrollToBottom();
    }).catch(err => {
      if (syncQueues().queuedByChat[chatId]?.[0]?.id !== id) return;
      setQueuePaused(chatId, true);
      showToast(`已暂停队列 · ${(err as Error).message}`);
    });
  }, [setQueuePaused, showToast]);

  useEffect(() => {
    if (activeChatId && canDispatch && !isStreaming && !queuePaused && queueHeadId && !sendingId && !pendingConfirmation) {
      sendHead(activeChatId, queueHeadId);
    }
  }, [activeChatId, canDispatch, isStreaming, queuePaused, queueHeadId, sendingId, pendingConfirmation, sendHead]);

  // Quick actions and submissions leave any unfinished chat question intact.
  const sendStudy = async (value: string | StudyAction) => {
    if (!localStudy || !activeConv || isStreaming || studySending || !canDispatch) return;
    if (typeof value === 'string' && (overview?.quiz || value === '继续练习')) { setPanelOpen(true); return; }
    if (value === '针对卡点复练') value = { kind: 'targeted' };
    if (!overview?.tutor && typeof value === 'string' && !overview?.hasPlan) {
      setTutorOpen(true);
      return;
    }
    setStudySending(true);
    try {
      timelineRef.current?.scrollToBottom();
      const res = await api.sendMessage(activeConv.id, {
        requestId: 'study-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2),
        learning: true, content: typeof value === 'string' ? value : '',
        studyAction: typeof value !== 'string' ? value : undefined,
      });
      acceptSentTurn(res);
      if (typeof value !== 'string' && (value.kind === 'quiz' || !window.matchMedia('(min-width: 1024px)').matches)) {
        setPanelOpen(false);
      }
    } catch (err) { showToast((err as Error).message); }
    finally { setStudySending(false); }
  };

  const handleSend = async () => {
    if (loadingChat || !bootstrapped || loadFailed) return;
    if (localStudy && overview && !overview.tutor && !overview.hasPlan && !overview.quiz) {
      setTutorOpen(true);
      return;
    }
    const typedText = input.trim();
    if (selectedAgent === 'codex' && /^\/parallel(?:\s+--commit)?$/i.test(typedText)) {
      showToast('请在 /parallel 后填写任务目标');
      return;
    }
    const goalMatch = typedText.match(/^\/goal(?:\s+([\s\S]*))?$/i);
    const goalText = goalMatch?.[1]?.trim();
    if (goalMatch && !goalText) {
      showToast('请在 /goal 后填写本次任务目标');
      return;
    }
    const composedText = composeOutgoingContent(typedText, pastedBlocks, selectedAgent);
    if ((!composedText && pendingAttachments.length === 0) || useAppStore.getState().uploadsByChat[draftKey]) return;
    setSlashQuery(null);
    if (!localStudy && typedText.startsWith('/') && !goalText && pendingAttachments.length === 0 && pastedBlocks.length === 0) {
      const handled = await tryExecuteOvisSlashCommand(typedText);
      if (handled) {
        setInput('');
        if (textareaRef.current) textareaRef.current.style.height = 'auto';
        return;
      }
    }
    if (!localStudy && nodes.length === 0) {
      onOpenConnect();
      return;
    }

    let chatId = activeConv?.id;
    if (!chatId) {
      if (creatingChat.current) return;
      creatingChat.current = true;
      try {
        const created = await createNewChat({
          workspaceId: selectedWorkspaceId,
          nodeId: selectedNodeId,
          agent: selectedAgent,
          model: selectedModel,
          cwd: selectedCwd,
          permissionMode: selectedPermissionMode,
          reasoningEffort: selectedReasoningEffort,
        });
        if (!created) return;
        chatId = created.id;
      } catch (err) {
        showToast(`创建对话失败 · ${(err as Error).message}`);
        return;
      } finally {
        creatingChat.current = false;
      }
    }

    const attachmentsToSend = [...pendingAttachments];
    const blocksToSend = [...pastedBlocks];
    const mentions: MentionRef[] = [];
    const mentionRegex = /@([a-zA-Z0-9._-]+)(?:\/(agy|claude|codex|penguin))?(?:#([^\s，。！？,]+))?/g;
    for (const m of composedText.matchAll(mentionRegex)) {
      const found = nodes.find((n) => n.id === m[1] || n.name === m[1]);
      if (found) {
        const ag = (m[2] as AgentType | undefined) || (found.agents[0] as AgentType) || 'agy';
        const mod = m[3]?.trim() || undefined;
        if (!mentions.some((x) => x.nodeId === found.id && x.agent === ag && (x.model || '') === (mod || ''))) {
          mentions.push({
            nodeId: found.id,
            nodeName: found.name,
            agent: ag,
            ...(mod ? { model: mod } : {}),
            token: m[0],
          });
        }
      }
    }

    const requestId = 'q-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
    const outgoing = {
      learning: !!study,
      id: requestId, content: typedText, attachments: attachmentsToSend, pastedBlocks: blocksToSend,
      mentions, nodeId: selectedNodeId, agent: selectedAgent, model: selectedModel, cwd: selectedCwd,
      reasoningEffort: selectedReasoningEffort, createdAt: Date.now(),
    };
    if (textareaRef.current) textareaRef.current.style.height = 'auto';
    setMentionQuery(null);
    timelineRef.current?.scrollToBottom();
    await submitChatMessage(chatId, outgoing, draftKey, activeDraft);
  };

  const handleAbort = async () => {
    if (!activeConv) return;
    if (syncQueues().queuedByChat[activeConv.id]?.length) setQueuePaused(activeConv.id, true);
    if (waiting) {
      try {
        const { message } = await api.cancelQueuedRun(activeConv.id, waiting.messageId);
        if (message) upsertMessageLocal(message);
      } catch (err) {
        showToast(`取消失败 · ${(err as Error).message}`);
      }
      return;
    }
    const prevMsgs = useAppStore.getState().messagesByChat[activeConv.id] || [];
    // Optimistically stop spinner immediately before server roundtrip returns
    setMessagesLocal(
      activeConv.id,
      prevMsgs.map((m) =>
        m.status === 'streaming'
          ? {
              ...m,
              status: 'error',
              error: m.content ? null : '已手动停止运行',
              steps: m.steps.map((st) => (st.status === 'running' ? { ...st, status: 'error' } : st)),
            }
          : m,
      ),
      true,
    );
    try {
      await api.abortChat(activeConv.id);
      const { messages: fresh } = await api.getChatMessages(activeConv.id);
      setMessagesLocal(activeConv.id, fresh);
      showToast('已停止当前 Agent 及远端派发任务');
    } catch (err) {
      setMessagesLocal(activeConv.id, prevMsgs, true);
      showToast(`停止失败: ${(err as Error).message}`);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (isComposing(e.nativeEvent)) return;
    if (slashQuery !== null) {
      if (e.key === 'Escape') {
        e.preventDefault();
        setSlashQuery(null);
        return;
      }
      if (filteredSlashCommands.length > 0) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          setSlashIndex((i) => (i + 1) % filteredSlashCommands.length);
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          setSlashIndex((i) => (i - 1 + filteredSlashCommands.length) % filteredSlashCommands.length);
          return;
        }
        if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
          e.preventDefault();
          selectSlashCommand(filteredSlashCommands[slashIndex] || filteredSlashCommands[0]);
          return;
        }
      }
    }
    if (mentionQuery !== null && e.key === 'Escape') {
      e.preventDefault();
      setMentionQuery(null);
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSend();
    }
  };

  const peerNode = nodes.find((n) => n.id !== selectedNodeId) || nodes[0];
  const peerMention = peerNode ? `@${peerNode.id}/${peerNode.agents[0] || 'agy'}` : '@node/agy';
  const starterCards = localStudy ? [
    { icon: Play, title: overview?.phase === 'QUIZZING' ? '继续测评' : '开始上课', desc: overview?.hasPlan ? overview.step : '从学习目标开始', prompt: '继续学习' },
    { icon: FileCode2, title: resumePractice ? '继续练习' : '出一道练习', desc: overview?.pending.length ? `${overview.pending.length} 项待办` : '独立作答', prompt: resumePractice ? '继续练习' : '布置一道配套练习' },
    { icon: Sigma, title: '当日测评', desc: overview?.lastScore != null ? `上次 ${overview.lastScore} 分` : '独立作答', prompt: '今天结束，请测试我' },
  ] : study ? [
    { icon: Play, title: '开始学习', desc: '先了解目标和基础，再安排小步练习', prompt: '我想开始学习，请先问我的目标、基础和可用时间，再给我一个学习计划。' },
    { icon: FileCode2, title: '讲解当前项目', desc: '让 Agent 阅读当前目录并带我理解代码', prompt: '请先阅读当前工作目录的文件结构和主要代码，告诉我这个项目应该先学会什么。' },
    { icon: Sigma, title: '做一道练习', desc: '边讲边做，代码和答题都可以', prompt: '请围绕当前项目出一道由浅入深的练习题，先不要直接给答案。' },
  ] : [
    {
      icon: Network,
      title: '跨设备联合巡检',
      desc: `让当前 Agent 派发任务给 ${peerMention} 并汇总对比表`,
      prompt: `请先检查当前服务器状态，再通过 SSH 分派给 ${peerMention} 检查它的内存与系统负载，最后输出一张 Markdown 对比表。`,
    },
    {
      icon: FileCode2,
      title: '交互式 SVG / HTML',
      desc: '输出纯 SVG 动画或 HTML 并在对话中实时预览',
      prompt: '请用纯 SVG+CSS 动画写一段优雅的太阳系行星公转动画代码（直接用 ```svg 代码块输出），让我实时预览。',
    },
    {
      icon: Sigma,
      title: '公式推导与代码',
      desc: '支持 KaTeX 行内/块级公式、表格与高亮',
      prompt: '请推导标准 Attention 公式 $$\\text{Attention}(Q,K,V)=\\text{softmax}\\left(\\frac{QK^T}{\\sqrt{d_k}}\\right)V$$ 中除以 $\\sqrt{d_k}$ 的方差原因，并给一段 Python 示例。',
    },
  ];

  const showSlashMenu = slashQuery !== null && nodes.length > 0 &&
    (input.trimStart().startsWith('/') || filteredSlashCommands.length > 0);
  const showMentionMenu = mentionQuery !== null && nodes.length > 0;
  const childSessions = useMemo(() => {
    const continued = new Set(chatDelegations.map(row => row.childId));
    return collectCodexChildren(activeMessages, messagePage?.nativeChildIndex).filter(child => !continued.has(child.key));
  }, [activeMessages, chatDelegations, messagePage?.nativeChildIndex]);
  const runningChildren = childSessions.filter(child => child.status === 'running' || child.status === 'pending').length;
  const waitingPeers = useAppStore(state => state.waitingPeers);
  const { mesh, children } = useMemo(() => collectToolActivity(chatDelegations, waitingPeers), [chatDelegations, waitingPeers]);
  const childCount = childSessions.length + children.count;
  const pendingChatApprovals = chatApprovals.filter((a) => a.status === 'pending');

  const tokenUsage = useMemo(
    () => deriveTokenUsageSummary(messages, selectedAgent, selectedModel, streamingMsg),
    [messages, selectedAgent, selectedModel, streamingMsg],
  );

  const handleCopyUserMsg = useCallback(
    (text: string) => {
      void copyToClipboard(text).then((ok) =>
        showToast(ok ? '已复制该条消息' : '复制失败，请手动选中复制'),
      );
    },
    [showToast],
  );

  const handleCopyAssistantMsg = useCallback(
    async (text: string, html?: string) => {
      const ok = await copyToClipboard(text, html);
      showToast(ok ? (html ? '已复制正文和公式' : '已复制完整 Markdown 输出') : '复制失败，请手动选中复制');
      return ok;
    },
    [showToast],
  );

  const handleEditRerunStable = useCallback(
    (msgId: string, nextText: string) => handleEditRerun(msgId, nextText),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeConv?.id],
  );

  const handleBranchStable = useCallback(
    (msgId: string) => {
      void handleBranch(msgId);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeConv?.id],
  );

  const handleRollbackConfirm = useCallback((msgId: string) => {
    setConfirmAction({ kind: 'rollback', messageId: msgId });
  }, []);

  const handleRegenerateConfirm = useCallback((msgId: string) => {
    setConfirmAction({ kind: 'regenerate', messageId: msgId });
  }, []);

  const handleAbortStable = useCallback(() => {
    void handleAbort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeConv?.id, chatQueue.length, waiting?.messageId]);

  const handleRetryStalledStable = useCallback(
    (msg: ChatMessageRecord) => {
      const hasTools = msg.steps.some((st) => st.kind === 'tool' || st.kind === 'delegation');
      void (async () => {
        await handleAbort();
        if (hasTools && activeConv) {
          await api.sendMessage(activeConv.id, {
            content: '上一轮响应超时中断，请确认刚才执行的结果并直接给出最终回复。',
            nodeId: selectedNodeId,
            agent: selectedAgent,
            model: selectedModel,
            cwd: selectedCwd,
          });
        } else {
          await handleRegenerate(msg.id);
        }
      })();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeConv?.id, selectedNodeId, selectedAgent, selectedModel, selectedCwd],
  );

  const handleOpenDelegationStable = useCallback(
    (id: string) => openDelegationDrawer(id),
    [openDelegationDrawer],
  );

  const handleOpenArtifactStable = useCallback((art: PreviewArtifact) => {
    setPreviewArtifact(art);
  }, []);

  const handlePreviewImageStable = useCallback((att: ChatAttachment) => {
    setLightboxImage(att);
  }, []);

  const editingPasteBlock = editingPasteId ? pastedBlocks.find((b) => b.id === editingPasteId) || null : null;
  const hasOutgoingContent = Boolean(input.trim() || pendingAttachments.length > 0 || pastedBlocks.length > 0);
  const folderPicker: FolderPickerProps = {
    nodes,
    workspaces,
    nodeId: selectedNodeId,
    agent: selectedAgent,
    cwd: selectedCwd,
    workspaceId: selectedWorkspaceId,
    onApplyDir: (dir) => void handleSaveCwd(dir),
    onSelectWorkspace: (ws) => void handleSelectWorkspace(ws),
  };
  const selectedNode = nodes.find(node => node.id === selectedNodeId);
  const canEditProject = (!activeChatId || activeConv) && !!selectedNode;
  const chatVisible = useAppStore(state => state.tab === 'chat');
  const checkRepository = chatVisible && !localStudy && canEditProject && selectedNode?.status === 'online'
    && Boolean(activeConv || selectedWorkspaceId || selectedCwd !== '~');
  const [repository, setRepository] = useState<{ nodeId: string; cwd: string } | null>(null);
  const showWorktree = checkRepository && repository?.nodeId === selectedNodeId && repository.cwd === selectedCwd;
  useEffect(() => {
    setRepository(null);
    if (!checkRepository) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const result = await api.checkGitRepository(selectedNodeId, selectedCwd, controller.signal);
        if (!controller.signal.aborted && result.isGitRepo === true) {
          setRepository({ nodeId: selectedNodeId, cwd: selectedCwd });
        }
      } catch {
        return;
      }
    }, 200);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [checkRepository, selectedNodeId, selectedCwd]);
  const terminalVisible = !localStudy && terminalOpen;
  const TerminalPanel = useDeferredPanel(terminalVisible, loadTerminalPanel, setTerminalOpen);

  const studyTools: ChatTool[] = [];
  if (study) {
    studyTools.push({ label: '工作区笔记', icon: NotebookPen, run: () => setNotesId(study.id) });
    if (localStudy) {
      studyTools.push({
        label: '答题区', icon: BookOpen, active: panelVisible, disabled: !exerciseKey && !quizKey,
        hint: overview && !exerciseKey && !quizKey ? '暂无题目' : undefined,
        run: () => setPanelOpen(open => !open),
      });
      if (overview) studyTools.push({
        label: '选择 AI 导师', icon: GraduationCap, disabled: isStreaming || studySending,
        hint: overview.tutor || '未连接', run: () => setTutorOpen(true),
      });
    } else {
      studyTools.push({
        label: 'Python 答题区', icon: FileCode2, active: pythonVisible,
        disabled: !activeConv, hint: activeConv ? undefined : '需新建对话',
        run: () => setPythonChat(pythonVisible ? null : activeChatId),
      });
    }
  }
  const tools: ChatTool[] = [];
  if (!localStudy) {
    if (selectedNodeId) tools.push({
      label: 'Worktree 与 Diff', icon: GitBranch, shortcut: showWorktree,
      run: () => setWorktreeOpen(true),
    });
    if (canEditProject) tools.push({ label: '项目规则与 Skills', icon: BookOpen, run: () => setProjectConfigOpen(true) });
    if (nodes.length) tools.push({
      label: '终端', icon: TerminalSquare, active: terminalOpen, count: runningTerminals,
      shortcut: terminalOpen || runningTerminals > 0, running: runningTerminals, run: () => setTerminalOpen(open => !open),
    });
  }
  if (activeConv && !study) {
    tools.push({
      label: '协同脉络', icon: Network, active: meshDrawerOpen, shortcut: mesh.count > 0, ...mesh,
      run: () => setMeshDrawerOpen(!meshDrawerOpen),
    });
    tools.push({
      label: '子对话', icon: MessagesSquare, shortcut: childCount > 0, count: childCount,
      running: runningChildren + children.running, queued: children.queued, run: () => setMeshDrawerOpen(true, 'children'),
    });
  }
  tools.push({ label: '复制当前对话', icon: Copy, disabled: !activeConv || !messages.length, run: copyConversationMarkdown });

  return (
    <div
      className="@container/chat relative flex h-full flex-col"
      onDragEnter={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        dragDepthRef.current += 1;
        setDragActive(true);
      }}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
      }}
      onDragLeave={() => {
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (dragDepthRef.current === 0) setDragActive(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        dragDepthRef.current = 0;
        setDragActive(false);
        const dropped = Array.from(e.dataTransfer.files || []);
        if (dropped.length > 0) void uploadFiles(dropped);
      }}
    >
      <AnimatePresence>
        {dragActive && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.12 }}
            className="pointer-events-none absolute inset-4 z-40 flex items-center justify-center rounded-2xl border-2 border-dashed border-sky-400/60 bg-sky-400/10 backdrop-blur-[2px]"
          >
            <div className="flex items-center gap-2 rounded-xl border border-sky-400/35 bg-[#111114]/90 px-4 py-2.5 text-sm font-medium text-sky-200 shadow-lg">
              <Paperclip className="h-4 w-4 text-sky-400" />
              <span>松开上传文件或图片</span>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Minimalist Top Context Bar: Device/Agent + Folder on left, Workspace Drawers on right */}
      <div className="ovis-header relative z-20 flex min-h-14 shrink-0 flex-wrap items-center gap-1.5 border-b border-white/[0.06] px-3 py-2 @min-[35rem]/chat:px-5">
        <div className="flex min-w-0 max-w-full items-center gap-1.5 @max-[35rem]/chat:flex-1 @min-[35rem]/chat:max-w-[38%] @min-[48rem]/chat:max-w-[52%]">
          {onOpenMobileMenu && (
            <button
              type="button"
              aria-label="打开导航菜单"
              onClick={onOpenMobileMenu}
              className="ovis-pill-surface flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-zinc-300 md:hidden cursor-pointer"
            >
              <PanelLeftOpen className="h-4 w-4" />
            </button>
          )}
          {localStudy ? (
            <button type="button" className="ovis-pill-surface flex min-w-0 max-w-[calc(100%-2.5rem)] shrink-0 whitespace-nowrap items-center gap-2 rounded-xl px-2 py-1.5 text-xs text-zinc-300 cursor-pointer md:max-w-full"
              title={study.path} aria-label="学习进度" disabled={!overview} onClick={() => setProgressOpen(true)}>
              <GraduationCap className="h-5 w-5 shrink-0 text-sky-400" />
              <span className="hidden max-w-36 truncate font-medium sm:inline">{study.name}</span>
              {overview && <span className="min-w-0 truncate tabular-nums text-sky-400"
                title={overview.pending.join('\n')}>W{overview.week} · D{overview.day} · {overview.phase === 'QUIZZING' ? '测评中' : overview.pending.length + ' 项待办'}</span>}
              <ChevronDown className="h-3 w-3 shrink-0" />
            </button>
          ) : (
            <AgentPickerPopover
              nodes={nodes}
              selectedNodeId={selectedNodeId}
              selectedAgent={selectedAgent}
              onSelect={(nid, ag) => void handleSelectAgent(nid, ag)}
            />
          )}
        </div>

        <div className="flex min-w-0 items-center gap-2 @min-[35rem]/chat:flex-1">
          {!localStudy && <FolderPickerPopover {...folderPicker} />}
          <ChatToolsMenu key={JSON.stringify([activeChatId, selectedWorkspaceId, !!study])} studyTools={studyTools} tools={tools} />
        </div>
      </div>

      {/* Centered Editorial Chat Stream + Right-Edge Turn Navigator */}
      <div className="relative flex min-h-0 flex-1">
      <div className={`flex min-w-0 flex-1 flex-col ${panelVisible || pythonVisible ? 'max-lg:hidden' : ''}`}>
      <div className="relative flex min-h-0 flex-1 flex-col">
        {loadFailed && (
          <button type="button" className="ovis-pill-surface mx-auto my-4 block shrink-0 whitespace-nowrap rounded-xl px-3 py-2 text-xs"
            onClick={() => void (bootstrapped && activeChatId ? setActiveChatId(activeChatId) : refreshAll())}>
            加载失败，点击重试
          </button>
        )}
        {messages.length > 0 && activeChatId ? (
          <Suspense fallback={<div className="pt-6 sm:pt-8"><ChatLoading /></div>}>
            <ChatTimeline
              key={activeChatId}
              ref={timelineRef}
              chatId={activeChatId}
              messages={messages}
              page={messagePage}
              loading={loadingChat}
              loadPage={loadOlderMessages}
              onScrollAway={setShowScrollDown}
              renderMessage={(msg, highlighted, onEdit) => msg.role === 'user' ? (
                <UserMessageBlock
                  msg={msg}
                  isStreaming={isStreaming}
                  highlighted={highlighted}
                  onEditingChange={onEdit}
                  onCopy={handleCopyUserMsg}
                  onEditRerun={handleEditRerunStable}
                  onBranch={handleBranchStable}
                  onRollback={handleRollbackConfirm}
                  onPreviewImage={handlePreviewImageStable}
                />
              ) : (
                <AssistantMessageBlock
                  msg={msg}
                  nodes={nodes}
                  relatedDelegations={delegationsByMsgId.get(msg.id) || EMPTY_DELEGATIONS}
                  relatedApprovals={approvalsByMsgId.get(msg.id) || EMPTY_APPROVALS}
                  onOpenDelegation={handleOpenDelegationStable}
                  onCopy={handleCopyAssistantMsg}
                  onRegenerate={handleRegenerateConfirm}
                  onBranch={handleBranchStable}
                  onRollback={handleRollbackConfirm}
                  onAbort={handleAbortStable}
                  onRetryStalled={handleRetryStalledStable}
                  onOpenArtifact={handleOpenArtifactStable}
                  onPreviewImage={handlePreviewImageStable}
                />
              )}
            />
          </Suspense>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-3 py-5 sm:px-6 @min-[38rem]/chat:py-8">
            <div className="@container/welcome mx-auto my-auto w-full max-w-[780px] shrink-0">
              {loadFailed ? null : isLoadingInitialView ? (
                <ChatLoading />
              ) : (
                <motion.div
                  initial={{ opacity: 0, y: 12 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
                  className="flex flex-col items-center pb-6 text-center @min-[36rem]/welcome:pb-10"
                >
                  <div className="ovis-welcome-crest mb-3 flex size-12 items-center justify-center rounded-2xl @min-[36rem]/welcome:size-14 border border-white/[0.1] bg-white/[0.04]">
                    {study ? <GraduationCap className="h-9 w-9 text-sky-400" /> : <SheepLogo className="h-9 w-9 text-zinc-100" />}
                  </div>
                  <h1 className="text-2xl leading-tight font-semibold tracking-[-0.035em] @min-[36rem]/welcome:text-[28px] text-zinc-100">
                    {study ? overview?.tutor ? 'AI 导师' : '学习陪练' : 'Ovis'}
                  </h1>
                  {!study && nodes.length > 0 && (
                    <div className="mt-3 flex max-w-full flex-wrap items-center justify-center gap-x-3.5 gap-y-1.5">
                      {nodes.map((n) => (
                        <span
                          key={n.id}
                          title={n.name}
                          className="inline-flex items-center gap-1.5 text-xs text-zinc-400"
                        >
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${
                              n.status === 'online'
                                ? 'bg-emerald-400'
                                : n.status === 'degraded'
                                  ? 'bg-amber-400'
                                  : 'bg-zinc-500'
                            }`}
                          />
                          <span className="max-w-28 truncate">{n.name}</span>
                        </span>
                      ))}
                    </div>
                  )}

                  <div className="mt-6 grid w-full grid-cols-1 gap-2 text-left @min-[36rem]/welcome:mt-8 @min-[36rem]/welcome:grid-cols-3 @min-[36rem]/welcome:gap-3">
                    {(localStudy && overview?.quiz ? starterCards.slice(0, 1) : starterCards).map((card, i) => {
                      const Icon = card.icon;
                      return (
                        <motion.button
                          key={card.title}
                          aria-label={localStudy ? card.title : undefined}
                          type="button"
                          initial={{ opacity: 0, y: 10 }}
                          animate={{ opacity: 1, y: 0 }}
                          transition={{ duration: 0.24, delay: i * 0.05 }}
                          disabled={!!localStudy && (studySending || !canDispatch)}
                          onClick={() => {
                            if (localStudy) { void sendStudy(card.prompt); return; }
                            setInput(card.prompt);
                            textareaRef.current?.focus();
                          }}
                          className="ovis-surface-card ovis-surface-card-interactive group relative flex min-w-0 shrink-0 cursor-pointer items-center gap-3 rounded-2xl p-3 text-left whitespace-nowrap disabled:cursor-not-allowed disabled:opacity-50 @min-[36rem]/welcome:flex-col @min-[36rem]/welcome:items-start @min-[36rem]/welcome:p-4 @min-[36rem]/welcome:only:col-span-3 @min-[36rem]/welcome:only:mx-auto @min-[36rem]/welcome:only:w-80"
                        >
                          <div className="ovis-starter-icon flex size-9 shrink-0 items-center justify-center rounded-xl">
                            <Icon className="size-[18px]" strokeWidth={1.8} />
                          </div>
                          <div className="min-w-0 max-w-full whitespace-normal [overflow-wrap:anywhere]">
                            <div className="text-sm font-semibold tracking-tight text-zinc-100">
                              {card.title}
                            </div>
                            <p className="mt-1 text-xs leading-relaxed text-zinc-500">
                              {card.desc}
                            </p>
                          </div>
                          <ArrowUpRight className="ml-auto size-4 shrink-0 text-zinc-500 transition-colors group-hover:text-zinc-200 @min-[36rem]/welcome:absolute @min-[36rem]/welcome:top-4 @min-[36rem]/welcome:right-4" />
                        </motion.button>
                      );
                    })}
                  </div>
                </motion.div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Bottom Floating Glass Composer */}
      <div className="relative shrink-0 px-3 pb-3 pt-2 sm:px-6 sm:pb-3.5">
        <div className="ovis-scroll-fade pointer-events-none absolute -top-6 left-0 right-0 h-6 sm:-top-10 sm:h-10" aria-hidden="true" />
        <AnimatePresence>
          {showScrollDown && messages.length > 0 && (
            <motion.button
              type="button"
              initial={{ opacity: 0, y: 6, scale: 0.92 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 6, scale: 0.92 }}
              transition={{ duration: 0.14 }}
              onClick={() => timelineRef.current?.scrollToBottom()}
              aria-label="回到底部"
              title="回到底部"
              className="ovis-surface-card absolute -top-12 left-1/2 z-30 flex h-8 w-8 -translate-x-1/2 items-center justify-center rounded-full text-zinc-300 transition-colors hover:text-zinc-100 cursor-pointer"
            >
              <ChevronDown className="h-4 w-4" />
            </motion.button>
          )}
        </AnimatePresence>
        <div className="relative mx-auto max-w-[780px]">
          <AnimatePresence>
            {showSlashMenu && (
              <SlashCommandMenu
                agent={selectedAgent}
                commands={filteredSlashCommands}
                loading={Boolean(cmdCacheEntry?.loading)}
                activeIndex={slashIndex}
                onHoverIndex={setSlashIndex}
                onSelect={selectSlashCommand}
                onRefresh={() => {
                  if (selectedNodeId) {
                    void loadNodeCommands(selectedNodeId, selectedAgent, selectedCwd || '~', true);
                  }
                }}
                onClose={() => setSlashQuery(null)}
                toggleButtonRef={slashToggleBtnRef}
              />
            )}
            {showMentionMenu && (
              <MentionCascadeMenu
                nodes={nodes}
                query={mentionQuery}
                onSelect={insertMention}
                onClose={() => setMentionQuery(null)}
              />
            )}
          </AnimatePresence>

          <div
            className={`ovis-composer rounded-[20px] p-2.5 sm:p-3 ${
              dragActive ? 'border-sky-400/60 ring-2 ring-sky-400/25' : ''
            }`}
          >
            {visibleQueue.length > 0 && activeChatId && (
              <div className="mb-2.5 space-y-1 rounded-xl border border-white/[0.08] bg-white/[0.025] p-2">
                <div className="flex items-center justify-between px-1 text-[11px] text-zinc-400">
                  <span>
                    {pendingConfirmation && !sendingId ? '发送待确认' : '排队中'} ({visibleQueue.length}){queuePaused ? ' · 已暂停' : ''}
                  </span>
                  {pendingConfirmation && !sendingId && queueHeadId && activeChatId ? (
                    <button type="button" disabled={!canDispatch || isStreaming}
                      onClick={() => sendHead(activeChatId, queueHeadId, true)}
                      className="ovis-ghost-pill h-7 shrink-0 cursor-pointer whitespace-nowrap rounded-lg px-2 text-xs text-sky-400 disabled:opacity-50">
                      重试原消息
                    </button>
                  ) : queuePaused && !isStreaming && (
                    <button
                      type="button"
                      onClick={() => setQueuePaused(activeChatId, false)}
                      className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] text-sky-400 hover:bg-white/[0.06] cursor-pointer"
                    >
                      <Play className="h-3 w-3" /> 继续发送
                    </button>
                  )}
                </div>
                {visibleQueue.map((item, idx) => {
                  const pasteCount = item.pastedBlocks?.length || 0;
                  const attCount = item.attachments.length;
                  return (
                    <div
                      key={item.id}
                      className="flex items-center justify-between gap-2 rounded-lg bg-black/25 px-2.5 py-1.5 text-xs text-zinc-200"
                    >
                      <button
                        type="button"
                        disabled={item.awaitingConfirmation || (uploadingFiles && attCount > 0)}
                        onClick={() => {
                          const result = restoreQueuedDraft(activeChatId, item.id);
                          if (result === 'overflow') showToast(`合并后超过 ${MAX_ATTACHMENTS} 个附件，已暂停队列`);
                          if (result === 'restored') textareaRef.current?.focus();
                        }}
                        title={item.awaitingConfirmation ? item.content : "点击撤回至输入框编辑"}
                        className="flex min-w-0 flex-1 items-center gap-2 text-left whitespace-nowrap cursor-pointer disabled:cursor-default"
                      >
                        <span className="font-mono-code shrink-0 text-[11px] text-zinc-500">#{idx + 1}</span>
                        <span className="truncate">
                          {item.content ||
                            (pasteCount > 0
                              ? `[${pasteCount} 段粘贴文本]`
                              : attCount > 0
                                ? `[${attCount} 个附件]`
                                : '')}
                        </span>
                        {pasteCount > 0 && item.content && (
                          <span className="shrink-0 text-[11px] text-sky-400">+{pasteCount}文本</span>
                        )}
                        {attCount > 0 && (item.content || pasteCount > 0) && (
                          <span className="shrink-0 text-[11px] text-zinc-500">+{attCount}附件</span>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => removeQueuedMessage(activeChatId, item.id)}
                        title={item.awaitingConfirmation ? '忽略待确认消息' : '移出队列'}
                        aria-label={item.awaitingConfirmation ? '忽略待确认消息' : '移出队列'}
                        className="shrink-0 whitespace-nowrap rounded p-0.5 text-zinc-500 hover:bg-white/[0.08] hover:text-zinc-200 cursor-pointer"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Codex-style Large Pasted Text Chips (Top of Composer) */}
            {pastedBlocks.length > 0 && (
              <div className="mb-2 flex flex-wrap items-center gap-1.5 px-1">
                {pastedBlocks.map((block, idx) => (
                  <div
                    key={block.id}
                    className="group/paste inline-flex max-w-[260px] items-center gap-1.5 rounded-xl border border-sky-400/25 bg-sky-400/10 pl-2.5 pr-1.5 py-1.5 text-xs text-sky-200 transition-colors hover:border-sky-400/45 hover:bg-sky-400/15"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setEditingPasteId(block.id);
                        setEditingPasteDraft(block.text);
                      }}
                      className="flex min-w-0 items-center gap-1.5 text-left cursor-pointer"
                    >
                      <FileText className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                      <span className="min-w-0">
                        <span className="block truncate font-medium leading-tight">
                          已粘贴文本 #{idx + 1}
                        </span>
                        <span className="font-mono-code block text-[11px] text-sky-300/80 leading-tight">
                          {block.lines} 行 · {formatCharCount(block.chars)} 字符
                        </span>
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setPastedBlocks((prev) => prev.filter((x) => x.id !== block.id))}
                      title="移除粘贴文本"
                      className="shrink-0 rounded-md p-1 text-zinc-400 transition-colors hover:bg-white/[0.1] hover:text-red-400 cursor-pointer"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            {(pendingAttachments.length > 0 || uploadingFiles) && (
              <div className="mb-2.5 flex max-h-[22dvh] flex-wrap items-center gap-2 overflow-y-auto overscroll-contain px-1">
                {pendingAttachments.map((att) =>
                  isImageAttachment(att) ? (
                    <div
                      key={att.id}
                      className="group/thumb relative overflow-hidden rounded-xl border border-white/[0.12] bg-black/25"
                    >
                      <img
                        src={att.url}
                        alt={att.name}
                        onClick={() => setLightboxImage(att)}
                        className="h-14 w-14 object-cover cursor-pointer"
                      />
                      <button
                        type="button"
                        onClick={() => removeAttachment(att.id)}
                        title="移除附件"
                        className="absolute right-1 top-1 flex h-4 w-4 items-center justify-center rounded-full ovis-remove-attachment transition-colors cursor-pointer"
                      >
                        <X className="h-2.5 w-2.5" />
                      </button>
                    </div>
                  ) : (
                    <div
                      key={att.id}
                      className="inline-flex max-w-[240px] items-center gap-2 rounded-xl border border-white/[0.12] bg-black/25 pl-2.5 pr-1.5 py-1.5 text-xs text-zinc-200"
                    >
                      <FileText className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium leading-tight">{att.name}</div>
                        <div className="font-mono-code text-[11px] text-zinc-500 leading-tight">
                          {formatFileSize(att.size)}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => removeAttachment(att.id)}
                        title="移除附件"
                        className="shrink-0 rounded-md p-1 text-zinc-500 hover:bg-white/[0.08] hover:text-red-400 cursor-pointer"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  ),
                )}
                {uploadingFiles && (
                  <div className="flex h-12 items-center gap-1.5 rounded-xl border border-dashed border-white/[0.15] bg-white/[0.03] px-3 text-xs text-zinc-400">
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
                    <span>上传中...</span>
                  </div>
                )}
              </div>
            )}

            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                const picked = Array.from(e.target.files || []);
                e.target.value = '';
                if (picked.length > 0) void uploadFiles(picked);
              }}
            />

            <textarea
              ref={textareaRef}
              rows={2}
              aria-label="消息输入框"
              value={input}
              onChange={(e) => {
                handleInputChange(e.target.value);
                const el = e.target;
                el.style.height = 'auto';
                el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
              }}
              onPaste={(e) => {
                // 1. Check clipboard for pasted file(s) / image(s) first (e.g. screenshots Ctrl+V)
                const pastedFiles: File[] = [];
                for (const item of Array.from(e.clipboardData.items || [])) {
                  if (item.kind === 'file') {
                    const f = item.getAsFile();
                    if (f) pastedFiles.push(f);
                  }
                }
                if (pastedFiles.length > 0) {
                  e.preventDefault();
                  void uploadFiles(pastedFiles);
                  return;
                }

                // 2. Auto-convert pasted HTML tables into GFM Markdown tables (read live el.value!)
                const html = e.clipboardData.getData('text/html');
                const converted = html ? convertPastedHtmlWithTables(html) : null;
                if (converted) {
                  e.preventDefault();
                  const el = e.currentTarget;
                  const curVal = el.value;
                  const start = el.selectionStart ?? curVal.length;
                  const end = el.selectionEnd ?? curVal.length;
                  const next = `${curVal.slice(0, start)}${converted}${curVal.slice(end)}`;
                  handleInputChange(next);
                  setTimeout(() => {
                    el.style.height = 'auto';
                    el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
                    const pos = start + converted.length;
                    el.setSelectionRange(pos, pos);
                  }, 0);
                  return;
                }

                // 3. Codex-style large plain text paste -> collapse into removable chip at top of composer
                const plain = e.clipboardData.getData('text/plain');
                if (plain) {
                  const lineCount = plain.split(/\r?\n/).length;
                  if (plain.length >= PASTE_CHIP_MIN_CHARS || lineCount >= PASTE_CHIP_MIN_LINES) {
                    e.preventDefault();
                    addPastedTextBlock(plain);
                  }
                }
              }}
              onKeyDown={handleKeyDown}
              placeholder={isStreaming ? '继续输入，发送后自动排队...' : study ? '告诉老师你想学什么，代码、题目和文件都可以交给他…' : '输入消息，/ 命令，@ 协同派发，支持拖拽文件...'}
              className="block max-h-56 w-full resize-none bg-transparent px-1.5 py-1 text-[16px] md:text-[14.5px] leading-relaxed text-zinc-100 placeholder:text-zinc-500 outline-none"
            />

            <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-white/[0.06] pt-2">
              <div className="flex min-w-0 flex-wrap items-center gap-0.5">
                {localStudy ? (overview?.phase === 'QUIZZING' ? ['继续测评'] :
                  ['继续学习', resumePractice ? '继续练习' : '布置练习', ...(overview?.phase === 'DAILY_REPORT' && overview.difficulties.length ? ['针对卡点复练'] : []), overview?.phase === 'DAILY_REPORT' ? '再测一次' : '当日测评']).map(action => (
                  <button key={action} type="button" disabled={studySending || isStreaming || !canDispatch}
                    className="ovis-ghost-pill h-7 shrink-0 whitespace-nowrap rounded-lg px-2 text-xs text-zinc-400 hover:text-zinc-100 disabled:opacity-50 cursor-pointer"
                    onClick={() => void sendStudy(action)}>
                    {action}
                  </button>
                )) : <>
                <button
                  ref={slashToggleBtnRef}
                  type="button"
                  onClick={triggerSlashButton}
                  aria-expanded={showSlashMenu}
                  title="斜杠命令与 Skill (/)"
                  className="ovis-ghost-pill inline-flex size-8 shrink-0 whitespace-nowrap items-center justify-center rounded-lg text-xs text-zinc-400 hover:text-zinc-100 cursor-pointer"
                >
                  <Slash className="size-4" />
                </button>
                <button
                  type="button"
                  onClick={triggerAtButton}
                  aria-expanded={showMentionMenu}
                  title="跨设备协同派发 (@)"
                  className="ovis-ghost-pill inline-flex size-8 shrink-0 whitespace-nowrap items-center justify-center rounded-lg text-xs text-zinc-400 hover:text-zinc-100 cursor-pointer"
                >
                  <AtSign className="size-4" />
                </button>
                <button
                  type="button"
                  disabled={uploadingFiles}
                  onClick={() => fileInputRef.current?.click()}
                  title="上传文件或图片（支持拖拽，单个最大 50 MB）"
                  className="ovis-ghost-pill inline-flex size-8 shrink-0 whitespace-nowrap items-center justify-center rounded-lg text-xs text-zinc-400 hover:text-zinc-100 disabled:opacity-40 cursor-pointer"
                >
                  <Paperclip className="size-4" />
                </button>
                </>}
              </div>

              <div className="ml-auto flex min-h-8 min-w-0 flex-wrap items-center justify-end gap-0.5">
                {!localStudy && <>
                {selectedNodeId && (
                  <ModelPickerPopover
                    nodeId={selectedNodeId}
                    agent={selectedAgent}
                    selectedModel={selectedModel}
                    onSelect={(m) => void handleSelectModel(m)}
                    placement="top"
                    compact
                  />
                )}

                <ReasoningEffortPopover
                  agent={selectedAgent}
                  value={selectedReasoningEffort}
                  onChange={(eff) => void handleSelectReasoningEffort(eff)}
                  placement="top"
                  compact
                />

                {selectedAgent === 'agy' && selectedNodeId && (
                  <AgyQuotaPopover
                    nodeId={selectedNodeId}
                    selectedModel={selectedModel}
                    placement="top"
                    compact
                  />
                )}

                <button
                  type="button"
                  onClick={() => void handleTogglePermissionMode()}
                  title={
                    selectedPermissionMode === 'ask'
                      ? '当前为审批确认模式：点击切换回自动执行'
                      : '当前为自动执行模式：点击开启网页端权限审批'
                  }
                  className={`inline-flex h-8 min-w-8 shrink-0 whitespace-nowrap items-center justify-center gap-1 rounded-lg px-1 text-xs transition-colors cursor-pointer ${
                    selectedPermissionMode === 'ask'
                      ? 'bg-amber-400/15 text-amber-300'
                      : 'ovis-ghost-pill text-zinc-400 hover:text-zinc-100'
                  }`}
                >
                  {selectedPermissionMode === 'ask' ? (
                    <ShieldCheck className="size-4 text-amber-400" />
                  ) : (
                    <Shield className="size-4" />
                  )}
                  {pendingChatApprovals.length > 0 && (
                    <span className="font-mono-code rounded-full bg-amber-400/20 px-1.5 text-[11px] font-semibold text-amber-300 tabular-nums animate-pulse">
                      {pendingChatApprovals.length}
                    </span>
                  )}
                </button>

                <span className="ovis-divider-v mx-0.5 hidden h-4 w-px sm:inline-block" aria-hidden="true" />
                </>}

                {isStreaming ? (
                  <div className="flex items-center gap-1.5">
                    <Button size="sm" variant="danger" className="h-8" onClick={() => void handleAbort()}
                      aria-label={waiting ? '取消排队' : '停止生成'} title={waiting ? '取消排队' : '停止生成'}>
                      {waiting ? '取消排队' : <Square className="h-3 w-3" />}
                    </Button>
                    <button
                      type="button"
                      disabled={!hasOutgoingContent || uploadingFiles || loadingChat || loadFailed || !bootstrapped}
                      onClick={() => void handleSend()}
                      title="追加到队列，当前回复完成后自动发送"
                      className="inline-flex h-8 shrink-0 whitespace-nowrap items-center gap-1 rounded-lg bg-zinc-100 px-2.5 text-xs font-medium text-zinc-950 transition-all hover:bg-white disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer active:scale-95"
                    >
                      <ArrowUp className="size-4" />
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    aria-label="发送消息"
                    disabled={!hasOutgoingContent || uploadingFiles || loadingChat || loadFailed || !bootstrapped}
                    onClick={() => void handleSend()}
                    className="inline-flex size-8 shrink-0 whitespace-nowrap items-center justify-center rounded-full bg-zinc-100 text-zinc-950 transition-all hover:bg-white disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer active:scale-95"
                  >
                    <ArrowUp className="size-[18px]" strokeWidth={2.2} />
                  </button>
                )}
              </div>
            </div>
          </div>

          <TokenUsageSummary
            context={tokenUsage.context}
            telemetry={tokenUsage.telemetry}
            isStreaming={isStreaming}
            onCompact={() => {
              setInput('/compact ');
              textareaRef.current?.focus();
            }}
          />
        </div>
      </div>

      </div>
      {pythonVisible && activeConv && <Suspense fallback={null}>
        <AgentPythonPanel key={activeConv.id} chatId={activeConv.id} messages={messages}
          busy={!canDispatch || isStreaming || studySending || !!queueHeadId}
          close={() => setPythonChat(null)}
          send={async content => {
            setStudySending(true);
            try {
              const res = await api.sendMessage(activeConv.id, {
                requestId: 'python-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2),
                content, learning: true, pythonAnswer: true,
              });
              acceptSentTurn(res);
              if (useAppStore.getState().activeChatId === activeConv.id) timelineRef.current?.scrollToBottom();
            } finally { setStudySending(false); }
          }} />
      </Suspense>}
      {panelVisible && localStudy && study && overview && <Suspense fallback={null}>
        <StudyPanel key={study.id + ':' + (quizKey || exerciseKey)} workspaceId={study.id} overview={overview}
          busy={studySending || isStreaming || !canDispatch} send={action => void sendStudy(action)}
          close={() => setPanelOpen(false)} />
      </Suspense>}
      </div>

      {notesVisible && WorkspaceNotes && (
        <WorkspaceNotes key={study.id} workspace={study} onClose={closeNotes} />
      )}
      {TerminalPanel && (
        <TerminalPanel
          open={terminalVisible}
          nodes={nodes}
          defaultNodeId={selectedNodeId}
          defaultCwd={selectedCwd}
          onClose={() => setTerminalOpen(false)}
          onCountChange={setRunningTerminals}
        />
      )}

      <Suspense fallback={null}>
        {previewArtifact && (
          <ArtifactPreviewModal artifact={previewArtifact} onClose={() => setPreviewArtifact(null)} />
        )}
        <AnimatePresence>
          {projectConfigOpen && canEditProject && (
            <ProjectConfigModal
              key={JSON.stringify([draftKey, selectedNodeId, selectedCwd])}
              chatId={draftKey}
              folderPicker={{
                ...folderPicker,
                workspaces: workspaces.filter((ws) => ws.nodeId === selectedNodeId),
                onSelectWorkspace: (ws) => void handleSaveCwd(ws.path, ws.id),
              }}
              onClose={() => setProjectConfigOpen(false)}
              onOpenSkillLibrary={() => onOpenSkills?.()}
            />
          )}
          {worktreeOpen && (
            <WorktreeModal key="worktree"
              open={worktreeOpen}
              node={selectedNode ?? null}
              cwd={selectedCwd}
              onClose={() => setWorktreeOpen(false)}
              onSwitchCwd={(nextCwd) => void handleSaveCwd(nextCwd)}
              onOpenNewChat={async (targetCwd, branchLabel) => {
                await createNewChat({
                  nodeId: selectedNodeId,
                  agent: selectedAgent,
                  model: selectedModel,
                  cwd: targetCwd,
                  workspaceId: null,
                  permissionMode: selectedPermissionMode,
                  reasoningEffort: selectedReasoningEffort,
                });
                if (branchLabel) {
                  const latest = useAppStore.getState().activeChatId;
                  if (latest) {
                    try {
                      const { conversation } = await api.updateChat(latest, { title: `[${branchLabel}] 新对话` });
                      upsertConversationLocal(conversation);
                    } catch {}
                  }
                }
              }}
            />
          )}
        </AnimatePresence>
      </Suspense>

      {localStudy && study && overview && tutorOpen && <Suspense fallback={null}>
        <TutorPicker workspaceId={study.id} overview={overview} close={() => setTutorOpen(false)}
          onSelect={next => { setOverview(next); setTutorOpen(false); }} />
      </Suspense>}
      {localStudy && study && overview && progressOpen && (
        <Modal open onClose={() => setProgressOpen(false)} title="学习进度" maxWidth="max-w-md">
          <div className="space-y-4 break-words text-sm text-zinc-300">
            <div className="flex items-center justify-between gap-2 tabular-nums">
              <span className="font-medium text-sky-400">Week {overview.week} · Day {overview.day}</span>
              {overview.lastScore != null && <span>上次 {overview.lastScore}/100</span>}
            </div>
            <p>{overview.step}</p>
            {overview.pending.length > 0 && (
              <ul className="space-y-2 rounded-xl border border-white/[0.08] p-3">
                {overview.pending.map(item => <li key={item}>{item}</li>)}
              </ul>
            )}
            {overview.difficulties.length > 0 && <p>最近卡点　{overview.difficulties.join('、')}</p>}
            {overview.warnings.map(w => <p key={w} className="text-xs text-zinc-400">{w}</p>)}
          </div>
        </Modal>
      )}

      {/* Pasted Text Block Inspector / Editor Modal */}
      <Modal
        open={Boolean(editingPasteBlock)}
        onClose={() => setEditingPasteId(null)}
        title={
          editingPasteBlock
            ? `已粘贴文本 (${editingPasteBlock.lines} 行 · ${formatCharCount(editingPasteBlock.chars)} 字符)`
            : ''
        }
        maxWidth="max-w-3xl"
      >
        {editingPasteBlock && (
          <div className="space-y-3">
            <textarea
              rows={14}
              value={editingPasteDraft}
              onChange={(e) => setEditingPasteDraft(e.target.value)}
              className="font-mono-code w-full resize-y rounded-xl border border-white/[0.08] bg-black/40 p-3 text-xs leading-relaxed text-zinc-100 outline-none focus:border-sky-400/50 select-text"
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    const txt = editingPasteDraft;
                    setPastedBlocks((prev) => prev.filter((x) => x.id !== editingPasteBlock.id));
                    setInput((prev) => (prev ? `${prev}\n${txt}` : txt));
                    setEditingPasteId(null);
                    setTimeout(() => textareaRef.current?.focus(), 0);
                  }}
                >
                  展开到输入框
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  onClick={() => {
                    setPastedBlocks((prev) => prev.filter((x) => x.id !== editingPasteBlock.id));
                    setEditingPasteId(null);
                  }}
                >
                  移除
                </Button>
              </div>
              <div className="flex items-center gap-1.5">
                <Button size="sm" variant="secondary" onClick={() => setEditingPasteId(null)}>
                  取消
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => {
                    const nextText = editingPasteDraft;
                    if (!nextText.trim()) {
                      setPastedBlocks((prev) => prev.filter((x) => x.id !== editingPasteBlock.id));
                    } else {
                      setPastedBlocks((prev) =>
                        prev.map((x) =>
                          x.id === editingPasteBlock.id
                            ? {
                                ...x,
                                text: nextText,
                                lines: nextText.split(/\r?\n/).length,
                                chars: nextText.length,
                              }
                            : x,
                        ),
                      );
                    }
                    setEditingPasteId(null);
                  }}
                >
                  保存
                </Button>
              </div>
            </div>
          </div>
        )}
      </Modal>

      {/* Destructive Action Confirmation Modal (Rollback / Regenerate) */}
      <Modal
        open={Boolean(confirmAction)}
        onClose={() => setConfirmAction(null)}
        title={confirmAction?.kind === 'rollback' ? '确认回滚到此消息' : '确认重新生成回复'}
        maxWidth="max-w-sm"
      >
        {confirmAction && (
          <div className="space-y-4">
            <div className="text-xs leading-relaxed text-zinc-400">
              {confirmAction.kind === 'rollback'
                ? '该操作将截断此消息之后的全部对话记录，且不可撤销。'
                : '该操作将清除此回复及后续记录并重新运行。'}
            </div>
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="secondary" onClick={() => setConfirmAction(null)}>
                取消
              </Button>
              <Button
                size="sm"
                variant="danger"
                onClick={() => {
                  const action = confirmAction;
                  setConfirmAction(null);
                  if (action.kind === 'rollback') {
                    void handleRollback(action.messageId, true);
                  } else {
                    void handleRegenerate(action.messageId);
                  }
                }}
              >
                {confirmAction.kind === 'rollback' ? '确认回滚' : '确认重新生成'}
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Image Lightbox Modal */}
      <AnimatePresence>
        {lightboxImage && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
            {...lightboxBackdropClose}
            className="ovis-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-6"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="relative max-h-[90vh] max-w-[90vw] overflow-hidden rounded-2xl border border-white/[0.12] bg-[#111114] p-2 shadow-2xl"
            >
              <button
                type="button"
                onClick={() => setLightboxImage(null)}
                className="absolute right-3 top-3 flex h-8 w-8 items-center justify-center rounded-full bg-black/70 text-zinc-100 hover:bg-black cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
              <img
                src={lightboxImage.url}
                alt={lightboxImage.name}
                className="max-h-[82vh] max-w-[84vw] rounded-xl object-contain"
              />
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
});
