# Run elevated. Pauses the Samsung Magician service (SamsungMagicianSVC) while the Orba 2 firmware is copied,
# then starts it again. Kernel trace 2026-11-29 showed that this service opens every new disk raw and reads
# LBA 0x654340 (~3.2 GB in). On the Orba's 8 MB update drive that read hangs for ~3 minutes, and the loader
# stops answering. Nothing else is changed: the service's startup type stays Automatic.
# It starts the service again when a file named 'resume' appears in -Out, or after -Minutes, whichever is first.
param([Parameter(Mandatory)] [string] $Out, [int] $Minutes = 40)
$ErrorActionPreference = 'Continue'
New-Item -ItemType Directory -Force $Out | Out-Null
$log = Join-Path $Out 'magician_log.txt'
function Write-Log($m) { "$(Get-Date -Format 'HH:mm:ss') $m" | Out-File -FilePath $log -Append -Encoding utf8 }
$name = 'SamsungMagicianSVC'
$svc = Get-Service $name -ErrorAction SilentlyContinue
if (-not $svc) { Write-Log "no service named $name"; exit 1 }
$was = $svc.Status
Write-Log "service was $was"
if ($was -eq 'Running') {
  Stop-Service $name -Force -ErrorAction Continue
  (Get-Service $name).WaitForStatus('Stopped', [TimeSpan]::FromSeconds(30))
}
Write-Log "PAUSED: service now $((Get-Service $name).Status)"
$flag = Join-Path $Out 'resume'
$until = (Get-Date).AddMinutes($Minutes)
while (-not (Test-Path $flag) -and (Get-Date) -lt $until) { Start-Sleep -Seconds 2 }
Write-Log $(if (Test-Path $flag) { 'resume requested' } else { "time limit of $Minutes min reached" })
if ($was -eq 'Running') { Start-Service $name -ErrorAction Continue; (Get-Service $name).WaitForStatus('Running', [TimeSpan]::FromSeconds(30)) }
Write-Log "RESUMED: service now $((Get-Service $name).Status)"
