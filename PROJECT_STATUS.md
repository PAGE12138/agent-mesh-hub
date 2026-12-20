# AgentMesh Hub — Project Status & AI Handoff Ledger

> This document is the **Single Source of Truth** for humans and AI agents working on **AgentMesh Hub**.
> Every AI agent entering this repository should read this file first and append a short worklog entry when finishing a task.

---

## 1. What This Project Does

**AgentMesh Hub** unifies AI coding agents installed across multiple heterogeneous machines (low-memory edge boards, laptops, Linux/macOS/Windows workstations, GPU servers) over SSH (typically networked via EasyTier / Tailscale / LAN) into a single modern Web chat workspace:

- **One Hub, Zero Worker Daemons**: Only the central Hub runs a single Node 22 process (Fastify + `node:sqlite` + built React SPA). Worker devices only need `sshd` + their native CLI agent (`agy`, `claude`, `codex`, or `penguin`).
- **In-Chat Cross-Device `@` Delegation**: Type `@` to open a 3-column cascade menu (**Device → Agent → Model**) and insert `@node/agent` or `@node/agent#model`. The primary agent automatically calls Hub's Stateless Streamable HTTP MCP (`POST /mcp` -> `dispatch_to_agent`) to delegate subtasks over SSH to peer machines.
- **Collapsible "协同脉络" Right Drawer**: Appears when cross-device tasks exist; visualizes the live node graph, elapsed timers, real-time remote step logs, streaming results, and supports per-delegation **Stop** (kills remote SSH PID tree).

---

## 2. Repository Structure

```text
agent-mesh-hub/
├── AGENTS.md                        # Mandatory AI working rules (symlinked by CLAUDE.md)
├── CLAUDE.md -> AGENTS.md
├── PROJECT_STATUS.md                # This living architecture, status & worklog file
├── README.md                        # Public docs + Linux/macOS/Windows 1-line installers
├── scripts/
│   ├── install.sh                   # One-line deploy script for Linux & macOS
│   └── install.ps1                  # One-line deploy script for Windows PowerShell
├── packages/
│   ├── shared/src/index.ts          # Shared TypeScript contracts (Node, Workspace, Chat, Mention, Delegation)
│   ├── server/src/
│   │   ├── index.ts                 # Fastify server, static SPA (no-cache index.html), graceful SIGTERM abort
│   │   ├── config.ts                # Auto-detects EasyTier/LAN IP or uses HUB_PUBLIC_HOST/HUB_PORT
│   │   ├── db/schema.sql            # SQLite tables: nodes, workspaces, conversations, chat_messages, delegations, model_cache
│   │   ├── db/store.ts              # WAL SQLite store, rollback, branch, startup stale-run recovery, model cache
│   │   ├── ssh/node-pool.ts         # Dual SSH pool: ControlQueue (exec) + dedicated StreamPool (execStream)
│   │   ├── ssh/quick-connect.ts     # 1-step SSH key auth + auto hardware/agent discovery
│   │   ├── ssh/agent-comms.ts       # Fast remote exec / read / write over pooled SSH
│   │   ├── ssh/windows-ps.ts        # Native Windows UTF-16LE PowerShell -EncodedCommand helpers
│   │   ├── ssh/remote-history.ts    # Native remote session discovery & reader (agy/claude/codex/penguin, POSIX & Windows)
│   │   ├── ssh/remote-commands.ts   # Per-agent / slash command & skill discovery + headless prompt expansion
│   │   ├── chat/agent-runner.ts     # Unified headless JSON stream runner for agy / claude / codex / penguin
│   │   ├── chat/run-registry.ts     # Active AbortController registry by conversationId & delegationId
│   │   ├── mcp/server.ts            # Stateless Streamable HTTP MCP (/mcp) with ephemeral Bearer runToken
│   │   └── routes/api.ts            # REST API + SSE (/api/events) + /ls + /file + /models + /rollback + /branch
│   └── web/src/
│       ├── App.tsx                  # Collapsible sidebar (276px <-> 64px), 2-tab nav, theme toggle, MeshDrawer mount
│       ├── store.ts                 # Zustand state, shared modelsCache, theme & sidebar persistence
│       ├── index.css                # Tailwind v4 + Obsidian Dark & Studio Paper Light palettes + KaTeX/hljs
│       ├── lib/clipboard.ts         # HTTP-safe clipboard copy (Clipboard API + execCommand fallback)
│       ├── pages/ChatPage.tsx       # Chat stream, icon-only hover toolbars, HTML/TSV table paste, composer
│       ├── pages/FleetPage.tsx      # EasyTier server cards, live probe, agent discovery, inline delete
│       └── components/
│           ├── MentionCascadeMenu.tsx  # Fixed-height 3-column @ menu (Device -> Agent -> Model)
│           ├── SlashCommandMenu.tsx    # Per-agent / slash command & remote custom prompt/skill autocomplete menu
│           ├── MeshDrawer.tsx          # Collapsible right-side "协同脉络" live link graph & delegation inspector
│           ├── MarkdownView.tsx        # GFM tables, TSV auto-table, KaTeX ($, $$, \(, \[), hljs, inline & remote HTML/SVG preview
│           ├── ArtifactPreviewModal.tsx # Fullscreen sandboxed HTML/SVG preview + light/dark readable source code
│           ├── ModelPickerPopover.tsx  # Persistent cached model picker with search & manual Refresh
│           ├── AgyQuotaPopover.tsx     # Cached agy 5h & weekly quota popover (Gemini / Claude & GPT groups)
│           ├── FolderPickerPopover.tsx # Live multi-server SSH directory browser + workspace pin
│           ├── QuickConnectModal.tsx   # 1-step connect + Linux/macOS/Windows PowerShell pubkey commands
│           ├── RemoteHistoryModal.tsx  # Cross-device native Agent history browser, Markdown preview & 1-click import/resume
│           ├── AgentActivityFeed.tsx   # dsh/DeepSeek-style live thinking & tool execution timeline with expandable I/O
│           └── ApprovalCard.tsx        # Interactive Web UI permission approval card (allow once / allow always / deny)
└── data/                            # Gitignored runtime directory (agenthub.db, hub.pid, logs/)
```

