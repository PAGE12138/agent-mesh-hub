# Ovis (`agent-mesh-hub`)

**Zero-Daemon Multi-Device AI Agent Collaboration Workspace over SSH & EasyTier**

Ovis（仓库名 `agent-mesh-hub`）是一个面向多设备、异构 CLI Agent 的现代化 Web 协作中控台。它把分散在低配边缘机、个人电脑与 GPU 服务器上的多种命令行 Agent（`agy` / `claude` / `codex` / `penguin`）通过 **SSH + 无状态 Streamable HTTP MCP** 统一到一个极简对话界面中——支持在对话框内 `@设备/智能体#模型` 跨机分派任务、可视化追踪协同链路，且**工作节点零守护进程、零常驻内存开销**（891MB 内存小机也能稳定接入）。

---

## 核心特性

- **工作区笔记**　在学习工作区的聊天页右上角选择「四格图标 → 工作区笔记」，即可新建、搜索或编辑笔记。关闭学习模式后笔记保留，重新开启即可访问。输入后自动保存，也可按 `Ctrl+S` 或 `⌘+S`。笔记按工作区保存在 Hub 数据库中，不会写入项目目录或自动发送给 Agent。多人同时修改一篇笔记时，可将冲突的内容另存为新笔记。
- **[学习工作区与交互式陪练](docs/learning.md)**　在设备工作区开启「学习模式」，让所选 Agent 讲解项目、出题，在独立 Python 答题区写代码、试跑并提交批改。选择「打开本地学习工作区」可跟随 AI 导师上课，在答题区试跑 Python、交卷并查看讲评。
- **单进程中控 + 零守护工作节点**：仅在中控机运行一个轻量级 Node 22 单进程（Fastify + 内置 `node:sqlite` + 预构建 React SPA），被控设备只需开启 `sshd` 与已安装的 Agent CLI，无需部署额外常驻后台或 Electron 客户端。
- **跨设备 `@` 三栏级联派发**：在聊天框输入 `@` 弹出 **设备 → 智能体 → 模型** 三栏固定高度级联菜单，可精确插入 `@node/agent` 或 `@node/agent#model`，主 Agent 自动通过 MCP 工具（`dispatch_to_agent`、`remote_ssh_exec`、`remote_file_read`、`remote_file_write`）经由 SSH 调度远端节点干活并汇总结果。
- **协同脉络**　分别查看 Agent 对话和跨机命令，在当前对话的全部协同历史中搜索任务、回复、错误、目录、设备或智能体。可按运行、排队、失败、停止或完成状态筛选，点击拓扑节点查看相关记录，展开执行步骤，停止单项任务或取消排队。
- **手动子对话**　打开「协同脉络 → 子对话 → 新建子对话」。每条子对话独立续聊，沿用主对话的设备、Agent 和工作目录，共享目录中的文件，但不自动回传主控。子对话和「Agent 对话」均可在发送前切换模型，Codex 和 Claude 还可切换思考等级，不会修改主对话设置。
- **Codex 并行记录**　在 Codex 主对话发送 `/parallel <目标>`，请求主控拆分并行任务。「协同脉络 → 子对话」会列出整段对话的并行记录，无需先翻阅主对话。展开可查看保存的任务和回复，点击「继续对话」可在原设备恢复子线程。仅在线程明确丢失时，Ovis 才会用该子对话的历史摘要新开线程继续。交接与可选提交由主控执行，详见[会话编排](docs/session-orchestration.md)。
- **任务依赖图**　在协同脉络中打开「任务图」，用节点 JSON 定义并行子任务、前置依赖和条件分支。Hub 会持久化计划，自动启动所有就绪节点，把前置结果注入后续提示，汇聚最终状态，并支持停止和重新启动。
- **多服务器真实模型读取与持久化缓存**：自动读取各节点真实 Agent 配置文件与上游 `/models` 接口（`agy models`、`~/.codex/config.toml`、`~/.claude/settings.json`、`penguin config model list`），并落盘 SQLite 持久化缓存，仅在手动点击「刷新」时重新拉取。
- **多服务器工作区与完整对话控制**：支持任意 EasyTier / 局域网服务器在线浏览目录并固定为工作区；支持对话重命名、历史任意节点**回滚**、**编辑重跑**、**重新生成**、**新建独立分支**（保留上下文记忆）与内网 HTTP 兼容一键复制。
- **富文本、文件上传与交互式实时预览**：原生支持 GFM 表格、网页/Excel 表格粘贴自动转 Markdown 表格、超长纯文本粘贴自动折叠为顶部可编辑芯片（Codex 风格）、通用文件流式拖拽上传（最高 50 MB，经 SFTP 直传远端）、KaTeX 数学公式、代码语法高亮、远端图片内联预览与大文件 `Range` 下载，以及 **HTML / SVG 内联与全屏沙箱实时预览**。
- **复制公式到 Word**　单击渲染好的公式，或用 Tab 聚焦后按 Enter，再到支持 MathML 的 Word 中按 `Ctrl+V` 或 `⌘+V`。要连同正文一起复制，可选中段落复制或点击「复制输出」，粘贴时保留源格式。整条回复粘贴到纯文本编辑器时仍为 Markdown。
- **深 / 浅双主题与干净极简布局**：支持 Obsidian 暗色与 Studio Paper 浅色双主题切换、可收起侧边栏（276px ↔ 64px 图标窄栏）以及纯净无噪点背景。
- **每对话独立草稿与实时遥测**：每个会话（含新建会话）独立持久化输入草稿、待发附件与长文本粘贴块；底部集成实时 `tok/s`、累计 Token 统计与上下文窗口进度条。
- **主对话发送确认**　断网或发送中刷新后，队首可能显示「发送待确认」。先核对对话，已收到时点右侧叉号忽略，未收到时点「重试原消息」。重试会复用原请求编号、附件和发送目标，并保留新草稿。工作区模式变化导致队列暂停时，可点击队列中的消息撤回编辑。待确认记录依赖浏览器本地存储。Hub 默认会清理超过 7 天的请求编号，回滚删除对应消息也会移除编号，之后重试可能再次执行。

