# Installs both desktop editions from dist, opens them at the same time, and uninstalls them again.
#   powershell -ExecutionPolicy Bypass -File scripts/test-installers.ps1
# It uses the real install and data folders, so it refuses to run where Meno Charts is already installed.

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$version = (Get-Content (Join-Path $root 'package.json') -Raw | ConvertFrom-Json).version
$local = [Environment]::GetFolderPath('LocalApplicationData')
$editions = @(
  @{ Slug = 'Standard'; Name = 'Meno Charts'; Key = 'MenoChartsDesktop'; Port = 3777 },
  @{ Slug = 'MT5'; Name = 'Meno Charts MT5'; Key = 'MenoChartsMT5Desktop'; Port = 3778 }
)
foreach ($e in $editions) {
  $e.Setup = Join-Path $root "dist\MenoCharts-$($e.Slug)-Setup-$version-x64.exe"
  $e.Dir = Join-Path $local "Programs\$($e.Name)"
  $e.Data = Join-Path $local $e.Name
  $e.Exe = Join-Path $e.Dir "$($e.Name).exe"
  $e.Reg = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$($e.Key)"
  $e.OldReg = "HKCU:\SoftwareMicrosoftWindowsCurrentVersionUninstall$($e.Key)"
  $e.Links = @([Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('DesktopDirectory')) | ForEach-Object { Join-Path $_ "$($e.Name).lnk" }
  if (-not (Test-Path $e.Setup)) { throw "Build first: $($e.Setup) is missing." }
  foreach ($p in @($e.Dir, $e.Data, $e.Reg)) { if (Test-Path $p) { throw "$p already exists. This test only runs on a computer without Meno Charts." } }
}

function Confirm-That([bool]$ok, [string]$what) {
  if (-not $ok) { throw "FAILED: $what" }
  Write-Host "PASS  $what"
}
function Wait-Until([scriptblock]$test, [int]$seconds) {
  $end = (Get-Date).AddSeconds($seconds)
  do { if (& $test) { return $true }; Start-Sleep -Milliseconds 300 } while ((Get-Date) -lt $end)
  return $false
}
function Get-Health([int]$port) {
  try { return (Invoke-RestMethod "http://127.0.0.1:$port/api/v1/health" -TimeoutSec 3) } catch { return $null }
}

# 1. Install without a window, over an entry like the one versions up to 1.6.3 left.
foreach ($e in $editions) {
  New-Item $e.OldReg -Force | Out-Null
  $p = Start-Process $e.Setup -ArgumentList '/S' -Wait -PassThru
  Confirm-That ($p.ExitCode -eq 0) "$($e.Name): installer finished"
  Confirm-That (Test-Path $e.Exe) "$($e.Name): program installed"
  $entry = Get-ItemProperty $e.Reg
  Confirm-That ($entry.DisplayName -eq $e.Name -and $entry.DisplayVersion -eq $version -and $entry.InstallLocation -eq $e.Dir) "$($e.Name): listed in Installed apps"
  Confirm-That (-not (Test-Path $e.OldReg)) "$($e.Name): misplaced entry of older versions removed"
  foreach ($l in $e.Links) { Confirm-That (Test-Path $l) "$($e.Name): shortcut $l" }
}

# 2. Both at the same time, as real windows.
foreach ($e in $editions) { $e.Process = Start-Process $e.Exe -PassThru }
foreach ($e in $editions) {
  Confirm-That (Wait-Until { Get-Health $e.Port } 90) "$($e.Name): answers on port $($e.Port)"
}
Start-Sleep -Seconds 3
foreach ($e in $editions) {
  $e.Process.Refresh()
  Confirm-That (-not $e.Process.HasExited) "$($e.Name): still open next to the other edition"
  Confirm-That (Wait-Until { $e.Process.Refresh(); $e.Process.MainWindowHandle -ne 0 } 30) "$($e.Name): shows a window"
}

# 3. A second start brings up the open window instead of a second one.
foreach ($e in $editions) {
  $again = Start-Process $e.Exe -PassThru
  Confirm-That ($again.WaitForExit(20000)) "$($e.Name): stays a single window"
}

# 4. Closing the window stops its server and keeps the data.
foreach ($e in $editions) { $e.Process.Refresh(); [void]$e.Process.CloseMainWindow() }
foreach ($e in $editions) {
  Confirm-That ($e.Process.WaitForExit(30000)) "$($e.Name): closes"
  Confirm-That (Wait-Until { -not (Get-Health $e.Port) } 20) "$($e.Name): its server stops too"
}

# 5. Uninstall the way Windows does.
foreach ($e in $editions) {
  $command = (Get-ItemProperty $e.Reg).UninstallString
  $file, $arguments = $command -split ' ', 2
  Start-Process $file -ArgumentList $arguments -Wait -WindowStyle Hidden
  Confirm-That (Wait-Until { -not (Test-Path $e.Dir) } 40) "$($e.Name): program folder removed"
  Confirm-That (-not (Test-Path $e.Reg)) "$($e.Name): no longer listed in Installed apps"
  foreach ($l in $e.Links) { Confirm-That (-not (Test-Path $l)) "$($e.Name): shortcut removed" }
  Confirm-That (Test-Path (Join-Path $e.Data 'data')) "$($e.Name): charts and settings kept"
}
Write-Host "Both editions of $version install, open together and uninstall."
