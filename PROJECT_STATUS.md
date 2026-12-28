# AgentMesh Hub — Project Status & AI Handoff Ledger

> This document is the **Single Source of Truth** for humans and AI agents working on **AgentMesh Hub**.
> Every AI agent entering this repository should read this file first and append a short worklog entry when finishing a task.

---

## 1. What This Project Does

**AgentMesh Hub** unifies AI coding agents installed across multiple heterogeneous machines (low-memory edge boards, laptops, Linux/macOS/Windows workstations, GPU servers) over SSH (typically networked via EasyTier / Tailscale / LAN) into a single modern Web chat workspace:

- **One Hub, Zero Worker Daemons**: Only the central Hub runs a single Node 22 process (Fastify + `node:sqlite` + built React SPA). Worker devices only need `sshd` + their native CLI agent (`agy`, `claude`, `codex`, or `penguin`).
- **In-Chat Cross-Device `@` Delegation**: Type `@` to open a 3-column cascade menu (**Device → Agent → Model**) and insert `@node/agent` or `@node/agent#model`. The primary agent automatically calls Hub's Stateless Streamable HTTP MCP (`POST /mcp` -> `dispatch_to_agent`) to delegate subtasks over SSH to peer machines.
- **协同脉络** opens a searchable collaboration dialog with directed device links, live steps, streamed replies and a separate command history. Users can cancel queued requests, stop running agents, follow up with a peer or return a result to the primary agent.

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
│           ├── MeshDrawer.tsx          # Collaboration dialog, virtualized exchanges and command details
│           ├── MeshNavigation.tsx      # Searchable task list, status filters and directed topology
│           ├── MeshComposer.tsx        # Peer targeting, drafts and follow-ups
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
- [x] Git Diff review and Git Worktree management from chat.
- [x] Live Token usage & context window meter in chat header.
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

### 2026-12-21 | Antigravity (`Gemini Helium`) | `oil-ui` & `oil-ux` Frontend UI/UX Elevation (v0.6.19)
- **Changes**:
  - **Mobile Responsive Shell** (`packages/web/src/App.tsx`, `ChatPage.tsx`, `FleetPage.tsx`): Converted the permanent `276px` left sidebar into a `<768px` slide-over drawer overlay with backdrop (`invisible md:visible` when closed to eliminate offscreen Tab traps), added mobile menu buttons in Chat/Fleet headers, made popover widths `max-w-[calc(100vw-2rem)]`, and bumped mobile composer textarea to `16px` (`text-[16px] md:text-[14px]`) to prevent iOS focus auto-zoom.
  - **Surfaces over Borders & Readability Floor** (`index.css`, `ui/primitives.tsx`, `FleetPage.tsx`, `ChatPage.tsx`, `AgentActivityFeed.tsx`, `MarkdownView.tsx`, `RemoteHistoryModal.tsx`): Added semantic tonal tokens (`.ovis-metric-band`, `.ovis-tonal-card`, `.ovis-tonal-well`, `.ovis-pill-surface`, `.ovis-user-bubble`, `.ovis-metric-sep`), replaced boxed Fleet KPI cards with a single quiet metric band and borderless node cards (`已用 X% / 可用 A / B`, `Windows` label, removed duplicate `4/4` & `online` capsules), upgraded 53 sub-11px class usages across 14 files to `>=11px`, added `tabular-nums` to `.prose-chat th/td`, lifted dark/light muted ink colors to WCAG AA (`>=4.5:1`), and replaced the empty-workspace helper text with an inline clickable `+ 新建对话` button.
  - **Accessibility & Motion Craft** (`main.tsx`, `index.css`, `AgentActivityFeed.tsx`, `ChatPage.tsx`, `App.tsx`, `RemoteHistoryModal.tsx`): Wrapped app in `<MotionConfig reducedMotion="user">`, added global `:focus-visible` ring + `aria-label`s + `role="dialog"` + touch-safe `.ovis-hover-actions` (`@media (hover: none) and (pointer: coarse)`), replaced `height: auto` accordions with GPU-friendly CSS `grid-template-rows` + `visibility`/`aria-hidden` (`.ovis-accordion`), and added the 3-dot staggered `.ovis-think-dots` waiting indicator.
- **Verification**:
  - Frontend hot-build `npm run build -w packages/web` passed cleanly on the Hub server (`tsc && vite build`, 7.14s, zero Hub restart needed).
  - Verified with `oil-ui/scripts/shoot.mjs` + `--audit` + `--frames 6` across Obsidian Dark & Studio Paper Light (`1440×900` & `390×844`): zero console errors, zero horizontal overflow, CLS `0.0000`, `smallText` `168–245 → 0`, `tabularNums` `41 → 0`, `inputZoom` `1 → 0`, `boxedGroups` `3 → 0`, `aiStatusSlop` `1 → 0`, `noFocusRing` `12 → 0`, `invisibleFocus` `31 → 0`, contrast warnings `6 → 0`; `page-fleet-dark`, `page-mobile-fleet`, `page-chat-dark` (`1440×900` & `390×844`), `page-chat-light`, and `page-history-light` all hit 0 lint warnings.
- **Notes / Next**:
  - `page-fleet-light` retains 1 intentional Studio Paper Light hint (4 crisp white node cards + 1 `#f3f3f6` metric band on `#fafafb` gallery canvas for layered depth).
  - `RemoteHistoryModal` previews raw `# Ovis Multi-Device Collaboration Context` / `<compacted_context_summary>` titles coming from backend `remote-history.ts`; handle during the deferred `remote-history.ts` SFTP/no-python3 migration pass.
  - Changes synced to Hub and ready to commit/push after user confirmation.

### 2026-12-21 | Antigravity (`Gemini Helium`) | Active Contrast, Lag-Free Overlays & Right-Edge Turn Navigator (v0.6.20)
- **Changes**:
  - **Unmistakable Active States** (`packages/web/src/index.css`, `RemoteHistoryModal.tsx`, `QuickConnectModal.tsx`, `ArtifactPreviewModal.tsx`, `MarkdownView.tsx`, `App.tsx`): Added `.ovis-active-chip` (charcoal `#18181b`/white in light mode, lifted `rgba(255,255,255,0.16)` in dark mode), `.ovis-active-row` (`#e6e9f0` light / `rgba(255,255,255,0.1)` dark), and `.ovis-seg-pill` so selected agent tabs (`claude`/`codex`/`penguin`), OS/preview tabs, sidebar nav pills, and active history rows never blend white-on-white in Studio Paper Light.
  - **Lag-Free Popover & Modal Animations** (`index.css`, `ui/primitives.tsx`, `AgentPickerPopover.tsx`, `ModelPickerPopover.tsx`, `FolderPickerPopover.tsx`, `AgyQuotaPopover.tsx`, `MentionCascadeMenu.tsx`, `SlashCommandMenu.tsx`, `RemoteHistoryModal.tsx`, `MeshDrawer.tsx`, `App.tsx`, `ChatPage.tsx`): Removed expensive double-stacked `backdrop-blur-2xl`/`backdrop-blur-md` across all popovers, menus, modals, backdrops, composer, and surface cards; introduced crisp compositor-only `.ovis-pop-panel`, `.ovis-modal-backdrop`, `.ovis-modal-surface` (`will-change: transform, opacity`), anchored `transformOrigin` (`top left` / `bottom left` / `right center`) with snappy `0.12s–0.14s` easing `[0.2, 0.9, 0.2, 1]`, deferred `FolderPickerPopover` SSH `loadDir` by one `requestAnimationFrame`, and raised light-mode danger ink contrast from `#dc2626` (`4.41:1`) to `#b91c1c` (`~5.9:1`).
  - **Right-Edge Chat Turn Navigator** (`packages/web/src/components/ChatTurnNavigator.tsx`, `ChatPage.tsx`): Added a minimal right-edge vertical tick minimap (`lg+`, shown when `>=2` user turns) with rAF scroll-spy highlighting the active turn, hover-expanding crisp turn list card (`Escape` dismissible, auto-scrolls active row into view), smooth scroll-to-turn preserving `stickToBottomRef`, and a subtle `1.1s` `.ovis-turn-flash` pulse on the jumped message.
- **Verification**:
  - Frontend hot-build `npm run build -w packages/web` passed cleanly on the Hub server (zero Hub restart, live user Codex run stayed uninterrupted).
  - Visually verified dark & light screenshots via `oil-ui/scripts/shoot.mjs`: unmistakable `codex` active chip & selected history row, crisp `AgentPickerPopover`, right-edge resting ticks & hover-expanded turn list in both themes; zero console errors, zero horizontal overflow.
- **Notes / Next**:
  - Ready to commit/push `v0.6.19` + `v0.6.20` changes after user confirmation; `remote-history.ts` SFTP/no-python3 migration and unused `three` cleanup remain available.

### 2026-12-21 | Antigravity (`Gemini Helium`) | cc-Switch Style Agent Config Editor, Official Agent Brand Icons & Device Rename (v0.6.21)
- **Changes**:
  - **Shared Contracts & Cache Invalidation** (`packages/shared/src/index.ts`, `packages/server/src/db/store.ts`, `packages/web/src/store.ts`, `packages/web/src/api.ts`): Added `PenguinGroupConfig`, `AgentConfigData`, `AgentConfigUpdateInput`, `store.deleteModelCache(nodeId, agent)`, `invalidateNodeModels(nodeId, agent)`, and API client methods.
  - **SFTP Surgical Remote Agent Config Backend** (`packages/server/src/ssh/agent-config.ts`, `packages/server/src/routes/api.ts`): Implemented `GET /api/nodes/:id/agent-config`, `PUT /api/nodes/:id/agent-config` (Zod-validated), and `POST /api/nodes/:id/agent-config/fetch-models` over pooled SFTP with **zero `python3` dependency** (safe behind `[gpu-queue]`, works identically on Linux/macOS/Windows 11). Supports `claude` (`~/.claude/settings.json` surgical `env`/`model` merge), `codex` (`~/.codex/config.toml` + `auth.json` surgical TOML merge with cc-switch auth strategy toggle: `experimental_bearer_token` preserving official OAuth vs `OPENAI_API_KEY` in `auth.json`), `penguin` (`.project_config.toml` group switcher, `client_type`, `default_model`, auto-detecting `/home/*/.penguin/data` when running as `root`), and `agy` (OAuth status + `agy models`). Secret API keys are never echoed raw (masked previews only) and remote `/models` probes run via `curl -K -` stdin (or PowerShell `Invoke-WebRequest`) from the target node itself so internal LAN/EasyTier endpoints work.
  - **Official Agent Brand Icons** (`packages/web/src/components/AgentIcon.tsx`): Added inline SVG official marks for `claude` (`#D97757` starburst), `codex` (OpenAI Codex gradient blossom), `agy` (Google Antigravity gradient silhouette, zero blur filters), and `penguin` (official Penguin Go logo) with unique `useId()` defs IDs; wired into `FleetPage`, `AgentPickerPopover`, `MentionCascadeMenu`, `RemoteHistoryModal`, and `AgentConfigModal`.
  - **FleetPage Config Modal & Device Rename** (`packages/web/src/components/AgentConfigModal.tsx`, `packages/web/src/pages/FleetPage.tsx`): Clicking an agent chip in `设备管理` now opens the cc-switch-style configuration modal (Base URL, masked API Key with reveal/clear/keep-existing, Model, Fetch Models with filterable picker, Codex `wire_api`/`model_reasoning_effort`/auth strategy, Claude Sonnet/Opus/Haiku slot mapping, Penguin group & `client_type` switcher); added inline device rename (pencil button & double-click -> `PATCH /api/nodes/:id { name }`). Also widened `AgentPickerPopover` to `w-[376px]` so 3 agents sit on one line.
- **Verification**:
  - Full `npm run build` (`shared` + `server` + `web`) passed cleanly on the Hub server.
  - Live read-only `readRemoteAgentConfig` test passed **9/9** across all 4 nodes (low-mem edge Linux, Hub Linux, gpu-queue Linux, native Windows 11).
  - Live `fetchRemoteAgentConfigModels` test passed **5/5** (`agy` 23 models, Linux Claude 82 & Codex 11 models, Windows Claude 11 & Codex 7 models).
  - Visually verified `FleetPage` (dark & light) and `AgentPickerPopover` screenshots via `shoot.mjs` — all 4 official icons & rename pencil controls crisp, zero console errors, zero horizontal overflow.
- **Notes / Next**:
  - Active live conversation `c-8736f84fb7` (63+ Claude steps) was running during deployment; backend process restart (`./start.sh`) is safely deferred until that run completes so the user is not interrupted (frontend is already hot-updated).

### 2026-12-22 | Antigravity (`Gemini Helium`) | Rapid-Command Freeze Fix & Live Agent Config Activation (v0.6.22)
- **Changes**:
  - **Backend Tool-Event Throttling & Step Compaction** (`packages/server/src/chat/agent-runner.ts`, `packages/server/src/ssh/agent-config.ts`): Converted unthrottled mid-stream tool/thinking/usage `emit()` calls across `agy`, `claude`, `codex`, and `penguin` to adaptive `emitThrottled()` (`120ms` normally, `220ms` at `>=25` steps, `320ms` at `>=60` steps) while preserving synchronous `emit()` for init/compact/stall/terminal transitions; added `compactOlderSteps()` to fold `inputPreview`/`outputPreview` on completed steps older than the latest 30 so 100+ step runs never cause multi-MB SQLite writes or SSE storms. Also added Anthropic headers for `penguin` model fetches.
  - **Frontend Rapid-Command Anti-Freeze** (`packages/web/src/components/AgentActivityFeed.tsx`, `packages/web/src/App.tsx`, `packages/web/src/store.ts`, `packages/web/src/pages/ChatPage.tsx`, `packages/web/src/components/AgentConfigModal.tsx`):
    - Lazy-mounted `<pre>` step payloads in `StepRow` and the step list in `AgentActivityFeed` (collapsed steps & feeds mount zero `<pre>` / row DOM nodes), windowed long runs to the latest 20 steps with an expandable `展开更早 N 步` toggle and `max-h-[420px] overflow-y-auto` scroll box, memoized `StepRow` / `AgentActivityFeed` and fixed fresh-array `useEffect` churn.
    - Coalesced streaming SSE `message.updated` bursts in `App.tsx` (`64ms` batch window via `upsertMessagesBatchLocal`, terminal updates still flush immediately) and stopped `store.ts` from cloning `conversations` / `runningChatIds` when unchanged.
    - Wrapped `UserMessageBlock` and `AssistantMessageBlock` in `React.memo` with pre-indexed `delegationsByMsgId` / `approvalsByMsgId` maps and stable `useCallback` handlers so historical messages never re-render while the active turn streams.
    - Stabilized `turnItems` array reference by user-message signature so `ChatTurnNavigator` stops re-attaching scroll listeners and forcing `getBoundingClientRect()` reflows on every streaming tick; coalesced streaming auto-scroll into `requestAnimationFrame` while keeping initial chat-switch snap synchronous (`0px` shift preserved).
    - Added top-level `loadError` banner with retry button in `AgentConfigModal`.
- **Verification**:
  - Full `npm run build` (`shared` + `server` + `web`) passed cleanly on the Hub server; confirmed `RUNNING_CHATS: []` and safely restarted Hub via `./start.sh` (`/api/health` returned `ok: true`).
  - Live HTTP verification passed **9/9** `GET /api/nodes/:id/agent-config` (`200 OK` across all 4 nodes: low-mem edge Linux, Hub Linux, gpu-queue Linux, native Windows 11) and **6/6** `POST /api/nodes/:id/agent-config/fetch-models` (`200 OK`: 82 / 11 / 23 / 11 / 7 / 82 models).
- **Notes / Next**:
  - `v0.6.19`–`v0.6.22` changes are live on Hub and ready to commit & push to `origin/main` upon user confirmation.

### 2026-12-22 | Antigravity (`Gemini Helium`) | Unified Chat Delegation Card & Agent-to-Agent Mesh Conversation Stream (v0.6.23)
- **Changes**:
  - **Single Unified Delegation Card in Main Chat** (`packages/web/src/pages/ChatPage.tsx`): Replaced per-delegation stacked `InlineDelegationCard` lists inside `AssistantMessageBlock` with a single compact `DelegationSummaryCard` per assistant turn showing aggregated status (`跨设备协同中 · X/N 轮` or `跨设备协同 · N 轮对话`), deduplicated participating peers with official `AgentIcon` badges, elapsed span, and a click-anywhere entry straight into the right-hand `协同脉络` drawer.
  - **Agent-to-Agent Conversation Stream in `MeshDrawer`** (`packages/web/src/components/MeshDrawer.tsx`): Rebuilt the right drawer (`460px`) as a chronological Agent-to-Agent chat stream: each delegation renders as an initiator right-aligned message bubble (`AgentIcon` + `发起节点 → @目标节点/agent` + collapsible long prompt) paired with a responder left-aligned reply bubble (`AgentIcon` + live elapsed timer + collapsible lazy-mounted remote step trace + full `MarkdownView` streaming/final reply + inline Stop & Copy controls). Made the node topology graph an optional collapsible header toggle (`拓扑`, zero blur/dots) and added a participant filter bar when 3+ devices collaborate.
- **Verification**:
  - Frontend hot-build `npm run build -w packages/web` (`tsc && vite build`, 7.00s) passed cleanly on the Hub server with zero Hub restart needed.
- **Notes / Next**:
  - `v0.6.19`–`v0.6.23` changes are live on Hub and ready to commit & push to `origin/main` upon user confirmation.

### 2026-12-22 | Antigravity (`Gemini Helium`) | Per-Conversation Peer Agent Session Reuse (v0.6.24)
- **Changes**:
  - **SQLite Peer Session Persistence** (`packages/server/src/db/schema.sql`, `packages/server/src/db/store.ts`): Added `delegation_sessions(conversation_id, node_id, agent, remote_session_id, model, cwd, updated_at)` (`ON DELETE CASCADE`) with CRUD helpers; automatically cleared on conversation rollback (`rollbackToMessage`) and `/clear` (`clearSession`).
  - **Automatic Remote Session Reuse in MCP `dispatch_to_agent`** (`packages/server/src/mcp/server.ts`, `packages/server/src/chat/agent-runner.ts`): Repeated delegations targeting the same `(conversation_id, target_node_id, target_agent)` within one conversation now automatically pass & persist `remoteSessionId` (across `agy`, `claude`, `codex`, `penguin`) so peer agents retain full multi-turn context instead of spawning isolated CLI sessions every time. Added per-key in-memory lock (`withDelegationSessionLock`) to serialize concurrent same-target dispatches, stale-session auto-fallback retry, Penguin `model`/`cwd` compatibility guard, and an explicit optional `new_session: true` parameter (only used when the user explicitly requests a fresh peer session).
  - **1-Click Peer Session Reset** (`packages/server/src/routes/api.ts`, `packages/web/src/api.ts`, `packages/web/src/components/MeshDrawer.tsx`): Added `POST /api/chats/:id/delegations/reset-sessions` and a compact `新会话` reset button in the `协同脉络` header so users can start a fresh peer context anytime without clearing the main chat.
