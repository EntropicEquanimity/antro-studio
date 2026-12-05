# antro-studio first install (Windows). Later versions arrive through the studio's own updater.
#
#   powershell -ExecutionPolicy Bypass -File install.ps1 [-StudioHome D:\antro-studio] [-Adopt C:\path\to\clone]
#
# Downloads the newest studio release from the public releases repo, checks its SHA-256,
# unpacks it into <StudioHome>\app\<version>, installs its packages, then runs
# `studio update setup`, which verifies the release signature, copies the starter library and
# Claude skills, and writes studio.cmd, studio.mjs and .mcp.json.
# -Adopt copies projects, ideas, library, .tools and studio.local.yaml from an existing clone.
param(
  [string]$StudioHome = "D:\antro-studio",
  [string]$Adopt = "",
  [string]$Version = "",
  [string]$Repo = "EntropicEquanimity/antro-releases",
  [switch]$Prerelease
)
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
$asset = "antro-studio.tar.gz"

$nodeVersion = (& node -v) 2>$null
if (-not $nodeVersion) { throw "Node.js 22.13 or newer is needed: https://nodejs.org" }
$nv = [version]($nodeVersion.TrimStart("v"))
if ($nv -lt [version]"22.13.0") { throw "Node.js $nodeVersion is too old; install 22.13 or newer" }

$headers = @{ "User-Agent" = "antro-studio-installer"; "Accept" = "application/vnd.github+json" }
$releases = Invoke-RestMethod -Headers $headers -Uri "https://api.github.com/repos/$Repo/releases?per_page=100"
$mine = $releases | Where-Object { $_.tag_name -like "studio-v*" -and -not $_.draft -and ($Prerelease -or -not $_.prerelease) }
if ($Version) { $mine = $mine | Where-Object { $_.tag_name -eq "studio-v$($Version.TrimStart('v'))" } }
$release = $mine | Sort-Object { [datetime]$_.published_at } -Descending | Select-Object -First 1
if (-not $release) { throw "No antro-studio release found in $Repo" }
$ver = $release.tag_name.Substring("studio-v".Length)
Write-Host "Installing antro-studio $ver into $StudioHome"

$dl = Join-Path $StudioHome ".studio\downloads\$ver"
New-Item -ItemType Directory -Force -Path $dl | Out-Null
foreach ($name in @($asset, "SHA256SUMS", "SHA256SUMS.sig")) {
  $a = $release.assets | Where-Object { $_.name -eq $name }
  if (-not $a) { throw "The release has no $name" }
  Invoke-WebRequest -Headers @{ "User-Agent" = "antro-studio-installer" } -Uri $a.browser_download_url -OutFile (Join-Path $dl $name)
}
$want = (Get-Content (Join-Path $dl "SHA256SUMS") | Where-Object { $_ -match "\s$([regex]::Escape($asset))$" }) -replace "\s.*$", ""
$have = (Get-FileHash -Algorithm SHA256 (Join-Path $dl $asset)).Hash.ToLower()
if (-not $want -or $have -ne $want.ToLower()) { throw "$asset doesn't match its checksum; not installing it" }

$app = Join-Path $StudioHome "app\$ver"
if (Test-Path $app) { Remove-Item -Recurse -Force $app }
New-Item -ItemType Directory -Force -Path $app | Out-Null
& "$env:SystemRoot\System32\tar.exe" -xzf (Join-Path $dl $asset) -C $app
if ($LASTEXITCODE -ne 0) { throw "Unpacking failed" }

Push-Location $app
try {
  & npm ci --omit=dev --no-audit --no-fund
  if ($LASTEXITCODE -ne 0) { throw "npm ci failed" }
} finally { Pop-Location }

$env:STUDIO_HOME = $StudioHome
Remove-Item Env:CLAUDECODE -ErrorAction SilentlyContinue
$setup = @((Join-Path $app "dist\cli\main.js"), "update", "setup", "--home", $StudioHome)
if ($Adopt) { $setup += @("--adopt", $Adopt) }
& node @setup
if ($LASTEXITCODE -ne 0) { throw "Setup failed" }

# A desktop shortcut so nobody needs a terminal: it opens the studio in the browser.
try {
  $shell = New-Object -ComObject WScript.Shell
  $lnk = $shell.CreateShortcut((Join-Path ([Environment]::GetFolderPath("Desktop")) "antro studio.lnk"))
  $lnk.TargetPath = Join-Path $StudioHome "studio-ui.cmd"
  $lnk.WorkingDirectory = $StudioHome
  $lnk.WindowStyle = 7
  $lnk.Description = "Open antro studio"
  $lnk.Save()
  Write-Host "Added an 'antro studio' shortcut to your desktop."
} catch { Write-Host "Could not add the desktop shortcut ($($_.Exception.Message)). Open $StudioHome\studio-ui.cmd instead." }
