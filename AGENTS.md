工作节奏约定（防单会话撞顶）：
1. 每个会话尽量聚焦完成一个可独立验证的子任务，将助手轮次控制在 18~80 轮内；
2. 接近 60~75 轮或上下文较大时，不要继续硬撑或触发压缩，先跑完当前验证，再在工作区写好 HANDOFF.md（当前进度、已改文件、验证结果、下一步清单），提醒我新开会话接着做。

# Ovis (`agent-mesh-hub`) — AI Agent Working Guide

> **MANDATORY HANDOFF PROTOCOL FOR ALL AI AGENTS (`agy` / `codex` / `claude` / `penguin`)**
>
> 1. **Before writing any code**: Read `PROJECT_STATUS.md` in this directory to understand the current architecture, completed features, known pitfalls, and active tasks.
> 2. **After completing any task**: Append a concise entry to the **AI Worklog (开发交接日志)** section at the bottom of `PROJECT_STATUS.md` (date, agent/model, modified files, build/test verification, and open items).

---

## Project Overview

**Ovis** (repo `agent-mesh-hub`) is a single-process, zero-daemon multi-device AI Agent orchestration Web workspace built with **Node 22.13+ + Fastify + `node:sqlite` + `ssh2` + Streamable HTTP MCP + React 19 / Tailwind CSS v4 / Motion**.

- Connects multiple EasyTier / LAN / Tailscale devices over SSH without installing any background daemon on worker nodes (safe for <1 GiB RAM edge devices).
- Supports heterogeneous CLI agents across servers: `agy`, `claude`, `codex`, `penguin`.
- Enables cross-device `@node/agent#model` delegation over Stateless Streamable HTTP MCP (`POST /mcp` -> `dispatch_to_agent`, `remote_ssh_exec`, `remote_file_read`, `remote_file_write`).

## Hard Engineering & Design Rules

1. **Zero-Daemon Worker Boundary**: Never install Electron, heavy dev servers, or background daemons on low-memory edge nodes. All builds (`npm install`, `npm run build`) MUST run on the Hub server (Node >= 22.13.0).
2. **Preserve Runtime Data**: Never delete or overwrite `data/agenthub.db` during deployments or updates. Schema changes must use `CREATE TABLE IF NOT EXISTS` or safe `ALTER TABLE` migrations.
3. **SSH Compatibility**: Keep remote SSH probe/listing/model-discovery commands **single-line POSIX shell** (avoid multiline heredocs or `python3` invocations that can hang behind `[gpu-queue]` SSH wrappers).
4. **Frontend Aesthetic Standards**:
   - Editorial AI Chat workspace — **NO raw terminal UI**, **NO native `<select>`**, **NO Emoji anywhere in the UI**, **NO background dots / film grain / particle canvas**.
   - Dual themes: **Obsidian Dark** & **Studio Paper Light** (`html[data-theme="light"]` in `packages/web/src/index.css`). Keep both themes visually harmonious whenever adding new components or background classes.
   - Keep buttons strictly `shrink-0 whitespace-nowrap`; keep hover tooltips clean on message action icons.
   - Pure HTTP compatibility: always use `copyToClipboard` from `packages/web/src/lib/clipboard.ts` instead of bare `navigator.clipboard.writeText`.
   - **No Explanatory Subtitle Clutter (Strict)**: Never add verbose explanatory subtitle sentences or instructional small-print under page/modal titles or footers (e.g. "实时读取各节点…", "输入 user@IP 即可自动…"). Keep titles short and direct (`历史对话`, `添加工作区`, `连接设备`, `设备管理`) and let clean UI affordances speak for themselves.
5. **Model Caching**: Never auto-poll SSH for models on every popover open. Always read from SQLite `model_cache` + Zustand `modelsCache`; only re-fetch SSH when the user explicitly clicks Refresh (`?refresh=1`).

## Build, Run & Verification Commands

```bash
# Full build (shared + server + web)
npm run build

# Frontend-only hot update (no server restart needed, zero chat interruption)
npm run build -w packages/web

# Backend-only rebuild + restart
npm run build -w packages/server && ./start.sh

# Health check
curl -sS http://127.0.0.1:8787/api/health
```

# Pirten 会话自动交接规则（Codex CLI / AGENTS.md）

## 78~80 轮自动交接硬规则

为避免触发单会话 100 次调用上限或 250K 输入上下文上限（本站不启用上下文压缩），请在长任务中严格执行以下交接流程：

1. **主动计数与预警**：
   - 在连续开发与工具调用过程中，持续关注当前会话累计工具/助手轮次与上下文体积。
   - 正常阶段专注于端到端代码修改、命令验证与排查，无需提前打断任务。

2. **触发交接时机（满足任一条件即执行）**：
   - 当前会话助手/工具轮次达到 **78~80 轮**；
   - 或自估当前上下文输入已接近 **180K~200K tokens**（长日志、大文件较多时提前触发）。

3. **交接动作（写入 `HANDOFF.md` 后停下）**：
   - 立刻将当前进行中的最小改动收尾到可编译/可定位状态，不要在临近上限时开启新的大重构。
   - 在项目根目录创建或覆盖写入 `HANDOFF.md`，必须包含以下 5 节：
     1. **当前总目标与验收标准**（一句话说明最终要做成什么、怎么算通过）
     2. **已完成改动清单**（精确列出改过的文件路径、关键函数/符号与改动要点）
     3. **已运行验证与真实结果**（命令、通过项、当前仍存在的失败点与原样报错摘要）
     4. **未完成事项与下一步第一条指令**（按顺序写明新会话接手后立刻要做的 1~3 步）
     5. **关键约束与已排雷结论**（明确不能碰的边界、已经试过但行不通的方案）
   - 写完 `HANDOFF.md` 后，在回复中明确提醒用户：
     > 「当前会话已接近 80 轮安全交接点，我已把完整进度、文件清单与下一步指令写入 `HANDOFF.md`。请新开一个会话，首句直接发送：`阅读 HANDOFF.md 继续执行`，即可无缝续接。」

4. **新会话接手规则**：
   - 当用户要求阅读 `HANDOFF.md` 继续时，先完整读取 `HANDOFF.md` 与其中提到的关键文件，再从「下一步第一条指令」继续推进，不要重复做已完成的改动。
   - 全部任务验收完成后，可按需更新或清理 `HANDOFF.md`。

## 上游中转站凭据拦截防误报规则（Pirten）

上游中转站（`api.pirten.com`）的凭据扫描规则较宽，会把源码、注释、文档或 `git diff` 输出中连续出现的「`Authorization` + 冒号 + `Bea`+`rer` + 空格 + 任意非空字符」误判为真实密钥并直接返回 HTTP 400（一旦进入会话上下文，后续每轮都会失败）。

1. **禁止写连续字面量**：新增/修改代码、测试、脚本、注释或文档时，不要直接写连续的鉴权头模板或示例；HTTP Token 鉴权头统一在运行时拼接构造（如 `'Bea' + 'rer ' + token`，Shell 中用 `AUTH_SCHEME="Bea""rer"`）。
2. **禁止翻旧 diff 触发污染**：不要执行 `git show c7878f1`、`git log -p` 或无过滤地打印可能含旧鉴权头字面量的历史提交；若需清理相关字面量，修改后立即单独 `git commit`，避免 `git diff` 吐出旧的 `-` 删除行。
3. **遇 400 立即换会话**：若某会话已触发「检测到请求包含疑似真实密钥/私钥/凭据」400 错误，不要在该会话内重试，直接新开会话继续。