- **Verification**:
  - Full `npm run build` (`shared` + `server` + `web`) passed cleanly on the Hub server; safely restarted Hub with `RUNNING_CHATS: []`.
  - Verified `/api/health` (`ok: true`), `delegation_sessions` table created cleanly with all existing `conversations`/`chat_messages`/`delegations` intact, and `POST /api/chats/:id/delegations/reset-sessions` returning `200 OK`.
- **Notes / Next**:
  - `v0.6.19`–`v0.6.24` are live on Hub and ready to commit & push to `origin/main` upon user confirmation.

### 2026-12-22 | Antigravity (`Gemini Helium`) | Centered Collaboration Modal, Fixed Agent Sides & SSH Command Separation (v0.6.25)
- **Changes**:
  - **Centered Modal Dialog** (`packages/web/src/components/MeshDrawer.tsx`): Converted `协同脉络` from a narrow right sidebar (`460px`) to a spacious centered modal (`max-w-4xl`, `h-[min(86vh,780px)]`, `.ovis-modal-backdrop` + `.ovis-modal-surface`, `Escape` dismissible) so Agent-to-Agent dialogues and Markdown replies have full room to breathe.
  - **Fixed Left/Right Speaker Sides**: Anchored the RIGHT side strictly to the active conversation's primary Agent (`${activeConv.nodeId}:${activeConv.agent}`, labeled `主控`) and the LEFT side strictly to delegated peer Agents, preventing agents from flipping left/right when peer agents report back or delegate in reverse.
  - **Separated `Agent 对话` vs `跨机命令` Tabs** (`packages/web/src/components/MeshDrawer.tsx`, `packages/web/src/pages/ChatPage.tsx`): Identified that `remote_ssh_exec` records (`[SSH] ...`) were previously mixed into the same Agent dialogue stream; split the modal into two clean tabs — `Agent 对话` (pure `dispatch_to_agent` exchanges) and `跨机命令` (compact collapsible `SshCommandRow` list with lazy-mounted `<pre>` output and command copy). Updated `DelegationSummaryCard` in `ChatPage.tsx` to display distinct counts (`N 轮对话 · M 条命令`) and removed unused sidebar-toggle icons from the header button.
- **Verification**:
  - Frontend hot-build `npm run build -w packages/web` (`tsc && vite build`, 6.70s) passed cleanly on the Hub server with zero backend restart (active live delegation remained uninterrupted).
- **Notes / Next**:
  - `v0.6.19`–`v0.6.25` are live on Hub and ready to commit & push to `origin/main` upon user confirmation.

### 2026-12-22 | Antigravity (`Gemini Helium`) | Direct Peer Agent Follow-Up Inside Collaboration Modal (v0.6.26)
- **Changes**:
  - **Shared Peer Delegation Runner** (`packages/server/src/chat/delegation-runner.ts`, `packages/server/src/mcp/server.ts`, `packages/server/src/db/store.ts`): Extracted `startPeerDelegation()` + `withDelegationSessionLock` + `store.listDelegationsByConversation()` so MCP `dispatch_to_agent` and direct user follow-ups share the exact same per-`(conversation, node, agent)` session reuse, serialized per-target lock, SSE streaming, stale-session auto-fallback, and concise `<prior_collaboration_history>` seeding for legacy pre-v0.6.24 chats.
  - **Direct Follow-Up API** (`packages/server/src/routes/api.ts`, `packages/web/src/api.ts`): Added `POST /api/chats/:id/delegations/message` which anchors the follow-up (`fromNodeId: '__user__'`) to the active conversation, inherits the peer's last working directory, returns the new `running` `DelegationRecord` immediately, and streams steps/output over SSE `delegation.updated`.
  - **In-Modal Follow-Up Composer & User Bubble** (`packages/web/src/components/MeshDrawer.tsx`): Added a bottom composer bar inside the `Agent 对话` tab with clickable peer target pills (`AgentIcon` + node/agent, auto-selecting the most recent peer or active filter), `Enter`-to-send auto-growing textarea, live running-queue notice, and right-aligned `你 · 追加` user bubbles (cleanly excluded from topology graph edges).
- **Verification**:
  - Full `npm run build` (`shared` + `server` + `web`) passed cleanly on the Hub server; safely restarted Hub with zero active chats/delegations.
  - Verified `/api/health` (`ok: true`) and live route validation (`400` on empty prompt, `404` on unknown node).
- **Notes / Next**:
  - `v0.6.19`–`v0.6.26` are live on Hub and ready to commit & push to `origin/main` upon user confirmation.

### 2026-12-22 | Antigravity (`Gemini Helium`) | Eliminate Refresh Welcome-Screen Flash & Persist Active Chat (v0.6.27)
- **Changes**:
  - **Active Chat Persistence & Parallel Prefetch** (`packages/web/src/store.ts`): Persisted `activeChatId` in `localStorage` (`ovis_active_chat_id`), prefetched its messages in parallel inside `refreshAll()`, and committed `bootstrapped: true` together with `conversations` + `messagesByChat[activeId]` in one atomic state update so F5 refresh stays on the exact conversation with half the startup round-trips.
  - **Zero Welcome-Screen Flash** (`packages/web/src/pages/ChatPage.tsx`): Guarded the Ovis new-chat welcome screen behind `bootstrapped && hasLoadedChatMessages` so initial page reload and uncached conversation switches never flash the empty welcome screen before messages arrive.
- **Verification**:
  - Frontend hot-build `npm run build -w packages/web` passed cleanly on the Hub server with zero backend restart.

### 2026-12-22 | Antigravity (`Gemini Helium`) | Central Hub Skill Library & Per-Project AGENTS.md Manager (v0.6.28)
- **Changes**:
  - **Shared Contracts & SQLite Schema** (`packages/shared/src/index.ts`, `packages/server/src/db/schema.sql`, `packages/server/src/db/store.ts`): Added `HubSkillSummary`, `HubSkillRecord`, `RemoteDiscoveredSkill`, `ProjectConfigData`, plus SQLite tables `skill_settings` (`default_enabled`, `source`, `source_ref`) and `project_configs` (per-`(node_id, cwd)` `enabled_skills_json` / `disabled_skills_json`).
  - **Central Skill Library & SFTP Sync Engine** (`packages/server/src/skills/hub-skills.ts`): Stored full multi-file skills on Hub disk (`${dataDir}/skills/<slug>/SKILL.md` + scripts/references); implemented manual CRUD, GitHub HTTPS repo/subpath import (`git clone --depth 1` via `execFile`), online node skill discovery & recursive SFTP pull (POSIX zero-`python3` + Windows PowerShell), hash-cached incremental SFTP sync to `~/.agents/skills/<slug>/`, and zero-`python3` SFTP `AGENTS.md` / `AGENT.md` / `CLAUDE.md` read & write.
  - **REST APIs & Automatic Runtime Injection** (`packages/server/src/routes/api.ts`, `packages/server/src/chat/agent-runner.ts`): Registered `/api/skills*`, `/api/nodes/:id/skills/discover`, `/api/projects/config`, `/api/projects/agents-md`, and `/api/projects/skills`; automatically syncs enabled central skills to the target node before each run and injects `# Enabled Central Skills` into `buildSystemPrompt`, while merging enabled central skills into the `/` slash command menu.
  - **Skill Library Page & Per-Conversation Project Config Modal** (`packages/web/src/pages/SkillsPage.tsx`, `packages/web/src/components/ProjectConfigModal.tsx`, `packages/web/src/App.tsx`, `packages/web/src/pages/ChatPage.tsx`, `packages/web/src/api.ts`, `packages/web/src/store.ts`): Added 3rd sidebar nav `Skill 库` (create/edit `SKILL.md`, GitHub import, pull from device, global default toggle, push to all online nodes, inline delete) and ChatPage top-bar `项目规则` modal (`AGENTS.md` editor with template fill & optional `CLAUDE.md` sync + per-project Skill enable/disable switches and immediate device sync).
- **Verification**:
  - Full `npm run build` (`shared` + `server` + `web`) passed cleanly on the Hub server.
  - Verified compiled `hub-skills.js` directly against all 4 live nodes (CRUD smoke test, SFTP `readProjectConfig`, and zero-`python3` `scanRemoteNodeSkills`).
- **Notes / Next**:
  - Two live user peer-delegations were actively running during build; Hub backend restart (`./start.sh`) is safely deferred until those runs finish so active work is not interrupted.

### 2026-12-22 | Antigravity (`Gemini Helium`) | Fix Collaboration Modal Follow-Up UX, Live Steps & Delegation Buffer (v0.6.29)
- **Changes**:
  - **Live Steps, Scroll Pinning & Tab Stability** (`packages/web/src/components/MeshDrawer.tsx`): Auto-expanded live execution steps while a peer delegation is `running` (windowed to latest 12 steps, auto-collapsing on completion) so users immediately see real-time progress after sending a follow-up; fixed `handleSendFollowUp` setting `selectedDelegationId` which blocked `stickBottomRef` auto-scrolling; restricted tab auto-selection to modal open / chat switch so SSE updates no longer kick users out of `跨机命令`; stopped raw `[SSH]`-only targets from polluting `peerTargets` when real Agent peers exist; added Chinese IME composition guard on `Enter`.
  - **Raised Delegation Retention Limit** (`packages/web/src/api.ts`, `packages/web/src/store.ts`): Raised `GET /api/delegations?limit=200` and client `upsertDelegationLocal` cap `60 -> 300` so heavy SSH command runs never evict Agent dialogues from the modal.
- **Verification**:
  - Frontend hot-build `npm run build -w packages/web` passed cleanly on Hub with zero backend restart.

### 2026-12-22 | Antigravity (`Gemini Helium`) | Auto-Handoff & 1-Click Handoff from Peer Agents to Primary Agent (v0.6.30)
- **Changes**:
  - **Buffered Auto-Handoff & Manual Handoff APIs** (`packages/server/src/routes/api.ts`, `packages/web/src/api.ts`): Extended `POST /api/chats/:id/delegations/message` with `notifyPrimary` (default `true`) and added `POST /api/chats/:id/delegations/:delId/handoff`. When a user's follow-up to a peer Agent finishes cleanly, `schedulePrimaryHandoff()` waits until any in-flight primary streaming message or concurrent peer delegation in the same conversation completes (avoiding premature abort), consolidates multiple completed peer results if needed, and feeds the exact peer output straight into the Primary Agent in the main chat to inspect/verify/continue.
  - **UI Controls in Collaboration Modal** (`packages/web/src/components/MeshDrawer.tsx`): Added a default-ON `完成后回传主控` toggle pill in the modal composer bar and a 1-click `回传主控` button on every completed peer Agent reply bubble.
- **Verification**:
  - Full `npm run build` (`shared` + `server` + `web`) passed cleanly on Hub; confirmed zero active chats/delegations and safely restarted Hub via `./start.sh`, activating `v0.6.28`–`v0.6.30` live.
  - Verified live HTTP `/api/health`, `/api/skills`, `/api/projects/config`, and `/api/chats/:id/delegations/:delId/handoff`.

### 2026-12-22 | Antigravity (`Gemini Helium`) | Universal Central `/skill` Invocation, Unified `配置` Nav & Codex Error/Windows Sync Fixes (v0.6.31–v0.6.32)
- **Changes**:
  - **Universal Central `/skill` Invocation** (`packages/server/src/skills/hub-skills.ts`, `routes/api.ts`, `chat/agent-runner.ts`, `ssh/remote-commands.ts`, `packages/web/src/components/SlashCommandMenu.tsx`, `pages/ChatPage.tsx`, `pages/SkillsPage.tsx`, `store.ts`): Exposed all Central Hub Skills in `/` across every server (labeled `中央 Skill`), enabled inline multi-skill autocomplete (e.g. `/oil-ui /oil-ux`), added `extractInvokedCentralSkillIds()` to auto-sync invoked skills on demand to any target server (Linux, `[gpu-queue]`, Windows 11) and inject exact remote `SKILL.md` directives into both main chat and delegated peer runs.
  - **Unified `配置` Navigation** (`packages/web/src/App.tsx`, `pages/FleetPage.tsx`, `pages/SkillsPage.tsx`, `store.ts`): Removed the 3rd sidebar tab and renamed `设备管理` to `配置`, hosting clean `设备管理` and `Skill 库` sub-tabs inside `配置` (with `openSkillLibrary()` routing directly to `配置 -> Skill 库`).
  - **Windows Broken-Junction Fallback & Codex Error Event Fix** (`packages/server/src/skills/hub-skills.ts`, `chat/agent-runner.ts`): Added automatic `~/.ovis/skills` fallback when `~/.agents/skills` on a remote host is a dangling symlink/NTFS junction; handled Codex CLI JSONL `item.type === "error"` as `kind: 'info'` (with actual warning text instead of fake `调用工具: error`, preventing false tool-run detection on stalled retry) and added top-level `error`/`turn.failed` parsing.
- **Verification**:
  - Full `npm run build` passed on Hub; safely restarted Hub when idle.
  - Verified `/api/nodes/:id/commands` returns `/oil-ui` & `/oil-ux` on every node, and `POST /api/skills/{oil-ui,oil-ux}/sync` succeeded **4/4** across all 4 live nodes (including Windows 11).

### 2026-12-22 | Antigravity (`Gemini Helium`) | Zero-Python3 SFTP Remote History & SSH Channel Auto-Recovery (v0.6.33)
- **Changes**:
  - **SSH Pool Channel-Open Auto-Recovery** (`packages/server/src/ssh/node-pool.ts`): Added `isRecoverableChannelOrSocketError()` covering `(SSH) Channel open failure: open failed` (`MaxSessions` exhaustion); `drainQueue()` and `openSftp()` now evict poisoned clients and automatically reconnect & retry once, and exec timeouts send `SIGTERM` before closing so remote processes do not leak `sshd` channels.
  - **Zero-`python3` SFTP Remote History** (`packages/server/src/ssh/remote-history.ts`): Migrated all 6 remaining `runPosixPython` call sites (`agy`, `codex`, `claude` list & read) to pure POSIX `find` + pooled SFTP `sftpReadSlice` parsed in Hub's Node.js process, permanently eliminating `[gpu-queue]` GPU-wait hangs on GPU nodes; also extended `cleanUserPromptText` to strip `# Ovis Multi-Device Collaboration Context`, `<compacted_context_summary>`, and central skill directive wrappers from imported session titles.
- **Verification**:
  - `npm run build -w packages/server` passed cleanly on Hub; safely restarted Hub when idle.
  - Live `GET /api/nodes/:id/history` and session read verified cleanly on the `[gpu-queue]` GPU server (`codex`, `claude`, `penguin`) in sub-second latency.

### 2026-12-22 | Antigravity (`Gemini Helium`) | SFTP-First POSIX `agy` & Pipelined Concurrent SFTP History Listing (v0.6.34)
- **Changes**:
  - **SFTP-First POSIX `agy` + 16-Way Pipelined SFTP Reads** (`packages/server/src/ssh/remote-history.ts`): Flipped POSIX `agy` session listing to scan `~/.gemini/antigravity-cli/brain/*/.system_generated/logs/transcript.jsonl` via SFTP first (falling back to `agy conversations list` with `8s` timeout only when no transcripts exist), handled truncated `<USER_REQUEST>` head slices cleanly in `cleanUserPromptText`, and added `mapConcurrent(..., 16)` across POSIX `agy`, `codex`, and `claude` session list scans to eliminate sequential SFTP RTT stalls over WAN links.
- **Verification**:
  - `npm run build -w packages/server` passed cleanly on Hub; safely restarted Hub when idle (`streaming=0, running=0`).
  - Live latency verified across nodes: edge `agy` dropped from `23.1s` to `6.8s` (30/30 sessions over WAN), GPU server `claude` `791ms` / `codex` `1094ms`, Hub `codex` `581ms`.

### 2026-12-23 | Antigravity (`Gemini Helium`) | Minimalist UI & Typography Polish, Metadata De-clutter & Drag-to-Workspace (v0.6.35)
- **Changes**:
  - **Refined Dual-Theme Visuals & CJK/Latin Typography** (`packages/web/src/index.css`, `packages/web/src/pages/ChatPage.tsx`): Upgraded `--ovis-font-sans` with crisp CJK sans-serif priority (`Inter`, `PingFang SC`, `Hiragino Sans GB`, `Noto Sans SC`, `MiSans`, `HarmonyOS Sans SC`, `Microsoft YaHei UI`), improved `.prose-chat` reading rhythm (`14.5px`, `1.78` line-height), shifted Studio Paper Light to a pure `#ffffff` canvas with an airy `#f5f6f8` sidebar, clean `#e8ecf4` active conversation pill, and rounded composer send button while keeping Obsidian Dark harmonious.
  - **Removed Cluttered Timestamps & Raw Server IDs** (`packages/web/src/App.tsx`, `packages/web/src/pages/ChatPage.tsx`, `packages/web/src/pages/FleetPage.tsx`, `packages/web/src/components/AgentPickerPopover.tsx`, `packages/web/src/components/FolderPickerPopover.tsx`, `packages/web/src/components/MentionCascadeMenu.tsx`, `packages/web/src/components/MeshDrawer.tsx`): Stripped sidebar & message timestamps, removed raw server IDs (`@node.id`, workspace raw node IDs, redundant `node · agent` lines), switched assistant headers and sidebar rows to clean official `AgentIcon` badges, and replaced misplaced `font-mono-code` on non-code UI controls with clean sans typography.
  - **Drag-and-Drop & Quick Menu Workspace Assignment** (`packages/web/src/App.tsx`): Made every sidebar conversation draggable onto any Workspace (with live drop-target highlight and auto-expand) or back to the ungrouped `对话` section to detach, and added a hover `移入工作区` button + right-click context menu with a viewport-clamped floating workspace picker backed by `PATCH /api/chats/:id`.
