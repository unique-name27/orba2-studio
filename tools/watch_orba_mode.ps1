# Read-only: prints each change in the Orba 2's USB mode (PID 0201 = update loader, PID 0202 = normal)
# and exits once normal mode is back. Plug and Play queries only; never touches the disk.
param([int] $Minutes = 20)
$last = $null
$until = (Get-Date).AddMinutes($Minutes)
while ((Get-Date) -lt $until) {
  $s = (@(Get-PnpDevice -PresentOnly -ErrorAction SilentlyContinue |
      Where-Object { $_.InstanceId -match '^USB\\VID_34B0&PID_[0-9A-F]{4}\\' } |
      ForEach-Object { (($_.InstanceId -split '\\')[1]) + '/' + $_.Status }) | Sort-Object) -join ','
  if ($s -ne $last) {
    "$(Get-Date -Format 'HH:mm:ss') orba-usb: [$s]"
    $last = $s
    if ($s -match 'PID_0202/OK') { 'NORMAL-MODE-BACK'; exit 0 }
  }
  Start-Sleep -Seconds 1
}
'TIMED-OUT'
