# Test only: the PowerShell host with a fake SAP GUI in place of the real one.
#
# It dot-sources the shipped functions (src/sapgui/ps/host-lib.ps1) and
# replaces the one function that fetches SAP GUI's scripting object, so that
# every other line under test is the shipped code. The fake is the script
# component next to this file (fake-sapgui.wsc), which serves
# fixtures/world.json. This file is not part of the published package.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File test\sapgui\fake-host.ps1
#
# SAPGUI_MCP_FAKE_WORLD may name another world file (default: fixtures\world.json).

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '..\..\src\sapgui\ps\host-lib.ps1')

if (-not $env:SAPGUI_MCP_FAKE_WORLD) { $env:SAPGUI_MCP_FAKE_WORLD = Join-Path $PSScriptRoot 'fixtures\world.json' }
$script:fake = $null
# The shipped host reads sessions on threads of their own (Start-Read), each binding SAP GUI by its name. Here
# each thread binds a fake of its own, built from the same world file (SAPGUI_MCP_FAKE_THREADS=1); otherwise
# those reads are switched off and every session is read on this thread, as on a SAP GUI without them.
$script:moniker = $null
if ($env:SAPGUI_MCP_FAKE_THREADS -eq '1') { $script:moniker = 'script:' + (Join-Path $PSScriptRoot 'fake-sapgui.wsc') }

function Get-SapGui {
  if ($null -eq $script:fake) {
    $script:fake = [System.Runtime.InteropServices.Marshal]::BindToMoniker('script:' + (Join-Path $PSScriptRoot 'fake-sapgui.wsc'))
  }
  , $script:fake
}

# SAP GUI's own recorder: turned on, it writes its script's first lines (a property set cannot run code in the fake).
# The scripts go to a folder of the test (SAPGUI_MCP_FAKE_SCRIPTS), never to the user's own.
if (-not $env:SAPGUI_MCP_FAKE_SCRIPTS) { $env:SAPGUI_MCP_FAKE_SCRIPTS = Join-Path ([System.IO.Path]::GetTempPath()) 'sapgui-mcp-fake-scripts' }
[void][System.IO.Directory]::CreateDirectory($env:SAPGUI_MCP_FAKE_SCRIPTS)
function Rec-Folder { $env:SAPGUI_MCP_FAKE_SCRIPTS }
$script:realSet = ${function:S}
function S($o, [string]$name, $v) {
  & $script:realSet $o $name $v
  if ($name -eq 'Record' -and $v) {
    [System.IO.File]::WriteAllText((Join-Path (Rec-Folder) ([string](T $o 'RecordFile'))), "If Not IsObject(application) Then`r`n   Set SapGuiAuto  = GetObject(`"SAPGUI`")`r`nEnd If`r`n")
  }
}

Start-Host
