# AgentMesh Hub

**Zero-Daemon Multi-Device AI Agent Collaboration Workspace over SSH & EasyTier**

AgentMesh Hub 是一个面向多设备、异构 CLI Agent 的现代化 Web 协作中控台。它把分散在低配边缘机、个人电脑与 GPU 服务器上的多种命令行 Agent（`agy` / `claude` / `codex` / `penguin`）通过 **SSH + 无状态 Streamable HTTP MCP** 统一到一个极简对话界面中——支持在对话框内 `@设备/智能体#模型` 跨机分派任务、可视化追踪协同链路，且**工作节点零守护进程、零常驻内存开销**（891MB 内存小机也能稳定接入）。

---

## 核心特性

- **单进程中控 + 零守护工作节点**：仅在中控机运行一个轻量级 Node 22 单进程（Fastify + 内置 `node:sqlite` + 预构建 React SPA），被控设备只需开启 `sshd` 与已安装的 Agent CLI，无需部署额外常驻后台或 Electron 客户端。
- **跨设备 `@` 三栏级联派发**：在聊天框输入 `@` 弹出 **设备 → 智能体 → 模型** 三栏固定高度级联菜单，可精确插入 `@node/agent` 或 `@node/agent#model`，主 Agent 自动通过 MCP 工具（`dispatch_to_agent`、`remote_ssh_exec`、`remote_file_read`、`remote_file_write`）经由 SSH 调度远端节点干活并汇总结果。
- **可收起「协同脉络」右侧抽屉**：产生跨机任务时可按需展开右侧抽屉，查看实时节点拓扑连线、运行计时、远端执行步骤详情、流式结果，并支持单任务一键终止（直杀远端 SSH 进程树）。
- **多服务器真实模型读取与持久化缓存**：自动读取各节点真实 Agent 配置文件与上游 `/models` 接口（`agy models`、`~/.codex/config.toml`、`~/.claude/settings.json`、`penguin config model list`），并落盘 SQLite 持久化缓存，仅在手动点击「刷新」时重新拉取。
- **多服务器工作区与完整对话控制**：支持任意 EasyTier / 局域网服务器在线浏览目录并固定为工作区；支持对话重命名、历史任意节点**回滚**、**编辑重跑**、**重新生成**、**新建独立分支**（保留上下文记忆）与内网 HTTP 兼容一键复制。
- **富文本与交互式实时预览**：原生支持 GFM 表格、网页/Excel 表格粘贴自动转 Markdown 表格、KaTeX 数学公式（同时兼容 `$...$`、`$$...$$`、`\(...\)`、`\[...\]` 与中文变量）、代码语法高亮，以及 **HTML / SVG 内联与全屏沙箱实时预览**（含远端文件路径一键 SSH 拉取预览）。
- **深 / 浅双主题与极简布局**：支持 Obsidian 暗色与 Studio Paper 浅色双主题切换、可收起侧边栏（276px ↔ 64px 图标窄栏）与低功耗自适应 Three.js 空间背景。

---

## 系统架构

```mermaid
flowchart LR
  Browser["Web Browser (React 19 + Tailwind v4)"] <-->|"REST + SSE (/api/events)"| Hub["AgentMesh Hub (Node 22 + Fastify + node:sqlite)"]
  Hub <-->|"Pooled SSH (ControlQueue + StreamPool)"| W1["Edge Node (Zero-Daemon / agy)"]
  Hub <-->|"Pooled SSH"| W2["GPU Server A (codex / claude / penguin)"]
  Hub <-->|"Pooled SSH"| W3["GPU Server B (codex / claude / penguin)"]
  W1 -.->|"Stateless Streamable HTTP MCP (POST /mcp)"| Hub
  W2 -.->|"dispatch_to_agent / remote_file_write"| Hub
  W3 -.->|"Ephemeral Bearer Run Token"| Hub
```

---

## 一键部署（Linux / macOS / Windows）

