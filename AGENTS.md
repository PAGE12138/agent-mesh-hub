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
