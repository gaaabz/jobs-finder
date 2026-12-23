param([Parameter(Mandatory)][string]$Command, [int]$TimeoutMinutes = 10)

$ErrorActionPreference = 'Stop'
$root = (Get-Location).Path
$log = Join-Path $env:RUNNER_TEMP 'unelevated.log'
$done = Join-Path $env:RUNNER_TEMP 'unelevated.exit'
$script = Join-Path $env:RUNNER_TEMP 'unelevated.cmd'
Remove-Item $log, $done -ErrorAction Ignore
icacls $root /grant "${env:USERNAME}:(OI)(CI)F" /Q | Out-Null
icacls $env:RUNNER_TEMP /grant "${env:USERNAME}:(OI)(CI)F" /Q | Out-Null

$pathLine = "set `"PATH=$env:PATH`""
@('@echo off', $pathLine, "cd /d `"$root`"", "call $Command > `"$log`" 2>&1", "> `"$done`" echo %ERRORLEVEL%") |
  Set-Content -Path $script -Encoding oem
runas /trustlevel:0x20000 "cmd /c `"$script`""

$deadline = (Get-Date).AddMinutes($TimeoutMinutes)
while (-not (Test-Path $done) -and (Get-Date) -lt $deadline) { Start-Sleep -Seconds 2 }
if (Test-Path $log) { Get-Content $log }
if (-not (Test-Path $done)) { throw "Timed out: $Command" }
Start-Sleep -Milliseconds 300
$code = [int](Get-Content $done -Raw).Trim()
if ($code -ne 0) { throw "Exit code ${code}: $Command" }
