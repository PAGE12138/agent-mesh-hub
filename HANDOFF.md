# Ovis 开发交接（2026-12-26）

## 2026-12-27 主题切换桌面端回退修复

桌面浏览器若暴露 `document.startViewTransition` 但捕获失败，原实现会跳过主题提交。现已在 `packages/web/src/App.tsx` 为该分支增加同步回退，并在过渡 Promise 长时间未结束时自动清理锁定状态。iPad 无该 API 时继续走原有同步切换。隔离容器内已用 Chromium 模拟 API 抛错、Promise 卡住、深浅往返和标准构建复测通过。Hub 运行中的旧进程仍需重新构建并重启后才会加载新前端包。

## 1. 当前总目标与验收标准

**2026-12-26 右上角工具菜单，隔离验证完成。** 从聊天页右上角「工具」下拉选择「工作区笔记」和「Python 答题区」，本地课程使用「答题区」。这两类入口仅在学习工作区出现。移除左栏笔记和输入框下的 Python 入口，关闭学习模式保留已存笔记。

**2026-12-26 前端视觉复查，隔离验证完成。** 主题从中央日月连续展开，聊天、侧栏和设备页在深浅主题下层级清晰，桌面、窄屏和触屏常用操作可用。

**2026-12-26 主对话发送可靠性，隔离验证完成。** 主输入框发送和排队追加共用请求编号去重。响应丢失或发送中刷新后，原样重试只产生一轮，保留下一条草稿。模式冲突暂停，队首未确认或已暂停时，后续消息按顺序等待。

**2026-12-26 学习区体验复查。** 本地课程可续答、对照预测与样例、区分未答和跳过并补答。设备学习能返回自由练习。

**2026-12-26 前端四项修复与协同增量传输。** 中文输入法选词不触发发送，慢上传不阻塞其他对话且不超 10 个附件，窄屏菜单完整可用，刷新能恢复本标签页的追问及重试状态。第 4 节协同增量目标为 256 帧传输量降低至少 90%，同时兼容旧客户端。以下保留历史交接。

**2026-12-26 工作区笔记，历史记录。** 初版的左栏入口已移至学习工作区的「工具」菜单。支持新建、搜索、编辑、删除。切换笔记和关窗前完成保存，跨标签页编辑冲突时保留草稿。移除含笔记的工作区需额外确认，已有对话保留。

**2026-12-26 协同历史分页与检索。** 本批聚焦第 4 节第 3 项。在当前对话按页浏览并跨页搜索历史，时间戳相同的记录不重不漏，刷新、断线重连以及大量其他对话更新后仍能找到、取消活动任务。

**2026-12-26 协同脉络体验升级。** 在桌面和手机的深浅主题中能定位运行、排队和失败记录，检索结果、查看实际派发方向、追问指定智能体并回传。切换对话或收件人不会混用草稿，阅读旧记录不受新输出干扰。以下各项为其他批次进度。

**2026-12-26 多对话并发性能续接，隔离容器验收完成。** 10 个后台对话同时更新时，当前聊天页不随无关进度重绘，批量提交的主线程长任务缩短，未读、排队、切换、重连和取消保持正确。本批沿用原设备并发额度。

**当前仅处理设备并发和多对话执行，隔离容器验收已完成。** 每个 nodeId 独立调额，10 个对话在 1、2、4、8 档达到对应的实际 CLI 通道数，升额立即放行、降额自然释放、排队可取消、串行保护和跨设备防死锁有效。手动值经重连和重新打开数据库保留，桌面与移动端双主题通过。其他任务暂缓。

以下历史目标保留供查阅。

学习对话本轮按用户澄清调整。AI 根据课堂上下文讲解、追问、出题和讲评，学员在 Ovis 内完成简答、Python 练习、试跑、测评与交卷。无需在外部编辑器建脚本或手写题号。隔离容器中的实现与可执行验证已完成，真实模型与 Python 仍需 Hub 验收。

2026-12-26 附件生命周期与前端分块优化已完成容器内验证。下一步在 Hub 独立目录检查生产包大小、首屏请求与终端兼容性。本地学习陪练仍需真 Python、模型和标准构建。

逐项处理 `7141eb4` 前后端检查报告的 12 组问题，以历史和草稿无损、运行与回传可控、设备并发受限、连接及时回收、长对话切换无位移且有性能复测、构建与回归通过并推送 GitHub 为验收标准。

## 2. 已完成改动清单

**右上角工具菜单。** `packages/web/src/App.tsx` 移除侧栏入口，`pages/ChatPage.tsx` 按当前工作区和对话控制笔记与答题面板，`components/ChatToolsMenu.tsx` 分组显示学习和常规工具，`lib/use-popover-bounds.ts` 增加右对齐。 `components/WorkspaceNotes.tsx` 和 `lib/workspace-notes.ts` 通过 suspend 保留被打断的草稿。`packages/server/src/routes/workspace-notes.ts` 的 preHandler 检查学习开关，`learning/engine.ts` 更新导师指引。另改前后端 workspace-notes 测试、前端 chat-pages 和 lazy-loading 测试、README、docs/learning.md 与交接记录。

**主题与布局。** 修改 packages/web/src 下 App.tsx 的 triggerThemeToggle 和侧栏、index.css 的 theme-reveal 及主题表面、pages/{ChatPage,FleetPage}.tsx 的欢迎区、输入区和设备状态，以及 components 下 ConversationRow、ChatMessageBlocks、AgentPickerPopover、FolderPickerPopover、ModelPickerPopover、ReasoningEffortPopover、AgyQuotaPopover、ui/primitives。2026-12-27 另为桌面 View Transition 捕获失败和 Promise 卡住增加同步回退及超时清理。详见 PROJECT_STATUS.md 末两条。

**主对话发送，基线 `6d93d7e`。** 新增 `packages/web/src/lib/chat-delivery.ts` 的 submitChatMessage、dispatchQueueHead、sendItem 和 composeOutgoingContent。发送前将原始内容、附件、目标和请求编号保存在现有队列中。更新 `packages/web/src/store.ts` 的 awaitingConfirmation、sendingByChat 和 restoreQueuedDraft，以及 `packages/web/src/pages/ChatPage.tsx` 的 handleSend、队首派发和重试入口。`packages/server/src/routes/api.ts` 为对话忙碌和工作区模式变化分别返回 CHAT_BUSY、WORKSPACE_MODE_CHANGED。补充 `packages/server/test/chat-lifecycle.test.mjs`、`packages/web/test/chat-queues.test.mjs`、README 及两份交接记录。保留其他工作中的学习区、App 和主题改动。

**2026-12-26 学习区体验复查。** 更新 packages/web/src/pages/ChatPage.tsx 的 sendStudy 和练习入口，components/StudyPanel.tsx 的 RunOutput、QuizForm 和题目选择，新增 packages/web/src/lib/study-practice.ts 的 quizProgress、practiceFeedback。更新 packages/web/src/components/AgentPythonPanel.tsx、packages/web/src/lib/python-practice.ts 的自由练习入口和定位、packages/server/src/learning/assessment.ts 的 showQuiz、packages/web/test/python-practice.test.mjs 和 docs/learning.md。

**前端四项修复与协同增量传输，基线 `1f39e81`。**
- `packages/web/src/lib/keyboard.ts` 的 isComposing 用于 `pages/{ChatPage,FleetPage}.tsx`、`components/{ApprovalCard,ChatMessageBlocks,ConversationRow,FolderPickerPopover,MeshComposer,MeshNavigation,PythonEditor,WorkspaceModal,ui/primitives}.tsx`，拦截选词期间的页面快捷键。
- `packages/web/src/lib/draft-uploads.ts` 的 uploadDraftFiles、`store.ts` 的 uploadsByChat 和 restoreQueuedDraft、`pages/ChatPage.tsx` 按草稿预占名额、顺序上传，移除对话时丢弃未上传文件和迟到响应。
- `packages/web/src/lib/use-popover-bounds.ts` 的 usePopoverBounds 与 popoverPosition 为 `components/{AgentPicker,FolderPicker,ModelPicker,ReasoningEffort,AgyQuota}Popover.tsx` 计算可用宽高和位置。
- `packages/web/src/lib/{mesh,mesh-drafts}.ts` 的 editMeshDraft、readMeshDraft、saveMeshDraft 和 `store.ts`、`components/{MeshDrawer,MeshComposer}.tsx` 保存当前标签页草稿。发送中刷新，原请求保留编号并等待手动确认，后续输入单独保留。
- `packages/shared/src/{message-stream,index}.ts`、`packages/server/src/routes/api.ts`、`packages/web/src/App.tsx` 接入 createDelegationEncoder 和 createDelegationDecoder。补充 `packages/server/test/upload-stream.test.mjs`、`packages/web/test/{chat-pages,chat-queues,mesh}.test.mjs`、README 和交接文档。保留并行工作区笔记改动。