---

## 3. Completed Milestones (v0.1 – v0.6.9)

- [x] **Core Hub & Zero-Daemon SSH Pool**: Single-process Node 22 + Fastify + `node:sqlite` + dual `ssh2` pools + SSE live sync.
- [x] **Multi-Agent Headless Runners**: Full streaming JSON adapters for `agy`, `claude`, `codex`, and `penguin` (including local `penguin` server auto-detection, PID-file remote process tree termination on Stop, and instant completion upon terminal JSON events).
- [x] **Cross-Device MCP Collaboration**: Stateless Streamable HTTP `/mcp` with per-run Bearer tokens, `dispatch_to_agent(target_node_id, target_agent, task_prompt, cwd?, model?)`, `remote_ssh_exec`, `remote_file_read`, `remote_file_write`.
- [x] **Persistent Real Model Discovery & Caching**: Reads real config files & upstream `/models` endpoints per device (`agy models`, `~/.codex/config.toml` + `/models`, `~/.claude/settings.json` + `/v1/models`, `penguin config model list`), persisted in SQLite `model_cache` + shared Zustand cache (only refreshes on manual Refresh).
- [x] **Multi-Server Workspaces & Chat History Controls**: Pin directories from any server via SSH browser; create chats bound to workspace; inline rename; **Rollback**, **Edit & Re-run**, **Regenerate**, **Branch/Fork** (with `<prior_conversation_history>` context replay), and HTTP-safe **Copy**.
- [x] **Rich Output Rendering & Live Preview**: GFM tables, pasted HTML/TSV table auto-conversion, KaTeX math (`$`, `$$`, `\(`, `\[`, CJK-safe), `highlight.js` code highlighting, inline & fullscreen sandboxed **HTML/SVG preview** (for both code blocks and remote `.svg`/`.html` paths).
- [x] **Modern UI & UX Polish**: Collapsible left sidebar (276px ↔ 64px), Obsidian Dark & Studio Paper Light dual themes, fixed-height click-to-select 3-column `@` cascade menu, icon-only hover-tooltip message toolbars, collapsible right-side **「协同脉络」** drawer, and Linux/macOS/Windows SSH onboarding commands.
- [x] **Public Release Packaging**: Sanitized repo config (auto-detecting LAN/EasyTier IP), MIT license, Linux/macOS/Windows one-line installer scripts (`scripts/install.sh` & `scripts/install.ps1`), comprehensive `README.md`.
- [x] **Remote Native Agent History Discovery, Preview & Import/Resume (v0.6.8)**: Read native conversation histories directly from remote POSIX & Windows machines for all 4 agents (`agy`, `claude`, `codex`, `penguin`), preview full Markdown/KaTeX/table threads in a split-pane modal, and 1-click import or re-sync into AgentMesh Hub with `remote_session_id` bound so follow-up messages seamlessly resume the native CLI session.
- [x] **Live dsh-Style Tool Timeline, Image Paste/Upload, Compaction Filter & Interactive Approvals (v0.6.9)**: De-crowded sidebar brand header, filtered context-compaction handoff blocks from remote session transcripts, added real-time expandable tool/thinking activity stream (`AgentActivityFeed`) across all 4 agents, enabled multimodal screenshot paste (`Ctrl+V`) / drag-and-drop / image upload with SSH delivery to remote Linux & Windows workers, and added per-conversation **「自动执行 / 需要审批」** interactive Web UI permission gates (`--permission-prompt-tool` on Claude + MCP approval gates across all agents).

---

## 4. Known Pitfalls & Engineering Notes (Read Before Editing!)

