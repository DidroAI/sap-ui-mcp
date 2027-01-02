# SAP GUI scripting host for sap-ui-automation: the functions.
#
# host.ps1 dot-sources this file and calls Start-Host. One long-lived Windows
# PowerShell 5.1 process, started by the Node server. It attaches to the SAP GUI the user already has open (it never logs on) and
# answers requests, one JSON object per line on stdin, one per line on stdout:
#
#   {"id":1,"op":"sessions"}                         -> {"id":1,"ok":true,"result":{...}}
#   {"id":2,"op":"screen","session":"/app/con[0]/ses[0]"}
#   {"id":3,"op":"act","session":"...","action":{"do":"press","id":"wnd[0]/tbar[0]/btn[3]"}}
#   {"id":4,"op":"describe","session":"...","control":"wnd[0]/mbar/menu[0]/menu[1]"}
#   {"id":5,"op":"record-start","session":"..."}      -> {"file":"SAPUI<pid>X<8 hex>.VBS"}
#   {"id":6,"op":"record-stop","session":"...","file":"..."}
#   on failure                                       -> {"id":3,"ok":false,"error":"CODE: text"}
#
# Ops: ping, sessions, info, screen, describe, act, screenshot, record-start, record-stop, doctor-local, doctor-engine.
# SAP GUI's scripting engine is asked for once and kept (Get-Engine): a system may make SAP GUI ask the person each time.
# Act kinds beyond SAP GUI's own verbs: selectrow (a table control's row, by its absolute number),
# cell (an ALV grid cell: modifyCell, then triggerModified).
# An act answers {done:true}; a scroll adds where the control was and is (from, first, visible, total).
# A screen, an act and a session add boxes (with connectionString) while SAP GUI shows a Windows dialog box (Box-Facts).
# The host returns raw facts (ids, types, texts, state, grids, trees); the text
# view is formatted in TypeScript (src/surfaces/sapgui/format.ts).
#
# The host reaches SAP GUI in one way only: the object named "SAPGUI" in the
# running object table (Get-SapGui). No setting or environment variable can
# point it at anything else.
#
# Every COM call is late bound through IDispatch, which needs no type library and
# works on the object SAP GUI registers as "SAPGUI". Reads go through compiled C#
# that keeps the members' numbers (SapUiCom, in Box-Api), or through InvokeMember
# where Windows PowerShell may not compile; methods without a result and property
# writes always go through InvokeMember.

$ErrorActionPreference = 'Stop'

$utf8 = New-Object System.Text.UTF8Encoding($false)
$reader = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), $utf8)
$writer = New-Object System.IO.StreamWriter([Console]::OpenStandardOutput(), $utf8)
$writer.NewLine = "`n"
$writer.AutoFlush = $true
Add-Type -AssemblyName System.Web
Add-Type -AssemblyName System.Web.Extensions
$parser = New-Object System.Web.Script.Serialization.JavaScriptSerializer
$parser.MaxJsonLength = [int]::MaxValue

# ---- JSON out ---------------------------------------------------------------
# Written by hand: PowerShell wraps values in PSObject, which the .NET
# serializers cannot write. SapUiJson (Box-Api) writes the same text in compiled code, where that compiled.

function Write-Json($v, [System.Text.StringBuilder]$sb) {
  if ($script:fastCom) { [SapUiJson]::Write($v, $sb); return }
  if ($null -eq $v) { [void]$sb.Append('null'); return }
  if ($v -is [string]) { [void]$sb.Append([System.Web.HttpUtility]::JavaScriptStringEncode([string]$v, $true)); return }
  if ($v -is [bool]) { if ($v) { [void]$sb.Append('true') } else { [void]$sb.Append('false') }; return }
  if ($v -is [int] -or $v -is [long] -or $v -is [double] -or $v -is [decimal] -or $v -is [single] -or $v -is [int16] -or $v -is [byte]) {
    [void]$sb.Append(([System.IConvertible]$v).ToString([System.Globalization.CultureInfo]::InvariantCulture)); return
  }
  if ($v -is [System.Collections.IDictionary]) {
    [void]$sb.Append('{')
    $first = $true
    foreach ($k in $v.Keys) {
      if (-not $first) { [void]$sb.Append(',') }
      $first = $false
      [void]$sb.Append([System.Web.HttpUtility]::JavaScriptStringEncode([string]$k, $true)).Append(':')
      Write-Json $v[$k] $sb
    }
    [void]$sb.Append('}')
    return
  }
  if ($v -is [System.Collections.IEnumerable]) {
    [void]$sb.Append('[')
    $first = $true
    foreach ($x in $v) {
      if (-not $first) { [void]$sb.Append(',') }
      $first = $false
      if ($x -is [string]) { [void]$sb.Append([System.Web.HttpUtility]::JavaScriptStringEncode([string]$x, $true)) }
      else { Write-Json $x $sb }
    }
    [void]$sb.Append(']')
    return
  }
  [void]$sb.Append([System.Web.HttpUtility]::JavaScriptStringEncode([string]$v, $true))
}

function New-List { , (New-Object System.Collections.ArrayList) }

# ---- COM, late bound ----------------------------------------------------------

$BF = [System.Reflection.BindingFlags]
$GET = $BF::GetProperty -bor $BF::InvokeMethod
$CALL = $BF::InvokeMethod
$PUT = $BF::SetProperty
$COM = [System.__ComObject]

# Reads go through SapUiCom (Box-Api sets this once it has compiled); $false: through InvokeMember, three to four
# times slower, with the same answers.
$script:fastCom = $false

# Property or method with arguments; throws when SAP GUI refuses.
# Flags as VBScript sends them, the client SAP GUI scripting is written for:
# property-or-method for a value, method for a statement.
function G($o, [string]$name, $a) {
  if ($script:fastCom) { return , [SapUiCom]::Get($o, $name, $a) }
  $r = $COM.InvokeMember($name, $GET, $null, $o, $a)
  if ($r -is [System.DBNull]) { return , $null }
  , $r
}
# The same, $null when the object has no such member or SAP GUI refuses.
function T($o, [string]$name, $a) {
  if ($script:fastCom) { return , [SapUiCom]::Try($o, $name, $a) }
  try {
    $r = $COM.InvokeMember($name, $GET, $null, $o, $a)
    if ($r -is [System.DBNull]) { return , $null }
    , $r
  } catch { , $null }
}
# Method without a result.
function M($o, [string]$name, $a) { [void]$COM.InvokeMember($name, $CALL, $null, $o, $a) }
# Property write.
function S($o, [string]$name, $v) { [void]$COM.InvokeMember($name, $PUT, $null, $o, [object[]]@(, $v)) }

function Items($coll) {
  $out = New-List
  if ($null -eq $coll) { return , $out }
  $n = [int](G $coll 'Count')
  for ($i = 0; $i -lt $n; $i++) { [void]$out.Add((G $coll 'ElementAt' @($i))) }
  , $out
}

function Strings($coll) {
  $out = New-List
  if ($null -eq $coll) { return , $out }
  $n = [int](G $coll 'Count')
  for ($i = 0; $i -lt $n; $i++) { [void]$out.Add([string](G $coll 'ElementAt' @($i))) }
  , $out
}

function Error-Text($e) {
  $x = $e.Exception
  while ($null -ne $x.InnerException) { $x = $x.InnerException }
  [string]$x.Message
}

function Sap-Processes {
  @(Get-Process -Name saplogon, saplgpad, sapgui -ErrorAction SilentlyContinue | ForEach-Object { [string]$_.ProcessName } | Sort-Object -Unique)
}

# The object SAP GUI registers for scripting, and no other: the name is fixed.
# (The Windows tests replace this one function with a fake SAP GUI, in
# test/surfaces/sapgui/fake-host.ps1; nothing in the shipped host can change it.)
#
# "SAPGUI" is the display name of an entry in the running object table, not a
# class name, so it is bound as a moniker, as VBScript's GetObject("SAPGUI")
# does (Marshal.GetActiveObject wants a registered class and answers "Invalid
# class string"). Windows resolves a moniker name in the running object table
# first, then as a file path: the working directory is moved to the Windows
# system folder first, so that a file named SAPGUI in the folder the server
# was started from can never be what gets bound.
function Get-SapGui {
  try {
    [Environment]::CurrentDirectory = [Environment]::SystemDirectory
    , [System.Runtime.InteropServices.Marshal]::BindToMoniker('SAPGUI')
  }
  catch {
    # SAP GUI registers that object only while scripting is on.
    if (@(Sap-Processes).Count -gt 0) { throw 'SCRIPTING_OFF: SAP GUI is running but does not offer scripting' }
    throw 'NO_SAPGUI: SAP GUI is not running'
  }
}

# ---- the scripting engine, asked for once -----------------------------------------
# A system with sapgui/user_scripting_force_notification on makes SAP GUI ask the person on every GetScriptingEngine
# call, for each of its connections, whatever SAP GUI's options say (SAP GUI Scripting Security Guide 8.10,
# "Enforcing the Notification"). So this host asks once and keeps the engine: one cheap call checks it before each
# request, and it is asked for again only when that call fails (SAP Logon was closed or started again).
$script:eng = $null
# GetScriptingEngine calls this host made (doctor-engine says how many).
$script:engAsks = 0
# The engine in the COM Global Interface Table, for the reads on threads (0: not there; Share-Engine says why).
$script:engCookie = 0
$script:shareWhy = ''
# Reads in a row whose thread could not take the engine from the table (End-Read).
$script:takeFailures = 0
# The read threads take the engine from that table. (test/surfaces/sapgui/fake-host.ps1 turns it off where each thread binds a
# fake of its own: the fake lives in this thread, so a proxy to it would call back here.)
$script:gitOn = $true

# A SAP GUI security setting's value as the machine has it (Sap-Setting's order: the machine-wide value wins), read
# with .NET's registry calls: fast enough for every request. $null when it is not set.
function Sap-Value([string]$name) {
  foreach ($k in 'HKEY_LOCAL_MACHINE\SOFTWARE\WOW6432Node', 'HKEY_LOCAL_MACHINE\SOFTWARE', 'HKEY_CURRENT_USER\Software') {
    try { $v = [Microsoft.Win32.Registry]::GetValue("$k\SAP\SAPGUI Front\SAP Frontend Server\Security", $name, $null); if ($null -ne $v) { return $v } } catch { }
  }
  $null
}

function Get-Engine {
  if ($null -ne $script:eng) {
    # The user switched scripting off in SAP GUI's options: the kept engine is dropped, as a new ask would get none.
    if ((Sap-Value 'UserScripting') -eq 0) { Drop-Engine; throw 'NO_ENGINE: SAP GUI did not give its scripting engine (scripting is switched off in the SAP GUI options)' }
    try { [void](G $script:eng 'Type'); return , $script:eng }
    catch {
      # SAP GUI busy with a call of its own (RPC_E_CALL_REJECTED, RPC_E_SERVERCALL_RETRYLATER): the engine is kept, and
      # the request goes on (it fails or waits as it would). Any other failure: SAP Logon was closed or started again.
      $x = $_.Exception; while ($null -ne $x.InnerException) { $x = $x.InnerException }
      if ($x.HResult -eq -2147418111 -or $x.HResult -eq -2147417846) { return , $script:eng }
      Drop-Engine
    }
  }
  $rot = Get-SapGui
  $script:engAsks++
  $eng = T $rot 'GetScriptingEngine'
  if ($null -eq $eng) { throw 'NO_ENGINE: SAP GUI did not give its scripting engine (scripting is switched off in the SAP GUI options)' }
  $script:eng = $eng
  # Compiled here, once per host, before the first read needs it.
  [void](Box-Api)
  Share-Engine
  , $eng
}

# Puts the engine in the Global Interface Table. A thread that takes it from there gets a proxy of its own, to SAP
# GUI's process: its calls do not pass through this thread (live, 2026-12-22: a read thread read the connections while
# this thread slept without pumping), so a session that does not answer still holds that thread only. (The runtime's
# wrapper handed over as it is did as much there, but how it gets there is the runtime's affair; the table is explicit,
# and its failure is seen.) A read thread takes it once at once, so that the table is known to work before a read
# depends on it. Where it does not, each read thread asks SAP GUI for the engine, as it did before ("bind").
$TAKE_ENGINE = {
  param([int]$cookie)
  $e = [SapUiNative]::Take($cookie)
  [string][System.__ComObject].InvokeMember('Type', [System.Reflection.BindingFlags]'GetProperty, InvokeMethod', $null, $e, $null)
}
function Share-Engine {
  $script:engCookie = 0
  $script:takeFailures = 0
  if (-not $script:moniker) { $script:shareWhy = ''; return }
  if (-not $script:gitOn) { $script:shareWhy = 'switched off'; return }
  if (-not (Box-Api)) { $script:shareWhy = "C# does not compile here ($script:boxError)"; return }
  try { $cookie = [SapUiNative]::Share($script:eng) } catch { $script:shareWhy = Error-Text $_; return }
  $ps = [PowerShell]::Create()
  $ps.RunspacePool = (Read-Pool)
  [void]$ps.AddScript($TAKE_ENGINE).AddArgument($cookie)
  $h = $ps.BeginInvoke()
  $why = 'a read thread did not get it within 10 s'
  if ($h.AsyncWaitHandle.WaitOne(10000)) {
    try { $out = $ps.EndInvoke($h); if ($out.Count -and [string]$out[0]) { $why = '' } else { $why = 'a read thread got no answer from it' } }
    catch { $why = Error-Text $_ }
    $ps.Dispose()
  }
  if ($why) { try { [SapUiNative]::Unshare($cookie) } catch { }; $script:shareWhy = $why; return }
  $script:engCookie = $cookie
  $script:shareWhy = ''
}

function Drop-Engine {
  if ($script:engCookie) { try { [SapUiNative]::Unshare($script:engCookie) } catch { } }
  $script:engCookie = 0
  $script:eng = $null
  # The SAP GUI that comes next may be another version, with other member numbers.
  if ($script:fastCom) { [SapUiCom]::Forget() }
}

# How the read threads reach the engine: "git" (the Global Interface Table), "bind" (each asks SAP GUI, with why),
# "none" (no threads: the test fake).
function Engine-Facts {
  $via = 'bind'
  if (-not $script:moniker) { $via = 'none' } elseif ($script:engCookie) { $via = 'git' }
  $f = @{ via = $via; asks = $script:engAsks }
  if ($via -eq 'bind' -and $script:shareWhy) { $f.why = $script:shareWhy }
  $f
}

# ---- sessions that do not answer -------------------------------------------------
# A session stopped in the ABAP Debugger answers no scripting call, not even its Id, for as long as it is
# stopped; the debugger's own session does the same while the program runs (live, 2026-12-07). A call to
# such a session waits forever, and this host answers one request at a time: so a session is first read on
# a thread of its own, with a time limit, and one that does not answer is never called on this thread.

# The name the threads bind, as Get-SapGui does. (test/surfaces/sapgui/fake-host.ps1 replaces it with its fake.)
$script:moniker = 'SAPGUI'
$script:pool = $null
# Reads still waiting on a session that does not answer, by key: that key is not read again until it ends.
$script:stuck = @{}
# The session id last read at each place ("0/1": connection 0, its second session): a stopped session's id cannot be read.
$script:known = @{}
$READ_MS = 1500

