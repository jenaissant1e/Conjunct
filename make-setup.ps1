# Builds the app, then the branded setup window that carries it. Result: release\Conjunct Setup.exe
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot; $cache = "$root\.cache"
$env:CARGO_HOME = "$cache\cargo"; $env:CARGO_TARGET_DIR = "$root\target"; $env:CARGO_BUILD_JOBS = '5'
$env:BUN_INSTALL_CACHE_DIR = "$cache\bun"; $env:TEMP = "$cache\tmp"; $env:TMP = "$cache\tmp"
$env:PATH = "$env:USERPROFILE\.cargo\bin;$env:USERPROFILE\.bun\bin;$env:PATH"
# Nothing about this PC (folders, user name) may end up in the program.
$slash = $root -replace '\\', '/'
# Later rules win, so the cache rules come after the folder that contains it. Encoded form: the folder may have spaces.
$env:CARGO_ENCODED_RUSTFLAGS = @("--remap-path-prefix=$root=app", "--remap-path-prefix=$slash=app", "--remap-path-prefix=$cache\cargo=cargo", "--remap-path-prefix=$slash/.cache/cargo=cargo") -join [char]0x1f
$env:CL = "-d1trimfile:$cache\cargo\"
New-Item -ItemType Directory -Force "$cache\tmp" | Out-Null
function Check([string]$what) { if ($LASTEXITCODE -ne 0) { throw "$what failed (code $LASTEXITCODE)." } }
Set-Location $root
$version = (Get-Content src-tauri\tauri.conf.json -Raw | ConvertFrom-Json).version
if ((Get-Content installer\tauri.conf.json -Raw | ConvertFrom-Json).version -ne $version -or (Get-Content installer\Cargo.toml -Raw) -notmatch "(?m)^version = `"$([regex]::Escape($version))`"") { throw "installer\tauri.conf.json and installer\Cargo.toml must also say version $version." }
& bun install --frozen-lockfile; Check 'Installing packages'
& bun run tauri build --bundles nsis; Check 'Building the app'
$env:VISION_PAYLOAD = "$root\target\release\bundle\nsis\Conjunct_${version}_x64-setup.exe"
$env:VISION_APP_EXE = "$root\target\release\conjunct.exe"
# custom-protocol makes the window use its built-in files instead of a dev server.
& cargo build --release --manifest-path installer\Cargo.toml --features tauri/custom-protocol; Check 'Building the setup window'
New-Item -ItemType Directory -Force release | Out-Null
Copy-Item target\release\conjunct-setup.exe 'release\Conjunct Setup.exe' -Force
Get-Item 'release\Conjunct Setup.exe' | ForEach-Object { '{0}  {1:N1} MB' -f $_.FullName, ($_.Length / 1MB) }