1. **`agy` CLI Flag Syntax**: Must use attached value `-p="..."` (`agy --output-format=stream-json --dangerously-skip-permissions -p="..." < /dev/null`). Separating `-p` from its argument causes `-p` to eat the next flag.
2. **Remote `[gpu-queue]` SSH Wrappers**: Some GPU servers inject `[gpu-queue] no GPU allocation for: ...` on `stderr` and hang on multiline `python3 <<'PY'` heredocs. Always filter `[gpu-queue]` lines from `stderr` and keep `/ls` & `/models` SSH probes as single-line POSIX/curl commands.
3. **Fastify v5 Empty `DELETE`**: Do NOT send `Content-Type: application/json` when `body === undefined` or Fastify v5 returns HTTP 400.
4. **Non-HTTPS Clipboard**: LAN/EasyTier deployments run on `http://<ip>:8787` where `navigator.clipboard` is undefined. Always use `copyToClipboard()` in `packages/web/src/lib/clipboard.ts`.
5. **Codex Reasoning Speed**: If a server's `~/.codex/config.toml` sets `model_reasoning_effort = "xhigh"`, Codex will think 40–100s per turn even though SSH connects in ~0.1s.
6. **Penguin Server Locality**: Never hardcode `--server http://<remote-ip>:7364`; omit `--server` so `penguin run` uses that node's local `penguin server` (`127.0.0.1:7364`) and local `api-token` (falling back to `/home/*/.penguin/data/api-token` if running as `root`).

---

## 5. Active Backlog / Future Ideas

- [x] Per-agent `/` slash command autocomplete palette (`agy`, `claude`, `codex`, `penguin` native commands, remote custom commands/prompts/skills, and Ovis built-ins).
- [ ] Git Diff review drawer & Git Worktree isolation per conversation.
- [ ] Live Token usage & context window meter in chat header.
- [ ] Optional per-conversation Codex reasoning effort override (`low` / `medium` / `high` / `xhigh`) in the chat toolbar.
- [ ] Optional `HUB_ADMIN_TOKEN` login gate UI for public-facing deployments.
- [ ] Export conversation as Markdown / HTML report.
- [x] Native Windows worker agent discovery, health probe, directory browsing, model discovery, and headless agent execution via UTF-8 PowerShell `-EncodedCommand`.

---

## 6. AI Worklog (开发交接日志)

> **Entry Format**:
> `### YYYY-MM-DD | <Agent / Model> | <Summary>`
> - **Changes**: key files modified
> - **Verification**: build / test checks performed
> - **Notes / Next**: anything the next AI should know

### 2026-12-16 | Antigravity (`agy`) | Initial Architecture through v0.6.5 & Public GitHub Packaging
- **Changes**:
  - Built full monorepo (`packages/shared`, `packages/server`, `packages/web`) from scratch with zero-daemon SSH orchestration, Streamable HTTP MCP cross-device delegation, SQLite WAL persistence, and React 19 + Tailwind v4 + Motion + Three.js frontend.
  - Delivered v0.6.x upgrades: persistent SQLite + Zustand model cache (`agy`/`codex`/`claude`/`penguin`), 3-column fixed-height `@` cascade menu (`@node/agent#model`), collapsible right-side **「协同脉络」** drawer with per-delegation Stop, rollback/branch/edit-rerun, HTML/TSV table paste + KaTeX + live HTML/SVG preview, collapsible left sidebar, Studio Paper Light & Obsidian Dark themes, and Linux/macOS/Windows SSH commands.
  - Sanitized hardcoded personal IPs/usernames (auto-detect EasyTier/LAN IP in `config.ts`), added `AGENTS.md`, `CLAUDE.md`, `PROJECT_STATUS.md`, `scripts/install.sh`, `scripts/install.ps1`, `LICENSE`, and `README.md`.
- **Verification**:
  - `npm run build` (`shared` + `server` + `web`) passed cleanly with zero TypeScript errors.
  - Verified live `/api/health`, `/api/nodes/:id/ls` (<0.25s across Linux/gpu-queue nodes), `/api/nodes/:id/models` (live discovery + SQLite cache hit across all 4 agent types), `/api/nodes/:id/file`, workspace & chat lifecycle APIs, and `ReactMarkdown` KaTeX + GFM table rendering.
- **Notes / Next**:
  - Runtime SQLite DB (`data/agenthub.db`), PID files, and logs are gitignored and preserved across upgrades.
  - Any frontend-only tweak only needs `npm run build -w packages/web` (no server restart needed).

