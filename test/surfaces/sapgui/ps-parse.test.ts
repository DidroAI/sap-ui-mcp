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