**工作区笔记，基线 `1f39e81`。** `packages/shared/src/index.ts` 增加 WorkspaceNote 和长度限制。`packages/server/src/db/{schema.sql,store.ts}` 新增 workspace_notes 表，按工作区和版本读写，删除工作区时检查笔记。`packages/server/src/routes/{workspace-notes,api}.ts` 接入接口。前端 `packages/web/src/{App.tsx,api.ts,components/WorkspaceNotes.tsx,lib/workspace-notes.ts}` 按需打开编辑器，处理自动保存、切换、重试和冲突另存。新增 `packages/{server,web}/test/workspace-notes.test.mjs`，同步 README 和开发日志。

**协同历史分页与检索，基线 `fc01222`。** `packages/shared/src/index.ts` 增加 DelegationSummary、DelegationPage。服务端 `packages/server/src/db/store.ts` 的 listDelegations、listDelegationIndex、listDelegationsPage 与 `packages/server/src/routes/api.ts` 分开提供活动快照、当前对话目录和按开始时间及 rowid 排序的分页检索。前端 `packages/web/src/{api.ts,store.ts,pages/ChatPage.tsx,components/ChatMessageBlocks.tsx}` 管理活动任务、轻量目录与卡片定位。新增 `packages/web/src/lib/use-mesh-history.ts`，配合 `lib/mesh.ts` 和 `components/{MeshDrawer,MeshNavigation}.tsx` 合并实时帧和正文页，提供搜索、翻页、失败重试和跨页定位。补充 `packages/server/test/chat-lifecycle.test.mjs`、`packages/web/test/{chat-pages,mesh}.test.mjs`、README 及交接文档。保留工作区其他改动。

**协同脉络，起点 `71a1bb6`。** `packages/web/src/components/{MeshDrawer,MeshNavigation,MeshComposer}.tsx` 接入任务目录、有向拓扑、键盘定位、步骤详情、单项追问及回传。新增 `packages/web/src/lib/mesh.ts` 的 filterMesh、meshRoutes、meshTargets 和 editMeshDraft。`packages/web/src/components/ChatTimeline.tsx` 和协同记录共用新 `packages/web/src/lib/use-timeline-window.ts` 的动态测高和滚动定位。`packages/web/src/components/ChatMessageBlocks.tsx` 优先定位活动或失败任务。`packages/web/src/store.ts` 清除旧定位。新增 `packages/web/test/mesh.test.mjs`，同步 `README.md`、`PROJECT_STATUS.md` 和本文件。保留并行的浅色、用量、学习、聊天和事件合并改动。

**2026-12-26 多对话并发前端优化，起点 `71a1bb6`。**

- `packages/web/src/lib/chat-events.ts` 的 `createChatEventBuffer` 在逐帧解码后合并 32 ms 内的消息、设备额度、对话资料和协同更新，保留短回复的开始与结束。当前对话及有待发送队列的对话在首个助手帧和终态立即发布。连接更替清空待发批次。
- `packages/web/src/store.ts` 的 `applyChatBatch`、`capacityPatch`、`messagePatch`、`mergeDelegations` 和 `mergeConversations` 合并为一次通知，重复的排队记录复用引用。新加 `acceptSentTurn` 避免迟到的发送响应覆盖实时正文，`refreshAll` 合并刷新期间新到的对话和协同结果。
- `packages/web/src/App.tsx`、`packages/web/src/components/ConversationRow.tsx` 拆出可复用的侧栏行与按钮，保持操作回调稳定。`packages/web/src/pages/ChatPage.tsx` 按当前对话订阅，`packages/web/src/components/{AgentConfigModal,AgyQuotaPopover,ApprovalCard,MentionCascadeMenu,ModelPickerPopover,TerminalPanel}.tsx` 缩小订阅。`packages/web/src/components/MeshDrawer.tsx` 的同类订阅优化也保留在并行重构后的面板中。`packages/web/test/chat-pages.test.mjs` 新增 7 项回归。交接文档同步更新。

**2026-12-26，上下文与 Token 用量仪表优化。** `packages/web/src/lib/token-usage.ts` 将上下文窗口推断、Token 估算、压缩边界、流式记录去重、旧 Codex 累计值过滤和输入/输出/缓存/思考/速度汇总合并为一次遍历。`packages/web/src/components/TokenUsageSummary.tsx` 提供紧凑且可访问的底部仪表，`packages/web/src/pages/ChatPage.tsx` 接入仪表并保留点击输入 `/compact`。`packages/web/test/token-usage.test.mjs` 覆盖精确、估算、流式、压缩和旧数据场景。当前工作区既有前端重构漏掉的 `setSelectedDelegationId` 也已在 `packages/web/src/store.ts` 补回，以恢复类型检查。

**2026-12-26 设备并发。** 开始时 HEAD 为 `3e99e2e`。并行前端分块工作在本次期间进入 `ae1a548`，本轮并发改动按用户要求纳入 GitHub main 提交，保留原有前端工作和日志。

- `packages/shared/src/index.ts` 增加 NodeRecord 自动模式、推荐值与 CPU 核数，以及 NodeCapacity、QueuedRun。服务端 `packages/server/src/db/{schema.sql,store.ts}` 增加 concurrency_auto、cpu_cores、安全迁移、recommendedConcurrency 和调额通知。PATCH maxConcurrency 传 1–32 锁定手动值，传 null 恢复自动，省略保留模式。
- `packages/server/src/ssh/{quick-connect,health-probe,windows-ps,resource-probe}.ts` 复用单行 POSIX 资源探测，读取 CPU、内存及可见的 cgroup v2 限额。重连不重写手动值。自动模式对低内存模式、低于 2 GiB 或未知内存取 1，其余约每 2 GiB 一路，内存预算至少 2 路，再按可用核数和 32 封顶。
- `packages/server/src/chat/{node-scheduler,agent-runner,delegation-runner}.ts` 的 refreshNodeCapacity、withNodeCapacity、executeHeadlessInSlot 统一处理主对话和委派，跳过被会话锁阻塞的等待者。新获原生会话 ID 同步加锁。等待 CLI 退出后再结束回复。写锁冲突短暂等待再试一次，移除按会话 ID 搜杀进程。委派仅确认会话失效时新开一次。
- `packages/server/src/ssh/node-pool.ts` 增加握手等待取消、控制队列优先停止、控制连接延迟退役、通道打开时限、断线释放及迟到回调清理。停止时先等待定向 PID 清理，再删除临时文件并交还会话。附件上传可取消。
- `packages/server/src/{events,routes/api}.ts` 增加 SSE connected 额度快照与 node.capacity 更新，按消息 ID 取消排队。前端 `packages/web/src/{api,store}.ts`、`packages/web/src/App.tsx`、`packages/web/src/pages/{FleetPage,ChatPage}.tsx`、`packages/web/src/components/{ChatMessageBlocks,MeshDrawer}.tsx` 接入 syncCapacity、ConcurrencyControl、侧栏和主对话及协同等待状态、取消按钮。按 32 ms 合并后台消息与设备状态，保留当前对话首帧即时忙碌。
- 新增 `packages/server/test/node-capacity.test.mjs`，补充 `packages/server/test/ssh-pool.test.mjs`、`packages/web/test/chat-queues.test.mjs`，更新 `PROJECT_STATUS.md` 和本文件。

**第二轮第 6 项，前端分块，基于 `3e99e2e`。**

- `packages/web/vite.config.ts` 将 JSX 运行时和 React DOM 客户端归入 React 分块，Motion 使用实际导入入口，xterm 核心单独分块，保留 CommonJS 兼容别名和默认告警阈值。
- `packages/web/src/{lib/use-deferred-panel.ts,App.tsx,pages/ChatPage.tsx}` 的 `useDeferredPanel` 只在打开时加载终端、协同和历史面板。关闭期间忽略迟到响应，已打开的终端和协同面板可保留选择和草稿。导入失败关闭面板并提示。
- `packages/web/src/{components/ChatMessageBlocks.tsx,components/MarkdownView.tsx,index.css}` 和聊天页按需加载 Markdown 及公式、高亮样式，等渲染器就绪再测量时间线。渲染器导入失败时当前页面显示纯文本，刷新后重试。新增 `packages/web/test/lazy-loading.test.mjs`，同步本文件与 `PROJECT_STATUS.md`。本批不含并行的设备并发改动。

**AI 带课和站内答题，合入附件优化后的 4fc5f9d 基线。**