### 2026-12-16 | Antigravity (`agy`) | Native Windows Worker Node Support (v0.6.6)
- **Changes**:
  - Added `packages/server/src/ssh/windows-ps.ts` (UTF-16LE `-EncodedCommand` PowerShell runner with UTF-8 console encoding, `$ProgressPreference = 'SilentlyContinue'`, and Windows npm/local/scoop/pnpm/bun PATH injection).
  - Upgraded `quick-connect.ts`, `health-probe.ts`, `routes/api.ts` (`/discover`, `/models`, `/file`, `/ls`), and `chat/agent-runner.ts` to natively support Windows OpenSSH Server nodes without requiring Git Bash or WSL2.
  - Updated `README.md` with zero-config Windows OpenSSH Server & WSL2 setup guides.
- **Verification**:
  - `npm run build -w packages/server` passed cleanly.
  - Live-verified against Windows 11 OpenSSH node: discovered hostname, 15.8 GB RAM, GPU, `["claude","codex"]`, listed 33 directories under `C:\Users\...`, and fetched live `codex` (6 models) and `claude` (11 models) into SQLite cache.

### 2026-12-17 | Antigravity (`agy`) | Remote Native Agent History Reader & Importer (v0.6.8)
- **Changes**:
  - Added `RemoteSessionSummary` and `RemoteSessionMessage` to `packages/shared/src/index.ts`.
  - Added `packages/server/src/ssh/remote-history.ts` supporting both POSIX (single-line base64 Python / CLI, `[gpu-queue]`-safe) and native Windows (compact UTF-8 PowerShell `-EncodedCommand` staying safely below the 8191-char `cmd.exe` ceiling) across `agy` (`agy conversations list` + `transcript.jsonl`), `codex` (`~/.codex/session_index.jsonl` + `sessions/**/*.jsonl`), `claude` (`~/.claude/history.jsonl` + `projects/*/*.jsonl`), and `penguin` (`penguin session ls --json` / `session log --json`). Automatically cleans AgentMesh prompt wrappers and UTF-8 BOMs.
  - Added `findConversationByRemoteSession` and `importRemoteSession` (supports both first-time import and idempotent re-sync) in `packages/server/src/db/store.ts`.
  - Added `GET /api/nodes/:id/history`, `GET /api/nodes/:id/history/:sessionId`, and `POST /api/nodes/:id/history/:sessionId/import` in `packages/server/src/routes/api.ts`.
  - Built `packages/web/src/components/RemoteHistoryModal.tsx` (split-pane device/agent filter, search, live Markdown preview, imported status badge, and 1-click import/sync-and-resume) and wired triggers into both the sidebar (`App.tsx`) and chat top bar (`ChatPage.tsx`).
- **Verification**:
  - Full `npm run build` (`shared` + `server` + `web`) passed with zero errors.
  - Live-verified listing & reading sessions across Linux (`agy`, `codex`, `claude`, `penguin`), `[gpu-queue]` GPU Linux (`codex`), and native Windows 11 (`codex`, `claude` with UTF-8 Chinese titles/messages), plus end-to-end `POST .../import` binding `remote_session_id`.

### 2026-12-17 | Antigravity (`agy`) | dsh-Style Tool Activity UI, Image Paste/SSH Delivery, Compaction Filter & Sidebar Polish (v0.6.9)
- **Changes**:
  - De-crowded sidebar header (`App.tsx`): kept brand row to logo + theme + collapse only, moved `+ 新建对话` and `历史` into a clean action row below navigation tabs.
  - Filtered agent context-compaction summary blocks (`isCompactSummary`, `isVisibleInTranscriptOnly`, `<CONTEXT_SUMMARY>`, Codex/Claude handoff boilerplate) in `packages/server/src/ssh/remote-history.ts`.
  - Extended `ChatStep` (`toolName`, `inputPreview`, `outputPreview`, `durationMs`) and enriched all 4 agent stream parsers in `packages/server/src/chat/agent-runner.ts` (including Claude `tool_result` outputs and Codex `file_change`/`web_search`).
  - Built `packages/web/src/components/AgentActivityFeed.tsx` (`dsh`/DeepSeek-style live activity stream auto-expanded during streaming with live elapsed timer, categorized tool icons, expandable input/output drawers, and auto-collapsed summary pill when done).
  - Added end-to-end multimodal image paste (`Ctrl+V`), drag-and-drop, file picker, thumbnail preview, lightbox viewer, `POST /api/uploads/image` + `GET /api/uploads/:filename`, `attachments_json` SQLite persistence, and remote SSH image transfer (with `-i` native flag on `codex` + remote path references for `claude`/`agy`/`penguin` on POSIX & Windows).
  - Added interactive Web UI permission approvals (`packages/server/src/chat/approval-registry.ts`, `ApprovalCard.tsx`, per-conversation `permissionMode: 'auto' | 'ask'` toggle, native Claude `--permission-prompt-tool mcp__agenthub__permission_prompt`, `request_user_approval` MCP tool, and automatic gating on `dispatch_to_agent`/`remote_ssh_exec`/`remote_file_write` in `ask` mode with Allow Once / Allow Always / Deny + reason).
