# Ovis 公式编号与 Word 粘贴（2026-12-27）

## 1. 当前总目标与验收标准

独立公式主体居中，编号靠右、前有短竖线，窄屏不重叠。复制到 Word 后公式仍可编辑、右侧只有一个编号，需区分排版效果和 Word 原生编号行为。

## 2. 已完成改动清单

- 基线 `591b5a4`。上一轮公式复制已由 `089f562` 推送。本轮编号修复按用户要求单独提交至 `origin/main`。
- `packages/web/src/lib/math-markdown.ts` 的 `displayMath`、`normalizeMath` 识别 Word 的两种括号、公式内外的编号和原生 TeX 标签。
- `packages/web/src/components/MarkdownView.tsx` 的 `MarkdownSpan`、`copyEquation` 和 `packages/web/src/index.css` 的 `.numbered-equation`、`.equation-body` 实现三列排版、可滚动主体和短竖线。
- `packages/web/src/lib/math-clipboard.ts` 的 `cleanMath`、`numberedRow`、`equationClipboard`、`mathFragment` 只拆 KaTeX 生成的四格编号表，保留内层公式。富文本走无边框表格，单击的纯文本格式提供含 # 操作符的 MathML。
- 补充 `packages/web/test/math.test.mjs`、`packages/web/test/math-clipboard.browser.mjs`、`PROJECT_STATUS.md` 及本文件。

## 3. 已运行验证与真实结果

- `npm run build -w packages/web`、`git diff --check`、渲染测试 4/4 通过。以下命令在隔离容器内通过 80/80，无失败或跳过。
  ```bash
  LD_LIBRARY_PATH=/tmp/al2023/lib NODE_PATH=/tmp/ovis-rule-checks.NUJn7siM/node_modules FONTCONFIG_PATH=/tmp/fonts CHROMIUM_PATH=/tmp/chromium node --test --test-concurrency=1 packages/web/test/*.test.mjs packages/web/test/math-clipboard.browser.mjs
  ```
- Chromium 在 1200px 深色与 320px 浅色、回环安全上下文与普通 HTTP 测量居中、靠右、分隔线和长公式的独立滚动，验证点击、选区和整条回复的剪贴板格式、编号去重与嵌套矩阵。未运行桌面 Word。

## 4. 未完成事项与下一步第一条指令

1. 运行 `git status -sb && git diff --stat`，核对是否有并行更新。不要重做已经通过的浏览器修复。
2. 若有获准的桌面 Word 环境，复制 `$$x^2\tag{2.1}$$` 和 `$$y$$ #（3）`，核对公式编辑、右对齐及分隔线。确认用户是否要求 Word 原生编号编辑标记。
3. 本轮仅发布代码，未部署到运行中的 Hub。

## 5. 关键约束与已排雷结论

- KaTeX 的编号外层 MathML 是含两个 50% 空列的数学表格。Word 导入可能当作矩阵。避免改写真实矩阵，避免把竖线作为数学字符添加。
- 当前 HTML 表格实现可见分隔线，无法据此确认 Word 自动生成原生编号编辑标记。隔离容器只使用本地项目和回环浏览器，不访问宿主、跨设备工具及运行数据库。
- 下方保留此前已完成的子会话开发交接，仅供历史参考。

---

# Ovis 子会话续聊与长对话历史（2026-12-27）

## 1. 当前总目标与验收标准

打开「协同脉络 → 子对话」即可找到整个主对话的 Codex 并行记录，查看原始任务和回复，切换模型和思考等级后安全续聊。翻页、刷新和恢复后列表不重复计数，历史不串线，普通故障不会触发自动重发。

## 2. 已完成改动清单

- 已核对本地基线。手动子对话由 `3d04987` 引入，旧记录「继续对话」已包含在 `4f463ea`，此前交接中的未提交描述已过期。
- `packages/shared/src/index.ts` 增加 `NativeChildSummary`、`summarizeNativeChildren`、`childStatus` 和 `mergeNativeChild`。`packages/server/src/db/store.ts` 用 SQLite 部分索引和 `listEarlierNativeChildren` 只提取较早记录的摘要，`getNativeChild` 同时核验未落盘的最新运行状态。`packages/server/src/routes/api.ts` 返回 `nativeChildIndex`，区分历史查看和原设备续聊，并限制跨子对话的历史定位。
- `packages/server/src/chat/{codex-app-server,agent-runner,delegation-runner}.ts` 校验恢复响应的线程编号，传递 `resumeRejected`。仅在明确丢失且未开始执行时回退一次，手动和原生子对话分别注入自己的历史。
- `packages/web/src/{api,store}.ts` 在翻页和 `compactHistory` 时保留索引。`packages/web/src/components/{CodexChildList,MeshDrawer}.tsx`、`packages/web/src/pages/ChatPage.tsx` 按消息顺序合并摘要和已加载的步骤，按需展开原文并可重试，保留原任务标题，合并续聊计数。
- 补充 `packages/server/test/chat-lifecycle.test.mjs`、`packages/web/test/{mesh,chat-pages}.test.mjs`，更新 `README.md`、`PROJECT_STATUS.md` 和本文件。

