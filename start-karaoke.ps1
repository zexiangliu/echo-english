# Compatibility alias. Existing invocations keep working.
param([Parameter(ValueFromRemainingArguments = $true)][string[]]$ServerArguments)
$ErrorActionPreference = 'Stop'
if ($ServerArguments -contains '--help') {
    Write-Host 'Usage: start-karaoke.ps1 [--background|--stop|--status|--logs] [--device auto|cpu|cuda|mps] [--cache PATH]'
    Write-Host 'Requires x64 Python 3.10-3.12, FFmpeg, Node.js 22+ or Deno. Preferred entry: .\run.ps1'
    exit 0
}
& (Join-Path $PSScriptRoot 'run.ps1') @ServerArguments
exit $LASTEXITCODE