- **Verification**:
  - Full `npm run build` (`shared` + `server` + `web`) + live `/api/uploads/image` upload/serve roundtrip + live compaction-filtered history check + live `/api/approvals` gate & decision roundtrip.

### 2026-12-18 | Antigravity (`agy`) | Ovis Rebrand, Follow-up Queue, Sidebar Status, Codex Lock Unlock & Stall Watchdog (v0.6.10)
- **Changes**:
  - Rebranded UI header & transparent browser favicon to **Ovis** with a refined sheep SVG (`SheepLogo.tsx`, `index.html`).
  - Added follow-up message queue right next to the Stop button (`store.ts`, `ChatPage.tsx`), direct `YYYY-MM-DD HH:mm` timestamps under messages & sidebar conversations, live running spinner, and unread sky-blue outer ring (`.chat-unread-ring`) for background-completed chats.
  - Fixed `RemoteHistoryModal` SSE refresh jump bug (`wasOpenRef`), codified the No-Explanatory-Subtitle rule in `AGENTS.md`, and switched Codex `thread-store conflict` recovery to stop the occupying remote `codex` process and resume the exact same `remoteSessionId` directly (zero history replay).
  - Added 90s silent-stall watchdog + 1-click smart **「停止并重试」** recovery banner (`agent-runner.ts`, `AgentActivityFeed.tsx`, `ChatPage.tsx`), expanded Codex tool parsing (`view_image`, `write_stdin`, `function_call`, generic tool items), and automatically extracted inline `<thinking>` / `<think>` blocks into collapsible thinking steps (`agent-runner.ts`, `MarkdownView.tsx`).
- **Verification**:
  - Full `npm run build -w packages/server && npm run build -w packages/web` + live Hub health verification.

### 2026-12-18 | Antigravity (`agy`) | Per-Agent `/` Slash Commands & Remote Skill Discovery (v0.6.11)
- **Changes**:
  - Added `SlashCommandOption` to `packages/shared/src/index.ts`.
  - Added `packages/server/src/ssh/remote-commands.ts` supporting POSIX & Windows discovery of per-agent custom commands/prompts/skills (`~/.claude/commands`, `<cwd>/.claude/commands`, `~/.codex/prompts`, `~/.agents/skills`, `~/.claude/skills`, `~/.codex/skills`, `~/.gemini/antigravity-cli/skills`) plus Ovis built-ins (`/clear`, `/rename`, `/cwd`, `/model`, `/mode`, `/export`, `/history`) and headless command prompt expansion.
  - Added `GET /api/nodes/:id/commands` (5-min server cache + `?refresh=1`) and `clearSession: true` on `PATCH /api/chats/:id` in `packages/server/src/routes/api.ts`.
  - Built `packages/web/src/components/SlashCommandMenu.tsx` with keyboard navigation (`Up/Down/Tab/Enter/Escape`), instant filtering, manual refresh, and integrated local Ovis command execution + `/` pill highlighting in `ChatPage.tsx`.
- **Verification**:
  - Full `npm run build` (`shared` + `server` + `web`) + live `/api/nodes/:id/commands` verification across Linux (`agy`, `claude`, `codex`, `penguin`) and Windows (`claude`, `codex`).

### 2026-12-18 | Antigravity (`agy`) | Live Token Speed, Context Window Meter & `agy` Quota Display (v0.6.12)
- **Changes**:
  - Added `MessageUsage`, `AgyQuotaBucket`, `AgyQuotaGroup`, and `AgyQuotaReport` contracts to `packages/shared/src/index.ts`, plus `usage_json` SQLite column migration & persistence in `packages/server/src/db/store.ts`.
  - Added real-time streaming token speed (`tok/s`) estimation and native structured usage parsing (`agy`, `claude`, `codex`) + model-aware context window sizing in `packages/server/src/chat/agent-runner.ts`.
  - Added `GET /api/nodes/:id/quota` (3-min in-memory cache + `?refresh=1`) running native `agy usage --json` over SSH (POSIX & Windows) in `packages/server/src/routes/api.ts`.
  - Built `packages/web/src/components/AgyQuotaPopover.tsx` (top-bar compact `5h / 周` pill + expandable dual-group progress bar popover with reset countdowns & manual refresh) and wired live streaming `tok/s`, message footer `tok/s · ↑in ↓out` telemetry, and a clickable composer **Context Window Meter** (with dark/light `.meter-track` styling) into `packages/web/src/pages/ChatPage.tsx`, `store.ts`, `api.ts`, and `index.css`.
- **Verification**:
  - Full `npm run build` (`shared` + `server` + `web`) + live `GET /api/nodes/:id/quota` roundtrip verified (first fetch live via SSH, second fetch served from cache in <4ms).

