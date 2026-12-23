#requires -Version 5.1
[CmdletBinding()]
param(
    [ValidateSet('Install','Run','Status','Uninstall','Rollback')]
    [string]$Action='Status',
    [string]$Cli,
    [string]$Vault,
    [string]$Python
)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
$name = 'ObsidianOffice-Calendar'
$config = Join-Path $PSScriptRoot 'config.local.json'
$scriptPath = Join-Path $PSScriptRoot 'sync.py'
$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$task = Get-ScheduledTask -TaskName $name -TaskPath '\' -ErrorAction SilentlyContinue
if ($task -and $task.Actions[0].Arguments -ne ('"'+$scriptPath+'"')) {
    throw '已有同名任务指向其他目录。请在原目录卸载该任务，或检查任务计划程序。'
}
if ($Action -eq 'Uninstall') {
    if ($task) { Unregister-ScheduledTask -TaskName $name -TaskPath '\' -Confirm:$false }
    Write-Host '已解除定时同步，保留配置与日程。'
    return
}
if ($Action -eq 'Status') {
    if ($task) { $task | Get-ScheduledTaskInfo | Format-List LastRunTime,LastTaskResult,NextRunTime }
    else { Write-Host '未注册定时任务。' }
    if (Test-Path -LiteralPath $config) {
        $v = ([IO.File]::ReadAllText($config) | ConvertFrom-Json).vault
        $status = Join-Path $v '80-数据\日程\sync-status.json'
        if (Test-Path -LiteralPath $status) { [IO.File]::ReadAllText($status) }
    }
    return
}
$probe = 'import sys; assert sys.version_info >= (3,9); print(sys.executable)'
if ($Python) { $exe = & $Python -c $probe }
elseif (Get-Command py.exe -ErrorAction SilentlyContinue) { $exe = & py.exe -3 -c $probe }
else { $exe = & python.exe -c $probe }
if ($LASTEXITCODE -ne 0 -or !$exe) { throw '需要 Windows Python 3.9+，可通过 -Python 指定路径。' }

$viewsPath = Join-Path $PSScriptRoot 'views.py'
if ($Action -eq 'Rollback') {
    & $exe $viewsPath rollback
    if ($LASTEXITCODE -ne 0) { throw '日程视图回退失败，请检查备份及本地修改。' }
    Write-Host '已回退最近一次日程视图安装。定时任务可用 Uninstall 单独移除。'
    return
}
$opts = @($scriptPath)
if (!(Test-Path -LiteralPath $config)) {
    if ($Action -ne 'Install') { throw '请先运行 Install。' }
    $officeConfig = Join-Path $env:LOCALAPPDATA 'ObsidianOffice\config.json'
    if (!$Vault -and (Test-Path -LiteralPath $officeConfig)) {
        $Vault = ([IO.File]::ReadAllText($officeConfig) | ConvertFrom-Json).Vault
    }
    if (!$Vault -or !$Cli) { throw '首次安装请提供 -Cli 程序名 和 -Vault 办公库根目录。' }
    $opts += @('--init','--vault',$Vault,'--cli',$Cli)
} elseif ($Vault -or $Cli) {
    throw '已存在 config.local.json。更改配置后直接运行 Install，无需再次指定 -Vault 或 -Cli。'
}
& $exe @opts
if ($LASTEXITCODE -ne 0) { throw '同步失败，请检查上方状态、本地配置和 CLI 登录。未更改计划任务。' }
if ($Action -eq 'Run') { return }
$local = [IO.File]::ReadAllText($config) | ConvertFrom-Json
$pythonw = Join-Path (Split-Path -Parent $exe) 'pythonw.exe'
if (!(Test-Path -LiteralPath $pythonw -PathType Leaf)) { throw '未找到 pythonw.exe，请安装完整 Windows Python。' }
& $exe $viewsPath install
if ($LASTEXITCODE -ne 0) { throw '日程视图安装失败，请检查现有看板和模板。未更改计划任务。' }
$job = New-ScheduledTaskAction -Execute $pythonw -Argument ('"'+$scriptPath+'"') -WorkingDirectory $PSScriptRoot
$interval = New-TimeSpan -Minutes $local.intervalMinutes
$repeat = New-ScheduledTaskTrigger -Once -At ((Get-Date).AddMinutes($local.intervalMinutes)) -RepetitionInterval $interval
$login = New-ScheduledTaskTrigger -AtLogOn -User $user
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 12)
Register-ScheduledTask -TaskName $name -Action $job -Trigger @($repeat,$login) -Settings $settings -Principal $principal -Force | Out-Null
Write-Host "已安装登录同步及每 $($local.intervalMinutes) 分钟刷新。可用 Status 查看状态。"
