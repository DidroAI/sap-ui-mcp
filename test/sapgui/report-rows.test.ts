/**
 * A report's list, whole, in the answer of the F8 that ran it, on SAP GUI scripting end to end: the server over the
 * real driver and a fake host. What is sent to SAP GUI and in which order: the agent's F8, then the scrolls of the
 * read (as sap_look sends them), ending with the list back at its top. Synthetic screens: no SAP data.
 */
import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { policyFromEnv } from "../../src/core/guard.js";
import type { Control, Screen, Transport } from "../../src/sapgui/facts.js";
import { HostError } from "../../src/sapgui/host.js";
import { sapguiSurface } from "../../src/sapgui/index.js";
import { createServer } from "../../src/server.js";

const ctl = (id: string, type: string, text = "", extra: Partial<Control> = {}): Control => ({ id, type, name: id.slice(id.lastIndexOf("/") + 1), text, tip: "", ...extra });
const AREA = "wnd[0]/usr";
/** Rows of the list on the screen at once, and the screen rows its heading takes. */
const PAGE = 6;
const TITLES = 2;

/** A report: its selection screen, and after F8 its list of `lines` lines, PAGE on the screen. */
function world(lines: number) {
  const s = { on: "selection" as "selection" | "list", pos: 0 };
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
      ctl(AREA, "GuiUserArea", "", { scroll: { position: s.pos, maximum: Math.max(0, lines - PAGE), pageSize: PAGE } }),
      ctl(`${AREA}/lbl[1,0]`, "GuiLabel", "Material"),
      ctl(`${AREA}/lbl[12,0]`, "GuiLabel", "Qty"),
    ];
    for (let r = 0; r < PAGE && s.pos + r < lines; r++) {
      const n = s.pos + r;
      cs.push(ctl(`${AREA}/lbl[1,${TITLES + r}]`, "GuiLabel", `M-${String(n).padStart(3, "0")}`), ctl(`${AREA}/lbl[12,${TITLES + r}]`, "GuiLabel", String((n + 1) * 10)));
    }
    cs.push(ctl("wnd[0]/sbar", "GuiStatusbar", `${lines} items displayed`, { messageType: "S" }));
    return { transaction: "ZSTK", program: "SAPMSSY0", screen: "0120", system: "XYZ", client: "100", language: "EN", activeWindow: "wnd[0]", windows: [{ id: "wnd[0]", title: "Stock list", controls: cs }] };
  };
  const scr = () => (s.on === "selection" ? selection() : list());
  const host: Transport = {
    async request<T>(op: string, params: Record<string, unknown> = {}): Promise<T> {
      if (op === "act") {
        const a = params.action as Record<string, unknown>;
        log.push(`act:${String(a.do)}${a.to !== undefined ? `(${String(a.to)})` : ""}`);
        if (a.do === "key") s.on = "list";
        if (a.do === "scroll" && typeof a.to === "number") {
          const from = s.pos;
          s.pos = Math.max(0, Math.min(Math.max(0, lines - PAGE), a.to));
          return { done: true, from, first: s.pos, visible: PAGE, total: lines } as T;
        }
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
  return { s, log, surface: sapguiSurface({ SAP_WRITE: "off" }, { platform: "win32", transport: host, watchTransport: host }) };
}

async function serverOn(w: ReturnType<typeof world>) {
  const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [w.surface], code: false });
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
    // A row past the screen is acted on as the note says: the next call is judged on the screen as it is, at its top.
    const again = await call("sap_look", {});
    expect(items(again.text).length).toBe(6);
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
