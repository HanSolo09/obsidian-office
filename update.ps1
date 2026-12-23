#requires -Version 5.1
[CmdletBinding()]
param(
    [ValidateSet('Update','Rollback','Configure')]
    [string] $Action = 'Update',
    [string] $VaultPath
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$Repo = $PSScriptRoot
$State = Join-Path $env:LOCALAPPDATA 'ObsidianOffice'
$Config = Join-Path $State 'config.json'
$History = Join-Path $State 'backups'

function Read-OfficeJson([string]$Path) {
    [IO.File]::ReadAllText($Path) | ConvertFrom-Json
}

function Save-OfficeJson([string]$Path, $Value) {
    $text = ConvertTo-Json -InputObject $Value -Depth 6
    [IO.File]::WriteAllText($Path, $text, [Text.UTF8Encoding]::new($false))
}

function Assert-OfficePlain([string]$Path) {
    if (Test-Path -LiteralPath $Path) {
        $item = Get-Item -LiteralPath $Path -Force
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
            throw "路径中存在符号链接或联接点，已停止：$Path"
        }
    }
}

function Test-OfficeOverlap([string]$Left, [string]$Right) {
    $sep = [IO.Path]::DirectorySeparatorChar
    $a = [IO.Path]::GetFullPath($Left).TrimEnd($sep) + $sep
    $b = [IO.Path]::GetFullPath($Right).TrimEnd($sep) + $sep
    return ($a.StartsWith($b,[StringComparison]::OrdinalIgnoreCase) -or
            $b.StartsWith($a,[StringComparison]::OrdinalIgnoreCase))
}

function Get-OfficeVault {
    $selected = $VaultPath
    if (!$selected -and $Action -ne 'Configure' -and [IO.File]::Exists($Config)) {
        $selected = (Read-OfficeJson $Config).Vault
    }
    if (!$selected) {
        if ($Action -eq 'Rollback') { throw '尚未配置办公库，无法回退。' }
        Add-Type -AssemblyName System.Windows.Forms
        $picker = New-Object System.Windows.Forms.FolderBrowserDialog
        try {
            $picker.Description = '选择办公 Obsidian 库根目录（含 .obsidian），不要选择 Git 仓库'
            $picker.ShowNewFolderButton = $false
            if ($picker.ShowDialog() -ne [Windows.Forms.DialogResult]::OK) {
                throw '已取消，未更改办公库。'
            }
            $selected = $picker.SelectedPath
        } finally { $picker.Dispose() }
    }
    if (![IO.Path]::IsPathRooted($selected)) { throw '办公库必须使用绝对路径。' }
    $dir = [IO.DirectoryInfo]::new($selected)
    $root = $dir.FullName
    if (!$dir.Exists -or ![IO.Directory]::Exists((Join-Path $root '.obsidian'))) {
        throw "找不到办公库的 .obsidian 目录：$root 。请使用 -Action Configure 重新选择。"
    }
    if ((Test-OfficeOverlap $root $Repo) -or (Test-OfficeOverlap $root $State)) {
        throw '办公库、Git 仓库和本地备份目录必须相互独立。'
    }
    for ($p=$dir; $null -ne $p; $p=$p.Parent) { Assert-OfficePlain $p.FullName }
    if ($Action -eq 'Configure' -or $VaultPath -or ![IO.File]::Exists($Config)) {
        Save-OfficeJson $Config @{Vault=$root}
    }
    return $root
}

function Get-OfficeFile([string]$Root, [string]$Relative) {
    # 约束同样应用于恢复清单。不得写入日记、插件配置或任意子目录。
    if (($Relative -cne '90-系统/组件/project.js' -and $Relative -cne '90-系统/组件/calendar.js' -and $Relative -cnotmatch '\A(?:00-工作台|90-系统/模板)/[\p{L}0-9_][\p{L}\p{N} _·-]*\.md\z') -or
        $Relative -match '/(CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9]) *\.md$') {
        throw "清单路径不允许：$Relative"
    }
    Assert-OfficePlain $Root
    $path = $Root
    foreach ($part in $Relative.Split('/')) {
        $path = Join-Path $path $part
        Assert-OfficePlain $path
    }
    if ([IO.Directory]::Exists($path)) { throw "目标是目录：$path" }
    return $path
}

