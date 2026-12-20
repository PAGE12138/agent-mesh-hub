$ErrorActionPreference = "Stop"

$RepoUrl = if ($env:AGENTMESH_REPO_URL) { $env:AGENTMESH_REPO_URL } else { "https://github.com/PAGE12138/agent-mesh-hub.git" }
$InstallDir = if ($env:AGENTMESH_DIR) { $env:AGENTMESH_DIR } else { Join-Path $env:USERPROFILE "agent-mesh-hub" }
$HubPort = if ($env:HUB_PORT) { $env:HUB_PORT } else { "8787" }

Write-Host "==> Installing Ovis (agent-mesh-hub) into: $InstallDir" -ForegroundColor Cyan

# 1. Verify git
if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
  Write-Error "git is required. Install via: winget install Git.Git"
  exit 1
}

# 2. Verify Node.js >= 22.13.0 (required for unflagged built-in node:sqlite)
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
$nodeMajor = 0
$nodeMinor = 0
if ($nodeCmd) {
  $nodeVer = (& node -v).TrimStart('v')
  $parts = $nodeVer.Split('.')
  $nodeMajor = [int]$parts[0]
  if ($parts.Length -ge 2) { $nodeMinor = [int]$parts[1] }
}
if ($nodeMajor -lt 22 -or ($nodeMajor -eq 22 -and $nodeMinor -lt 13)) {
  Write-Error "Node.js >= 22.13.0 is required for built-in node:sqlite (found: $(if ($nodeCmd) { & node -v } else { 'not installed' })). Install via: winget install OpenJS.NodeJS.LTS"
  exit 1
}

# 3. Clone or update repository
if (Test-Path (Join-Path $InstallDir ".git")) {
  Write-Host "==> Existing installation found, pulling latest updates..." -ForegroundColor Cyan
  git -C "$InstallDir" pull --ff-only
} else {
  git clone --depth 1 "$RepoUrl" "$InstallDir"
}

Set-Location "$InstallDir"

# 4. Install dependencies & build monorepo
Write-Host "==> Installing dependencies..." -ForegroundColor Cyan
npm install

Write-Host "==> Building shared, server, and web packages..." -ForegroundColor Cyan
npm run build

# 5. Generate portable start.ps1 / stop.ps1
$StopScript = @'
$ErrorActionPreference = "SilentlyContinue"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$PidFile = Join-Path $Root "data\hub.pid"
if (Test-Path $PidFile) {
  $SavedPid = (Get-Content $PidFile -Raw).Trim()
  if ($SavedPid) {
    $TargetId = [int]$SavedPid
    $Proc = Get-Process -Id $TargetId -ErrorAction SilentlyContinue
    if ($Proc) {
      try { [void]$Proc.CloseMainWindow() } catch {}
      $Exited = $Proc.WaitForExit(3000)
      if (-not $Exited) {
        Stop-Process -Id $TargetId -Force -ErrorAction SilentlyContinue
      }
    }
  }
  Remove-Item $PidFile -Force -ErrorAction SilentlyContinue
}
'@
Set-Content -Path (Join-Path $InstallDir "stop.ps1") -Value $StopScript -Encoding UTF8

$StartScript = @'
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$DataDir = if ($env:HUB_DATA_DIR) { $env:HUB_DATA_DIR } else { Join-Path $Root "data" }
$LogsDir = Join-Path $DataDir "logs"
New-Item -ItemType Directory -Force -Path $LogsDir | Out-Null

& (Join-Path $Root "stop.ps1")

# Simple log rotation: rotate logs once they exceed 10 MB
$OutLog = Join-Path $LogsDir "hub.log"
$ErrLog = Join-Path $LogsDir "hub.err.log"
foreach ($lf in @($OutLog, $ErrLog)) {
  if (Test-Path $lf) {
    $len = (Get-Item $lf).Length
    if ($len -gt 10485760) {
      Move-Item -Path $lf -Destination "$lf.1" -Force
    }
  }
}

$Port = if ($env:HUB_PORT) { $env:HUB_PORT } else { "8787" }
$env:HUB_HOST = if ($env:HUB_HOST) { $env:HUB_HOST } else { "0.0.0.0" }
$env:HUB_PORT = $Port
$env:HUB_DATA_DIR = $DataDir

$Entry = Join-Path $Root "packages\server\dist\index.js"
$QuotedEntry = "`"$Entry`""

$Proc = Start-Process -FilePath "node" -ArgumentList $QuotedEntry -WorkingDirectory $Root -RedirectStandardOutput $OutLog -RedirectStandardError $ErrLog -WindowStyle Hidden -PassThru
Set-Content -Path (Join-Path $DataDir "hub.pid") -Value $Proc.Id -Encoding ASCII

for ($i = 0; $i -lt 15; $i++) {
  Start-Sleep -Milliseconds 500
  try {
    $Health = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/health" -TimeoutSec 2
    Write-Host ($Health | ConvertTo-Json -Compress) -ForegroundColor Green
    exit 0
  } catch {}
}

Write-Error "Ovis failed to start. Check $OutLog and $ErrLog"
exit 1
'@
Set-Content -Path (Join-Path $InstallDir "start.ps1") -Value $StartScript -Encoding UTF8

# 6. Start Hub
Write-Host "==> Starting Ovis on port $HubPort..." -ForegroundColor Cyan
$env:HUB_PORT = $HubPort
& (Join-Path $InstallDir "start.ps1")

Write-Host ""
Write-Host "==========================================================" -ForegroundColor Green
Write-Host " Ovis is running!" -ForegroundColor Green
Write-Host " Local URL:  http://127.0.0.1:$HubPort"
Write-Host " Stop:       $InstallDir\stop.ps1"
Write-Host " Restart:    $InstallDir\start.ps1"
Write-Host " Logs:       $InstallDir\data\logs\hub.log"
Write-Host "==========================================================" -ForegroundColor Green