- **Verification**:
  - Frontend hot-build `npm run build -w packages/web` on Hub (zero backend restart) + headless Chromium Playwright verification across Light & Dark themes and drag/move workspace flows.

### 2026-12-23 | Antigravity (`Gemini Helium`) | Saved Multi-Agent Config Profiles, Claude `1M` Switch & Fixed Slot Resolution (v0.6.36)
- **Changes**:
  - **Central Saved Agent Config Profiles & Favorite Models** (`packages/shared/src/index.ts`, `packages/server/src/db/schema.sql`, `packages/server/src/db/store.ts`, `packages/server/src/routes/api.ts`): Added `agent_profiles` and `favorite_models` SQLite tables and REST endpoints (`/api/agent-profiles`, `/api/agent-profiles/:id/apply`, `/api/nodes/:id/agent-config/snapshot-profile`, `/api/agent-favorites`), keeping API keys securely on the Hub server (masked previews only to the browser) with server-side key reuse across nodes.
  - **Fixed Inverted Claude Code Slot Reading, `1M` Toggle, URL Normalization & `.bak` Backups** (`packages/server/src/ssh/agent-config.ts`): Resolved Claude `settings.json` slot aliases (`"sonnet"` / `"opus"` / `"haiku"`) to the actual effective model in `ANTHROPIC_DEFAULT_*_MODEL[_NAME]` and extracted `[1m]`/`[1M]` into an explicit `oneM` boolean; auto-normalized Base URLs (strip `/v1` for Claude, append `/v1` for Codex), added `.bak` (`0600`) backups before every SFTP write, synced `ANTHROPIC_DEFAULT_SONNET_MODEL[_NAME]` on Claude save, preserved Codex model when left blank, and enforced `auth_mode: "apikey"` on Codex `auth.json` writes.
  - **Redesigned `AgentConfigModal`** (`packages/web/src/components/AgentConfigModal.tsx`, `packages/web/src/api.ts`): Added custom dropdowns (zero native `<select>`) for saved preset switching and extensible target Agent selection (`Claude Code`, `Codex CLI`, `Penguin`, `Antigravity`, and future agents), Claude-only `1M` context switch (auto-splits `[1m]` suffix on input/pick), 1-click live config snapshot (`存为预设`), grouped favorite + upstream model chips with request-staleness guard, and collapsible advanced options.
  - **Bearer-First Model Fetch & Safe Modal Backdrop Close** (`packages/server/src/ssh/agent-config.ts`, `packages/server/src/routes/api.ts`, `packages/web/src/components/ui/primitives.tsx`, `MeshDrawer.tsx`, `ProjectConfigModal.tsx`, `RemoteHistoryModal.tsx`, `ChatPage.tsx`): Switched `/v1/models` fetches (POSIX & Windows) to send the standard token auth header only first and retry with `x-api-key` + `anthropic-version` strictly on `401/403` (eliminating obfuscated reversed model aliases on Anthropic-cloaking proxies); added `useBackdropClose()` across all modal backdrops so dragging mouse text selection out of a modal never accidentally dismisses it while genuine outside clicks still close it.
- **Verification**:
  - Full `npm run build` (`shared` + `server` + `web`) on Hub + safe idle restart (`streaming=0, running=0`) + live Linux & Windows `:8317` model-fetch test (clean `GPT-5.6 Terra`, `gpt-6.2-astra`, `group/aws`) + headless Chromium verification.

