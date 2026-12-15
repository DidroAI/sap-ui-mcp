/**
 * SAP GUI for Windows: a toolbar button behind "More (Alt+F12)" (gate 2026-12-07 P7: XD01's "Company Code Data",
 * BP's "Sales and Distribution" could not be pressed by their label). SAP GUI takes such buttons out of the
 * toolbar's children, but FindById finds each by its number and Press presses it (live, S/4 VA05, 2026-12-07).
 * The host reads them (ps/host-lib.ps1 More-Buttons); here a host plays that read, so the JS blocks guard the view
 * (the "behind More" note), the lookup and the guard; the source checks of host-lib.ps1 guard the read itself.
 * No SAP GUI and no SAP data.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Screen, Transport } from "../../src/sapgui/facts.js";
import { HostError } from "../../src/sapgui/host.js";
import { sapguiSurface } from "../../src/sapgui/index.js";
import { findButton } from "../../src/sdk/index.js";
import { parseScreen } from "../../src/record/screen.js";
import { normalizeAction } from "../../src/core/action.js";
import { decide, policyFromEnv } from "../../src/core/guard.js";

const off = policyFromEnv({ SAP_WRITE: "off" });

function world() {
  const sent: unknown[] = [];
  const screen = (): Screen => ({
    transaction: "ZBP",
    program: "ZPARTNER",
    screen: "100",
    language: "EN",
    activeWindow: "wnd[0]",
    windows: [
      {
        id: "wnd[0]",
        title: "Display Organization: 4711",
        controls: [
          { id: "wnd[0]/tbar[0]/btn[3]", type: "GuiButton", name: "btn[3]", text: "Back", tip: "Back   (F3)", changeable: true },
          { id: "wnd[0]/tbar[1]", type: "GuiToolbar", name: "tbar[1]" },
          { id: "wnd[0]/tbar[1]/btnvhmore", type: "GuiButton", name: "btnvhmore", text: "More", tip: "More (Alt+F12)", changeable: true },
          { id: "wnd[0]/tbar[1]/btn[17]", type: "GuiButton", name: "btn[17]", text: "Open BP", tip: "Open BP   (Shift+F5)", changeable: true },
          // Behind More, as the host reads them.
          { id: "wnd[0]/tbar[1]/btn[26]", type: "GuiButton", name: "btn[26]", text: "Sales and Distribution", tip: "", changeable: true, more: true },
          { id: "wnd[0]/tbar[1]/btn[44]", type: "GuiButton", name: "btn[44]", text: "", tip: "Post Document   (Ctrl+Shift+F8)", changeable: true, more: true },
        ],
      },
    ],
  });
  const host: Transport = {
    async request<T>(op: string, params: Record<string, unknown> = {}): Promise<T> {
      if (op === "screen") return screen() as T;
      if (op === "describe") return { found: false } as T;
      if (op === "act") {
        sent.push(params.action);
        return { done: true } as T;
      }
      throw new HostError(`UNKNOWN_OP: ${op}`);
    },
    close() {},
  };
  const surface = sapguiSurface({}, { platform: "win32", transport: host });
  return { sent, open: () => surface.open({ id: "sapgui:/app/con[0]/ses[0]", surface: "sapgui", where: "test" }) };
}

describe("sapgui: a toolbar button behind More", () => {
  test("is in the view, and found by its label", async () => {
    const d = await world().open();
    const view = await d.look({ compact: true });
    // The buttons behind "More" on one line, each with its id and key.
    expect(view).toContain('behind "More": Sales and Distribution {btn[26]}, Post Document {btn[44]} (Ctrl+Shift+F8)');
    expect(view).toContain("btn[17]  button  Open BP (Shift+F5)\n");
    expect(view).not.toContain("btnvhmore");
    expect(findButton(parseScreen(await d.look({ compact: false })), "Sales and Distribution").control?.id).toBe("wnd[0]/tbar[1]/btn[26]");
  });
  test("is pressed by its id, and judged like any button", async () => {
    const w = world();
    const d = await w.open();
    const press = { do: "press", id: "btn[26]" } as const;
    expect(decide(off, normalizeAction(press), await d.assess(press)).run).toBe(true);
    await d.act(press);
    expect(w.sent).toEqual([{ do: "press", id: "wnd[0]/tbar[1]/btn[26]" }]);
    const post = { do: "press", id: "btn[44]" } as const;
    expect((await d.assess(post)).risk).toBe("commit");
  });
});

describe("host-lib.ps1: the buttons behind More are read", () => {
  const lib = readFileSync(join(import.meta.dir, "../../src/sapgui/ps/host-lib.ps1"), "utf8");
  const fn = lib.slice(lib.indexOf("function More-Buttons"), lib.indexOf("function Op-Screen"));
  test("a toolbar's walk ends with More-Buttons; the screen read gives it the session", () => {
    expect(lib).toContain("if ($t -eq 'GuiToolbar') { More-Buttons $id $list }");
    expect(lib.slice(lib.indexOf("function Op-Screen"))).toContain("$script:ses = $ses");
  });
  test("only with a More button; each number by FindById without throwing; the ones walked are skipped; marked more", () => {
    expect(fn).toContain(`T $script:ses 'FindById' @("$bar/btnvhmore", $false)`);
    expect(fn).toContain("for ($v = 0; $v -lt 100; $v++)");
    expect(fn).toContain("if ($seen.ContainsKey($bid)) { continue }");
    expect(fn).toContain("$b = T $script:ses 'FindById' @($bid, $false)");
    expect(fn).toContain("more = $true");
    // No action in the read: nothing is pressed or set.
    expect(fn).not.toMatch(/'Press'|\bS \$/);
  });
});
