# 隔离容器会话编排

Ovis 的主控对话负责拆分任务、审查子任务结果、运行验证和整理交接。子对话只处理一个明确方向，完成后返回改动文件、验证结果和未完成事项。当前是**人工交接**：脚本不创建宿主会话，也不启动 Agent CLI 子进程。

## 启动子任务

```bash
node scripts/ovis-orchestrator.mjs prompt --task "实现任务依赖图的失败恢复测试"
```

生成的提示要求子对话先读 `AGENTS.md`、`PROJECT_STATUS.md` 和 `HANDOFF.md`。并行修改前，请为每个任务准备独立 worktree，并确认所需文件存在。分支、目录、范围和验证命令只是交接信息，脚本不会切换目录、限制文件权限或执行命令。

## 主控任务清单

```bash
node scripts/ovis-orchestrator.mjs task add --id recovery --title "故障恢复" --direction "跨设备断线恢复" --branch task/recovery
node scripts/ovis-orchestrator.mjs task start --id recovery
node scripts/ovis-orchestrator.mjs task finish --id recovery --result "5/5" --note "已完成回归"
node scripts/ovis-orchestrator.mjs task list
```

清单保存在主控目录的 `.orchestration/tasks.json`，不进入运行数据库。新任务标记为 `provider: manual`。`task start` 可手动开始，`task finish` 支持原有的结果或备注，也可导入结构化报告。

## 人工派发与结果回收

Web 界面也可从「协同脉络」右上角的「子任务」打开「准备子任务」弹窗。填写目标和可选的分支、工作目录、修改范围、验证命令后，预览并复制启动提示，再手动粘贴到宿主新会话。弹窗不会写入 `.orchestration/tasks.json`，也不会创建宿主会话；结果需由主控手动审查并按下文导入。

在主控目录执行以下命令，将输出的提示交给独立子对话。成功生成提示时，`planned` 变为 `running`，只表示主控已派发，不代表宿主已创建会话。

```bash
node scripts/ovis-orchestrator.mjs task add --id review --title "编排回归" --direction "检查并发写入" \
  --branch task/review --worktree ../ovis-review --scope "scripts/ovis-orchestrator.test.mjs、PROJECT_STATUS.md" \
  --verify "npm run test:orchestrate"
node scripts/ovis-orchestrator.mjs task prompt --id review
```

主控审查返回的 JSON，确认不含凭据后保存为 `.orchestration/review.json`。示例：

```json
{
  "taskId": "review",
  "status": "blocked",
  "summary": "缺少独立工作目录",
  "files": [],
  "verification": ["未运行 npm run test:orchestrate：工作目录未就绪"],
  "remaining": ["准备 worktree 后重试"]
}
```

```bash
node scripts/ovis-orchestrator.mjs task finish --id review --report .orchestration/review.json
```

报告上限 64 KiB。`taskId` 必须匹配，`status` 只能是 `done`、`failed` 或 `blocked`，`summary` 不得为空。三个数组的元素均为非空字符串，`verification` 至少一项。导入时只保存规定字段，摘要同步到 `result`，不执行报告内容或合并文件。报告无效时清单不变。`--report` 不能与 `--result` 混用。

同一主控目录中的写命令在读取清单前获取目录锁，通过同目录临时文件原子替换清单。等锁超过 3 秒则报错，不强行解锁。若写进程异常退出，先确认没有写命令运行、核对 `task list`，再用 `rmdir .orchestration/tasks.json.lock` 清理遗留空锁目录。不同 worktree 不共享清单，请统一在主控目录回收结果。

## 原生子会话接入条件

本仓库的 `packages/server/src/mcp/server.ts` 提供跨设备委派等工具，`packages/server/src/routes/api.ts` 的远端历史读取和导入也不是宿主子会话管理。当前隔离容器不能访问宿主，尚未验证任何原生会话接口。`task spawn/sync/stop` 未开放。

接入前需要宿主提供正式接口说明和获授权的测试环境：

1. 确认创建、查询、停止、读取结果的权限与父子关系，以及幂等键、按键查询、限流和结果大小限制。
2. 在非生产环境只创建一个空子会话，核对父会话、会话 ID 和查询结果，验证停止及终态结果读取。没有幂等保证时，不在响应丢失后重发创建请求。
3. 若没有可用接口，先由用户决定是否接受本地 CLI 独立进程。它不等同于宿主原生会话。

## 交接检查

```bash
node scripts/ovis-orchestrator.mjs validate
node scripts/ovis-orchestrator.mjs archive
node scripts/ovis-orchestrator.mjs compact
```

`compact` 默认只生成候选文件。主控检查后再使用 `compact --apply`，原始交接文档会先保存到 `.orchestration/handoffs/`。该目录只保存开发过程资料，不存放运行数据库。

平台不能由脚本创建新的顶层会话，也没有可读取的真实对话轮次 API。因此接近上限时由当前 Agent 写好交接，用户新开会话并发送“阅读 HANDOFF.md 继续执行”。
