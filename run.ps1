# Windows PowerShell 5.1 / 7: one-key installation and optional detached background.
param([Parameter(ValueFromRemainingArguments = $true)][string[]]$Arguments)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$env:PYTHONUTF8 = '1'
if (-not $Arguments) { $Arguments = @() }
if ($Arguments.Count -eq 0 -and -not [Console]::IsInputRedirected -and -not [Console]::IsOutputRedirected) {
    Write-Host "`nEcho 本机伴奏服务"
    Write-Host '首次启动自动安装缺少的依赖；已有环境会复用，不更新显卡驱动。'
    Write-Host '  1. 前台启动（推荐首次使用，需保持终端开启）'
    Write-Host '  2. 后台启动（可关闭终端，不设登录自启）'
    Write-Host '  3. 停止本项目的后台服务'
    Write-Host '  4. 查看状态'
    Write-Host '  5. 查看最近日志'
    Write-Host '  0. 退出'
    $choice = Read-Host '请选择 [1]'
    switch ($choice) {
        '' { }
        '1' { }
        '2' { $Arguments = @('--background') }
        '3' { $Arguments = @('--stop') }
        '4' { $Arguments = @('--status') }
        '5' { $Arguments = @('--logs') }
        '0' { exit 0 }
        default { [Console]::Error.WriteLine('无效选项，请重新运行。'); exit 2 }
    }
    Write-Host '提示：.\run.ps1 --help 查看参数；.\run.ps1 --background 直接后台启动。'
}
$python = Join-Path $PSScriptRoot '.venv\Scripts\python.exe'
$prefix = @()
if (-not (Test-Path $python)) {
    if (Get-Command py.exe -ErrorAction SilentlyContinue) { $python = 'py.exe'; $prefix = @('-3') }
    elseif (Get-Command python.exe -ErrorAction SilentlyContinue) { $python = 'python.exe' }
    else { $python = $null }
}
$launcher = Join-Path $PSScriptRoot 'karaoke\launcher.py'
$readOnly = ($Arguments -contains '--help') -or ($Arguments -contains '-h') -or ($Arguments -contains '--status') -or ($Arguments -contains '--logs') -or ($Arguments -contains '--stop')
if ($readOnly) {
    if (-not $python) {
        if (($Arguments -contains '--help') -or ($Arguments -contains '-h')) { Write-Host 'Echo: run .\run.ps1 for setup/menu. Options: --background --stop --status --logs. Requires x64 Python 3.10-3.12.'; exit 0 }
        [Console]::Error.WriteLine('Install x64 Python 3.10-3.12 first.'); exit 1
    }
    & $python @prefix $launcher @Arguments
    exit $LASTEXITCODE
}
if ($python) {
    & $python @prefix $launcher '--reuse' @Arguments
    if ($LASTEXITCODE -eq 0) { exit 0 }
    if ($LASTEXITCODE -ne 3) { exit $LASTEXITCODE }
}
$previousInstallOnly = $env:ECHO_INSTALL_ONLY
try {
    $env:ECHO_INSTALL_ONLY = '1'
    # Isolated PowerShell process: installer exit codes cannot bypass this launcher's checks.
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'karaoke\setup-windows.ps1')
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally {
    $env:ECHO_INSTALL_ONLY = $previousInstallOnly
}
& (Join-Path $PSScriptRoot '.venv\Scripts\python.exe') $launcher @Arguments
exit $LASTEXITCODE
