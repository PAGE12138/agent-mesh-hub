import type { AgentType, NodeRecord, SlashCommandOption } from '@agenthub/shared';
import type { SshNodeConnection } from './node-pool.js';
import { encodePowerShell, extractMarkedJson, isWindowsNode, psSingleQuote } from './windows-ps.js';

export const OVIS_BUILTIN_COMMANDS: SlashCommandOption[] = [
  { name: '/clear', label: '重置当前会话上下文', category: 'ovis' },
  { name: '/rename', label: '重命名当前对话', category: 'ovis', argsHint: '<新标题>', insertOnly: true },
  { name: '/cwd', label: '切换工作目录', category: 'ovis', argsHint: '<目录路径>', insertOnly: true },
  { name: '/model', label: '切换当前模型', category: 'ovis', argsHint: '<模型ID>', insertOnly: true },
  { name: '/goal', label: '发送本次任务的明确目标', category: 'ovis', argsHint: '<目标>', insertOnly: true },
  { name: '/mode', label: '切换自动执行 / 需要审批', category: 'ovis' },
  { name: '/export', label: '导出当前对话为 Markdown', category: 'ovis' },
  { name: '/history', label: '打开历史对话导入', category: 'ovis' },
];

export const AGENT_NATIVE_COMMANDS: Record<AgentType, SlashCommandOption[]> = {
  claude: [
    { name: '/compact', label: '压缩当前会话上下文', category: 'native' },
    { name: '/review', label: '审查当前代码改动与潜在问题', category: 'native' },
    { name: '/plan', label: '先输出实现方案再动手', category: 'native', argsHint: '[任务]', insertOnly: true },
    { name: '/init', label: '分析仓库并生成 CLAUDE.md', category: 'native' },
    { name: '/cost', label: '总结当前任务进度与开销', category: 'native' },
  ],
  codex: [
    { name: '/parallel', label: '让 Codex 分派并行子对话', category: 'ovis', argsHint: '[--commit] <目标>', insertOnly: true },
    { name: '/review', label: '审查当前工作区改动与风险', category: 'native' },
    { name: '/diff', label: '查看并总结当前 Git Diff', category: 'native' },
    { name: '/status', label: '检查仓库分支与环境状态', category: 'native' },
    { name: '/plan', label: '先给出分步实施方案', category: 'native', argsHint: '[任务]', insertOnly: true },
    { name: '/compact', label: '总结并精简当前上下文要点', category: 'native' },
  ],
  agy: [
    { name: '/plan', label: '先制定详细实施方案', category: 'native', argsHint: '[任务]', insertOnly: true },
    { name: '/review', label: '审查当前改动与边界条件', category: 'native' },
    { name: '/diff', label: '分析当前工作区代码变更', category: 'native' },
    { name: '/compact', label: '提炼当前会话关键上下文', category: 'native' },
  ],
  penguin: [
    { name: '/plan', label: '先输出分步计划再执行', category: 'native', argsHint: '[任务]', insertOnly: true },
    { name: '/review', label: '审查当前工作区代码改动', category: 'native' },
    { name: '/status', label: '检查当前工作区与运行状态', category: 'native' },
    { name: '/compact', label: '压缩当前会话上下文', category: 'native' },
  ],
};

function encodeWinUtf8Ps(script: string): string {
  const compact = script
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .join('\n');
  const full = `$ProgressPreference='SilentlyContinue'\n[Console]::OutputEncoding=[Text.Encoding]::UTF8\n$OutputEncoding=[Text.Encoding]::UTF8\n${compact}`;
  return encodePowerShell(full, false);
}