### 2026-12-19 | Antigravity (`agy`) | True Real-Time Streaming, dsh Bottom Status Bar, GPU-Queue Fix & Accurate `/compact` (v0.6.13)
- **Changes**:
  - Eliminated `python3` from POSIX `claude` prep, image transfer, and `/` command scanning (`agent-runner.ts`, `remote-commands.ts`), fixing `SSH exec timeout after 10000ms` on GPU-queued hosts; added `IS_SANDBOX=1` for `claude` running as `root`.
  - Added Claude `--include-partial-messages` live `stream_event` parsing (`text_delta`, `thinking_delta`, `input_json_delta`, multi-turn output accumulation) with smooth `110ms` throttled SSE broadcasts and sliding-window instantaneous `tok/s`.
  - Fixed `agy` resumed multi-turn usage & speed accounting (uses per-step `step_update` `DONE` usage & `duration_seconds` instead of cumulative `result` conversation totals/age).
  - Fixed Codex context inflation & `/compact` reset: reads exact `last_token_usage`, `model_context_window`, and `turn_token_usage` from rollout JSONL atomically before `done: true`; handles Claude native `compact_boundary` (`post_tokens`, preserving `remoteSessionId`) and detaches `remoteSessionId` cleanly on non-native `/compact` (`codex`/`agy`/`penguin`) so follow-up turns seed strictly from `<compacted_context_summary>`.
  - Moved live `tok/s`, cumulative session token totals (`↑in ↓out 总 total`), and clickable context window meter into a unified **dsh-style bottom status bar** right below the composer card (`ChatPage.tsx`), with smooth auto-scroll (`'auto'` while streaming) and guards against legacy corrupted cumulative rows.
- **Verification**:
  - Full `npm run build -w packages/server && npm run build -w packages/web` passed cleanly.
  - End-to-end SSE verification passed across Claude (live ticks, `IS_SANDBOX=1`, native `/compact` `19k → 3.6k` keeping `remoteSessionId`), Codex (exact `8722 / 258400`, atomic `/compact` detach `8782 → ~66`, new-thread memory recall), and `agy` (live `text_delta` ticks + accurate resumed Turn 2 step speed/context), plus fast no-python `/` command discovery.

### 2026-12-19 | Antigravity (`agy`) | SFTP Inline Image Rendering & Large-File Download Streaming (v0.6.14)
- **Changes**:
  - Added `openSftp()` on the dedicated SSH stream pool in `packages/server/src/ssh/node-pool.ts` so binary image reads and large archive downloads never block control-queue probes.
  - Added `GET /api/nodes/:id/raw?path=...&download=1` in `packages/server/src/routes/api.ts` supporting `sandbox:`, `file://`, POSIX, and Windows drive paths, UTF-8 `Content-Disposition`, `Range` / `206 Partial Content`, `X-Content-Type-Options: nosniff`, and restrictive CSP for inline SVG/HTML.
  - Updated `packages/web/src/components/MarkdownView.tsx` and `packages/web/src/pages/ChatPage.tsx` with `safeUrlTransform`, inline responsive remote image rendering with click-to-zoom lightbox & hover download button, downloadable remote file chips, `target="_blank" rel="noopener noreferrer"` external links, and tightened `remotePreviewPaths` regex (excluding `http(s)://` URL fragments).
- **Verification**:
  - Full `npm run build -w packages/server && npm run build -w packages/web` passed cleanly.
  - Live-verified `200 OK` inline PNG (`214,959` bytes) and `206 Partial Content` streaming range reads on a 563 MB zip (`sandbox:/` and absolute POSIX paths).

