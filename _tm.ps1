$base = 'C:\Users\wanghanhao\AppData\Local\Google\Chrome\User Data\Default'
$out  = 'C:/tmp/tm.txt'
$lines = New-Object System.Collections.Generic.List[string]

$lines.Add('=== IndexedDB entries (userscript DB lives here) ===')
Get-ChildItem (Join-Path $base 'IndexedDB') -Force -ErrorAction SilentlyContinue | ForEach-Object {
  $sz = (Get-ChildItem $_.FullName -Recurse -File -Force -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum
  $lines.Add(('  {0,-70} {1} MB' -f $_.Name, [math]::Round($sz/1MB,2)))
}

$lines.Add('')
$lines.Add('=== Local Extension Settings dirs ===')
Get-ChildItem (Join-Path $base 'Local Extension Settings') -Force -ErrorAction SilentlyContinue | ForEach-Object {
  $sz = (Get-ChildItem $_.FullName -Recurse -File -Force -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum
  $lines.Add(('  {0,-40} {1} MB' -f $_.Name, [math]::Round($sz/1MB,2)))
}

$lines.Add('')
$lines.Add('=== Tampermonkey id = dhdgffkkebhmkfjojejmpbldmpobfkfo ; ChatGPT id = hehggadaopoacecdllhhajmbjkdcmajg ===')
foreach ($id in 'dhdgffkkebhmkfjojejmpbldmpobfkfo','hehggadaopoacecdllhhajmbjkdcmajg') {
  $lines.Add('--- ' + $id)
  $found = @()
  foreach ($sub in 'IndexedDB','Local Extension Settings','Sync Extension Settings','Extension Rules','Extension Scripts','Extension State','Local Storage') {
    $p = Join-Path $base $sub
    if (Test-Path $p) {
      Get-ChildItem $p -Force -ErrorAction SilentlyContinue | Where-Object { $_.Name -like "*$id*" } | ForEach-Object {
        $sz = (Get-ChildItem $_.FullName -Recurse -File -Force -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum
        $found += ('    [' + $sub + '] ' + $_.Name + '  ' + [math]::Round($sz/1MB,2) + ' MB')
      }
    }
  }
  if ($found) { $found | ForEach-Object { $lines.Add($_) } } else { $lines.Add('    (nothing found)') }
}

$lines.Add('')
$lines.Add('=== Chrome version actually installed ===')
Get-ChildItem 'C:\Program Files\Google\Chrome\Application' -Directory -ErrorAction SilentlyContinue |
  Where-Object { $_.Name -match '^\d+\.' } | ForEach-Object {
    $lines.Add('  ' + $_.Name + '  (chrome.exe exists=' + (Test-Path (Join-Path $_.FullName 'chrome.exe')) + ')')
  }

Set-Content -Path $out -Value $lines -Encoding UTF8
Write-Output ('written: ' + $out)