- `packages/server/src/learning/{activities,assessment,chat,engine,model,runner,tools,types}.ts`、`packages/server/src/routes/api.ts`、`packages/shared/src/index.ts`。新增 `configuredTutor` 的模型配置适配、`coach` 上下文教学、`composeQuiz` 与 `evaluateQuiz`、`studyInput`、`runInlineCode`、`tryExercise`。保留原有课程和路径模式，空目录可按主题学习。导师配置编号及活动存入原 study_sessions。
- `packages/web/src/{api.ts,pages/ChatPage.tsx,components/StudyPanel.tsx,components/TutorPicker.tsx}`。接入导师选择、桌面分栏和手机切换，按题保存草稿，在线运行、提交、提示、交卷和重测。补充 `packages/server/test/learning.test.mjs`、`README.md`、`docs/learning.md` 和两份交接记录。

**第二轮第 5 项，附件生命周期，基于 `461dc8e`。**

- `packages/server/src/db/{schema.sql,store.ts}` 的 `message_uploads` 和 `ensureUploadReferences` 通过事务回填旧消息并安装触发器。按 URL 精确查询消息和有效租约。回滚候选按时间戳和 rowid 从目标开始取。
- `packages/server/src/{upload-cleanup.ts,routes/api.ts}` 的 `cleanupDetachedUploads` 和 `cleanupOrphanUploads` 每批最多 128 个文件，逐批复核引用。发送、编辑重跑和重新生成在更改历史或停止运行之前校验附件。
- `packages/web/src/{store.ts,pages/ChatPage.tsx}` 的 `restoreQueuedDraft` 先复核队列。合并后超过 10 个附件时暂停并保留草稿与队列。测试见 `packages/server/test/{db-optimization,upload-stream}.test.mjs` 与 `packages/web/test/chat-queues.test.mjs`。同步更新本文件和 `PROJECT_STATUS.md`。工作区内学习陪练有并行改动，其中 `routes/api.ts`、`ChatPage.tsx` 两个文件同时包含两项工作，提交前按差异核对。

**本地学习陪练，基于 5a07381，已纳入本轮提交。** 详见 [功能文档和完整文件清单](docs/learning.md)。新增 `packages/server/src/learning/{types,workspace,runner,progress,assessment,model,tools,engine,chat}.ts` 与 `packages/server/test/learning.test.mjs`。通过 `studyRoot`、`tutorTurn`、`startStudyTurn`、`recordDailyAssessment` 将目录边界、会话、真实运行、评分和档案回写接入既有聊天。同步修改共享契约、存储、事件、路由、侧栏、添加工作区弹窗、聊天页、消息组件和使用文档。

**第二轮第 4 项，旧轮次索引（基于 ccea965，本地提交）**

- `packages/server/src/db/store.ts` 的 `listEarlierPages` 按对话、页长和游标复用冻结的目录。最多保留最近 6 个对话和总计 12,000 条旧消息对应的索引。新增、用户正文更新、回滚、导入和删除清理对应缓存。助手流式输出不清理索引。消息 GET 路由及数据格式保持原样。
- `packages/shared/src/index.ts` 的 `chatTurnLabel` 按 Unicode 码点取前 72 个字符，修正纯空白提问的附件标题。新增 `packages/server/test/chat-lifecycle.test.mjs` 两项回归。另更新本文件与 `PROJECT_STATUS.md`。

**工作区折叠状态修复（基于已推送的 `95e028c`）**

- `packages/web/src/App.tsx` 的 collapsedWs 从 localStorage 的 `ovis_collapsed_workspaces` 初始化，状态变化后只保存折叠的工作区 ID，按钮增加 aria-expanded。更新本文件与 `PROJECT_STATUS.md`。验收标准：刷新后各工作区保留独立折叠状态。

**第二轮第 3 项，跨标签页队列。**

- `packages/web/src/store.ts` 的 readQueues、writeQueueKey、removeQueueItem、writePause、syncQueues、watchQueues 改为按对话与消息 ID 独立保存，暂停按对话保存。兼容旧队列，旧消息移除标记在最后一条消费后清理。更新 `packages/web/test/chat-queues.test.mjs` 及两份交接文档。未改动并行开发的数据库文件（详见 PROJECT_STATUS.md 的 SQLite Engine 条目）。

**第二轮第 1–2 项，基于已推送的 `8937c62`。**

- `packages/web/src/store.ts` 的 `compactHistory` 和 `packages/web/src/components/ChatTimeline.tsx` 在时间线挂载时保留近期尾页、通常 3 个旧页和受保护的可视、编辑、跳转或流式页。已淘汰页可按索引重取。完整结果与持续增长的尾部也能拆页。
- 新增 `packages/web/src/lib/conversation-markdown.ts` 的 `conversationMarkdown`，`packages/web/src/pages/ChatPage.tsx` 的复制与 /export 共用逐页读取，按时间顺序拼接，不填充聊天缓存。增加 `packages/web/test/chat-pages.test.mjs` 两项测试，并更新本文件及 `PROJECT_STATUS.md`。

首次交接前 `main` 与 GitHub `refs/heads/main` 均为 `6f6b302`。原始报告在开发容器的 `/workspace/Ovis-review-7141eb4.md`，对应修复前的版本。以下路径相对仓库根目录。

**第 1–7 项，提交 `959ac5e`**

- `packages/server/src/ssh/remote-history.ts` 的 `sftpReadSlice` 在读取中断时返回空结果。`packages/server/src/db/store.ts` 的 `importRemoteSession` 核对重叠区间后追加历史，保留原消息和关联。`packages/web/src/components/RemoteHistoryModal.tsx` 的 `handleImport` 支持独立副本。
- `packages/server/src/db/schema.sql` 的 `message_requests` 与 `packages/server/src/db/store.ts` 的 `findMessageRequest`、`rememberMessageRequest` 实现请求去重。`packages/server/src/routes/api.ts` 拒绝打断运行中的回复，先验证回滚目标，用 `primaryHandoffTimers`、`handoffGuards` 和 `sessionWriters` 防止停止后重启或旧任务写回。`packages/server/src/chat/agent-runner.ts` 保留失败前输出并标记失败。
- `packages/shared/src/index.ts` 增加 `rulesVersion`。`packages/server/src/skills/hub-skills.ts` 的 `writeProjectAgentsMd`、`replaceRule` 串行校验版本并通过临时文件替换。`packages/server/src/routes/skills-routes.ts` 返回冲突，`packages/web/src/components/ProjectConfigModal.tsx` 保留草稿并显示远端内容。
- `packages/web/src/App.tsx` 调整 SSE 重连顺序。`packages/web/src/store.ts` 的 `refreshAll`、`mergeRecent` 处理过期响应及实时消息。`packages/web/src/pages/ChatPage.tsx` 用 `canDispatch`、`dispatchingQueueRef` 约束队列，保护发送期间的新草稿并提供加载重试。`packages/web/src/api.ts` 传递请求编号、导入选项和规则版本。

**第 8–10 项，提交 `b3bbb08`**

- `packages/server/src/chat/node-scheduler.ts` 的 `withNodeCapacity` 供 `packages/server/src/chat/agent-runner.ts` 和 `packages/server/src/chat/delegation-runner.ts` 共用。排队可取消，嵌套派发遇满载返回忙碌，显式无效目录会阻止启动。
- `packages/server/src/ssh/node-pool.ts` 的 `acquireStream`、`releaseStreamSlot` 复用建连并回收失效连接。`packages/server/src/terminal/terminal-manager.ts` 按 `generation` 丢弃过期连接，`cd` 等待终端确认。`packages/server/src/routes/terminals-routes.ts` 等待结果，`packages/web/src/components/TerminalPanel.tsx` 在连接中禁用重连。
- `packages/server/src/db/store.ts` 的 `runningDelegationsOnNode` 与 `packages/server/src/routes/api.ts` 处理节点删除。模型发现只在 `refresh=1` 时主动查询。`packages/server/src/ssh/health-probe.ts` 使用单行 POSIX 探测。

**第 11–12 项，部分完成，提交 `959ac5e`、`c0bf3e9`、`6f6b302`**

- `packages/server/src/db/store.ts` 的 `listMessagesPage` 提供稳定游标，`hasStreamingMessage`、`hasRunningPeer` 直接查询运行状态。`packages/server/src/routes/api.ts` 接入分页及 `referencedAttachmentUrls`，批量检查回滚、编辑、删除等操作产生的候选附件。
- `packages/web/src/api.ts` 的 `getChatMessages` 传递分页参数，`packages/web/src/store.ts` 的 `loadOlderMessages` 按页合并，`packages/web/src/pages/ChatPage.tsx` 的 `handleLoadOlderMessages` 补偿滚动高度。首屏取最近 120 条。
- `packages/server/test/chat-lifecycle.test.mjs` 覆盖历史、分页、调度、幂等、回滚、失败状态、会话归属和回传。`packages/server/test/project-rules.test.mjs` 增加并发保存与写入中断场景。各批结果见 `PROJECT_STATUS.md`。本次仅补写 `HANDOFF.md` 与该日志。