### 2026-12-19 | Antigravity (`agy`) | Phase 1 Stability Hardening, Streaming File Upload & Codex-Style Paste Chips (v0.6.15)
- **Changes**:
  - **Backend Stability & Hygiene**: Fixed MCP Streamable HTTP (`GET`/`DELETE /mcp -> 405`, `enableJsonResponse`, fail-closed `ask` gating, Windows `remote_ssh_exec`/`remote_file_read`/`remote_file_write`), targeted Codex PID unlock (never `pkill -x codex` / `taskkill /IM codex.exe`), Bearer tokens kept out of `ps` (`env_http_headers` + temp token file for Codex, `curl -K -` stdin for model discovery), `node-pool.ts` (`StringDecoder`, buffer caps, `configGen`, no control teardown on single timeout, stream error handlers), `quick-connect.ts` (collision-free IDs & probe-before-save), `remote-history.ts` (Windows traversal & strict `sessionId`), `approval-registry.ts` (bounded eviction & high-risk guard), SQLite WAL `busy_timeout`/indexes/transactions, Zod `PATCH /api/nodes/:id`, node-switch reset fix, `edit-rerun` attachment preservation, `posixPathExpr` for `~/subdir`, `try/finally` around `runToken`, deduplicated `codexUsagePromise`, `rawFallbackLines` cap, orphan upload cleanup on chat delete, `stopConversationRuns` ordered before `createMessage`, and graceful SSE shutdown. (Skipped Hub login/auth and `/file`/`/raw` path restrictions by explicit single-user decision.)
  - **Streaming File Upload (Drag-and-Drop & Picker)**: Added `POST /api/uploads/file` (`application/octet-stream` raw streaming up to 50 MB, zero Base64 bloat), upgraded `GET /api/uploads/:filename` (`nosniff`, `attachment` for non-raster/SVG/HTML), SFTP `createWriteStream` attachment delivery for POSIX & Windows in `agent-runner.ts`, `Paperclip` button + `<input type="file" multiple />` + flicker-free `dragDepthRef` full-view drop zone, and sleek file chips in composer & `UserMessageBlock`.
  - **Codex-Style Large Pasted Text Chips**: Added `PastedTextBlock` (`packages/shared/src/index.ts`); pasting plain text (`>= 600` chars or `>= 12` lines, excluding HTML tables) collapses into compact removable/editable chips at the top of the composer, merges into outgoing content on send, and persists across `queuedByChat`.
  - **Frontend Stability, Performance & Studio Paper Light Fixes**: Replaced substring light-mode CSS overrides with exact escaped Tailwind selectors (including all `/90` `/95` hex surfaces & `focus:` states, AA contrast, Cobalt `.chat-unread-ring`, complete light `hljs` tokens, inline `<head>` theme init), replaced Three.js in `AmbientField3D.tsx` with a lightweight Canvas 2D particle horizon (`prefers-reduced-motion` + `visibilitychange`), added Vite `manualChunks` & `React.lazy` route/modal splitting, kept `ChatPage` mounted across tab switches, added SSE reconnect resync + offline dot, persisted per-chat queues & pause state in `localStorage` (shifting only after send success), smart `stickToBottomRef` scroll, `useEscapeKey` + `role="dialog"` + destructive-action confirms, `React.memo` on `MarkdownView`, and `SlashCommandMenu` toggle guard.
- **Verification**:
  - Full `npm run build` (`shared` + `server` + `web`) passed cleanly; automated light-mode selector audit returned `0` missing selectors.
  - Live-verified `GET`/`DELETE /mcp -> 405`, `PATCH /api/nodes/:id` Zod `400`, `agy` quota `200`, `GET /api/nodes/:id/raw` PNG `200`, streaming CSV upload + `nosniff`/`attachment` + SVG forced `attachment`, end-to-end Claude SFTP CSV read (`OVIS-SFTP-9421`, `102.8 tok/s`) + orphan cleanup (`true -> false`), Codex `env_http_headers` smoke (`status: 'done', error: null, 12182/258400`), `agy` smoke (`status: 'done', error: null, 66.4 tok/s`), and confirmed peer `code-server` `codex app-server` stayed untouched.

### 2026-12-19 | Antigravity (`agy`) | Frontend Visual Elevation — Design Tokens, Welcome Stage, Bento Fleet & Light-Mode Audit (v0.6.16)
- **Changes**:
  - Added semantic dual-theme CSS tokens (`--ovis-canvas`, `--ovis-rail`, `--ovis-header`, `--ovis-composer-*`, `--ovis-card-*`, `--ovis-scroll-fade`, `--ovis-active-bar`, `::selection`) in `packages/web/src/index.css`, replacing Tailwind `!important` collisions on the floating composer and Bento cards with dedicated `.ovis-composer`, `.ovis-surface-card`, `.ovis-header`, `.ovis-scroll-fade`, `.ovis-active-rail-pill`, and `.meter-fill-normal` classes. Fixed light-mode paste-chip metadata contrast (`text-sky-300/80`) and accent icons (`violet`, `cyan`, `indigo`).
  - Redesigned the empty welcome stage in `packages/web/src/pages/ChatPage.tsx` with a centered Ovis crest, live online device pill strip, and 3 sculpted Bento starter cards; added translucent sticky top bar with uniform `h-8` controls, taller `.ovis-scroll-fade` veil above the composer, floating scroll-to-bottom pill, and snap-on-open (`lastSnappedChatRef`) scroll behavior eliminating jarring 50k-px smooth-scroll jumps.
  - Upgraded `packages/web/src/App.tsx` left rail with active Cobalt/Sky left accent pill bar, hover-only action buttons, and bottom live fleet online summary (`N / M`).
  - Upgraded `packages/web/src/pages/FleetPage.tsx` with a 4-card Bento metrics summary strip (`在线设备`, `总可用内存`, `可用 Agent`, `低内存节点`), symmetrical 2×2 grid for 4 nodes, and high-contrast `.meter-fill-normal` memory gauges.
  - Removed remaining popover explanatory hints and added `Escape` dismissal across `AgentPickerPopover.tsx`, `ModelPickerPopover.tsx`, `FolderPickerPopover.tsx`, and `AgyQuotaPopover.tsx`.
