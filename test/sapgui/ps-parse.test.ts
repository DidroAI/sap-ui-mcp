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
    const ps = `. (Resolve-Path 'src/sapgui/ps/host-lib.ps1'); if (-not (Box-Api)) { "no Box-Api: $script:boxError"; exit 1 }; $n = @([SapUiBoxes]::List([long[]]@(0))).Count; "boxes=$n"`;
    const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { encoding: "utf8", input: "" });
    expect(r.stdout.trim()).toBe("boxes=0");
    expect(r.status).toBe(0);
  }, 60_000);

  test("the list of scripts is not empty", () => {
    expect(scripts.length).toBeGreaterThan(0);
  });
});