---

## 系统架构

```mermaid
flowchart LR
  Browser["Web Browser (React 19 + Tailwind v4)"] <-->|"REST + SSE (/api/events)"| Hub["Ovis Hub (Node 22 + Fastify + node:sqlite)"]
  Hub <-->|"Pooled SSH (ControlQueue + StreamPool)"| W1["Edge Node (Zero-Daemon / agy)"]
  Hub <-->|"Pooled SSH"| W2["GPU Server A (codex / claude / penguin)"]
  Hub <-->|"Pooled SSH"| W3["GPU Server B (codex / claude / penguin)"]
  W1 -.->|"Stateless Streamable HTTP MCP (POST /mcp)"| Hub
  W2 -.->|"dispatch_to_agent / remote_file_write"| Hub
  W3 -.->|"Ephemeral Bearer Run Token"| Hub
```

---

## 一键部署（Linux / macOS / Windows）

> **前置要求**：中控机需安装 **Node.js >= 22.13.0**（使用无需实验参数的内置 `node:sqlite`）与 **Git**。建议部署在内存较充裕的节点（如主力服务器或开发机）上，低内存设备只需通过 SSH 接入即可。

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
3. **跨设备 `@` 协同**　在输入框键入 `@`，依次选择设备、智能体和模型后发送。点击回复里的协同卡片定位任务，或从右上角「四格图标 → 协同脉络」打开。桌面版在左侧列出任务，手机上点「目录」查找记录。每页显示 50 条历史记录，点击「加载更早记录」继续翻页。搜索可直接找到未加载的结果。运行和排队中的任务始终保留，刷新或重连后仍可定位和取消。点击回复旁的「追问」可选中对应智能体，发送前可切换「完成后回传主控」。自动回传和手动点击「回传主控」只会把同一条结果发给主控一次。追问草稿按对话、设备和智能体分开，在同一浏览器标签页内刷新后可恢复。发送中刷新时，点「重试原追问」会复用原请求编号，点「忽略」可保留新稿。浏览器禁用会话存储时，草稿仅在当前页面内保留。
4. **任务依赖图**　在聊天工具中打开「协同脉络」，即使当前还没有协同记录也可进入「任务图」。点击 `+` 创建计划，节点至少包含 `id`、`prompt` 和 `targetNodeId`，可使用 `dependsOn` 和 `condition` 控制顺序与分支。创建默认立即运行，也可以停止后重新启动。

---

## Windows 作为被控 Agent 节点配置指南

> 如果 Windows 只是**用浏览器访问**或作为 **Hub 中控机**去连别的 Linux/macOS 服务器，**不需要**配置 SSH Server。
> 仅当你希望把这台 Windows 当作**被控工作节点**（让 Hub 远程调度它本机的 Agent 干活）时，按下方两种推荐方案任选其一即可：

### 方案一：Windows 原生 OpenSSH Server（开箱即用，无需 WSL2 或修改默认 Shell）

Ovis 内置原生 **PowerShell UTF-8 (`-EncodedCommand`)** 适配层：自动识别 Windows 节点硬件/GPU/内存与已装 Agent（扫描 `PATH`、`%APPDATA%\npm`、`%USERPROFILE%\.local\bin`、`scoop`、`pnpm`、`bun` 等），原生支持 Windows 盘符与目录浏览、模型读取、`agy`/`claude`/`codex`/`penguin` 流式对话与 `taskkill` 进程树终止：

