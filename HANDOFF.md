# Ovis 开发交接（2026-12-25）

## 1. 当前总目标与验收标准

逐项处理 `7141eb4` 前后端检查报告的 12 组问题，以历史和草稿无损、运行与回传可控、设备并发受限、连接及时回收、长对话切换无位移且有性能复测、构建与回归通过并推送 GitHub 为验收标准。

## 2. 已完成改动清单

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

## 3. 已运行验证与真实结果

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

1. **继续第 11 项。** 先检查 git status 和最新提交。并行开发的设备隔离、终端和运行器修改已纳入 main，无需重复合并。阅读 packages/web/src/pages/ChatPage.tsx 的 turnItems、handleJumpToTurn、handleLoadOlderMessages 和 packages/web/src/components/ChatTurnNavigator.tsx。
2. 先设计未加载轮次的轻量索引及按目标加载，减少对已挂载 messageRefs 的依赖，再按动态高度虚拟化列表。用相同 400 条样本复测双主题、流式追加、导航、分支、回滚与滚动锚点。
3. 在 Hub 隔离构建并跑回归，更新日志后按批提交、推送并核对远端。未部署或重启。

## 5. 关键约束与已排雷结论

- 本地 `AGENTS.md` 和部署、Git 工作树相关文件已按用户要求合入 main。每次会话主动跟踪轮次和输入量，达到 78–80 轮或估计接近 180K–200K 输入 tokens，任一先到就更新本文件并停止。开发日志不能替代五节交接。
- 只在 Hub 构建，低内存节点不安装守护进程。测试用内存 SQLite 和模拟连接，保护 `data/agenthub.db`。不擅自部署、重启或中断活动任务。GitHub 推送使用官方远端。
- SSH 探测保持单行 POSIX，避免 GPU 队列包装器阻塞。模型读取走缓存。不得用截断的远端预览替换本地历史。分页仅限制初次加载，加载全部旧页后仍会挂载更多消息。保留双主题、独立草稿和同步滚动定位。