**第 11 项复测与修复，提交 `dbc104e`**

- `packages/web/src/store.ts` 的 `loadOlderMessages` 保留同时间戳的服务端顺序，核对请求序号和分页对象，忽略回滚和重连前的旧响应。`limitHistoryCache` 保留最多 6 个非活动对话，每个最多 120 条。`packages/web/src/pages/ChatPage.tsx` 用提交前后的元素位置补偿滚动。新增 `packages/web/test/chat-pages.test.mjs` 和工作日志。

**第 12 项，附件清理与流式更新**

- `packages/server/src/upload-cleanup.ts`、`index.ts` 每批检查 128 个目录项。`db/schema.sql`、`db/store.ts`、`routes/api.ts` 支持附件续期、发送时检查和部分字段更新。`packages/shared/src/message-stream.ts`、`index.ts` 及 `packages/web/src/App.tsx`、`api.ts` 支持可选增量 SSE 与附件续期。回归文件为 `packages/server/test/upload-stream.test.mjs`。
- 草稿和队列附件从最后一次续期起保护 30 天，网页每 6 小时续期。离线超期可能被清理。SQLite 仍保存完整正文。

**第 8–10 项复测与补修**

- `packages/server/src/ssh/node-pool.ts` 的 `connectNewClient`、`drainQueue`、`runExecOnClient`、`execStream`、`openSftp` 和 `releaseStreamSlot` 处理握手中断、迟到的通道、同步抛错及重试回收。旧连接的错误不会关闭新控制连接。`packages/server/src/terminal/terminal-manager.ts` 的 `attachRemoteShell` 和 `cd` 在退出时立即取消目录确认。
- 补充 `packages/server/test/{ssh-pool,terminal-lifecycle,chat-lifecycle}.test.mjs`，覆盖冷启动、重连、退出、主对话与协同任务取消排队、跨设备隔离、模型缓存和探测。保留了交接后已有的聊天界面、终端测试及 `/goal` 提交。

**第 2 项跨标签页队列补修**

- 第 8–10 项修复已推送并核对到 `024fabe`。本批修改 `packages/web/src/store.ts` 的 queueStorage、syncQueues、watchQueues，`packages/web/src/App.tsx` 的队列监听及 SSE 首帧处理，`packages/web/src/pages/ChatPage.tsx` 的队首复核、Web Locks、停止和目标格式，并新增 `packages/web/test/chat-queues.test.mjs`。

**并行开发的设备隔离功能**

- packages/server/src/{config.ts,index.ts,db/schema.sql,db/store.ts,chat/agent-runner.ts,mcp/server.ts,routes/api.ts,terminal/terminal-manager.ts}、packages/shared/src/index.ts、packages/web/src/{api.ts,pages/FleetPage.tsx} 增加 isolated 开关、MCP 限制及 HUB_BLOCKED_CLIENT_SUBNETS 网段过滤。

**第 11 项，跨页导航与动态高度虚拟化，提交 `d3e47ad`**

- 本批从干净的 `88a70c2` 开始。修改 `packages/shared/src/index.ts` 的 `ChatHistoryPage`、`chatTurnLabel`，`packages/server/src/db/store.ts` 的 `listEarlierPages` 和 `packages/server/src/routes/api.ts` 的消息 GET 路由。首屏请求可选 `index=1`，附带旧页的首条 ID、分页游标以及用户提问的 ID 和短标题。旧页不返回助手正文或步骤。
- `packages/web/src/api.ts` 和 `packages/web/src/store.ts` 的 `initialPage`、`loadOlderMessages` 支持直接取目标页、按位置插入、继续补页和拒绝过期响应。切换后清掉非活动对话的旧页索引。
- 在 `packages/web/src/pages/ChatPage.tsx` 接入新组件 `packages/web/src/components/ChatTimeline.tsx`。其中 `historyGaps`、`timeline`、`rowAt`、`measure` 和 `jump` 负责合并空缺页、按实测高度定位、仅渲染视口附近消息并保留正在编辑的行。修改 `packages/web/src/components/ChatTurnNavigator.tsx` 和 `ChatMessageBlocks.tsx`，移除对全部已挂载元素的依赖，标记当前轮次并跟踪编辑状态。远距离跳转直接定位。
- 在 `packages/server/test/chat-lifecycle.test.mjs` 和 `packages/web/test/chat-pages.test.mjs` 增加 4 项回归。本次另更新 `HANDOFF.md` 和 `PROJECT_STATUS.md`。

## 3. 已运行验证与真实结果

**右上角工具菜单。** 隔离容器内 `bash .git/ovis-history/check.sh` 三包源码检查通过，`bash .git/ovis-tools/run.sh --test --test-concurrency=1 --test-reporter=spec packages/{server,web}/test/*.test.mjs` 共 174 项，172 通过，0 失败，缺 Python 3 跳过 2 项。此前从另一客户端关闭学习模式后笔记仍显示，自动保存收到 403。修复后 .git/ovis-tools 下 flow.mjs、ui.mjs 和 menu-check.mjs 通过，覆盖工作区切换、关闭和恢复学习模式、草稿、键盘导航、长名称和双主题 320–1440px 布局。使用 Chromium、内存 SQLite 和模拟数据。

**主题与布局。** 前端源码映射 tsc --noEmit、串行回归 66/66、空白检查通过。Chromium 双主题抽帧、320–1440px 布局、触摸模拟、键盘、设备三态和菜单通过。模拟预览在 dist/ovis-layout.html 和 dist/ovis-theme-transition.webp，后者拍摄于布局调整之前。

**主对话发送。** Node 22.24.0，`bash .git/ovis-history/check.sh` 三包源码映射 no-emit 通过，`bash .git/ovis-delivery/run.sh --test --test-reporter=spec --test-concurrency=1 packages/{server,web}/test/*.test.mjs` 共 171 项，169 通过、0 失败，2 项缺 Python 3 跳过。聊天生命周期及队列 41/41 通过。使用内存 SQLite、模拟执行器和 Chromium。丢失成功响应后重试，模拟执行和用户消息各从 2 次降到 1 次。工作区模式不符在 700 ms 内从 4 次 POST 变为 1 次并暂停。深色 1440×900 和浅色 320×660 通过发送前后刷新、新稿保留、忽略、切换对话与慢请求顺序验证。首次慢请求脚本在队列尚未消费时提前断言，改为等待实际队列和运行状态均清空后两种主题通过。双标签页启用和禁用 Web Locks 各 6/6。临时脚本存放在本容器 `.git/ovis-delivery/`，不入库。

**2026-12-26 学习区体验复查。** 三包源码映射 tsc --noEmit 通过。首次测试因 Vite 已关闭报 transport was disconnected，调整测试模块加载顺序后练习测试 6/6，串行全仓 163/165 通过，0 失败、2 项因缺 Python 3 跳过。Chromium 深浅主题、临时课程和模拟导师跑通继续练习、提示、改错重交、切题、手机刷新、跳过补答和交卷。

**前端四项修复与协同增量。** Node 22.24.0，`bash .git/ovis-history/check.sh` 三包源码映射类型检查通过，`bash .git/ovis-ui4/run.sh --test --test-concurrency=1 --test-reporter=spec packages/{server,web}/test/*.test.mjs` 工作区 160/162 通过。仅叠加本轮改动的 `1f39e81` 快照 149/151 通过。两次均 0 失败，2 项缺 Python 3 跳过。首次删除用例误用已满的草稿，隔离数据后通过。首次临时快照的零上下文补丁插错了解码器位置，已用带上下文补丁重建并检查位置，以上采用修正后结果。

- Chromium 双主题、内存库和模拟请求。原 360 宽度目录与模型分别越界 201 和 109 px，修后 320、360、768、1440 宽度检查越界均为 0。超长设备名、额度、菜单打开时改宽及模型缓存检查通过。两种选词回车从两次误发降至零，普通发送、换行、两对话慢上传和 11 个附件截至 10 个通过。刷新恢复两个 Agent 草稿，发送中刷新不自动提交，手动重试复用原编号且保留新稿。
- 单连接 256 帧，每帧增加 1 KiB 正文，五个步骤各 800 个 ASCII 字符。协同 SSE 从 34,899,712 降至 1,306,769 字节，降低 96.26%。正文追加、改写、步骤变更、断线重连、终态与旧客户端全量兼容通过。321 条同时间戳记录补页位移 0 px。模拟断线和 HTTP 500 的网络报错符合预期。临时脚本在 `.git/ovis-ui4/`，不入库。未构建生产包、连接设备、访问运行库、部署或推送。