1. **以管理员身份打开 PowerShell**，启用系统自带 OpenSSH Server 并放行 22 端口：
   ```powershell
   Add-WindowsCapability -Online -Name OpenSSH.Server~~~~0.0.1.0
   Start-Service sshd
   Set-Service -Name sshd -StartupType Automatic
   New-NetFirewallRule -Name "OpenSSH-Server-In-TCP" -DisplayName "OpenSSH Server (sshd)" -Enabled True -Direction Inbound -Protocol TCP -Action Allow -LocalPort 22 -ErrorAction SilentlyContinue
   ```
2. **写入 Hub 公钥免密登录**：在 Ovis Web 界面点击「连接新设备 → 手动粘贴公钥授权命令 → Windows」，复制到 PowerShell 执行即可（使用无 BOM UTF-8 写入）。
   - **避坑提示**：如果登录账号属于 Windows `Administrators` 管理员组，Windows OpenSSH 会忽略 `~/.ssh/authorized_keys`，必须切换弹窗里的 **「管理员账号模式 (ProgramData)」** 命令（写入 `C:\ProgramData\ssh\administrators_authorized_keys` 并修正 `icacls` 权限）。
3. 回到 Ovis 点击「连接新设备」，输入 `Windows用户名@EasyTier_IP` 即可直接接入。

### 方案二：WSL2 (Ubuntu) + SSH（最稳定、与所有 CLI Agent 100% 兼容）

如果你主要使用 `claude` / `codex` / `agy` / `penguin` 做开发，推荐直接在 WSL2 的 Ubuntu 中运行 Agent（通过 `/mnt/c`、`/mnt/d` 同样可直接操作 Windows 本地磁盘文件，且避开所有 Windows 路径与终端转义差异）：

1. 在 WSL2 Ubuntu 中安装并启动 `openssh-server`（例如监听 `2222` 端口避免与宿主机冲突）：
   ```bash
   sudo apt update && sudo apt install -y openssh-server
   sudo sed -i 's/^#\?Port .*/Port 2222/' /etc/ssh/sshd_config
   sudo service ssh start
   ```
2. 在 Windows 管理员 PowerShell 中转发端口（如启用了 WSL2 mirrored 网络模式可跳过此步）：
   ```powershell
   $wslIp = (wsl hostname -I).Trim().Split(" ")[0]
   netsh interface portproxy add v4tov4 listenport=2222 listenaddress=0.0.0.0 connectport=2222 connectaddress=$wslIp
   New-NetFirewallRule -DisplayName "WSL2 SSH 2222" -Direction Inbound -Protocol TCP -LocalPort 2222 -Action Allow
   ```
3. 在 Ovis 界面点击「连接新设备」，输入 `wsl用户@Windows的EasyTier_IP:2222` 即可一键接入。

### 为什么不默认采用后台 Agent 客户端？

- **零守护优先**：保持工作节点不装专有常驻服务，不额外吃内存（尤其是 <1GB RAM 边缘设备），排查与安全边界完全复用标准 SSH。
- 如果处于严格禁用入站 22 端口的企业内网，后续规划中会提供可选的轻量出站反向隧道模式（见 `PROJECT_STATUS.md` Backlog）。

---

## AI 协作与开发交接规范

本仓库内置面向多 AI 协作的文档约定，任何新开对话的 Agent 在项目目录下工作时都会自动读取：

- [`AGENTS.md`](./AGENTS.md)（同时软链为 `CLAUDE.md`）：Codex、Claude Code、Antigravity (`agy`)、PenguinHarness 自动读取的项目规范与构建命令。
- [`PROJECT_STATUS.md`](./PROJECT_STATUS.md)：项目架构全景、已完成功能清单、已知避坑记录与 **AI 开发交接日志（Worklog）**，要求每位参与开发的 AI 在开工前读取、完工后追加记录。

---

## 参考与致谢（References & Acknowledgements）

Ovis (`agent-mesh-hub`) 的设计思路与工程实现参考并汲取了以下优秀开源项目的经验，特此致谢：

- **[Prism-Shadow/penguin-harness](https://github.com/Prism-Shadow/penguin-harness)**：参考了其轻量级单进程服务架构、多模型分组配置管理以及无头（headless）Agent 任务调度编排理念。
- **[stablyai/orca](https://github.com/stablyai/orca)**：参考了其面向多智能体并行开发的工作区交互体验、会话管理与协作工作流设计，并在其基础上针对低内存边缘设备重构为零守护 SSH 中控方案。

---

## License

[MIT](./LICENSE)