> **前置要求**：中控机需安装 **Node.js >= 22**（使用内置 `node:sqlite`）与 **Git**。建议部署在内存较充裕的节点（如主力服务器或开发机）上，低内存设备只需通过 SSH 接入即可。

### Linux

```bash
curl -fsSL https://raw.githubusercontent.com/PAGE12138/agent-mesh-hub/main/scripts/install.sh | bash
```

### macOS

```bash
curl -fsSL https://raw.githubusercontent.com/PAGE12138/agent-mesh-hub/main/scripts/install.sh | bash
```

### Windows (PowerShell)

```powershell
irm https://raw.githubusercontent.com/PAGE12138/agent-mesh-hub/main/scripts/install.ps1 | iex
```

部署完成后，脚本会自动编译并在后台启动服务（默认监听 `0.0.0.0:8787`）：

- 浏览器打开 `http://<你的中控机IP>:8787`（本机可直接访问 `http://127.0.0.1:8787`）
- 停止服务：`~/agent-mesh-hub/stop.sh`（Windows：`~\agent-mesh-hub\stop.ps1`）
- 重启服务：`~/agent-mesh-hub/start.sh`（Windows：`~\agent-mesh-hub\start.ps1`）

### 常用环境变量

| 变量名 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `HUB_PORT` | `8787` | Web 服务与 MCP 监听端口 |
| `HUB_HOST` | `0.0.0.0` | 绑定监听地址 |
| `HUB_PUBLIC_HOST` | 自动探测本机 EasyTier/LAN IP | 远端 Agent 回调 `/mcp` 时使用的中控机地址 |
| `HUB_DATA_DIR` | `./data` | SQLite 数据库 (`agenthub.db`) 与日志存放目录 |
| `AGENTMESH_DIR` | `~/agent-mesh-hub` | 一键安装脚本的目标目录 |

---

## 快速上手

1. **接入设备**：点击左下角「连接新设备」，输入 `user@IP`（支持 EasyTier / Tailscale / 局域网 IP）与一次性 SSH 密码即可自动完成免密授权、硬件与 Agent 发现；也可在弹窗中一键复制 **Linux / macOS / Windows (PowerShell)** 公钥授权命令手动粘贴执行。
2. **选择节点、模型与工作目录**：在对话顶栏切换任意设备、Agent、已缓存的真实模型和远端目录，或点击左侧工作区 `+` 固定常用项目目录。
3. **跨设备 `@` 协同**：在输入框键入 `@`，通过三栏级联菜单选择目标设备 / 智能体 / 模型后发送指令，主 Agent 将通过 SSH 委派远端节点协作，并可在右侧「协同脉络」面板实时观察与中断。

---

## AI 协作与开发交接规范

本仓库内置面向多 AI 协作的文档约定，任何新开对话的 Agent 在项目目录下工作时都会自动读取：

- [`AGENTS.md`](./AGENTS.md)（同时软链为 `CLAUDE.md`）：Codex、Claude Code、Antigravity (`agy`)、PenguinHarness 自动读取的项目规范与构建命令。
- [`PROJECT_STATUS.md`](./PROJECT_STATUS.md)：项目架构全景、已完成功能清单、已知避坑记录与 **AI 开发交接日志（Worklog）**，要求每位参与开发的 AI 在开工前读取、完工后追加记录。

---

## 参考与致谢（References & Acknowledgements）

AgentMesh Hub 的设计思路与工程实现参考并汲取了以下优秀开源项目的经验，特此致谢：

- **[Prism-Shadow/penguin-harness](https://github.com/Prism-Shadow/penguin-harness)**：参考了其轻量级单进程服务架构、多模型分组配置管理以及无头（headless）Agent 任务调度编排理念。
- **[stablyai/orca](https://github.com/stablyai/orca)**：参考了其面向多智能体并行开发的工作区交互体验、会话管理与协作工作流设计，并在其基础上针对低内存边缘设备重构为零守护 SSH 中控方案。

---

## License

[MIT](./LICENSE)
