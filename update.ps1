# Rebuilds Conjunct from this folder and installs it over the current copy.
# The running app is only closed after the dependencies, tests and build have all succeeded.
# Plain ASCII on purpose: Windows PowerShell 5.1 misreads other characters in a file like this.
param(
  [string]$AppExe = '',
  [switch]$BuildOnly   # stop before touching the installed app
)
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$cache = Join-Path $root '.cache'
$log = Join-Path $cache 'update.log'
$backup = ''
$closed = $false
$mutex = $null
$owned = $false
$failed = $false

function Step([string]$text) { Write-Host ''; Write-Host "== $text" -ForegroundColor Green }
function Run([string]$what, [scriptblock]$do) {
  Step $what
  $global:LASTEXITCODE = 0
  & $do
  if ($LASTEXITCODE -ne 0) { throw "$what failed (code $LASTEXITCODE). The details are above." }
}
function Get-App([string]$exe) {
  Get-Process | Where-Object { try { $_.Path -and ($_.Path -ieq $exe) } catch { $false } }
}

try {
  $Host.UI.RawUI.WindowTitle = 'Updating Conjunct'
  New-Item -ItemType Directory -Force (Join-Path $cache 'tmp') | Out-Null
  try { Start-Transcript -Path $log -Force | Out-Null } catch { }

  $mutex = New-Object System.Threading.Mutex($false, 'Local\ConjunctUpdate')
  try { $owned = $mutex.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $owned = $true }
  if (-not $owned) { throw 'Another Conjunct update is already running.' }

  # Same caches as dev.env.sh: everything heavy stays beside the source.
  $env:CARGO_HOME = "$cache\cargo"
  $env:CARGO_TARGET_DIR = "$root\target"
  $env:CARGO_BUILD_JOBS = '5'
  $env:BUN_INSTALL_CACHE_DIR = "$cache\bun"
  $env:TEMP = "$cache\tmp"
  $env:TMP = "$cache\tmp"
  $env:PATH = "$env:USERPROFILE\.cargo\bin;$env:USERPROFILE\.bun\bin;$env:PATH"
  foreach ($tool in 'bun', 'cargo') {
    if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { throw "$tool is not installed, so the app cannot be built." }
  }

  # Find the installed copy.
  if (-not $AppExe) {
    $keys = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*' -ErrorAction SilentlyContinue |
      Where-Object { $_.PSObject.Properties['DisplayName'] -and $_.DisplayName -eq 'Conjunct' -and $_.PSObject.Properties['InstallLocation'] }
    foreach ($k in $keys) { $AppExe = Join-Path ([string]$k.InstallLocation).Trim('"') 'conjunct.exe' }
  }
  if (-not $AppExe) { $AppExe = Join-Path $env:LOCALAPPDATA 'Conjunct\conjunct.exe' }
  $AppExe = [IO.Path]::GetFullPath($AppExe)
  $dir = Split-Path $AppExe -Parent

  Set-Location $root
  $began = Get-Date
  Run 'Installing dependencies' { bun install }
  $tests = Get-ChildItem (Join-Path $root 'src') -Recurse -File | Where-Object { $_.Name -match '\.(test|spec)\.tsx?$' }
  if ($tests) { Run 'Testing the interface' { bun test src } }
  Run 'Testing the shared core' { cargo test --manifest-path "$root\core\Cargo.toml" }
  Run 'Testing the core' { cargo test --manifest-path "$root\src-tauri\Cargo.toml" }
  Run 'Building the app (this takes a few minutes)' { bun run tauri build --bundles nsis }

  $setup = Get-ChildItem "$root\target\release\bundle\nsis\*-setup.exe" -ErrorAction SilentlyContinue |
    Where-Object { $_.LastWriteTime -ge $began } | Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if (-not $setup) { throw 'The build finished but made no installer.' }
  Write-Host "Built $($setup.FullName)"

  if (-not $BuildOnly) {
    $letter = [IO.Path]::GetPathRoot($dir)
    $free = (New-Object IO.DriveInfo $letter).AvailableFreeSpace
    if ($free -lt 200MB) { throw "Drive $letter has only $([math]::Round($free / 1MB)) MB free. Free up about 200 MB, then update again." }
    if (Test-Path -LiteralPath $AppExe) {
      $backup = Join-Path $cache 'previous-conjunct.exe'
      Copy-Item -LiteralPath $AppExe $backup -Force
    }

    Step 'Closing Conjunct'
    $closed = $true
    Get-App $AppExe | ForEach-Object { [void]$_.CloseMainWindow() }
    $until = (Get-Date).AddSeconds(10)
    while ((Get-App $AppExe) -and ((Get-Date) -lt $until)) { Start-Sleep -Milliseconds 250 }
    Get-App $AppExe | Stop-Process -Force
    Start-Sleep -Milliseconds 500

    Step 'Installing'
    # /D must come last and must not be quoted, even when the folder has spaces.
    $p = Start-Process -FilePath $setup.FullName -ArgumentList "/S /D=$dir" -Wait -PassThru
    if ($p.ExitCode -ne 0) { throw "The installer stopped with code $($p.ExitCode)." }
    if (-not (Test-Path -LiteralPath $AppExe)) { throw "The installer finished but $AppExe is missing." }

    Step 'Starting the new version'
    Start-Process -FilePath $AppExe -WorkingDirectory $dir
  }
  Write-Host ''
  Write-Host 'Done.' -ForegroundColor Green
} catch {
  $failed = $true
  Write-Host ''
  Write-Host 'The update did not finish.' -ForegroundColor Red
  Write-Host $_.Exception.Message -ForegroundColor Red
  if ($closed) {
    # The installer may have stopped halfway: put the previous program back.
    try {
      if ($backup) { Copy-Item -LiteralPath $backup $AppExe -Force }
      if (Test-Path -LiteralPath $AppExe) { Start-Process -FilePath $AppExe -WorkingDirectory (Split-Path $AppExe -Parent) }
      Write-Host 'Your previous version was put back and started again.'
    } catch { Write-Host "The previous version could not be put back: $($_.Exception.Message)" -ForegroundColor Red }
  } else {
    Write-Host 'Your current version was not changed.'
  }
  Write-Host "A copy of this text is in $log"
} finally {
  if ($owned) { $mutex.ReleaseMutex() }
  try { Stop-Transcript | Out-Null } catch { }
}
if ($failed) {
  try { [void](Read-Host 'Press Enter to close this window') } catch { }
  exit 1
}
if (-not $BuildOnly) { Start-Sleep -Seconds 3 }
