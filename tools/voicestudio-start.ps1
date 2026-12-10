# Starts the local VoiceStudio speech server on http://127.0.0.1:3900 (see docs/VOICESTUDIO.md).
# Everything it downloads or writes stays under the VoiceStudio folder.
param([string]$Dir = "D:\VoiceStudio")

$ErrorActionPreference = "Stop"
if (-not (Test-Path $Dir)) { throw "VoiceStudio folder not found: $Dir" }

$env:HF_HOME = Join-Path $Dir "hf"
$env:OMNIVOICE_DATA_DIR = Join-Path $Dir "data"
$env:OMNIVOICE_ENGINES_DIR = Join-Path $Dir "engines"
$env:UV_PYTHON_INSTALL_DIR = Join-Path $Dir "uvpython"
$env:UV_CACHE_DIR = Join-Path $Dir "uvcache"

Set-Location $Dir
uv run --no-sync uvicorn main:app --app-dir backend --host 127.0.0.1 --port 3900
