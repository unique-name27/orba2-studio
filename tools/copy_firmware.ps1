# Copies the verified Orba 2 recovery image onto the ORBA2UPDATE drive and leaves every other file alone.
# Checks first: the volume label is exactly ORBA2UPDATE, the image's SHA-256 matches, and there is room.
# Writes straight through to the device (no cache) and flushes, then reports. Never deletes or formats.
param(
  [Parameter(Mandatory)] [string] $Letter,
  [string] $Image,
  [string] $Sha256 = '8AECFFAE2210D9D1EFE05E7BB5228039BEE04878785E3386B15211D2A87AF4E8'
)
$ErrorActionPreference = 'Stop'
if (-not $Image) { $Image = Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) '..\firmware-local\temari_XiP_BEE_1_1_17_f7231fd.bin' }
function Say($m) { "$(Get-Date -Format 'HH:mm:ss.fff') $m" }
$drive = [IO.DriveInfo]::new($Letter)
if (-not $drive.IsReady) { Say 'STOP: drive not ready'; exit 2 }
if ($drive.VolumeLabel -ne 'ORBA2UPDATE') { Say "STOP: label is '$($drive.VolumeLabel)', not ORBA2UPDATE"; exit 2 }
$img = Get-Item $Image
$sha = [Security.Cryptography.SHA256]::Create()
$hash = -join ($sha.ComputeHash([IO.File]::ReadAllBytes($img.FullName)) | ForEach-Object { $_.ToString('X2') })
if ($hash -ne $Sha256) { Say "STOP: image hash $hash does not match"; exit 2 }
if ($drive.AvailableFreeSpace -lt $img.Length + 65536) { Say "STOP: only $($drive.AvailableFreeSpace) bytes free"; exit 2 }
$dest = Join-Path "$($Letter):\" $img.Name
if (Test-Path $dest) { Say "STOP: $dest already exists"; exit 2 }
Say "copying $($img.Name) ($($img.Length) bytes, sha256 ok) to $dest"
$bytes = [IO.File]::ReadAllBytes($img.FullName)
$fs = [IO.FileStream]::new($dest, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None, 65536, [IO.FileOptions]::WriteThrough)
try {
  for ($off = 0; $off -lt $bytes.Length; $off += 65536) {
    $n = [Math]::Min(65536, $bytes.Length - $off)
    $fs.Write($bytes, $off, $n)
  }
  $fs.Flush($true)
  Say "written and flushed: $($fs.Length) bytes"
} finally {
  try { $fs.Dispose() } catch { Say "close: $($_.Exception.Message)" }
}
try { Say "on drive now: $((Get-Item $dest).Length) bytes" } catch { Say "drive gone after copy (the loader may be restarting): $($_.Exception.Message)" }
Say 'DONE'