# Run on a thread of the pool: one session, by id, by place ($c, $s), or the active one ($c -lt 0). The engine comes
# from the Global Interface Table ($cookie, Share-Engine); without a cookie the thread asks SAP GUI for it.
$READ_SESSION = {
  param([string]$moniker, [int]$c, [int]$s, [string]$sid, [int]$cookie)
  $ErrorActionPreference = 'Stop'
  $COM = [System.__ComObject]
  # Not $F: PowerShell's names ignore case, and $f below is the session's facts.
  $HOW = [System.Reflection.BindingFlags]::GetProperty -bor [System.Reflection.BindingFlags]::InvokeMethod
  function G($o, [string]$n, $a) { $r = $COM.InvokeMember($n, $HOW, $null, $o, $a); if ($r -is [System.DBNull]) { return , $null }; , $r }
  function T($o, [string]$n, $a) { try { $r = G $o $n $a; , $r } catch { , $null } }
  $asked = $false
  if ($cookie) {
    # The table failed this thread: said at once, not asked of SAP GUI here (End-Read counts it; the read has failed).
    try { $eng = [SapUiNative]::Take($cookie) }
    catch { $x = $_.Exception; while ($null -ne $x.InnerException) { $x = $x.InnerException }; $m = [string]$x.Message; if (-not $m) { $m = 'no reason given' }; return @{ gitError = $m } }
  }
  else {
    $rot = [System.Runtime.InteropServices.Marshal]::BindToMoniker($moniker)
    $asked = $true
    $eng = G $rot 'GetScriptingEngine'
  }
  if ($sid) { $ses = G $eng 'FindById' @($sid, $false) }
  elseif ($c -lt 0) { $ses = G $eng 'ActiveSession' }
  else { $ses = G (G (G (G $eng 'Children') 'ElementAt' @($c)) 'Children') 'ElementAt' @($s) }
  if ($null -eq $ses) { return @{ none = $true; asked = $asked } }
  $f = @{ id = [string](G $ses 'Id'); busy = [bool](G $ses 'Busy') }
  if ($asked) { $f.asked = $true }
  if ($f.busy) { return $f }
  $info = G $ses 'Info'
  $f.program = [string](T $info 'Program')
  $f.sessionNumber = [int](T $info 'SessionNumber')
  # The ABAP Debugger: its title names the session it debugs, "ABAP Debugger(1) ..."; its screen, where that one stopped.
  if ($f.program -eq 'RSTPDAMAIN') {
    $d = @{}
    $w = T (T $ses 'Children') 'ElementAt' @(0)
    $title = [string](T $w 'Text')
    if ($title -match '\((\d+)\)') { $d.session = [int]$Matches[1] }
    # "(Exclusive)": its steps do not commit the program's database work (debugger.ts isExclusive).
    if ($title -match '\(Exclusive\)') { $d.exclusive = $true }
    # A screen's flow logic (subscreen 0502), or ABAP code (0501: program, include, line, event type and name).
    $sub = 'wnd[0]/usr/ssubTPDAMAIN:SAPLSTPDA_CARRIER:0100/subSUB_PRG_INFO:SAPLSTPDA_CARRIER:'
    $spots = @(
      @('program', '0502/txtDYNPRO_INFO-PROGRAM'), @('screen', '0502/txtDYNPRO_INFO-DYNPNR'), @('line', '0502/txtDYNPRO_INFO-DYNPLINE'), @('event', '0502/txtDYNPRO_INFO-DYNPEVENT'),
      @('program', '0501/txtPROGRAM_INFO-PROGRAM'), @('include', '0501/txtPROGRAM_INFO-INCLUDE'), @('line', '0501/txtPROGRAM_INFO-LINE'), @('event', '0501/txtPROGRAM_INFO-EVENTTYPE'), @('eventName', '0501/txtPROGRAM_INFO-EVENTNAME'))
    foreach ($k in $spots) {
      # The parentheses: in PowerShell the comma binds before "+".
      $o = T $ses 'FindById' @(($sub + $k[1]), $false)
      if ($null -ne $o) { $v = ([string](T $o 'Text')).Trim(); if ($v) { $d[$k[0]] = $v } }
    }
    if ($d['eventName']) { $d['event'] = ([string]$d['event'] + ' ' + [string]$d['eventName']).Trim(); $d.Remove('eventName') }
    if ($d['include'] -and $d['include'] -eq $d['program']) { $d.Remove('include') }
    $f.debugger = $d
  }
  # The classic ABAP Debugger (/hset debugger=classic) takes over the debugged session's own window, which answers
  # while the program is stopped: ABAP code (screen 131) or a screen's flow logic (121). The current statement is
  # the source row whose ABDBG-ACTUAL shows an arrow; ABDBG-FLINE is the line of the first row shown.
  elseif ($f.program -eq 'SAPMSSY3') {
    $d = @{ classic = $true; session = $f.sessionNumber }
    $usr = 'wnd[0]/usr/'
    $spots = @(@('program', 'txtABDBG-REPID'), @('program', 'txtABDBG-DYNAME'), @('include', 'txtABDBG-SREPID'), @('screen', 'txtABDBG-DYNUMB'),
      @('event', 'boxABDBG-EVENT'), @('event', 'boxABDBG-DEVENT'), @('first', 'txtABDBG-FLINE'))
    foreach ($k in $spots) {
      if ($d[$k[0]]) { continue }
      $o = T $ses 'FindById' @(($usr + $k[1]), $false)
      if ($null -ne $o) { $v = ([string](T $o 'Text')).Trim(); if ($v) { $d[$k[0]] = $v } }
    }
    if ($d['first'] -match '^\d+$') {
      for ($r = 0; $r -lt 100; $r++) {
        $o = T $ses 'FindById' @(($usr + 'sub:SAPMSSY3:0131/txtABDBG-ACTUAL[' + $r + ',0]'), $false)
        if ($null -eq $o) { break }
        $ic = [string](T $o 'IconName')
        if ($ic -and $ic -ne 'B_SPCE') { $d['line'] = [string]([int]$d['first'] + $r); break }
      }
    }
    $d.Remove('first')
    if ($d['include'] -and $d['include'] -eq $d['program']) { $d.Remove('include') }
    $f.debugger = $d
  }
  $f
}

# The threads the reads run on.
function Read-Pool {
  if ($null -eq $script:pool) {
    # STA, as this thread: SAP GUI's scripting object answers DISP_E_UNKNOWNNAME to a thread of the multithreaded apartment.
    $p = [RunspaceFactory]::CreateRunspacePool(1, 16)
    $p.ApartmentState = [System.Threading.ApartmentState]::STA
    $p.Open()
    $script:pool = $p
  }
  $script:pool
}

# Starts a read on a thread; $null when the last read of that key still waits (the session still does not answer).
function Start-Read([string]$key, [int]$c, [int]$s, [string]$sid) {
  # No name to bind (the test fake, which lives on this thread only): every read is said to have failed.
  if (-not $script:moniker) { return @{ off = $true } }
  $old = $script:stuck[$key]
  if ($null -ne $old) {
    if (-not $old.handle.IsCompleted) { return $null }
    try { [void]$old.ps.EndInvoke($old.handle) } catch { }
    $old.ps.Dispose()
    $script:stuck.Remove($key)
  }
  $ps = [PowerShell]::Create()
  $ps.RunspacePool = (Read-Pool)
  [void]$ps.AddScript($READ_SESSION).AddArgument($script:moniker).AddArgument($c).AddArgument($s).AddArgument($sid).AddArgument($script:engCookie)
  @{ key = $key; ps = $ps; handle = $ps.BeginInvoke(); cookie = $script:engCookie }
}

# The read's answer; $null when it did not end by the deadline (it is kept: its key does not answer until it ends);
# @{ failed = $true } when it threw.
function End-Read($job, [DateTime]$deadline) {
  if ($null -eq $job) { return $null }
  if ($job['off']) { return @{ failed = $true } }
  $left = [int][Math]::Max(0, ($deadline - [DateTime]::UtcNow).TotalMilliseconds)
  if (-not $job.handle.AsyncWaitHandle.WaitOne($left)) { $script:stuck[$job.key] = $job; return $null }
  $out = $null
  try { $out = $job.ps.EndInvoke($job.handle) } catch { } finally { $job.ps.Dispose() }
  if ($null -eq $out -or $out.Count -eq 0) { return @{ failed = $true } }
  # .PSObject.BaseObject, not .BaseObject: on a hashtable that reads its key "BaseObject" ($null).
  $r = $out[0].PSObject.BaseObject
  if ($r -is [hashtable]) {
    if ($r['asked']) { $script:engAsks++ }
    if ($r['gitError']) {
      # The table failed a thread: that read failed. Twice in a row (its cookie still the engine's: not one revoked
      # since), and the threads ask SAP GUI from now on, until the engine is asked for again.
      if ($job.cookie -and $job.cookie -eq $script:engCookie) {
        $script:takeFailures += 1
        if ($script:takeFailures -ge 2) {
          try { [SapUiNative]::Unshare($script:engCookie) } catch { }
          $script:engCookie = 0
          $script:shareWhy = [string]$r['gitError']
        }
      }
      return @{ failed = $true }
    }
    if ($job.cookie) { $script:takeFailures = 0 }
  }
  , $r
}

# Every session of every connection, each read on its own thread: @{ c; s; facts } with facts $null where it does not answer.
function Read-Places($eng) {
  $jobs = New-List
  $c = 0
  foreach ($con in (Items (T $eng 'Children'))) {
    $n = 0
    $kids = T $con 'Children'
    if ($null -ne $kids) { $n = [int](T $kids 'Count') }
    for ($s = 0; $s -lt $n; $s++) { [void]$jobs.Add(@{ c = $c; s = $s; job = (Start-Read "place:$c/$s" $c $s '') }) }
    $c++
  }
  $deadline = [DateTime]::UtcNow.AddMilliseconds($READ_MS)
  foreach ($j in $jobs) {
    $j.facts = End-Read $j.job $deadline
    if ($null -ne $j.facts -and $j.facts.id) { $script:known["$($j.c)/$($j.s)"] = $j.facts.id }
  }
  , $jobs
}

# Why a session that did not answer cannot be used: "STOPPED: <debugger id>|<its number>|<where it stopped>",
# the debugger's part empty when no debugger is open.
function Stopped-Error($places) {
  foreach ($p in $places) {
    $d = $null
    if ($null -ne $p.facts) { $d = $p.facts['debugger'] }
    # The classic debugger holds no other session: it is the debugged session's own window.
    if ($null -eq $d -or $d['classic']) { continue }
    $at = ''
    if ($d['program']) { $at = [string]$d['program'] }
    if ($d['include']) { $at += " include $($d['include'])" }
    if ($d['screen']) { $at += " screen $($d['screen'])" }
    if ($d['line']) { $at += ", line $($d['line'])" }
    if ($d['event']) { $at += " ($($d['event']))" }
    return "STOPPED: $($p.facts.id)|$($p.facts.sessionNumber)|$at"
  }
  'STOPPED: ||'
}

function Get-Session($eng, [string]$sid) {
  $r = End-Read (Start-Read "id:$sid" 0 0 $sid) ([DateTime]::UtcNow.AddMilliseconds($READ_MS))
  # A read that threw says nothing about the session: it is reached as before, on this thread.
  if ($null -ne $r -and ($r['failed'] -or -not $r['none'])) {
    $s = T $eng 'FindById' @($sid, $false)
    if ($null -ne $s) { return , $s }
  }
  # Not found, or no answer: a session stopped in the debugger may be either. It is not called here.
  $places = Read-Places $eng
  if (@($places | Where-Object { $null -ne $_.facts -and $_.facts.id -eq $sid }).Count) {
    $s = T $eng 'FindById' @($sid, $false)
    if ($null -ne $s) { return , $s }
  }
  if ($null -eq $r -or @($places | Where-Object { $null -eq $_.facts }).Count) { throw (Stopped-Error $places) }
  throw "NO_SESSION: session $sid is closed"
}

# SAP GUI answers no call while a session is busy (a long roundtrip): wait a little, then say so.
function Wait-Ready($ses) {
  for ($i = 0; $i -lt 100; $i++) {
    if (-not [bool](T $ses 'Busy')) { return }
    Start-Sleep -Milliseconds 100
  }
  throw 'BUSY: the session is still busy with its last step'
}

function Rel([string]$id) {
  if ($script:prefix -and $id.StartsWith($script:prefix)) { return $id.Substring($script:prefix.Length) }
  $id
}

