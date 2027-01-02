/**
 * Every PowerShell script of the package must parse in Windows PowerShell 5.1:
 * the unit tests drive a fake host, so a syntax error in the real one (such as
 * "$row:" read as a scoped variable) would otherwise only show on a user's
 * machine. Runs where powershell.exe exists (the Windows CI runner).
 */
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const dirs = ["src/surfaces/sapgui/ps", "src/surfaces/diag/ps"];
const scripts = dirs.flatMap((d) => readdirSync(d).filter((f) => f.endsWith(".ps1")).map((f) => join(d, f)));
const onWindows = process.platform === "win32";

describe("PowerShell scripts parse", () => {
  test.skipIf(!onWindows).each(scripts)("%s", (file) => {
    const ps = `$e = $null; [void][System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path '${file}'), [ref]$null, [ref]$e); if ($e) { $e | ForEach-Object { "$($_.Extent.StartLineNumber): $($_.Message)" }; exit 1 }`;
    const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { encoding: "utf8" });
    expect(r.stdout.trim()).toBe("");
    expect(r.status).toBe(0);
    // A cold powershell.exe on a CI runner can take longer than bun's 5 s default.
  }, 60_000);

  test.skipIf(!onWindows)("native-host/host.mjs inline DPAPI commands", async () => {
    const { DPAPI_SET_PS, DPAPI_GET_PS } = (await import(resolve(import.meta.dir, "../../../native-host/host.mjs"))) as { DPAPI_SET_PS: string; DPAPI_GET_PS: string };
    const ps = "$s = [Console]::In.ReadToEnd(); $e = $null; [void][System.Management.Automation.Language.Parser]::ParseInput($s, [ref]$null, [ref]$e); if ($e) { $e | ForEach-Object { $_.Message }; exit 1 }";
    for (const cmd of [DPAPI_SET_PS, DPAPI_GET_PS]) {
      const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { input: cmd, encoding: "utf8" });
      expect(r.stdout.trim()).toBe("");
      expect(r.status).toBe(0);
    }
  }, 60_000);

  // The dialog boxes are read through C# compiled at run time (host-lib.ps1 Box-Api): a compile error would only
  // switch the reading off, with no word. No window of the test's process is a session's, so nothing is found.
  test.skipIf(!onWindows)("host-lib.ps1 compiles its reader of dialog boxes", () => {
    const ps = `. (Resolve-Path 'src/surfaces/sapgui/ps/host-lib.ps1'); if (-not (Box-Api)) { "no Box-Api: $script:boxError"; exit 1 }; $n = @([SapUiBoxes]::List([long[]]@(0))).Count; $m = @([SapUiBoxes]::OfProcesses([int[]]@(0))).Count; "boxes=$n,$m"`;
    const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { encoding: "utf8", input: "" });
    expect(r.stdout.trim()).toBe("boxes=0,0");
    expect(r.status).toBe(0);
  }, 60_000);

  // SAP GUI's amodal windows (the Performance Assistant, outside the scripting session) are read and closed through C#
  // of their own (host-lib.ps1 Amodal-Api). No window of the test's process is a session's: none is found, none closed.
  test.skipIf(!onWindows)("host-lib.ps1 compiles its reader of SAP GUI's amodal windows", () => {
    const ps = `. (Resolve-Path 'src/surfaces/sapgui/ps/host-lib.ps1'); if (-not (Amodal-Api)) { "no Amodal-Api: $script:amodalError"; exit 1 }; $n = @([SapUiAmodal]::List([long[]]@(0))).Count; $c = [SapUiAmodal]::Close([long]0, [long[]]@(0)); "amodal=$n closed=$c"`;
    const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { encoding: "utf8", input: "" });
    expect(r.stdout.trim()).toBe("amodal=0 closed=False");
    expect(r.status).toBe(0);
  }, 60_000);

  // The same C# shares SAP GUI's engine with the read threads through COM's Global Interface Table (Share-Engine):
  // an object put in it on this thread is taken on a thread of a pool, as the host does, and answers there.
  test.skipIf(!onWindows)("host-lib.ps1 shares a COM object with its read threads through the Global Interface Table", () => {
    const ps = [
      ". (Resolve-Path 'src/surfaces/sapgui/ps/host-lib.ps1')",
      "if (-not (Box-Api)) { \"no Box-Api: $script:boxError\"; exit 1 }",
      "$d = New-Object -ComObject Scripting.Dictionary; $d.Add('a', 1)",
      "$cookie = [SapUiNative]::Share($d)",
      "$p = [RunspaceFactory]::CreateRunspacePool(1, 2); $p.ApartmentState = [System.Threading.ApartmentState]::STA; $p.Open()",
      "$ps = [PowerShell]::Create(); $ps.RunspacePool = $p",
      "[void]$ps.AddScript({ param([int]$c) $t = [SapUiNative]::Take($c); $t.Add('b', 2); [string]$t.Count }).AddArgument($cookie)",
      // As End-Read waits: a wait on this thread, which lets a call to an object of this thread through.
      "$h = $ps.BeginInvoke(); $n = 'stuck'; if ($h.AsyncWaitHandle.WaitOne(20000)) { $n = $ps.EndInvoke($h) }",
      "[SapUiNative]::Unshare($cookie)",
      "$gone = 'kept'; try { [void][SapUiNative]::Take($cookie) } catch { $gone = 'revoked' }",
      "\"thread=$n here=$($d.Count) $gone\"",
    ].join("; ");
    const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { encoding: "utf8", input: "" });
    expect(r.stdout.trim()).toBe("thread=2 here=2 revoked");
    expect(r.status).toBe(0);
  }, 60_000);

  // After a timeout, SAP GUI's dialog boxes are read by ps/boxes.ps1 alone: one line of JSON, here with no SAP GUI.
  test.skipIf(!onWindows)("boxes.ps1 answers one line of JSON", () => {
    const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", "src/surfaces/sapgui/ps/boxes.ps1", "-ProcessIds", String(process.pid)], { encoding: "utf8", input: "" });
    expect(JSON.parse(r.stdout.trim())).toMatchObject({ boxes: [] });
    expect(r.status).toBe(0);
  }, 60_000);

  test("the list of scripts is not empty", () => {
    expect(scripts.length).toBeGreaterThan(0);
  });
});

