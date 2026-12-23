/**
 * How often SAP GUI scripting reads the whole screen: every read walks every control over COM, 0.3 to 0.9 s on a
 * plain screen and seconds on VA01 or FB50 (bench 0.8.4). Op logs of a fake host: what is sent and what is read.
 * Synthetic screens: no SAP data.
 */
import { describe, expect, test } from "bun:test";
import type { Control, Screen, Transport } from "../../src/sapgui/facts.js";
import { HostError } from "../../src/sapgui/host.js";
import { sapguiSurface } from "../../src/sapgui/index.js";

const ctl = (id: string, type: string, text = "", extra: Partial<Control> = {}): Control => ({ id, type, name: id.slice(id.lastIndexOf("/") + 1), text, tip: "", ...extra });
const SID = "sapgui:/app/con[0]/ses[0]";

/** A host that answers from `scr`, logs "screen", "info" and "act:<do>(<to>)", and lets `act` change the world. */
function hostOf(scr: () => Screen, act: (a: Record<string, unknown>) => Record<string, unknown> | void = () => {}) {
  const log: string[] = [];
  const host: Transport = {
    async request<T>(op: string, params: Record<string, unknown> = {}): Promise<T> {
      if (op === "screen") {
        log.push("screen");
        return scr() as T;
      }
      if (op === "describe") return { found: false } as T;
      if (op === "act") {
        const a = params.action as Record<string, unknown>;
        log.push(`act:${String(a.do)}${a.to !== undefined ? `(${String(a.to)})` : ""}`);
        return { done: true, ...(act(a) ?? {}) } as T;
      }
      throw new HostError(`UNKNOWN_OP: ${op}`);
    },
    close() {},
  };
  return { host, log };
}

describe("a read of rows sends and reads only what it needs (F3)", () => {
  /** A classic list of 10 lines with no title rows, 2 on the screen, at its top. */
  function list() {
    let pos = 0;
    const area = "wnd[0]/usr";
    const scr = (): Screen => {
      const cs: Control[] = [ctl("wnd[0]", "GuiMainWindow", "Docs"), ctl(area, "GuiUserArea", "", { scroll: { position: pos, maximum: 8, pageSize: 2 } })];
      for (let r = 0; r < 2; r++) cs.push(ctl(`${area}/lbl[1,${r}]`, "GuiLabel", `DOC${pos + r}`));
      return { transaction: "ZDOC", program: "ZDOC", screen: "0100", language: "EN", activeWindow: "wnd[0]", windows: [{ id: "wnd[0]", title: "Docs", controls: cs }] };
    };
    return hostOf(scr, (a) => {
      const from = pos;
      if (a.do === "scroll" && typeof a.to === "number") pos = Math.max(0, Math.min(8, a.to));
      return { from, first: pos, visible: 2, total: 10 };
    });
  }

  test("a list at its top, rows 0-9: no scroll to where it is, and the page it was read at again serves after the scroll back", async () => {
    const { host, log } = list();
    const d = await sapguiSurface({}, { platform: "win32", transport: host }).open({ id: SID, surface: "sapgui", where: "test" });
    const out = await d.look({ id: "usr", rows: { from: 0, to: 9 }, compact: true });
    // Was: screen act:scroll(0) screen act:scroll(1) screen ... act:scroll(9) screen act:scroll(0) screen (8 reads, 7 scrolls).
    expect(log.join(" ")).toBe("screen act:scroll(1) screen act:scroll(3) screen act:scroll(5) screen act:scroll(7) screen act:scroll(9) screen act:scroll(0)");
    expect(out.split("\n").filter((l) => l.startsWith("  row "))).toEqual(Array.from({ length: 10 }, (_, i) => `  row ${i}: DOC${i} {1}`));
    expect(out.split("\n").at(-1)).toStartWith("  (rows 0 to 9 of 10; the list is scrolled back to its top, as it was.");
  });

  test("a list SAP does not bring back: read again, and not said to be back", async () => {
    let pos = 0;
    let stuck = false;
    const area = "wnd[0]/usr";
    const scr = (): Screen => {
      const cs: Control[] = [ctl("wnd[0]", "GuiMainWindow", "Docs"), ctl(area, "GuiUserArea", "", { scroll: { position: pos, maximum: 8, pageSize: 2 } })];
      for (let r = 0; r < 2; r++) cs.push(ctl(`${area}/lbl[1,${r}]`, "GuiLabel", `DOC${pos + r}`));
      return { transaction: "ZDOC", program: "ZDOC", screen: "0100", language: "EN", activeWindow: "wnd[0]", windows: [{ id: "wnd[0]", title: "Docs", controls: cs }] };
    };
    const { host, log } = hostOf(scr, (a) => {
      const from = pos;
      // The scroll back to the top is held where it is (a message in the status bar).
      if (a.do === "scroll" && typeof a.to === "number" && !(stuck && a.to === 0)) pos = Math.max(0, Math.min(8, a.to));
      if (pos === 8) stuck = true;
      return { from, first: pos, visible: 2, total: 10 };
    });
    const d = await sapguiSurface({}, { platform: "win32", transport: host }).open({ id: SID, surface: "sapgui", where: "test" });
    const out = await d.look({ id: "usr", rows: { from: 0, to: 9 }, compact: true });
    // The page read at the top does not serve: the list stands elsewhere, and is read there.
    expect(log.slice(log.lastIndexOf("act:scroll(0)") + 1)).toContain("screen");
    expect(out).not.toContain("scrolled back");
  });

  test("a table control at the row asked for: no scroll and no read more", async () => {
    let first = 0;
    const table = "wnd[0]/usr/tblZT";
    const scr = (): Screen => ({
      transaction: "ZT",
      program: "ZT",
      screen: "0100",
      language: "EN",
      activeWindow: "wnd[0]",
      windows: [
        {
          id: "wnd[0]",
          title: "Items",
          controls: [
            ctl("wnd[0]", "GuiMainWindow", "Items"),
            ctl(table, "GuiTableControl", "", { rowCount: 6, visibleRowCount: 2, firstRow: first, columns: ["Item"] }),
            ctl(`${table}/txtZI-POSNR[0,0]`, "GuiTextField", String((first + 1) * 10), { name: "ZI-POSNR", changeable: false }),
            ctl(`${table}/txtZI-POSNR[0,1]`, "GuiTextField", String((first + 2) * 10), { name: "ZI-POSNR", changeable: false }),
          ],
        },
      ],
    });
    const { host, log } = hostOf(scr, (a) => {
      const from = first;
      if (a.do === "scroll") first = Math.max(0, Math.min(4, Number(a.to)));
      return { from, first, visible: 2, total: 6 };
    });
    const d = await sapguiSurface({}, { platform: "win32", transport: host }).open({ id: SID, surface: "sapgui", where: "test" });
    const out = await d.look({ id: "tblZT", rows: { from: 0, to: 1 }, compact: true });
    // Was: screen act:scroll(0) screen.
    expect(log.join(" ")).toBe("screen");
    expect(out.split("\n").filter((l) => l.startsWith("  row "))).toEqual(["  row 0: Item=10", "  row 1: Item=20"]);
    // Further down: scrolled there and read, then back with nothing read.
    log.length = 0;
    const more = await d.look({ id: "tblZT", rows: { from: 2, to: 3 }, compact: true });
    expect(log.join(" ")).toBe("screen act:scroll(2) screen act:scroll(0)");
    expect(more.split("\n").filter((l) => l.startsWith("  row "))).toEqual(["  row 2: Item=30", "  row 3: Item=40"]);
  });
});