**工作区笔记。** 从 `1f39e81` 仅叠加笔记功能的临时快照通过三包源码映射 `tsc --noEmit`，串行源码回归 156 项中 154 通过、0 失败、2 项缺 Python 3 跳过，含笔记 11/11。容器 Chromium 和临时库通过深浅主题 1440×900、360×800、320×568 的入口、搜索、延迟保存、刷新、模拟断网和重试、双标签冲突另存、删除保护与聊天草稿检查。临时脚本在 `.git/ovis-notes/`。

**协同历史分页与检索。** Node 22.24.0，`bash .git/ovis-history/check.sh` 三包源码映射 no-emit 通过，`bash .git/ovis-pages/run.sh --test --test-reporter=spec --test-concurrency=1 packages/{server,web}/test/*.test.mjs` 全仓 145 项中 143 通过、0 失败、2 项因缺少 Python 3 跳过，空白检查通过。中途并行草稿改动曾报 TS2339，待 send 与 dismiss 的类型拆开后复跑通过。Chromium 回环、临时内存库和模拟执行器在深浅主题 1440×900、360×800 和 320×568 检查了布局。321 条同时间戳记录分 7 页，直达旧卡片、补页位移 0px、第 2 页断流后继续取第 3 页、搜索过期响应、500 后重试以及另一个对话增加 301 条后刷新、重连、取消排队和停止运行均通过。首次脚本缺同设备第二个智能体样例，补全后通过。模拟 500 和断流会出现预期的网络报错。临时脚本在 `.git/ovis-pages/`。2,000 条记录各约 1 KiB 回复、5 个各含 800 字符的步骤，目录 496,001 字节，50 条正文 285,558 字节，单条命中检索的 7 次中位耗时 17.84 ms。未构建生产包、操作运行库、访问外部设备、部署或推送。

**协同脉络。** Node 22.24.0，三包源码映射 `tsc --noEmit` 通过。六项协同测试通过。全仓串行源码回归 124 项中 122 通过，0 失败，2 项因缺少 Python 3 跳过。首次与浏览器并行有 Vite 端口占用提示，错开后复跑无该提示。Chromium、内存 SQLite、回环 SSE 与模拟 SSH 在双主题验证 1440×900 和 360×800，另检查 320×568。125 条记录首次从顶栏打开挂载 4 条正文，目录跳转后新任务到达时位移 0px。验证了搜索、状态、拓扑、步骤、键盘、复制、跨对话与同机不同 Agent 草稿、延迟 409、排队取消及手动回传。主聊天 400 条连续遍历、编辑、分支和回滚通过，切换、变高和 SSE 阅读位移 0px，补页偏差约 0.17px。初次禁用 Vite 开发 WebSocket 曾报 `WebSocket closed without opened.`，恢复后重跑双主题通过。临时脚本在 `.git/ovis-mesh/`。

**多对话并发前端续接。** Node 22.24.0，`bash .git/ovis-history/check.sh` 三包源码映射 no-emit、独立前端快照 no-emit 和 `git diff --check` 通过。临时数据目录，`GOMAXPROCS=2 RAYON_NUM_THREADS=2 taskset -c 0-3 bash .git/ovis-parallel/test.sh packages/{server,web}/test/*.test.mjs` 串行源码回归 124 项，122 通过，0 失败，2 项因缺 python3 跳过。复现并修复重连旧快照覆盖刚完成的协同结果。

- 容器内 Chromium，Vite 开发模式，内存 SQLite、回环 SSE、模拟 SSH，对照本批开始前的前端源码快照。当前对话保持打开，10 个后台对话每隔 120 ms 各推 1 次协同进度，共 5 轮。状态通知 50 → 5 次，StrictMode 下 ChatPage 函数执行 100 → 0 次，原有 732 ms 长任务消失。额外 60 个空闲对话，10 个对话突发提交、设备额度 2，三轮各自最长任务 362/298/279 → 55/64/62 ms。双标签页提交场景，深浅主题最长任务分别 226/250 → 129/113 ms。仍有超过 50 ms 的长任务。
- 并行改动合并后重新验证双主题 1440×900 和 360×800 下调额、排队、主对话和协同取消、强制断流重连。双标签页队列启用和关闭 Web Locks 各 6/6。6 个运行或排队对话下验证置顶、重命名时调额、菜单和拖动分组、键盘切换、保留草稿、搜索及删除。临时脚本与结果在 `.git/ovis-parallel/`，不入库。

**上下文与 Token 仪表，Node 22.24.0。** `npm run build` 全包通过。前端串行回归 26/26 通过，新增 5 项仪表测试全通过，`git diff --check` 通过。全仓串行回归共 124 项，121 通过、2 项因容器缺少 Python 跳过，1 项首次因进程资源竞争报 `spawn /usr/local/bin/node EAGAIN`，单独重跑该用例通过。未部署、重启或访问生产数据。

**设备并发，Node 22.24.0。** 容器内 `bash .git/ovis-history/check.sh` 三包源码映射 tsc --noEmit 通过。`TMPDIR="$PWD/.git/ovis-capacity" HUB_DATA_DIR="$PWD/.git/ovis-capacity/data" node --experimental-transform-types --import ./.git/ovis-history/source.mjs --test --test-reporter=spec --test-concurrency=1 packages/{server,web}/test/*.test.mjs` 共 106 项，104 通过、0 失败、2 项学习 Python 集成因缺 python3 跳过。POSIX 发现命令 sh -n 和 git diff --check 通过。

- Fastify inject、内存 SQLite、真实调度与连接池、替换 ssh2 传输。2 工作区、4 Agent、10 对话的 1/2/4/8 档改前改后实测峰值均为 1/2/4/8。2 升 8 不结束已有任务，改前 100 ms 后仍为 2，改后 PATCH 至下一次 setImmediate 在 8.33 ms 时已达 8。8 降 1 无中断。32 个并行 CLI 使用 7 条流连接，通道分配为 5/5/5/5/5/5/2，另有独立控制连接。验证多设备并行、同会话隔离、协同循环拒绝、取消竞态、停止重试、断线和异常释放。
- 12 GiB、8 核模拟节点，10 个对话，每批保持 30 ms，预热后 7 次总耗时中位数 192.40 → 87.26 ms，自动上限 2 → 6，5 批 → 2 批。手动 11 重连后改前变 2，改后仍为 11。临时 SQLite 文件验证重新打开、旧库默认值识别、手动值等于推荐值仍锁定和恢复自动。最初旧库报 `no such column: mem_total_mb`，已补兼容迁移并复测。
- Chromium、Vite 开发模式、双标签页、真实 SSE 和模拟 SSH。两种主题在 1440×900 和 360×800 下通过步进、输入、恢复自动、主对话及协同排队取消、刷新与强制断线恢复。调额期间设备列表 GET 无新增。10 对话突发提交，功能初版逐帧更新最长任务深/浅 1095/1088 ms，最终版 253/296 ms，仍有长任务。初次定位器重复匹配历史取消记录、旧 Vite 缓存及禁用开发 WebSocket 的测试问题已修正，用独立缓存重新验证。断流时可见预期网络报错。临时脚本和日志在 `.git/ovis-capacity/`，不入库。

- 前端分块在 `3e99e2e` 独立快照中仅叠加本批 8 个前端文件。Node 22.24.0 三包源码映射 `tsc --noEmit` 通过，串行源码回归 86 项中 84 通过、0 失败、2 项因缺少 Python 3 跳过。新增测试修前观察到空对话加载三个模块，修后按需渲染与 xterm 入口检查均通过。
- Chromium 两种主题，预热 Vite 开发依赖后用新页面对比，空对话非 API 请求均从 66 降至 42。纯文本用户消息不加载 Markdown。验证了公式、高亮、历史预览、协同草稿、终端加载中取消、重新打开保留标签、模拟 WebSocket 下 DECRQM 应答。阻断分块请求时曾复现白屏，修后保留聊天和输入框。400 条同时间戳消息，切换和 SSE 阅读位移 0px，补页偏差约 0.17px，编辑、分支和回滚通过。仅做容器内源码验证，生产包大小和旧告警待 Hub 复测。

- AI 带课在 Node 22.24.0 上通过 `bash .git/ovis-history/check.sh` 三包源码映射 no-emit。使用 `TMPDIR="$PWD/.git/ovis-history" node --experimental-transform-types --import ./.git/ovis-history/source.mjs --test --test-concurrency=1 --test-reporter=spec packages/{server,web}/test/*.test.mjs`，当前工作区 84 项中 82 通过、0 失败、2 跳过，含并行附件改动。单独学习测试 17 通过、2 跳过。没有 python3，文件和在线 Python 两项集成未跑。浏览器试跑正确显示“Hub 缺少 python3，未运行”。Chromium、内存库、临时课程、模拟模型通过配置导师、听讲、提示、答错和重答、切题保存、双主题桌面与手机、刷新续答、交卷和报告。临时脚本在 `.git/ovis-history/guided/`，不入库。未访问生产课程或外部模型。