## 3. 已运行验证与真实结果

- 隔离数据目录运行 `npm run build` 通过。交接指定的 chat-lifecycle、codex-app-server、mesh、chat-pages 串行回归 74/74，`npm run test:orchestrate` 11/11。工作区最终串行回归 206 通过、2 项因缺少 Python 3 跳过、0 失败。此前为 207 通过，复核两次用例名称确认差异仅来自并行代理测试调整。
- 从 `f60c5e1` 单独提取本次子会话代码，排除公式与代理改动后再验证。构建和浏览器模拟通过，服务端与前端串行测试 202 通过、2 项 Python 跳过、0 失败。
- Chromium 连接本地 Fastify、内存 SQLite、模拟 Codex app-server。修复前首屏只显示 1/3，续聊后刷新变成 2/3 且标题被追问替换。修复后 1280px 深色与 320px 浅色均为 3/3，无需加载旧主消息页。已验证展开失败重试、原任务和回复、模型与思考等级、刷新重开、恢复原线程、丢失后使用替代线程和主控隔离。SQLite 查询计划确认两条查询都使用 `idx_messages_native_children`。

## 4. 未完成事项与下一步第一条指令

1. 执行 `git status -sb`，阅读 `PROJECT_STATUS.md` 的最新条目，本轮按用户要求从 `089f562` 单独整理子会话改动发布到 GitHub，保留并行代理功能。
2. 在获授权的 Hub 测试环境使用 `docs/session-orchestration.md` 的只读示例确认真实 Codex CLI 协作事件和恢复响应，核对旧线程、替代线程与模型参数。当前隔离容器无法完成实机验收。
3. 若继续在隔离容器开发，可补测原生子会话排队期间主控重新启动同一线程的情形，确认真正占用调度槽时仍满足恢复条件。

## 5. 关键约束与已排雷结论

仅使用独立 `HUB_DATA_DIR`，不动 `data/agenthub.db`，不连接宿主或真实设备。主对话按 120 条分页，加载和回收顺序可能不连续，不能只从可见消息统计子会话。恢复依据必须是本对话、原设备和父子线程对应的助手记录。普通断线、模型缺失、恢复返回不同线程、回合已经开始均不得自动重发。已保存的原文受 Codex 事件采集长度限制。容器缺中文字体，真实设备的中文排版待复查。本次发布不包含部署。

---

# Ovis 先前开发交接（2026-12-27）

## 1. 当前总目标与验收标准

Ovis 要稳定完成多设备、多 Agent 的对话编排。验收重点是任务派发可控、跨设备执行可恢复、历史和草稿不丢失、前端桌面与移动端可用，并通过构建、串行回归和真实 Hub 验证。

当前代码已完成主要功能开发和隔离容器验证。下一阶段集中处理真实 Hub 验收，以及四项核心编排能力的深化：任务依赖图、跨设备故障恢复、能力感知调度、结构化协同结果。

## 2. 已完成改动清单（压缩摘要）

### 对话与协同

- 主对话和协同追问使用请求编号去重。响应丢失、刷新或模式冲突时保留原始请求、附件、目标和新草稿，用户确认后才能重试。
- 协同脉络支持活动任务、分页历史、跨页搜索、拓扑、步骤定位、单项追问、失败重试、手动回传和回滚。
- 任务依赖图首个可验证切片已完成。计划和节点持久化到 SQLite，支持最多 64 个子任务、循环检测、并行派发、前置依赖、结果模板注入、条件分支、停止、重启和结果汇聚。协同抽屉的「任务图」入口提供创建、状态和结果查看。
- SSE 聊天与协同事件支持增量编码、重连清空基线、终态全量兼容旧客户端。256 帧样例传输量下降约 96%。
- 时间线支持分页、动态测高、远距离定位和视口附近渲染。切换对话、流式追加、编辑、分支和回滚保持滚动位置。

### 隔离容器会话编排

