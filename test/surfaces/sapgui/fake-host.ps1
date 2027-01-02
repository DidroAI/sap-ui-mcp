# Test only: the PowerShell host with a fake SAP GUI in place of the real one.
#
# It dot-sources the shipped functions (src/surfaces/sapgui/ps/host-lib.ps1) and
# replaces the one function that fetches SAP GUI's scripting object, so that
# every other line under test is the shipped code. The fake is the script
# component next to this file (fake-sapgui.wsc), which serves
# fixtures/world.json. This file is not part of the published package.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File test\surfaces\sapgui\fake-host.ps1
#
# SAPGUI_MCP_FAKE_WORLD may name another world file (default: fixtures\world.json).

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '..\..\..\src\surfaces\sapgui\ps\host-lib.ps1')

if (-not $env:SAPGUI_MCP_FAKE_WORLD) { $env:SAPGUI_MCP_FAKE_WORLD = Join-Path $PSScriptRoot 'fixtures\world.json' }
$script:fake = $null
# The shipped host reads sessions on threads of their own (Start-Read), each binding SAP GUI by its name. Here
# each thread binds a fake of its own, built from the same world file (SAPGUI_MCP_FAKE_THREADS=1); otherwise
# those reads are switched off and every session is read on this thread, as on a SAP GUI without them.
# The engine reaches those threads through COM's Global Interface Table in the shipped host (Share-Engine): a proxy to
# this thread's fake would call back into this thread, which a session that answers no call then holds. So with
# SAPGUI_MCP_FAKE_THREADS=1 each thread binds its own fake, as where that table cannot be used; with
# SAPGUI_MCP_FAKE_THREADS=git the threads take this thread's fake from the table (a world where every session answers).
$script:moniker = $null
if ($env:SAPGUI_MCP_FAKE_THREADS -eq '1' -or $env:SAPGUI_MCP_FAKE_THREADS -eq 'git') { $script:moniker = 'script:' + (Join-Path $PSScriptRoot 'fake-sapgui.wsc') }
if ($env:SAPGUI_MCP_FAKE_THREADS -eq '1') { $script:gitOn = $false }
# A table that hands nothing to a thread (SAPGUI_MCP_FAKE_GIT=broken): Share-Engine's first take fails, the threads bind.
if ($env:SAPGUI_MCP_FAKE_GIT -eq 'broken') { $TAKE_ENGINE = { throw 'fake: the table gave this thread nothing' } }

# A Windows that does not let PowerShell compile C# (SAPGUI_MCP_FAKE_COMPILE=refused): the host reads without it.
if ($env:SAPGUI_MCP_FAKE_COMPILE -eq 'refused') { function Add-Type { throw 'fake: this PC does not let PowerShell compile' } }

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