- 附件生命周期在 Node 22.24.0 使用源码映射做三包 `tsc --noEmit` 和前后端串行测试。基于 `461dc8e` 单独验证本批，77 通过、1 跳过。含并行学习陪练改动时 80 通过、2 跳过，两次均无失败，跳过项依赖 Python 3。Chromium 深浅主题均通过 11 个附件续期、超限撤回后刷新保留、减到 10 个后完整撤回并刷新、无自动发送。临时目录和内存 SQLite 验证分批删除时新增消息与续期保护，临时旧库验证迁移、重开、分支和回滚。未访问运行库、构建、部署或推送。
- 临时基准用 10,000 条带附件的消息、1,024 个超过 24 小时的文件，9 轮每轮删除 384 个，保留 512 个消息引用及 128 个有效租约。清理中位数 379.99 → 19.63 ms。内存 SQLite 占用 3,260,416 → 4,251,648 字节。首次升级需回填，后续写入也需维护索引。租约仍从续期算起保护 30 天。

- 学习陪练在 Node 22.24.0 上通过三包源码映射 tsc --noEmit。全量串行源码回归 71 项中 70 通过，0 失败，1 跳过。容器没有 python3，Python 与 seccomp 联合用例未运行。子进程超时用真实 Node 进程验证，批改证据及模型用受控测试替身。Chromium 通过无设备本地入口、进度面板、拒绝代写、刷新后续答、报告、已有工作区切换和深浅主题桌面及移动端检查。没有实际课程目录或模型联调。

- 第 4 项在隔离容器通过三包源码映射 tsc --noEmit、串行源码回归 58/58、内存 SQLite 导入失效检查和 git diff --check。首次与浏览器脚本并发时 Vite 报 WebSocket server error: Port 24678 is already in use，分开复跑后没有端口错误。Chromium 双标签页分别启用和禁用 Web Locks，各 6/6 通过。无锁可重复请求，实际一条用户消息且只执行一次。
- 本地临时脚本 `.git/ovis-history/turn-check/bench.mjs`，内存库、每条 800 字符、助手 5 步、17 次中位数。2,000 / 10,000 条消息下，首次索引 9.84 / 55.88 ms 降至 7.82 / 40.76 ms，命中约 0.001 ms，重复 GET（Fastify inject，limit=120&index=1）17.20 / 67.51 ms 降至 7.41 / 12.27 ms。响应仍为 447,301 / 871,388 字节。超过上限时跳过缓存，首次扫描和响应仍随历史增长。

- 工作区折叠：`node_modules/.bin/tsc --noEmit -p .git/ovis-history/web.json` 通过。Chromium、内存 SQLite、两个工作区，首次定位器同时匹配侧栏和工具栏（strict mode violation），改用精确按钮名后连续刷新三次，单独折叠、全部折叠、再展开一个均通过，检查了按钮状态和实际对话可见性。未构建或部署该修复。

- 第 3 项：双 store 交错写入，修前追加、撤回、暂停冲突 3 项失败，修后队列 7/7。前端源码映射类型检查通过，`TMPDIR="$PWD/.git/ovis-history" node --experimental-transform-types --import ./.git/ovis-history/source.mjs --test --test-concurrency=1 --test-reporter=spec packages/{server,web}/test/*.test.mjs` 含并行数据库用例 56/56 通过。未做本批真实浏览器双页复测或生产构建。独立键防止不相干写入互相覆盖，并非多键事务；同一暂停开关最后写入生效，存储失败只保留在本页内存。

- 第二轮：`node_modules/.bin/tsc --noEmit -p .git/ovis-history/web.json` 通过。源码回归 47/47，并行时有 `WebSocket server error: Port 24678 is already in use`，加 `--test-concurrency=1` 串行复跑 47/47 无端口提示。1,200 条同时间戳消息测试中缓存缩到 480 条，新增流式消息后为 481。Chromium 双主题各 6 次跨页跳转，含已淘汰页回读，切换 0px，复制 1,200 条顺序完整。最初浏览器脚本在异步复制结束前读到空串；等待复制完成后通过，浅色主题 /export 下载与复制内容一致。未构建、部署或推送本批。

- 隔离容器续接：确认本地 `main` 为 `1eca2ef`，比本地跟踪的 `origin/main`（`88a70c2`）多 `d3e47ad`、`1eca2ef` 两次提交。复跑三包 `tsc --noEmit`、源码回归 45/45 和 `git diff 88a70c2..HEAD --check` 均通过。仅含这两次提交的增量包已在只有基线历史的临时本地仓库中导入，`git fsck`、提交与文件树比对均通过。包不含本轮未提交的文档更新。未访问 Hub 或 GitHub。
- 当前为隔离容器，Node 22.24.0，未连接 Hub、其他设备或 GitHub。使用临时路径映射让三包 `tsc --noEmit` 检查本次 shared 源码，全部通过。用 `node --experimental-transform-types --import ./.git/ovis-history/source.mjs --test packages/{server,web}/test/*.test.mjs` 将测试中的 dist 引用转到本次源码，45/45 通过。只有 Node 实验特性警告。Git 空白检查通过。没有执行生产构建、部署或重启。
- `bash .git/ovis-history/bench.sh` 在本容器用 Chromium 1440×900、Vite 中间件、内存 SQLite、模拟设备和 400 条同时间戳消息，对照 `88a70c2` 与本次源码。两种主题各 3 次切换，最长任务从 254–362ms 降至 54–120ms，首屏主区 DOM 从 4,980 降至 583，加载四页后从 16,181 降至 748。连续滚动遍历 400 条，顺序正确，主区峰值 795，导航浮层关闭。切换 0px，补页偏差约 0.17px，行高变化及阅读旧消息期间的 SSE 追加均为 0px。
- 两种主题均验证了从尾页跳到第 12 号消息只发 1 个旧页请求、返回 290 再跳到 100、补齐全部页、切换草稿、编辑中滚出视口再返回、底部流式跟随、界面分支与回滚。最初连续跳转出现 `locator.evaluate: Timeout 5500ms exceeded`，已修复补页滚动事件覆盖定位的问题。另一次高度变化断言失败，改用 ResizeObserver 的 border-box 后通过。临时测试工具仅在本地 `.git/ovis-history/`，未入库，其他环境请使用下节标准命令。
- 2,000 条合成消息，每条 800 字符，助手每条 5 个步骤。未压缩全量 JSON 5,788,014 字节，最近 120 条 347,337 字节，附加旧页索引共 447,030 字节。索引查询仍随历史长度增长，10 次耗时 9.9–19.2ms。
- 以下为之前批次的历史记录。

- 隔离功能提交前三个包 tsc --noEmit 通过，已有构建产物回归 41/41，内存 SQLite 隔离开关及 IPv4 网段匹配测试通过。本次未重新构建或部署。

- Hub 隔离构建产物通过 `node --test packages/{server,web}/test/*.test.mjs` 41/41。Chromium 双标签页复现撤回后仍发送、停止后重启、追加丢失，修复后有无 Web Locks 各 6/6。无锁时可有两个同编号请求，服务端只创建一条用户消息、执行一次。localStorage 完全同时写入仍无事务保证。
- 双主题 400 条同时间戳消息切换 0px、翻页偏差 0.25px，最长任务 259–293ms。加载 120、240、360、400 条时主区 DOM 为 4980、9783、14583、16181。已加载导航、分支、回滚通过。Git HTTPS 曾超时退出 124，改用官方 GitHub Git Data API 比对树和提交 SHA，再非强制更新分支成功。

- 第 8–10 项在 Hub 的开发工作区通过全量构建与前后端回归 38/38。模拟 10 个并发冷启动 SFTP 通道只建 2 条连接，每条 5 个通道。已复现并修复握手中断悬挂、迟到回调、同步异常回收及终端退出后目录误确认。未在真实设备上启动终端或 Agent。以下为历史记录。

- 第 12 项隔离全量构建及前后端测试 21/21 通过。Chromium 验证续期、流式追加及改写。256 次更新的 SSE 从 34.83 MB 降为 1.56 MB，500 个 URL 引用检查从 89.5ms 降为 1.6ms。详细条件见 PROJECT_STATUS.md。上一批提交已推送并核对至 a14d144，以下为历史记录。

