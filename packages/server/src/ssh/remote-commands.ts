import type { AgentType, NodeRecord, SlashCommandOption } from '@agenthub/shared';
import type { SshNodeConnection } from './node-pool.js';
import { encodePowerShell, extractMarkedJson, isWindowsNode, psSingleQuote } from './windows-ps.js';

export const OVIS_BUILTIN_COMMANDS: SlashCommandOption[] = [
  { name: '/clear', label: '重置当前会话上下文', category: 'ovis' },
  { name: '/rename', label: '重命名当前对话', category: 'ovis', argsHint: '<新标题>', insertOnly: true },
  { name: '/cwd', label: '切换工作目录', category: 'ovis', argsHint: '<目录路径>', insertOnly: true },
  { name: '/model', label: '切换当前模型', category: 'ovis', argsHint: '<模型ID>', insertOnly: true },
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

async function runPosixPython<T>(conn: SshNodeConnection, script: string, timeoutMs = 10_000): Promise<T | null> {
  const b64 = Buffer.from(script, 'utf8').toString('base64');
  const cmd = `python3 -c "import base64;exec(base64.b64decode('${b64}').decode('utf-8'))"`;
  const res = await conn.exec(cmd, { timeoutMs });
  return extractMarkedJson<T>(res.stdout);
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
      const py = `
import os, json, re
home = os.path.expanduser('~')
cwd_raw = ${JSON.stringify(cwd || '~')}
cwd = os.path.expanduser(cwd_raw) if cwd_raw else home
agent = ${JSON.stringify(agent)}
out = []

def extract_desc(path):
    try:
        with open(path, 'r', encoding='utf-8', errors='replace') as fp:
            for i, line in enumerate(fp):
                if i > 14: break
                t = line.strip()
                m = re.match(r'^description:\\s*(.+)$', t, re.I)
                if m:
                    return m.group(1).strip().strip('"\\' ')[:60]
                if t and not t.startswith('---') and not t.lower().startswith('name:'):
                    return t.lstrip('# ').strip()[:60]
    except Exception:
        pass
    return ''

def scan_md(d, cat):
    if not os.path.isdir(d): return
    for fn in sorted(os.listdir(d))[:35]:
        if not fn.endswith('.md'): continue
        p = os.path.join(d, fn)
        if not os.path.isfile(p): continue
        stem = os.path.splitext(fn)[0]
        out.append({'name': '/' + stem, 'label': extract_desc(p) or stem, 'category': cat, 'sourcePath': p})

def scan_skills(d):
    if not os.path.isdir(d): return
    for dn in sorted(os.listdir(d))[:35]:
        sf = os.path.join(d, dn, 'SKILL.md')
        if os.path.isfile(sf):
            out.append({'name': '/' + dn, 'label': extract_desc(sf) or dn, 'category': 'skill', 'sourcePath': sf})

if agent == 'claude':
    scan_md(os.path.join(home, '.claude', 'commands'), 'custom')
    scan_md(os.path.join(cwd, '.claude', 'commands'), 'custom')
    scan_skills(os.path.join(home, '.claude', 'skills'))
    scan_skills(os.path.join(home, '.agents', 'skills'))
elif agent == 'codex':
    scan_md(os.path.join(home, '.codex', 'prompts'), 'custom')
    scan_skills(os.path.join(home, '.codex', 'skills'))
    scan_skills(os.path.join(home, '.agents', 'skills'))
elif agent == 'agy':
    scan_skills(os.path.join(home, '.agents', 'skills'))
    scan_skills(os.path.join(home, '.gemini', 'antigravity-cli', 'skills'))
else:
    scan_skills(os.path.join(home, '.agents', 'skills'))

print('AGENTHUB_JSON:' + json.dumps({'items': out}, ensure_ascii=False))
`;
      const parsed = await runPosixPython<{ items?: RawDiscoveredCmd[] }>(conn, py, 10_000);
      rawItems = Array.isArray(parsed?.items) ? parsed.items : [];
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

  // Discovered custom command or skill file on that node
  const matchedCustom = customCommands?.find((c) => c.name.toLowerCase() === cmd && c.sourcePath);
  if (matchedCustom?.sourcePath) {
    if (matchedCustom.category === 'skill') {
      return `请先读取并严格遵循技能文件 \`${matchedCustom.sourcePath}\` 中的说明来完成任务。${extra ? `\n\n用户需求：\n${extra}` : ''}`;
    }
    return `请先读取自定义命令模板文件 \`${matchedCustom.sourcePath}\`，并按其中的要求执行。${extra ? `\n\n附加参数：\n${extra}` : ''}`;
  }

  return rawPrompt;
}