function Get-OfficeHash([string]$Path) {
    if (![IO.File]::Exists($Path)) { return 'absent' }
    return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash
}

function Invoke-OfficeGit {
    $out = & git -C $Repo @args
    if ($LASTEXITCODE -ne 0) { throw "Git 操作失败，请检查网络、GitHub 私有仓库权限及本地修改。办公库未更新。" }
    return $out
}

function Sync-OfficeRepo {
    if (![IO.Directory]::Exists((Join-Path $Repo '.git'))) { throw '请先用 git clone 克隆仓库。' }
    if ((Invoke-OfficeGit branch --show-current) -ne 'main') { throw '请先切换到 main 分支。' }
    if (Invoke-OfficeGit status --porcelain --untracked-files=no) { throw '克隆目录有本地修改，请先检查 git status。' }
    Write-Host '正在从 origin/main 拉取最新版本…'
    Invoke-OfficeGit pull --ff-only origin main | Out-Host
    $head = Invoke-OfficeGit rev-parse HEAD
    if ($head -ne (Invoke-OfficeGit rev-parse FETCH_HEAD)) { throw '本地与远端提交不一致，已停止。' }
    if (Invoke-OfficeGit status --porcelain --untracked-files=no) { throw '拉取后工作区有变动，已停止。' }
    return $head
}

function Set-OfficeFile([string]$Relative, [string]$Source, [string]$Expected, [string]$Wanted) {
    $dest = Get-OfficeFile $Vault $Relative
    if ((Get-OfficeHash $dest) -ne $Expected) { throw "文件已被修改：$Relative" }
    if ($Wanted -eq 'absent') {
        [IO.File]::Delete($dest)
        return
    }
    $parent = [IO.Path]::GetDirectoryName($dest)
    [void][IO.Directory]::CreateDirectory($parent)
    $temp = Join-Path $parent ('.office-' + [guid]::NewGuid().ToString('N') + '.tmp')
    try {
        [IO.File]::Copy($Source, $temp)
        if ((Get-OfficeHash $temp) -ne $Wanted) { throw "来源内容变化：$Relative" }
        if ((Get-OfficeHash $dest) -ne $Expected) { throw "写入前发现并发修改：$Relative" }
        if ($Expected -eq 'absent') { [IO.File]::Move($temp, $dest) }
        else { [IO.File]::Replace($temp, $dest, "$temp.old") }
    } finally {
        foreach ($file in @($temp,"$temp.old")) {
            if ([IO.File]::Exists($file)) { [IO.File]::Delete($file) }
        }
    }
}

function Restore-OfficeFiles([string]$Folder) {
    Assert-OfficePlain $Folder
    $journal = Read-OfficeJson (Join-Path $Folder 'changes.json')
    if ($journal.Vault -ne $Vault) { throw '备份不属于当前办公库。' }
    $todo = @()
    foreach ($row in $journal.Files) {
        $dest = Get-OfficeFile $Vault $row.Path
        $old = Get-OfficeFile $Folder $row.Path
        $current = Get-OfficeHash $dest
        if ($current -eq $row.Before) { continue }
        if ($current -ne $row.After) { throw "更新后文件已有改动，已保护现场：$dest 。请先比对备份后再回退。" }
        if ((Get-OfficeHash $old) -ne $row.Before) { throw "备份缺失或已改变：$old" }
        $todo += $row
    }
    foreach ($row in $todo) {
        Set-OfficeFile $row.Path (Get-OfficeFile $Folder $row.Path) $row.After $row.Before
        Write-Host "已回退  $($row.Path)"
    }
    [IO.File]::Move((Join-Path $Folder 'changes.json'),(Join-Path $Folder 'restored.json'))
}

