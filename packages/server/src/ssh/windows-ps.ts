import type { NodeRecord } from '@agenthub/shared';

export const WINDOWS_PS_PREAMBLE = [
  `$ProgressPreference = 'SilentlyContinue'`,
  `$utf8NoBom = New-Object System.Text.UTF8Encoding($false)`,
  `[Console]::OutputEncoding = $utf8NoBom`,
  `[Console]::InputEncoding = $utf8NoBom`,
  `$OutputEncoding = $utf8NoBom`,
  `$extra = @(`,
  `  (Join-Path $env:APPDATA 'npm'),`,
  `  (Join-Path $env:USERPROFILE '.local\\bin'),`,
  `  (Join-Path $env:USERPROFILE '.bun\\bin'),`,
  `  (Join-Path $env:USERPROFILE '.cargo\\bin'),`,
  `  (Join-Path $env:USERPROFILE 'scoop\\shims'),`,
  `  (Join-Path $env:USERPROFILE '.volta\\bin'),`,
  `  (Join-Path $env:LOCALAPPDATA 'pnpm'),`,
  `  (Join-Path $env:ProgramFiles 'nodejs'),`,
  `  (Join-Path $env:USERPROFILE '.penguin\\bin')`,
  `) | Where-Object { $_ -and (Test-Path $_) }`,
  `if ($extra.Count -gt 0) { $env:PATH = ($extra -join ';') + ';' + $env:PATH }`,
].join('\n');

/**
 * Encode a PowerShell script as UTF-16LE Base64 for `-EncodedCommand`.
 * Bypasses all cmd.exe quoting/escaping and Chinese CP936/GBK encoding issues.
 */
export function encodePowerShell(script: string, includePreamble = true): string {
  const full = includePreamble ? `${WINDOWS_PS_PREAMBLE}\n${script}` : script;
  const b64 = Buffer.from(full, 'utf16le').toString('base64');
  return `powershell -NoProfile -NonInteractive -EncodedCommand ${b64}`;
}

export function psSingleQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

export function isWindowsNode(node: Pick<NodeRecord, 'tags'>): boolean {
  return node.tags.includes('windows');
}

export function extractMarkedJson<T>(stdout: string, marker = 'AGENTHUB_JSON:'): T | null {
  for (const rawLine of stdout.split(/\r?\n/)) {
    const idx = rawLine.indexOf(marker);
    if (idx !== -1) {
      const jsonStr = rawLine.slice(idx + marker.length).trim();
      try {
        return JSON.parse(jsonStr) as T;
      } catch {
        continue;
      }
    }
  }
  return null;
}

export const WINDOWS_DISCOVERY_CMD = encodePowerShell(`
$os = Get-CimInstance Win32_OperatingSystem
$total = [int][math]::Round($os.TotalVisibleMemorySize / 1024)
$avail = [int][math]::Round($os.FreePhysicalMemory / 1024)
$cores = if ($env:NUMBER_OF_PROCESSORS) { [int]$env:NUMBER_OF_PROCESSORS } else { 1 }
$gpu = if (Get-Command nvidia-smi -ErrorAction SilentlyContinue) { 1 } else { 0 }
$agents = @()
foreach ($a in @('agy', 'claude', 'codex', 'penguin')) {
  if (Get-Command $a -ErrorAction SilentlyContinue) { $agents += $a }
}
$obj = @{
  hostname = $env:COMPUTERNAME
  memTotalMb = $total
  memAvailMb = $avail
  load = 'win'
  cores = $cores
  hasTmux = 0
  hasGpu = $gpu
  agents = ($agents -join ',')
  os = 'windows'
}
Write-Output ('AGENTHUB_JSON:' + ($obj | ConvertTo-Json -Compress))
`);

export const WINDOWS_PROBE_CMD = encodePowerShell(`
$os = Get-CimInstance Win32_OperatingSystem
$total = [int][math]::Round($os.TotalVisibleMemorySize / 1024)
$avail = [int][math]::Round($os.FreePhysicalMemory / 1024)
$obj = @{
  memTotalMb = $total
  memAvailMb = $avail
  load = 'win'
  cores = [int]$env:NUMBER_OF_PROCESSORS
  hasTmux = 0
}
Write-Output ('AGENTHUB_JSON:' + ($obj | ConvertTo-Json -Compress))
`, false);