- 新增 `scripts/ovis-orchestrator.mjs`，提供 `prompt`、`validate`、`archive`、`compact [--apply]` 和 `task add|update|prompt|list`。
- `prompt` 要求子对话先读取 `AGENTS.md`、`PROJECT_STATUS.md` 和 `HANDOFF.md`，并在接近轮次阈值时停止扩展范围。
- 主控任务清单保存在被忽略的 `.orchestration/tasks.json`，记录任务方向、分支、状态、结果和备注。
- 新增 `docs/session-orchestration.md` 和 `scripts/ovis-orchestrator.test.mjs`。该工具只服务隔离容器开发流程，不进入 Ovis Web/SQLite 运行时。

### 设备与执行

- 每个 nodeId 独立并发额度，支持自动推荐、手动 1–32、升降额、排队取消、会话锁和跨设备防死锁。
- SSH 连接池支持握手取消、通道超时、断线释放、迟到回调清理、控制队列优先停止和附件上传取消。
- 主对话与委派共用调度槽。等待 CLI 退出和定向清理完成后才结束回复，避免重复启动与孤儿进程。
- 模型读取使用 SQLite `model_cache` 和 Zustand 缓存，只有明确刷新才触发 SSH 查询。

### 学习、笔记与前端体验

- 学习工作区支持导师对话、出题、提示、Python 练习、试跑、批改、测评、交卷、错题针对性复练和进度保存。
- 工作区笔记支持创建、搜索、编辑、自动保存、冲突另存、删除保护和跨标签页草稿保留。学习工具集中到右上角菜单。
- 附件按对话排队上传，最多 10 个，刷新后保留草稿和重试意图。中文输入法选词不会误触发发送。
- 深浅主题、桌面窄屏布局、菜单边界、设备状态、模型选择和协同草稿均已复查。主题切换增加 View Transition 失败回退、超时解锁，以及始终存在的中央太阳/月亮命名图层，保证圆形扩散中间帧可见。
- 前端按需加载终端、协同、Markdown、KaTeX 和代码高亮，生产包保留独立分块。

### 已推送状态

- 主题切换回退已推送到 `origin/main`，中央太阳/月亮扩散修复待本次提交后推送。
- 本交接文档的本次整理尚未提交，接手后完成验证再决定是否提交。

## 3. 已运行验证与真实结果

- `npm run build`：shared、server、web 全部通过。
- `node --test --test-concurrency=1 packages/server/test/task-graph.test.mjs`：3/3 通过。
- 最近全仓串行回归：179 项中 177 通过，2 项因隔离容器缺少 `python3` 跳过，0 失败。
- `git diff --check`：通过。
- `node --check scripts/ovis-orchestrator.mjs`：通过。
- `npm run test:orchestrate`：5/5 通过，覆盖交接校验、提示生成、归档、压缩候选、任务清单和任务提示注入。
- 会话编排生命周期专项：7/7 通过，覆盖 prompt 自动开始、finish 结果记录和空验证拒绝。
- Chromium 内存 SQLite、模拟 SSH 和 Vite 回环验证了双主题、桌面与移动端布局、队列、草稿、上传、协同分页、重试、并发和模式冲突。
- 主题专项验证覆盖标准 View Transition、中央图标与圆形扩散、API 抛错回退、卡住 Promise 后再次点击。深浅主题和 `agenthub_theme` 均正确更新。
- 尚未在真实 Linux Hub 运行 Python/seccomp、真实模型、真实设备、生产数据库或真实手机。尚未在 Hub 部署本次未提交的交接文档改动。

## 4. 未完成事项与下一步第一条指令

### 立即接手步骤

第一条指令：

```bash
git status -sb && git log -3 --oneline && npm run build && npm run test:orchestrate && node --test --test-concurrency=1 packages/{server,web}/test/*.test.mjs
```

使用独立 `HUB_DATA_DIR`，不要覆盖 `data/agenthub.db`。

### 必须完成的验收

1. 在 Linux Hub 确认 `node >= 22.13`、`python3` 和 `libseccomp`，让学习 Python 用例不再跳过。
2. 使用临时课程、可信模型和模拟或测试设备验证真实出题、提示、试跑、批改、交卷和错题复练。
3. 在 Hub 独立目录构建前端，刷新桌面浏览器和真实移动设备，确认最新主题包、中文字体、菜单和输入法。
4. 复测 SSH 断线、远端进程退出、重复请求、附件中断、并发调额和跨设备会话回收。
5. 记录生产包大小、首屏请求、10 个对话并发时的主线程长任务和真实设备通道峰值。

### 尚未开始的核心能力优化

