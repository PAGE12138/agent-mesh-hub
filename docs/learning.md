# Ovis 学习对话

## 1. 选择学习方式

|你想做什么|从哪里进入|在哪里作答|
|---|---|---|
|跟着 Codex 等 Agent 读项目、调试代码|已有设备工作区右侧的 **设为学习工作区**，或添加设备工作区时开启 **学习模式**|在右上角 **四格图标 → Python 答题区** 写代码并提交给 Agent，也可在聊天框回答|
|听课、做简答题、试跑 Python、交卷看分数|侧栏 **工作区 → + 添加 → 打开本地学习工作区**|出题后在右上角 **四格图标 → 答题区** 作答|

两种学习工作区都可以在聊天页右上角选择 **四格图标 → 工作区笔记**。普通工作区和未分组对话不显示笔记或答题区。

关闭设备工作区的学习模式会收起这两项工具，已保存的笔记会保留。若其他标签页关闭了学习模式，请在原页面刷新前重新开启学习模式并打开笔记，找回尚未保存的草稿。

### 跟着 Agent 学项目

- **已有设备工作区**　等待工作区里的任务结束，点击名称右侧的学士帽 **设为学习工作区**。开关对整个工作区生效，原对话可以接着用。点击右侧对勾可 **关闭学习模式**。
- **新建设备工作区**　点侧栏 **工作区 → + 添加**，选择在线服务器和默认 Agent，开启 **学习模式**，选好项目目录，点 **添加并进入工作区**。

在该工作区的新对话中，点 **开始学习**、**讲解当前项目** 或 **做一道练习**。卡片会填入提示词，按需修改后点击发送。已有消息的对话可以直接发问。下面是一条适合在 Ovis 项目里试用的消息。

> 我会一点 TypeScript。请只读代码，带我跟踪一条消息从聊天框到服务端的过程。先讲第一个函数，再问我一个问题，等我回答后再继续。

顶部显示设备、Agent 和目录时，由所选 Agent 带课，无需另选导师。可以上传附件、追问或要求它改文件并运行验证。

#### Python 答题区

1. 在聊天页右上角选择 **四格图标 → Python 答题区**。桌面并排显示聊天和编辑器，手机上点右上角关闭按钮返回聊天。
2. 直接写代码，或点 **请 Agent 出题**。题目和样例可折叠。点 **再出一题** 后可用左右箭头切题，点 **自由练习** 可回到独立草稿，再点右箭头进入第一题。题目取自当前已加载的聊天记录，代码和测试输入按对话、题目暂存。刷新当前标签页可恢复，关闭标签页可能丢失草稿。
3. 编辑器支持行号、语法高亮、冒号后自动缩进、Tab 缩进和 Shift+Tab 减少缩进。按 Escape 再按 Tab 可离开编辑器。代码使用 `input()` 时，在 **测试输入** 填入数据，每次读取一行。
4. 点 **运行** 或按 Ctrl / ⌘ + Enter，在 Hub 受限 Python 3 环境试跑。试跑不会发给 Agent，不读取设备项目文件，也不会创建 main.py。运行依赖见第 6 节。
5. 点 **给个提示** 或 **提交批改**，将题目、代码、测试输入和当前试跑结果（最多 3000 字符）发给所选 Agent。反馈显示在聊天里。即使 Hub 暂时无法试跑，也能提交代码。计分交卷仍用本地课程。

试试下面的程序。在测试输入里分两行填写 `20` 和 `22`，预期输出为 `42`。

```python
a = int(input())
b = int(input())
print(a + b)
```

### 在 Hub 本地上课与交卷

点侧栏 **工作区 → + 添加**，在弹窗顶部的 **Hub 本地学习目录** 填写运行 Ovis 服务的机器上已存在的绝对目录路径，例如 `/home/me/study/python`，点 **打开本地学习工作区**。无需连接设备。可以用空目录自选主题，也可以打开已有四周课程。建议用独立、可写的学习目录，测评归档会写入 `LEARNING_STATE.md` 和 `STUDY_LOG.md`。同一目录的对话共用导师、进度和测评。