function Install-OfficeFiles([string]$Version) {
    $manifest = Join-Path $Repo 'managed.json'
    Assert-OfficePlain $manifest
    # Windows PowerShell 5.1 把 JSON 数组作为一个管道对象返回。
    $parsed = Read-OfficeJson $manifest
    $paths = @($parsed)
    if (!$paths.Count) { throw '更新清单为空。' }
    $files = @()
    $seen = @{}
    foreach ($path in $paths) {
        if ($path -isnot [string] -or $seen.ContainsKey($path)) { throw '清单格式错误或路径重复。' }
        $seen[$path] = $true
        $src = Get-OfficeFile $Repo $path
        $dest = Get-OfficeFile $Vault $path
        Invoke-OfficeGit ls-files --error-unmatch -- $path | Out-Null
        $after = Get-OfficeHash $src
        if ($after -eq 'absent') { throw "仓库中缺少 $path" }
        $before = Get-OfficeHash $dest
        if ($before -ne $after) {
            $files += [pscustomobject]@{Path=$path;Before=$before;After=$after}
        }
    }
    if (!$files.Count) { Write-Host "已是最新版本，$($paths.Count) 个文件内容一致。"; return }
    $folder = Join-Path $History ((Get-Date -Format 'yyyyMMdd-HHmmss-fff')+'-'+[guid]::NewGuid().ToString('N').Substring(0,8))
    [void][IO.Directory]::CreateDirectory($folder)
    foreach ($row in $files) {
        if ($row.Before -eq 'absent') { continue }
        $old = Get-OfficeFile $folder $row.Path
        [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($old))
        [IO.File]::Copy((Get-OfficeFile $Vault $row.Path),$old)
        if ((Get-OfficeHash $old) -ne $row.Before) { throw "备份校验失败：$($row.Path)" }
    }
    Write-Host "本次备份：$folder"
    Save-OfficeJson (Join-Path $folder 'changes.json') @{Vault=$Vault;Version=$Version;Files=$files}
    try {
        foreach ($row in $files) {
            Set-OfficeFile $row.Path (Get-OfficeFile $Repo $row.Path) $row.Before $row.After
            Write-Host "已更新  $($row.Path)"
        }
        [IO.File]::WriteAllText((Join-Path $folder 'complete'),$Version)
    } catch {
        Write-Warning "写入中断，尝试还原。$($_.Exception.Message)"
        Restore-OfficeFiles $folder
        throw '更新未完成，本次已写入内容已还原。'
    }
    Write-Host "完成：更新 $($files.Count) 个，跳过 $($paths.Count-$files.Count) 个。"
}

$lock = $null
try {
    [void][IO.Directory]::CreateDirectory($State)
    Assert-OfficePlain $State
    Assert-OfficePlain $Config
    Assert-OfficePlain $History
    $lock = [IO.File]::Open((Join-Path $State 'update.lock'),'OpenOrCreate','ReadWrite','None')
    $Vault = Get-OfficeVault
    Write-Host "办公库：$Vault"
    if ($Action -ne 'Configure') {
        [void][IO.Directory]::CreateDirectory($History)
        $last = $null
        foreach ($dir in (Get-ChildItem -LiteralPath $History -Directory | Sort-Object Name -Descending)) {
            Assert-OfficePlain $dir.FullName
            $log = Join-Path $dir.FullName 'changes.json'
            if ([IO.File]::Exists($log) -and (Read-OfficeJson $log).Vault -eq $Vault) {
                $last = $dir.FullName
                break
            }
        }
        if ($Action -eq 'Rollback') {
            if (!$last) { throw '没有可回退的更新记录。' }
            Write-Host "恢复备份：$last"
            Restore-OfficeFiles $last
            Write-Host '办公库已回退。Git 版本保持不变。'
        } else {
            if ($last -and ![IO.File]::Exists((Join-Path $last 'complete'))) {
                throw "上次更新未完成，请先执行回退。备份：$last"
            }
            $version = Sync-OfficeRepo
            Write-Host "版本：$($version.Substring(0,8))"
            Install-OfficeFiles $version
        }
    }
} catch {
    Write-Host "操作停止：$($_.Exception.Message)" -ForegroundColor Red
    exit 1
} finally {
    if ($lock) { $lock.Dispose() }
}
