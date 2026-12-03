# Install / uninstall autostart for scripts/shop-taskbar-icons.ps1 (ASCII only: PS 5.1 reads BOM-less files as ANSI).
#   install:   powershell -NoProfile -ExecutionPolicy Bypass -File scripts/install-shop-icons-autostart.ps1
#   uninstall: powershell -NoProfile -ExecutionPolicy Bypass -File scripts/install-shop-icons-autostart.ps1 -Uninstall
# The helper is copied to %USERPROFILE%\.temu-manager\shop-icons (ASCII path, so the VBS launcher stays ASCII)
# and started hidden by a VBS in the user's Startup folder. Re-run install after changing the helper.
param([switch]$Uninstall)
$ErrorActionPreference = 'Stop'
$dir = Join-Path $env:USERPROFILE '.temu-manager\shop-icons'
$dst = Join-Path $dir 'shop-taskbar-icons.ps1'
$log = Join-Path $dir 'helper.log'
$vbs = Join-Path ([Environment]::GetFolderPath('Startup')) 'TemuShopTaskbarIcons.vbs'

# stop any running helper (prototype or installed copy)
Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" |
  Where-Object { $_.CommandLine -match 'shop-taskbar-icons\.ps1' -and $_.ProcessId -ne $PID } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force; Write-Output ('stopped helper pid ' + $_.ProcessId) }

if ($Uninstall) {
  if (Test-Path $vbs) { Remove-Item $vbs -Force }
  Write-Output ('autostart removed: ' + $vbs + ' (icons revert to default; state kept in ' + $dir + ')')
  exit 0
}

New-Item -ItemType Directory -Force -Path $dir | Out-Null
Copy-Item (Join-Path $PSScriptRoot 'shop-taskbar-icons.ps1') $dst -Force
$cmd = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $dst + '" -LogFile "' + $log + '"'
$vb = 'CreateObject("WScript.Shell").Run "' + $cmd.Replace('"', '""') + '", 0, False'
$enc = if ($vb -match '[^\x00-\x7F]') { 'Unicode' } else { 'Ascii' }
Set-Content -Path $vbs -Value $vb -Encoding $enc
Start-Process wscript.exe -ArgumentList ('"' + $vbs + '"')
Write-Output ('installed: ' + $vbs + ' (encoding ' + $enc + ')')
Write-Output ('helper: ' + $dst)
Write-Output ('log: ' + $log)
