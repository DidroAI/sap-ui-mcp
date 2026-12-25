/**
 * Every PowerShell script of the package must parse in Windows PowerShell 5.1:
 * the unit tests drive a fake host, so a syntax error in the real one (such as
 * "$row:" read as a scoped variable) would otherwise only show on a user's
 * machine. Runs where powershell.exe exists (the Windows CI runner).
 */
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";

const dirs = ["src/sapgui/ps", "src/sapgui-diag/ps"];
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
    const { DPAPI_SET_PS, DPAPI_GET_PS } = (await import(resolve(import.meta.dir, "../../native-host/host.mjs"))) as { DPAPI_SET_PS: string; DPAPI_GET_PS: string };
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
    const ps = `. (Resolve-Path 'src/sapgui/ps/host-lib.ps1'); if (-not (Box-Api)) { "no Box-Api: $script:boxError"; exit 1 }; $n = @([SapUiBoxes]::List([long[]]@(0))).Count; $m = @([SapUiBoxes]::OfProcesses([int[]]@(0))).Count; "boxes=$n,$m"`;
    const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { encoding: "utf8", input: "" });
    expect(r.stdout.trim()).toBe("boxes=0,0");
    expect(r.status).toBe(0);
  }, 60_000);

  // SAP GUI's amodal windows (the Performance Assistant, outside the scripting session) are read and closed through C#
  // of their own (host-lib.ps1 Amodal-Api). No window of the test's process is a session's: none is found, none closed.
  test.skipIf(!onWindows)("host-lib.ps1 compiles its reader of SAP GUI's amodal windows", () => {
    const ps = `. (Resolve-Path 'src/sapgui/ps/host-lib.ps1'); if (-not (Amodal-Api)) { "no Amodal-Api: $script:amodalError"; exit 1 }; $n = @([SapUiAmodal]::List([long[]]@(0))).Count; $c = [SapUiAmodal]::Close([long]0, [long[]]@(0)); "amodal=$n closed=$c"`;
    const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { encoding: "utf8", input: "" });
    expect(r.stdout.trim()).toBe("amodal=0 closed=False");
    expect(r.status).toBe(0);
  }, 60_000);

  // The same C# shares SAP GUI's engine with the read threads through COM's Global Interface Table (Share-Engine):
  // an object put in it on this thread is taken on a thread of a pool, as the host does, and answers there.
  test.skipIf(!onWindows)("host-lib.ps1 shares a COM object with its read threads through the Global Interface Table", () => {
    const ps = [
      ". (Resolve-Path 'src/sapgui/ps/host-lib.ps1')",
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
    const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", "src/sapgui/ps/boxes.ps1", "-ProcessIds", String(process.pid)], { encoding: "utf8", input: "" });
    expect(JSON.parse(r.stdout.trim())).toMatchObject({ boxes: [] });
    expect(r.status).toBe(0);
  }, 60_000);

  test("the list of scripts is not empty", () => {
    expect(scripts.length).toBeGreaterThan(0);
  });
});