1. **主控任务清单接入真实工作流**。已补充 `task start`、`task finish`，且 `task prompt` 会自动将 `planned` 任务标记为 `running`。下一步转入跨设备故障恢复。
2. **跨设备故障恢复**。保存远端会话状态，断线后恢复输出，区分可重试与不可重试，清理孤儿进程。
3. **能力感知调度**。按 Agent、模型、目录权限、节点资源、延迟和失败率选择设备，并支持任务级回退。工作区已有并行未提交改动，接手时先审查其边界。
4. **结构化协同结果**。统一步骤、文件变更、命令输出、错误和最终结论，让主 Agent 可引用、合并和校验子任务结果。

### 子会话能力可行性与开发路径

**Codex 原生子 Agent（与外部宿主会话分开）**

- Web 主对话支持 `/parallel <目标>` 和显式 `--commit` 指令。「协同脉络 → 子对话」已替换人工弹窗，主回复旁也可直达。`packages/server/src/chat/codex-children.ts` 处理 Codex app-server 的两类协作事件，通过现有消息步骤、SSE 和历史记录显示状态与结果。此功能依赖工作区已有的 `codex-app-server.ts`、`agent-runner.ts` 和 `node-pool.ts` 接入，交付时不要遗漏。
- `npm run build`、编排测试 11/11、全仓串行回归 190/192 通过，缺 Python 跳过 2 项。模拟流验证并发事件、主子隔离和请求去重。下一步在授权测试节点执行 `docs/session-orchestration.md` 的只读示例，确认实际 CLI 是否上报结果；交接、worktree 和提交仍是对主控的指令，不是 Hub 强制调度。下方宿主平台 API 计划仅针对外部会话。

**本轮已交付（2026-12-27）**

- `scripts/ovis-orchestrator.mjs` 对任务清单的写入加了单写者目录锁、3 秒等待上限、同目录唯一临时文件和原子 rename；锁超时不会覆盖并发写入。
- `task add` 可记录 `provider: manual`、分支、worktree、允许修改范围和验证命令。`task prompt` 生成绑定任务编号的 JSON 交付契约；提示生成失败不会将旧任务误记为 running。
- `task finish --report <file>` 校验 JSON、任务编号、状态、摘要、数组元素和 64 KiB 上限，只导入允许字段。报告无效时清单不变；终态可记录 done、failed 或 blocked。
- `scripts/ovis-orchestrator.test.mjs` 扩展到 11/11，覆盖报告错配/无效/超限、异常锁释放、8 个不同任务并发写入、重复任务编号冲突和原子替换。更新 `docs/session-orchestration.md` 说明实际人工工作流和宿主接入门槛。
- 验证：`node --check scripts/ovis-orchestrator.mjs`、`npm run test:orchestrate`（11/11）、`npm run orchestrate -- validate`、`git diff --check` 通过。`npm run build` 通过；全仓串行测试 183 项中 181 通过、2 项因缺少 Python 3 / libseccomp 跳过、0 失败。
- 仍无法完成宿主 API 探针：本地 MCP / HTTP 接口未提供宿主会话生命周期操作，本隔离容器不能访问宿主或跨设备工具。没有原生会话 API，不新增 `spawn/sync/stop` 假实现，也不自行启动 CLI 子进程。

**可行性结论**

当前 `ovis-orchestrator` 能生成启动提示并记录任务状态，但不能从脚本创建真正独立的平台会话。若“子会话”要求出现在宿主产品的会话列表、继承父会话关系，并能由主控读取状态、停止和取回结果，就必须先有宿主提供的受支持 API 或 MCP 工具，至少覆盖创建、查询、停止和结果读取。仓库目前没有这类接口或凭据配置，单靠 Ovis 本地代码无法补出该能力。

若宿主没有会话 API，可以用本机 Agent CLI 子进程实现“独立执行进程”，但它不是宿主原生子会话。它需要单独处理认证、进程退出、上下文传递、工作目录隔离和结果采集，也不能保证出现在宿主的会话列表。不要把两种能力用同一个“子会话”状态表示。

**建议分阶段开发**