1. 点击右上角 **四格图标 → 选择 AI 导师**，选择 Ovis 已保存且具备接口地址和模型名的配置，或填写 Chat Completions 接口地址、模型名和可选密钥，保存到 Ovis。也可使用 Hub 配置的默认导师。只选可信服务，课堂资料和提交的内容会发送给它。
2. 点击 **开始上课**，或输入具体目标，如“我能读懂列表，但总搞混下标和长度，教我判断边界”。导师参考最近六轮、当前讲义、学习偏好和错误给出解释、提问及随堂题。可以追问，也可以点击 **布置练习** 要一道新题。有未完成的随堂题时，点 **继续练习** 可直接回到答题区。如需换题，可在聊天框明确要求重新出题。
3. 有练习或测评时，可通过 **四格图标 → 答题区** 打开或收起面板。桌面端左侧对话，右侧答题，手机点关闭按钮返回对话。简答题直接输入，Python 题可以写代码、预测输出、点击 **运行**，再填写思路。算法题附函数签名、样例和复杂度输入。点击 **给个提示** 会把当前草稿交给导师点拨。点击 **提交练习** 后查看反馈并修改重交。试跑会对照运行前填写的预测。算法题显示通过的样例数和失败样例的输入、预期与实际值。试跑不计成绩，不创建或改写脚本。
4. 点击 **当日测评**，按题号跳转作答，或点击底部按钮定位第一道未答题。跳过的题单独统计，点 **交卷** 后可回去补答或确认按零分提交跳过的题。随堂测评支持刷新后续答。报告展示逐题讲评、分数、卡点和下一步。可以继续追问，或在同一天点击 **再测一次**。
5. 未发送的练习和测评草稿按工作区、题目标识暂存在当前标签页的 sessionStorage。关闭标签页可能丢失草稿。已交卷但批改失败的答案保存在学习会话中，恢复连接后可重交。作答记录与导师点评保留在对话中。

空目录自由学习需要 AI 导师。没有配置导师时，已有讲义或路线的课程可以使用本地练习与规则测评。文字学习无需 Python，试跑 Python 需要 Hub 具备第 6 节列出的依赖。以下课程流程和评分规则仅适用于 Hub 本地学习。

```mermaid
stateDiagram-v2
  [*] --> TEACHING
  TEACHING --> ASSIGNING: 布置练习
  ASSIGNING --> REVIEWING: 在线作答
  TEACHING --> REVIEWING: 提交随堂题
  REVIEWING --> REVIEWING: 失败或缺少证据
  REVIEWING --> TEACHING: 验收后推进一个小步
  TEACHING --> QUIZZING: 当日测评
  ASSIGNING --> QUIZZING: 今天结束
  REVIEWING --> QUIZZING: 今天结束
  QUIZZING --> QUIZZING: 继续答题或归档失败
  QUIZZING --> DAILY_REPORT: 评分与归档成功
  DAILY_REPORT --> TEACHING: 继续学习
```

已有四周课程每天两道算法题，按天轮换。自由学习不强制算法题或推进四周路线。未完成的小步不会因一句“下一课”而通过。测评共 100 分，有运行记录时四题各 25 分，无运行记录时三题分别为 40、30、30 分。测评开始时冻结题目、评分要点和通过线。优先采用讲义评分标准中明确的“通过线”“及格线”“达标线”或“至少 N 分”分值，默认 80 分。全部待办通过、达到通过线且复跑成功时更新至下一天，最远 D28。其他情况保留当日补练。用时为首次互动至交卷的墙钟时间，包含中途离开。低于 60 分或零项验收为慢，至少 90 分、全部验收且不超过 60 分钟为快，其他为正常。

## 2. 文件改动

|文件|职责|
|---|---|
|[共享契约](../packages/shared/src/index.ts)|工作区学习开关、本地标识、学习概览|
|[建表](../packages/server/src/db/schema.sql)、[HubStore](../packages/server/src/db/store.ts)|兼容迁移、工作区开关和按真实目录保存的学习会话|
|[Fastify 路由](../packages/server/src/routes/api.ts)、[事件](../packages/server/src/events.ts)|分流、拒绝跨设备协同、切换检查、SSE|
|[学习服务目录](../packages/server/src/learning/)|新增核心模块，见下节逐文件实现|
|[客户端 API](../packages/web/src/api.ts)、[Zustand](../packages/web/src/store.ts)、[App](../packages/web/src/App.tsx)|开关、无 SSH 设备时建对话、跨标签页同步|
|[添加工作区](../packages/web/src/components/WorkspaceModal.tsx)、[聊天页](../packages/web/src/pages/ChatPage.tsx)|本地入口、进度、学习快捷操作|
|[工具菜单](../packages/web/src/components/ChatToolsMenu.tsx)、[工作区笔记](../packages/web/src/components/WorkspaceNotes.tsx)、[笔记接口](../packages/server/src/routes/workspace-notes.ts)|按学习模式显示工具、保存笔记和检查工作区状态|
|[答题区](../packages/web/src/components/StudyPanel.tsx)、[导师选择](../packages/web/src/components/TutorPicker.tsx)|练习、试跑、测评、模型选择与配置|
|[活动校验](../packages/server/src/learning/activities.ts)|校验结构化作答、标识题目、隐藏测评要点|
|[消息块](../packages/web/src/components/ChatMessageBlocks.tsx)、[Markdown](../packages/web/src/components/MarkdownView.tsx)|导师标识，关闭学习回复中的链接、图片和远程预览|
|[回归测试](../packages/server/test/learning.test.mjs)|临时目录、内存库、子进程与 Fastify 注入|
|[README](../README.md)、[工作日志](../PROJECT_STATUS.md)、本文|入口、交接与操作说明|