- 最新一轮独立目录 `npm run build` 通过，`node --test packages/{server,web}/test/*.test.mjs` 通过 17/17，合回工作区后前端 5/5，空白检查通过。Chromium 双主题 400 条同时间戳消息，修前翻页乱序且偏移 14,426px，修后四页顺序正确，翻页偏差 0.25px，切换 0px，首屏 DOM 4,978，六轮最长任务 268–296ms。已验证加载后的导航和分支回滚接口。
- GitHub 查询报 `GnuTLS recv error (-110)`，HTTP/1.1 推送超时退出 124，重新核对远端后继续。以下为历史记录。

- 上轮日志记录 `npm run build` 全量通过。第一批在 Chromium 配合模拟 SSH/SFTP 验证了队列、草稿、重连、重试、规则冲突及移动端双主题。分页后的浏览器性能尚未复测。
- 本次在 Node 22.24.0 上重跑 `node --test packages/server/test/*.test.mjs`，12/12 通过，0 失败。仅有 `ExperimentalWarning: SQLite is an experimental feature and might change at any time`。本次未重跑构建或浏览器测试。
- `git diff df52c67..HEAD --check` 和 `git diff --check` 通过。`git ls-remote origin refs/heads/main` 核对到 `6f6b3021104ee2f317575a823aaa3f59bf3e04cd`，上轮推送超时已恢复。以上提交号不含本次文档提交。未部署或重启服务。

## 4. 未完成事项与下一步第一条指令

**右上角工具菜单。** 本次隔离验证结束。后续在获准的 Hub 独立目录先执行 `git status -sb`，确认包含新增的 ChatToolsMenu.tsx，再按下方标准流程构建并复查真实手机及 Python。无需重复历史任务。

**主题与布局。** 容器内已完成。后续如需发布，先在授权的 Hub 独立工作目录核对 git status -sb，再构建前端并复查真实手机与中文字体。下方历史任务独立保留。

**2026-12-27 主题切换回退。** `npm run build -w packages/web`、前端串行回归 68/68 和 `git diff --check` 通过。Chromium 复测标准 View Transition、API 抛错回退及卡住 Promise 后的再次点击，深浅主题与 `agenthub_theme` 均正确更新。当前隔离容器未连接用户电脑，无法替用户浏览器清缓存或重启 Hub。

**2026-12-26 核心功能优化建议。** 本批主对话发送已完成容器验证，后续每次选一项独立验证。真实设备与生产构建留给获准的 Hub 独立目录。

1. 优先复现「主控忙碌 → 回传已排队 → 重开库」。在临时库中，已完成的协同结果仍在，重建服务后等待 1.75 秒未回传，手动补发一次成功。检查 `routes/api.ts` 的 pendingPrimaryHandoffs 和 `db/store.ts` 的 hasPrimaryHandoff。建议只持久化待回传的意图，重启后提示确认，停止、回滚或删除时清理。验收时确认无重复执行、无自动重放远端任务。
2. 按需加载协同目录。实测 10,000 条合成协同、3 条主聊天消息，`GET /api/chats/:id/messages?limit=120&index=1` 未压缩共 2,951,737 字节，其中目录占 2,950,001 字节，Fastify inject 9 次中位数 110.89 ms。建议首屏只取可见消息的协同摘要和活动任务，打开协同脉络再加载目录。复测跨页定位、拓扑计数、检索和取消。
3. 在 `chat/node-scheduler.ts` 的排队快照中补齐入队时间，区分等待设备额度和等待同一会话。重连后保持等待时长，复测调额、会话锁和取消。

**2026-12-26 学习区体验复查。** 学习区本批已完成。后续建议先核对 git status -sb，在获准的 Linux Hub 独立目录验证 Python 真实样例和导师。下一轮学习体验优先考虑从错题生成针对性复练，关联原答案与讲评，允许手动保存为工作区笔记。

工作区笔记的隔离验证已完成。生产构建仍待授权的 Hub 工作目录，沿用下方标准构建和回归命令，勿操作运行库。

### 2026-12-26 协同脉络四项优化验收

四项均已在隔离容器完成。后续在获准的 Hub 目录先执行 `git status -sb && git log -3 --oneline`，再用独立 HUB_DATA_DIR 执行下方构建和串行回归。用真实手机输入法与软键盘复查候选词、菜单和多附件，验证协同断线与响应丢失后的手动重试。

1. **追问重试只执行一次，已完成。** 前端随失败草稿保存请求编号，服务端在委派记录写入编号和参数摘要，按对话及编号唯一约束。模拟响应丢失后原样重试只执行一次，自动回传一次。并发重试、取消、主动重发与数据库重开通过。同一标签页刷新可保留草稿及重试编号。旧客户端未传编号的请求不去重。 若响应丢失且用户已输入下一条，原追问单独显示为待确认，重试或忽略均保留新草稿。
2. **合并自动与手动回传，已完成。** `schedulePrimaryHandoff` 按委派 ID 去重。手动提前回传时只取出选中的结果，其他结果保留原定时器。停止对话取消待发批次和迟到回调。SQLite 的 `delegation_handoffs` 与回传提问同事务写入，重开数据库后仍生效。回滚删除该提问后，保留的协同结果可再次手动回传。升级前没有关联记录的历史消息不做推断。50 ms 重叠从两轮降为一轮，350 ms 边界、忙碌、批量、并发重试、停止和双主题桌面及手机复测通过。
3. **按对话分页查协同记录，保留活动任务，已完成。** 活动快照独立获取，当前对话目录支撑卡片、计数和拓扑。协同面板按页签、节点、状态及关键词取正文页，支持旧任务直达、继续补页及失败重试。同时间戳顺序、跨对话隔离、刷新重连和单项取消已验证。
4. **协同流式回复按增量传输，已完成。** `/api/events?delta=1&delegationDelta=1` 分别协商聊天与协同。首帧、改写、每 32 帧和终态全量传输，重连清空基线。未传 `delegationDelta=1` 的客户端仍收完整协同事件。

### 既有批次的 Hub 验收

协同脉络隔离验证完成。仅在授权的 Hub 独立目录中运行下方标准构建和回归，检查生产包的按需加载和真实设备的追问、取消与回传。当前隔离容器无需连接任何设备。

多对话前端续接已完成容器内验证。下一步仅在获准的 Hub 环境中执行下列步骤。复测时增加 60 个空闲对话，分别记录 10 个对话同时提交、后台协同连续输出、切回正在执行的对话时的生产包长任务。确认新文件 `packages/web/src/components/ConversationRow.tsx` 和 `packages/web/src/lib/chat-events.ts` 均在验证目录内。

**本轮隔离验收结束。** 以下实机步骤仅在用户授权的 Hub 环境中进行。当前隔离容器无需执行。

1. 先执行 `git status -sb && git log -5 --oneline`，确认保留并发改动及并行分块成果。在 Hub 独立目录用 Node 22.13+ 执行 `npm run build && node --test --test-concurrency=1 packages/{server,web}/test/*.test.mjs`，使用独立临时 HUB_DATA_DIR。
2. 如有获准的测试设备，在独立工作区复测各档真实进程峰值、低内存保护、SSH 服务端通道限制、断网清理及上下游配额，记录生产前端长任务。
3. 保持其他优化暂停。未经要求不要部署、重启、推送或操作生产数据库。

下列旧任务仅作历史记录。

学习功能的第一步是在有权限的 Linux Hub 独立目录运行下方构建及串行测试，核实两个 Python 用例均执行。第二步按 `docs/learning.md` 选择可信模型，用临时课程验证 AI 出题、Python 运行、改错、交卷后复跑与反馈。第三步确认无误后再按用户要求安排发布。保留并行附件改动，两个方向在路由、聊天页及交接文档中有共同文件。

学习陪练的下一步在 Linux Hub 独立工作目录完成。先确认 Python 3、libseccomp2、Node 22.13+，运行 `npm run build && node --test --test-concurrency=1 packages/{server,web}/test/*.test.mjs`，确认 Python 用例没有跳过。按 [使用文档](docs/learning.md) 使用临时学习目录和独立 HUB_DATA_DIR 演练真实脚本与可信模型。以下是原任务的后续事项。

先执行 `git status -sb`，工作区折叠修复已随本次文档一起提交，无需重复处理。此前前后端至 `95e028c` 均已推送并核对。折叠偏好仅适用于当前浏览器和站点，禁用存储时只在本页有效。

1. 在具备权限的 Hub 独立工作目录执行 `git status -sb && git log -3 --oneline`，确认包含本轮分块改动。用 Node >=22.13 运行 `npm run build && node --test --test-concurrency=1 packages/{server,web}/test/*.test.mjs && git diff 88a70c2..HEAD --check`。保持 shared、server、web 构建顺序。不要部署、重启或操作运行库。
2. 对照旧产物 `TerminalPanel` 的 515.32 kB 告警，记录 `vendor-xterm`、面板和入口的实际大小。检查空对话没有提前请求终端、协同、Markdown 或 KaTeX，打开面板后验证 DECRQM、收起重开和草稿恢复。保留 xterm.js 别名，沿用默认告警阈值。
3. 将 Hub 构建及回归结果追加到 `PROJECT_STATUS.md`，更新交接状态。