# ---- the host's C#: Windows message boxes, the engine for the read threads, fast COM reads --------
# SAP GUI says that SAP dropped the connection ("connection to partner '...' broken") only in a Windows dialog box:
# scripting still answers with the screen from before and takes keys that reach nothing (live, 2026-12-08). The
# dialogs (class #32770) of SAP GUI's process are read with Windows' own calls; src/surfaces/sapgui/dropped.ts judges them.
# The same C# puts the engine in COM's Global Interface Table for the read threads (Share-Engine), and reads SAP GUI's
# objects for G and T (SapUiCom): one compilation, as each costs about 0.3 s.
$script:boxApi = $null
$script:boxError = ''
function Box-Api {
  if ($null -eq $script:boxApi) {
    $script:boxApi = $false
    try {
      Add-Type -ReferencedAssemblies System.Web -TypeDefinition @'
using System; using System.Collections; using System.Collections.Generic; using System.Globalization; using System.Management.Automation; using System.Management.Automation.Internal;
using System.Runtime.CompilerServices; using System.Runtime.InteropServices; using System.Text;
public static class SapUiBoxes {
  delegate bool Each(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each f, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr p, Each f, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint how);
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int L, T, R, B; }
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessageTimeout(IntPtr h, uint m, IntPtr w, StringBuilder l, uint f, uint ms, out IntPtr r);
  static string Cls(IntPtr h) { var s = new StringBuilder(64); GetClassName(h, s, 64); return s.ToString(); }
  // WM_GETTEXT, not GetWindowText: that one reads no control of another process. A window that hangs gives "".
  static string Txt(IntPtr h) { var s = new StringBuilder(1024); IntPtr r; SendMessageTimeout(h, 0x000D, (IntPtr)1024, s, 2, 300, out r); return s.ToString(); }
  // The visible dialogs of the process of `mine` (a session's window handles): title, text, and owner:
  // "session" (one of `mine` owns it), "other" (another window owns it) or "" (none). A window of `mine` is no box:
  // SAP GUI's own popups (wnd[1], F4) are #32770 dialogs too, and scripting reads and answers them.
  public static List<string[]> List(long[] mine) {
    var own = new HashSet<long>(mine); var pids = new HashSet<uint>(); uint p;
    foreach (var m in mine) { GetWindowThreadProcessId((IntPtr)m, out p); if (p != 0) pids.Add(p); }
    return Find(pids, own);
  }
  // The visible dialogs of these processes (SAP GUI's, when scripting does not answer: boxes.ps1), owner "".
  public static List<string[]> OfProcesses(int[] ids) {
    var pids = new HashSet<uint>(); foreach (var i in ids) pids.Add((uint)i);
    return Find(pids, null);
  }
  static List<string[]> Find(HashSet<uint> pids, HashSet<long> own) {
    uint p;
    var found = new List<string[]>();
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h) || Cls(h) != "#32770") return true;
      if (own != null && own.Contains((long)h)) return true;
      // SAP GUI keeps some dialogs alive far off the screen (surfaces/diag/ps/input-lib.ps1 Sap-Windows): they are not open.
      RECT rc; if (!GetWindowRect(h, out rc) || rc.L <= -4000 || rc.R - rc.L <= 0) return true;
      GetWindowThreadProcessId(h, out p);
      if (!pids.Contains(p)) return true;
      var root = GetAncestor(h, 3);
      var owner = own == null || root == h || root == IntPtr.Zero ? "" : own.Contains((long)root) ? "session" : "other";
      var text = new StringBuilder();
      EnumChildWindows(h, (c, x) => {
        var k = Cls(c);
        if (k == "Static" || k == "Edit") { var t = Txt(c).Trim(); if (t.Length > 0 && text.Length < 1000) text.Append(t).Append('\n'); }
        return true;
      }, IntPtr.Zero);
      found.Add(new[] { Txt(h), text.ToString().Trim(), owner });
      return true;
    }, IntPtr.Zero);
    return found;
  }
}
// COM's Global Interface Table (Share-Engine): SAP GUI's engine registered once on the host's thread; a read thread
// takes a proxy of its own from it, which calls SAP GUI's process directly, not through the host's thread. The table is
// called through its raw interface: a runtime wrapper of it made on one thread cannot be used from another (the cast
// fails there: the interface has no proxy).
public static class SapUiNative {
  [DllImport("ole32.dll")] static extern int CoCreateInstance([In] ref Guid clsid, IntPtr outer, uint context, [In] ref Guid iid, out IntPtr table);
  delegate int RegisterFn(IntPtr self, IntPtr unk, [In] ref Guid iid, out int cookie);
  delegate int RevokeFn(IntPtr self, int cookie);
  delegate int GetFn(IntPtr self, int cookie, [In] ref Guid iid, out IntPtr unk);
  static readonly Guid Clsid = new Guid("00000323-0000-0000-C000-000000000046");
  static readonly Guid Iid = new Guid("00000146-0000-0000-C000-000000000046");
  static readonly Guid Dispatch = new Guid("00020400-0000-0000-C000-000000000046");
  static IntPtr Table() {
    Guid c = Clsid, i = Iid; IntPtr t;
    Marshal.ThrowExceptionForHR(CoCreateInstance(ref c, IntPtr.Zero, 1, ref i, out t));
    return t;
  }
  // The table's methods after IUnknown's three: RegisterInterfaceInGlobal, RevokeInterfaceFromGlobal, GetInterfaceFromGlobal.
  static T Slot<T>(IntPtr t, int n) where T : class {
    return Marshal.GetDelegateForFunctionPointer(Marshal.ReadIntPtr(Marshal.ReadIntPtr(t), n * IntPtr.Size), typeof(T)) as T;
  }
  public static int Share(object o) {
    IntPtr d = Marshal.GetIDispatchForObject(o), t = Table();
    try { Guid i = Dispatch; int cookie; Marshal.ThrowExceptionForHR(Slot<RegisterFn>(t, 3)(t, d, ref i, out cookie)); return cookie; }
    finally { Marshal.Release(t); Marshal.Release(d); }
  }
  public static object Take(int cookie) {
    IntPtr t = Table(), d = IntPtr.Zero;
    try { Guid i = Dispatch; Marshal.ThrowExceptionForHR(Slot<GetFn>(t, 5)(t, cookie, ref i, out d)); return Marshal.GetObjectForIUnknown(d); }
    finally { Marshal.Release(t); if (d != IntPtr.Zero) Marshal.Release(d); }
  }
  public static void Unshare(int cookie) {
    IntPtr t = Table();
    try { Marshal.ThrowExceptionForHR(Slot<RevokeFn>(t, 4)(t, cookie)); } finally { Marshal.Release(t); }
  }
}
[ComImport, Guid("00020400-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface SapUiDispatch {
  [PreserveSig] int GetTypeInfoCount(out int n);
  [PreserveSig] int GetTypeInfo(int i, int lcid, out IntPtr info);
  [PreserveSig] int GetIDsOfNames([In] ref Guid none, [In, MarshalAs(UnmanagedType.LPArray, ArraySubType = UnmanagedType.LPWStr)] string[] names, int n, int lcid, [Out, MarshalAs(UnmanagedType.LPArray)] int[] ids);
  [PreserveSig] int Invoke(int id, [In] ref Guid none, int lcid, ushort flags, [In] ref System.Runtime.InteropServices.ComTypes.DISPPARAMS p, IntPtr result, IntPtr excep, IntPtr argErr);
}
// What G and T read: as Type.InvokeMember (the same flags and language, the same values and errors, on the calling
// thread), without asking SAP GUI for a member's number (its DISPID) on every read: InvokeMember asks each time, and
// each question is a call to SAP GUI's process. An object's numbers hold as long as the object does (COM's rule), so
// they are kept with it. The controls of one type share them, once their type is known (As): a screen's controls are
// many objects read once each. A name an object does not have is asked again each time, never kept for its type.
public static class SapUiCom {
  const int English = 0x0409, UnknownName = unchecked((int)0x80020006), Excepted = unchecked((int)0x80020009);
  // False once a control's Id or Type had a number of its own (As): then each object is asked for its own numbers.
  public static bool Share = true;
  static ConditionalWeakTable<object, Dictionary<string, int>> ids = new ConditionalWeakTable<object, Dictionary<string, int>>();
  static readonly Dictionary<string, Dictionary<string, int>> types = new Dictionary<string, Dictionary<string, int>>();
  // Id and Type, which every control has under one number: what is read before a control's type is known.
  static Dictionary<string, int> common = new Dictionary<string, int>();

  public static void Forget() {
    types.Clear(); common = new Dictionary<string, int>(); ids = new ConditionalWeakTable<object, Dictionary<string, int>>();
  }
  static void Use(object o, Dictionary<string, int> table) { ids.Remove(o); ids.Add(o, table); }
  // For a control whose type is not known yet: only its Id and Type are read before As.
  public static void Common(object o) { if (Share && o != null) Use(o, common); }
  // The control is of this type. The first of each type, and every shell (a grid, a tree and an editor are all
  // "GuiShell"), says its own numbers of Id and Type. False when they are not the common ones: what was read of it is
  // wrong and is to be read again, and nothing is shared from then on.
  public static bool As(object o, string type) {
    if (!Share || o == null) return true;
    Dictionary<string, int> table;
    if (types.TryGetValue(type, out table)) { Use(o, table); return true; }
    table = new Dictionary<string, int>();
    bool sure = type != "" && !type.EndsWith("Shell");
    foreach (var c in common) {
      int id, hr = Number(o, c.Key, out id);
      if (hr == 0 ? id != c.Value : hr == UnknownName) { Share = false; Use(o, new Dictionary<string, int>()); return false; }
      if (hr == 0) table[c.Key] = id; else sure = false;
    }
    Use(o, table);
    if (sure) types[type] = table;
    return true;
  }
  // The items of a collection whose items are all of one kind and have no Type (a dropdown's entries, a table's columns).
  public static void Kin(object o, string kind) {
    if (!Share || o == null) return;
    Dictionary<string, int> table;
    if (!types.TryGetValue(kind, out table)) types[kind] = table = new Dictionary<string, int>();
    Use(o, table);
  }

  static int Number(object o, string name, out int id) {
    var d = o as SapUiDispatch; var got = new int[1]; var none = Guid.Empty;
    int hr = d.GetIDsOfNames(ref none, new[] { name }, 1, English, got);
    id = got[0];
    return hr;
  }
  static Exception Error(int hr, string said) {
    if (string.IsNullOrEmpty(said)) said = Marshal.GetExceptionForHR(hr, new IntPtr(-1)).Message;
    return new COMException(said, hr);
  }
  // Null when the object has no such member or SAP GUI refuses.
  public static object Try(object o, string name, object[] args) {
    try { return Get(o, name, args); } catch { return null; }
  }
  public static object Get(object o, string name, object[] args) {
    var d = o as SapUiDispatch;
    if (d == null) throw new MissingMemberException("Method 'System.__ComObject." + name + "' not found.");
    var table = ids.GetOrCreateValue(o);
    int id, hr;
    if (!table.TryGetValue(name, out id)) {
      hr = Number(o, name, out id);
      if (hr != 0) throw Error(hr, null);
      table[name] = id;
    }
    // VARIANTs, last argument first, then the result; then EXCEPINFO, eight pointers long.
    int size = IntPtr.Size == 8 ? 24 : 16, word = IntPtr.Size, n = args == null ? 0 : args.Length;
    IntPtr mem = Marshal.AllocCoTaskMem(size * (n + 1) + 8 * word), res = At(mem, size * n), ex = At(res, size);
    for (int i = 0; i < size * (n + 1) + 8 * word; i += 4) Marshal.WriteInt32(mem, i, 0);
    try {
      for (int i = 0; i < n; i++) Marshal.GetNativeVariantForObject(args[n - 1 - i], At(mem, size * i));
      var p = new System.Runtime.InteropServices.ComTypes.DISPPARAMS { rgvarg = n == 0 ? IntPtr.Zero : mem, cArgs = n };
      var none = Guid.Empty;
      // DISPATCH_METHOD | DISPATCH_PROPERTYGET, as G and T say it.
      hr = d.Invoke(id, ref none, English, 3, ref p, res, ex, IntPtr.Zero);
      if (hr == Excepted) { int code = Marshal.ReadInt32(ex, 7 * word); throw Error(code != 0 ? code : hr, Text(Marshal.ReadIntPtr(ex, 2 * word))); }
      if (hr != 0) throw Error(hr, null);
      var value = Marshal.GetObjectForNativeVariant(res);
      return value is DBNull ? null : value;
    }
    finally {
      for (int i = 0; i <= n; i++) VariantClear(At(mem, size * i));
      for (int i = 1; i <= 3; i++) Marshal.FreeBSTR(Marshal.ReadIntPtr(ex, i * word));
      Marshal.FreeCoTaskMem(mem);
    }
  }
  static string Text(IntPtr bstr) { return bstr == IntPtr.Zero ? null : Marshal.PtrToStringBSTR(bstr); }
  static IntPtr At(IntPtr p, int by) { return new IntPtr(p.ToInt64() + by); }
  [DllImport("oleaut32.dll")] static extern int VariantClear(IntPtr v);
}
// Write-Json, character for character.
public static class SapUiJson {
  static string Quoted(string s) { return System.Web.HttpUtility.JavaScriptStringEncode(s, true); }
  public static void Write(object v, StringBuilder sb) {
    if (v == AutomationNull.Value) v = null;
    var wrapped = v as PSObject; if (wrapped != null) v = wrapped.BaseObject;
    if (v == null) { sb.Append("null"); return; }
    if (v is string) { sb.Append(Quoted((string)v)); return; }
    if (v is bool) { sb.Append((bool)v ? "true" : "false"); return; }
    if (v is int || v is long || v is double || v is decimal || v is float || v is short || v is byte) { sb.Append(((IConvertible)v).ToString(CultureInfo.InvariantCulture)); return; }
    var map = v as IDictionary; var first = true;
    if (map != null) {
      sb.Append('{');
      foreach (var k in map.Keys) { if (!first) sb.Append(','); first = false; sb.Append(Quoted(Said(k))).Append(':'); Write(map[k], sb); }
      sb.Append('}'); return;
    }
    var list = v as IEnumerable;
    if (list != null) {
      sb.Append('[');
      foreach (var x in list) { if (!first) sb.Append(','); first = false; Write(x, sb); }
      sb.Append(']'); return;
    }
    sb.Append(Quoted(Said(v)));
  }
  // PowerShell's [string].
  static string Said(object v) { return (string)LanguagePrimitives.ConvertTo(v, typeof(string), CultureInfo.InvariantCulture); }
}
'@
      $script:fastCom = $true
      $script:boxApi = $true
    }
    # Where Windows PowerShell may not compile (constrained language mode, no temporary folder), no box is read and G
    # and T stay with InvokeMember; doctor-local says why.
    catch { $script:boxError = Error-Text $_ }
  }
  $script:boxApi
}

# The dialog boxes open in SAP GUI's process, for one session: each @{ title; text; owner } (SapUiBoxes.List).
# Only this session's own windows are asked for their handle: another session may answer no call (the debugger).
# A box titled as one of the session's windows is that window (a popup whose handle scripting did not give): left out.
function Box-Facts($ses) {
  $out = New-List
  $mine = New-Object System.Collections.Generic.List[long]
  $titles = @{}
  foreach ($w in (Items (T $ses 'Children'))) {
    $h = T $w 'Handle'; if ($h) { $mine.Add([long]$h) }
    $t = ([string](T $w 'Text')).Trim(); if ($t) { $titles[$t] = $true }
  }
  if ($mine.Count -eq 0 -or -not (Box-Api)) { return , $out }
  foreach ($b in [SapUiBoxes]::List($mine.ToArray())) {
    if ($titles.ContainsKey(([string]$b[0]).Trim())) { continue }
    [void]$out.Add(@{ title = $b[0]; text = $b[1]; owner = $b[2] })
  }
  , $out
}

# SAP GUI's amodal windows (class "DialogBox Container Class": the Performance Assistant, where F1 help goes with
# SAP's default setting) are top-level windows of its process that scripting does not reach: the session keeps wnd[0]
# alone (live, ECC and S/4, M5 checks 2026-12-25). The help (src/session/help.ts) names the one its F1 opened and closes
# it again, as a person's x does; any other is left open. Compiled apart from Box-Api: a failure here leaves the dialog
# boxes read.
$script:amodalApi = $null
$script:amodalError = ''
function Amodal-Api {
  if ($null -eq $script:amodalApi) {
    $script:amodalApi = $false
    try {
      Add-Type -TypeDefinition @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Text; using System.Text.RegularExpressions;
public static class SapUiAmodal {
  delegate bool Each(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each f, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint how);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessageTimeout(IntPtr h, uint m, IntPtr w, StringBuilder l, uint f, uint ms, out IntPtr r);
  const string Amodal = "DialogBox Container Class";
  // The Performance Assistant's title, as src/session/help.ts ASSISTANT: the only one of them Close sends the x to.
  static readonly Regex Assistant = new Regex(@"\bperformance[ -]?assist(?:ant|ent)\b", RegexOptions.IgnoreCase);
  static string Cls(IntPtr h) { var s = new StringBuilder(64); GetClassName(h, s, 64); return s.ToString(); }
  static string Txt(IntPtr h) { var s = new StringBuilder(512); IntPtr r; SendMessageTimeout(h, 0x000D, (IntPtr)512, s, 2, 300, out r); return s.ToString(); }
  static HashSet<uint> Pids(long[] mine) {
    var pids = new HashSet<uint>(); uint p;
    foreach (var m in mine) { GetWindowThreadProcessId(new IntPtr(m), out p); if (p != 0) pids.Add(p); }
    return pids;
  }
  // The visible amodal windows of the process of `mine` (a session's window handles): handle, title, and owner
  // ("session": one of `mine` owns it; "other": another window does; "": none).
  public static List<string[]> List(long[] mine) {
    var own = new HashSet<long>(mine); var pids = Pids(mine);
    var found = new List<string[]>();
    EnumWindows((h, l) => {
      uint p;
      if (!IsWindowVisible(h) || Cls(h) != Amodal) return true;
      GetWindowThreadProcessId(h, out p);
      if (!pids.Contains(p)) return true;
      var root = GetAncestor(h, 3);
      var owner = root == h || root == IntPtr.Zero ? "" : own.Contains(root.ToInt64()) ? "session" : "other";
      found.Add(new[] { h.ToInt64().ToString(), Txt(h), owner });
      return true;
    }, IntPtr.Zero);
    return found;
  }
  // Closes the Performance Assistant as a person's x does, by handle: only a visible amodal window with its title in
  // the process of `mine`, never another window. The x sends WM_SYSCOMMAND SC_CLOSE, and SAP GUI hides the window, to
  // show it again at the next F1. WM_CLOSE destroyed it behind SAP's control framework: the next F1 ended the
  // transaction with a short dump (live, M5 checks 2026-12-26, ECC and S/4). The x raises the window's close event,
  // which the ABAP program that owns it handles: of the Performance Assistant SAP's help, which writes nothing; of any
  // other amodal window the application's code, outside the guard, so no other title.
  public static bool Close(long handle, long[] mine) {
    var h = new IntPtr(handle); uint p;
    if (handle == 0 || !IsWindowVisible(h) || Cls(h) != Amodal) return false;
    GetWindowThreadProcessId(h, out p);
    if (!Pids(mine).Contains(p) || !Assistant.IsMatch(Txt(h))) return false;
    return PostMessage(h, 0x0112, (IntPtr)0xF060, IntPtr.Zero);
  }
}
'@
      $script:amodalApi = $true
    }
    catch { $script:amodalError = Error-Text $_ }
  }
  $script:amodalApi
}

# The window handles of a session's windows, for Windows' calls about its process.
function Session-Handles($ses) {
  $mine = New-Object System.Collections.Generic.List[long]
  foreach ($w in (Items (T $ses 'Children'))) { $h = T $w 'Handle'; if ($h) { $mine.Add([long]$h) } }
  , $mine
}

# SAP GUI's amodal windows of this session's process, as @{ handle; title }: not those another window owns (another
# session's). Nothing sent to SAP. `error` when they cannot be read.
function Op-Outside($req) {
  $ses = Get-Session (Get-Engine) ([string]$req['session'])
  $out = New-List
  if (-not (Amodal-Api)) { return @{ windows = $out; error = $script:amodalError } }
  $mine = Session-Handles $ses
  if ($mine.Count -eq 0) { return @{ windows = $out } }
  foreach ($w in [SapUiAmodal]::List($mine.ToArray())) {
    if ([string]$w[2] -eq 'other') { continue }
    [void]$out.Add(@{ handle = [string]$w[0]; title = [string]$w[1] })
  }
  @{ windows = $out }
}

# Closes the Performance Assistant by its handle (WM_SYSCOMMAND SC_CLOSE, as a person's click on its x).
# SapUiAmodal.Close refuses any other window.
function Op-CloseOutside($req) {
  $ses = Get-Session (Get-Engine) ([string]$req['session'])
  $handle = [long]0
  if (-not [long]::TryParse([string]$req['handle'], [ref]$handle) -or -not (Amodal-Api)) { return @{ closed = $false } }
  $mine = Session-Handles $ses
  if ($mine.Count -eq 0) { return @{ closed = $false } }
  @{ closed = [bool][SapUiAmodal]::Close($handle, $mine.ToArray()) }
}

# Adds the session's dialog boxes to $res, and its connection's string (whose partner a box may name), when there are any.
function Add-Boxes($ses, $res) {
  $boxes = Box-Facts $ses
  if ($boxes.Count -eq 0) { return }
  $res.boxes = $boxes
  $res.connectionString = [string](T (T $ses 'Parent') 'ConnectionString')
}

# ---- sessions -------------------------------------------------------------------

function Session-Facts($ses) {
  $f = @{ id = [string](T $ses 'Id'); busy = [bool](T $ses 'Busy') }
  if ($f.busy) { return $f }
  $info = T $ses 'Info'
  if ($null -ne $info) {
    $f.system = [string](T $info 'SystemName')
    $f.client = [string](T $info 'Client')
    $f.user = [string](T $info 'User')
    $f.transaction = [string](T $info 'Transaction')
    $f.program = [string](T $info 'Program')
    $f.screen = [string](T $info 'ScreenNumber')
    $f.sessionNumber = [int](T $info 'SessionNumber')
    $f.language = [string](T $info 'Language')
  }
  $script:prefix = $f.id + '/'
  $wins = New-List
  foreach ($w in (Items (T $ses 'Children'))) {
    [void]$wins.Add(@{ id = (Rel ([string](T $w 'Id'))); title = [string](T $w 'Text') })
  }
  $f.windows = $wins
  $aw = T $ses 'ActiveWindow'
  if ($null -ne $aw) { $f.activeWindow = Rel ([string](T $aw 'Id')) }
  Add-Boxes $ses $f
  $f
}

