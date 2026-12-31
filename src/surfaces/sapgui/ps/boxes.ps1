# The dialog boxes SAP GUI shows, for src/surfaces/sapgui/host.ts after a request ran out of time (sapGuiBoxes).
#
# Read with Windows' own calls only (SapUiBoxes in host-lib.ps1), never through SAP GUI scripting: that is what did
# not answer. The boxes of SAP GUI's processes (saplogon, saplgpad, sapgui), or of -ProcessIds (comma-separated,
# for the Windows tests), and SAP GUI's setting WarnOnAttach. One line of JSON:
#
#   {"boxes":[{"title":"...","text":"..."}],"warnOnAttach":{"value":0,"where":"HKCU"}}   or   {"error":"..."}

param([string]$ProcessIds = '')
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'host-lib.ps1')

$sb = New-Object System.Text.StringBuilder
try {
  $ids = @($ProcessIds -split ',' | Where-Object { $_.Trim() } | ForEach-Object { [int]$_ })
  if (-not $ids.Count) { $ids = @(Get-Process -Name saplogon, saplgpad, sapgui -ErrorAction SilentlyContinue | ForEach-Object { [int]$_.Id }) }
  if (-not (Box-Api)) { throw "the dialog boxes cannot be read: $script:boxError" }
  $boxes = New-List
  if ($ids.Count) {
    foreach ($b in [SapUiBoxes]::OfProcesses([int[]]$ids)) { [void]$boxes.Add(@{ title = $b[0]; text = $b[1] }) }
  }
  Write-Json @{ boxes = $boxes; warnOnAttach = (Sap-Setting 'WarnOnAttach') } $sb
}
catch {
  $sb = New-Object System.Text.StringBuilder
  Write-Json @{ error = (Error-Text $_) } $sb
}
$writer.WriteLine($sb.ToString())