## 3. 数据模型

[完整 TypeScript 定义](../packages/server/src/learning/types.ts) 包含 Phase 枚举、Lesson、StudyContext、TaskItem、RunResult、QuizQuestion、GradingResult、DailyReport、StudySession。工作区表新增 learning 整数列，老数据默认关闭。study_sessions 表使用 root 文本主键和 session_json 文本列。会话含导师配置编号、近期对话、当前随堂题、上次提交的内联代码快照、当日待办、已教内容、同概念错误次数、最近十次运行的限长摘要、试题、部分答案及报告。跨聊天、重启及分支共用，聊天回滚只影响聊天记录。移除工作区不会删除学习档案。

## 4. 核心模块与提示词

- [workspace.ts](../packages/server/src/learning/workspace.ts) 解析 README.md、LEARNING_STATE.md、春招四周学习路线.md、STUDY_PLAN_WEEK1.md 至 STUDY_PLAN_WEEK4.md 和 STUDY_LOG.md。按 D1–D28 计日，支持每周从 Day 1 重新编号。有明确“当前行动”时优先读取。缺讲义时使用对应路线，缺文件在聊天和进度面板提示。仅扫描 week1 至 week4，目录摘要最多检查 600 项、6 层，排除隐藏目录、缓存、链接及旧课文件。读脚本与材料上限 256 KiB，日志预览只取开头 24 KiB，归档上限 8 MiB。要求 UTF-8。遇到超限或非文本档案拒绝写入。
- [runner.ts](../packages/server/src/learning/runner.ts) 使用 Linux、Python 3 和 libseccomp.so.2。优先解析 week1/.venv/bin/python，要求最终为系统可信 Python 3。不存在时使用 /usr/bin/python3 或 /usr/local/bin/python3。使用隔离模式禁用 site 和用户启动代码，不加载虚拟环境第三方包。代码来自已读脚本快照或作答框（上限 16,000 字符）。内联运行无需现有 week 目录，文件脚本仍从对应 week 目录运行。预载常用标准库和最多 12 份共 512 KiB 的 CSV、JSON、TXT 只读快照，按周目录相对路径访问，例如 岗位数据/jobs.csv。执行前启用系统调用白名单，禁止真实文件访问、网络、派生进程和外部命令。仅传语言环境。墙钟 10 秒、地址空间 256 MiB、输出共 32 KiB。缺少沙箱依赖时拒绝运行。适用单文件脚本和函数测试，不支持交互输入、任意第三方包或 pytest。
- [progress.ts](../packages/server/src/learning/progress.ts) 仅替换最后更新、当前行动，日志在标题及说明之后插入。保留 BOM、原有换行和历史正文。缺少档案时评分后新建。写入前复核快照，已有文件分别备份为 .bak，再写同目录临时文件、刷盘、rename。后续替换或 SQLite 保存报错时逆序回滚。单文件替换原子，两个文件和 SQLite 之间没有跨介质事务。系统掉电或进程强杀时应比对 .bak。按项目约定只运行一个写入 Hub。
- [engine.ts](../packages/server/src/learning/engine.ts) 控制教学、拒绝代写、复查、复述和结课门槛。[assessment.ts](../packages/server/src/learning/assessment.ts) 提供题库、要点、评分及报告。AI 测评按每题冻结要点逐项判断，服务端核对返回数量并计算分数。批改失败不会按零分归档。本地原理题按中文要点匹配，表达差异可能影响得分。输出预测按去除首尾空白后的实际文本比对，复跑异常不给该题分。复杂度需要提交时间、空间和解释，当前规则仅检查说明是否齐全。
- [model.ts](../packages/server/src/learning/model.ts) 包含完整 TUTOR_SYSTEM 模板和请求协议。支持 Chat Completions、Codex 配置所选的 Responses 或 Chat、Claude 配置的 Messages。需支持对应的非流式文本响应和 JSON 内容。设置模型后会发送当前问题、进度、偏好、当日讲义、近期学习摘要、复查时的代码和运行结果给指定服务。请选用可信服务。已有课程无配置或讲解、出题响应不符合校验时使用本地规则。自由学习不会用固定 Python 题替代失败的出题请求。无模型时，实操验收需要讲义明确的输出数值或文本、用户预测和复述。开放式作业仅显示运行证据，保留待验收状态。
- [tools.ts](../packages/server/src/learning/tools.ts) 将 read_workspace_file、get_current_progress、run_learner_code、record_daily_assessment 绑定到当前目录和取消信号。模型没有可调用的通用写文件接口，也不能自行填写分数。目录应由可信用户管理，避免运行期间从外部替换目录。学习工作区以所选目录的实际路径为边界，同名远端目录不会被直接读取。

