# Builds AntroStudioSetup.exe on a Windows machine (the release workflow runs this).
#   build-installer.ps1 -ReleaseDir release -Version 0.2.0 -Out installer
# ReleaseDir holds antro-studio.tar.gz, SHA256SUMS and SHA256SUMS.sig from tools/release.ts.
# Needs Node 22 and Inno Setup 6 (ISCC.exe) installed. Downloads Node's official Windows zip and checks it.
param(
  [Parameter(Mandatory)][string]$ReleaseDir,
  [Parameter(Mandatory)][string]$Version,
  [string]$Out = "installer"
)
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
$work = Join-Path $env:RUNNER_TEMP "studio-installer"
if (-not $env:RUNNER_TEMP) { $work = Join-Path ([IO.Path]::GetTempPath()) "studio-installer" }
Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
$stage = Join-Path $work "stage"; $dl = Join-Path $work "downloads"; $nodeOut = Join-Path $work "node"
New-Item -ItemType Directory -Force -Path $stage, $dl, $nodeOut, $Out | Out-Null
$Out = (Resolve-Path $Out).Path
$ReleaseDir = (Resolve-Path $ReleaseDir).Path

# 1. The release code, with its packages installed for Windows.
& "$env:SystemRoot\System32\tar.exe" -xzf (Join-Path $ReleaseDir "antro-studio.tar.gz") -C $stage
if ($LASTEXITCODE -ne 0) { throw "could not unpack the release" }
Push-Location $stage
try { & npm ci --omit=dev --no-audit --no-fund; if ($LASTEXITCODE -ne 0) { throw "npm ci failed" } } finally { Pop-Location }

# 2. The files the studio verifies on first setup.
foreach ($f in "antro-studio.tar.gz", "SHA256SUMS", "SHA256SUMS.sig") { Copy-Item (Join-Path $ReleaseDir $f) $dl }

# 3. A private Node (with npm, which updates use): the newest 22.x official Windows zip, checksum-verified.
$idx = Invoke-RestMethod "https://nodejs.org/dist/index.json"
$pick = $idx | Where-Object { $_.version -like "v22.*" -and $_.files -contains "win-x64-zip" } | Select-Object -First 1
if (-not $pick) { throw "no Node 22 Windows zip found" }
$zipName = "node-$($pick.version)-win-x64.zip"
$zip = Join-Path $work $zipName
Invoke-WebRequest "https://nodejs.org/dist/$($pick.version)/$zipName" -OutFile $zip
$sums = (Invoke-WebRequest "https://nodejs.org/dist/$($pick.version)/SHASUMS256.txt").Content -split "`n"
$want = ($sums | Where-Object { $_ -match "\s$([regex]::Escape($zipName))\s*$" }) -replace "\s.*$", ""
if ((Get-FileHash -Algorithm SHA256 $zip).Hash.ToLower() -ne $want.Trim().ToLower()) { throw "Node download failed its checksum" }
Expand-Archive $zip -DestinationPath $nodeOut
$nodeDir = (Get-ChildItem $nodeOut -Directory | Select-Object -First 1).FullName
Write-Host "Bundling Node $($pick.version)"

# 4. Compile.
$iscc = (Get-Command ISCC.exe -ErrorAction SilentlyContinue).Source
if (-not $iscc) { $iscc = "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe" }
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
& $iscc "/DAppVersion=$Version" "/DStageDir=$stage" "/DNodeDir=$nodeDir" "/DDownloadsDir=$dl" "/DOutDir=$Out" (Join-Path $here "studio.iss")
if ($LASTEXITCODE -ne 0) { throw "Inno Setup failed" }
$exe = Join-Path $Out "AntroStudioSetup.exe"
$hash = (Get-FileHash -Algorithm SHA256 $exe).Hash.ToLower()
"$hash  AntroStudioSetup.exe" | Set-Content -NoNewline -Encoding ascii (Join-Path $Out "AntroStudioSetup.exe.sha256")
Write-Host ("Built {0} ({1:N0} MB)" -f $exe, ((Get-Item $exe).Length / 1MB))
