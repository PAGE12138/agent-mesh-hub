# 隔离容器会话编排

Ovis 的主控对话负责拆分任务、审查子任务结果、运行验证和整理交接。子对话只处理一个明确方向，完成后返回改动文件、验证结果和未完成事项。

## 启动子任务

```bash
node scripts/ovis-orchestrator.mjs prompt --task "实现任务依赖图的失败恢复测试"
```

生成的提示要求子对话先读 `AGENTS.md`、`PROJECT_STATUS.md` 和 `HANDOFF.md`。并行工作应使用独立分支或 worktree，避免共享工作区互相覆盖。

## 主控任务清单

```bash
node scripts/ovis-orchestrator.mjs task add --id recovery --title "故障恢复" --direction "跨设备断线恢复" --branch task/recovery
node scripts/ovis-orchestrator.mjs task start --id recovery
node scripts/ovis-orchestrator.mjs task finish --id recovery --result "5/5" --note "已完成回归"
node scripts/ovis-orchestrator.mjs task list
```

清单保存在 `.orchestration/tasks.json`。它记录方向、分支、状态、结果和备注，不进入运行数据库。
对 `planned` 任务执行 `task prompt` 会自动记录为 `running`，避免子对话已经启动但清单仍显示未开始。`task finish` 至少要求填写结果或备注。

## 交接检查

```bash
node scripts/ovis-orchestrator.mjs validate
node scripts/ovis-orchestrator.mjs archive
node scripts/ovis-orchestrator.mjs compact
```

`compact` 默认只生成候选文件。主控检查后再使用 `compact --apply`，原始交接文档会先保存到 `.orchestration/handoffs/`。该目录只保存开发过程资料，不存放运行数据库。

平台不能由脚本创建新的顶层会话，也没有可读取的真实对话轮次 API。因此接近上限时由当前 Agent 写好交接，用户新开会话并发送“阅读 HANDOFF.md 继续执行”。
