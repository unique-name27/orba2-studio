# Watches (read-only) for the Orba 2 leaving normal mode and its update drive appearing.
# Gentle on purpose: it only asks Plug and Play what is attached and never touches the disk itself.
# Polling Get-Volume / Get-Disk every second sent the bootloader's tiny USB disk so many requests
# that it stopped answering (disk retry + controller error events, 2026-11-28). Prints one line per
# change and exits once the ORBA2UPDATE (or ORBA2FALLBK) drive has appeared and Windows has had
# time to settle; it then reports the drive letter from the registry, still without reading the disk.
$ErrorActionPreference = 'SilentlyContinue'
function Get-OrbaPnp {
  @(Get-PnpDevice -PresentOnly | Where-Object { $_.InstanceId -match 'VID_34B0' -or $_.FriendlyName -match 'ORBA2|Artiphon' } |
    ForEach-Object { "$($_.Class)|$($_.FriendlyName)" } | Sort-Object)
}
function Get-LoaderLetter {
  $mv = Get-Item 'HKLM:\SYSTEM\MountedDevices'
  foreach ($n in $mv.GetValueNames()) {
    if ($n -notlike '\DosDevices\*') { continue }
    $s = [Text.Encoding]::Unicode.GetString([byte[]]$mv.GetValue($n))
    if ($s -match 'ORBA2_MSD_Loader') { return $n.Substring(12, 1) }
  }
}
$last = Get-OrbaPnp
"watching: [$($last -join '; ')]"
while ($true) {
  Start-Sleep -Seconds 1
  $now = Get-OrbaPnp
  $new = @($now | Where-Object { $last -notcontains $_ })
  foreach ($d in $new) { "arrived: $d" }
  foreach ($d in $last) { if ($now -notcontains $d) { "left: $d" } }
  $last = $now
  # Only a drive that arrives while watching counts, so a stuck one from before is never reported.
  $wpd = $new | Where-Object { $_ -match '^WPD\|(ORBA2UPDATE|ORBA2FALLBK)$' } | Select-Object -First 1
  if ($wpd) {
    "drive appeared ($wpd); letting Windows settle for 20 s"
    Start-Sleep -Seconds 20
    $still = Get-OrbaPnp | Where-Object { $_ -eq $wpd }
    "UPDATE-DRIVE-READY: label=$(($wpd -split '\|')[1]) letter=$(Get-LoaderLetter) present=$([bool]$still)"
    exit 0
  }
}
