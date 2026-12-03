$out = 'C:/tmp/broken.txt'
$lines = New-Object System.Collections.Generic.List[string]

$lines.Add('=== registry uninstall entries whose InstallLocation is under AppData\Local (my delete scope) ===')
$keys = @(
  'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*',
  'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*',
  'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*'
)
foreach ($k in $keys) {
  Get-ItemProperty $k -ErrorAction SilentlyContinue | ForEach-Object {
    $loc = $_.InstallLocation
    if ($loc -and ($loc -match 'AppData\\Local')) {
      $exists = Test-Path $loc
      $lines.Add(('  [{0}]  {1}' -f $(if ($exists) { 'OK  ' } else { 'GONE' }), $_.DisplayName))
      $lines.Add(('        loc = ' + $loc))
    }
  }
}

$lines.Add('')
$lines.Add('=== HKCU Uninstall entries (any location) - spot missing ones ===')
Get-ItemProperty 'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*' -ErrorAction SilentlyContinue | ForEach-Object {
  $loc = $_.InstallLocation
  $name = $_.DisplayName
  if (-not $name) { return }
  if ($loc) {
    $exists = Test-Path $loc
    $lines.Add(('  [{0}]  {1}   ->  {2}' -f $(if ($exists) { 'OK  ' } else { 'GONE' }), $name, $loc))
  } else {
    $lines.Add(('  [ ?  ]  {0}   (no InstallLocation)' -f $name))
  }
}

$lines.Add('')
$lines.Add('=== Quicker.exe anywhere (quick scan of likely roots) ===')
foreach ($root in 'C:\Program Files', 'D:\Program Files', 'C:\Users\wanghanhao\AppData\Local\Programs', 'D:\Users\wanghanhao\AppData\Local\Programs', 'D:\LenovoSoftstore') {
  if (Test-Path $root) {
    Get-ChildItem $root -Recurse -Depth 2 -Filter 'Quicker*' -ErrorAction SilentlyContinue | ForEach-Object {
      $lines.Add('    ' + $_.FullName)
    }
  }
}

Set-Content -Path $out -Value $lines -Encoding UTF8
Write-Output ('written: ' + $out)
