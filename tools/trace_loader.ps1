# Read-only diagnostic (run elevated): records a Windows kernel trace while the Orba 2 enters update mode,
# to find which program or driver reads past the end of its 8 MB update drive (disk event 153 at LBA 0x654340).
# It never opens, reads or writes the Orba's drive itself; it only records what Windows does.
#   1. waits for the stuck loader from a previous try to go away (the user unplugs / forces it off)
#   2. starts the NT Kernel Logger: process, thread, disk I/O (+ issue), file names, file I/O
#   3. waits for the loader's disk to arrive, records 75 s more, stops, converts to CSV
param([Parameter(Mandatory)] [string] $Out)
$ErrorActionPreference = 'Continue'
New-Item -ItemType Directory -Force $Out | Out-Null
$log = Join-Path $Out 'trace_log.txt'
function Write-Log($m) { "$(Get-Date -Format 'HH:mm:ss.fff') $m" | Out-File -FilePath $log -Append -Encoding utf8 }
function Test-Loader { [bool](Get-PnpDevice -PresentOnly -ErrorAction SilentlyContinue | Where-Object { $_.InstanceId -match '^USB\\VID_34B0&PID_0201\\' }) }
function Test-LoaderDisk { [bool](Get-PnpDevice -PresentOnly -ErrorAction SilentlyContinue | Where-Object { $_.InstanceId -match '^USBSTOR\\DISK&VEN_ARTIPHON' }) }

Write-Log "elevated=$(([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator))"
$until = (Get-Date).AddMinutes(10)
while ((Test-Loader) -and (Get-Date) -lt $until) { Start-Sleep -Milliseconds 500 }
if (Test-Loader) { Write-Log 'STOPPED: the old loader never went away'; exit 1 }
Write-Log 'old loader gone'

$etl = Join-Path $Out 'loader.etl'
logman stop 'NT Kernel Logger' -ets 2>&1 | Out-Null
$r = logman start 'NT Kernel Logger' -p 'Windows Kernel Trace' '(process,thread,disk,file,diskinit,fileio)' -ets -o $etl -bs 1024 -nb 64 256 -max 1500 2>&1
Write-Log "logman start: $($r -join ' ')"
if ($LASTEXITCODE -ne 0) { Write-Log 'STOPPED: could not start the kernel trace'; exit 1 }
Write-Log 'TRACE-RUNNING'

$until = (Get-Date).AddMinutes(15)
while (-not (Test-LoaderDisk) -and (Get-Date) -lt $until) { Start-Sleep -Milliseconds 250 }
if (Test-LoaderDisk) { Write-Log 'loader disk arrived; recording 75 s'; Start-Sleep -Seconds 75 } else { Write-Log 'loader disk never arrived' }

$r = logman stop 'NT Kernel Logger' -ets 2>&1
Write-Log "logman stop: $($r -join ' ')"
$csv = Join-Path $Out 'loader.csv'
$r = tracerpt $etl -o $csv -of CSV -y 2>&1 | Select-Object -Last 4
Write-Log "tracerpt: $($r -join ' ')"
Write-Log "etl=$((Get-Item $etl -ErrorAction SilentlyContinue).Length) csv=$((Get-Item $csv -ErrorAction SilentlyContinue).Length)"
Write-Log 'DONE'
