param()

$ErrorActionPreference = 'Stop'

function Get-EnvValue {
  param(
    [Parameter(Mandatory = $true)][string]$Name,
    [string[]]$Aliases = @()
  )

  foreach ($key in @($Name) + $Aliases) {
    $value = [Environment]::GetEnvironmentVariable($key)
    if ($value -and $value.Trim()) {
      return $value.Trim()
    }
  }

  $allNames = (@($Name) + $Aliases) -join ' / '
  throw "Missing required environment variable: $allNames"
}

function Get-OptionalEnvValue {
  param(
    [Parameter(Mandatory = $true)][string]$Name,
    [string]$Default = ''
  )

  $value = [Environment]::GetEnvironmentVariable($Name)
  if ($value -and $value.Trim()) {
    return $value.Trim()
  }
  return $Default
}

function Convert-ToBool {
  param([string]$Value)
  if (-not $Value) { return $false }
  return @('1', 'true', 'yes', 'y', 'on') -contains $Value.Trim().ToLowerInvariant()
}

function Find-WinScp {
  $cmd = Get-Command 'WinSCP.com' -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }

  $candidates = @()
  $programFiles = [Environment]::GetEnvironmentVariable('ProgramFiles')
  $programFilesX86 = [Environment]::GetEnvironmentVariable('ProgramFiles(x86)')
  if ($programFiles) { $candidates += (Join-Path $programFiles 'WinSCP\WinSCP.com') }
  if ($programFilesX86) { $candidates += (Join-Path $programFilesX86 'WinSCP\WinSCP.com') }

  foreach ($candidate in $candidates) {
    if (Test-Path -LiteralPath $candidate) { return $candidate }
  }

  return $null
}

function Escape-WinScpUrlPart {
  param([Parameter(Mandatory = $true)][string]$Value)
  return [System.Uri]::EscapeDataString($Value)
}

function Escape-WinScpCommandPath {
  param([Parameter(Mandatory = $true)][string]$Value)
  return $Value.Replace('"', '""')
}

$repoRoot = Resolve-Path (Join-Path $PSScriptRoot '..')
$distDir = Get-OptionalEnvValue -Name 'DEPLOY_DIST_DIR' -Default 'dist'
$localDist = Join-Path $repoRoot $distDir
if (-not (Test-Path -LiteralPath $localDist -PathType Container)) {
  throw "Local dist directory not found: $localDist. Run npm.cmd run build first, or set DEPLOY_DIST_DIR."
}

$hostName = Get-EnvValue -Name 'DEPLOY_HOST' -Aliases @('DEPLOY_IP')
$userName = Get-EnvValue -Name 'DEPLOY_USER' -Aliases @('DEPLOY_USERNAME')
$password = Get-EnvValue -Name 'DEPLOY_PASSWORD' -Aliases @('DEPLOY_PASS')
$remoteDir = Get-EnvValue -Name 'DEPLOY_REMOTE_DIR' -Aliases @('DEPLOY_PATH', 'DEPLOY_TARGET_DIR')
$portRaw = Get-OptionalEnvValue -Name 'DEPLOY_PORT' -Default '22'
$hostKey = Get-OptionalEnvValue -Name 'DEPLOY_HOSTKEY'
$cleanRemote = Convert-ToBool (Get-OptionalEnvValue -Name 'DEPLOY_CLEAN_REMOTE')

$port = 22
if (-not [int]::TryParse($portRaw, [ref]$port) -or $port -le 0) {
  throw "DEPLOY_PORT must be a positive integer. Current value: $portRaw"
}

$winScp = Find-WinScp
if (-not $winScp) {
  throw @(
    'WinSCP.com was not found. Password-based SFTP upload needs WinSCP on Windows.',
    'Install WinSCP and ensure WinSCP.com is in PATH, or install it to the default Program Files location.',
    'Required env: DEPLOY_HOST(or DEPLOY_IP), DEPLOY_USER, DEPLOY_PASSWORD, DEPLOY_REMOTE_DIR.',
    'Optional env: DEPLOY_PORT, DEPLOY_HOSTKEY, DEPLOY_DIST_DIR, DEPLOY_CLEAN_REMOTE=true.'
  ) -join [Environment]::NewLine
}

$encodedUser = Escape-WinScpUrlPart $userName
$encodedPassword = Escape-WinScpUrlPart $password
$encodedHost = Escape-WinScpUrlPart $hostName
$sessionUrl = "sftp://${encodedUser}:${encodedPassword}@${encodedHost}:$port/"
$safeRemoteDir = Escape-WinScpCommandPath $remoteDir
$safeLocalDist = Escape-WinScpCommandPath (Resolve-Path -LiteralPath $localDist)
$hostKeyArg = if ($hostKey) { "-hostkey=`"$($hostKey.Replace('"', '""'))`"" } else { '-hostkey=*' }

if (-not $hostKey) {
  Write-Warning 'DEPLOY_HOSTKEY is not set; WinSCP will accept any host key for this deployment.'
}

$scriptPath = Join-Path ([System.IO.Path]::GetTempPath()) ("rp-agent-winscp-{0}.txt" -f ([guid]::NewGuid().ToString('N')))
$logPath = Join-Path ([System.IO.Path]::GetTempPath()) ("rp-agent-winscp-{0}.log" -f ([guid]::NewGuid().ToString('N')))

try {
  $commands = @(
    'option batch abort',
    'option confirm off',
    "open $sessionUrl $hostKeyArg",
    'option batch continue',
    'option batch abort'
  )

  if ($cleanRemote) {
    $commands += "synchronize remote -delete `"$safeLocalDist`" `"$safeRemoteDir`""
  } else {
    $commands += "put -transfer=binary `"$safeLocalDist\*`" `"$safeRemoteDir/`""
  }

  $commands += @('close', 'exit')
  Set-Content -LiteralPath $scriptPath -Value $commands -Encoding UTF8

  Write-Host "Uploading '$localDist' to ${userName}@${hostName}:$remoteDir"
  if ($cleanRemote) {
    Write-Host 'Mode: synchronize remote with delete'
  } else {
    Write-Host 'Mode: upload/overwrite dist contents'
  }

  & $winScp /ini=nul /script="$scriptPath" /log="$logPath"
  if ($LASTEXITCODE -ne 0) {
    throw "WinSCP upload failed with exit code $LASTEXITCODE. Log: $logPath"
  }

  Write-Host 'Deploy completed.'
} finally {
  if (Test-Path -LiteralPath $scriptPath) {
    Remove-Item -LiteralPath $scriptPath -Force -ErrorAction SilentlyContinue
  }
  if (Test-Path -LiteralPath $logPath) {
    Remove-Item -LiteralPath $logPath -Force -ErrorAction SilentlyContinue
  }
}