async function runPosixCommandScan(
  conn: SshNodeConnection,
  agent: AgentType,
  cwd: string,
  timeoutMs = 8000,
): Promise<RawDiscoveredCmd[]> {
  const safeCwd = cwd && cwd !== '~' ? `'${cwd.replace(/'/g, `'\\''`)}'` : '"$HOME"';
  // Pure POSIX sh scanner (zero python3 startup -> immune to [gpu-queue] GPU allocation wait!)
  const script = [
    `H="$HOME"; C=${safeCwd}; [ -d "$C" ] || C="$H"`,
    `scan_md() { d="$1"; cat="$2"; [ -d "$d" ] || return 0; i=0; for f in "$d"/*.md; do [ -f "$f" ] || continue; i=$((i+1)); [ "$i" -le 35 ] || break; b=$(basename "$f" .md); desc=$(sed -n '1,15p' "$f" 2>/dev/null | awk 'tolower($0) ~ /^description:[[:space:]]*/ { sub(/^[^:]*:[[:space:]]*/, ""); gsub(/^["'\'' ]+|["'\'' ]+$/, ""); print; exit }'); if [ -z "$desc" ]; then desc=$(sed -n '1,15p' "$f" 2>/dev/null | awk '!/^---/ && tolower($0) !~ /^name:/ && NF { sub(/^#+[[:space:]]*/, ""); print; exit }'); fi; desc=$(printf '%s' "$desc" | tr '\\t\\r\\n' '   ' | cut -c1-60); printf 'CMD\\t%s\\t/%s\\t%s\\t%s\\n' "$cat" "$b" "\${desc:-$b}" "$f"; done; }`,
    `scan_sk() { d="$1"; [ -d "$d" ] || return 0; i=0; for sd in "$d"/*; do sf="$sd/SKILL.md"; [ -f "$sf" ] || continue; i=$((i+1)); [ "$i" -le 35 ] || break; b=$(basename "$sd"); desc=$(sed -n '1,15p' "$sf" 2>/dev/null | awk 'tolower($0) ~ /^description:[[:space:]]*/ { sub(/^[^:]*:[[:space:]]*/, ""); gsub(/^["'\'' ]+|["'\'' ]+$/, ""); print; exit }'); desc=$(printf '%s' "$desc" | tr '\\t\\r\\n' '   ' | cut -c1-60); printf 'CMD\\tskill\\t/%s\\t%s\\t%s\\n' "$b" "\${desc:-$b}" "$sf"; done; }`,
    agent === 'claude'
      ? `scan_md "$H/.claude/commands" custom; scan_md "$C/.claude/commands" custom; scan_sk "$H/.claude/skills"; scan_sk "$H/.agents/skills"`
      : agent === 'codex'
        ? `scan_md "$H/.codex/prompts" custom; scan_sk "$H/.codex/skills"; scan_sk "$H/.agents/skills"`
        : agent === 'agy'
          ? `scan_sk "$H/.agents/skills"; scan_sk "$H/.gemini/antigravity-cli/skills"`
          : `scan_sk "$H/.agents/skills"`,
  ].join('; ');
  const res = await conn.exec(script, { timeoutMs });
  const items: RawDiscoveredCmd[] = [];
  for (const line of res.stdout.split(/\r?\n/)) {
    if (!line.startsWith('CMD\t')) continue;
    const parts = line.split('\t');
    if (parts.length < 5) continue;
    items.push({
      category: parts[1] === 'skill' ? 'skill' : 'custom',
      name: parts[2],
      label: parts[3],
      sourcePath: parts[4],
    });
  }
  return items;
}

interface RawDiscoveredCmd {
  name?: string;
  label?: string;
  category?: 'custom' | 'skill';
  sourcePath?: string;
}

/**
 * Discover custom slash commands, prompts, and skills installed on a remote node for a given agent.
 * Always returns Ovis built-ins + agent native commands + any discovered remote custom commands/skills.
 */
export async function discoverRemoteSlashCommands(
  node: NodeRecord,
  agent: AgentType,
  conn: SshNodeConnection,
  cwd = '~',
): Promise<SlashCommandOption[]> {
  const base: SlashCommandOption[] = [
    ...(AGENT_NATIVE_COMMANDS[agent] || []),
    ...OVIS_BUILTIN_COMMANDS,
  ];
  const seen = new Set(base.map((c) => c.name.toLowerCase()));
  const discovered: SlashCommandOption[] = [];

  try {
    let rawItems: RawDiscoveredCmd[] = [];
    if (isWindowsNode(node)) {
      const ps = `
$homeDir = $env:USERPROFILE
$cwd = ${psSingleQuote(cwd || '~')}
if ($cwd -eq '~' -or -not $cwd) { $cwd = $homeDir }
elseif ($cwd.StartsWith('~/') -or $cwd.StartsWith('~\\')) { $cwd = Join-Path $homeDir $cwd.Substring(2) }
$agent = ${psSingleQuote(agent)}
$out = New-Object System.Collections.ArrayList
function Add-MdDir($dir, $cat) {
  if (-not (Test-Path -LiteralPath $dir -PathType Container)) { return }
  foreach ($f in (Get-ChildItem -LiteralPath $dir -Filter '*.md' -File -ErrorAction SilentlyContinue | Select-Object -First 30)) {
    $n = '/' + [System.IO.Path]::GetFileNameWithoutExtension($f.Name)
    $lbl = ''
    try {
      foreach ($l in ([System.IO.File]::ReadLines($f.FullName, [Text.Encoding]::UTF8) | Select-Object -First 8)) {
        $t = $l.Trim()
        if ($t -match '^description:\\s*(.+)$') { $lbl = $Matches[1].Trim('"', "'", ' '); break }
        if ($t -and -not $t.StartsWith('---') -and -not $t.StartsWith('name:')) { $lbl = $t.TrimStart('#',' '); break }
      }
    } catch {}
    [void]$out.Add(@{ name = $n; label = $lbl.Substring(0, [Math]::Min(60, $lbl.Length)); category = $cat; sourcePath = $f.FullName })
  }
}
function Add-SkillDir($dir) {
  if (-not (Test-Path -LiteralPath $dir -PathType Container)) { return }
  foreach ($d in (Get-ChildItem -LiteralPath $dir -Directory -ErrorAction SilentlyContinue | Select-Object -First 30)) {
    $sf = Join-Path $d.FullName 'SKILL.md'
    if (-not (Test-Path -LiteralPath $sf)) { continue }
    $n = '/' + $d.Name
    $lbl = ''
    try {
      foreach ($l in ([System.IO.File]::ReadLines($sf, [Text.Encoding]::UTF8) | Select-Object -First 12)) {
        $t = $l.Trim()
        if ($t -match '^description:\\s*(.+)$') { $lbl = $Matches[1].Trim('"', "'", ' '); break }
      }
    } catch {}
    [void]$out.Add(@{ name = $n; label = $lbl.Substring(0, [Math]::Min(60, $lbl.Length)); category = 'skill'; sourcePath = $sf })
  }
}
if ($agent -eq 'claude') {
  Add-MdDir (Join-Path $homeDir '.claude\\commands') 'custom'
  Add-MdDir (Join-Path $cwd '.claude\\commands') 'custom'
  Add-SkillDir (Join-Path $homeDir '.claude\\skills')
  Add-SkillDir (Join-Path $homeDir '.agents\\skills')
} elseif ($agent -eq 'codex') {
  Add-MdDir (Join-Path $homeDir '.codex\\prompts') 'custom'
  Add-SkillDir (Join-Path $homeDir '.codex\\skills')
  Add-SkillDir (Join-Path $homeDir '.agents\\skills')
} elseif ($agent -eq 'agy') {
  Add-SkillDir (Join-Path $homeDir '.agents\\skills')
  Add-SkillDir (Join-Path $homeDir '.gemini\\antigravity-cli\\skills')
} else {
  Add-SkillDir (Join-Path $homeDir '.agents\\skills')
}
Write-Output ('AGENTHUB_JSON:' + (@{ items = @($out) } | ConvertTo-Json -Depth 4 -Compress))
`;
      const res = await conn.exec(encodeWinUtf8Ps(ps), { timeoutMs: 10_000 });
      const parsed = extractMarkedJson<{ items?: RawDiscoveredCmd[] }>(res.stdout);
      rawItems = Array.isArray(parsed?.items) ? parsed.items : [];
    } else {
      rawItems = await runPosixCommandScan(conn, agent, cwd || '~', 8000);
    }

    for (const item of rawItems) {
      const name = String(item.name || '').trim();
      if (!name.startsWith('/') || name.length < 2) continue;
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      discovered.push({
        name,
        label: String(item.label || name.slice(1)).trim() || name.slice(1),
        category: item.category === 'skill' ? 'skill' : 'custom',
        sourcePath: typeof item.sourcePath === 'string' ? item.sourcePath : undefined,
      });
    }
  } catch {
    // Gracefully return built-in + native commands even if remote scan fails
  }

  return [
    ...(AGENT_NATIVE_COMMANDS[agent] || []),
    ...discovered,
    ...OVIS_BUILTIN_COMMANDS,
  ];
}

/**
 * Expand a leading `/command [args]` into an effective prompt for headless CLI agents.
 * - For `claude`, `/compact` and `/init` can be passed natively; other slash commands & custom files expand cleanly.
 * - For `codex` / `agy` / `penguin`, headless mode does not interpret TUI slash commands, so expanding ensures 100% reliable execution.
 */
export function expandSlashCommandPrompt(
  agent: AgentType,
  rawPrompt: string,
  customCommands?: SlashCommandOption[],
): string {
  const trimmed = rawPrompt.trim();
  const match = trimmed.match(/^(\/[a-zA-Z0-9._-]+)(?:\s+([\s\S]*))?$/);
  if (!match) return rawPrompt;

  const cmd = match[1].toLowerCase();
  const extra = (match[2] || '').trim();
  const extraSuffix = extra ? `\n\n补充要求：\n${extra}` : '';

  if (agent === 'codex' && cmd === '/parallel') {
    const commit = /^--commit(?:\s|$)/.test(extra);
    const goal = extra.replace(/^--commit(?:\s+|$)/, '').trim();
    if (!goal) return '请让用户补充并行任务目标，不要执行任务。';
    return [
      '请使用 Codex 原生子 Agent 工具并行完成下方目标。先读仓库 AGENTS.md、PROJECT_STATUS.md 和 HANDOFF.md（如存在），再拆分 2–3 个互不依赖的子任务。没有工具或无法拆分时说明原因，不要模拟子会话。',
      '每个子对话只做一个任务，明确目标、允许改动范围、验证命令和验收标准。只在当前环境执行，不跨设备。并行写入前为每个任务准备独立 Git worktree 与分支并核对路径；无法隔离时仅并行只读工作。不要覆盖已有修改。',
      '让子对话同样遵循仓库规则。接近交接阈值时，写入本任务独立目录的五段式 HANDOFF.md 后停下并报告 handoff。主控核对交接与工作目录后，为此任务新开子对话读取 HANDOFF.md 继续，最多续接两次，不得与前任同时写入。',
      commit ? '允许每个已验证的功能在对应独立分支上仅提交本任务文件，报告真实提交号。' : '本次不提交 Git。',
      '禁止自动合并、推送、部署或重启。等待各子对话返回摘要、分支与目录、改动文件、验证结果、提交号（若有）和未完成项，主对话逐项核对后汇总给我。',
      `任务目标：\n${goal}`,
    ].join('\n');
  }

  // Claude Code handles `/compact` natively even in `-p --resume`
  if (agent === 'claude' && cmd === '/compact') {
    return trimmed;
  }

  if (cmd === '/review') {
    return `请审查当前工作区的最近代码变更（先检查 git status / git diff），重点指出潜在 Bug、边界问题、性能或安全隐患，并给出简洁可执行的修改建议。${extraSuffix}`;
  }
  if (cmd === '/diff') {
    return `请检查当前工作区的 git status 和 git diff，按文件结构化总结本次改动要点与影响范围。${extraSuffix}`;
  }
  if (cmd === '/status') {
    return `请检查当前工作区目录、Git 分支与变更状态、以及相关运行服务状态，给出简明汇总。${extraSuffix}`;
  }
  if (cmd === '/plan') {
    return `在修改任何文件之前，请先分析现状并给出一份清晰、可执行的分步实施方案（明确涉及的文件与验证方式），等待我确认后再执行。${extraSuffix}`;
  }
  if (cmd === '/init') {
    return `请分析当前项目结构、技术栈与构建命令，检查并生成或更新项目根目录的 CLAUDE.md / AGENTS.md 协作文档。${extraSuffix}`;
  }
  if (cmd === '/cost') {
    return `请简要汇报当前会话已完成的工作项、改动文件清单以及下一步建议。${extraSuffix}`;
  }
  if (cmd === '/compact') {
    return `请把我们当前会话到目前为止的核心目标、已完成改动、关键路径和待办事项压缩提炼成一份简短清晰的状态备忘，方便后续继续。${extraSuffix}`;
  }

  // Discovered custom command or skill file on that node (hub:// central skills are synced & expanded with exact remote paths in agent-runner)
  const matchedCustom = customCommands?.find(
    (c) => c.name.toLowerCase() === cmd && c.sourcePath && !c.sourcePath.startsWith('hub://'),
  );
  if (matchedCustom?.sourcePath) {
    if (matchedCustom.category === 'skill') {
      return `请先读取并严格遵循技能文件 \`${matchedCustom.sourcePath}\` 中的说明来完成任务。${extra ? `\n\n用户需求：\n${extra}` : ''}`;
    }
    return `请先读取自定义命令模板文件 \`${matchedCustom.sourcePath}\`，并按其中的要求执行。${extra ? `\n\n附加参数：\n${extra}` : ''}`;
  }

  return rawPrompt;
}