1. **下一步第一条指令**：在获授权的宿主环境检查其正式会话 API 文档或工具定义；确认 create、get/status、stop、result、幂等键和权限后，再设计空会话探针。当前隔离容器没有该访问能力，不要在这里伪造探测结果。
2. 定义平台适配器边界。CLI 编排工具调用统一的 `createChild`、`getChild`、`stopChild`、`readResult` 操作，宿主差异留在适配器中。第一版只接入一个已验证宿主，保留现有 `task prompt` 作为人工启动回退。
3. 扩展 `.orchestration/tasks.json` 任务记录，保存 `provider`、`spawnRequestId`、`childSessionId`、状态、分支、创建/更新时间、结果摘要和错误。状态区分 `planned`、`spawning`、`running`、`done`、`failed`、`unknown`。写入采用临时文件加原子 rename，并用单写者锁避免并行命令覆盖清单。
4. 增加 `task spawn`、`task sync`、`task stop`。`spawn` 先持久化请求编号，再携带稳定幂等键请求宿主。收到会话 ID 后立即落盘。进程在请求期间退出时，重启后先按幂等键查询，不直接再次创建。宿主不支持幂等查询时标为 `unknown` 并要求人工核对，避免重复开会话。
5. 固定子会话输入输出契约。子会话启动提示包含任务编号、目标、允许修改范围、分支或 worktree、验证命令和交付格式。结果至少包含状态、摘要、修改文件、验证结果和未完成项。主控只读取结构化结果，不自动合并或覆盖子会话工作区。
6. 先以 CLI 命令完成全生命周期和恢复测试，再考虑 Ovis Web 界面。宿主 API 未验证前，不新增服务端表、Web 按钮或定时轮询，避免把外部平台会话责任混进 Ovis 运行时。

**首版验收条件**

- 重复执行同一 `task spawn` 请求只创建一个子会话，并返回相同的子会话 ID。
- 创建中断后重新运行会查询原请求，不静默创建第二个会话；无法确认时显示 `unknown`。
- `task sync` 能把远端终态和结构化结果写回清单，`task stop` 能停止指定子会话并记录结果。
- 两个不同任务可并行，清单更新不丢项，工作目录或 worktree 不互相覆盖。
- 使用假适配器覆盖创建成功、超时、重复请求、进程重启、停止失败和结果超限；真实宿主探针单独验证且不触碰 Ovis 生产数据。

**主要风险与边界**

- 宿主 API 若只支持创建而不支持查询或幂等键，超时后的重复创建无法可靠排除，需要明确 `unknown` 人工恢复流程。
- 子会话可能拥有独立上下文，却仍共享同一分支或工作目录。并行写代码必须使用独立 worktree 或分支，结果由主控审查后再整合。
- 各 Agent CLI 的认证和输出协议不同。CLI 子进程方案应先选定一个 Agent 做垂直切片，不承诺一次覆盖 `agy`、Claude、Codex 和 penguin。
- `tasks.json` 适合单机开发协调，不适合作为多用户或 Hub 运行时会话数据库。若未来要在 Web 中提供团队级会话调度，应另行设计服务端持久层和访问控制。

## 5. 关键约束与已排雷结论

- 低内存 Worker 不安装 Electron、开发服务器或后台守护进程。构建只在 Hub 执行。
- 不删除或覆盖 `data/agenthub.db`。数据库只做安全迁移和幂等建表。
- 远端 SSH 探测、目录和模型查询保持单行 POSIX shell。模型默认读缓存。
- 前端保留 Obsidian Dark 和 Studio Paper Light。禁止原生 `<select>`、Emoji、原始终端主界面、背景粒子和冗长副标题。
- 主题无 View Transition、减少动态效果或捕获失败时直接同步换色。过渡 Promise 超时会释放点击锁。
- 队列、草稿、附件和追问重试必须按对话隔离。不要用全局最新输入覆盖待确认请求。
- SSE 断线时不能盲目重放远端任务。先检查请求编号、消息状态和远端会话，再决定恢复或重试。
- 当前容器缺少 Python 3 和 libseccomp，相关跳过属于环境限制，不代表功能通过。
- 当前隔离容器不能访问用户电脑、Hub、真实设备或生产运行库。未经用户要求不要部署、重启或推送。
- 仓库当前没有宿主原生子会话的创建、查询、停止和取结果接口。接入前先验证宿主正式 API，不把本地 CLI 子进程伪装成平台原生会话。平台也没有可读取的真实对话轮次 API。接近 60～75 轮时由当前 Agent 写交接，用户新开会话并发送“阅读 HANDOFF.md 继续执行”。
- `.orchestration/` 只保存本地交接归档和任务清单，不保存运行数据库或凭据。
- 任务图当前通过协同抽屉内的 JSON 创建，示例节点形如 `{"id":"research","prompt":"...","targetNodeId":"node-id","dependsOn":[]}`。目标设备和 Agent 会在创建时校验，创建默认立即运行。条件分支只能引用直接前置节点，条件状态为 `done`、`error`、`skipped` 或 `blocked`。
