# Scarica Node.js portatile per Windows nella cartella app\runtime (usato solo al primo avvio)
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$base = 'https://nodejs.org/dist/latest-v22.x/'
$line = ((Invoke-WebRequest ($base + 'SHASUMS256.txt') -UseBasicParsing).Content -split "`n") | Where-Object { $_ -match 'win-x64\.zip$' } | Select-Object -First 1
$parts = $line.Trim() -split '\s+'
$sha = $parts[0]; $file = $parts[1]
$tmp = Join-Path $env:TEMP $file
Invoke-WebRequest ($base + $file) -OutFile $tmp -UseBasicParsing
if ((Get-FileHash $tmp -Algorithm SHA256).Hash.ToLower() -ne $sha.ToLower()) { Write-Host 'File non integro'; exit 1 }
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$out = Join-Path $here 'runtime_tmp'
Expand-Archive $tmp -DestinationPath $out -Force
$inner = Get-ChildItem $out | Select-Object -First 1
Move-Item $inner.FullName (Join-Path $here 'runtime')
Remove-Item $out -Recurse -Force
Remove-Item $tmp -Force
exit 0
