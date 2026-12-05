/**
 * The keyboard host (ps/input-lib.ps1) runs on Windows only. These checks read
 * its source for two faults seen against live SAP GUI, so that they do not
 * come back unnoticed; the behaviour itself was checked on a live system.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const lib = readFileSync(join(import.meta.dir, "../../src/sapgui-diag/ps/input-lib.ps1"), "utf8");

describe("keyboard host", () => {
  test("navigation keys go as extended keys: Shift+End must select, or set types after the old value", () => {
    expect(lib).toMatch(/static bool Extended\(byte vk\) \{ return \(vk >= 0x21 && vk <= 0x28\) \|\| vk == 0x2D \|\| vk == 0x2E; \}/);
    expect(lib).toMatch(/keybd_event\(vk, scan, ext, UIntPtr\.Zero\); keybd_event\(vk, scan, ext \| 2u, UIntPtr\.Zero\);/);
  });

  test("the command field has the keyboard focus before its Enter (a tree or grid may keep it)", () => {
    const okcode = lib.slice(lib.indexOf("if ($do -eq 'okcode')"), lib.indexOf("elseif ($do -eq 'key')"));
    expect(okcode).toContain("[SapScreen]::GiveFocus($edit)");
    expect(okcode.indexOf("[SapScreen]::Focus($top) -ne $edit) { throw")).toBeLessThan(okcode.indexOf("[SapScreen]::Key(0x0D"));
  });

  test("set: a click aimed again checks the caret at caretY, the cell's own row, before it types", () => {
    const set = lib.slice(lib.indexOf("elseif ($do -eq 'set')"), lib.indexOf("elseif ($do -eq 'type')"));
    expect(set).toContain("$cy = $(if ($null -ne $a['caretY']) { [int]$a['caretY'] } else { $p[1] })");
    expect(set).toContain("[SapScreen]::CaretAt($top, $cy, 16)");
    expect(set.indexOf("if (-not (& $there)) { throw")).toBeLessThan(set.indexOf("[SapScreen]::Type("));
  });

  test("a Tab chain: its anchor click must bring the caret to its row, and the caret step checks before typing", () => {
    const click = lib.slice(lib.indexOf("elseif ($do -eq 'click' -or $do -eq 'dblclick')"), lib.indexOf("elseif ($do -eq 'caret')"));
    expect(click).toContain("if ($a['field'])");
    expect(click).toContain("if (-not [SapScreen]::HasCaret($top)) { throw 'NOT_INPUT:");
    expect(click).toContain("if (-not [SapScreen]::CaretAt($top, $p[1], 16)) { throw ('NOT_INPUT:");
    const caret = lib.slice(lib.indexOf("elseif ($do -eq 'caret')"), lib.indexOf("elseif ($do -eq 'f4')"));
    expect(caret).toContain("if (-not [SapScreen]::HasCaret($top)) { throw 'NOT_INPUT: after Tab");
    expect(caret).toContain("if ($null -ne $a['y'] -and -not [SapScreen]::CaretAt($top, [int]$a['y'], 16)) { throw ('NOT_INPUT: after Tab");
    // It only checks: no key, no click.
    expect(caret).not.toMatch(/\[SapScreen\]::(Key|Click|Type)\(/);
  });

  test("maximize: a session window only, never one maximized or minimized already (IsZoomed, IsIconic)", () => {
    const fn = lib.slice(lib.indexOf("public static bool Maximize(IntPtr h)"), lib.indexOf("[DllImport(\"user32.dll\")] static extern uint MapVirtualKey"));
    expect(fn).toContain("if (IsIconic(h) || IsZoomed(h)) return false;");
    expect(fn.indexOf("IsZoomed(h)")).toBeLessThan(fn.indexOf("ShowWindow(h, 3)"));
    const op = lib.slice(lib.indexOf("function Op-Maximize"), lib.indexOf("function Op-Screenshot"));
    expect(op).toContain("if ($me.kind -ne 'session')");
    expect(op).toContain("[SapScreen]::IsZoomed($h)");
    expect(lib).toContain("elseif ($op -eq 'maximize') { $res = Op-Maximize $req }");
  });
});