## 5. 关键约束与已排雷结论

**右上角工具菜单。** 普通工作区笔记接口返回 403，重新开启学习模式即可访问已保存笔记。若另一客户端关闭学习模式，未保存的笔记仅保留在当前页面内存，刷新前需重新开启并打开笔记。设备 Python 按对话作答，本地课程按练习和测评作答。此次未构建生产包、部署、重启、推送或访问设备及运行库。

**主题与布局。** 减少动态效果或缺少 View Transitions API 时直接换色。View Transition 捕获抛错时也同步换色，过渡 Promise 超时会清除点击锁。容器只有 Open Sans，静态预览使用打开页面的设备字体。已运行前端生产构建，尚未部署或重启 Hub。

**主对话发送。** 普通输入框与队列使用原有 SQLite message_requests。默认维护会清理超过 7 天的编号，回滚删除对应消息也会清掉编号。用户显式重试前应核对旧记录。未启用 Web Locks 时多个标签页仍可能提交同编号的请求。浏览器存储不可用时只保留内存副本。本轮未改学习快捷操作、手动重新生成或 SSH 断线后的执行策略，未运行 Hub 构建、连接设备、部署或推送。

**2026-12-26 学习区体验复查。** 仅容器验证，未执行生产构建、部署或重启。练习草稿和选题按当前标签页保存。保留工作区笔记和其他并行改动。

- 工作区笔记存在 Hub SQLite，按工作区 ID 隔离。同目录的不同工作区不共享笔记。不写入项目目录或自动发送给 Agent。打开时按工作区读取全部笔记并在前端检索，未保存内容仅驻当前编辑器。标题上限 160，正文上限 100,000，按 JavaScript 字符串长度计。
- 学习工作区自 `fc01222` 起有两个入口，详见 [使用指南](docs/learning.md)。在线设备的「学习模式」由所选 Agent 在当前目录带课，卡片填入提示词后需发送。设备学习对话现有独立 Python 答题区，Hub 受限试跑，当前 Agent 负责提示和批改。结构化测评和交卷保留在本地课程。模拟设备和浏览器双主题验证通过，真实设备、导师和 Python 仍待 Hub 验收。
- 当前对话在首屏随消息获取协同目录，含路由、状态及指令和错误短前缀，正文按 50 条一页读取。全局活动任务不计入前端 300 条已结束记录上限。检索只查当前对话和对应页签，使用字面子串匹配，目录大小与冷检索耗时仍随该对话历史增长。追问草稿按对话、设备及 Agent 分开，保存在本标签页 sessionStorage。关闭标签页后不保证保留，存储不可用时只在内存中保留。刷新不会续传未完成的文件。等待状态来自额度快照，手动停止沿用服务端的两种错误文本。仅在用户点击追问或选择对象时切换已选收件人，筛选不改变发送目标。
- 本批仅改动多对话前端。工作区还有并行主题、协同面板、用量仪表和学习模式改动，共用 App、ChatPage、store 等文件，请按差异保留。首次并发跑浏览器与回归出现 `runtime: failed to create new OS thread` 和 `WebSocket server error: Port 24678 is already in use`，限核、串行执行并分配独立 Vite 端口后通过。断流测试预期出现 `ERR_INCOMPLETE_CHUNKED_ENCODING`。本批未执行 Hub 构建、实机压测、部署、重启或推送。
- 同一设备按 nodeId 共享额度。分子为占用执行槽的任务，含准备、停止清理阶段。等待者不占槽。长连接每条最多 5 个流通道，按需顺序建连。控制命令最多并行 4 条，可能影响冷启动。服务器策略、外部服务配额和资源余量会影响实际吞吐。传输中断后无法确认远端进程是否存活，禁止盲目重放。
- 旧库没有记录模式。一次性迁移只将有内存记录且恰好匹配旧自动档的值视为自动，旧手动值若恰好同档也会归入自动。此后显式设置即锁定。手动可超出推荐值，低内存设备建议保持自动。只持久化配置，运行队列仍在进程内。
- 仅本地临时文件、内存库、模拟 SSH 和容器回环测试。未构建生产包、访问其他设备、操作运行库、部署或重启。

- 导师可以选 Ovis 已保存的兼容 HTTP 配置或 LEARN_MODEL 默认服务，不调用普通聊天的远程 CLI。切换配置会影响同一课程目录的其他对话。验证不向真实服务发送数据，不访问主机或其他节点。内联代码只在原受限运行器执行，禁止缺少依赖时绕过限制。未提交草稿只存当前标签页，测评批改失败后可重交。

- 陪练仅使用 所选工作区在 Hub 上的本地目录及其安全子目录，不把学习工具挂到跨设备 MCP。使用单文件 Python 练习及有限只读数据，不加载任意虚拟环境启动代码。严禁使用生产课程或运行库作为测试夹具。

- 本地 `AGENTS.md` 和部署、Git 工作树相关文件已按用户要求合入 main。每次会话主动跟踪轮次和输入量，达到 78–80 轮或估计接近 180K–200K 输入 tokens，任一先到就更新本文件并停止。开发日志不能替代五节交接。
- 只在 Hub 构建，低内存节点不安装守护进程。测试用内存 SQLite 和模拟连接，保护 `data/agenthub.db`。不擅自部署、重启或中断活动任务。GitHub 推送使用官方远端。
- SSH 探测保持单行 POSIX，避免 GPU 队列包装器阻塞。模型读取走缓存。不得用截断的远端预览替换本地历史。保留双主题、独立草稿和同步滚动定位。新缓存按页控制，并非固定字节上限；旧服务未提供索引时不淘汰仍需顺序翻页的正文。整段 Markdown 需要网络和临时内存。
- 不要把程序补偿后的滚动事件当成用户滚动。动态行按 border-box 测量，避免漏掉间距变化。未提供轮次索引的旧版服务仍可顺序翻页。

### 2026-12-26 设备学习 Python 答题区复查
- 复查后已优化 `packages/web/src/components/AgentPythonPanel.tsx`、`packages/web/src/lib/python-practice.ts`、`packages/web/src/index.css`，并新增 `packages/web/test/python-practice.test.mjs`。题目识别只接收已完成的助手题目，历史题目被分页淘汰后自动回到最新题，首题不再误切到自由练习，出题和批改按钮有本地重复提交保护。草稿在 `sessionStorage` 失败时仍保留在当前页面内存中。浅色主题代码高亮改为可读颜色。
- `npm run build` 通过。全量回归 145 项中 143 通过、2 项因隔离容器缺少 Python 3 跳过，0 失败。新增答题区逻辑测试 3/3，`git diff --check` 通过。全量并发运行有一次已有的 `WebSocket server error: Port 24678 is already in use` 提示，进程最终成功。
- 下一步第一条指令是在 Linux Hub 独立目录确认 `command -v python3` 和 `ldconfig -p | grep libseccomp`，然后运行 `npm run build && node --test --test-concurrency=1 packages/{server,web}/test/*.test.mjs`，再按 `docs/learning.md` 用真实模型验证出题、试跑、提示和批改。当前隔离容器不具备真实 Python、设备或模型联调条件。

### 2026-12-26 隔离容器续接验证
- 已按上述第一步核对当前仓库。Node 为 22.24.0，容器没有 `python3`，也没有可用的 `libseccomp` 检测结果。
- `npm run build` 通过。串行全仓回归共 165 项，163 通过、2 项 Python 集成因缺少 `python3` 跳过、0 失败。生产包中的 `vendor-xterm` 为 492.80 kB，`TerminalPanel` 为 22.25 kB，入口 `index` 为 264.76 kB。按需加载与 DECRQM 回归用例通过，`git diff --check` 通过，除本交接文档和 `PROJECT_STATUS.md` 日志外没有源代码改动。
- 真实 Python/seccomp、模型、设备和 Hub 独立目录验收仍是下一步，当前隔离容器不执行部署、重启或运行库操作。

### 2026-12-26 学习区错题针对性复练
- 新增 `StudyAction.kind = targeted`。当日测评报告存在卡点时，聊天快捷区显示“针对卡点复练”，服务端取最近三个卡点，请导师生成循序渐进的新练习，未配置导师时返回本地复盘提示。
- 三包构建通过，全量串行回归 165 项中 163 通过、2 项因缺少 `python3` 跳过、0 失败。真实模型和 Python 运行仍需 Linux Hub 验收。