- **Verification**:
  - `npm run build -w packages/web` passed cleanly (`0` missing light-mode selectors, `0` modal `subtitle=` clutter).
  - Visually verified rendered headless Chromium screenshots (`1440×900`) across Obsidian Dark & Studio Paper Light (active chat, empty welcome + Codex paste chip, 2×2 Fleet dashboard): `LIGHT_COMPOSER_BG: rgb(255, 255, 255)`, `DARK_COMPOSER_BG: rgba(18, 18, 22, 0.92)`, `PASTE_CHIP_VISIBLE: 1`, `BROWSER_ERRORS: []`.

### 2026-12-20 | Antigravity (`agy`) | Remove Background Dots & Film Grain (v0.6.17)
- **Changes**:
  - Removed `AmbientField3D.tsx` (particle horizon canvas) and `.noise-layer` (dark-mode film grain) from `packages/web/src/App.tsx` and `packages/web/src/index.css`.
  - Replaced `.dot-canvas` dotted grid in `packages/web/src/index.css` (used by `MeshDrawer`) with a clean flat subtle surface for both dark and light themes.
- **Verification**:
  - `npm run build -w packages/web` passed cleanly.

### 2026-12-20 | Antigravity (`agy`) | Audit Fixes, Per-Chat Draft Isolation & Zero-Shift Chat Switching (v0.6.18)
- **Changes**:
  - **Per-Chat Draft Isolation** (`packages/web/src/store.ts`, `packages/web/src/pages/ChatPage.tsx`): Added `ChatDraft` and `draftsByChat` persisted in `localStorage` (`ovis_drafts_by_chat`) keyed by `activeChatId || '__new__'`; isolated typed text, pending attachments, and Codex-style pasted blocks per conversation, bound async `uploadFiles` to the originating chat key, cleared origin draft on send (restoring onto `chatId` on failure), and purged drafts when deleting a conversation.
  - **Zero-Shift Chat Switching** (`packages/web/src/pages/ChatPage.tsx`): Replaced async `useEffect` + `scrollIntoView` with synchronous `useLayoutEffect` direct `scrollTop = el.scrollHeight`, reset transient overlays/confirmations and resized the textarea synchronously on switch, removed entrance `y` animations from historic messages, reserved a constant `min-h-[24px]` slot for the bottom telemetry bar (`opacity-0` when empty), and matched composer Stop/Append button heights (`h-8`) with the Send button (`h-8`) to eliminate the remaining 4px vertical shift between streaming and idle chats.
  - **Audit Hardening & Cross-Platform Scripts**: Isolated concurrent `agy` runs with per-run MCP server names (`agenthub-<runId>`) and cleanup regex/removal in `packages/server/src/chat/agent-runner.ts`; fixed Windows `authorized_keys` UTF-8 BOM via `[System.IO.File]::AppendAllText` + `UTF8Encoding($false)` in `packages/server/src/routes/api.ts`; added safe conditional empty-table cleanup (`projects`, `tickets`, `channels`, `memories`) in `packages/server/src/db/store.ts`; replaced POSIX `cp` with Node `fs.copyFileSync` in `packages/server/package.json`; upgraded `MarkdownView.tsx` to a line-by-line fence parser (3+ backticks/tildes & unclosed streaming fences) with tightened `isLikelyTsvTable`; made `MeshDrawer.tsx` a responsive overlay drawer on `<768px` (keyed `AnimatePresence` children + light-mode compatible `bg-[#0c0c0f]/90`); updated `scripts/install.sh` & `scripts/install.ps1` (Node `>= 22.13.0`, 10 MB `hub.log` rotation, quoted paths, graceful stop wait, Ovis rebrand); updated `README.md` & `AGENTS.md` headings to **Ovis**.
- **Verification**:
  - Full `npm run build` (`shared` + `server` + `web`) and frontend hot-rebuild passed cleanly on the Hub server.
  - Confirmed empty legacy tables `projects`, `channels`, and `memories` were dropped safely (`tickets` retained by FK constraint) while all user data remained intact; verified `GET /api/hub/pubkey` returns BOM-free `UTF8Encoding($false)` Windows commands; verified local `agy mcp list` has zero stale entries.
  - Headless Chromium Playwright check (`1440×900`): `chatBValAfterSwitch: ""`, `chatAValRestored: "DRAFT_CHAT_A"`, `chatBValRestored: "DRAFT_CHAT_B"`, `uniqueCompTops: [712]`, `uniqueCompBottoms: [854]`, `uniqueHdrHeights: [56]` (0px shift across 0–500ms frames), `lightComposerBg: "rgb(255, 255, 255)"`, `errors: []`.
- **Notes / Next**:
  - `packages/server/src/ssh/remote-history.ts` still contains 6 `runPosixPython` callers (intentionally deferred from this pass so POSIX/Windows JSONL parsers can be migrated & tested safely together).
  - Unused `three` / `@types/three` remain in `packages/web/package.json` (no source imports remain) and can be pruned in the next dependency cleanup.
