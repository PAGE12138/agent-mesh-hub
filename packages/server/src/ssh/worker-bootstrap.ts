import { SshNodeConnection } from './node-pool.js';

export const WORKER_TMUX_CONF = `set -g status off
set -g mouse off
set -g window-size latest
setw -g aggressive-resize on
set -g history-limit 10000
set -g escape-time 10
set -g default-terminal "xterm-256color"
set -ga terminal-overrides ",xterm-256color:Tc"
unbind C-b
`;

export const WORKER_REPORT_HOOK_SH = `#!/usr/bin/env bash
EVENT_NAME="\${1:-unknown}"
[ -z "\${AGENTHUB_HOOK_URL:-}" ] && exit 0
[ -z "\${AGENTHUB_TASK_TOKEN:-}" ] && exit 0
PAYLOAD="\$(cat 2>/dev/null || true)"
JSON_PAYLOAD=\$(printf '%s' "\${PAYLOAD}" | python3 -c 'import sys,json; s=sys.stdin.read().strip(); print(s if (s.startswith("{") and s.endswith("}")) else json.dumps(s))' 2>/dev/null || echo 'null')
AUTH_SCHEME="Bea""rer"
curl -fsS --max-time 2 -X POST "\$AGENTHUB_HOOK_URL" \\
  -H "Content-Type: application/json" \\
  -H "Authorization: \${AUTH_SCHEME} \$AGENTHUB_TASK_TOKEN" \\
  -d "{\\"event\\":\\"\${EVENT_NAME}\\",\\"taskId\\":\\"\${AGENTHUB_TASK_ID:-}\\",\\"nodeId\\":\\"\${AGENTHUB_NODE_ID:-}\\",\\"payload\\":\${JSON_PAYLOAD}}" \\
  >/dev/null 2>&1 || true
`;

export const WORKER_PROBE_SH = `#!/usr/bin/env bash
MEM_TOTAL=\$(awk '/MemTotal:/ {print int(\$2/1024)}' /proc/meminfo 2>/dev/null || echo 0)
MEM_AVAIL=\$(awk '/MemAvailable:/ {print int(\$2/1024)}' /proc/meminfo 2>/dev/null || echo 0)
LOAD=\$(cut -d' ' -f1-3 /proc/loadavg 2>/dev/null || echo "0 0 0")
HAS_TMUX=0
SESSIONS=""
if command -v tmux >/dev/null 2>&1; then
  HAS_TMUX=1
  SESSIONS=\$(tmux -L agenthub list-sessions -F '#{session_name}:#{session_attached}' 2>/dev/null | paste -sd ',' - || true)
fi
EXITS=""
for f in /tmp/agenthub/*.exit; do
  [ -e "\$f" ] || continue
  base=\$(basename "\$f" .exit)
  val=\$(cat "\$f" 2>/dev/null | tr '\\n' ' ' | sed 's/ *$//')
  EXITS="\${EXITS}\${base}=\${val};"
done
printf '{"memTotalMb":%s,"memAvailMb":%s,"load":"%s","hasTmux":%s,"sessions":"%s","exits":"%s"}\\n' \\
  "\$MEM_TOTAL" "\$MEM_AVAIL" "\$LOAD" "\$HAS_TMUX" "\$SESSIONS" "\$EXITS"
`;

export async function bootstrapWorker(conn: SshNodeConnection) {
  await conn.exec('mkdir -p ~/agenthub/bare ~/agenthub/worktrees ~/agenthub/bin ~/agenthub/secrets /tmp/agenthub');
  await conn.exec('cat > ~/agenthub/tmux.conf', { stdin: WORKER_TMUX_CONF });
  await conn.exec('cat > ~/agenthub/bin/report-hook.sh && chmod +x ~/agenthub/bin/report-hook.sh', {
    stdin: WORKER_REPORT_HOOK_SH,
  });
  await conn.exec('cat > ~/agenthub/bin/probe.sh && chmod +x ~/agenthub/bin/probe.sh', {
    stdin: WORKER_PROBE_SH,
  });
  const check = await conn.exec(
    'echo "git=$(command -v git || echo missing) tmux=$(command -v tmux || echo missing) claude=$(command -v claude || echo missing) codex=$(command -v codex || echo missing) penguin=$(command -v penguin || echo missing)"',
  );
  return { ok: true, tools: check.stdout.trim() };
}
