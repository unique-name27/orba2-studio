# Watches (read-only) for the Orba 2 leaving normal mode and its update drive appearing.
# Prints one line per change; exits when a volume labelled ORBA2UPDATE or ORBA2FALLBK appears.
$ErrorActionPreference = 'SilentlyContinue'
function Get-OrbaUsb { (Get-PnpDevice -PresentOnly | Where-Object { $_.InstanceId -match '^USB\\VID_34B0&PID_[0-9A-F]{4}\\' } | ForEach-Object { ($_.InstanceId -split '\\')[1] }) -join ',' }
function Get-Vols { Get-Volume | Where-Object { $_.DriveType -eq 'Removable' -or $_.FileSystemLabel -match 'ORBA|NO NAME' } | ForEach-Object { "$($_.DriveLetter):$($_.FileSystemLabel):$($_.Size)" } }
$lastUsb = Get-OrbaUsb
$lastVols = @(Get-Vols)
"watching: orba-usb=[$lastUsb] removable=[$($lastVols -join ';')]"
while ($true) {
  Start-Sleep -Milliseconds 700
  $usb = Get-OrbaUsb
  if ($usb -ne $lastUsb) { "orba-usb changed: [$lastUsb] -> [$usb]"; $lastUsb = $usb }
  $vols = @(Get-Vols)
  foreach ($v in $vols) { if ($lastVols -notcontains $v) { "new-volume: $v" } }
  foreach ($v in $lastVols) { if ($vols -notcontains $v) { "volume-gone: $v" } }
  $lastVols = $vols
  $hit = Get-Volume | Where-Object { $_.FileSystemLabel -in 'ORBA2UPDATE', 'ORBA2FALLBK' } | Select-Object -First 1
  if ($hit) {
    $files = (Get-ChildItem "$($hit.DriveLetter):\" -Force | ForEach-Object { "$($_.Name)($($_.Length))" }) -join ', '
    "UPDATE-DRIVE-READY: $($hit.DriveLetter): label=$($hit.FileSystemLabel) fs=$($hit.FileSystem) size=$($hit.Size) free=$($hit.SizeRemaining) files=[$files]"
    exit 0
  }
}