function Op-Sessions {
  $eng = Get-Engine
  # The active session may be one that does not answer: its id is read on a thread too.
  $act = Start-Read 'active' -1 0 ''
  $places = Read-Places $eng
  $active = ''
  $a = End-Read $act ([DateTime]::UtcNow.AddMilliseconds(200))
  if ($null -ne $a -and $a['id']) { $active = [string]$a['id'] }
  elseif ($null -ne $a -and $a['failed']) {
    $as = T $eng 'ActiveSession'
    if ($null -ne $as) { $active = [string](T $as 'Id') }
  }
  $cons = New-List
  $c = 0
  foreach ($con in (Items (T $eng 'Children'))) {
    $co = @{
      id = [string](T $con 'Id')
      description = [string](T $con 'Description')
      disabledByServer = [bool](T $con 'DisabledByServer')
    }
    $sessions = New-List
    $stopped = New-List
    foreach ($p in @($places | Where-Object { $_.c -eq $c })) {
      if ($null -eq $p.facts) {
        # It does not answer: said with the id it had when it last did, if this host read it then.
        $st = @{}
        $was = $script:known["$c/$($p.s)"]
        if ($was) { $st.id = $was }
        [void]$stopped.Add($st)
        continue
      }
      $ses = $null
      if (-not $p.facts['failed'] -and -not $p.facts['none']) { $ses = T $eng 'FindById' @($p.facts.id, $false) }
      # A read that threw, as on a SAP GUI without these threads: the session is read here, as before.
      if ($null -eq $ses -and $p.facts['failed']) { $ses = T (T $con 'Children') 'ElementAt' @($p.s) }
      if ($null -eq $ses) { continue }
      $f = Session-Facts $ses
      if ($null -ne $p.facts['debugger']) { $f.debugger = $p.facts['debugger'] }
      [void]$sessions.Add($f)
    }
    $co.sessions = $sessions
    if ($stopped.Count) { $co.stopped = $stopped }
    [void]$cons.Add($co)
    $c++
  }
  @{ active = $active; connections = $cons }
}

function Op-Info($req) {
  $ses = Get-Session (Get-Engine) ([string]$req['session'])
  Session-Facts $ses
}

# ---- screen ---------------------------------------------------------------------

# The session a screen read walks (Op-Screen): More-Buttons finds the buttons behind a toolbar's "More" in it.
$script:ses = $null
$SKIP = @{}
foreach ($t in 'GuiUserArea', 'GuiSimpleContainer', 'GuiScrollContainer', 'GuiCustomControl', 'GuiContainerShell',
  'GuiSplitterContainer', 'GuiDockShell', 'GuiTitlebar', 'GuiMenubar', 'GuiTabStrip', 'GuiMenu', 'GuiOkCodeField') { $SKIP[$t] = $true }

function Shown($tree, [string]$k, $seen) {
  if ($seen.ContainsKey($k)) { return $seen[$k] }
  $parent = ''
  try { $parent = [string](G $tree 'GetParent' @($k)) } catch { $parent = '' }
  $ok = $true
  if ($parent.Trim()) {
    try { $ok = [bool](G $tree 'IsFolderExpanded' @($parent)) -and (Shown $tree $parent $seen) }
    catch { $ok = Shown $tree $parent $seen }
  }
  $seen[$k] = $ok
  $ok
}

# Where a tree is scrolled to: the index of its top node among the nodes on show ($keys), and about how many
# nodes it shows (its height over a node's, less one for a scrollbar, and one more for a column tree's header).
# Too few costs a scroll; too many leaves a node behind the scrollbar said on screen. $null when SAP GUI does not say.
function Tree-View($o, $keys) {
  $top = [string](T $o 'TopNode')
  if (-not $top) { return $null }
  $at = $keys.IndexOf($top)
  if ($at -lt 0) { return $null }
  $rows = 0
  $h = T $o 'Height'
  $nh = T $o 'GetNodeHeight' @($top)
  if ($null -ne $h -and $null -ne $nh -and [int]$nh -gt 0) { $rows = [int][Math]::Floor([int]$h / [int]$nh) - 1 }
  $cn = $null
  try { $cn = G $o 'GetColumnNames' } catch { $cn = $null }
  if ($null -ne $cn) { $rows-- }
  if ($rows -lt 1) { return $null }
  @{ top = $at; visible = $rows }
}

# Brings a node of a tree into view before an action on it (and an item, sideways): a read of the tree lists nodes
# the tree is scrolled away from, and a click is made where a person sees the node. Nothing fails here: the action
# itself says what SAP GUI refused.
function Tree-Into-View($o, [string]$node, [string]$col) {
  try {
    $all = Strings (G $o 'GetAllNodeKeys')
    $seen = New-Object 'System.Collections.Generic.Dictionary[string,bool]'
    $keys = New-List
    foreach ($k in $all) { if (Shown $o $k $seen) { [void]$keys.Add($k) } }
    $at = $keys.IndexOf($node)
    $v = Tree-View $o $keys
    if ($at -ge 0 -and $null -ne $v -and ($at -lt $v.top -or $at -ge $v.top + $v.visible)) {
      # SAP GUI takes a top node only with a page of nodes below it: near the end, the node that shows the last page.
      try { S $o 'TopNode' $node }
      catch { try { S $o 'TopNode' ([string]$keys[[Math]::Min($at, [Math]::Max(0, $keys.Count - $v.visible))]) } catch { } }
    }
  } catch { }
  if ($col) { try { M $o 'EnsureVisibleHorizontalItem' @($node, $col) } catch { } }
}

# What a double-click on a tree node may change, as one text: the session's last server communication (round trips,
# flushes, response and interpretation times: SAP GUI says them for the last one, not a running count, so each may
# repeat: live ECC 2026-12-15, Enter twice gave 1, 0, 47 twice), the screen, the window's title, the status bar and
# whether the node is expanded. $null when SAP GUI does not say its round trips: then nothing is sent after it.
function Tree-Mark($ses, $o, [string]$node) {
  $info = T $ses 'Info'
  if ($null -eq $info) { return $null }
  $n = T $info 'RoundTrips'
  if ($null -eq $n) { return $null }
  $open = ''
  try { if ([bool](G $o 'IsFolder' @($node))) { $open = [string][bool](G $o 'IsFolderExpanded' @($node)) } } catch { $open = '' }
  $title = ''
  try { $title = [string](T (T $ses 'ActiveWindow') 'Text') } catch { $title = '' }
  $bar = ''
  try { $bar = [string](T (T $ses 'FindById' @('wnd[0]/sbar', $false)) 'Text') } catch { $bar = '' }
  @([string]$n, [string](T $info 'Flushes'), [string](T $info 'ResponseTime'), [string](T $info 'InterpretationTime'), [string](T $info 'Program'), [string](T $info 'ScreenNumber'), $title, $bar, $open) -join '|'
}

function Norm-Text([string]$t) { ($t -replace '\s+', ' ').Trim().ToLowerInvariant() }

