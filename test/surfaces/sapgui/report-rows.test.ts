/**
 * A report's list, whole, in the answer of the F8 that ran it, on SAP GUI scripting end to end: the server over the
 * real driver and a fake host. What is sent to SAP GUI and in which order: the agent's F8, then the scrolls of the
 * read (as sap_look sends them), ending with the list back at its top. Synthetic screens: no SAP data.
 */
import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { policyFromEnv } from "../../../src/guard/guard.js";
import type { Control, Screen, Transport } from "../../../src/surfaces/sapgui/facts.js";
import { HostError } from "../../../src/surfaces/sapgui/host.js";
import { sapguiSurface } from "../../../src/surfaces/sapgui/index.js";
import { createServer } from "../../../src/mcp/server.js";

const ctl = (id: string, type: string, text = "", extra: Partial<Control> = {}): Control => ({ id, type, name: id.slice(id.lastIndexOf("/") + 1), text, tip: "", ...extra });
const AREA = "wnd[0]/usr";
/** Rows of the list on the screen at once, and the screen rows its heading takes. */
const PAGE = 6;
const TITLES = 2;

/**
 * A report: its selection screen, and after F8 its list of `lines` lines, PAGE on the screen. A double-click on a
 * line opens its document; Delete acts on the line the cursor is on. `failAtScroll`: SAP GUI moves the list at that
 * scroll and the host's answer does not come (a timeout, a host another session's step killed). `status`: the list's
 * message in place of "N items displayed".
 */