### 2026-12-23 | Antigravity (`Gemini Helium`) | Integrated Multi-Server Interactive Web Terminal (v0.7.0)
- **Changes**:
  - **Zero-Daemon SSH2 PTY + WebSocket Terminal Backend** (`packages/shared/src/index.ts`, `packages/server/src/ssh/node-pool.ts`, `packages/server/src/terminal/terminal-manager.ts`, `packages/server/src/routes/api.ts`, `packages/server/src/index.ts`): Added `openShell()` on dedicated SSH2 connections, persistent in-memory `TerminalManager` with 96 KiB scrollback replay, POSIX & Windows initial `cwd` entry, `/api/terminals` REST CRUD + reconnect, `/ws/terminals/:id` bidirectional WebSocket upgrade handler (`ws`), and graceful Hub shutdown cleanup.
  - **PenguinHarness-Inspired Resizable Multi-Tab Terminal Panel** (`packages/web/src/components/TerminalPanel.tsx`, `packages/web/src/pages/ChatPage.tsx`, `packages/web/src/api.ts`, `packages/web/src/index.css`): Built lazy-loaded `@xterm/xterm` + `@xterm/addon-fit` + `@xterm/addon-web-links` bottom split panel with drag-to-resize handle, maximize/restore, multi-tab sessions across any connected server, quick key bar (`Esc`, `Tab`, `Ctrl+C`, `Ctrl+D`, `Ctrl+L`, arrows, paste), dual-theme synced xterm palette (Obsidian Dark & Studio Paper Light), and top-bar `终端` toggle + `` Ctrl+` `` shortcut.
  - **Claude Slot Model Combobox & Persistent Agent Config Cache** (`packages/web/src/components/AgentConfigModal.tsx`, `packages/web/src/store.ts`): Upgraded Claude Code Sonnet/Opus/Haiku overrides to searchable upward comboboxes (`SlotModelCombobox`) with `[1m]` toggle and instant model fetch; added persistent `agentConfigCache` (`localStorage` + Zustand, masked previews only), `agentProfilesCache`, and `agentFetchedModelsCache` for 0ms instant modal opens.
  - **Dependency Hygiene** (`packages/web/package.json`): Removed unused `three` and `@types/three` packages.
- **Verification**:
  - Full `npm run build` (`shared` + `server` + `web`) on Hub + safe idle restart (`streaming=0, running=0`) + live SSH PTY creation, WebSocket I/O, and headless Chromium visual verification.

### 2026-12-24 | Antigravity (`Gemini Helium`) | Stability Hardening, Bundle & Route Modularization, Search/Pin, Reasoning Effort & Terminal CWD Sync (v0.7.1)
- **Changes**:
  - **SSH Pool & Resource Lifecycle Hygiene** (`packages/server/src/ssh/node-pool.ts`, `terminal/terminal-manager.ts`, `index.ts`, `routes/api.ts`): Added 60s idle connection reaper for surplus `streamClients` (retaining 1 warm slot, closing idle > 90s) and single-attempt recoverable channel/socket retry in `execStream()`; added periodic Web Terminal GC (reaping detached exited/error sessions after 30m and detached running sessions after 12h) + `closeForNode()` on node deletion; added orphan upload cleanup on `/rollback`, `/edit-rerun`, `/regenerate` plus boot & 6h periodic GC for unreferenced uploads > 24h old.
  - **Backend Modularization & Unified Model Discovery** (`packages/server/src/routes/profiles-routes.ts`, `skills-routes.ts`, `terminals-routes.ts`, `api.ts`): Extracted Agent config/profiles, Skills/project config, and Terminal endpoints into dedicated route modules (`api.ts` reduced by >520 lines) and unified `GET /api/nodes/:id/models` (`claude`/`codex`, POSIX & Windows) onto `agent-config.ts`'s `readRemoteAgentConfig` + `fetchRemoteAgentConfigModels`.
  - **Frontend Bundle & `ChatPage` Modularization** (`packages/web/src/components/MarkdownView.tsx`, `ChatMessageBlocks.tsx`, `lib/preview-doc.ts`, `ArtifactPreviewModal.tsx`, `pages/ChatPage.tsx`): Switched `rehype-highlight` from all ~190 highlight.js grammars to `lowlight`'s `common` 37-language subset, lazy-loaded `ProjectConfigModal` and `ArtifactPreviewModal`, and extracted message blocks & formatting helpers into `ChatMessageBlocks.tsx`.
  - **Sidebar Search & Pin, Per-Chat Reasoning Effort & Terminal CWD Sync** (`packages/shared/src/index.ts`, `packages/server/src/db/schema.sql`, `db/store.ts`, `chat/agent-runner.ts`, `routes/api.ts`, `routes/terminals-routes.ts`, `packages/web/src/App.tsx`, `components/ReasoningEffortPopover.tsx`, `components/TerminalPanel.tsx`, `pages/ChatPage.tsx`, `store.ts`, `api.ts`): Added SQLite `conversations.pinned` & `reasoning_effort` columns with idempotent migrations; added live sidebar search (`搜索对话...`), collapsible `已置顶` section, and hover/right-click pin toggle; added custom top-bar `思考` reasoning effort popover forwarding `--effort <level>` (Claude) and `-c model_reasoning_effort="<level>"` (Codex) on POSIX & Windows; added `POST /api/terminals/:id/cd` and 1-click `同步目录` in `TerminalPanel`.
  - **Agent Config Cache Sync Fix** (`packages/web/src/components/AgentConfigModal.tsx`): Synced `agentConfigCache` & `agentProfilesCache` immediately on Save & Apply, added silent background stale-while-revalidate with dirty-form guard, and stabilized matched-preset auto-selection.

### 2026-12-24 | Codex (GPT-6) | Development container baseline check
- Updated only `PROJECT_STATUS.md`. Confirmed `main` at `86eb78a` with 20 modified and 6 untracked files, all unstaged.
- Installed dependencies without generating a lockfile. `npm run build` passed for shared, server and web. No runtime tests or deployment.
- The next development task is pending clarification.

### 2026-12-24 | Codex (GPT-6) | Per-conversation project directory and stable rule editing
- `packages/server/src/{db/store.ts,routes/api.ts,skills/hub-skills.ts}` and `packages/web/src/store.ts` now keep workspace paths on the correct device. Same-device sidebar moves update the working directory. Legacy chats at `~` use their matching workspace, while explicit directories take precedence on read.
- `packages/web/src/{pages/ChatPage.tsx,components/FolderPickerPopover.tsx,components/ProjectConfigModal.tsx}` show the actual rule file and let users change the conversation directory. Device probes no longer reload the editor. Tab-scoped drafts follow the chat, device and file, with guarded refresh and save responses.
- `npm run build` passed. All 4 tests in `packages/server/test/project-rules.test.mjs` passed. Chromium with Fastify, in-memory SQLite and simulated SFTP verified 12 node updates with one config read, stable focus/selection/scroll, isolated drafts, delayed requests, retry and both mobile themes.
- No live SSH or deployment. Unbound chats still need an explicit directory selection. Host-side sync and backend restart are pending for rollout.

### 2026-12-24 | Codex (GPT-6) | Development container GitHub access
- Updated only `PROJECT_STATUS.md` for this task. Installed GitHub CLI in the container user account and configured Git identity, a GitHub-only HTTPS credential helper, clone aliases and two optional public mirrors. Push URLs stay on GitHub.
- Verified authorization, push preflight, credential isolation, shallow clones on both mirrors, partial and sparse clones, and Raw, ZIP and release checksums against official sources. `npm run build`, all 4 project rule tests and `git diff --cached --check` passed.
- HTTPS works with repository access. Organization access is outside the current grant. No SSH key generation, LFS installation or live deployment.

### 2026-12-24 | Codex (GPT-6) | Frontend and backend review of `7141eb4`
- Updated only `PROJECT_STATUS.md`. No application changes or deployment. Full build, all 4 existing tests and whitespace checks passed.
- Chromium, Fastify, in-memory SQLite and simulated remote streams reproduced destructive history resync, premature queue dispatch after refresh, delayed handoff after stop, draft overwrite on failed sends and stale chat responses. A 400-message fixture rendered 16,376 elements in the chat area.
- Prioritize history preservation and run cancellation, then address concurrent rule saves, node concurrency, SSH and terminal cleanup, and history pagination. These findings remain open.

### 2026-12-25 | Codex (GPT-6) | fix(chat): preserve history, drafts and running turns across sync, retries and reconnects
- Updated server DB schema/store, API and skill routes, remote history, agent runner, hub skills, shared project config, web app/store/API, chat page and history/rules dialogs. Added chat lifecycle and rule tests.
- Existing history now syncs by verified overlap with a detached-copy option. Queue sends are deduplicated. Explicit stops invalidate delayed handoffs. Rule conflicts retain drafts and writes use temporary files.
- Full build and 10 tests passed. Chromium with simulated SSH/SFTP verified queue recovery, failed sends, reconnect, load retry, conflicting edits, focus, selection, scrolling and both mobile themes. Live devices and deployment were untouched. Resource limits and long-chat performance follow.

### 2026-12-25 | Codex (GPT-6) | harden node capacity, SSH stream reuse and terminal lifecycle
- **Changes**:
  - Added per-node headless Agent capacity scheduling shared by primary runs and peer delegations, with cancellable queue entries and nested delegation saturation protection.
  - Reused in-flight SSH stream connection setup, guarded stale generations during reconnect and node removal, drained poisoned stream slots without disrupting active channels, and made terminal reconnect/CWD synchronization generation-safe.
  - Invalidated running delegations when a source or target node is deleted, rejected invalid project directories instead of silently falling back to home, limited model refresh to explicit `refresh=1`, and kept health probes on one-line POSIX commands.
- **Verification**:
  - `npm run build` passed for shared, server and web. `node --test packages/server/test/*.test.mjs` passed 10/10. `git diff --check` passed.
- **Notes / Next**:
  - No live devices or deployment touched. Long-chat message pagination and render virtualization remain open.

### 2026-12-25 | Codex (GPT-6) | paginate long chat history and batch upload reference scans
- **Changes**:
  - Added stable SQLite cursor paging for chat messages with bounded REST responses. The web client now loads the latest 120 messages first and can load older pages while preserving the scroll anchor.
  - Added a batched attachment-reference scan so rollback/edit/delete cleanup checks upload references with one database pass instead of one query per file.
  - Added a 255-message cursor regression test covering page boundaries and same-timestamp ordering.
- **Verification**:
  - `npm run build` passed for shared, server and web. `node --test packages/server/test/*.test.mjs` passed 12/12. `git diff --check` passed.
- **Notes / Next**:
  - The initial view is bounded to the newest page. Full virtualization remains a future enhancement for users who load many older pages.

### 2026-12-25 | Codex (GPT-6) | Restore the missing session handoff
- Added `HANDOFF.md` and updated `PROJECT_STATUS.md`. Mapped the 12 review findings to application changes through `6f6b302` and recorded the remaining checks. Preserved the local `AGENTS.md` edits.
- Confirmed the application commit on GitHub. Re-ran `node --test packages/server/test/*.test.mjs` with 12/12 passing and verified Git whitespace checks. No rebuild, browser run, or deployment for this documentation update.
- Resume with browser checks for pagination, then review periodic upload cleanup and finish the outstanding regression checks.

### 2026-12-25 | Codex (GPT-6) | Long chat pagination and browser verification
- Updated `packages/web/src/store.ts` and `packages/web/src/pages/ChatPage.tsx` to preserve SQLite tie order, reject stale pages after rollback or reconnect and restore the visible anchor before paint. Kept up to six inactive histories with 120 messages each. Drafts and running state remain independent.
- Added `packages/web/test/chat-pages.test.mjs`. Isolated full build and combined Node tests passed 17/17. Repeated the five web tests with local work in progress present. Git whitespace checks passed.
- Chromium with 400 equal timestamps, both themes, four ordered pages. First view had 4,978 main DOM elements and 268–296 ms longest tasks across six switches. Switch drift was 0px and prepend drift was 0.25px. Verified loaded turn navigation and branch/rollback API results with in-memory SQLite.
- Full virtualization and navigation to unloaded turns remain open. Next review periodic upload cleanup. GitHub TLS interrupted remote inspection. No deployment.

### 2026-12-25 | Codex (GPT-6) | Batch upload cleanup and reduce streaming overhead
- Updated `packages/server/src/{index.ts,upload-cleanup.ts,db/schema.sql,db/store.ts,routes/api.ts}`. Startup and periodic cleanup yield every 128 entries and check current references before deletion. SQLite leases protect draft and queue attachments for 30 days from renewal. Sends reject missing uploads. Message patches skip the initial database read.
- Updated `packages/shared/src/{index.ts,message-stream.ts}` and `packages/web/src/{App.tsx,api.ts}`. The web app renews leases on startup, reconnect, attachment changes and every six hours. Opt-in SSE appends include periodic snapshots and complete terminal frames. Legacy consumers keep full events.
- Added `packages/server/test/upload-stream.test.mjs`. Isolated full build and combined Node tests passed 21/21. Chromium verified renewals, streaming, queues, drafts, reconnect and retry. A non-reading TCP fixture disconnected at 2,099,200 queued bytes. Git whitespace checks passed.
- In-memory benchmark with 256 updates growing by 1 KiB and five 800-character step previews. One client's uncompressed SSE fell from 34,831,611 to 1,562,957 bytes. Four runs of SQLite updates took 133–154 ms before and 101–108 ms after. Checking 500 unreferenced URLs against 2,000 empty messages plus four synthetic replies took 89.5 ms individually and 1.6 ms in batches, excluding filesystem work.
- The database still records full streamed content. Draft files can expire after 30 days without renewal and discarded uploads can remain until lease expiry. No deployment. Follow up with SSH and terminal regression checks.

### 2026-12-25 | Codex (GPT-6) | GitHub push connectivity in the development container
- Set a repository-local Git HTTPS resolution override for github.com in `.git/config`. Only this log is tracked. Docker DNS, other hosts, credentials, TLS verification and application files stayed unchanged.
- The default route worked during diagnosis. One alternate DNS answer timed out four times. Three addresses in GitHub's published Git ranges each passed three remote ref checks and a push dry run. A simulated TCP refusal reached the next address with successful TLS verification.
- The cause of the previous timeout is unconfirmed. Static addresses can change. To restore system resolution for this checkout, run `git config --local --unset-all http.https://github.com/.curloptResolve`. No build or deployment for this configuration change.
- The first push timed out. A fresh DNS answer and a per-command HTTP/1.1 retry delivered `8d1674b`, confirmed by GitHub's branch API. TCP and post-handshake timeouts can recur even after successful resolution.
- Added the local `git github-dns` alias and `.git/github-dns.mjs` to refresh the address list on demand using public Git ref checks. Verified live refresh and push preflight. In a temporary checkout, failed probes retained the previous list and `git github-dns --reset` restored system resolution twice.

### 2026-12-25 | Codex (GPT-6) | Verify integration of chat and runtime improvements
- Confirmed that local and GitHub main matched at `688e57f` and included `dbc104e` and `49df9f4`. Package sources matched the tested runtime commit. The committed whitespace check passed.
- Updated only `PROJECT_STATUS.md`. No duplicate merge, rebuild or deployment. Separate local deployment and worktree changes remain uncommitted.

### 2026-12-25 | Codex (GPT-6) | Integrate pending worktree and deployment changes
- Integrated the pending AGENTS.md rules, server configuration, snapshot export, deployment manager, SSH Git helpers and routes, shared contracts, web API, store, chat and fleet controls, deployment and worktree panels, and xterm Vite alias. Updated HANDOFF.md. Canonicalized deployment sources and moved in-place backups before builds.
- Isolated full build passed with a 515.32 kB terminal chunk warning. Rebuilt the server after the backup fix and passed 21/21 Node tests. Temporary fixtures verified worktree creation, diff, main worktree protection, removal, deployment status, SQLite snapshot and backup order through a symlink. No live deployment, restart, Windows or real SSH test.

### 2026-12-25 | Codex (GPT-6) | Push current worktree to GitHub
- **Changes**: No application files changed. Refreshed the repository-local GitHub DNS resolution with `git github-dns`.
- **Verification**: `git github-dns` succeeded, `git push` completed with `Everything up-to-date`, and local `main` remains aligned with `origin/main` at `e4a082f`.
- **Notes / Next**: No open items for this push operation. No build, test, deployment or service restart was performed.

### 2026-12-25 | Codex (GPT-6) | Frontend quick-copy conversation feature
- **Changes**: Added a visible `复制对话` action to `packages/web/src/pages/ChatPage.tsx`. It copies the currently loaded conversation as Markdown through the existing HTTP-safe clipboard helper. The existing `/export` command continues to download a Markdown file unchanged.
- **Verification**: `npm run build -w packages/web` passed. `git diff --check` passed. Vite retained the existing 515.32 kB terminal chunk warning.
- **Notes / Next**: The copy action includes messages currently loaded in the client. No backend, deployment or service restart was needed.

### 2026-12-25 | Codex (GPT-6) | Compact icon-only chat header
- **Changes**: Removed visible text labels beside the Worktree, project rules, terminal, copy and collaboration icons in `packages/web/src/pages/ChatPage.tsx`. Tightened header spacing, kept accessible labels and tooltips, and moved terminal and collaboration counts into compact badges.
- **Verification**: `npm run build -w packages/web` passed. `git diff --check` passed. The existing 515.32 kB terminal chunk warning remains.
- **Notes / Next**: Device and working-directory selectors retain their current context text because it identifies the active target. No backend or deployment changes were made.

### 2026-12-25 | Codex (GPT-6) | Fully iconized chat context selectors
- **Changes**: Compressed `AgentPickerPopover` to server and Agent icons and `FolderPickerPopover` to a folder icon. Current device, Agent and directory details remain available through native hover titles and accessible labels.
- **Verification**: `npm run build -w packages/web` passed. `git diff --check` passed. The existing 515.32 kB terminal chunk warning remains.
- **Notes / Next**: GitHub DNS refresh was unavailable during this follow-up. The previous compact-header commit is local and ready to push with the next successful network attempt.

### 2026-12-25 | Codex (GPT-6) | Refine composer and compact control labels
- **Changes**: Restored the prior sidebar, Fleet and Skill page labels from the over-aggressive pass. Kept the compact chat header. Removed redundant visible labels beside composer command, collaboration and attachment icons, compacted permission, stop and queue actions, and made compact model and reasoning controls icon-only. Connection and node-status actions now use icons with titles.
- **Verification**: `npm run build -w packages/web` passed after fixing one duplicate JSX label introduced during the pass. `git diff --check` passed. The existing 515.32 kB terminal chunk warning remains.
- **Notes / Next**: Popover option names and data-identifying content remain visible so selections stay understandable. No backend changes were made.

### 2026-12-25 | Codex (GPT-6) | Add terminal lifecycle regression coverage
- **Changes**: Added `packages/server/test/terminal-lifecycle.test.mjs` with a simulated SSH shell. It covers reconnecting while the first shell is still connecting, discarding the stale generation, waiting for `cd` acknowledgement, exit state updates and `closeForNode` cleanup.
- **Verification**: `npm run build -w packages/server` passed. The new terminal test passed. `node --test packages/server/test/*.test.mjs` passed 17/17. `git diff --check` passed.
- **Notes / Next**: This is isolated simulated SSH coverage. Real-device reconnect, Windows PTY behavior and 10-way cold-start timing remain untested.

### 2026-12-25 | Codex (GPT-6) | Add Codex-style Goal command
- **Changes**: Added the Ovis `/goal <目标>` command to `packages/server/src/ssh/remote-commands.ts`. `ChatPage` converts it to an explicit `Goal: ...` prompt before dispatch, rejects an empty goal, and leaves other slash commands unchanged.
- **Verification**: Full `npm run build` passed. Server tests passed 17/17. Web tests passed 5/5. `git diff --check` passed.
- **Notes / Next**: The goal text is sent to the selected Agent as part of the user prompt. No separate database field was added, so it remains part of the conversation history naturally.

### 2026-12-25 | Codex (GPT-6) | SSH channel cleanup, terminal exit and queued run cancellation
- Updated `packages/server/src/ssh/node-pool.ts` and `packages/server/src/terminal/terminal-manager.ts`. Disconnects before SSH readiness reject waiters. Late channels cannot send input or return stale SFTP handles. Synchronous open failures release capacity, and old control errors leave replacement clients alone. Process exit immediately cancels pending directory changes.
- Added `packages/server/test/ssh-pool.test.mjs` and expanded `terminal-lifecycle.test.mjs` and `chat-lifecycle.test.mjs`. Ten concurrent cold SFTP requests used two connections with five channels each. Covered cancellation of queued chat and peer runs, release after failure, other-node progress, explicit model refresh and the single-line POSIX probe.
- Hub Node 22.22.1 passed `npm run build` and 38/38 server and web tests. Git whitespace checks passed. Vite still warns about a chunk over 500 kB. SSH, POSIX and Windows shell responses were simulated. No live device sessions, deployment or restart. Follow up on cross-tab queues and long history navigation.

### 2026-12-25 | Codex (GPT-6) | Synchronize follow-up queues across browser tabs
- Updated `packages/web/src/{store.ts,App.tsx,pages/ChatPage.tsx}`, `HANDOFF.md` and `packages/web/test/chat-queues.test.mjs`. Queue edits and dispatch recheck storage, synchronize pauses and removals, and use Web Locks when available. The first streaming event marks the chat busy immediately. Queued and direct goals use the same formatting.
- Used the isolated Hub build and ran 41/41 tests. Chromium reproduced stale withdrawal, stop and append failures before the fix. All six scenarios passed both with Web Locks and with them disabled. Without locks two HTTP requests may arrive for the same ID, resulting in one message and one run. Simultaneous localStorage writes are not transactional.
- Dual-theme Chromium with 400 equal-timestamp messages measured 0px switch drift, 0.25px prepend drift, 259–293ms longest tasks on switch, 4,980 initial DOM elements and 16,181 after all pages. Loaded navigation, branch and rollback passed. Virtualization and unloaded navigation remain open. No deployment or restart.
- Verified the previous five commits through `024fabe` on GitHub via the Git Data API after Git HTTPS push timed out. Left separate in-progress configuration and runtime files out of both batches.

### 2026-12-25 | Codex (GPT-6) | Publish parallel node isolation work
- Included the 11 pending files listed in HANDOFF.md covering shared node settings, SQLite persistence, runner and MCP isolation, HTTP and terminal subnet filtering and Fleet controls. Updated the handoff for the next session.
- All three packages passed TypeScript checks with --noEmit. Existing build artifacts passed 41/41 tests and isolated SQLite flag and IPv4 subnet checks. Git whitespace checks passed. No new build, live isolation test, restart or deployment. Next up is long conversation navigation.

### 2026-12-25 | Codex (GPT-6) | Long-chat navigation and dynamic row virtualization
- Committed `d3e47ad` with `packages/shared/src/index.ts`, server `src/{db/store.ts,routes/api.ts}`, web `src/{api.ts,store.ts,pages/ChatPage.tsx,components/{ChatTimeline,ChatTurnNavigator,ChatMessageBlocks}.tsx}`, server `test/chat-lifecycle.test.mjs` and web `test/chat-pages.test.mjs`. Updated `HANDOFF.md`. The initial page optionally indexes older turns. A jump fetches one page and keeps the live tail. Rows use measured heights, preserve active editors and ignore scroll events caused by prepend corrections.
- All three packages passed no-emit type checks against shared source. Source-directed Node tests passed 45/45. Chromium with Vite middleware, simulated devices and 400 equal-timestamp messages in both themes compared against `88a70c2`. Initial main DOM fell from 4,980 to 583. After all pages it fell from 16,181 to 748, peaking at 795 during traversal. Six switch longest tasks fell from 254–362ms to 54–120ms. Switch drift was 0px and prepend drift was 0.17px. Verified all rows in order, unloaded jumps, editor retention, drafts, dynamic sizing, SSE follow and reading position, branch and rollback.
- The turn index grows with history. Active loaded messages remain in memory, and copy/export still cover loaded content only. This isolated sandbox did not access the Hub, live devices or GitHub. Production build, compiled regression tests and publication remain pending. No deployment or restart.

### 2026-12-25 | Codex | Offline handoff for Hub verification
- Updated `HANDOFF.md` and `PROJECT_STATUS.md` only. Prepared local `.git/ovis-history/ovis-88a70c2-1eca2ef.bundle` for the two existing commits. Verified import into a temporary repository seeded only through `88a70c2`: `git fsck`, commit `1eca2ef` and tree comparison passed.
- Node 22.24.0: all three no-emit type checks, 45/45 source-directed tests and `git diff 88a70c2..HEAD --check` passed. Hub build, compiled test run and GitHub verification/push still require an authorized environment. No live access, deployment or restart.

### 2026-12-25 | Codex | Publish long-chat changes to GitHub
- With user approval, pushed `88a70c2..1eca2ef` to GitHub main without force. Verified the remote SHA via `git ls-remote`. Updated `HANDOFF.md` and `PROJECT_STATUS.md`; whitespace checks passed. Hub build and compiled regressions remain pending. No deployment or restart.

### 2026-12-25 | Codex | Bound active history and read complete Markdown
- Updated web `src/{store.ts,components/ChatTimeline.tsx,pages/ChatPage.tsx,lib/conversation-markdown.ts}`, `test/chat-pages.test.mjs`, and both handoff documents. Reclaim distant indexed pages without losing active editors or the tail. Copy and export read paginated history independently.
- Web no-emit and 47/47 source tests passed serially. 1,200 tied messages reduced to 480 cached records in the fixture. Chromium dark/light verified six jumps each, 0px switch drift, complete ordered copy and a matching light-theme download. No production build or deployment. Next: concurrent queue writes.

### 2026-12-25 | Antigravity (`agy`) | SQLite Engine, Index & Long-Term Resource Optimization
- **Changes**:
  - `packages/server/src/db/schema.sql` & `packages/server/src/db/store.ts`: tuned WAL PRAGMAs (`synchronous = NORMAL`, `temp_store = MEMORY`, `cache_size = -8000`, `journal_size_limit = 8388608`, `PRAGMA optimize(0x10002)` on open / `PRAGMA optimize` + `wal_checkpoint(TRUNCATE)` on close), added prepared statement caching, replaced full-table indexes with targeted & partial indexes (`idx_conversations_pinned_updated`, `idx_conversations_remote_sid_updated`, `idx_conversations_workspace`, `idx_conversations_node`, `idx_messages_streaming_conv`, `idx_messages_has_attachments`, `idx_delegations_conv_started`, `idx_delegations_running_conv`, `idx_delegations_parent_msg`, `idx_message_requests_user/assistant/created`, `idx_upload_leases_expires`), dropped superseded indexes and empty v0.1 legacy tables in FK order, added `message_requests.created_at` migration & retention pruning, and added `runMaintenance()` / `getDbStats()`.
  - `packages/server/src/chat/{agent-runner,delegation-runner}.ts`, `packages/server/src/routes/api.ts`, `packages/server/src/ssh/health-probe.ts`, `packages/server/src/deploy/deploy-manager.ts`, `packages/server/src/index.ts`: eliminated 120ms streaming WAL write amplification via `updateMessageLive` / `updateDelegationLive` (in-memory live overlay + 1500ms SQLite checkpoint throttle + `stepsChanged` diff + older step `detail` compaction), throttled background 15s node health-probe disk writes (120s / delta-triggered with live overlay), replaced full-history `listMessages`/`listDelegations` scans with indexed SQL helpers, added bounded eviction on in-memory slash-command & quota caches, and wired periodic idle DB maintenance into the 6h GC loop.
  - `packages/server/test/db-optimization.test.mjs`: added 5 regression tests covering PRAGMAs, `EXPLAIN QUERY PLAN`, legacy DB upgrade, throttled live streaming/probes, and idle maintenance/VACUUM.
- **Verification**:
  - Full `npm run build` (`shared` + `server` + `web`) passed cleanly on `hll-1`; all server tests passed **39/39**.
  - 200-tick streaming benchmark (~90 KB `steps_json`): latency **206.6 ms → 2.3 ms (90.9× faster)**, WAL writes **4.30 MB → 383 KB (-91.1%)**.
  - Safe dry-run on a temporary copy of production `agenthub.db`: total footprint **9.56 MB → 5.58 MB (-41.6%, WAL 4.13 MB → 0 B)**, 3 empty legacy tables & 4 obsolete indexes dropped, 100% row counts preserved.
- **Notes / Next**:
  - Changes are built and verified in `/mnt/data1T/wjn/Ovis` (no live Hub restart performed; pre-existing uncommitted web changes in `/mnt/data1T/wjn/Ovis` were left untouched). Ready for `:8788` isolated preview and idle-safe deploy to `:8787`.

### 2026-12-25 | Codex | Isolate concurrent browser queue writes
- Updated `packages/web/src/store.ts`, `packages/web/test/chat-queues.test.mjs`, `HANDOFF.md` and this log. Per-message keys and per-chat pauses replace shared snapshot writes. Retained legacy reads, storage event sync and in-memory fallback. Concurrent changes to one pause flag are last-write-wins.
- Three interleaved write cases failed before the fix. Queue tests now pass 7/7, web no-emit and serial source regressions 56/56 pass including parallel DB work. No production build, browser retest, push or deployment. Next: measure the turn index.

### 2026-12-25 | Codex | Local frontend commit
- Grouped the web history, Markdown and queue changes, both web test files and handoff notes. Serial web tests passed 17/17. Parallel server work and its log remain outside this commit. Browser queue retest and Hub verification remain pending.

### 2026-12-25 | Codex | Include server changes for GitHub publication
- Included the SQLite Engine changes and server regression file listed above alongside frontend commit `1ee167d`. Updated both handoff documents. Server no-emit and serial source tests passed (56/56). No deployment or restart; combined Hub build and browser queue retest remain pending.

### 2026-12-25 | Codex | Remember collapsed workspaces on refresh
- Updated `packages/web/src/App.tsx` and handoff notes. Restore collapsed workspace IDs from local storage, persist changes and expose aria-expanded. Web no-emit passed. Chromium verified two workspaces over three reloads, including collapsing the active workspace and reopening only one. Included the fix and both handoff documents for GitHub main. Git whitespace check passed. No deployment.

### 2026-12-25 | Codex (GPT-6) | Pelican cycling animation
- Added standalone `pelican.html` with inline SVG, synchronized pedaling and seaside scenery, plus `pelican-preview.webp` with a fixed distant background for the short loop.
- Offline Chromium passed direct and sandboxed Ovis playback, pause, keyboard and reduced-motion checks. Verified bounds, leg lengths and wheel travel at 120 points per cycle across seven viewport sizes. All 36 WebP frames decoded. Git whitespace checks passed.
- No open items for this animation. No application build, deployment or restart required.

### 2026-12-25 | Codex (GPT-6) | Bound and reuse earlier turn indexes
- Updated `packages/server/src/db/store.ts`, `packages/shared/src/index.ts`, `packages/server/test/chat-lifecycle.test.mjs` and `HANDOFF.md`. Cache immutable page directories for six chats and 12,000 older rows in total, invalidate history changes and preserve Unicode labels and whitespace-only attachment titles.
- In-memory Fastify GET medians over 17 calls fell from 17.20 to 7.41 ms at 2,000 messages and 67.51 to 12.27 ms at 10,000. Payload size unchanged. Cold scans and payload growth remain linear.
- All three no-emit checks, 58/58 serial source tests, import invalidation and whitespace checks passed. Chromium dual-tab queues passed 6/6 with Web Locks and 6/6 without. Duplicate unlocked requests produced one run. Separate rerun cleared a concurrent Vite port warning. No Hub build, deployment or push. Next review attachment lifetime.

### 2026-12-26 | Codex | Local commit for earlier turn indexes
- Grouped the store, shared label helper, chat lifecycle tests and both handoff documents. Rechecked the chat lifecycle suite and staged whitespace. Hub build and publication remain pending.

### 2026-12-26 | Codex (GPT-6) | Local learning workspaces and interactive tutor
- Added `packages/server/src/learning/{types,workspace,runner,progress,assessment,model,tools,engine,chat}.ts`, `packages/server/test/learning.test.mjs` and `docs/learning.md`. Updated shared `src/index.ts`, server `src/{db/schema.sql,db/store.ts,events.ts,routes/api.ts}`, web `src/{App.tsx,api.ts,store.ts,pages/ChatPage.tsx,components/WorkspaceModal.tsx,components/ChatMessageBlocks.tsx,components/MarkdownView.tsx}`, README and HANDOFF. Workspace toggle and local entry share a directory-scoped tutor, SSE, restricted runner, quiz and backed-up Markdown writes.
- Sandbox Node 22.24.0 passed all three source-mapped no-emit checks. Serial source tests passed 70 of 71, with one Python integration skip and no failures. Chromium passed local entry without devices, progress, refusal, reload during quiz, report, sidebar toggle and desktop/mobile theme checks. Links and whitespace checked.
- Python 3 absent here. Process timeout used real Node, tutor evidence and model responses used fixtures. Linux Hub build, Python/seccomp and trusted model smoke tests pending. No production data, remote access, deployment or push.

### 2026-12-26 | Codex (GPT-6) | Prepare learning tutor for GitHub main
- Grouped the tutor files listed above and updated HANDOFF.md and this log for the requested push, including the two earlier local history-index commits. Confirmed GitHub main at ccea965 before publication. Staged whitespace and tutor regression checks passed with the Python integration skip described above. Hub verification remains pending.

### 2026-12-26 | Codex (GPT-6) | Use each workspace as its learning root
- Updated server learning/{workspace,chat}.ts, test/learning.test.mjs, web api.ts and components/WorkspaceModal.tsx, README, docs/learning.md and HANDOFF. Removed the environment root requirement. Existing workspaces use their saved Hub path and new local courses take an absolute directory in the UI.
- Three no-emit checks and whitespace passed. Tutor tests passed 12 with one Python skip. Chromium passed local opening, chat, progress, quiz reload, existing workspace toggle and desktop/mobile theme checks without the environment variable. Hub build and deployment remain pending. Remote-only paths still require a local mount.

### 2026-12-26 | Codex (GPT-6) | Publish workspace-root change
- Prepared the nine files listed above for GitHub main from verified base 16e82e7. Rechecked whitespace and tutor tests (12 passed, one Python skip). Hub deployment remains pending.

### 2026-12-26 | Codex (GPT-6) | Index attachment references and preserve queued uploads
- Updated server `src/{db/schema.sql,db/store.ts,upload-cleanup.ts,routes/api.ts}`, `test/{db-optimization,upload-stream}.test.mjs`, web `src/{store.ts,pages/ChatPage.tsx}`, `test/chat-queues.test.mjs` and HANDOFF. Backfilled exact message references, rechecked leases and references in batches of 128, limited rollback candidates, validated attachments before destructive reruns and paused queue withdrawals exceeding ten files.
- Node 22.24.0 passed three source-mapped no-emit checks. Serial source tests on `461dc8e` with only this change passed 77 with one Python skip. The concurrent workspace passed 80 with two Python skips and zero failures. Chromium dark/light verified all 11 leases, overflow protection, withdrawal at ten files, reload and zero dispatches. Git whitespace checks passed.
- Nine local sweeps over 1,024 old files and 10,000 attachment messages removed 384 orphans each. Median time fell from 380.0 to 19.6 ms at about 1 MB extra SQLite space. First startup backfills the index. Lease duration stays 30 days. No Hub build, runtime data access, deployment or push. Next inspect frontend chunks. Parallel tutor work also touches the API and chat page.

### 2026-12-26 | Codex (GPT-6) | Prepare attachment fixes for GitHub main
- Selected the nine source and test files in the previous entry and both handoff documents from the verified attachment-only snapshot. Confirmed GitHub main at 461dc8e. Parallel tutor changes remain separate. No deployment.

### 2026-12-26 | Codex (GPT-6) | AI-led lessons and in-app exercises and assessments
- Updated shared `src/index.ts`, server `src/{learning/{activities,assessment,chat,engine,model,runner,tools,types},routes/api}.ts`, `test/learning.test.mjs`, web `src/{api.ts,pages/ChatPage.tsx,components/StudyPanel.tsx,components/TutorPicker.tsx}`, README, docs/learning.md and HANDOFF. Added saved model selection, contextual lessons, text and Python submissions, hints, snapshot execution, AI questions and rubric-based grading with retry. Free study uses the learner's subject.
- All three no-emit checks passed. Serial source regressions including concurrent upload changes passed 82 of 84 with zero failures and two Python skips. Chromium with simulated model responses passed tutor selection, feedback and retry, drafts, reload during a quiz, grading and mobile/desktop theme checks. Git whitespace checks passed.
- No Python interpreter here. Real Linux Python/seccomp, live model and Hub production build checks remain. Model selection uses saved HTTP profiles or LEARN_MODEL. No SSH, external services, production data, deployment or push. Preserve concurrent attachment changes in routes/api.ts, ChatPage.tsx and both handoff documents.

### 2026-12-26 | Codex (GPT-6) | Publish AI-led study changes
- Grouped the learning files from the preceding entry and updated HANDOFF.md for GitHub main. Confirmed the remote base at 4fc5f9d. Excluded parallel frontend loading work.
- Source tutor tests passed 17 with two Python skips. Hub build and live model verification remain pending. No deployment.

### 2026-12-26 | Codex (GPT-6) | Check per-device chat concurrency
- Updated only this log. Inspected quick-connect defaults, node scheduling, API and Fleet controls. With in-memory SQLite and a two-slot device, A1, A2 and B1 started together and A3 waited for capacity. No live node configuration inspected or changed. No build required.

### 2026-12-26 | Codex (GPT-6) | Defer chat panels and split the terminal core
- Updated `packages/web/vite.config.ts`, `src/{App.tsx,pages/ChatPage.tsx,lib/use-deferred-panel.ts,components/ChatMessageBlocks.tsx,components/MarkdownView.tsx,index.css}`, `test/lazy-loading.test.mjs` and HANDOFF. Isolated the aliased xterm core, kept JSX with React, deferred panels and Markdown styles, and preserved the workspace on import failure. Markdown falls back to plain text until reload.
- Isolated `3e99e2e` plus these eight web files passed three source-mapped no-emit checks, whitespace checks and 84 of 86 serial source tests. Two Python integrations skipped, zero failures. Chromium in both themes with warmed Vite dependencies measured 66 → 42 non-API requests on empty chat. Checked formulae, highlighting, history, failed and cancelled imports, draft and tab retention, simulated DECRQM and 400-message navigation with 0px switch drift.
- Hub production build, actual chunk sizes and the historical 515.32 kB warning still need verification. No live device access, deployment or push. Concurrent device capacity work was excluded.

### 2026-12-26 | Codex (GPT-6) | Prepare frontend chunk changes for GitHub main
- Selected the eight web files and two handoff documents above. Confirmed the GitHub base at 3e99e2e and reran both lazy-loading tests successfully. Excluded parallel device capacity changes. Hub production verification remains pending.

### 2026-12-26 | Codex (GPT-6) | Per-device concurrency and parallel conversations
- Updated shared src/index.ts, server src/{db/{schema.sql,store.ts},chat/{node-scheduler,agent-runner,delegation-runner}.ts,ssh/{resource-probe,health-probe,quick-connect,windows-ps,node-pool}.ts,events.ts,routes/api.ts}, web src/{App.tsx,api.ts,store.ts,pages/{FleetPage,ChatPage}.tsx,components/{ChatMessageBlocks,MeshDrawer}.tsx}, server test/{node-capacity,ssh-pool}.test.mjs, web test/chat-queues.test.mjs and HANDOFF.md. Added durable overrides, CPU and RAM recommendations, immediate admission on increases, session-aware scheduling, targeted cancellation, SSE snapshots, UI batching and SSH cleanup.
- Node 22.24.0 passed three source-mapped no-emit checks, POSIX syntax and whitespace. Serial source tests passed 104 of 106 with zero failures and two missing-Python skips. Mock ssh2 CLI peaks were 1/2/4/8 for ten chats and 32 on seven stream connections. Raising 2 to 8 reached 8 by the next event loop turn, previously still 2 after 100 ms. Simulated 12 GiB, 8 cores and 30 ms batches gave a seven-run median 192.40 → 87.26 ms. Verified migration, reconnect and reopening temporary SQLite.
- Chromium dark/light desktop and mobile passed controls, queued chat and delegation cancellation and SSE recovery. Developer-mode burst longest tasks fell from 1095/1088 ms in the first UI iteration to 253/296 ms. Legacy limits equal to known old defaults migrate as automatic. Hub production build, real CLI load and remote quotas remain unverified. Preserved concurrent ae1a548. No production data, remote access, deployment, restart or push by this task.

### 2026-12-26 | Codex (GPT-6) | Prepare concurrency changes for GitHub main
- Included the concurrency implementation, tests and both handoff documents listed above. Verified GitHub main at ae1a548 before publication. Rechecked the scheduler, SSH pool and web queues with 38/38 passing. Hub verification remains pending. No deployment or restart.

### 2026-12-26 | Codex (GPT-6) | 浅色选中态与协同计数
- 修改 packages/web/src/{index.css,pages/FleetPage.tsx,pages/ChatPage.tsx}。浅色共享选中按钮改为浅蓝底深蓝字，去掉自动推荐的冲突字色，协同运行计数用白字，结束计数用浅灰底。
- 容器源码映射前端 tsc --noEmit、前端回归 21/21、git diff --check 通过。Chromium 内存库模拟设备，1440×900 和 360×800 双主题验证自动推荐与协同页签，移动端验证两种角标。原图路径不可用，未核对截图。Hub 生产构建与实机验证待办，未部署。

### 2026-12-26 | Codex (GPT-6) | 全局双主题检查
- 修改 packages/web/src/{index.css,App.tsx,pages/ChatPage.tsx,components/{MeshDrawer,ModelPickerPopover,ProjectConfigModal,RemoteHistoryModal,TerminalPanel,WorktreeModal}.tsx}。调整浅色主按钮、模型选中项、分隔线、标签、附件移除、双主题悬停、计数文字和 Markdown 高亮。保留并行聊天重构和学习相关改动。
- 前端源码映射 tsc --noEmit、串行回归 21/21 和 git diff --check 通过。容器线程不足后限核，Chromium 两主题分开运行。内存库模拟设备，检查桌面聊天、1440 和 360 宽度的配置、连接弹窗、Skill 库、预览与发布及主题切换。另用样例测试高亮和按钮悬停。侧栏数量修前 4.06:1，修后抽样非禁用文字最低深色 5.09:1、浅色 5.01:1。未逐一实测全部弹窗与设备状态，未构建生产包或部署。

### 2026-12-26 | Codex (GPT-6) | 优化上下文与 Token 用量仪表
- 新增 `packages/web/src/lib/token-usage.ts`，将上下文窗口推断、Token 估算、压缩边界、流式记录去重、旧 Codex 累计值过滤和输入/输出/缓存/思考/速度汇总合并为一次遍历。失败的 `/compact` 不再覆盖此前有效上下文，精确值与估算值混合时分别标记。
- 新增 `packages/web/src/components/TokenUsageSummary.tsx` 并接入 `ChatPage.tsx`。底部仪表保持紧凑，增加上下文标签、剩余量、可访问名称和暗色/浅色兼容的点击压缩入口。新增 `packages/web/test/token-usage.test.mjs` 覆盖精确、估算、流式、压缩和旧数据场景。为修复当前工作区既有的 `MeshDrawer` 类型阻断，在 `packages/web/src/store.ts` 补回 `setSelectedDelegationId` 实现。
- `npm run build` 通过，前端串行回归 26/26 通过，`git diff --check` 通过。全仓串行回归 124 项中 121 通过、2 项因缺少 Python 跳过，1 项首次因隔离容器 `spawn /usr/local/bin/node EAGAIN` 失败，单独重跑该用例通过。未部署、重启或访问生产数据。

### 2026-12-26 | Codex (GPT-6) | Normal Agent learning workspaces
- **Changes**:
  - Updated `packages/server/src/learning/chat.ts` and `packages/server/src/routes/api.ts` so remote learning workspaces use the selected SSH node/Agent and cwd through the ordinary chat runner. Added a learning-mode prompt that guides teaching, code exercises, answers, file reading, file edits, and verification. Hub-local exercise/quiz workspaces remain backward compatible.
  - Updated `packages/web/src/pages/ChatPage.tsx`, `packages/web/src/api.ts`, and `packages/web/src/App.tsx` so remote learning chats keep AgentPicker, folder selection, attachments, slash commands, model controls, and normal send behavior. Added learning starter actions for project explanation and exercises. Local-only exercise panels still use the local tutor flow.
  - Added the missing `setSelectedDelegationId` AppState declaration needed by the existing frontend refactor in `packages/web/src/store.ts`.
- **Verification**:
  - `npm run build` passed for shared, server, and web.
  - `node --test packages/server/test/learning.test.mjs` passed 17 tests with 2 Python skips.
  - `git diff --check` passed.
- **Notes / Next**:
  - A remote node uses ordinary Agent execution once it is online. Offline nodes retain the legacy local study fallback only when a Hub-visible absolute path already has a saved local study session, preserving mounted-course compatibility without hijacking new remote workspaces.
  - No live SSH device or production Hub restart was performed in this isolated sandbox.

### 2026-12-26 | Codex (GPT-6) | Learning workspace creation flow
- **Changes**: Added an explicit `学习模式` switch to `WorkspaceModal`, passed `learning` through `packages/web/src/api.ts` and the workspace creation route, and kept remote workspaces on the selected Agent path.
- **Verification**: Re-ran `npm run build`, learning tests (17 passed, 2 Python skips), and `git diff --check` successfully.
- **Notes / Next**: Existing local-study API remains for old mounted courses. No live node access or deployment was performed.

### 2026-12-26 | Codex (GPT-6) | 多对话并发时的前端响应与重连
- 修改 `packages/web/src/{App.tsx,store.ts,pages/ChatPage.tsx,lib/chat-events.ts,components/{ConversationRow,AgentConfigModal,AgyQuotaPopover,ApprovalCard,MentionCascadeMenu,MeshDrawer,ModelPickerPopover,TerminalPanel}.tsx}`、`packages/web/test/chat-pages.test.mjs` 和 `HANDOFF.md`。合并 SSE 更新、按当前对话订阅、复用侧栏行，保护迟到的 HTTP 响应与重连期间的实时结果。保留并行面板、主题、用量与学习改动。
- Node 22.24.0 三包源码映射类型检查和空白检查通过，串行源码回归 122/124 通过，0 失败，缺 Python 3 跳过 2 项。Chromium 开发模式、模拟 SSH，10 个后台对话 50 次协同进度触发当前聊天页渲染 100 → 0 次。另有 60 个空闲对话时，3 轮突发提交最长任务的中位数 298 → 62 ms。双主题桌面与手机调额、取消、重连、侧栏交互、双标签队列有无 Web Locks 各 6 项通过。
- 仍有浏览器长任务，生产包和真实设备性能待授权 Hub 验证。本批未构建生产包、部署、重启或推送。

### 2026-12-26 | Codex (GPT-6) | 协同脉络目录与定向追问
- 更新 `packages/web/src/{components/{MeshDrawer,MeshNavigation,MeshComposer,ChatTimeline,ChatMessageBlocks}.tsx,lib/{mesh,use-timeline-window}.ts,store.ts}`、`packages/web/test/mesh.test.mjs`、`README.md`、`HANDOFF.md` 及本文件。增加任务检索、状态筛选、有向拓扑、命令定位、步骤详情和独立追问草稿。协同与主聊天复用动态测高。
- Node 22.24.0 三包源码映射 no-emit 及空白检查通过。全仓串行源码回归 122/124 通过，含 6 项新增测试，0 失败，缺 Python 3 跳过 2 项。错开浏览器后复测无端口冲突。Chromium 双主题 1440×900、360×800 和 320×568 宽度检查通过。内存库、回环 SSE 和模拟 SSH 验证跳转、输入、409 恢复、取消与回传。125 条协同记录打开时挂载 4 条正文，阅读旧记录时 SSE 位移 0px。400 条主聊天回归通过。
- 检索范围为已加载记录，追问草稿只在当前聊天页内保留。保留并行前端与学习改动。本次未构建生产包、连接真实设备、部署或推送，实机表现待授权 Hub 验证。

### 2026-12-26 | Codex (GPT-6) | 汇总全部工作区改动发布至 GitHub
- 汇总上述仪表、双主题、协同面板、学习模式和多对话性能改动，涉及 packages/server/src、packages/web/src、packages/web/test、README.md、HANDOFF.md 与本日志，共 35 个文件。
- 已核对 GitHub main 基线 71a1bb6。三包源码映射类型检查、暂存区空白检查通过，串行源码回归 122 项通过，0 失败，缺少 Python 跳过 2 项。真实设备及 Python 集成验证待办，未部署或重启。

### 2026-12-26 | Codex (GPT-6) | 核对学习工作区的两种入口
- 更新 `README.md`、`docs/learning.md`、`HANDOFF.md` 和本日志，分开说明设备 Agent 带课和 Hub 本地答题、交卷流程，补充入口、示例和答题区显示条件。未改运行代码。
- Node 22.24.0 源码映射运行 `packages/server/test/learning.test.mjs`，17 通过、0 失败，缺 Python 3 跳过 2 项。Fastify 注入、内存库与模拟连接验证同路径两类工作区、原对话开关及 Agent 和目录保持。31 个文档链接、21 项界面文字和 `git diff --check` 通过。
- 仅在隔离容器核对。未构建或部署，真实设备、模型及 Python 运行仍待 Hub 验收。

### 2026-12-26 | Codex (GPT-6) | 协同脉络后续四项优化评估
- 在 `HANDOFF.md` 第 4 节记录优先级、复现条件与验收目标，更新本日志。基于 `fc01222`，保留并行学习文档改动，未修改应用代码。
- 隔离容器 Node 22.24.0，源码映射串行运行服务端 chat-lifecycle、upload-stream 和前端 mesh、chat-pages 共 45 项，全部通过。内存 SQLite、Fastify 注入与模拟执行器另复现同编号追问执行两次、自动和手动回传重叠时主控收到两份。实测全局快照及前端缓存均可遗漏活动任务。模拟单连接 256 帧协同输出累计 34,899,712 字节。临时复现脚本在 `.git/ovis-next/`，不入库。
- 四项均待实现。未运行生产构建、访问真实设备或运行库、部署或推送。

### 2026-12-26 | Codex (GPT-6) | 设备学习对话的独立 Python 答题区
- 新增 web/src/components/{AgentPythonPanel,PythonEditor}.tsx，更新 StudyPanel、ChatPage、index.css、web/src/api.ts、server/src/{learning/{chat,runner},routes/api}.ts、server/test/learning.test.mjs、README、docs/learning.md、HANDOFF 和本日志。设备学习对话支持出题、切题、草稿、标准输入、Hub 试跑和当前 Agent 批改。两种模式共用编辑器。
- 三包源码映射类型检查通过。学习及前端源码回归 59 项，57 通过、0 失败、2 项缺 Python 跳过。Chromium 1320 和 360 宽度双主题、内存库及模拟 Agent 通过出题、缩进、高亮、刷新、切题、缺依赖提示、模拟试跑输出、提交及聊天草稿保护。
- 尚需 Linux Hub 真实 Python、模型和生产构建验证。题目导航限于已加载消息，草稿在当前标签页。未部署。保留并行协同改动。

### 2026-12-26 | Codex (GPT-6) | 协同追问防重复执行
- 更新 `packages/server/src/{db/schema.sql,db/store.ts,chat/delegation-runner.ts,routes/api.ts}`、`packages/web/src/{api.ts,components/MeshComposer.tsx,lib/mesh.ts}`、`packages/server/test/chat-lifecycle.test.mjs`、`packages/web/test/mesh.test.mjs` 和 HANDOFF。原样重试复用请求编号，同一对话的编号与委派一起落库。相同编号参数冲突返回 409。
- 修前并发测试得到两个委派 ID，修后通过。隔离容器三包源码映射 no-emit 通过，串行源码回归 129 项中 127 通过、0 失败、2 项因缺 Python 3 跳过。模拟丢失 HTTP 响应后重试只执行一次并自动回传一次，临时旧库迁移、唯一约束和重开通过。
- 编号按委派记录保留。前端重试凭据随草稿保存在当前聊天页内存。保留并行学习改动。未做 Hub 构建、真实设备验证、部署或推送。

### 2026-12-26 | Codex (GPT-6) | 主控回传去重
- 更新 `packages/server/src/{db/schema.sql,db/store.ts,routes/api.ts}`、`packages/server/test/chat-lifecycle.test.mjs`、`packages/web/src/{api.ts,components/MeshDrawer.tsx}`、README、HANDOFF 和本日志。自动与手动回传共用按委派 ID 去重的调度逻辑。回传提问与关联记录同事务写入，重复点击提示已回传，停止清除待发任务。
- Node 22.24.0 三包源码映射类型检查与空白检查通过。仅叠加本批的 `fc01222` 快照串行回归 128/130 通过，含并行改动的工作区 135/137 通过，两次均 0 失败，缺 Python 3 各跳过 2 项。回传用例 8/8，50 ms 重叠由两轮降至一轮。模拟旧库升级、20 个并发请求只启动一次、关闭、重开和回滚通过。首次浏览器等待记录超时，改为定位回传按钮后，独立快照及工作区 Chromium 深浅主题 1440×900、360×800 均通过运行中与刷新后重试。
- 已写入的回传随对应提问保留，未发队列仅驻内存。旧版历史无委派关联，不猜测补录。仅使用容器内模拟执行器及临时库。Hub 生产构建和真实设备验证待办，未部署或推送。

### 2026-12-26 | Codex (GPT-6) | 复查追问丢失响应与继续输入
- 更新 `packages/web/src/{lib/mesh.ts,components/MeshComposer.tsx}`、`packages/web/test/mesh.test.mjs`、HANDOFF 和本日志。复现第一条已执行但响应丢失后，第一条与新输入拼接成另一条请求。现将待确认追问与新稿分开，保留原编号和回传设置，重试或忽略均保留新稿。
- 20 个同编号请求以及丢失响应后有无新输入的模拟场景，分别只执行一次并自动回传一次。三包源码类型检查通过，串行源码回归 143/145 通过，0 失败，缺 Python 跳过 2 项。补充渲染断言时误匹配 disabled 样式，改查属性后协同测试 9/9 通过，git diff --check 通过。
- 使用容器临时库与模拟执行器，未做浏览器、Hub 构建或实机验证。刷新或离开聊天页仍会清除内存草稿，未部署或推送。

### 2026-12-26 | Codex (GPT-6) | 协同历史分页与检索
- 更新 `packages/shared/src/index.ts`、`packages/server/src/{db/store.ts,routes/api.ts}`、`packages/web/src/{api.ts,store.ts,pages/ChatPage.tsx,components/{ChatMessageBlocks,MeshDrawer,MeshNavigation}.tsx,lib/{mesh,use-mesh-history}.ts}`、服务端 chat-lifecycle 与前端 chat-pages、mesh 测试及 README、HANDOFF。分离活动快照、当前对话目录和正文页。支持跨页检索、旧卡片定位、翻页重试和回滚清理，优先保留活动任务和当前对话的完成结果。
- Node 22.24.0 三包源码映射类型检查和空白检查通过，串行源码回归 143/145 通过，0 失败，缺 Python 3 跳过 2 项。Chromium 双主题桌面和手机、内存 SQLite 与模拟执行器通过 321 条同时间戳分页、补页位移 0px、重连续页、过期检索、500 重试及 301 条其他记录后刷新重连和定向取消。
- 目录大小与关键词扫描开销仍随当前对话历史增长。保留并行学习、追问和回传改动。仅容器验证，Hub 生产构建和真实设备验收待办，未部署或推送。

### 2026-12-26 | Codex (GPT-6) | 复查并优化设备学习 Python 答题区
- **Changes**: 新增 `packages/web/src/lib/python-practice.ts`，集中题目识别、题目位置回退和草稿存储。更新 `packages/web/src/components/AgentPythonPanel.tsx`，修复历史题目被淘汰后空题、首题“上一题”误切自由练习和重复提交竞态，并在 `sessionStorage` 不可用时保留当前页草稿。更新 `packages/web/src/index.css`，为 Studio Paper Light 补齐 Python 关键字、字符串、内置函数、数字和注释的高对比度颜色。新增 `packages/web/test/python-practice.test.mjs` 覆盖这些逻辑。
- **Verification**: `npm run build` 通过。全量 `node --test packages/server/test/*.test.mjs packages/web/test/*.test.mjs` 通过 143 项，2 项 Python 集成因隔离容器缺少 `python3` 跳过，0 失败。新增答题区回归 3 项通过，`git diff --check` 通过。全仓测试中出现已有的 Vite WebSocket `Port 24678 is already in use` 提示，但测试进程最终成功退出。
- **Open items**: 仍需在 Linux Hub 运行真实 Python/seccomp、检查真实 Agent 出题和批改，并在 Hub 做最终生产构建与双主题浏览器验收。未访问设备、生产数据，未部署或重启。

### 2026-12-26 | Codex (GPT-6) | 左侧工作区笔记
- 更新 `packages/shared/src/index.ts`、`packages/server/src/{db/schema.sql,db/store.ts,routes/api.ts,routes/workspace-notes.ts}`、`packages/web/src/{App.tsx,api.ts,components/WorkspaceNotes.tsx,lib/workspace-notes.ts}`、前后端 `test/workspace-notes.test.mjs`、README 和 HANDOFF。按工作区 ID 存储多篇纯文本笔记，按需读取，支持搜索、自动保存、版本冲突另存、移除前确认。
- Node 22.24.0，三包源码映射 `tsc --noEmit` 与 `git diff --check` 通过。仅叠加笔记的 `1f39e81` 快照串行源码回归 154/156 通过，含并行改动的工作区 160/162 通过，两轮均 0 失败、2 项缺 Python 3 跳过，笔记用例 11/11。首次快照零上下文提取导致 JSX 错位，改用带上下文补丁复测通过。早期全仓运行的 Vite 端口提示在最终串行复测未再出现。
- 临时 SQLite 验证旧库升级、重开和独立删除。Chromium 回环双主题 1440×900、360×800、320×568 通过延迟保存、聊天草稿保留、双标签冲突另存、超长粘贴、断网重试和离线放弃等检查。笔记按工作区一次性加载，未保存草稿仅驻内存。保留并行改动，未访问远端或运行库，未部署、推送或做 Hub 生产构建。

### 2026-12-26 | Codex (GPT-6) | 前端输入、上传、窄屏菜单、协同草稿与增量传输
- 更新 `packages/web/src/{App.tsx,store.ts,pages/{ChatPage,FleetPage}.tsx,lib/{keyboard,draft-uploads,use-popover-bounds,mesh,mesh-drafts}.ts}`、五个聊天选择菜单、输入与协同组件（详见 HANDOFF 第 2 节）。保护输入法选词，按对话排入上传文件，修复菜单越界，在本标签页恢复追问与重试编号。更新 `packages/shared/src/{index,message-stream}.ts`、`packages/server/src/routes/api.ts`、服务端 upload-stream 和前端 chat-pages、chat-queues、mesh 测试、README、HANDOFF。保留并行工作区笔记改动。
- Node 22.24.0，三包源码映射类型检查与空白检查通过。仅叠加本轮的快照 149/151 通过，工作区串行回归 160/162 通过，均 0 失败，缺 Python 3 各跳过 2 项。Chromium 深浅双主题验证四种宽度、长名称、缩放、缓存、模拟输入法、上传上限和中断刷新后手动重试。协同 SSE 同一 256 帧样例减少 96.26%，全量兼容、改写、步骤变化、重连及终态通过。
- 禁用会话存储时仅保留内存追问草稿，上传中刷新不会续传。真实软键盘、设备及生产包待获准的 Hub 环境验证。本轮未访问运行库、部署、重启或推送。

### 2026-12-26 | Codex (GPT-6) | 学习区续答、试跑反馈和测评补答
- 更新 packages/web/src/pages/ChatPage.tsx 的 sendStudy 和练习入口，components/StudyPanel.tsx 的 RunOutput、QuizForm 和题目选择，新增 packages/web/src/lib/study-practice.ts 的 quizProgress、practiceFeedback。更新 packages/web/src/components/AgentPythonPanel.tsx、packages/web/src/lib/python-practice.ts 的自由练习入口和定位、packages/server/src/learning/assessment.ts 的 showQuiz、packages/web/test/python-practice.test.mjs 和 docs/learning.md。同步 HANDOFF。
- 三包源码映射 tsc --noEmit 通过。首次测试因 Vite 已关闭报 transport was disconnected，调整测试模块加载顺序后练习测试 6/6，串行全仓 163/165 通过，0 失败、2 项因缺 Python 3 跳过。Chromium 深浅主题、临时课程和模拟导师跑通继续练习、提示、改错重交、切题、手机刷新、跳过补答和交卷。
- 仅容器验证，未执行生产构建、部署或重启。练习草稿和选题按当前标签页保存。保留工作区笔记和其他并行改动。

### 2026-12-26 | Codex (GPT-6) | 提交并推送工作区全部改动
- **Changes**: 汇总当前工作区的应用代码、测试、文档、交接记录和本次 AI Worklog，准备提交到 `origin/main`。
- **Verification**: `npm run build` 通过；`node --test packages/server/test/*.test.mjs packages/web/test/*.test.mjs` 通过 163 项，跳过 2 项，0 失败；`git diff --check` 通过。
- **Notes / Next**: 当前隔离容器未连接真实设备，下一步将把本次全部改动提交并推送到 GitHub `origin/main`。

### 2026-12-26 | Codex (GPT-6) | GitHub 推送完成
- **Changes**: 工作区全部 48 个文件已提交为 `85334d2`，包含应用代码、测试、文档、`HANDOFF.md` 和本日志。
- **Verification**: `git push origin main` 成功；本地 `HEAD` 与远程 `origin/main` 均为 `85334d24f30213ce03bab61e2df0286b2af17cfb`；推送前工作区干净。
- **Notes / Next**: 未连接真实设备或部署运行库，后续可在 Hub 环境继续做真实设备验收。

### 2026-12-26 | Codex (GPT-6) | 隔离容器续接构建与串行回归
- **Changes**: 未修改应用源文件。按 `HANDOFF.md` 续接要求核对仓库状态，并生成 shared、server、web 的本地生产构建产物。
- **Verification**: `npm run build` 通过。`node --test --test-concurrency=1 packages/{server,web}/test/*.test.mjs` 共 165 项，163 通过、2 项因容器缺少 `python3` 跳过、0 失败。`vendor-xterm` 为 492.80 kB，`TerminalPanel` 为 22.25 kB，入口 `index` 为 264.76 kB。按需加载与 DECRQM 回归用例通过，`git diff --check` 通过。
- **Notes / Next**: `python3` 与 `libseccomp` 在当前隔离容器不可用，因此真实 Python/seccomp 用例、真实模型、设备和 Hub 独立目录验收仍待具备条件的 Linux Hub。未部署、重启、操作运行库或访问设备。

### 2026-12-26 | Codex (GPT-6) | 学习区错题针对性复练
- **Changes**: `StudyAction` 新增 `targeted` 动作。学习报告后的快捷按钮会把最近卡点交给导师生成循序渐进的新练习，保留无导师时的本地复盘回退。更新 `packages/shared/src/index.ts`、`packages/server/src/learning/{activities,engine}.ts` 和 `packages/web/src/pages/ChatPage.tsx`。
- **Verification**: shared、server、web 三包构建通过。串行回归 165 项，163 通过、2 项因缺少 `python3` 跳过、0 失败。`git diff --check` 待本次文档更新后复核。
- **Notes / Next**: 当前仅完成隔离容器验证，真实模型生成的新题和真实 Python 运行仍待 Linux Hub。未部署、重启或操作运行库。

### 2026-12-26 | Codex (GPT-6) | 深浅主题圆形过渡与柔和深色基调
- **Changes**: 更新 `packages/web/src/App.tsx`，加入主题切换过渡层，深浅切换分别显示太阳和月亮并从中心扩散。更新 `packages/web/src/index.css`，将深色画布、侧栏、顶栏和编辑器底色调整为石墨灰，并加入主题过渡动画与减弱指针影响的固定层。
- **Verification**: `npm run build -w packages/web` 通过。`node --test --test-concurrency=1 packages/web/test/*.test.mjs` 61/61 通过。`git diff --check` 通过。
- **Notes / Next**: 当前未做真实浏览器录屏或移动设备视觉复查，生产部署和重启未执行。

### 2026-12-26 | Codex (GPT-6) | 深色表面统一与减弱动画适配
- **Changes**: 在 `packages/web/src/index.css` 为遗留的 `#0b0b0f`、`#0c0c0f`、`#111114`、`#13141a`、`#141418` 表面补充石墨灰映射，并为主题过渡加入 `prefers-reduced-motion` 降级。
- **Verification**: `npm run build -w packages/web` 通过。前端测试 61/61 通过，`git diff --check` 通过。
- **Notes / Next**: 未进行真实设备视觉复查，未部署或重启。

### 2026-12-26 | Codex (GPT-6) | 深浅主题浏览器视觉复查
- **Changes**: 未新增应用代码。使用本地 Vite、内存 SQLite 和 Chromium 对当前主题实现做桌面与窄屏复查。
- **Verification**: `FIXED=1 bash .git/ovis-ui4/run.sh .git/ovis-ui4/ui.mjs` 通过。深色和浅色均覆盖 360、320、768、1440 宽度，输入法、草稿、上传、协同重试和响应错误场景均通过，无 pageerror。主题切换动画本身未在该脚本中做逐帧截图断言。
- **Notes / Next**: 当前容器完成自动化视觉布局复查，尚未连接真实手机或生产 Hub，未部署或重启。

### 2026-12-26 | Codex (GPT-6) | 提交并推送主题与工作区改动
- **Changes**: 提交当前工作区的主题过渡、石墨灰深色表面、可靠消息投递、学习复练、测试和交接文档，提交为 `df5e1f2`。
- **Verification**: 全量 `npm run build` 通过。串行回归 171 项，169 通过、2 项因缺少 `python3` 跳过、0 失败。`git diff --check` 通过，首次推送已到 `origin/main`。
- **Notes / Next**: 当前仍未部署或重启 Hub。日志更新需再提交一次以保持交接记录完整。

### 2026-12-26 | Codex (GPT-6) | 主对话发送确认与核心功能复查
- 新增 `packages/web/src/lib/chat-delivery.ts`，更新 `packages/web/src/{store.ts,pages/ChatPage.tsx}`、`packages/server/src/routes/api.ts`、服务端 chat-lifecycle 和前端 chat-queues 测试、README、HANDOFF 与本日志。主输入框和排队消息在发送前保留请求编号，刷新后可手动确认。工作区模式变化时暂停，主控忙碌时仅在确认有运行中回复后等待自动续发。保留并行学习与主题改动。
- 隔离容器 Node 22.24.0 三包源码映射 no-emit、空白检查通过。全仓串行源码回归 169/171 通过，0 失败，缺 Python 3 跳过 2 项。仅叠加本批代码的 `6d93d7e` 快照通过三包 no-emit 和 41/41 相关测试。Chromium、临时 SQLite 和模拟执行器验证响应丢失后原样重试只执行一次，模式冲突 700 ms 内请求 4 → 1，深浅主题刷新、保留新稿和慢请求顺序通过。双标签页有无 Web Locks 各 6/6。
- 主对话去重随对应消息及默认 7 天维护窗口保留。复现重启后待回传意图丢失，测得万条协同目录约 2.95 MB。后续优先级和验收条件见 HANDOFF 第 4 节。未访问运行库或其他设备，未进行生产构建、部署、重启或推送，实机验收待 Hub。

### 2026-12-26 | Codex (GPT-6) | 日月从屏幕中心展开新主题
- 更新 `packages/web/src/App.tsx` 和 `packages/web/src/index.css`。通过 View Transitions 保留圆外旧画面，白色太阳或石墨色月亮在中央出现，圆内直接显示目标主题。移除整屏着色和定时清理，处理连点与浏览器跳过动画，开启减少动态效果或缺少 API 时直接切换。
- 隔离容器前端源码映射 `tsc --noEmit`、前端串行回归 66/66、`git diff --check` 通过。Chromium 在 1440×900、360×800、320×568 双向各取 9 帧，核对中心图形、圆内外和四角换色顺序。连点、跳过、减少动态效果、无 API、刷新记忆复测通过。
- 本地模拟对话预览 `dist/ovis-theme-transition.webp` 已解码抽检，未纳入版本库。未执行 Hub 生产构建、部署或真机验证。

### 2026-12-26 | Codex (GPT-6) | 聊天工作区与设备页视觉和交互复查
- 更新 `packages/web/src/{App.tsx,index.css,pages/{ChatPage,FleetPage}.tsx,components/{ConversationRow,ChatMessageBlocks,AgentPickerPopover,FolderPickerPopover,ModelPickerPopover,ReasoningEffortPopover,AgyQuotaPopover,ui/primitives}.tsx}`。调整图标、选中态、分组、卡片、输入区与窄屏换行。修复隐藏按钮占用标题宽度、行内按键误选对话、设备同时显示在线与离线。
- 容器前端源码映射 tsc --noEmit、串行测试 66/66、git diff --check 通过。Chromium 双主题聊天 7 种宽度、设备页 8 种宽度，检测范围 320–1440px。长目录窄屏顶栏 119 → 87px，桌面样例标题 123 → 195px。三种设备状态、键盘与模拟触摸、菜单、输入法、附件、草稿、协同重试和日月扩散抽帧均通过。
- `dist/ovis-layout.html` 为模拟数据离线静态预览，未纳入版本库。容器缺少中文字体，实际中文排版、真机和 Hub 生产构建仍待确认。未访问运行库、部署、重启或推送。

### 2026-12-26 | Codex (GPT-6) | 学习工作区笔记与答题区移入右上角工具菜单
- 续接现有改动，更新 `packages/web/src/{App.tsx,pages/ChatPage.tsx,components/{ChatToolsMenu,WorkspaceNotes}.tsx,lib/{use-popover-bounds,workspace-notes}.ts}`、`packages/server/src/{routes/workspace-notes,learning/engine}.ts`、前后端 workspace-notes 测试、前端 chat-pages 和 lazy-loading 测试、README、docs/learning.md 与 HANDOFF。笔记与答题入口只在学习工作区显示，笔记接口同步检查学习模式。修复另一客户端关闭学习模式后窗口未收起、自动保存报 403 的问题。
- 隔离容器三包源码映射 tsc --noEmit 通过。串行全仓回归 174 项，172 通过、0 失败、2 项因缺少 Python 3 跳过。Chromium 配合临时库和模拟数据通过双主题 320–1440px、菜单定位、键盘导航、模式切换、笔记保存和草稿恢复。学习文档 34 个相对链接和 git diff --check 通过。
- 已保存笔记在关闭学习模式后保留，被打断的未保存笔记仅驻当前页面。保留原有主题及设备页改动。未执行生产构建、部署、重启或推送。真机和 Python 运行待 Linux Hub 验收。

### 2026-12-26 | Codex (GPT-6) | 推送聊天工具与前端布局到 GitHub
- 将学习工具菜单、笔记限制、主题、聊天与设备页布局及配套测试和文档共 26 个文件提交为 `32e61f7` 并推送到 `origin/main`。本次另更新本日志。
- 暂存区空白检查通过，推送后已用 git ls-remote 核对 GitHub main 与本地提交一致。沿用上轮 172 项通过、2 项跳过的回归结果。
- 未部署或重启 Hub，真实 Python 与真机验证仍待完成。

### 2026-12-26 | Codex (GPT-6) | 右上角下拉菜单对齐
- 更新 `packages/web/src/components/ChatToolsMenu.tsx`，移除可见的「工具」文字，保留无障碍名称、四格图标及箭头。图标、名称、状态分列对齐。同步 `packages/web/test/lazy-loading.test.mjs`、`packages/server/src/learning/engine.ts`、README 和 docs/learning.md。
- 前端源码 tsc --noEmit 和 git diff --check 通过。学习和懒加载测试 20 通过，2 项缺 Python 3 跳过。Chromium 双主题各 13 组布局通过，320、360、768、1440 宽度下各行对齐，菜单与按钮右缘偏差 0px。
- 仅在容器验证，未生产构建、部署或推送。

### 2026-12-26 | Codex (GPT-6) | 发布右上角菜单调整至 GitHub
- 将上条所列菜单、学习指引、文档、测试及本日志共 6 个文件纳入本次 main 推送。
- 推送前本地和 GitHub main 均为 b012518，git diff --check 通过。沿用上轮浏览器及回归验证，未部署或重启 Hub。

### 2026-12-27 | Codex (GPT-6) | 修复桌面端深浅主题切换回退
- **Changes**: 更新 `packages/web/src/App.tsx` 的 `triggerThemeToggle`。检测 `matchMedia` 和 View Transition API 的可用性，捕获失败时同步提交主题，保证过渡回调只提交一次，并在 `finished` 长时间不结束时清除 `theme-reveal` 与点击锁。更新 `HANDOFF.md` 记录桌面端现象和 Hub 验收步骤。
- **Verification**: `npm run build -w packages/web` 通过。`node --test --test-concurrency=1 packages/web/test/*.test.mjs` 通过 68/68。Chromium 模拟 API 抛错、卡住 Promise 和标准 API 三种路径，深浅主题及 `agenthub_theme` 往返均正确。`git diff --check` 通过。
- **Notes / Next**: 隔离容器无法访问用户电脑或 Hub 进程。电脑端要加载本修复，需在 Hub 独立工作目录构建前端并重启服务，再对电脑浏览器做一次强制刷新。未部署、重启或操作生产数据库。

### 2026-12-27 | Codex (GPT-6) | 压缩并整理 HANDOFF
- **Changes**: 重写 `HANDOFF.md`，将已完成的对话、协同、设备、学习、笔记和前端改动合并为摘要，集中列出验证结果、Hub 待验收项目和四项尚未开始的核心编排优化。
- **Verification**: 保留并核对最近的 `npm run build`、前端 68/68 回归和 `git diff --check` 结果。文档改写未改动应用源代码。
- **Notes / Next**: 接手后从 `HANDOFF.md` 第 4 节第一条指令开始。当前交接文档整理尚未提交或推送。

### 2026-12-27 | Codex (GPT-6) | 对齐主题中央太阳月亮扩散动画
- **Changes**: 更新 `packages/web/src/index.css`。主题图标始终保留 `view-transition-name` 命名图层，切换时显示目标主题的太阳或月亮颜色，提高图层层级并配合圆形 `theme-expand` 扩散，修复桌面中间帧图标消失或与背景混色。
- **Verification**: `npm run build -w packages/web` 通过。Chromium 检查切换中同时存在 `theme-symbol` 与 `theme-expand` 动画，中央图标颜色为目标主题色，结束后清理类名。`git diff --check` 通过。
- **Notes / Next**: 本次 CSS、交接文档和日志待提交并推送到 `origin/main`。真实 Hub 和用户电脑仍需重新构建并强制刷新验证。

### 2026-12-27 | Codex (GPT-6) | 任务依赖图 DAG 编排首个可验证切片
- **Changes**: 新增 `packages/shared/src/index.ts` 的任务图契约，`packages/server/src/db/schema.sql` 与 `packages/server/src/db/store.ts` 的幂等 SQLite 计划和节点持久化，`packages/server/src/chat/task-graph.ts` 的循环检测、并行就绪调度、依赖结果注入、条件分支、停止与重启，及 `packages/server/src/routes/api.ts` 的任务图 REST API。协同抽屉新增 `packages/web/src/components/TaskGraphPanel.tsx` 和 `api.ts` 调用，可查看节点状态、结果汇聚、停止和启动任务图。新增 `packages/server/test/task-graph.test.mjs`。
- **Verification**: `npm run build` 通过。任务图专项 3/3 通过。全量串行回归 179 项中 177 通过、2 项因隔离容器缺少 `python3` 跳过、0 失败。`git diff --check` 通过。
- **Notes / Next**: 当前切片使用协同抽屉内的 JSON 节点定义，支持最多 64 个节点、依赖引用和状态条件。真实 Hub、真实设备并发执行和移动端视觉仍待验收。工作区另有能力感知调度等并行未提交改动，本次保持不覆盖。

### 2026-12-27 | Codex | 隔离容器多会话编排方案评估
- **Changes**: 未修改 Ovis 运行时代码。评估了以主控对话协调多个子对话、读取 `AGENTS.md`/`PROJECT_STATUS.md`/`HANDOFF.md`、接近轮次阈值时交接，以及由主控审查后提交 Git 的工作流。
- **Verification**: `npm run build` 通过。`node --test --test-concurrency=1 packages/{server,web}/test/*.test.mjs` 共 176 项，174 通过、2 项因容器缺少 Python/libseccomp 跳过、0 失败。
- **Notes / Next**: 该能力适合做开发会话编排工具链，不应混入 Ovis Web/SQLite 运行时。当前平台可并行启动子 agent，但不能自动创建新的顶层会话或读取平台真实轮次计数。下一步可按用户确认实现 `scripts/ovis-orchestrator.mjs` 与配套文档，生成交接提示、校验五段式 HANDOFF、压缩归档和任务清单。

### 2026-12-27 | Codex | 隔离容器会话编排工具首个切片
- **Changes**: 新增 `scripts/ovis-orchestrator.mjs`，提供 `prompt`、`validate`、`archive` 和安全的 `compact [--apply]`。新增 `docs/session-orchestration.md`，补充根 `package.json` 的 `orchestrate` 命令，并将 `.orchestration/` 运行资料目录加入 `.gitignore`。
- **Verification**: `node --check scripts/ovis-orchestrator.mjs`、`npm run orchestrate -- validate`、子任务提示生成检查和 `git diff --check` 均通过。当前 `HANDOFF.md` 五段式结构有效。
- **Notes / Next**: 工具不能创建新的顶层会话或读取平台真实轮次，只能生成可复制的子对话提示和交接资料。当前 Ovis 运行时代码未因本切片改变。Git 提交、推送和真实 Hub 验证仍需主控审查与用户明确指令。

### 2026-12-27 | Codex | 会话编排工具自动化测试
- **Changes**: 新增 `scripts/ovis-orchestrator.test.mjs`，覆盖五段式交接校验、子任务提示生成、归档、压缩候选不覆盖原文、缺失段落失败和 npm 命令入口。根 `package.json` 新增 `test:orchestrate`。
- **Verification**: `npm run test:orchestrate` 4/4 通过，`git diff --check` 通过。
- **Notes / Next**: 当前工具链仍只负责本地提示和交接文件，不能自动创建顶层会话或读取平台真实轮次。下一块可实现任务清单 manifest，记录主控分派的子任务、分支、状态和验证结果。

### 2026-12-27 | Codex | 主控任务清单 manifest
- **Changes**: 扩展 `scripts/ovis-orchestrator.mjs` 的 `task add|update|list`，将子任务方向、分支、状态、结果和备注保存到被忽略的 `.orchestration/tasks.json`。更新 `docs/session-orchestration.md`，并在 `scripts/ovis-orchestrator.test.mjs` 增加 manifest 生命周期测试。
- **Verification**: `node --check scripts/ovis-orchestrator.mjs`、`npm run test:orchestrate` 5/5 通过、`git diff --check` 通过。
- **Notes / Next**: 任务清单只记录主控协调状态，不会自动创建会话、切换分支或推送 Git。下一块可加入 `task prompt`，把 manifest 中的任务编号和分支信息注入子对话启动提示。

### 2026-12-27 | Codex | 任务清单接入子对话提示
- **Changes**: 增加 `task prompt --id <id>`，从 `.orchestration/tasks.json` 读取任务编号、方向、分支、状态、结果和备注，再生成包含完整上下文的子对话启动提示。测试覆盖 manifest 任务的提示注入。
- **Verification**: `npm run test:orchestrate` 5/5 通过，`git diff --check` 通过。
- **Notes / Next**: 主控现在可以先 `task add`，再用 `task prompt` 启动方向明确的子对话。平台会话创建和 Git 推送仍需人工完成。

### 2026-12-27 | Codex | 推送当前工作区全部改动到 GitHub
- **Changes**: 将当前工作区的任务依赖图、能力感知调度、会话编排工具、测试、文档和交接记录全部纳入 Git 提交，包含先前未推送的本地提交。
- **Verification**: `npm run build` 通过。全仓串行回归 179 项中 177 项通过、2 项因隔离容器缺少 Python 跳过、0 失败。`npm run test:orchestrate` 5/5 通过。`git diff --check` 通过。
- **Notes / Next**: 已从当前隔离容器推送到 `origin/main`，未部署、重启 Hub 或访问真实设备。

### 2026-12-27 | Codex | 会话编排任务生命周期优化
- **Changes**: 更新 `scripts/ovis-orchestrator.mjs`、`scripts/ovis-orchestrator.test.mjs` 和 `docs/session-orchestration.md`。新增 `task start`、`task finish`，并让 `task prompt` 自动把 `planned` 任务标记为 `running`，避免清单状态落后于实际子任务。
- **Verification**: `node --check scripts/ovis-orchestrator.mjs`、`npm run test:orchestrate` 7/7、`npm run orchestrate -- validate` 和 `git diff --check` 均通过。
- **Notes / Next**: 当前切片只改隔离容器编排工具，下一项进入跨设备故障恢复设计。未部署、重启 Hub 或访问真实设备。

### 2026-12-27 | Codex | 将会话编排任务写入 HANDOFF
- **Changes**: 更新 `HANDOFF.md`，补充隔离容器编排工具、任务清单命令、测试结果、平台会话边界和下一步接手指令。保留原有五段式结构，并将 `npm run test:orchestrate` 纳入第一条验证命令。
- **Verification**: `npm run orchestrate -- validate` 通过，`git diff --check` 通过。
- **Notes / Next**: 新会话可直接阅读 `HANDOFF.md`，先运行更新后的第一条指令，再使用 `.orchestration/tasks.json` 继续主控任务清单。

### 2026-12-27 | Codex | 容器最近两小时改动审查
- **Changes**: 审查今天约 15:23–17:23（UTC+8）的任务编排、能力调度、主题切换与脚本提交；应用代码未改动。
- **Verification**: `npm run build` 通过；`npm run test:orchestrate` 7/7 通过；任务图和能力调度测试 5/5 通过。`git diff --check ecadb8d^ ecadb8d` 通过。
- **Notes / Next**: 发现 fallback 可能因传输错误重复执行、allowedCwds 词法校验允许 `..` 穿越、条件任务可忽略其他失败依赖、异常重启后 running 任务图无恢复入口，以及主题切换未尊重减少动态效果偏好。上述执行边界尚无专项回归测试。

### 2026-12-27 | Codex | 修复任务调度与恢复边界
- **Changes**: 更新 `packages/server/src/chat/{delegation-runner,task-graph,capability-scheduler}.ts`、`packages/server/src/db/store.ts` 和 `packages/web/src/components/TaskGraphPanel.tsx`。fallback 仅允许在执行回调前重试；工作目录校验先规范化路径；条件任务检查除分支依赖外的全部前置项；启动时恢复崩溃遗留计划并保留已完成节点。新增三组服务端回归测试。
- **Verification**: `npm run build` 通过；任务图、调度与 fallback 测试 9/9 通过；`npm run test:orchestrate` 7/7 通过；`git diff --check` 通过。
- **Notes / Next**: 按用户要求未修改减少动态效果/主题动画行为。崩溃时远端执行结果仍可能不确定，恢复界面会明确提示，需人工确认后重跑。

### 2026-12-27 | Codex (GPT-6) | 安全化人工子任务交接
- **Changes**: 更新 `scripts/ovis-orchestrator.mjs`、`scripts/ovis-orchestrator.test.mjs` 和 `docs/session-orchestration.md`。任务清单写操作加进程间锁与原子替换；提示携带分支、工作目录、范围及验证命令；支持有大小限制和 taskId 绑定的结构化 JSON 结果；明确当前只提供人工宿主交接。
- **Verification**: `node --check scripts/ovis-orchestrator.mjs`、`npm run test:orchestrate` 11/11、`npm run orchestrate -- validate` 和 `git diff --check` 通过。隔离目录基线 `npm run build` 通过；串行全仓回归 183 项中 181 通过、2 项因 Python 3 / libseccomp 缺失跳过、0 失败。
- **Notes / Next**: 本地 MCP 和 HTTP 路由中未找到宿主原生子会话创建、查询、停止或取结果接口；隔离容器也无法探测宿主。下一步需提供正式接口文档及获授权测试环境，先核验创建幂等和恢复行为；接口验证前不做伪装成原生会话的 CLI 子进程方案。

### 2026-12-27 | Codex (GPT-6) | 增加人工子任务弹窗
- **Changes**: 新增 `packages/web/src/components/ManualSubtaskModal.tsx`，提供任务目标、分支、worktree、修改范围、验证命令、启动提示预览和 HTTP 安全剪贴板复制；在 `packages/web/src/components/MeshDrawer.tsx` 的「协同脉络」加入「子任务」入口。更新 `docs/session-orchestration.md` 说明启用方式。
- **Verification**: `npm run build -w packages/web` 通过。
- **Notes / Next**: 当前弹窗仅帮助人工把提示粘贴到宿主新会话，不持久化任务、不自动创建平台会话。需要先有受支持的宿主会话 API 才能实现真正自动启停与结果同步。

### 2026-12-27 | Codex | 创作鹈鹕骑车环岛 SVG 动画
- **Changes**: 新增 `pelican-island.svg`，绘制海边环岛、灯塔和骑自行车的鹈鹕；实现环岛行进、踏板和车轮旋转，并尊重减少动态效果偏好。
- **Verification**: 离线 Chromium 成功加载并渲染 SVG；检查环岛位置随时间变化、减少动态效果模式暂停动画，页面无脚本错误。未运行应用构建（独立 SVG）。
- **Notes / Next**: 可直接打开 `pelican-island.svg` 预览。

### 2026-12-27 | Codex | 生成鹈鹕环岛 SVG 静态预览
- **Changes**: 由 `pelican-island.svg` 生成 `pelican-island-preview.png`，尺寸 1200×900。
- **Verification**: 离线 Chromium 渲染截图成功，并检查预览图。
- **Notes / Next**: 动画请打开 SVG；PNG 是单帧预览。

### 2026-12-27 | Codex | 验证聊天内嵌 SVG 动画
- **Changes**: 仅更新 `PROJECT_STATUS.md`，回复内嵌原始 `pelican-island.svg` 而非 PNG。
- **Verification**: 离线 Chromium 的 `img` 解码成功，间隔 900 毫秒的两帧不同。未运行应用构建。
- **Notes / Next**: 系统启用减少动态效果时动画暂停。

### 2026-12-27 | Antigravity (`agy`) | Codex `app-server` JSON-RPC Runner Adapter
- **Changes**:
  - `packages/server/src/ssh/node-pool.ts`: added `supportsBidirectionalStream = true` on `SshNodeConnection` and optional `onStdinReady({ write, end })` hook to `execStream` (guarded on writable streams; existing `stdin` callers unchanged).
  - `packages/server/src/chat/codex-app-server.ts`: implemented official `codex app-server` stdio JSON-RPC runner (`initialize` → `initialized` → `thread/start`/`thread/resume` → `turn/start`, `turn/interrupt` on abort, `env_http_headers` MCP token injection without argv leakage, streaming text/reasoning/command/fileChange/mcpToolCall/webSearch events, exact `thread/tokenUsage/updated`, and automatic `unsupported` fallback when the CLI lacks `app-server`).
  - `packages/server/src/chat/agent-runner.ts`: wired `runCodexAppServer` as the primary runner for `codex` (with `OVIS_CODEX_EXEC_ONLY=1` opt-out and automatic `codex exec` fallback).
  - `packages/server/test/codex-app-server.test.mjs` & `packages/server/test/node-capacity.test.mjs`: added 3 unit tests covering lifecycle/streaming/usage, resume+interrupt, and unsupported fallback; pinned legacy `codex exec` scheduler test to `OVIS_CODEX_EXEC_ONLY=1`.
- **Verification**:
  - `npm run build -w packages/server` passed cleanly; all server tests passed **118/118 (0 failed)**.
  - Live smoke test against `https://api.xingchiapi.com/v1` via `codex app-server` (`0.180.0`) on `hll-1`: `content: "APP_SERVER_OK"`, `error: null`, exact token usage (`9918 / 258400`, `cached: 8704`).
- **Notes / Next**:
  - Ready to preview on `:8788` and idle-deploy to live `:8787` via「配置 → 预览与发布」.

### 2026-12-27 | Codex | 主对话并行指令与原生子对话列表
- 在现有未提交的 app-server 适配器上更新 `packages/server/src/{chat/codex-app-server,ssh/remote-commands}.ts`，新增 `chat/codex-children.ts`；更新 `packages/shared/src/index.ts` 和 `packages/web/src/{store,lib/chat-delivery,pages/ChatPage,components/{AgentActivityFeed,ChatMessageBlocks,MeshDrawer,CodexChildList}}`，移除 `ManualSubtaskModal.tsx`。加入 `/parallel`、显式 `--commit` 和按父子线程聚合的列表。更新 README、交接文档和 `docs/session-orchestration.md`。
- 更新服务端 codex-app-server、chat-lifecycle 与前端 mesh、chat-queues 测试。隔离目录 `npm run build`、编排 11/11 通过，串行回归 190 通过、2 项 Python 跳过、0 失败。模拟流测试主子消息隔离、终态、请求去重和 SQLite 历史回读；本地 Chromium 模拟数据验证深色 1280px、浅色 320px 入口、展开、切换和草稿保留。
- 仅验证模拟事件，未连接真实设备或运行付费任务，容器无中文字体。待验证节点原生事件、中文布局和主控执行交接、独立 worktree 与提交指令的效果。未部署、提交或推送。

### 2026-12-27 | Codex | 子对话功能提交至 GitHub
- 将上述 app-server 适配器、子对话列表、测试、README、HANDOFF、编排说明与本日志纳入同一提交；无关图片与对应日志保留在本地。推送前确认远端基线为 `9a2e7ff`，隔离目录串行复测 codex-app-server、chat-lifecycle、node-capacity、chat-queues、mesh 共 74/74 通过。未部署，真实节点验收待办。

### 2026-12-27 | Codex | 清理环岛动画及预览
- 按用户要求删除 `pelican-island.svg` 和 `pelican-island-preview.png`，已验证两个文件均不存在。仅清理生成物，无需构建，无待办。

### 2026-12-27 | Codex | 手动子对话与协同模型、思考等级
- 更新 `packages/shared/src/index.ts`、`packages/server/src/{db/store,routes/api,chat/delegation-runner}.ts`、`packages/web/src/{api,store,lib/{mesh,mesh-drafts,use-mesh-history,use-popover-bounds}}.ts`、`packages/web/src/{pages/ChatPage,components/{CodexChildList,MeshDrawer,MeshComposer}}.tsx`、README。手动子对话沿用主控设备、Agent 和目录；按 childId 隔离会话、锁、历史和草稿。保留原生并行记录；子对话与远端追问均可切模型，Codex/Claude 可切思考等级。工具菜单保留零记录入口。
- 补充 `packages/server/test/chat-lifecycle.test.mjs`、`packages/web/test/mesh.test.mjs`。`npm run build` 通过，全量串行回归含编排 205 通过、2 项 Python 跳过、0 失败。模拟 app-server 验证参数、线程续聊与去重；本地 Chromium 模拟深色 1280px、浅色 320px 空历史、分页、两条子对话、草稿和远端切换通过。未连接真实节点，未部署，待真实 CLI 验收；保留工作区并行 UI 改动。

### 2026-12-27 | Codex | 对话快捷入口与收起工作区活动提示
- 更新 `packages/web/src/{App,pages/ChatPage,components/{ChatToolsMenu,ConversationRow,ActivityBadge}}.tsx`、`lib/activity.ts` 与 `packages/web/test/chat-pages.test.mjs`：协同、手动和原生子对话分组统计，提供 Worktree 与 Diff 和终端快捷入口；工作区、置顶组与窄侧栏区分运行、排队，按会话去重。未增加远端轮询。
- 更新 `packages/web/src/{index.css,lib/motion.ts}`、`components/{ui/primitives,MeshDrawer,WorktreeModal,ProjectConfigModal,RemoteHistoryModal,AgentPickerPopover,FolderPickerPopover,ModelPickerPopover,ReasoningEffortPopover,AgyQuotaPopover}.tsx`，统一展开、弹窗、菜单、提示与状态动效，适配减少动态效果。
- `npm run build -w packages/web`、前端串行测试 73/73、`git diff --check` 通过。Chromium 本地模拟验证深浅主题、出入场、分组折叠、活动清除、快捷入口与 320–1150px 共 10 种窗口宽度无重叠。容器缺中文字体，待实机复核中文排版；未部署或推送。

### 2026-12-27 | Codex | 手动子对话功能提交与推送
- 从 `30501d8` 单独提取手动子对话、远端模型与思考等级相关代码、测试、README 和本日志；保留其他会话的界面与动画改动。待推送快照独立 `npm run build` 通过，chat-lifecycle、codex-app-server、node-capacity、delegation-runner、db-optimization、mesh、chat-queues、chat-pages 串行 103/103 通过。未部署，真实节点验证待办。

### 2026-12-27 | Codex | 对话快捷栏与侧栏动效提交
- 在 `3d04987` 之上单独提交上述前端组件、动效、活动统计、测试及本日志。复用前端构建、73/73 测试与 Chromium 验证结果，提交前检查差异；保留无关日志，未部署。

### 2026-12-27 | Codex | 仅在 Git 工作树显示顶部快捷入口
- 更新 `packages/server/src/{ssh/git-worktree,routes/git-routes}.ts`、`packages/web/src/api.ts`、`packages/web/src/pages/ChatPage.tsx`，新增 `packages/server/test/git-repository.test.mjs`。按节点及目录轻量检查 Git 工作树，切换时取消过期请求；普通目录、离线或检测失败不显示顶部快捷按钮，工具菜单仍可手动打开。不轮询，不预加载 Diff。
- 隔离目录 `npm run build`、git-repository/chat-pages/lazy-loading 串行 27/27、`git diff --check` 通过。Chromium 模拟普通目录、同路径跨节点、延迟响应与离线通过；本地真实 Git 验证仓库与子目录，Windows 仅验证命令生成。未连接真实节点、部署或推送。

### 2026-12-27 | Codex | 旧 Codex 子会话继续对话
- 更新 `packages/shared/src/index.ts`、`packages/server/src/{db/store,routes/api,chat/delegation-runner}.ts`、`packages/web/src/{components/{CodexChildList,MeshDrawer},pages/ChatPage}.tsx`、`packages/web/src/lib/use-mesh-history.ts`、README、HANDOFF。旧记录增加「继续对话」，校验原设备与父子线程后恢复，明确丢失时用已保存的任务和回复续聊，避免重复计数。
- `packages/server/test/chat-lifecycle.test.mjs` 与 `packages/web/test/mesh.test.mjs` 定向模拟测试 2/2 通过；shared、server、web 分包构建与 `git diff --check` 通过。待浏览器和实际 CLI 验证，未提交、推送、部署；保留并行 Git 功能改动。

### 2026-12-28 | Codex | 侧栏工作区与学习区图标切换
- 更新 `packages/web/src/App.tsx`、`packages/web/src/index.css`，前置文件夹与学士帽直接切换模式，移除右侧重复按钮；保留名称、箭头折叠与纯学习区限制。图标旋转淡入、回弹和双色过渡适配深浅主题与减少动态效果。
- `npm run build -w packages/web`、前端串行测试 73/73、`git diff --check` 通过。Chromium 模拟验证折叠状态、键盘切换、重复点击、失败保留、纯学习区与减少动态效果。未部署或推送，待实机复核中文显示。

### 2026-12-28 | Codex | 汇总工作区改动
- `4f463ea` 汇总 Git 入口、子会话续聊、侧栏切换等 19 个文件；本条更新 `PROJECT_STATUS.md`。`git diff --cached --check` 通过，未重跑构建和测试。首次推送超时，`github.com:443` 连接超时，待确认 `origin/main` 同步。

### 2026-12-28 | Antigravity (`agy`) | Host Clash Verge Proxy Panel & Container Proxy Toggle (Plan A)
- **Changes**:
  - `packages/shared/src/index.ts`: added `proxyEnabled`/`proxyUrl` to `NodeRecord` and `ClashMode`, `ClashProxyGroup`, `NodeProxyStatus`, `ClashOverview`, `ProxyDelayResult`, `ProxyConnectivityResult`.
  - `packages/server/src/db/{schema.sql,store.ts}`: safe idempotent `ALTER TABLE` migrations for `nodes.proxy_enabled` and `nodes.proxy_url`, wired into `rowToNode` & `patchNode`.
  - `packages/server/src/proxy/clash-manager.ts` & `packages/server/src/routes/proxy-routes.ts`: host-side Mihomo controller connecting directly via Unix socket (`/run/clash-verge-service/users/<uid>/verge-mihomo.sock`, HTTP+secret fallback kept strictly host-side), supporting mode switch (`rule`/`global`/`direct`), group node switch, delay test, per-node proxy URL & ON/OFF toggle with `~/.ovis-proxy.env` SSH sync (idempotent `.bashrc`/`.profile` hook) and `curl`/`Invoke-WebRequest` connectivity test. Existing `HUB_BLOCKED_CLIENT_SUBNETS` blocks isolated containers from calling `/api/proxy/*`.
  - `packages/server/src/chat/agent-runner.ts`: applies `buildPosixProxyExports(opts.node)` after `.profile` (injecting proxy env vars when enabled, sourcing `~/.ovis-proxy.env` when disabled so untouched nodes retain their own shell proxy).
  - `packages/web/src/components/ClashProxyPanel.tsx`, `packages/web/src/pages/FleetPage.tsx`, `packages/web/src/{api,store}.ts`: lazy-loaded **「配置 → 代理配置」** tab with Clash status bar, mode switcher, per-node/container proxy ON/OFF toggle & URL editor + connectivity check, and searchable proxy group node switcher with delay badges.
  - `packages/server/test/clash-proxy.test.mjs`: added unit tests for URL inference/validation, export safety, Unix-socket Mihomo control, and `~/.ovis-proxy.env` sync.
- **Verification**:
  - Full `npm run build` (`shared` + `server` + `web`) passed cleanly on `hll-1`.
  - Server tests passed **130/130 (0 failed)**; live `ClashManager.getOverview()` connected to `verge-mihomo.sock` (`v1.19.33`, `mode: rule`, `mixedPort: 7897`, `11` groups, container default `http://172.18.0.1:7897`).
- **Notes / Next**:
  - Ready to preview on `:8788` and idle-deploy to live `:8787` via「配置 → 预览与发布」. Pre-existing math clipboard WIP files in `/mnt/data1T/wjn/Ovis` were left untouched.

### 2026-12-27 | Codex (GPT-6) | 对话公式渲染与 Word 复制
- 更新 `packages/web/src/components/{MarkdownView,ChatMessageBlocks,MeshDrawer}.tsx`、`pages/ChatPage.tsx`、`index.css`、`lib/{clipboard,math-clipboard,math-markdown}.ts` 与 README。识别行内和独立公式，保护代码与价格。单击或按键复制独立 MathML，选区与主对话、协同回复复制保留富文本公式，整条回复的纯文本仍为 Markdown。支持局域网 HTTP。
- 新增 `packages/web/test/{math.test,math-clipboard.browser}.mjs`，旧临时脚本归档到 `.orchestration/check-math.original.cjs`。在 `f60c5e1` 加本次改动的隔离副本运行全量构建、编排 11/11、交接指定回归 69/69、全仓串行回归 200 通过、缺 Python 3 跳过 2 项、0 失败。合入工作区并行改动的副本通过 shared/web 构建与前端 78/78。Chromium 在安全上下文和普通 HTTP 下实测深浅主题、320/1200px、点击、键盘、部分选区、整条回复、代码复制和 MathML 解析。
- 容器未运行桌面 Word，仍需在目标版本确认粘贴后可编辑。未连接外部设备，未部署或推送。

### 2026-12-28 | Antigravity (`agy`) | Simplify Clash Proxy Panel to Deployment Host (3090) Master Switch
- **Changes**:
  - Reverted per-node `proxy_enabled`/`proxy_url` database columns, `store.ts`/`routes/api.ts` patches, and `agent-runner.ts` hooks so the DB schema and other nodes stay completely untouched.
  - Simplified `packages/shared/src/index.ts`, `packages/server/src/proxy/clash-manager.ts`, `packages/server/src/routes/proxy-routes.ts`, `packages/web/src/api.ts`, and `packages/web/src/components/ClashProxyPanel.tsx` strictly to the deployment host (`hll-3090`) Clash Verge master controls: **总代理开关** (`POST /api/proxy/power`, toggles TUN + mode + GNOME system proxy while keeping Mihomo alive), standalone **TUN** (`PATCH /api/proxy/tun`) & **系统代理** (`PATCH /api/proxy/system-proxy`) switches, **规则/全局/直连** mode switch, host **测连通** (`POST /api/proxy/test`), and searchable proxy group node switcher with delay checks.
  - Updated `packages/server/test/clash-proxy.test.mjs` to cover master power ON/OFF mode restoration, TUN toggle, group selection, and delay check.
- **Verification**:
  - Full `npm run build` (`shared` + `server` + `web`) passed cleanly on `hll-1`.
  - Server tests **130/130**, web tests **78/78** passed (0 failed).
  - Live `ClashManager` on `hll-1`: `tunEnabled: true`, `systemProxySupported: true`, `systemProxyEnabled: true`, `proxyActive: true`, `CONNECTIVITY: { ok: true, httpCode: 204, latencyMs: 385 }`.

### 2026-12-27 | Codex (GPT-6) | 长对话中的子会话索引与安全续聊
- 更新 `packages/shared/src/index.ts`、`packages/server/src/{db/store,routes/api,chat/{codex-app-server,agent-runner,delegation-runner}}.ts`。较早的 Codex 子会话使用 SQLite 部分索引，区分历史查看与原设备恢复。检查最新运行状态、线程编号和恢复失败阶段，仅在确认丢失时用该子会话的记录继续。
- 更新 `packages/web/src/{api,store}.ts`、`components/{CodexChildList,MeshDrawer}.tsx`、`pages/ChatPage.tsx`、README 和 HANDOFF。子会话按消息顺序跨页去重，按需读取原始记录，刷新后保留标题。补充 `packages/server/test/chat-lifecycle.test.mjs` 和 `packages/web/test/{mesh,chat-pages}.test.mjs`。
- 全量构建、专项 74/74、编排 11/11、交接校验与差异检查通过。工作区最终串行回归 206 通过，2 项缺 Python 3 跳过，0 失败。基于 `f60c5e1` 排除公式与代理改动后独立构建通过，串行 202 通过、2 跳过。两版均用 Chromium、本地 Fastify、内存 SQLite 和模拟 Codex 验证 1280px 深色及 320px 浅色、3/3 历史、重试、模型、思考等级、重开与替代线程。真实 CLI、中文字体及排队期间原线程状态变化待验证。未提交、推送或部署。

### 2026-12-27 | Codex (GPT-6) | 公式复制功能 GitHub 推送前验证
- 单独提取上述前端文件、README、测试和本日志，保留并行改动。更新 `packages/web/test/math-clipboard.browser.mjs`，等待复制完成再粘贴，避免读取上一次的公式。独立快照 shared/web 构建及含 Chromium 的前端回归 77/77 通过，另两次浏览器复测通过。GitHub main 基线为 `e1737c3`，推送预检通过。未部署，桌面 Word 实测待办。

### 2026-12-27 | Codex (GPT-6) | 子会话续聊功能 GitHub 发布
- 按用户要求在 `089f562` 上单独整理上条子会话改动、测试、README、HANDOFF 和本日志，保留并行代理功能。发布目标为 `origin/main`。
- 独立快照 `npm run build`、编排测试 11/11、交接校验及差异检查通过。服务端和前端串行测试 205 通过、2 项因缺 Python 3 跳过、0 失败。推送预检通过。未部署，真实 Codex CLI 验收待办。

### 2026-12-27 | Codex (GPT-6) | 提交工作区剩余的代理功能
- 按用户要求纳入全部剩余改动，共 10 个文件，包含 Clash 管理器与路由、共享类型、前端代理面板及配置入口、模拟测试和本日志。
- 独立数据目录下 `npm run build` 通过，`clash-proxy` 与 `lazy-loading` 串行测试 3/3 通过，`git diff --cached --check` 通过。使用本地模拟套接字，未访问宿主或部署。

### 2026-12-27 | Codex (GPT-6) | 公式编号右对齐与短竖线
- 更新 `packages/web/src/lib/{math-markdown,math-clipboard}.ts`、`packages/web/src/components/MarkdownView.tsx`、`packages/web/src/index.css`。独立公式支持 `\tag`、`\tag*`、`#(1)`、`#（编号）` 与定界符外的编号。长公式单独滚动，编号靠右并加短竖线。复制时仅展开 KaTeX 的编号外壳，保留嵌套矩阵，富文本用无边框三列表格，独立 MathML 另保留 # 操作符。
- 更新 `packages/web/test/{math.test,math-clipboard.browser}.mjs` 和 `HANDOFF.md`。`npm run build -w packages/web`、前端含 Chromium 串行 80/80、`git diff --check` 通过。验证深浅主题、窄屏、普通 HTTP、点击与选区复制、整条复制。未实测桌面 Word 原生编号行为，未提交、推送或部署本轮改动。

### 2026-12-27 | Codex (GPT-6) | 公式编号修复发布
- 按用户要求将上述公式编号改动、测试、`HANDOFF.md` 和本日志单独提交至 `origin/main`，远端基线为 `591b5a4`。复核前端构建及 80/80 测试记录，推送前重跑公式渲染与 Chromium 剪贴板测试 5/5 通过。未部署，桌面 Word 原生编号行为待实测。