# A node of a tree by its key as the view shows it (trimmed; SAP GUI pads keys with spaces), else by its text.
function Tree-Node($o, [string]$node) {
  $keys = Strings (G $o 'GetAllNodeKeys')
  foreach ($k in $keys) { if ($k.Trim() -eq $node.Trim()) { return $k } }
  $want = Norm-Text $node
  $hits = New-List
  foreach ($k in $keys) { if ((Norm-Text (Node-Text $o $k)) -eq $want) { [void]$hits.Add($k) } }
  if ($hits.Count -eq 1) { return [string]$hits[0] }
  if ($hits.Count -gt 1) {
    $ks = New-List
    foreach ($k in $hits) { [void]$ks.Add($k.Trim()) }
    throw "NO_NODE: `"$node`" is the text of $($hits.Count) nodes ($($ks -join ', ')): name one by its key, {node <key>} in the view"
  }
  throw "NO_NODE: no node `"$node`" in the tree: name a node by its key as the view shows it, {node <key>}, or by its text"
}

# A node's text: SAP GUI's node text, else (a column tree that keeps it in an item: SPRO) the text of the column that
# holds it, found once per tree and action ($script:textCol, by the tree's id and columns; Op-Act empties it: the same
# id is another tree on another screen). A tree where no column held a text yet is looked at again for the next node.
$script:textCol = @{}
function Node-Text($o, [string]$k) {
  $t = [string](T $o 'GetNodeTextByKey' @($k))
  if ($t.Trim()) { return $t.Trim() }
  $names = $null
  try { $cn = G $o 'GetColumnNames'; if ($null -ne $cn) { $names = Strings $cn } } catch { $names = $null }
  if ($null -eq $names) { return '' }
  $id = [string](T $o 'Id') + '|' + ($names -join '|')
  if (-not $script:textCol.ContainsKey($id)) {
    foreach ($c in $names) { if (([string](T $o 'GetItemText' @($k, $c))).Trim()) { $script:textCol[$id] = $c; break } }
    if (-not $script:textCol.ContainsKey($id)) { return '' }
  }
  ([string](T $o 'GetItemText' @($k, $script:textCol[$id]))).Trim()
}

# A column of a tree by its name as the view shows it (trimmed), else by its title ("Dialog Structure" for Column1).
function Tree-Column($o, [string]$col) {
  if (-not $col) { return '' }
  $names = $null
  try { $names = Strings (G $o 'GetColumnNames') } catch { return $col }
  foreach ($c in $names) { if ($c.Trim() -eq $col.Trim()) { return $c } }
  foreach ($c in $names) { if ((Norm-Text ([string](T $o 'GetColumnTitleFromName' @($c)))) -eq (Norm-Text $col)) { return $c } }
  $col
}

# The column of a column tree whose item shows a node's text; '' for a tree without columns or without such an item.
function Text-Column($o, [string]$node) {
  $names = $null
  try { $cn = G $o 'GetColumnNames'; if ($null -ne $cn) { $names = Strings $cn } } catch { $names = $null }
  if ($null -eq $names -or $names.Count -eq 0) { return '' }
  $text = Norm-Text (Node-Text $o $node)
  if (-not $text) { return '' }
  # Only the item that shows the node's text: another one (a checkbox, a button, a value) has its own event.
  foreach ($c in $names) { if ((Norm-Text ([string](T $o 'GetItemText' @($node, $c)))) -eq $text) { return $c } }
  ''
}

# Walks a tree down a path of node texts or keys (" > " between them): each names a node among the children of the one
# before (the first may name one below the top), and each but the last is expanded, the last too with $expandLast.
# Returns the last node's key. NO_NODE with the nodes there when a text names none or several.
function Tree-Path($ses, [string]$id, [string]$path, [bool]$expandLast) {
  $steps = @($path -split ' > ')
  $o = G $ses 'FindById' @($id)
  $parent = ''
  $parentText = ''
  for ($i = 0; $i -lt $steps.Count; $i++) {
    $want = Norm-Text $steps[$i]
    $keys = Strings (G $o 'GetAllNodeKeys')
    $kids = New-List
    foreach ($k in $keys) {
      $p = ''
      try { $p = [string](G $o 'GetParent' @($k)) } catch { $p = '' }
      if ($p.Trim() -eq $parent.Trim()) { [void]$kids.Add($k) }
    }
    $keyed = $kids
    if ($i -eq 0) { $keyed = $keys }
    $hit = Tree-Pick $o $kids $want $keyed
    if ($null -eq $hit -and $i -eq 0) { $hit = Tree-Pick $o $keys $want $keys }
    $where = 'at the top of the tree'
    if ($parent) { $where = "under `"$parentText`"" }
    if ($null -eq $hit) {
      $names = New-List
      foreach ($k in $kids) { if ($names.Count -lt 25) { [void]$names.Add('"' + (Node-Text $o $k) + '"') } }
      $so = ''
      if ($i -gt 0) { $so = " Expanded so far: $(($steps[0..($i - 1)]) -join ' > ')." }
      throw "NO_NODE: tree path: no node `"$($steps[$i])`" $where; its nodes are $($names -join ', ').$so"
    }
    if ($hit -is [System.Collections.IList]) {
      foreach ($k in $hit) { if (-not $kids.Contains($k)) { $where = 'in the tree' } }
      throw "NO_NODE: tree path: `"$($steps[$i])`" fits $($hit.Count) nodes ${where}: $(Tree-Several $o $hit $want)"
    }
    $last = $i -eq ($steps.Count - 1)
    $folder = $false
    try { $folder = [bool](G $o 'IsFolder' @($hit)) } catch { $folder = $false }
    if (-not $last -and -not $folder) { throw "NO_NODE: tree path: `"$(Node-Text $o $hit)`" has no nodes below it, so `"$($steps[$i + 1])`" is not under it" }
    if ($folder -and (-not $last -or $expandLast)) {
      $open = $false
      try { $open = [bool](G $o 'IsFolderExpanded' @($hit)) } catch { $open = $false }
      if (-not $open) {
        Tree-Into-View $o $hit ''
        M $o 'ExpandNode' @($hit)
        # An expand may fetch the node's children from SAP (SPRO): the tree is found again after it.
        Wait-Ready $ses
        $o = G $ses 'FindById' @($id)
      }
    }
    $parent = [string]$hit
    $parentText = (Node-Text $o $hit)
  }
  $parent
}

# The nodes that fit a step, each with its key as a path step takes it (and its text, when that is not the step's own),
# then what to write: the whole text only when the texts differ (GitHub #273; surfaces/webgui/trees.ts severalFit).
function Tree-Several($o, $hits, [string]$want) {
  $texts = New-List
  $same = $true
  $isKey = $false
  foreach ($k in $hits) {
    $t = Norm-Text (Node-Text $o $k)
    if ($t -ne $want) { $same = $false }
    # One node's key and another one's text, or a key with ">", which parts the steps: only "node" takes it.
    if ((Norm-Text $k) -eq $want -or $k.Contains('>')) { $isKey = $true }
    if (-not $texts.Contains($t)) { [void]$texts.Add($t) }
  }
  $names = New-List
  foreach ($k in $hits) {
    if ($names.Count -ge 10) { break }
    $key = 'key "' + $k.Trim() + '"'
    if ($same) { [void]$names.Add($key) } else { [void]$names.Add('"' + (Node-Text $o $k) + '" ' + $key) }
  }
  $more = ''
  if ($hits.Count -gt $names.Count) { $more = " and $($hits.Count - $names.Count) more" }
  $advice = 'Write the key of the one meant as this step of "path"'
  if ($isKey) { $advice = 'Give the key of the one meant as "node", without "path"' }
  elseif ($texts.Count -eq $hits.Count) { $advice = 'Write the whole text of the one meant, or its key, as this step of "path"' }
  "$($names -join ', ')$more. $advice"
}

# The node of $keys a text names: the same text, else the only one that starts with it, else the only one that holds
# it. $null for none; the list of them when several fit. $keyed: where a key is looked for (the first step may name a
# node below the top): a node with that very key goes before a text that only holds it.
function Tree-Pick($o, $keys, [string]$want, $keyed) {
  $texts = @{}
  foreach ($k in $keys) { $texts[$k] = Norm-Text (Node-Text $o $k) }
  foreach ($mode in 'same', 'starts', 'holds') {
    $hits = New-List
    if ($mode -eq 'same') { foreach ($k in $keyed) { if ((Norm-Text $k) -eq $want) { [void]$hits.Add($k) } } }
    foreach ($k in $keys) {
      if ($hits.Contains($k)) { continue }
      $t = $texts[$k]
      $fits = switch ($mode) { 'same' { $t -eq $want } 'starts' { $t.StartsWith($want) } 'holds' { $t.Contains($want) } }
      if ($fits) { [void]$hits.Add($k) }
    }
    # A key found outside $keys: a node there with that very text fits as well.
    if ($mode -eq 'same' -and @($hits | Where-Object { -not $keys.Contains($_) }).Count) {
      foreach ($k in $keyed) { if (-not $hits.Contains($k) -and (Norm-Text (Node-Text $o $k)) -eq $want) { [void]$hits.Add($k) } }
    }
    if ($hits.Count -eq 1) { return [string]$hits[0] }
    if ($hits.Count -gt 1) { return , $hits }
  }
  $null
}

# A GridView's toolbar buttons. An empty id is a separator. A failure here must not drop the rows already read.
function Grid-Toolbar($o, $n) {
  $bc = T $o 'ToolbarButtonCount'
  if ($null -eq $bc -or [int]$bc -lt 1) { return }
  $btns = New-List
  for ($i = 0; $i -lt [int]$bc; $i++) {
    try {
      $bid = [string](G $o 'GetToolbarButtonId' @($i))
      if (-not $bid) { continue }
      $txt = [string](G $o 'GetToolbarButtonText' @($i))
      $tip = [string](G $o 'GetToolbarButtonTooltip' @($i))
      $bt = [string](T $o 'GetToolbarButtonType' @($i))
      $b = @{ id = $bid; text = $txt; tip = $tip; type = $bt }
      # A button SAP greys out takes no click: the view says so, as on Web GUI.
      $en = T $o 'GetToolbarButtonEnabled' @($i)
      if ($null -ne $en -and -not [bool]$en) { $b.disabled = $true }
      [void]$btns.Add($b)
    } catch { }
  }
  if ($btns.Count -gt 0) { $n.buttons = $btns }
}

# The visible window of an ABAP editor, capped like a grid page. Lines are numbered from 1.
function Editor-Facts($o, $n) {
  $c = T $o 'GetLineCount'
  if ($null -eq $c) { return }
  $lc = [int]$c
  $first = 1
  $fv = T $o 'GetFirstVisibleLine'
  if ($null -ne $fv -and [int]$fv -gt 0) { $first = [int]$fv }
  $visLast = $first
  $lv = T $o 'GetLastVisibleLine'
  if ($null -ne $lv -and [int]$lv -ge $first) { $visLast = [int]$lv }
  $end = if ($lc -lt 1) { 0 } else { [Math]::Min($lc, [Math]::Min($visLast, $first + $script:maxGridRows - 1)) }
  $lines = New-List
  for ($i = $first; $i -le $end; $i++) {
    try { [void]$lines.Add([string](G $o 'GetLineText' @($i))) } catch { [void]$lines.Add('') }
  }
  $cl = 1
  $cc = 1
  $p = T $o 'GetCursorLinePosition'
  if ($null -ne $p -and [int]$p -gt 0) { $cl = [int]$p }
  $q = T $o 'GetCursorColumnPosition'
  if ($null -ne $q -and [int]$q -gt 0) { $cc = [int]$q }
  $n.editor = @{ lineCount = $lc; first = $(if ($end -ge $first) { $first } else { 1 }); last = $end; cursorLine = $cl; cursorCol = $cc; lines = $lines }
}

# Replace one line, or type at the cursor. A display-mode editor refuses the call: say so, as a read-only field does.
function Editor-Act($o, $a, $id) {
  $text = ([string]$a['value']) -replace "`r`n|`n|`r", "`r`n"
  try {
    if ($a.ContainsKey('row') -and $null -ne $a['row'] -and "$($a['row'])" -ne '') {
      $line = [int]$a['row']
      $lc = [int](G $o 'GetLineCount' $null)
      if ($line -lt 1 -or ($lc -gt 0 -and $line -gt $lc)) { throw "NOT_FOUND: line ${line}: the editor has $lc lines (1 to $lc)" }
      $existing = if ($line -ge 1) { [string](G $o 'GetLineText' @($line)) } else { '' }
      $endCol = [Math]::Max(1, $existing.Length + 1)
      M $o 'SelectRange' @($line, 1, $line, $endCol)
      M $o 'ReplaceSelection' @($text)
    }
    else {
      $sel = [string](G $o 'GetSelectedText' $null)
      if ($sel) { M $o 'ReplaceSelection' @($text) }
      else {
        $line = 1
        $col = 1
        $p = T $o 'GetCursorLinePosition'
        if ($null -ne $p -and [int]$p -gt 0) { $line = [int]$p }
        $q = T $o 'GetCursorColumnPosition'
        if ($null -ne $q -and [int]$q -gt 0) { $col = [int]$q }
        M $o 'InsertText' @($text, $line, $col)
      }
    }
  }
  catch {
    $msg = Error-Text $_
    if ($msg -like 'NOT_FOUND:*' -or $msg -like 'READONLY:*') { throw $msg }
    throw "READONLY: $id is read-only on this screen: it takes no input here (a display, or a field SAP fills in). Change mode or another screen may have it."
  }
  @{ done = $true }
}

# Scroll an editor to a line (from 1). next and prev move by the visible window.
function Editor-Scroll($o, $a) {
  $lc = [int](G $o 'GetLineCount' $null)
  if ($lc -lt 1) { return @{ done = $true; from = 1; first = 1; visible = 0; total = 0 } }
  $first = 1
  $fv = T $o 'GetFirstVisibleLine'
  if ($null -ne $fv -and [int]$fv -gt 0) { $first = [int]$fv }
  $last = $first
  $lv = T $o 'GetLastVisibleLine'
  if ($null -ne $lv -and [int]$lv -ge $first) { $last = [int]$lv }
  $page = [Math]::Max(1, $last - $first + 1)
  $max = [Math]::Max(1, $lc - $page + 1)
  $target = Scroll-Target $a['to'] $first $page $max
  if ($target -lt 1) { $target = 1 }
  if ($target -gt $max) { $target = $max }
  if ($target -ne $first) { M $o 'ScrollToLine' @($target) }
  $nf = $target
  $nv = T $o 'GetFirstVisibleLine'
  if ($null -ne $nv -and [int]$nv -gt 0) { $nf = [int]$nv }
  $nl = $nf
  $nlast = T $o 'GetLastVisibleLine'
  if ($null -ne $nlast -and [int]$nlast -ge $nf) { $nl = [int]$nlast }
  @{ done = $true; from = $first; first = $nf; visible = [Math]::Max(1, $nl - $nf + 1); total = $lc }
}

# The id of the session's active window, '' when there is none.
function Window-Now {
  if ($null -eq $script:ses) { return '' }
  $w = T $script:ses 'ActiveWindow'
  if ($null -eq $w) { return '' }
  Rel ([string](T $w 'Id'))
}

# Rows $from to $end - 1 of a grid into $rows, a list of cells per row. SAP GUI fills a grid's rows as they come into
# view: a row never shown can read as a stand-in, the row's number in every cell but the first ones (live, ECC VA05
# 2026-12-12: row 68 of 71 read "0000000069" from its third column on; right once the grid had shown it). So rows
# out of view are brought into view a page at a time and read there, as a person scrolls, and the grid goes back to
# the row it showed first. A grid whose rows are all in view is read as it is. Answers the grid object to read on.
function Grid-Rows($o, [int]$from, [int]$end, $cols, $rows) {
  $id = Rel ([string](T $o 'Id'))
  $vis = 0
  $v = T $o 'VisibleRowCount'
  if ($null -ne $v) { $vis = [int]$v }
  $back = 0
  $fv = T $o 'FirstVisibleRow'
  if ($null -ne $fv) { $back = [int]$fv }
  $at = $back
  $moved = $false
  # A scroll is a round trip to the server, and one can open a popup (an editable grid's check of a changed cell):
  # the next action goes to that popup. So a grid is scrolled only while its window is the active one, and the
  # read stops scrolling once another window is (Op-Screen then reads that window too).
  $aw0 = Window-Now
  # A grid that does not move (held by an error in the status bar) is read as it is, without more tries.
  $held = $vis -lt 1 -or $null -eq $script:ses -or -not $id.StartsWith($aw0 + '/')
  $r = $from
  while ($r -lt $end) {
    if (-not $held -and ($r -lt $at -or $r -ge $at + $vis)) {
      try {
        S $o 'FirstVisibleRow' $r
        # Set: the grid may have moved, also when what follows fails (BUSY after the wait).
        $moved = $true
        Wait-Ready $script:ses
        $o = G $script:ses 'FindById' @($id)
        if ((Window-Now) -ne $aw0) {
          $held = $true
          $moved = $false
        } else {
          $nf = T $o 'FirstVisibleRow'
          if ($null -ne $nf) { $at = [int]$nf }
        }
      } catch { }
      if ($r -lt $at -or $r -ge $at + $vis) { $held = $true }
    }
    $stop = $end
    if (-not $held) { $stop = [Math]::Min($end, $at + $vis) }
    for (; $r -lt $stop; $r++) {
      $cells = New-List
      foreach ($c in $cols) {
        try { [void]$cells.Add([string](G $o 'GetCellValue' @($r, $c))) } catch { [void]$cells.Add('') }
      }
      [void]$rows.Add($cells)
    }
  }
  # Back to the row it showed, unless a popup came up (no scroll under it).
  if ($moved -and (Window-Now) -eq $aw0) {
    try {
      $o = G $script:ses 'FindById' @($id)
      $now = T $o 'FirstVisibleRow'
      if ($null -eq $now -or [int]$now -ne $back) {
        S $o 'FirstVisibleRow' $back
        Wait-Ready $script:ses
        $o = G $script:ses 'FindById' @($id)
      }
    } catch { }
  }
  , $o
}

# What an ALV grid says of itself besides its cells (SAP-248): the columns selected, sorted, totalled and filtered,
# the rows selected, and where a column is totalled each row's total level, as SAP GUI says them (format.ts words
# what it knows). Each is asked apart; a call SAP GUI does not have is not asked again for the other columns, and
# what it does not answer is left out: the rows already read stay.
function Grid-State($o, $g, $cols, [int]$first, [int]$count) {
  try {
    $sel = G $o 'SelectedColumns'
    if ($null -ne $sel) {
      $picked = Strings $sel
      if ($picked.Count -gt 0) { $g.selCols = $picked }
    }
  } catch { }
  try {
    $sr = [string](G $o 'SelectedRows')
    if ($sr) { $g.selRows = $sr }
  } catch { }
  $marks = @{}
  $askSort = $true
  $askTotal = $true
  $askFilter = $true
  $totalled = $false
  foreach ($c in $cols) {
    $m = @{}
    if ($askSort) {
      try { $v = [string](G $o 'GetColumnSortType' @($c)); if ($v) { $m.sort = $v } } catch { $askSort = $false }
    }
    if ($askTotal) {
      try {
        $v = [string](G $o 'GetColumnTotalType' @($c))
        if ($v) { $m.total = $v; if ($v -match '^(sub)?total') { $totalled = $true } }
      } catch { $askTotal = $false }
    }
    if ($askFilter) {
      try { if ((G $o 'IsColumnFiltered' @($c)) -eq $true) { $m.filtered = $true } } catch { $askFilter = $false }
    }
    if ($m.Count -gt 0) { $marks[$c] = $m }
  }
  if ($marks.Count -gt 0) { $g.marks = $marks }
  # A row's total level only where a column is totalled: one call a row read.
  if ($totalled -and $count -gt 0) {
    $levels = New-List
    try {
      for ($r = $first; $r -lt $first + $count; $r++) { [void]$levels.Add([int](G $o 'GetRowTotalLevel' @($r))) }
      $g.levels = $levels
    } catch { }
  }
}

function Shell-Facts($o, $n) {
  $sub = [string](T $o 'SubType')
  $n.sub = $sub
  try {
    if ($sub -eq 'GridView') {
      $cols = Strings (G $o 'ColumnOrder')
      $titles = New-List
      foreach ($c in $cols) {
        try { [void]$titles.Add([string](G $o 'GetDisplayedColumnTitle' @($c))) } catch { [void]$titles.Add($c) }
      }
      $rc = [int](G $o 'RowCount')
      # The rows are read from the first one the grid shows: {"do":"scroll"} moves it.
      # Near the end the window moves back, so that it is as long as it can be.
      $first = 0
      $fv = T $o 'FirstVisibleRow'
      if ($null -ne $fv) { $first = [int]$fv }
      $first = [Math]::Max(0, [Math]::Min($first, $rc - $script:maxGridRows))
      $rows = New-List
      $end = [Math]::Min($rc, $first + $script:maxGridRows)
      $o = Grid-Rows $o $first $end $cols $rows
      $n.grid = @{ cols = $cols; titles = $titles; rowCount = $rc; rows = $rows; first = $first }
      Grid-State $o $n.grid $cols $first $rows.Count
      # The grid's own toolbar is methods on the grid, not a child control. A grid with none costs one call.
      Grid-Toolbar $o $n
    }
    elseif ($sub -eq 'Tree') {
      $all = Strings (G $o 'GetAllNodeKeys')
      $seen = New-Object 'System.Collections.Generic.Dictionary[string,bool]'
      $keys = New-List
      foreach ($k in $all) { if (Shown $o $k $seen) { [void]$keys.Add($k) } }
      # Column trees keep more text in item columns; simple trees have no column names.
      $colNames = $null
      try { $cn = G $o 'GetColumnNames'; if ($null -ne $cn) { $colNames = Strings $cn } } catch { $colNames = $null }
      # A list tree (tree type 1, SU53's "User Name  DIDRO_BENCH") has no column names: a node's items are
      # numbered from 1, the first its text. Only asked when the tree has no columns (one call per tree).
      $listTree = $null -eq $colNames -and [int](T $o 'GetTreeType') -eq 1
      $heads = New-List
      if ($null -ne $colNames) {
        try { foreach ($c in $colNames) { [void]$heads.Add([string](G $o 'GetColumnTitleFromName' @($c))) } } catch { }
      }
      $nodes = New-List
      $count = 0
      $tipCalls = 0
      $noTip = @{}
      # Columns SAP GUI does not show: width 0 on a node on screen (SPRO's status and note columns, which have
      # tooltips; live ECC 2026-12-15). A node off screen has width 0 in every column, so the top node is asked.
      $hidden = @{}
      if ($null -ne $colNames -and $keys.Count) {
        $topKey = [string](T $o 'TopNode')
        if (-not $topKey) { $topKey = [string]$keys[0] }
        foreach ($c in $colNames) { $cw = T $o 'GetItemWidth' @($topKey, $c); if ($null -ne $cw -and [int]$cw -eq 0) { $hidden[$c] = $true } }
      }
      # A tree longer than the limit is read from the node {"do":"scroll"} asked for.
      $from = 0
      if ($null -ne $script:treeFrom -and $script:treeFrom.ContainsKey([string]$n.id)) { $from = [int]$script:treeFrom[[string]$n.id] }
      $from = [Math]::Max(0, [Math]::Min($from, $keys.Count - 1))
      $at = -1
      foreach ($k in $keys) {
        $at++
        if ($at -lt $from) { continue }
        if ($count -ge $script:maxTreeNodes) { break }
        $count++
        $nd = @{ key = $k }
        try { $nd.depth = [int](G $o 'GetHierarchyLevel' @($k)) } catch { $nd.depth = 0 }
        $nd.text = [string](G $o 'GetNodeTextByKey' @($k))
        $items = $null
        $names = $null
        if ($null -ne $colNames) {
          try {
            $items = New-List
            foreach ($c in $colNames) { [void]$items.Add([string](G $o 'GetItemText' @($k, $c))) }
            $names = $colNames
          } catch { $items = $null }
        }
        elseif ($listTree) {
          $ic = T $o 'GetListTreeNodeItemCount' @($k)
          if ($null -ne $ic -and [int]$ic -gt 1) {
            $items = New-List
            $names = New-List
            for ($i = 1; $i -le [int]$ic; $i++) { [void]$items.Add([string](T $o 'GetItemText' @($k, [string]$i))); [void]$names.Add([string]$i) }
          }
        }
        $nd.items = $items
        # An item with no text (an icon: SPRO's documentation and activity) is named by its tooltip, which says what
        # it does. A column SAP GUI does not show is left out, and one that gave no tooltip for its first 25 such
        # items is not asked again (one call per item).
        if ($null -ne $items) {
          $tips = $null
          for ($i = 0; $i -lt $items.Count; $i++) {
            $c = [string]$names[$i]
            if ([string]$items[$i] -ne '' -or $tipCalls -ge 1500 -or $hidden.ContainsKey($c)) { continue }
            if ($noTip.ContainsKey($c) -and $noTip[$c] -ge 25) { continue }
            $tipCalls++
            $tip = ([string](T $o 'GetItemToolTip' @($k, $c))).Trim()
            if ($tip) { if ($null -eq $tips) { $tips = @{} }; $tips[$c] = $tip; $noTip[$c] = -1000 }
            elseif ($noTip.ContainsKey($c)) { $noTip[$c]++ } else { $noTip[$c] = 1 }
          }
          if ($null -ne $tips) { $nd.tips = $tips }
        }
        try {
          if ([bool](G $o 'IsFolder' @($k))) { $nd.folder = $true; $nd.expanded = [bool](G $o 'IsFolderExpanded' @($k)) }
        } catch { }
        [void]$nodes.Add($nd)
      }
      $n.tree = @{ shown = $keys.Count; headers = $heads; nodes = $nodes; first = $from }
      # Which nodes are on screen: the view lists them all, the tree shows a part.
      $tv = $null
      try { $tv = Tree-View $o $keys } catch { $tv = $null }
      if ($null -ne $tv) { $n.tree.top = $tv.top; $n.tree.visible = $tv.visible }
    }
    elseif ($sub -eq 'TextEdit') {
      $n.text = [string](T $o 'Text')
    }
    elseif ($sub -eq 'AbapEditor') {
      # Text is the control's name, not the source. Lines are numbered from 1, as the editor shows them.
      Editor-Facts $o $n
    }
    elseif ($sub -eq 'Toolbar') {
      $btns = New-List
      $bc = [int](T $o 'ButtonCount')
      for ($i = 0; $i -lt $bc; $i++) {
        try {
          $bid = [string](G $o 'GetButtonId' @($i))
          $txt = [string](G $o 'GetButtonText' @($i))
          $tip = [string](G $o 'GetButtonTooltip' @($i))
          $bt = [string](T $o 'GetButtonType' @($i))
          if ($bid) {
            $b = @{ id = $bid; text = $txt; tip = $tip; type = $bt }
            $en = T $o 'GetButtonEnabled' @($i)
            if ($null -ne $en -and -not [bool]$en) { $b.disabled = $true }
            [void]$btns.Add($b)
          }
        } catch { }
      }
      $n.buttons = $btns
    }
  } catch { $n.error = Error-Text $_ }
}

# A table control's cell is named by its place ("txtVBAP-POSNR[0,3]"): its prefix says its type and the
# rest its name, as SAP GUI names them, so neither is asked (two COM calls of five per cell).
$CELL_TYPES = @{ txt = 'GuiTextField'; ctxt = 'GuiCTextField'; pwd = 'GuiPasswordField'; chk = 'GuiCheckBox'; rad = 'GuiRadioButton'; cmb = 'GuiComboBox'; btn = 'GuiButton'; lbl = 'GuiLabel' }
$CELL_ID = [regex]'/(txt|ctxt|pwd|chk|rad|cmb|btn|lbl)([^/\[]+)\[\d+,\d+\]$'

function Walk($o, $list) {
  # Once, or a second time where SapUiCom finds that this control's Id and Type have numbers of their own.
  do {
    if ($script:fastCom) { [SapUiCom]::Common($o) }
    $id = Rel ([string](T $o 'Id'))
    $cm = $CELL_ID.Match($id)
    $cell = $cm.Success -and $id.Contains('/tbl')
    if ($cell) { $t = $CELL_TYPES[$cm.Groups[1].Value] } else { $t = [string](T $o 'Type') }
  } until (-not $script:fastCom -or [SapUiCom]::As($o, $t))
  if ($cell) { $nm = $cm.Groups[2].Value } else { $nm = [string](T $o 'Name') }
  $n = @{ id = $id; type = $t; name = $nm }
  # A table control and its first row's cells say where they are: the view tells the columns scrolled out of view.
  if ($t -eq 'GuiTableControl' -or ($cell -and $id.EndsWith(',0]'))) {
    $sl = T $o 'ScreenLeft'; $sw = T $o 'Width'
    if ($null -ne $sl -and $null -ne $sw) { $n.left = [int]$sl; $n.width = [int]$sw }
  }
  [void]$list.Add($n)
  if ($t -eq 'GuiShell') { Shell-Facts $o $n }
  elseif ($t -eq 'GuiUserArea') {
    # A classic list scrolls with the user area's scrollbar.
    $sb = T $o 'VerticalScrollbar'
    if ($null -ne $sb) {
      $max = T $sb 'Maximum'
      if ($null -ne $max -and [int]$max -gt 0) {
        $n.scroll = @{ position = [int](T $sb 'Position'); maximum = [int]$max; pageSize = [int](T $sb 'PageSize') }
      }
    }
  }
  elseif ($t -eq 'GuiTabStrip') {
    # The open tab: the view marks it. Its children (the tabs) are walked below.
    $st = T $o 'SelectedTab'
    if ($null -ne $st) { $sid = [string](T $st 'Id'); if ($sid) { $n.selectedTab = Rel $sid } }
  }
  elseif ($SKIP.ContainsKey($t)) { }
  elseif ($t -eq 'GuiTextField' -or $t -eq 'GuiCTextField' -or $t -eq 'GuiPasswordField') {
    # A password field's content is never read.
    if ($t -ne 'GuiPasswordField') { $n.text = [string](T $o 'Text') }
    $n.changeable = [bool](T $o 'Changeable')
    # A table control's cell ("...[col,row]") is named by its column: no tooltip or label of its own is read,
    # two COM calls fewer per cell (FB50's item table has 370 of the screen's 434 controls).
    if (-not $n.id.EndsWith(']') -or $n.id -notmatch '\[\d+,\d+\]$') {
      $n.tip = [string](T $o 'Tooltip')
      $lab = T $o 'LeftLabel'
      if ($null -ne $lab) { $n.label = [string](T $lab 'Text') }
      # A read-only field with no text and a tooltip may show an icon (a traffic light): its name, asked only then
      # (the view names only such a field by its icon: format.ts), not for every empty input.
      if (-not $n.text -and -not $n.changeable -and $n.tip) { $ic = [string](T $o 'IconName'); if ($ic) { $n.icon = $ic } }
      # A field the user must fill (SAP GUI draws a tick or a "?" in it); said only when it is one.
      if ([bool](T $o 'Required')) { $n.required = $true }
    }
    # The classic ABAP Debugger: the arrow that marks the current statement (ABDBG-ACTUAL[r,0]), and whether a
    # value field holds a value typed since the last roundtrip. A Modified that cannot be read is left out: the
    # server then takes the field as typed into (debugger.ts pendingChange), not as untouched.
    if ($n.id -match 'ABDBG-ACTUAL\[') { $ic = [string](T $o 'IconName'); if ($ic) { $n.icon = $ic } }
    elseif ($nm -match '^ABDBG-V\d+VALUE$') { $md = T $o 'Modified'; if ($null -ne $md) { $n.modified = [bool]$md } }
    # A field has no children: not asked (a failed COM call costs as much as a read).
    return
  }
  elseif ($t -eq 'GuiCheckBox' -or $t -eq 'GuiRadioButton') {
    $n.text = [string](T $o 'Text')
    $n.tip = [string](T $o 'Tooltip')
    $n.selected = [bool](T $o 'Selected')
    $n.changeable = [bool](T $o 'Changeable')
  }
  elseif ($t -eq 'GuiComboBox') {
    $n.text = [string](T $o 'Text')
    $n.tip = [string](T $o 'Tooltip')
    $n.key = [string](T $o 'Key')
    $n.changeable = [bool](T $o 'Changeable')
    $lab = T $o 'LeftLabel'
    if ($null -ne $lab) { $n.label = [string](T $lab 'Text') }
    if (-not $n.id.EndsWith(']') -and [bool](T $o 'Required')) { $n.required = $true }
    $entries = New-List
    try {
      foreach ($e in (Items (G $o 'Entries'))) { if ($script:fastCom) { [SapUiCom]::Kin($e, 'entry') }; [void]$entries.Add(@([string](G $e 'Key'), [string](G $e 'Value'))) }
    } catch { }
    $n.entries = $entries
  }
  elseif ($t -eq 'GuiButton') {
    $n.text = [string](T $o 'Text')
    $n.tip = [string](T $o 'Tooltip')
    $n.changeable = [bool](T $o 'Changeable')
  }
  elseif ($t -eq 'GuiStatusbar') {
    $n.text = [string](T $o 'Text')
    $n.messageType = [string](T $o 'MessageType')
  }
  elseif ($t -eq 'GuiTableControl') {
    $n.rowCount = T $o 'RowCount'
    $n.visibleRowCount = T $o 'VisibleRowCount'
    $sb = T $o 'VerticalScrollbar'
    if ($null -ne $sb) { $p = T $sb 'Position'; if ($null -ne $p) { $n.firstRow = [int]$p } }
    $titles = New-List
    try {
      foreach ($c in (Items (G $o 'Columns'))) { if ($script:fastCom) { [SapUiCom]::Kin($c, 'column') }; [void]$titles.Add([string](T $c 'Title')) }
    } catch { }
    $n.columns = $titles
    # Rows a person selects by the row selector at their left (MM01's "Select View(s)"): said as on Web GUI, with the
    # rows selected now among those on screen (GuiTableRow.Selected), numbered from the table's first row. Without
    # it, agents looked for a checkbox column and read the table again (bench 2026-12-09).
    $mode = T $o 'RowSelectMode'
    if ($null -ne $mode -and [int]$mode -gt 0) {
      $n.rowSelect = [int]$mode
      $picked = New-List
      try {
        $rows = T $o 'Rows'
        $cnt = 0; if ($null -ne $rows) { $cnt = [int](T $rows 'Count') }
        $first = 0; if ($null -ne $n.firstRow) { $first = [int]$n.firstRow }
        for ($r = 0; $r -lt $cnt; $r++) {
          $row = G $rows 'ElementAt' @($r)
          if ($script:fastCom) { [SapUiCom]::Kin($row, 'row') }
          if ([bool](T $row 'Selected')) { [void]$picked.Add($first + $r) }
        }
      } catch { }
      $n.selectedRows = $picked
    }
    # No row selector (SAP-159): said up front, as select on such a table fails (the IMG activity popup, OBYC's TKEYS).
    if ($null -ne $mode -and [int]$mode -eq 0) { $n.rowSelect = 0 }
  }
  else {
    $n.text = [string](T $o 'Text')
    $n.tip = [string](T $o 'Tooltip')
    $n.changeable = [bool](T $o 'Changeable')
  }
  if ($t -eq 'GuiMenubar') {
    # Menus are named, not walked: SAP GUI cannot read an open menu.
    $menus = New-List
    foreach ($m in (Items (T $o 'Children'))) { [void]$menus.Add([string](T $m 'Text')) }
    $n.menus = $menus
    return
  }
  $kids = T $o 'Children'
  if ($null -eq $kids) { return }
  $count = [int](T $kids 'Count')
  for ($i = 0; $i -lt $count; $i++) { Walk (G $kids 'ElementAt' @($i)) $list }
  if ($t -eq 'GuiToolbar') { More-Buttons $id $list }
}

# The buttons SAP GUI puts behind a toolbar's "More (Alt+F12)" (btnvhmore) when the window is too narrow: they
# leave the toolbar's children, but FindById still finds each by its key number, and Press presses it (live, S/4
# VA05, 2026-12-07: "Select All (F5)" behind More, pressed by id, selected the grid's rows). Read and marked "more".
function More-Buttons([string]$bar, $list) {
  if ($null -eq $script:ses -or $null -eq (T $script:ses 'FindById' @("$bar/btnvhmore", $false))) { return }
  $seen = @{}
  foreach ($x in $list) { $seen[[string]$x.id] = $true }
  for ($v = 0; $v -lt 100; $v++) {
    $bid = "$bar/btn[$v]"
    if ($seen.ContainsKey($bid)) { continue }
    $b = T $script:ses 'FindById' @($bid, $false)
    if ($null -eq $b) { continue }
    $n = @{ id = $bid; type = 'GuiButton'; name = "btn[$v]"; more = $true }
    $n.text = [string](T $b 'Text')
    $n.tip = [string](T $b 'Tooltip')
    $n.changeable = [bool](T $b 'Changeable')
    [void]$list.Add($n)
  }
}

# The session's windows and controls into $res, with the active window and the control that has the focus.
function Read-Windows($ses, $res) {
  $res.Remove('activeWindow')
  $res.Remove('focus')
  $aw = T $ses 'ActiveWindow'
  if ($null -ne $aw) {
    $res.activeWindow = Rel ([string](T $aw 'Id'))
    # The control that has the keyboard focus: Enter acts on it.
    $gf = T $aw 'GuiFocus'
    if ($null -ne $gf) { $res.focus = Rel ([string](T $gf 'Id')) }
  }
  $wins = New-List
  foreach ($w in (Items (G $ses 'Children'))) {
    $ctl = New-List
    Walk $w $ctl
    [void]$wins.Add(@{ id = (Rel ([string](T $w 'Id'))); title = [string](T $w 'Text'); controls = $ctl })
  }
  $res.windows = $wins
}

function Op-Screen($req) {
  $ses = Get-Session (Get-Engine) ([string]$req['session'])
  Wait-Ready $ses
  # The classic views' row cap (view/compact.ts ROW_CAP): a grid of up to 120 rows is read whole.
  $script:maxGridRows = 120
  $script:maxTreeNodes = 300
  if ($req.ContainsKey('gridRows')) { $script:maxGridRows = [int]$req['gridRows'] }
  if ($req.ContainsKey('treeNodes')) { $script:maxTreeNodes = [int]$req['treeNodes'] }
  $script:treeFrom = $null
  if ($req.ContainsKey('treeFrom')) { $script:treeFrom = $req['treeFrom'] }
  $script:prefix = [string](T $ses 'Id') + '/'
  $script:ses = $ses
  $info = T $ses 'Info'
  $res = @{
    transaction = [string](T $info 'Transaction')
    program = [string](T $info 'Program')
    screen = [string](T $info 'ScreenNumber')
    system = [string](T $info 'SystemName')
    client = [string](T $info 'Client')
    user = [string](T $info 'User')
    language = [string](T $info 'Language')
  }
  Read-Windows $ses $res
  # Reading a grid can scroll it (Grid-Rows), and a scroll can open a popup. The next action goes to the active
  # window: read the windows again, so the view judged is the one acted on. The grid behind the popup is not scrolled.
  if ((Window-Now) -ne [string]$res.activeWindow) { Read-Windows $ses $res }
  Add-Boxes $ses $res
  $res
}

# One control by id, for what the screen read does not walk (menu entries).
function Op-Describe($req) {
  $ses = Get-Session (Get-Engine) ([string]$req['session'])
  $script:prefix = [string](T $ses 'Id') + '/'
  $o = T $ses 'FindById' @([string]$req['control'], $false)
  if ($null -eq $o) { return @{ found = $false } }
  @{
    found = $true
    control = @{
      id = (Rel ([string](T $o 'Id'))); type = [string](T $o 'Type'); name = [string](T $o 'Name')
      text = [string](T $o 'Text'); tip = [string](T $o 'Tooltip'); changeable = [bool](T $o 'Changeable')
    }
  }
}

# ---- act --------------------------------------------------------------------------

# A table control's sideways page: its columns that scroll (not Fixed) wholly inside its frame now. Its horizontal
# scrollbar counts those columns and says a page is 1 (live, ME23N's items, S/4, 2026-12-07: 4 fixed columns, 43
# that scroll, Maximum 42, PageSize 1), so "right" would move one column at a time.
function Columns-OnScreen($o) {
  $n = 0
  try {
    $tl = T $o 'ScreenLeft'; $tw = T $o 'Width'
    if ($null -eq $tl -or $null -eq $tw) { return 1 }
    $right = [int]$tl + [int]$tw
    $cols = Items (G $o 'Columns')
    for ($c = 0; $c -lt $cols.Count; $c++) {
      if ([bool](T $cols[$c] 'Fixed')) { continue }
      $cell = T $o 'GetCell' @(0, $c)
      if ($null -eq $cell) { continue }
      $cl = T $cell 'ScreenLeft'; $cw = T $cell 'Width'
      if ($null -ne $cl -and $null -ne $cw -and [int]$cl -ge [int]$tl -and ([int]$cl + [int]$cw) -le $right) { $n++ }
    }
  } catch { }
  [Math]::Max(1, $n)
}

# Where a scroll goes: a row counted from 0, or next, prev, first, last; kept between 0 and $max.
function Scroll-Target($to, [int]$pos, [int]$page, [int]$max) {
  $t = $pos
  if ($to -is [string]) {
    if ($to -eq 'next') { $t = $pos + $page }
    elseif ($to -eq 'prev') { $t = $pos - $page }
    elseif ($to -eq 'first') { $t = 0 }
    elseif ($to -eq 'last') { $t = $max }
    elseif ($to -match '^\s*-?\d+\s*$') { $t = [int]$to }
    else { throw "BAD_SCROLL: scroll `"to`" is a row number counted from 0, or next, prev, first or last; not `"$to`"" }
  }
  elseif ($null -ne $to) { $t = [int]$to }
  else { $t = $pos + $page }
  [Math]::Max(0, [Math]::Min($t, $max))
}

function Op-Act($req) {
  # SAP GUI's recorder takes a step made through scripting for the person's: none is made (src/surfaces/sapgui/person.ts).
  foreach ($r in $script:recs.Values) {
    if ($r.sid -eq [string]$req['session']) { throw 'RECORDING: Not sent: SAP GUI is recording a person in this session, and would record this step as theirs. Stop the recording first (sap_record {"op":"stop"}, or: sap-ui-automation record stop), or act in another session.' }
  }
  $ses = Get-Session (Get-Engine) ([string]$req['session'])
  Wait-Ready $ses
  # A recording another process started (the CLI's record start --person, another client's server, the person's own).
  Rec-Refuse $ses
  $script:actSes = $ses
  $script:textCol = @{}
  $a = $req['action']
  $do = [string]$a['do']
  # Never on the logon screen (program SAPMSYST; its screen 40 is the old start menu, after logon).
  $info = T $ses 'Info'
  if ($null -ne $info -and [string](T $info 'Program') -eq 'SAPMSYST' -and [string](T $info 'ScreenNumber') -notmatch '^0*40$') {
    throw 'LOGON: This server never logs on; log on yourself, then ask again'
  }
  if ($do -eq 'okcode') {
    S (G $ses 'FindById' @('wnd[0]/tbar[0]/okcd')) 'Text' ([string]$a['value'])
    M (G $ses 'FindById' @('wnd[0]')) 'SendVKey' @(0)
    return @{ done = $true }
  }
  if ($do -eq 'key') {
    M (G $ses 'ActiveWindow') 'SendVKey' @([int]$a['key'])
    return @{ done = $true }
  }
  $id = [string]$a['id']
  $o = T $ses 'FindById' @($id, $false)
  if ($null -eq $o) { throw "NOT_FOUND: no control $id" }
  if ($do -eq 'editor') { return (Editor-Act $o $a $id) }
  if ($do -eq 'set') {
    # A password is never typed by this server.
    if ([string](T $o 'Type') -eq 'GuiPasswordField') { throw "PASSWORD: $id is a password field" }
    S $o 'Text' ([string]$a['value'])
  }
  elseif ($do -eq 'press') { M $o 'Press' $null }
  elseif ($do -eq 'focus') { M $o 'SetFocus' $null }
  elseif ($do -eq 'dblclick') {
    # Choose a list entry or label: focus, then F2, as a double-click does.
    M $o 'SetFocus' $null
    M (G $ses 'ActiveWindow') 'SendVKey' @(2)
  }
  elseif ($do -eq 'f4') {
    M $o 'SetFocus' $null
    M (G $ses 'ActiveWindow') 'SendVKey' @(4)
  }
  elseif ($do -eq 'check') { S $o 'Selected' ([bool]$a['value']) }
  elseif ($do -eq 'select') { M $o 'Select' $null }
  elseif ($do -eq 'combo') { S $o 'Key' ([string]$a['key']) }
  elseif ($do -eq 'tree') {
    $how = [string]$a['how']
    $col = ''
    if ($a.ContainsKey('col')) { $col = [string]$a['col'] }
    if ($a.ContainsKey('path') -and [string]$a['path']) {
      # A node named by the texts from the top down to it: each one on the way is expanded (SAP-138).
      $node = Tree-Path $ses $id ([string]$a['path']) ($how -eq 'expand')
      $o = G $ses 'FindById' @($id)
      if ($how -eq 'expand') { return @{ done = $true } }
    }
    else { $node = Tree-Node $o ([string]$a['node']) }
    $col = Tree-Column $o $col
    Tree-Into-View $o $node $col
    if ($how -eq 'expand') { M $o 'ExpandNode' @($node) }
    elseif ($how -eq 'collapse') { M $o 'CollapseNode' @($node) }
    elseif ($col) {
      # An item that is a link (SPRO's documentation and activity icons) takes one click, as a person gives it.
      $type = T $o 'GetItemType' @($node, $col)
      if ($null -ne $type -and [int]$type -eq 5) { M $o 'ClickLink' @($node, $col) }
      elseif ($how -eq 'select') { M $o 'SelectItem' @($node, $col) }
      else { M $o 'DoubleClickItem' @($node, $col) }
    }
    elseif ($how -eq 'select') { M $o 'SelectNode' @($node) }
    else {
      $before = Tree-Mark $ses $o $node
      M $o 'DoubleClickNode' @($node)
      # A column tree may hear a double-click only on an item: a view cluster's dialog structure (OVA2, VTLA) gave
      # no round trip for the node's double-click and went on with one on its text (SAP-135). A person's double-click
      # lands on that text: the same is done when the double-click changed nothing, no server communication, the
      # same screen and title, the node as open as it was (a folder SAP GUI opens by itself is not clicked again).
      if ($null -ne $before) {
        Wait-Ready $ses
        $o = T $ses 'FindById' @($id, $false)
        if ($null -ne $o -and (Tree-Mark $ses $o $node) -eq $before) {
          $text = Text-Column $o $node
          if ($text) { M $o 'DoubleClickItem' @($node, $text) }
        }
      }
    }
  }
  elseif ($do -eq 'scroll') {
    # A grid moves by its first visible row; a table control and a list by their scrollbar.
    $res = @{ done = $true }
    if ([string](T $o 'Type') -eq 'GuiShell') {
      $sub = [string](T $o 'SubType')
      if ($sub -eq 'AbapEditor') { return (Editor-Scroll $o $a) }
      if ($sub -ne 'GridView') { throw "NO_SCROLL: $id does not scroll" }
      $rc = [int](G $o 'RowCount')
      $page = 1
      $v = T $o 'VisibleRowCount'
      if ($null -ne $v -and [int]$v -gt 0) { $page = [int]$v }
      $pos = 0
      $fv = T $o 'FirstVisibleRow'
      if ($null -ne $fv) { $pos = [int]$fv }
      $target = Scroll-Target $a['to'] $pos $page ([Math]::Max(0, $rc - $page))
      $first = $pos
      if ($target -ne $pos) {
        # Read back where SAP put it: an error in the status bar can hold the grid where it was.
        S $o 'FirstVisibleRow' $target
        Wait-Ready $ses
        $o = G $ses 'FindById' @($id)
        $first = $target
        $nf = T $o 'FirstVisibleRow'
        if ($null -ne $nf) { $first = [int]$nf }
      }
      $res.from = $pos; $res.first = $first; $res.visible = $page; $res.total = $rc
    }
    else {
      # Sideways (right, left, rightmost, leftmost): the horizontal scrollbar, which counts the table's columns
      # that scroll (a recorded script sets horizontalScrollbar.position); the words are the vertical ones there.
      $to = $a['to']
      $bar = 'VerticalScrollbar'
      if ($to -is [string]) {
        $side = @{ right = 'next'; left = 'prev'; leftmost = 'first'; rightmost = 'last' }[[string]$to]
        if ($null -ne $side) { $bar = 'HorizontalScrollbar'; $to = $side; $res.sideways = $true }
      }
      $sb = T $o $bar
      if ($null -eq $sb) {
        if ($bar -eq 'HorizontalScrollbar') { throw "NO_SCROLL: $id does not scroll sideways" }
        throw "NO_SCROLL: $id does not scroll"
      }
      $pos = [int](T $sb 'Position')
      $max = [int](T $sb 'Maximum')
      $page = [int](T $sb 'PageSize')
      if ($page -lt 1) { $page = 1 }
      if ($bar -eq 'HorizontalScrollbar' -and [string](T $o 'Type') -eq 'GuiTableControl') { $page = [Math]::Max($page, (Columns-OnScreen $o)) }
      $target = Scroll-Target $to $pos $page $max
      $first = $pos
      if ($target -ne $pos) {
        # Scrolling is a roundtrip: the table is found again, and its position read back.
        # An error in the status bar holds the table where it was.
        S $sb 'Position' $target
        Wait-Ready $ses
        $o = G $ses 'FindById' @($id)
        $first = $target
        $nsb = T $o $bar
        if ($null -ne $nsb) { $first = [int](T $nsb 'Position') }
      }
      $res.from = $pos; $res.first = $first; $res.visible = $page; $res.total = $max + $page
    }
    return $res
  }
  elseif ($do -eq 'grid') {
    $row = [int]$a['row']
    $rc = [int](G $o 'RowCount')
    if ($row -lt 0 -or $row -ge $rc) { throw "NOT_FOUND: row $($row): the grid has $rc rows (0 to $($rc - 1))" }
    $how = [string]$a['how']
    # A row that is not on screen is scrolled to first: SAP GUI loads rows as they come into view. Not to unselect:
    # ClearSelection empties the grid's whole selection (rows, columns, cells), wherever the grid stands.
    $fv = T $o 'FirstVisibleRow'
    $v = T $o 'VisibleRowCount'
    if ($how -ne 'unselect' -and $null -ne $fv -and $null -ne $v -and [int]$v -gt 0 -and ($row -lt [int]$fv -or $row -ge ([int]$fv + [int]$v))) { S $o 'FirstVisibleRow' $row }
    # Without a column (a row selected by "select" with "row"), the cursor stays where it is.
    if ([string]$a['col']) { M $o 'SetCurrentCell' @($row, [string]$a['col']) }
    if ($how -eq 'select') { S $o 'SelectedRows' ([string]$row) }
    elseif ($how -eq 'unselect') { M $o 'ClearSelection' $null }
    elseif ($how -eq 'cell') { }
    else { M $o 'DoubleClickCurrentCell' $null }
  }
  elseif ($do -eq 'gridcol') {
    # A column of an ALV grid, selected as a click on its header selects it (SAP GUI records it as selectColumn):
    # what the grid's Total, Sort and Filter then work on. `col` is the column's id, one of ColumnOrder.
    M $o 'SelectColumn' @([string]$a['col'])
    # SelectColumn adds the column to those already selected: the answer carries the ids selected now, for the
    # server to say them. Without "selected" when SAP GUI does not give them.
    $res = @{ done = $true }
    $sel = $null
    try { $sel = G $o 'SelectedColumns' } catch { $sel = $null }
    if ($null -ne $sel) { try { $res.selected = Strings $sel } catch { } }
    return $res
  }
  elseif ($do -eq 'cell') {
    # A cell of an ALV grid that takes input, as SAP GUI records a typed cell:
    # modifyCell row, "COL", "value"; then triggerModified (the grid's data_changed event).
    $row = [int]$a['row']
    $col = [string]$a['col']
    $rc = [int](G $o 'RowCount')
    if ($row -lt 0 -or $row -ge $rc) { throw "NOT_FOUND: row $($row): the grid has $rc rows (0 to $($rc - 1))" }
    $fv = T $o 'FirstVisibleRow'
    $v = T $o 'VisibleRowCount'
    if ($null -ne $fv -and $null -ne $v -and [int]$v -gt 0 -and ($row -lt [int]$fv -or $row -ge ([int]$fv + [int]$v))) { S $o 'FirstVisibleRow' $row }
    M $o 'SetCurrentCell' @($row, $col)
    M $o 'ModifyCell' @($row, $col, [string]$a['value'])
    M $o 'TriggerModified' $null
  }
  elseif ($do -eq 'selectrow') {
    # A table control's row, by its number from the table's first row (not from the first one on screen),
    # as a click on its row selector does: GetAbsoluteRow(n).Selected = True. A GuiTableControl has no
    # Select method (calling it was the DISP_E_UNKNOWNNAME), and GetAbsoluteRow is a method call, then
    # Selected a property write on the GuiTableRow it returns.
    $row = [int]$a['row']
    $on = [bool]$a['value']
    $rc = [int](G $o 'RowCount')
    if ($row -ge $rc) { throw "NOT_FOUND: row $($row): the table has $rc rows (0 to $($rc - 1))" }
    # A row that is not on screen is scrolled to first. Scrolling is a roundtrip: the table is found again after it.
    $sb = T $o 'VerticalScrollbar'
    $pos = 0
    if ($null -ne $sb) { $pos = [int](T $sb 'Position') }
    $vis = [int](T $o 'VisibleRowCount')
    if ($null -ne $sb -and $vis -gt 0 -and ($row -lt $pos -or $row -ge ($pos + $vis))) {
      S $sb 'Position' ([Math]::Min($row, [int](T $sb 'Maximum')))
      Wait-Ready $ses
      $o = G $ses 'FindById' @($id)
      $sb = T $o 'VerticalScrollbar'
      if ($null -ne $sb) { $pos = [int](T $sb 'Position') }
    }
    $r = G $o 'GetAbsoluteRow' @($row)
    # Selectable is false where the table has no row selectors; unknown (null) on old SAP GUI: then just try.
    $selectable = T $r 'Selectable'
    if ($null -eq $selectable -or [bool]$selectable) { S $r 'Selected' $on }
    else {
      # No row selector: the row's first checkbox that takes input is its selection (e.g. MSICHTAUSW-KZSEL).
      # GetCell takes the row on screen: the row minus the scrollbar's position.
      $done = $false
      $cols = [int](G (G $o 'Columns') 'Count')
      for ($c = 0; $c -lt $cols -and -not $done; $c++) {
        $cell = T $o 'GetCell' @(($row - $pos), $c)
        if ($null -ne $cell -and [string](T $cell 'Type') -eq 'GuiCheckBox' -and [bool](T $cell 'Changeable')) { S $cell 'Selected' $on; $done = $true }
      }
      if (-not $done) { throw "NOT_SELECTABLE: row $row of $id has no row selector and no checkbox that takes input" }
    }
  }
  elseif ($do -eq 'toolbar') { return (Toolbar-Act $o $a) }
  else { throw "UNKNOWN_ACTION: $do" }
  @{ done = $true }
}

# A toolbar button: of a toolbar control (PressButton) or of a grid's toolbar (PressToolbarButton). A menu
# button opens its menu; with "menu" (an entry's text or function code) that entry is chosen, without it
# the answer lists the entries as menu: [[code, text], ...].
function Toolbar-Act($o, $a) {
  $b = [string]$a['button']
  $want = ''
  if ($a.ContainsKey('menu') -and $null -ne $a['menu']) { $want = ([string]$a['menu']).Trim() }
  $grid = ([string](T $o 'SubType')) -eq 'GridView'
  $type = ''
  if ($grid) {
    $n = [int](T $o 'ToolbarButtonCount')
    for ($i = 0; $i -lt $n; $i++) { if ([string](T $o 'GetToolbarButtonId' @($i)) -eq $b) { $type = [string](T $o 'GetToolbarButtonType' @($i)) } }
  } else {
    $n = [int](T $o 'ButtonCount')
    for ($i = 0; $i -lt $n; $i++) { if ([string](T $o 'GetButtonId' @($i)) -eq $b) { $type = [string](T $o 'GetButtonType' @($i)) } }
  }
  if (-not ($type -eq 'Menu' -or ($type -eq 'ButtonAndMenu' -and $want))) {
    if ($grid) { M $o 'PressToolbarButton' @($b) } else { M $o 'PressButton' @($b) }
    return @{ done = $true }
  }
  if ($grid) { M $o 'PressToolbarContextButton' @($b) } else { M $o 'PressContextButton' @($b) }
  $entries = New-List
  $cm = T $o 'CurrentContextMenu'
  if ($null -ne $cm) {
    foreach ($m in (Items (T $cm 'Children'))) {
      $t = ([string](T $m 'Text')).Trim()
      if ($t) { [void]$entries.Add(@([string](T $m 'Name'), $t)) }
    }
  }
  if (-not $want) { return @{ done = $true; menu = $entries } }
  # The guard judged the value as the host reads it (surfaces/sapgui/assess.ts entryCode): no lower case and no space is a
  # function code, matched as it is; anything else is an entry's text. Never one taken for the other.
  $isCode = $want -cmatch '^[A-Z0-9&%_+\-=./*]+$'
  $code = $null
  if ($isCode) { foreach ($e in $entries) { if ($e[0] -ceq $want) { $code = $e[0] } } }
  else { foreach ($e in $entries) { if ($e[1] -ieq $want) { $code = $e[0] } } }
  # A code the menu did not list (no entries could be read): SAP GUI is asked for it as it is. A text is not sent as a code.
  if ($null -eq $code -and $isCode -and $entries.Count -eq 0) { $code = $want }
  if ($null -eq $code) {
    if ($entries.Count -eq 0) { throw "NOT_FOUND: SAP GUI gave none of the entries of the menu of $b, so `"$want`" cannot be chosen by its text. Name the entry by its function code." }
    throw ("NOT_FOUND: no entry `"$want`" in the menu of $b; its entries: " + (($entries | ForEach-Object { $_[1] + ' {' + $_[0] + '}' }) -join ', ') + '. Name one by its text or its code.')
  }
  M $o 'SelectContextMenuItem' @($code)
  @{ done = $true }
}

# ---- screenshot -----------------------------------------------------------------

# What a screenshot may box, with where it is on screen (src/surfaces/sapgui/mask.ts picks and draws the boxes): every
# password field; with a list (SAP_MASK_FIELDS, mask "all"), every field and text with its name, tooltip, label and
# text, and each grid's and tree's column names and titles. A password's content is never read.
$MASK_TYPES = @{ GuiTextField = 1; GuiCTextField = 1; GuiPasswordField = 1; GuiComboBox = 1; GuiLabel = 1; GuiTitlebar = 1; GuiStatusbar = 1; GuiButton = 1; GuiCheckBox = 1; GuiRadioButton = 1; GuiBox = 1 }
function Mask-Walk($o, [bool]$all, $list) {
  $t = [string](T $o 'Type')
  if ($t -eq 'GuiPasswordField' -or ($all -and ($MASK_TYPES.ContainsKey($t) -or $t -eq 'GuiShell' -or $t -eq 'GuiTab'))) {
    $n = @{ id = Rel ([string](T $o 'Id')); type = $t; name = [string](T $o 'Name')
      left = [int](T $o 'ScreenLeft'); top = [int](T $o 'ScreenTop'); width = [int](T $o 'Width'); height = [int](T $o 'Height') }
    if ($all -and $t -ne 'GuiShell') {
      $n.tip = [string](T $o 'Tooltip')
      $lab = T $o 'LeftLabel'
      if ($null -ne $lab) { $n.label = [string](T $lab 'Text') }
      if ($t -ne 'GuiPasswordField') { $n.text = [string](T $o 'Text') }
    }
    if ($t -eq 'GuiShell') {
      $st = [string](T $o 'SubType')
      $n.subType = $st
      $cols = New-List; $titles = New-List
      if ($st -eq 'GridView') {
        foreach ($c in (Strings (T $o 'ColumnOrder'))) { [void]$cols.Add($c); [void]$titles.Add([string](T $o 'GetDisplayedColumnTitle' @($c))) }
      } elseif ($st -eq 'Tree') {
        foreach ($c in (Strings (T $o 'GetColumnNames'))) { [void]$cols.Add($c); [void]$titles.Add([string](T $o 'GetColumnTitleFromName' @($c))) }
      }
      $n.columns = $cols; $n.titles = $titles
    }
    [void]$list.Add($n)
    if ($MASK_TYPES.ContainsKey($t)) { return }
  }
  # A field has no children: not asked.
  if ($MASK_TYPES.ContainsKey($t)) { return }
  $kids = T $o 'Children'
  if ($null -eq $kids) { return }
  $count = [int](T $kids 'Count')
  for ($i = 0; $i -lt $count; $i++) { Mask-Walk (G $kids 'ElementAt' @($i)) $all $list }
}

# Where a control is on screen; $null when SAP GUI does not say.
function Screen-Rect($o) {
  $l = T $o 'ScreenLeft'; $tp = T $o 'ScreenTop'; $wd = T $o 'Width'; $ht = T $o 'Height'
  if ($null -eq $l -or $null -eq $tp -or $null -eq $wd -or $null -eq $ht) { return $null }
  @{ left = [int]$l; top = [int]$tp; width = [int]$wd; height = [int]$ht }
}

# The window as a screenshot's boxes need it: where it is, its title bar, its user area and other parts (menu bar,
# toolbars, status bar), and its controls (Mask-Walk). src/surfaces/sapgui/mask.ts drops a field's box outside the user area
# only when the area checks out against the window and its parts, so the area is sent only when each part has a place.
function Shot-Mask($w, [bool]$all) {
  $controls = New-List
  Mask-Walk $w $all $controls
  $win = @{ left = [int](T $w 'ScreenLeft'); top = [int](T $w 'ScreenTop'); width = [int](T $w 'Width'); height = [int](T $w 'Height') }
  if ($all) { $win.title = [string](T $w 'Text') }
  $user = $null; $bars = New-List; $placed = $true
  $kids = T $w 'Children'
  if ($null -ne $kids) {
    for ($i = 0; $i -lt [int](T $kids 'Count'); $i++) {
      $k = G $kids 'ElementAt' @($i)
      $at = Screen-Rect $k
      if ($null -eq $at) { $placed = $false; continue }
      # The title bar: from the window's top to its first child (menu bar, toolbar, user area).
      if ($at.top -gt $win.top -and (-not $win.ContainsKey('inner') -or $at.top -lt $win.inner)) { $win.inner = $at.top }
      if ([string](T $k 'Type') -ne 'GuiUserArea') { [void]$bars.Add($at); continue }
      # The user area: a field scrolled out of it keeps a place outside it, where it is not drawn. Only an area
      # that scrolls (a scrollbar with a range) can have one.
      $user = $at
      $user.id = Rel ([string](T $k 'Id'))
      foreach ($way in 'Vertical', 'Horizontal') {
        $sb = T $k ($way + 'Scrollbar')
        if ($null -eq $sb) { continue }
        $max = T $sb 'Maximum'
        if ($null -ne $max -and [int]$max -gt 0) { $user[$way.ToLower()] = $true }
      }
    }
  }
  if ($null -ne $user -and $placed) { $win.user = $user; $win.bars = $bars }
  @{ window = $win; controls = $controls }
}

function Op-Screenshot($req) {
  $ses = Get-Session (Get-Engine) ([string]$req['session'])
  Wait-Ready $ses
  $w = T $ses 'ActiveWindow'
  if ($null -eq $w) { $w = G $ses 'FindById' @('wnd[0]') }
  # Rel cuts this session's prefix, not the one the host's last request left (another session's).
  $script:prefix = [string](T $ses 'Id') + '/'
  $mask = $null
  if ($req['mask']) { $mask = Shot-Mask $w ([string]$req['mask'] -eq 'all') }
  [string]$file = [System.IO.Path]::Combine([System.IO.Path]::GetTempPath(), 'sap-ui-automation-' + [guid]::NewGuid().ToString('N') + '.png')
  $ret = G $w 'HardCopy' @($file, 2)   # 2 = PNG
  $path = $file
  if ($ret -is [string] -and $ret -and (Test-Path -LiteralPath $ret)) { $path = $ret }
  for ($i = 0; $i -lt 30 -and -not (Test-Path -LiteralPath $path); $i++) { Start-Sleep -Milliseconds 100 }
  if (-not (Test-Path -LiteralPath $path)) { throw 'NO_IMAGE: SAP GUI wrote no screenshot (is the window minimized?)' }
  try {
    $bytes = [System.IO.File]::ReadAllBytes($path)
    if (-not ($bytes.Length -gt 4 -and $bytes[0] -eq 0x89 -and $bytes[1] -eq 0x50 -and $bytes[2] -eq 0x4E -and $bytes[3] -eq 0x47)) {
      # Not PNG after all (older SAP GUI writes BMP): convert.
      Add-Type -AssemblyName System.Drawing
      $ms = New-Object System.IO.MemoryStream(, $bytes)
      $img = [System.Drawing.Image]::FromStream($ms)
      $out = New-Object System.IO.MemoryStream
      $img.Save($out, [System.Drawing.Imaging.ImageFormat]::Png)
      $img.Dispose()
      $bytes = $out.ToArray()
    }
  } finally { Remove-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue }
  $res = @{ png = [System.Convert]::ToBase64String($bytes) }
  if ($null -ne $mask) { $res.mask = $mask }
  $res
}

# ---- SAP GUI's own recorder ---------------------------------------------------------
# GuiSession.RecordFile and Record (live, SAP GUI 8.00, 2026-12-21): RecordFile takes a bare name of letters and
# digits, never a path; the script grows step by step in the folder below. SAP GUI ends the recording when the
# client that started it is gone, so this host keeps its objects until record-stop.
# The script holds whatever is typed, a password too: it is deleted when the recording stops or fails to start, when
# this host ends, and by the next host when this one was killed (Rec-Sweep). Nothing here says any of its text.

# The recordings this host started, by file name: session object, engine, session id.
$script:recs = @{}
# The host's process id is in the name: what is left of a host that is gone can be told from a recording that runs.
$REC_NAME = '^SAPUI(\d{1,9})X[0-9A-F]{8}\.VBS$'

# (The Windows tests replace this function, in test/surfaces/sapgui/fake-host.ps1.)
function Rec-Folder { [System.IO.Path]::Combine([Environment]::GetFolderPath('ApplicationData'), 'SAP\SAP GUI\Scripts') }

# $true once the file is gone, or empty when it cannot be deleted (SAP GUI may hold it a moment longer).
function Rec-Delete([string]$path, [int]$tries) {
  for ($i = 0; $i -lt $tries; $i++) {
    if ($i) { Start-Sleep -Milliseconds 100 }
    try { [System.IO.File]::Delete($path) } catch { }
    if (-not [System.IO.File]::Exists($path)) { return $true }
  }
  try { [System.IO.File]::WriteAllBytes($path, (New-Object byte[] 0)); return $true } catch { }
  $false
}

# Stops the recorder and deletes the script; with $read, its bytes are in the answer.
function Rec-End([string]$name, [bool]$read) {
  $path = [System.IO.Path]::Combine((Rec-Folder), $name)
  $r = $script:recs[$name]
  $script:recs.Remove($name)
  $res = @{ lost = ($null -eq $r) }
  try {
    if ($null -ne $r) {
      # Off already (the person stopped it in SAP GUI), or no answer (the session was closed).
      if (-not [bool](T $r.ses 'Record')) { $res.early = $true }
      try { S $r.ses 'Record' $false } catch { }
      if ($read) {
        # SAP GUI writes the end of the script after it answered.
        Start-Sleep -Milliseconds 500
        for ($i = 0; $i -lt 10 -and -not $res.ContainsKey('vbs'); $i++) {
          try {
            $f = New-Object System.IO.FileStream($path, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]'ReadWrite, Delete')
            try {
              $ms = New-Object System.IO.MemoryStream
              $f.CopyTo($ms)
              $res.vbs = [System.Convert]::ToBase64String($ms.ToArray())
            } finally { $f.Dispose() }
          } catch { Start-Sleep -Milliseconds 100 }
        }
      }
    }
  } finally {
    if (-not (Rec-Delete $path 20)) { $res.left = $true }
  }
  $res
}

# Whether SAP GUI records this session into a script of this package's, whichever process started it: by its name.
function Rec-Ours($ses) {
  $f = ''
  try { $f = [System.IO.Path]::GetFileName([string](T $ses 'RecordFile')) } catch { }
  $f -match $REC_NAME
}

# No step goes to a session SAP GUI records, whoever turned its recorder on: it only ever refuses, it sends nothing.
function Rec-Refuse($ses) {
  if (-not [bool](T $ses 'Record')) { return }
  if (Rec-Ours $ses) { throw 'RECORDING: Not sent: another process of this package records a person in this session, and SAP GUI would record this step as theirs. Stop that recording in the client or shell that started it (sap_record {"op":"stop"}, or sap-ui-automation record stop), or act in another session.' }
  throw 'RECORDING: Not sent: SAP GUI''s script recorder is on in this session (Script Recording and Playback, Alt+F12), and would record this step as the person''s. Ask them to stop it, or act in another session.'
}

# Deletes the scripts of hosts that are gone (killed, or the machine went down). A host that still runs and is older
# than its file keeps it: a process id may have been given to another program since.
function Rec-Sweep {
  try {
    foreach ($path in [System.IO.Directory]::GetFiles((Rec-Folder), 'SAPUI*.VBS')) {
      $name = [System.IO.Path]::GetFileName($path)
      if (-not ($name -match $REC_NAME) -or $script:recs.ContainsKey($name)) { continue }
      $owner = [int]$Matches[1]
      if ($owner -ne $PID) {
        $since = $null
        try { $since = (Get-Process -Id $owner -ErrorAction Stop).StartTime.ToUniversalTime() } catch { }
        if ($null -ne $since -and $since -le [System.IO.File]::GetCreationTimeUtc($path)) { continue }
      }
      [void](Rec-Delete $path 1)
    }
  } catch { }   # no such folder: nothing was recorded
}

function Op-RecordStart($req) {
  Rec-Sweep
  $sid = [string]$req['session']
  $eng = Get-Engine
  $ses = Get-Session $eng $sid
  Wait-Ready $ses
  if ([bool](T $ses 'Record')) {
    if (Rec-Ours $ses) { throw 'RECORDING: A person recording of this package already runs in this session. Stop it in the client or shell that started it (sap_record {"op":"stop"}, or sap-ui-automation record stop), then start again.' }
    throw 'RECORDING: SAP GUI already records a script in this session. Stop that first (Alt+F12 > Script Recording and Playback), then start again.'
  }
  $name = 'SAPUI' + $PID + 'X' + [guid]::NewGuid().ToString('N').Substring(0, 8).ToUpperInvariant() + '.VBS'
  $path = [System.IO.Path]::Combine((Rec-Folder), $name)
  $script:recs[$name] = @{ ses = $ses; eng = $eng; sid = $sid }
  try {
    S $ses 'RecordFile' $name
    S $ses 'Record' $true
    # SAP GUI writes the script's first lines at once.
    for ($i = 0; $i -lt 30 -and -not [System.IO.File]::Exists($path); $i++) { Start-Sleep -Milliseconds 100 }
    if (-not [System.IO.File]::Exists($path) -or -not [bool](T $ses 'Record')) { throw 'RECORDING: SAP GUI did not start its script recorder. Check that Script Recording and Playback (Alt+F12) is not greyed out in this session.' }
  } catch {
    [void](Rec-End $name $false)
    throw
  }
  @{ file = $name }
}

function Op-RecordStop($req) {
  $name = [string]$req['file']
  # Nothing but a script of this server's is ever read or deleted.
  if (-not ($name -match $REC_NAME)) { throw 'BAD_FILE: not a script this server recorded' }
  if ($script:recs.ContainsKey($name)) {
    # A session that does not answer now still records: said, and stop is asked again. A closed one left its script.
    try { Wait-Ready (Get-Session (Get-Engine) $script:recs[$name].sid) }
    catch { if ((Error-Text $_) -match '^(BUSY|STOPPED):') { throw } }
  }
  Rec-End $name $true
}

# ---- doctor -----------------------------------------------------------------------

# A SAP GUI security setting: the machine-wide value wins over the user's.
function Sap-Setting([string]$name) {
  $paths = 'HKLM:\SOFTWARE\WOW6432Node\SAP\SAPGUI Front\SAP Frontend Server\Security',
    'HKLM:\SOFTWARE\SAP\SAPGUI Front\SAP Frontend Server\Security',
    'HKCU:\Software\SAP\SAPGUI Front\SAP Frontend Server\Security'
  foreach ($p in $paths) {
    try {
      $v = (Get-ItemProperty -Path $p -Name $name -ErrorAction Stop).$name
      if ($null -ne $v) { return @{ value = [int]$v; where = $p.Substring(0, 4) } }
    } catch { }
  }
  $null
}

function Op-DoctorLocal {
  $procs = @(Sap-Processes)
  $res = @{ processes = $procs; settings = @{}; languageMode = [string]$ExecutionContext.SessionState.LanguageMode }
  foreach ($name in 'UserScripting', 'WarnOnAttach', 'WarnOnConnection') { $res.settings[$name] = Sap-Setting $name }
  # The host's C# (Box-Api): when it does not compile, a dropped connection is not seen and screens are read slower;
  # doctor says so.
  if (-not (Box-Api)) { $res.boxReader = [string]$script:boxError }
  $res
}

function Op-DoctorEngine {
  $res = @{ engine = $false; connections = (New-List) }
  try { $eng = Get-Engine } catch { $res.error = Error-Text $_; return $res }
  $res.engine = $true
  $res.share = Engine-Facts
  foreach ($con in (Items (T $eng 'Children'))) {
    $kids = T $con 'Children'
    $count = 0
    if ($null -ne $kids) { $count = [int](T $kids 'Count') }
    [void]$res.connections.Add(@{
        description = [string](T $con 'Description')
        disabledByServer = [bool](T $con 'DisabledByServer')
        sessions = $count
      })
  }
  $res
}

# ---- loop -------------------------------------------------------------------------

function Start-Host {
Rec-Sweep
while ($true) {
  $line = $reader.ReadLine()
  if ($null -eq $line) { break }
  if (-not $line.Trim()) { continue }
  $id = $null
  $sb = New-Object System.Text.StringBuilder
  try {
    $req = $parser.DeserializeObject($line)
    $id = $req['id']
    $op = [string]$req['op']
    $res = $null
    if ($op -eq 'ping') { $res = @{ pong = $true; powershell = $PSVersionTable.PSVersion.ToString() } }
    elseif ($op -eq 'sessions') { $res = Op-Sessions }
    elseif ($op -eq 'info') { $res = Op-Info $req }
    elseif ($op -eq 'screen') { $res = Op-Screen $req }
    elseif ($op -eq 'describe') { $res = Op-Describe $req }
    elseif ($op -eq 'outside') { $res = Op-Outside $req }
    elseif ($op -eq 'closeOutside') { $res = Op-CloseOutside $req }
    elseif ($op -eq 'act') {
      $script:actSes = $null
      $res = Op-Act $req
      # A box SAP GUI shows after the step (SAP dropped the connection): in the answer, so the step never reads as done.
      if ($null -ne $script:actSes -and $res -is [hashtable]) { Add-Boxes $script:actSes $res }
    }
    elseif ($op -eq 'screenshot') { $res = Op-Screenshot $req }
    elseif ($op -eq 'record-start') { $res = Op-RecordStart $req }
    elseif ($op -eq 'record-stop') { $res = Op-RecordStop $req }
    elseif ($op -eq 'doctor-local') { $res = Op-DoctorLocal }
    elseif ($op -eq 'doctor-engine') { $res = Op-DoctorEngine }
    else { throw "UNKNOWN_OP: $op" }
    Write-Json @{ id = $id; ok = $true; result = $res } $sb
  } catch {
    $sb = New-Object System.Text.StringBuilder
    Write-Json @{ id = $id; ok = $false; error = (Error-Text $_) } $sb
  }
  $writer.WriteLine($sb.ToString())
}
# The server ended while a recording was on: no script stays behind.
foreach ($name in @($script:recs.Keys)) { [void](Rec-End $name $false) }
}