/**
 * SAP GUI's amodal windows (host-lib.ps1 SapUiAmodal): the help closes the Performance Assistant its F1 opened. Live
 * (M5 checks 2026-12-26, ECC and S/4), WM_CLOSE destroyed it behind SAP's control framework: an F1 a second later ended
 * the transaction with a short dump, and a person's F1 after it showed no help. A person's x sends WM_SYSCOMMAND
 * SC_CLOSE, which SAP GUI answers by hiding the window and showing it again at the next F1.
 */
describe("host-lib.ps1: SAP GUI's amodal windows", () => {
  const lib = readFileSync(join(import.meta.dir, "../../../src/surfaces/sapgui/ps/host-lib.ps1"), "utf8");
  const from = lib.indexOf("public static class SapUiAmodal");
  const api = lib.slice(from, lib.indexOf("\n'@", from));
  const at = api.indexOf("public static bool Close(");
  const close = api.slice(at, api.indexOf("\n  }\n", at));
  const opAt = lib.indexOf("function Op-CloseOutside(");
  const op = lib.slice(opAt, lib.indexOf("\n}\n", opAt));
  // The help's own test of the title (src/session/help.ts ASSISTANT), which the host repeats.
  const assistant = /^const ASSISTANT = \/(.+)\/i;$/m.exec(readFileSync(join(import.meta.dir, "../../../src/session/help.ts"), "utf8"))?.[1];

  // The C# runs on Windows only: its text is read here, on every system.
  test("a window is closed as a person's x does: WM_SYSCOMMAND SC_CLOSE posted, never WM_CLOSE", () => {
    expect(close).toContain("return PostMessage(h, 0x0112, (IntPtr)0xF060, IntPtr.Zero);");
    expect(api.match(/\bPostMessage\(h,/g)).toHaveLength(1);
    expect(api).not.toMatch(/\b0x0*10\b/);
    expect(api).not.toMatch(/\bSendMessage\(/);
  });

  // Its x raises the window's close event in the ABAP program that owns it: SAP's help for the Performance Assistant,
  // the application's own code, outside the guard, for any other amodal window. Only the Performance Assistant's title.
  test("only a visible amodal window of the session's process with the Performance Assistant's title; one caller, with the session's own windows", () => {
    expect(assistant).toBeTruthy();
    expect(api).toContain(`static readonly Regex Assistant = new Regex(@"${assistant}", RegexOptions.IgnoreCase);`);
    const post = close.indexOf("PostMessage(");
    for (const check of ["handle == 0", "!IsWindowVisible(h)", "Cls(h) != Amodal", "!Pids(mine).Contains(p)", "!Assistant.IsMatch(Txt(h))"]) {
      expect(close.indexOf(check)).toBeGreaterThan(0);
      expect(close.indexOf(check)).toBeLessThan(post);
    }
    expect(close.match(/\breturn\b[^;]*;/g)).toEqual(["return false;", "return false;", "return PostMessage(h, 0x0112, (IntPtr)0xF060, IntPtr.Zero);"]);
    expect(lib.match(/\[SapUiAmodal\]::Close\(/g)).toHaveLength(1);
    expect(op).toContain("$mine = Session-Handles $ses");
    expect(op).toContain("[SapUiAmodal]::Close($handle, $mine.ToArray())");
  });

  // Windows of the test's own process stand in for SAP GUI's: what Close posts is read back from the window's queue.
  test.skipIf(!onWindows)("Close posts WM_SYSCOMMAND SC_CLOSE to a visible Performance Assistant of the process, nothing to any other", () => {
    const cs = [
      "using System; using System.Collections.Generic; using System.Runtime.InteropServices;",
      "public static class SapUiTestWindows {",
      "[StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct WNDCLASS { public uint style; public IntPtr lpfnWndProc; public int cbClsExtra; public int cbWndExtra; public IntPtr hInstance; public IntPtr hIcon; public IntPtr hCursor; public IntPtr hbrBackground; public string lpszMenuName; public string lpszClassName; }",
      "[StructLayout(LayoutKind.Sequential)] struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam; public IntPtr lParam; public uint time; public int x; public int y; }",
      "delegate IntPtr Proc(IntPtr h, uint m, IntPtr w, IntPtr l);",
      '[DllImport("user32.dll")] static extern IntPtr DefWindowProcW(IntPtr h, uint m, IntPtr w, IntPtr l);',
      '[DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern ushort RegisterClassW(ref WNDCLASS c);',
      '[DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateWindowExW(uint ex, string cls, string title, uint style, int x, int y, int w, int h, IntPtr parent, IntPtr menu, IntPtr inst, IntPtr param);',
      '[DllImport("user32.dll")] static extern bool PeekMessageW(out MSG m, IntPtr h, uint min, uint max, uint remove);',
      '[DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr GetModuleHandleW(string name);',
      "static IntPtr Def(IntPtr h, uint m, IntPtr w, IntPtr l) { return DefWindowProcW(h, m, w, l); }",
      "static readonly Proc proc = new Proc(Def);",
      "public static long Make(string cls, string title, bool visible) {",
      "var c = new WNDCLASS(); c.lpfnWndProc = Marshal.GetFunctionPointerForDelegate(proc); c.hInstance = GetModuleHandleW(null); c.lpszClassName = cls; RegisterClassW(ref c);",
      "var h = CreateWindowExW(0x08000080, cls, title, visible ? 0x90000000 : 0x80000000, 0, 0, 10, 10, IntPtr.Zero, IntPtr.Zero, c.hInstance, IntPtr.Zero);",
      'if (h == IntPtr.Zero) throw new Exception("CreateWindowEx: " + Marshal.GetLastWin32Error()); return h.ToInt64(); }',
      "public static string Posted(long handle) {",
      "var got = new List<string>(); MSG m;",
      'foreach (var kind in new uint[] { 0x0010, 0x0112 }) while (PeekMessageW(out m, new IntPtr(handle), kind, kind, 1)) got.Add(m.message.ToString("X4") + "/" + m.wParam.ToInt64().ToString("X4"));',
      'return got.Count == 0 ? "-" : string.Join(",", got); }',
      "}",
    ].join(" ");
    const ps = [
      ". (Resolve-Path 'src/surfaces/sapgui/ps/host-lib.ps1')",
      'if (-not (Amodal-Api)) { "no Amodal-Api: $script:amodalError"; exit 1 }',
      `Add-Type -TypeDefinition '${cs}'`,
      "$pa = [SapUiTestWindows]::Make('DialogBox Container Class', 'Performance Assistant', $true)",
      "$hidden = [SapUiTestWindows]::Make('DialogBox Container Class', 'Performance Assistant', $false)",
      "$other = [SapUiTestWindows]::Make('SapUiTestOther', 'Performance Assistant', $true)",
      "$doc = [SapUiTestWindows]::Make('DialogBox Container Class', 'Display Document', $true)",
      "$mine = [long[]]@($pa); $out = @()",
      'foreach ($w in @($hidden, $other, $doc)) { $c = [SapUiAmodal]::Close($w, $mine); $out += "$c $([SapUiTestWindows]::Posted($w))" }',
      '$c = [SapUiAmodal]::Close($pa, [long[]]@(0)); $out += "$c $([SapUiTestWindows]::Posted($pa))"',
      '$c = [SapUiAmodal]::Close($pa, $mine); $out += "$c $([SapUiTestWindows]::Posted($pa))"',
      "$out -join '|'",
    ].join("; ");
    const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { encoding: "utf8", input: "" });
    // A hidden one, one of another class, an amodal one with another title, and one outside the session's process:
    // refused, nothing posted.
    expect(r.stdout.trim()).toBe("False -|False -|False -|False -|True 0112/F060");
    expect(r.status).toBe(0);
  }, 60_000);
});

/**
 * Reads of SAP GUI's objects through compiled C# that keeps the members' numbers (host-lib.ps1 SapUiCom): three to
 * four times faster than InvokeMember, and nothing else may differ. What the guard judges is read this way, so a number
 * kept for the wrong kind of control would be a wrong screen. Runs on Windows; the whole host, with and without it,
 * on the fake SAP GUI is in test/surfaces/sapgui/e2e.mjs.
 */
describe("host-lib.ps1: compiled reads (SapUiCom)", () => {
  const run = (script: string) => {
    const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(`$ProgressPreference = 'SilentlyContinue'; ${script}`, "utf16le").toString("base64")], { encoding: "utf8", input: "" });
    return r.stdout.trim().split(/\r?\n/).concat(r.status ? [r.stderr] : []);
  };

  test.skipIf(!onWindows)("a value, null and every refusal are InvokeMember's, and no reference stays behind", () => {
    const out = run(String.raw`
. (Resolve-Path 'src/surfaces/sapgui/ps/host-lib.ps1')
$dict = New-Object -ComObject Scripting.Dictionary; $dict.Add('a', 1); $dict.Add('null', [DBNull]::Value); $dict.Add('on', $true)
$files = New-Object -ComObject Scripting.FileSystemObject; $dict.Add('o', $files)
$calls = @(@($dict, 'Count', $null), @($dict, 'Item', @('a')), @($dict, 'Item', @('null')), @($dict, 'Item', @('on')), @($dict, 'Keys', $null), @($dict, 'Nope', $null), @($dict, 'Item', $null),
  @($dict, 'Add', @('a', 2)), @($dict, 'Count', @(1, 2)), @($files, 'BuildPath', @('x', 'y')), @($files, 'GetFile', @('C:\no-such-file')), @($files, 'GetFolder', @('C:\Windows')), @($null, 'Id', $null))
function Said([scriptblock]$read) {
  try { $v = & $read; if ($null -eq $v) { 'null' } else { "$($v.GetType().Name) $v" } }
  catch { $x = $_.Exception; while ($null -ne $x.InnerException) { $x = $x.InnerException }; "error $($x.HResult) $($x.Message)" }
}
$before = foreach ($c in $calls) { (Said { G $c[0] $c[1] $c[2] }) + ' / ' + (Said { T $c[0] $c[1] $c[2] }) }
if (-not (Box-Api) -or -not $script:fastCom) { "no Box-Api: $script:boxError"; exit 1 }
$after = foreach ($c in $calls) { (Said { G $c[0] $c[1] $c[2] }) + ' / ' + (Said { T $c[0] $c[1] $c[2] }) }
for ($i = 0; $i -lt $calls.Count; $i++) { if ($before[$i] -cne $after[$i]) { "$($calls[$i][1]): $($before[$i]) is now $($after[$i])" } }
"$($calls.Count) calls, $(@($before | Where-Object { $_ -like 'error*' }).Count) refused"
function Refs { $p = [Runtime.InteropServices.Marshal]::GetIUnknownForObject($files); [Runtime.InteropServices.Marshal]::Release($p) }
$had = Refs; for ($i = 0; $i -lt 200; $i++) { [void](G $dict 'Item' @('o')) }; "references: $((Refs) - $had) more"
`);
    expect(out).toEqual(["13 calls, 6 refused", "references: 0 more"]);
  }, 60_000);

  // A SAP GUI written in C#, whose types number their members differently (as SAP GUI's do beyond Id and Type), and
  // which logs the names asked for and the members read. "plain" is the same walk with the values taken directly.
  const STAND_IN = String.raw`
public class Node : SapUiDispatch {
  public static List<string> Asked = new List<string>(), Read = new List<string>();
  static Dictionary<string, List<string>> numbers = new Dictionary<string, List<string>>();
  public string Kind; public int Shift; public Hashtable Has = new Hashtable(); public List<Node> Kids = new List<Node>(); public bool Gone;
  public static void Clear() { Asked.Clear(); Read.Clear(); numbers.Clear(); }
  List<string> Mine() { List<string> l; if (!numbers.TryGetValue(Kind, out l)) numbers[Kind] = l = new List<string>(); return l; }
  public object Value(string name, object[] a) {
    if (Kind == "collection") { if (name == "Count") return Kids.Count; if (name == "ElementAt") return Kids[(int)a[0]]; return null; }
    if (name == "Children") return Kids.Count == 0 ? null : new Node { Kind = "collection", Kids = Kids };
    return Has[name];
  }
  public int GetTypeInfoCount(out int n) { n = 0; return 0; }
  public int GetTypeInfo(int i, int l, out IntPtr t) { t = IntPtr.Zero; return unchecked((int)0x80004001); }
  public int GetIDsOfNames(ref Guid g, string[] names, int n, int l, int[] ids) {
    var k = names[0]; Asked.Add(Kind + "." + k);
    if (Gone) return unchecked((int)0x80010108);
    if (Kind == "collection" ? k != "Count" && k != "ElementAt" : k != "Children" && !Has.ContainsKey(k)) { ids[0] = -1; return unchecked((int)0x80020006); }
    if (k == "Id" || k == "Type") { ids[0] = (k == "Id" ? 1 : 2) + Shift; return 0; }
    var m = Mine(); if (!m.Contains(k)) m.Add(k);
    ids[0] = 10 + m.IndexOf(k); return 0;
  }
  public int Invoke(int id, ref Guid g, int l, ushort f, ref System.Runtime.InteropServices.ComTypes.DISPPARAMS p, IntPtr res, IntPtr ex, IntPtr ae) {
    if (Gone) return unchecked((int)0x80010108);
    id -= id < 10 ? Shift : 0;
    var m = Mine(); var name = id == 1 ? "Id" : id == 2 ? "Type" : id >= 10 && id - 10 < m.Count ? m[id - 10] : null;
    if (name == null) return unchecked((int)0x80020003);
    Read.Add(Kind + "." + name);
    var a = p.cArgs == 0 ? new object[0] : Marshal.GetObjectsForNativeVariants(p.rgvarg, p.cArgs); Array.Reverse(a);
    Marshal.GetNativeVariantForObject(Value(name, a), res); return 0;
  }
}`;
  const WALK = String.raw`
. (Resolve-Path 'src/surfaces/sapgui/ps/host-lib.ps1')
$standIn = [Console]::In.ReadToEnd()
function Add-Type { param([string[]]$ReferencedAssemblies, [string]$TypeDefinition) Microsoft.PowerShell.Utility\Add-Type -ReferencedAssemblies $ReferencedAssemblies -TypeDefinition ($TypeDefinition + $standIn) }
if (-not (Box-Api)) { "no Box-Api: $script:boxError"; exit 1 }
$script:prefix = ''; $script:maxGridRows = 120; $script:maxTreeNodes = 300
function Node([string]$type, [string]$id, [hashtable]$has, $kids) {
  $n = New-Object Node; $n.Kind = $type; $n.Has['Id'] = $id; $n.Has['Type'] = $type; $n.Has['Name'] = $id.Substring($id.LastIndexOf('/') + 1)
  foreach ($k in $has.Keys) { $n.Has[$k] = $has[$k] }
  foreach ($k in $kids) { $n.Kids.Add($k) }
  $n
}
$compiled = @{ G = ${"$"}{function:G}; T = ${"$"}{function:T} }
function Plain($w) {
  ${"$"}{function:script:G} = { param($o, [string]$name, $a) if ($name -ne 'Count' -and $name -ne 'ElementAt' -and $name -ne 'Children' -and -not $o.Has.ContainsKey($name)) { throw 'Unknown name.' }; , $o.Value($name, $a) }
  ${"$"}{function:script:T} = { param($o, [string]$name, $a) if ($null -eq $o -or $o.Gone) { return $null }; , $o.Value($name, $a) }
  $script:fastCom = $false
  try { Read-Walk $w } finally { $script:fastCom = $true; ${"$"}{function:script:G} = $compiled.G; ${"$"}{function:script:T} = $compiled.T }
}
function Read-Walk($w) { $l = New-List; Walk $w $l; $sb = New-Object System.Text.StringBuilder; Write-Json $l $sb; $sb.ToString() }
function Fast($w) { [Node]::Clear(); [SapUiCom]::Forget(); Read-Walk $w }
function Same([string]$what, $w) { $f = Fast $w; $p = Plain $w; if ($f -ceq $p) { "$what the same" } else { "$what differs: $f / $p" } }
`;
  const walk = (script: string) => {
    const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(`$ProgressPreference = 'SilentlyContinue'; ${WALK}${script}`, "utf16le").toString("base64")], { encoding: "utf8", input: STAND_IN });
    return r.stdout.trim().split(/\r?\n/).concat(r.status ? [r.stderr] : []);
  };
  const SCREEN = String.raw`
$lab = Node 'GuiLabel' 'l' @{ Text = 'Order' } @()
$entry = { param($k, $v) $e = New-Object Node; $e.Kind = 'entry'; $e.Has['Key'] = $k; $e.Has['Value'] = $v; $e }
$entries = New-Object Node; $entries.Kind = 'collection'; $entries.Kids.Add((& $entry 'A' 'First')); $entries.Kids.Add((& $entry 'B' 'Second'))
$field = @{ Text = '4711'; Tooltip = 'Order number'; Changeable = $true; LeftLabel = $lab; Required = $true }
$check = @{ Changeable = $false; Selected = $true; Tooltip = 'Tick'; Text = 'Test Run' }
$keys = New-Object Node; $keys.Kind = 'collection'
$w = Node 'GuiMainWindow' 'wnd[0]' @{ Text = 'Title'; Tooltip = ''; Changeable = $true } @(
  (Node 'GuiTextField' 'wnd[0]/usr/txtA' $field @()), (Node 'GuiTextField' 'wnd[0]/usr/txtB' $field @()), (Node 'GuiTextField' 'wnd[0]/usr/txtC' $field @()),
  (Node 'GuiCheckBox' 'wnd[0]/usr/chkD' $check @()), (Node 'GuiCheckBox' 'wnd[0]/usr/chkE' $check @()),
  (Node 'GuiPasswordField' 'wnd[0]/usr/pwdF' @{ Text = 'never read'; Tooltip = 'Password'; Changeable = $true } @()),
  (Node 'GuiTextField' 'wnd[0]/usr/tblT/txtCOL[0,1]' $field @()), (Node 'GuiPasswordField' 'wnd[0]/usr/tblT/pwdCOL[1,1]' @{ Text = 'never read'; Changeable = $false } @()),
  (Node 'GuiComboBox' 'wnd[0]/usr/cmbG' @{ Text = 'First'; Tooltip = ''; Key = 'A'; Changeable = $true; Entries = $entries } @()),
  (Node 'GuiShell' 'wnd[0]/usr/shell' @{ SubType = 'TextEdit'; Text = 'a note' } @()),
  (Node 'GuiShell' 'wnd[0]/usr/shell[1]' @{ SubType = 'Toolbar'; Text = 'not read'; ButtonCount = 0 } @()),
  (Node 'GuiStatusbar' 'wnd[0]/sbar' @{ Text = 'Saved'; MessageType = 'S' } @()))
`;

  test.skipIf(!onWindows)("a walk gives the same facts, asks a type's numbers once, and never reads a password field's text", () => {
    const out = walk(
      SCREEN +
        String.raw`
Same 'screen:' $w
"Text asked: $(@([Node]::Asked | Where-Object { $_ -eq 'GuiTextField.Text' }).Count), read: $(@([Node]::Read | Where-Object { $_ -eq 'GuiTextField.Text' }).Count)"
"entry Key asked: $(@([Node]::Asked | Where-Object { $_ -eq 'entry.Key' }).Count), SubType asked: $(@([Node]::Asked | Where-Object { $_ -eq 'GuiShell.SubType' }).Count)"
"password: $((@([Node]::Asked) + @([Node]::Read) | Where-Object { $_ -eq 'GuiPasswordField.Text' }).Count), Changeable read: $(@([Node]::Read | Where-Object { $_ -eq 'GuiPasswordField.Changeable' }).Count)"
`,
    );
    // A shell's subtypes are other objects under one type: each says its own numbers.
    expect(out).toEqual(["screen: the same", "Text asked: 1, read: 4", "entry Key asked: 1, SubType asked: 2", "password: 0, Changeable read: 2"]);
  }, 60_000);

  test.skipIf(!onWindows)("a control that went away, a member one control lacks, and a type that numbers Id itself spoil no other control", () => {
    const out = walk(
      SCREEN +
        String.raw`
$w.Kids[0].Gone = $true
Same 'first field gone:' $w
$w.Kids[0].Gone = $false
$w.Kids[3].Has.Remove('Tooltip')
Same 'first tick without a tooltip:' $w
$w.Kids[3].Has['Tooltip'] = 'Tick'
foreach ($i in 3, 4) { $w.Kids[$i].Shift = 2 }
Same 'ticks with numbers of their own:' $w
"shared after it: $([SapUiCom]::Share)"
`,
    );
    expect(out).toEqual(["first field gone: the same", "first tick without a tooltip: the same", "ticks with numbers of their own: the same", "shared after it: False"]);
  }, 60_000);

  test.skipIf(!onWindows)("the answers are written as PowerShell wrote them, character for character", () => {
    const out = run(String.raw`
. (Resolve-Path 'src/surfaces/sapgui/ps/host-lib.ps1')
function Nothing { }
$list = New-List; foreach ($x in 'x', $null, @('k', 'v'), (Write-Output 'piped'), [uint32]7, [char]'c') { [void]$list.Add($x) }
$v = @{ s = "a${"`"}"b\<>&'${"`"}r${"`"}n${"`"}t$([char]0x2028)$([char]0xE9)$([char]1)"; none = $null; no = (Nothing); empty = @(); i = 1; l = [long]5e10; d = 1.5; f = [single]2.5; m = [decimal]1.10; b = $true; y = [byte]3; h = [int16]-4; list = $list; map = @{ 1 = 'x'; z = @{} }; e = [DayOfWeek]1; db = [DBNull]::Value }
$a = New-Object System.Text.StringBuilder; Write-Json $v $a
if (-not (Box-Api)) { "no Box-Api: $script:boxError"; exit 1 }
$b = New-Object System.Text.StringBuilder; Write-Json $v $b
if ($a.ToString() -ceq $b.ToString()) { 'the same' } else { "$a"; "$b" }
`);
    expect(out).toEqual(["the same"]);
  }, 60_000);

  // Without the C# the host reads as before: on any system the source says so, as the C# runs on Windows only.
  test("G and T keep InvokeMember for a PowerShell that may not compile; a method without a result and a write never go through the C#", () => {
    const lib = readFileSync(join(import.meta.dir, "../../../src/surfaces/sapgui/ps/host-lib.ps1"), "utf8");
    const fn = (name: string) => new RegExp(String.raw`^function ${name}\(.*?(?:\}$|^\}$)`, "ms").exec(lib)?.[0] ?? "";
    for (const name of ["G", "T"]) expect(lib.slice(lib.indexOf(`function ${name}($o`), lib.indexOf("\n}\n", lib.indexOf(`function ${name}($o`)))).toContain("$COM.InvokeMember($name, $GET, $null, $o, $a)");
    for (const name of ["M", "S"]) {
      expect(fn(name)).toContain("$COM.InvokeMember($name, ");
      expect(fn(name)).not.toContain("SapUiCom");
    }
    // Set once the C# has compiled, and nowhere else.
    expect(lib.match(/\$script:fastCom = .+/g)).toEqual(["$script:fastCom = $false", "$script:fastCom = $true"]);
    expect(lib.indexOf("$script:fastCom = $true")).toBeGreaterThan(lib.indexOf("public static class SapUiCom"));
  });
});
