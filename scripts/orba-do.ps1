<#
.SYNOPSIS
  Send one command to a running Orba 2 Studio through its named pipe and print the reply.

.DESCRIPTION
  Works from auto-run tools, Stream Deck style launchers, scripts and the Run box.
  Replies: "ok", "error <reason>", or one JSON line for -Status / -List.
  Exit code: 0 ok, 1 the app said error, 2 bad arguments, 3 app not running, 4 no reply in time.
  Commands that could erase anything are refused by the app for every outside source.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\orba-do.ps1 looper.recordToggle
.EXAMPLE
  .\orba-do.ps1 -Status
.EXAMPLE
  .\orba-do.ps1 -List
.EXAMPLE
  .\orba-do.ps1 transport.play -Pipe mock      # the first simulated (--mock) test run found
.EXAMPLE
  .\orba-do.ps1 transport.play -Pipe orba2-studio-mock-12345
#>
param(
  [Parameter(Position = 0)][string]$Action,
  [string]$Pipe = 'orba2-studio',
  [switch]$Status,
  [switch]$List,
  [int]$TimeoutSec = 30
)

if ($Status) { $line = 'status' }
elseif ($List) { $line = 'list' }
elseif ($Action) {
  if ($Action -notmatch '^[A-Za-z][\w.-]{0,63}$') { Write-Output "error not an action id: $Action"; exit 2 }
  $line = "do $Action"
}
else {
  Write-Output 'usage: orba-do.ps1 <actionId> | -Status | -List  [-Pipe <name>|mock] [-TimeoutSec 30]'
  exit 2
}

if ($Pipe -eq 'mock') {
  $found = [System.IO.Directory]::GetFiles('\\.\pipe\') | ForEach-Object { [System.IO.Path]::GetFileName($_) } |
    Where-Object { $_ -like 'orba2-studio-mock-*' } | Select-Object -First 1
  if (-not $found) { Write-Output 'error no simulated (--mock) Orba 2 Studio is running'; exit 3 }
  $Pipe = $found
}

$client = New-Object System.IO.Pipes.NamedPipeClientStream('.', $Pipe, [System.IO.Pipes.PipeDirection]::InOut)
try {
  try { $client.Connect(2000) }
  catch { Write-Output "error Orba 2 Studio is not running (no pipe \\.\pipe\$Pipe)"; exit 3 }
  $utf8 = New-Object System.Text.UTF8Encoding($false)
  $writer = New-Object System.IO.StreamWriter($client, $utf8)
  $writer.NewLine = "`n"
  $writer.AutoFlush = $true
  $reader = New-Object System.IO.StreamReader($client, $utf8)
  $writer.WriteLine($line)
  $task = $reader.ReadLineAsync()
  if (-not $task.Wait([TimeSpan]::FromSeconds($TimeoutSec))) {
    Write-Output "error no reply within $TimeoutSec s (the app may still be working on it)"
    exit 4
  }
  $reply = $task.Result
  if ($null -eq $reply) { Write-Output 'error the app closed the connection without a reply'; exit 1 }
  if ($List -and $reply.StartsWith('[')) {
    ($reply | ConvertFrom-Json) | ForEach-Object { Write-Output $_ }
    exit 0
  }
  Write-Output $reply
  if ($reply.StartsWith('error')) { exit 1 }
  exit 0
}
finally {
  $client.Dispose()
}
