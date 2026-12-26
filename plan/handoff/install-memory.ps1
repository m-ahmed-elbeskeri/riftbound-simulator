# Installs Claude Code's project memory (plan/handoff/claude-memory) for this clone, so a Claude Code session on
# a new PC starts with the same lessons and preferences as the old one. Run from the repository root:
#   powershell -ExecutionPolicy Bypass -File plan\handoff\install-memory.ps1
# Claude Code keys a project's memory by its folder path, each character other than a letter or digit becoming
# "-" (C:\Users\A\Downloads\riftbound-simulator is C--Users-A-Downloads-riftbound-simulator). Existing memory
# files of the same name are kept unless -Force is given.
param([switch]$Force)
$ErrorActionPreference = "Stop"
$root = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$key = $root -replace '[^A-Za-z0-9]', '-'
$target = Join-Path $env:USERPROFILE ".claude\projects\$key\memory"
New-Item -ItemType Directory -Force -Path $target | Out-Null
$copied = 0
foreach ($file in Get-ChildItem (Join-Path $PSScriptRoot "claude-memory") -Filter *.md) {
    $dest = Join-Path $target $file.Name
    if ((Test-Path $dest) -and -not $Force) { Write-Host "kept (exists): $($file.Name)"; continue }
    Copy-Item $file.FullName $dest -Force
    $copied++
}
Write-Host "$copied memory files in $target"