function world(lines: number, o: { failAtScroll?: number; write?: string; status?: string } = {}) {
  const s = { on: "selection" as "selection" | "list" | "document", pos: 0, scrolls: 0, cursor: "", opened: "", deleted: [] as string[] };
  const log: string[] = [];
  const selection = (): Screen => ({
    transaction: "ZSTK",
    program: "ZSTOCK",
    screen: "1000",
    system: "XYZ",
    client: "100",
    language: "EN",
    activeWindow: "wnd[0]",
    windows: [
      {
        id: "wnd[0]",
        title: "Stock list: selection",
        controls: [
          ctl("wnd[0]", "GuiMainWindow", "Stock list: selection"),
          ctl("wnd[0]/tbar[0]/okcd", "GuiOkCodeField", "", { changeable: true }),
          ctl("wnd[0]/tbar[1]/btn[8]", "GuiButton", "", { tip: "Execute   (F8)" }),
          ctl(AREA, "GuiUserArea"),
          ctl(`${AREA}/ctxtZPLANT`, "GuiCTextField", "", { label: "Plant", changeable: true }),
          ctl("wnd[0]/sbar", "GuiStatusbar", "", { messageType: "" }),
        ],
      },
    ],
  });
  const list = (): Screen => {
    const cs: Control[] = [
      ctl("wnd[0]", "GuiMainWindow", "Stock list"),
      ctl("wnd[0]/tbar[0]/okcd", "GuiOkCodeField", "", { changeable: true }),
      ctl("wnd[0]/tbar[0]/btn[3]", "GuiButton", "", { tip: "Back   (F3)" }),
      ctl("wnd[0]/tbar[1]/btn[14]", "GuiButton", "", { tip: "Delete   (Shift+F2)" }),
      ctl(AREA, "GuiUserArea", "", { scroll: { position: s.pos, maximum: Math.max(0, lines - PAGE), pageSize: PAGE } }),
      ctl(`${AREA}/lbl[1,0]`, "GuiLabel", "Material"),
      ctl(`${AREA}/lbl[12,0]`, "GuiLabel", "Qty"),
    ];
    for (let r = 0; r < PAGE && s.pos + r < lines; r++) {
      const n = s.pos + r;
      cs.push(ctl(`${AREA}/lbl[1,${TITLES + r}]`, "GuiLabel", `M-${String(n).padStart(3, "0")}`), ctl(`${AREA}/lbl[12,${TITLES + r}]`, "GuiLabel", String((n + 1) * 10)));
    }
    cs.push(ctl("wnd[0]/sbar", "GuiStatusbar", s.deleted.length ? `${s.deleted.at(-1)} deleted` : (o.status ?? `${lines} items displayed`), { messageType: "S" }));
    return { transaction: "ZSTK", program: "SAPMSSY0", screen: "0120", system: "XYZ", client: "100", language: "EN", activeWindow: "wnd[0]", windows: [{ id: "wnd[0]", title: "Stock list", controls: cs }] };
  };
  const document = (): Screen => ({
    transaction: "ZSTK",
    program: "ZSTOCK",
    screen: "0200",
    system: "XYZ",
    client: "100",
    language: "EN",
    activeWindow: "wnd[0]",
    windows: [
      {
        id: "wnd[0]",
        title: `Material ${s.opened}`,
        controls: [ctl("wnd[0]", "GuiMainWindow", `Material ${s.opened}`), ctl("wnd[0]/tbar[0]/okcd", "GuiOkCodeField", "", { changeable: true }), ctl(AREA, "GuiUserArea"), ctl(`${AREA}/txtZMAT`, "GuiTextField", s.opened, { label: "Material" }), ctl("wnd[0]/sbar", "GuiStatusbar", "", { messageType: "" })],
      },
    ],
  });
  const scr = () => (s.on === "selection" ? selection() : s.on === "list" ? list() : document());
  /** The line a cell of the list is on, by the cell's row on the screen. */
  const lineAt = (id: unknown) => {
    const m = /lbl\[1,(\d+)\]$/.exec(String(id));
    return m ? `M-${String(s.pos + Number(m[1]) - TITLES).padStart(3, "0")}` : undefined;
  };
  const host: Transport = {
    async request<T>(op: string, params: Record<string, unknown> = {}): Promise<T> {
      if (op === "act") {
        const a = params.action as Record<string, unknown>;
        log.push(`act:${String(a.do)}${a.to !== undefined ? `(${String(a.to)})` : ""}`);
        if (a.do === "key") s.on = "list";
        if (a.do === "scroll" && typeof a.to === "number") {
          s.scrolls++;
          const from = s.pos;
          s.pos = Math.max(0, Math.min(Math.max(0, lines - PAGE), a.to));
          if (s.scrolls === o.failAtScroll) throw new HostError("TIMEOUT: SAP GUI did not answer in 30 s");
          return { done: true, from, first: s.pos, visible: PAGE, total: lines } as T;
        }
        const line = s.on === "list" ? lineAt(a.id) : undefined;
        if (line) s.cursor = line;
        if (line && a.do === "dblclick") {
          s.opened = line;
          s.on = "document";
        }
        if (a.do === "press" && /btn\[14\]$/.test(String(a.id))) s.deleted.push(s.cursor);
        return { done: true } as T;
      }
      if (op === "screen") return scr() as T;
      if (op === "info") {
        const now = scr();
        return { id: "/app/con[0]/ses[0]", busy: false, system: "XYZ", client: "100", transaction: "ZSTK", program: now.program, screen: now.screen, sessionNumber: 1, activeWindow: "wnd[0]", windows: [{ id: "wnd[0]", title: now.windows[0]?.title ?? "" }] } as T;
      }
      if (op === "sessions") return { active: "/app/con[0]/ses[0]", connections: [{ id: "/app/con[0]", description: "DEM", disabledByServer: false, sessions: [{ id: "/app/con[0]/ses[0]", busy: false, system: "XYZ", client: "100", transaction: "ZSTK", sessionNumber: 1 }] }] } as T;
      if (op === "describe") return { found: false } as T;
      throw new HostError(`UNKNOWN_OP: ${op}`);
    },
    close() {},
  };
  return { s, log, write: o.write ?? "off", surface: sapguiSurface({ SAP_WRITE: o.write ?? "off" }, { platform: "win32", transport: host, watchTransport: host }) };
}

async function serverOn(w: ReturnType<typeof world>) {
  const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: w.write }), surfaces: [w.surface], code: false });
  const client = new Client({ name: "t", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
    return { error: !!r.isError, text: r.content.map((c) => c.text).join("\n") };
  };
  return { call, close: () => client.close() };
}

const items = (text: string) => text.split("\n").filter((l) => /^ {2}row \d+: M-\d+ /.test(l));