## 5. 对话接入

入口见 [WorkspaceModal.tsx](../packages/web/src/components/WorkspaceModal.tsx) 和 [ChatPage.tsx](../packages/web/src/pages/ChatPage.tsx)。[消息路由](../packages/server/src/routes/api.ts) 为在线设备工作区的消息加入教学提示，使用对话所选的 Agent 和当前目录，无需在 Hub 挂载项目。[chat.ts](../packages/server/src/learning/chat.ts) 负责本地课程。为兼容旧课程，设备离线且同一绝对路径在 Hub 存在并已有学习会话时，服务端可沿用该会话。要使用答题面板，请从本地入口打开课程。

|请求|作用|
|---|---|
|POST /api/workspaces|创建设备工作区时传 `learning: true` 启用学习模式|
|POST /api/workspaces/learning|传入 path 字段，打开已有的 Hub 本地绝对路径|
|PATCH /api/workspaces/:id/learning|请求体 `{"enabled":true}` 或 `{"enabled":false}`，运行期间禁止切换，本地学习工作区不可关闭学习模式|
|GET /api/workspaces/:id/notes、PUT 或 DELETE /api/workspaces/:id/notes/:noteId|只允许在学习工作区读写笔记，普通工作区返回 403|
|GET /api/workspaces/:id/learning|在线设备学习工作区返回 `progress: null`，本地课程返回进度、导师名称、练习和当前测评题面，不含评分要点|
|PATCH /api/workspaces/:id/learning/tutor|选择已保存的 profileId，传 null 恢复默认|
|POST /api/chats/:id/learning/python|设备学习对话传 source、stdin，在 Hub 沙箱试跑，返回输出和退出状态|
|POST /api/workspaces/:id/learning/run|用 key 和 source 试跑当前题，返回受限进程的实际输出|
|POST /api/chats/:id/messages|设备答题区以 content 和 pythonAnswer 提交给当前 Agent，本地课程在线作答传 studyAction（submit、hint 或 quiz）、requestId 和 learning。旧题标识无法提交到新题|
|GET /api/events?delta=1|推送 workspace.updated 和 message.updated，先显示当前阶段、教学用途或真实输出，再显示完整报告或校验后的提示|

本地导师的结构化响应经 Zod 校验后显示，SSE 传输阶段进度和部分正文。停止按钮通过 RunRegistry 取消模型请求或终止运行进程。本地课程也兼容原有脚本路径及按题号分行答题，不支持附件、设备协同与远端命令。

## 6. 测试、启动和使用

只在 Hub 构建。需要 Node.js 22.13+ 和项目依赖。代码运行另需 Linux、带 ctypes 的 Python 3 和系统 libseccomp2。纯文字教学和测评无需 Python。未安装依赖的 Hub 先运行 npm install。

```bash
export HUB_HOST=127.0.0.1
npm run build
node --test packages/server/test/learning.test.mjs
node --test --test-concurrency=1 packages/{server,web}/test/*.test.mjs
npm start
```

可选的默认导师在启动前从环境或密钥管理器提供 LEARN_BASE_URL（含版本路径，例如服务的 /v1）、LEARN_MODEL 和按服务要求提供的 LEARN_API_KEY。请求路径在 Base URL 后追加 /chat/completions。不要将密钥写入工作区。测试未检测到 Python 时会明确跳过真实 Python 集成用例。上线前应在 Hub 核实该项通过。Ovis 现有接口面向可信网络，建议保持回环监听或加外部身份认证。

在 http://127.0.0.1:8787 使用临时目录和独立 HUB_DATA_DIR 按第 1 节的本地课程流程验证。检查简答重试、Python 运行与报错、刷新后交卷、报告与档案备份。只用测试数据验证，不在真实课程目录做验收。
