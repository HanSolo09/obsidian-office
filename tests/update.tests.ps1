#requires -Version 5.1
# 在临时目录构建本地 origin 与办公库，不使用真实账号或用户配置。
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
function Assert-Equal($actual,$expected,$label) {
    if ($actual -cne $expected) { throw "$label -- expected $expected / actual $actual" }
}
function Run-Git {
    & git -C $source @args | Out-Host
    if ($LASTEXITCODE -ne 0) { throw 'Git test setup failed' }
}
function Publish-Fixture {
    Run-Git add -A
    Run-Git -c user.name=Fixture -c user.email=test@example.invalid commit -qm 'fixture'
}
function Invoke-TestUpdate([int]$Code=0, [string]$Mode='Update', [string]$Path='') {
    $options = @('-NoProfile','-NonInteractive','-File',(Join-Path $clone 'update.ps1'),'-Action',$Mode)
    if ($Path) { $options += '-VaultPath',$Path }
    & $engine @options | Out-Host
    Assert-Equal $LASTEXITCODE $Code $Mode
}
function Check-PrivateFiles {
    foreach ($p in $privateFiles) { Assert-Equal ([IO.File]::ReadAllText($p)) 'local' $p }
}
function Invoke-Launcher([string]$file) {
    Push-Location $clone
    try {
        & cmd.exe /d /c "call $file <nul" | Out-Host
        Assert-Equal $LASTEXITCODE 0 $file
    } finally { Pop-Location }
}
$base = (Get-Item -LiteralPath (Split-Path -Parent $PSScriptRoot)).FullName
$engine = (Get-Process -Id $PID).Path
$tmp = Join-Path ([IO.Path]::GetTempPath()) ('Obsidian-'+[guid]::NewGuid().ToString('N'))
if ($env:OS -ne 'Windows_NT' -and ($tmp.StartsWith('/tmp/') -or $tmp.StartsWith('/var/')) -and (Test-Path '/System/Library')) { $tmp='/private'+$tmp }
$source = Join-Path $tmp 'upstream'
$clone = Join-Path $tmp '办公 配置'
$vault = Join-Path $tmp 'Test 库'
$saved = $env:LOCALAPPDATA
$env:LOCALAPPDATA = Join-Path $tmp 'Local AppData'
$privateFiles = @('10-日记/2026-12-23.md','.obsidian/app.json','00-工作台/本地.md','90-系统/模板/私有.md') | ForEach-Object {Join-Path $vault $_}
try {
    [void][IO.Directory]::CreateDirectory($source)
    foreach ($name in @('update.ps1','managed.json','更新工作台.bat','回退工作台.bat','00-工作台','90-系统','.gitattributes')) {
        Copy-Item -LiteralPath (Join-Path $base $name) -Destination $source -Recurse
    }
    Run-Git init -q -b main
    Publish-Fixture
    Run-Git clone -q $source $clone
    foreach ($path in $privateFiles) {
        [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($path))
        [IO.File]::WriteAllText($path,'local')
    }
    $page='00-工作台/工作看板.md'
    $target=Join-Path $vault $page
    $other=Join-Path $vault '00-工作台/信息中心.md'
    $new=Join-Path $vault '00-工作台/测试模块.md'
    $backups=Join-Path $env:LOCALAPPDATA 'ObsidianOffice/backups'
    [IO.File]::WriteAllText($target,'before')
    Invoke-TestUpdate 1 Configure $tmp
    [void][IO.Directory]::CreateDirectory((Join-Path $clone '.obsidian'))
    Invoke-TestUpdate 1 Configure $clone
    Invoke-TestUpdate 0 Configure $vault
    if ($env:OS -eq 'Windows_NT') { Invoke-Launcher '更新工作台.bat' } else { Invoke-TestUpdate }
    $v1=[IO.File]::ReadAllText($target)
    Assert-Equal $v1 ([IO.File]::ReadAllText((Join-Path $clone $page))) 'install'
    Assert-Equal ([IO.File]::Exists($other)) $true 'new files'
    Check-PrivateFiles
    $stamp=[IO.File]::GetLastWriteTimeUtc($other)
    Invoke-TestUpdate
    Assert-Equal @(Get-ChildItem $backups -Directory).Count 1 'no-op'
    $manifest=Join-Path $source 'managed.json'
    $paths=@([IO.File]::ReadAllText($manifest)|ConvertFrom-Json)
    $paths+='00-工作台/测试模块.md'
    [IO.File]::WriteAllText($manifest,(ConvertTo-Json $paths))
    [IO.File]::WriteAllText((Join-Path $source $page),'release-2')
    [IO.File]::WriteAllText((Join-Path $source '00-工作台/测试模块.md'),'new')
    Publish-Fixture
    Invoke-TestUpdate
    Assert-Equal ([IO.File]::ReadAllText($target)) 'release-2' 'fresh pull'
    Assert-Equal ([IO.File]::ReadAllText($new)) 'new' 'module'
    Assert-Equal ([IO.File]::GetLastWriteTimeUtc($other)) $stamp 'unchanged timestamps'
    Assert-Equal @(Get-ChildItem $backups -Directory).Count 2 'second snapshot'
    [IO.File]::WriteAllText($new,'manual')
    Invoke-TestUpdate 1 Rollback
    Assert-Equal ([IO.File]::ReadAllText($new)) 'manual' 'protect edits'
    Assert-Equal ([IO.File]::ReadAllText($target)) 'release-2' 'preflight all files'
    [IO.File]::WriteAllText($new,'new')
    if ($env:OS -eq 'Windows_NT') { Invoke-Launcher '回退工作台.bat' } else { Invoke-TestUpdate 0 Rollback }
    Assert-Equal ([IO.File]::Exists($new)) $false 'remove new module'
    Assert-Equal ([IO.File]::ReadAllText($target)) $v1 'restore old page'
    [IO.File]::WriteAllText($manifest,(ConvertTo-Json ($paths + '00-工作台/../10-日记/2026-12-23.md')))
    Publish-Fixture
    Invoke-TestUpdate 1
    Assert-Equal ([IO.File]::ReadAllText($target)) $v1 'block traversal'
    Run-Git -C $clone remote set-url origin (Join-Path $tmp 'missing.git')
    Invoke-TestUpdate 1
    Assert-Equal ([IO.File]::ReadAllText($target)) $v1 'fetch failure'
    Invoke-TestUpdate 0 Rollback
    Assert-Equal ([IO.File]::ReadAllText($target)) 'before' 'offline rollback'
    Assert-Equal ([IO.File]::Exists($other)) $false 'undo first install'
    Check-PrivateFiles
    Write-Host 'PASS: install, unchanged, fast forward, new module, local edits, offline rollback, unsafe manifest, Git failure, private notes'
} finally {
    $env:LOCALAPPDATA=$saved
    if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Recurse -Force }
}