describe("SAP GUI scripting: F8 on a selection screen answers the report's list whole", () => {
  test("[set, F8] on a list of 20 lines, 6 on the screen: every line once, read by scrolling after the F8, the list back at its top", async () => {
    const w = world(20);
    const { call, close } = await serverOn(w);
    await call("sap_look", {});
    w.log.length = 0;
    const r = await call("sap_act", { actions: [{ do: "set", id: "ctxtZPLANT", value: "1000" }, { do: "key", key: "F8" }] });
    expect(r.error).toBe(false);
    expect(r.text.split("\n")[0]).toBe("Ran 2 actions.");
    expect(items(r.text).map((l) => /M-(\d+)/.exec(l)?.[1])).toEqual(Array.from({ length: 20 }, (_, i) => String(i).padStart(3, "0")));
    // Rows keep the numbers the screen gives them with the list at its top: the first line is row 2 (two title rows).
    expect(items(r.text)[0]).toStartWith("  row 2: M-000 ");
    expect(items(r.text).at(-1)).toStartWith("  row 21: M-019 ");
    const head = r.text.split("\n").find((l) => l.startsWith("usr  list  ")) ?? "";
    expect(head).toContain("(visible 6)");
    expect(head).not.toContain("sap_look");
    expect(r.text).toContain("the list is scrolled back to its top, as it was.");
    expect(r.text).toContain("sbar  status  S: 20 items displayed");
    // What went to SAP GUI: the set, the F8, then only scrolls, the last one back to the top.
    const sent = w.log.filter((o) => o.startsWith("act:"));
    expect(sent.slice(0, 2)).toEqual(["act:set", "act:key"]);
    expect(sent.slice(2).every((o) => o.startsWith("act:scroll("))).toBe(true);
    expect(sent.at(-1)).toBe("act:scroll(0)");
    expect(w.s.pos).toBe(0);
    // The next call is judged on the screen as it is, at its top.
    const again = await call("sap_look", {});
    expect(items(again.text).length).toBe(6);
    await close();
  });

  test("SAP-256: a list whose message says SAP saved (a report that posts) is not read: its scrolls could hide that message", async () => {
    for (const batch of [false, true]) {
      const w = world(20, { status: "Material document 4900000123 posted" });
      const { call, close } = await serverOn(w);
      await call("sap_look", {});
      w.log.length = 0;
      const r = await call("sap_act", batch ? { actions: [{ do: "set", id: "ctxtZPLANT", value: "1000" }, { do: "key", key: "F8" }] } : { do: "key", key: "F8" });
      expect(r.error).toBe(false);
      expect(w.log.filter((o) => o.startsWith("act:"))).toEqual(batch ? ["act:set", "act:key"] : ["act:key"]);
      expect(items(r.text)).toHaveLength(6);
      expect(r.text).toContain("sbar  status  S: Material document 4900000123 posted");
      await close();
    }
  });

  test('the answer says that "row" in an action takes every row of it (SAP-253): one below the page is scrolled to', async () => {
    const w = world(20);
    const { call, close } = await serverOn(w);
    await call("sap_look", {});
    const r = await call("sap_act", { do: "key", key: "F8" });
    const head = r.text.split("\n").find((l) => l.startsWith("usr  list  ")) ?? "";
    // The hint of the screen's view, with the action on a row: "row" for every row, a cell id for those on the screen.
    expect(head).toStartWith("usr  list  20 lines below 2 title rows: rows 0 to 21 (visible 6)  (rows numbered as the screen shows them with the list at its top: ");
    expect(head).toContain('"rows" and "row" in actions take these numbers, cell ids those of the rows on the screen (the note after the rows says which), e.g. {"do":"dblclick","id":"usr","row":N}');
    expect(r.text).toContain(
      'the view and "row" in actions take these numbers (an action on a row off the screen scrolls to it); cell ids (lbl[col,row], col in braces) those of the rows on the screen, 0 to 7.',
    );
    // A row on the screen is acted on by its number in the answer.
    expect(items(r.text)[5]).toStartWith("  row 7: M-005 ");
    const near = await call("sap_act", { do: "dblclick", id: "usr", row: 7 });
    expect(near.error).toBe(false);
    expect(w.s.opened).toBe("M-005");
    // A row further down, by the number the answer gave it: scrolled to, and that line opened.
    w.s.on = "list";
    expect(items(r.text)[13]).toStartWith("  row 15: M-013 ");
    const far = await call("sap_act", { do: "dblclick", id: "usr", row: 15 });
    expect(far.error).toBe(false);
    expect(far.text).toContain('(row 15 of the list: "M-013", scrolled to it)');
    expect(w.s.opened).toBe("M-013");
    // Back on the list (scrolled there now): its view gives the same line the same number, and so does a scroll.
    w.s.on = "list";
    const view = await call("sap_look", {});
    expect(view.text).toContain("  row 15: M-013 | 140");
    const moved = await call("sap_act", { do: "scroll", id: "usr", to: 16 });
    expect(moved.error).toBe(false);
    expect(moved.text).toContain("  row 16: M-014 | 150");
    const again = await call("sap_act", { do: "dblclick", id: "usr", row: 16 });
    expect(again.text).toContain('(row 16 of the list: "M-014")');
    expect(w.s.opened).toBe("M-014");
    await close();
  });

  test("the read's third scroll gets no answer after SAP GUI moved the list: the answer is the list where it stands, and \"row\" in the next action is the line it names", async () => {
    const w = world(40, { failAtScroll: 3 });
    const { call, close } = await serverOn(w);
    await call("sap_look", {});
    w.log.length = 0;
    const r = await call("sap_act", { do: "key", key: "F8" });
    // The F8 ran. What went to SAP GUI: it, and the read's scrolls up to the one that got no answer; nothing after it.
    expect(r.error).toBe(false);
    expect(r.text.split("\n")[0]).toBe("key 8");
    expect(w.log.filter((o) => o.startsWith("act:"))).toEqual(["act:key", "act:scroll(1)", "act:scroll(7)", "act:scroll(13)"]);
    expect(w.s.pos).toBe(13);
    expect(r.text).toContain("(The server's read of all rows of the list usr did not finish: ");
    expect(r.text).toContain("The screen below was read after it and is as it is now: act on the rows it shows.)");
    // The screen as it is: the list 13 lines down, its rows under the numbers they have with the list at its top (SAP-253).
    expect(r.text).not.toContain("M-002");
    const head = r.text.split("\n").find((l) => l.startsWith("usr  list  ")) ?? "";
    expect(head).toContain("(visible 6, first 13; all rows in one read: sap_look {");
    expect(head).toContain("row N is usr/lbl[col,N-13] now");
    expect(items(r.text).map((l) => l.trim())).toEqual(["row 15: M-013 | 140", "row 16: M-014 | 150", "row 17: M-015 | 160", "row 18: M-016 | 170", "row 19: M-017 | 180", "row 20: M-018 | 190"]);
    // The line the answer names row 17 is the line a double-click on row 17 opens (its title rows measured first).
    const open = await call("sap_act", { do: "dblclick", id: "usr", row: 17 });
    expect(open.error).toBe(false);
    expect(w.s.opened).toBe("M-015");
    await close();
  });

  for (const write of ["on", "off"])
    test(`SAP_WRITE=${write}: after that read, [select row 17, Delete] acts on the line the answer named row 17`, async () => {
      const w = world(40, { failAtScroll: 3, write });
      const { call, close } = await serverOn(w);
      await call("sap_look", {});
      const r = await call("sap_act", { do: "key", key: "F8" });
      const named = /^ {2}row 17: (M-\d+) /m.exec(r.text)?.[1];
      expect(named).toBe("M-015");
      const b = await call("sap_act", { actions: [{ do: "select", id: "usr", row: 17 }, { do: "press", id: "btn[14]" }] });
      // The cursor is on the line the answer named, with writes on or off.
      expect(w.s.cursor).toBe("M-015");
      if (write === "on") {
        expect(b.text.split("\n")[0]).toBe("Ran 2 actions.");
        expect(w.s.deleted).toEqual(["M-015"]);
      } else {
        // The guard: Delete is refused and left to the user, on the line the agent was shown.
        expect(b.text.split("\n")[0]).toStartWith("Ran 1 of 2 actions. Stopped: action 2 ");
        expect(b.text.split("\n")[0]).toContain("was refused: this action may write to SAP");
        expect(w.s.deleted).toEqual([]);
      }
      await close();
    });

  test("a list of 61 lines is not read: the rows on the screen and the call that reads them all", async () => {
    const w = world(61);
    const { call, close } = await serverOn(w);
    await call("sap_look", {});
    w.log.length = 0;
    const r = await call("sap_act", { do: "key", key: "F8" });
    expect(r.error).toBe(false);
    expect(items(r.text).length).toBe(6);
    expect(r.text).toContain("61 lines below its title rows (visible 6; all rows in one read: sap_look {");
    expect(w.log.filter((o) => o.startsWith("act:"))).toEqual(["act:key"]);
    await close();
  });
});
