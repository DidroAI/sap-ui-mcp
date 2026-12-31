/**
 * SAP-24 through the MCP server: sap_look id "help:<id>" (a field's F1 help) and "help" (the transaction's
 * documentation). Every step is an action judged by the guard: the real SAP GUI driver and guard over a made-up host,
 * writes off; a fake surface for the two ways of the guard (a step it refuses with writes off runs with writes on), the
 * transaction lists, masking, the cache and the surfaces it does not run on. Synthetic screens, no SAP data.
 */
import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { policyFromEnv } from "../../src/guard/guard.js";
import { useMasker } from "../../src/mask/mask.js";
import type { Action, Assessment, SessionInfo, Surface } from "../../src/core/types.js";
import type { Control, Screen, SessionFacts, Transport } from "../../src/surfaces/sapgui/facts.js";
import { HostError } from "../../src/surfaces/sapgui/host.js";
import { sapguiSurface } from "../../src/surfaces/sapgui/index.js";
import { createServer } from "../../src/mcp/server.js";
import { FakeSurface } from "../helpers/fakes.js";

const FIELD = "wnd[0]/usr/ctxtVBAK-AUART";
const button = (id: string, tip: string, text = ""): Control => ({ id, type: "GuiButton", name: id.slice(id.lastIndexOf("/") + 1), text, tip, changeable: true });

/**
 * A SAP GUI session on a made-up order screen. F1 on the order type opens the Performance Assistant (its text an HTML
 * viewer, F12 off, Continue and Technical Information in its toolbar); Technical Information opens its window (Cancel
 * closes it). Every action the host gets is kept. `amodal`: the Performance Assistant is an amodal window and the main
 * window stays the active one, which gets every key (F12 there leaves the screen).
 */
function sapgui({ amodal = false, assistant = false } = {}) {
  let open: "none" | "help" | "tech" = "none";
  // `assistant`: SAP's default F1 setting. F1 opens the Performance Assistant as a window of SAP GUI's own, outside the
  // session (live, M5 checks 2026-12-25): the session keeps wnd[0] alone, and the host lists it by its handle.
  const outside: { handle: string; title: string }[] = [];
  const asked: { op: string; params: Record<string, unknown> }[] = [];
  let left = false;
  let focus: string | undefined;
  const acts: Record<string, unknown>[] = [];
  const screen = (): Screen => {
    const s: Screen = {
      transaction: "VA01",
      program: "SAPMV45A",
      screen: "0101",
      system: "ABA",
      client: "800",
      user: "TESTER",
      language: "EN",
      activeWindow: open === "none" || (amodal && open === "help") ? "wnd[0]" : open === "help" ? "wnd[1]" : "wnd[2]",
      ...(focus ? { focus } : {}),
      windows: [
        {
          id: "wnd[0]",
          title: left ? "SAP Easy Access" : "Create Sales Order: Initial Screen",
          controls: [
            { id: "wnd[0]", type: "GuiMainWindow", name: "wnd[0]", text: left ? "SAP Easy Access" : "Create Sales Order: Initial Screen" },
            { id: "wnd[0]/tbar[0]/okcd", type: "GuiOkCodeField", name: "okcd", text: "", changeable: true },
            button("wnd[0]/tbar[0]/btn[11]", "Save   (Ctrl+S)"),
            button("wnd[0]/tbar[0]/btn[12]", "Cancel   (F12)"),
            { id: "wnd[0]/usr", type: "GuiUserArea", name: "usr" },
            { id: FIELD, type: "GuiCTextField", name: "VBAK-AUART", text: "", label: "Order Type", changeable: true },
          ],
        },
      ],
    };
    if (open !== "none")
      s.windows.push({
        id: "wnd[1]",
        title: "Performance Assistant",
        controls: [
          { id: "wnd[1]", type: amodal ? "GuiMainWindow" : "GuiModalWindow", name: "wnd[1]", text: "Performance Assistant" },
          button("wnd[1]/tbar[0]/btn[0]", "Continue   (Enter)"),
          button("wnd[1]/tbar[0]/btn[9]", "Technical Information   (F9)"),
          { id: "wnd[1]/usr", type: "GuiUserArea", name: "usr" },
          { id: "wnd[1]/usr/cntlCONTAINER/shellcont/shell", type: "GuiShell", sub: "HTMLViewer", name: "shell" },
        ],
      });
    if (open === "tech") {
      const ro = (name: string, label: string, text: string): Control => ({ id: `wnd[2]/usr/txt${name}`, type: "GuiTextField", name, text, label, changeable: false });
      s.windows.push({
        id: "wnd[2]",
        title: "Technical Information",
        controls: [
          { id: "wnd[2]", type: "GuiModalWindow", name: "wnd[2]", text: "Technical Information" },
          button("wnd[2]/tbar[0]/btn[0]", "Continue   (Enter)"),
          button("wnd[2]/tbar[0]/btn[12]", "Cancel   (F12)"),
          { id: "wnd[2]/usr", type: "GuiUserArea", name: "usr" },
          ro("TCURSOR-TABNAME", "Table Name", "VBAK"),
          ro("TCURSOR-FIELDNAME", "Field Name", "AUART"),
          ro("TCURSOR-ROLLNAME", "Data Element", "AUART"),
        ],
      });
    }
    return s;
  };
  const host: Transport = {
    async request<T>(op: string, params: Record<string, unknown> = {}): Promise<T> {
      const now = screen();
      if (op === "screen") return now as T;
      if (op === "describe") return { found: false } as T;
      if (op === "outside" || op === "closeOutside") asked.push({ op, params });
      if (op === "outside") return { windows: outside.map((w) => ({ ...w })) } as T;
      if (op === "closeOutside") {
        const i = outside.findIndex((w) => w.handle === params.handle);
        if (i >= 0) outside.splice(i, 1);
        return { closed: i >= 0 } as T;
      }
      if (op === "info") {
        const facts: SessionFacts = { id: "/app/con[0]/ses[0]", busy: false, system: "ABA", client: "800", user: "TESTER", transaction: "VA01", program: now.program, screen: now.screen, sessionNumber: 1, language: "EN", activeWindow: now.activeWindow ?? "wnd[0]", windows: now.windows.map((w) => ({ id: w.id, title: w.title })) };
        return facts as T;
      }
      if (op === "act") {
        const a = params.action as Record<string, unknown>;
        acts.push(a);
        if (a.do === "focus") focus = String(a.id);
        else if (a.do === "key" && a.key === 1 && assistant && focus === FIELD) outside.push({ handle: "185205382", title: "Performance Assistant" });
        else if (a.do === "key" && a.key === 1 && open === "none" && focus === FIELD) open = "help";
        else if (a.do === "key" && a.key === 12 && now.activeWindow === "wnd[0]") left = true;
        else if (a.do === "key" && a.key === 12) throw new HostError("The virtual key is not enabled.");
        else if (a.do === "press" && a.id === "wnd[1]/tbar[0]/btn[9]" && open === "help") open = "tech";
        else if (a.do === "press" && a.id === "wnd[2]/tbar[0]/btn[12]" && open === "tech") open = "help";
        else if (a.do === "press" && a.id === "wnd[1]/tbar[0]/btn[0]" && open === "help") open = "none";
        else throw new HostError(`unexpected action ${JSON.stringify(a)}`);
        return { done: true } as T;
      }
      throw new HostError(`UNKNOWN_OP: ${op}`);
    },
    close() {},
  };
  const sap = sapguiSurface({}, { platform: "win32", transport: host });
  const info: SessionInfo = { id: "sapgui:/app/con[0]/ses[0]", surface: "sapgui", where: "SAP GUI connection 0", system: "ABA", client: "800", user: "TESTER", transaction: "VA01" };
  const surface: Surface = { name: "sapgui", discover: async () => [info], open: (s) => sap.open(s), doctor: async () => [] };
  return { surface, acts, open: () => open, outside, asked };
}

async function serve(surfaces: Surface[], env: Record<string, string> = {}, busyWaitMs?: number) {
  const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off", ...env }), surfaces, pollMs: 5, mask: useMasker({ SAP_MASK_FIELDS: env.SAP_MASK_FIELDS }), ...(busyWaitMs !== undefined ? { busyWaitMs } : {}) });
  const client = new Client({ name: "test", version: "0" }, { capabilities: {} });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { type: string; text?: string }[] };
    return { error: r.isError === true, text: r.content.map((c) => c.text ?? `<${c.type}>`).join("\n") };
  };
}

describe("help through the server: SAP GUI, writes off", () => {
  test("a field's F1 help: the cursor on it, F1, its technical information, both windows closed, judged and run with writes off", async () => {
    const s = sapgui();
    const call = await serve([s.surface]);
    const r = await call("sap_look", { id: "help:ctxtVBAK-AUART" });
    expect(r.error).toBe(false);
    expect(r.text).toEndWith(
      [
        `F1 help of ${FIELD} "Order Type" (SAP's help window, closed again):`,
        "(Its text is HTML, which SAP GUI scripting cannot read.)",
        "Technical information: Table Name: VBAK; Field Name: AUART; Data Element: AUART",
      ].join("\n"),
    );
    // Only what the help needs went to SAP GUI: F12 was tried on the help window (SAP GUI has it off there), then Continue.
    expect(s.acts).toEqual([
      { do: "focus", id: FIELD },
      { do: "key", key: 1 },
      { do: "press", id: "wnd[1]/tbar[0]/btn[9]" },
      { do: "press", id: "wnd[2]/tbar[0]/btn[12]" },
      { do: "key", key: 12 },
      { do: "press", id: "wnd[1]/tbar[0]/btn[0]" },
    ]);
    expect(s.open()).toBe("none");
  });

  test("an amodal help window, the main window active: never F12 (it would leave the main screen), Continue by id", async () => {
    const s = sapgui({ amodal: true });
    const call = await serve([s.surface]);
    const r = await call("sap_look", { id: "help:ctxtVBAK-AUART" });
    expect(r.error).toBe(false);
    expect(r.text).toContain("Technical information: Table Name: VBAK; Field Name: AUART; Data Element: AUART");
    expect(s.acts).toEqual([
      { do: "focus", id: FIELD },
      { do: "key", key: 1 },
      { do: "press", id: "wnd[1]/tbar[0]/btn[9]" },
      { do: "press", id: "wnd[2]/tbar[0]/btn[12]" },
      { do: "press", id: "wnd[1]/tbar[0]/btn[0]" },
    ]);
    expect(s.open()).toBe("none");
  });

  test("asked again on the same screen of the same system: the kept answer, nothing sent", async () => {
    const s = sapgui();
    const call = await serve([s.surface]);
    const first = await call("sap_look", { id: "help:ctxtVBAK-AUART" });
    const sent = s.acts.length;
    const again = await call("sap_look", { id: "help:wnd[0]/usr/ctxtVBAK-AUART" });
    expect(s.acts.length).toBe(sent);
    expect(again.text).toBe(`${first.text}\n(kept from an earlier ask on this system: nothing sent)`);
  });

  test("a normal look says nothing of help: help is on request only", async () => {
    const s = sapgui();
    const call = await serve([s.surface]);
    const r = await call("sap_look");
    expect(r.text).not.toContain("help");
    expect(s.acts).toEqual([]);
  });

  test("in a transaction the lists do not allow, nothing is sent", async () => {
    const s = sapgui();
    const call = await serve([s.surface], { SAP_BLOCK_TCODES: "VA01" });
    const r = await call("sap_look", { id: "help:ctxtVBAK-AUART" });
    expect(r.text).toContain("No F1 help of");
    expect(r.text).toContain("VA01");
    expect(s.acts).toEqual([]);
  });

  test("a report's documentation on a screen without one: said, nothing sent", async () => {
    const s = sapgui();
    const call = await serve([s.surface]);
    const r = await call("sap_look", { id: "help" });
    expect(r.text).toContain('VA01 has no documentation button on this screen (SAP offers one on a report\'s selection screen). A field\'s F1 help: id "help:<field id>".');
    expect(s.acts).toEqual([]);
  });
});

// ---- the two ways of the guard, masking, surfaces ------------------------------------------------------------------

const MAIN = [
  "TRANSACTION VA01  PROGRAM SAPMV45A  SCREEN 101  SYSTEM ABA (800)",
  'WINDOW wnd[0]  "Create Sales Order: Initial Screen"',
  "wnd[0]/tbar[0]/okcd  command-field",
  "wnd[0]/tbar[0]/btn[11]  button  Save (Ctrl+S)",
  'wnd[0]/usr/ctxtVBAK-AUART  field  Order Type = ""  (edit)',
].join("\n");
const HELP = [
  MAIN,
  'WINDOW wnd[1]  "Performance Assistant"',
  "wnd[1]/usr/cntlHELP/shellcont/shell  html-viewer",
  "  Sales Document Type",
  "  A classification that distinguishes between different types of sales document.",
  "wnd[1]/usr/cntlHELP/shellcont/shell/html[1]  link  Technical Information",
  "wnd[0]/dialogshell/shell/shellcont[0]/shell/btnCLOSE  button  Close",
].join("\n");
const TECH = [HELP, 'WINDOW wnd[2]  "Technical Information"', 'wnd[2]/usr/txtTABNAME  field  Table Name = "VBAK"  (read-only)', 'wnd[2]/usr/txtROLLNAME  field  Data Element = "AUART"  (read-only)', "wnd[2]/tbar[0]/btn[12]  button  Cancel (Escape)"].join("\n");

/** A Web GUI tab in views: F1 opens the help, its link the technical information, Cancel and Close close them. `rate` stands for the guard's surface rating. */
function webgui(rate: (a: Action) => Assessment = (a) => ({ risk: a.do === "focus" ? "read" : "navigate", reason: a.do })) {
  const surface = new FakeSurface("webgui");
  surface.add(
    { id: "chrome:1", system: "ABA", client: "800", user: "TESTER", transaction: "VA01" },
    {
      view: MAIN,
      fullView: MAIN,
      assess: rate,
      onAct: (a, s) => {
        const next = a.do === "key" && a.key === "F1" ? HELP : String(a.id).endsWith("html[1]") ? TECH : a.id === "wnd[2]/tbar[0]/btn[12]" ? HELP : String(a.id).endsWith("btnCLOSE") ? MAIN : (s.fullView ?? MAIN);
        s.fullView = next;
        s.view = next;
      },
    },
  );
  return surface;
}

describe("help through the server: the guard decides every step", () => {
  // The fake rates F1 a write: the help stops before it, writes off (the guard refuses it) and on (help is a read).
  const f1Writes = (a: Action): Assessment => (a.do === "key" && a.key === "F1" ? { risk: "commit", reason: "key F1 (made up: rated a write)" } : { risk: "navigate", reason: a.do });

  test("writes off: a step the guard rates a write is refused, and nothing after it is sent", async () => {
    const surface = webgui(f1Writes);
    const call = await serve([surface]);
    const r = await call("sap_look", { id: "help:ctxtVBAK-AUART" });
    expect(r.text).toContain("No F1 help of wnd[0]/usr/ctxtVBAK-AUART \"Order Type\": Refused:");
    expect(r.text).toContain("this action may write to SAP");
    expect(surface.acts()).toEqual([{ do: "focus", id: "ctxtVBAK-AUART" }]);
  });

  test("writes on: the step rated a write is still not sent, as sap_look is a read", async () => {
    const surface = webgui(f1Writes);
    const call = await serve([surface], { SAP_WRITE: "on" });
    const r = await call("sap_look", { id: "help:ctxtVBAK-AUART" });
    expect(r.text).toBe('No F1 help of wnd[0]/usr/ctxtVBAK-AUART "Order Type": Refused: help sends no step that may write (key F1 (made up: rated a write))');
    expect(surface.acts()).toEqual([{ do: "focus", id: "ctxtVBAK-AUART" }]);
  });

  test("the transaction lists, both ways: in an allowed transaction the help runs, outside the list nothing is sent", async () => {
    const allowed = webgui();
    const r = await (await serve([allowed], { SAP_ALLOW_TCODES: "VA01" }))("sap_look", { id: "help:ctxtVBAK-AUART" });
    expect(r.text).toContain("Technical information: Table Name: VBAK; Data Element: AUART");
    expect(allowed.acts().map((a) => a.key ?? a.id)).toContain("F1");
    const other = webgui();
    const no = await (await serve([other], { SAP_ALLOW_TCODES: "VA03" }))("sap_look", { id: "help:ctxtVBAK-AUART" });
    expect(no.text).toContain("Refused: this session is in a transaction the agent may not work in");
    expect(other.acts()).toEqual([]);
  });

  test("SAP still working when the wait for F1 is over: an error that says a window may still open, with the screen", async () => {
    const surface = webgui();
    const s = surface.sessions[0]!;
    const busy = `${MAIN}\nNOTE SAP is still working on a step (made up): this screen is from before that step and will change.`;
    s.onAct = (a) => {
      if (a.do === "key") s.view = s.fullView = busy;
    };
    const r = await (await serve([surface], {}, 1000))("sap_look", { id: "help:ctxtVBAK-AUART" });
    expect(r.error).toBe(true);
    expect(r.text).toStartWith('F1 on wnd[0]/usr/ctxtVBAK-AUART "Order Type" did not finish: SAP was still working on it after 1 s. A window may still open: look at the screen before anything else.');
  });

  test("kept answers: a field's help comes back without a step; a grid's is asked again, as it is the cell's", async () => {
    const surface = webgui();
    const s = surface.sessions[0]!;
    const grid = `${MAIN}\nwnd[0]/usr/cntlGRID/shellcont/shell  grid  2 rows; columns: VBELN=Sales Document`;
    s.view = s.fullView = grid;
    const helpOn = HELP.replace(MAIN, grid);
    s.onAct = (a) => {
      const next = a.do === "key" && a.key === "F1" ? helpOn : String(a.id).endsWith("html[1]") ? TECH.replace(MAIN, grid) : a.id === "wnd[2]/tbar[0]/btn[12]" ? helpOn : String(a.id).endsWith("btnCLOSE") ? grid : (s.fullView ?? grid);
      s.view = s.fullView = next;
    };
    const call = await serve([surface]);
    await call("sap_look", { id: "help:cntlGRID/shellcont/shell" });
    const once = surface.acts().length;
    await call("sap_look", { id: "help:cntlGRID/shellcont/shell" });
    expect(surface.acts().length).toBe(2 * once);
    await call("sap_look", { id: "help:ctxtVBAK-AUART" });
    const field = surface.acts().length;
    const again = await call("sap_look", { id: "help:ctxtVBAK-AUART" });
    expect(surface.acts().length).toBe(field);
    expect(again.text).toEndWith("(kept from an earlier ask on this system: nothing sent)");
  });

  test("Web GUI, writes off: the help text, its technical information, Close; every step assessed before it ran", async () => {
    const surface = webgui();
    const call = await serve([surface]);
    const r = await call("sap_look", { id: "help:ctxtVBAK-AUART" });
    expect(r.text).toEndWith(
      [
        'F1 help of wnd[0]/usr/ctxtVBAK-AUART "Order Type" (SAP\'s help window, closed again):',
        "Sales Document Type",
        "A classification that distinguishes between different types of sales document.",
        "Technical information: Table Name: VBAK; Data Element: AUART",
      ].join("\n"),
    );
    const ops = surface.log.filter((l) => l.op === "assess" || l.op === "act").map((l) => `${l.op} ${String(l.action?.key ?? l.action?.id)}`);
    expect(ops).toEqual(["assess ctxtVBAK-AUART", "act ctxtVBAK-AUART", "assess F1", "act F1", "assess wnd[1]/usr/cntlHELP/shellcont/shell/html[1]", "act wnd[1]/usr/cntlHELP/shellcont/shell/html[1]", "assess wnd[2]/tbar[0]/btn[12]", "act wnd[2]/tbar[0]/btn[12]", "assess wnd[0]/dialogshell/shell/shellcont[0]/shell/btnCLOSE", "act wnd[0]/dialogshell/shell/shellcont[0]/shell/btnCLOSE"]);
  });

  test("SAP_MASK_FIELDS: a listed value in a help window is masked in the answer", async () => {
    const surface = webgui();
    const call = await serve([surface], { SAP_MASK_FIELDS: "Data Element" });
    const r = await call("sap_look", { id: "help:ctxtVBAK-AUART" });
    expect(r.text).toContain("Data Element: [masked]");
    expect(r.text).not.toContain("Data Element: AUART");
  });

  test("a window that cannot be closed: an error that says so, with the screen as it is", async () => {
    const surface = webgui((a) => (a.do === "press" && String(a.id).endsWith("btnCLOSE")) || a.do === "key" && a.key === "F12" ? { risk: "commit", reason: "made up" } : { risk: "navigate", reason: a.do });
    const call = await serve([surface]);
    const r = await call("sap_look", { id: "help:ctxtVBAK-AUART" });
    expect(r.error).toBe(true);
    expect(r.text).toContain('NOT CLOSED: wnd[1] "Performance Assistant" is still open');
    expect(r.text).toContain('WINDOW wnd[1]  "Performance Assistant"');
  });
});

describe("help through the server: where it runs", () => {
  test("a Fiori or Web Dynpro session: said, nothing read or sent", async () => {
    for (const name of ["fiori", "webdynpro"] as const) {
      const surface = new FakeSurface(name);
      surface.add({ id: "chrome:9", system: "ABA" });
      const call = await serve([surface]);
      const r = await call("sap_look", { id: "help:Customer" });
      expect([name, r.error, r.text]).toEqual([name, true, `help works on SAP GUI (scripting) and Web GUI screens; this is a ${name === "fiori" ? "Fiori" : "Web Dynpro"} session.`]);
      expect(surface.acts()).toEqual([]);
    }
  });

  test('sap_act\'s one look ({"do":"look","id":"help:<id>"}) answers as sap_look does; an id not on the screen sends nothing', async () => {
    const surface = webgui();
    const call = await serve([surface]);
    const r = await call("sap_act", { action: { do: "look", id: "help:ctxtVBAK-AUART" } });
    expect(r.text).toContain("Technical information: Table Name: VBAK; Data Element: AUART");
    const s = sapgui();
    const onGui = await serve([s.surface]);
    const none = await onGui("sap_look", { id: "help:ctxtVBAK-NOPE" });
    expect(none.text).toStartWith('No F1 help of ctxtVBAK-NOPE: No control "ctxtVBAK-NOPE" on this screen');
    expect(s.acts).toEqual([]);
  });

  test("a batch's look step does not read help: said, with where it is read", async () => {
    const surface = webgui();
    const call = await serve([surface]);
    const r = await call("sap_act", { actions: [{ do: "look", id: "help:ctxtVBAK-AUART" }] });
    expect(r.text).toContain("help is read by sap_look");
    expect(surface.acts()).toEqual([]);
  });
});

describe("help through the server: SAP GUI's Performance Assistant (SAP's default F1 setting)", () => {
  test("F1 shows its help outside the session: the answer says why nothing is read and what to do, and the window it opened is closed", async () => {
    const s = sapgui({ assistant: true });
    const call = await serve([s.surface]);
    const r = await call("sap_look", { id: "help:ctxtVBAK-AUART" });
    expect(r.error).toBe(false);
    expect(r.text).toBe(
      `F1 on ${FIELD} "Order Type" showed its help in SAP GUI's "Performance Assistant", a window outside this session that SAP GUI scripting cannot read (closed again). With Help > Settings > F1 Help "in Modal Dialog Box", SAP GUI reads only the field's technical information; a Web GUI session reads the help text.`,
    );
    // Through scripting, the cursor and F1 only; the window it opened closed by its handle, and no other.
    expect(s.acts).toEqual([
      { do: "focus", id: FIELD },
      { do: "key", key: 1 },
    ]);
    expect(s.asked.filter((x) => x.op === "closeOutside").map((x) => x.params.handle)).toEqual(["185205382"]);
    expect(s.outside).toEqual([]);
    // Not kept: asked again, F1 is sent again (the user may have changed the setting meanwhile).
    await call("sap_look", { id: "help:ctxtVBAK-AUART" });
    expect(s.acts.filter((a) => a.do === "key")).toHaveLength(2);
  });

  test("a Performance Assistant the person had open is named, and left open", async () => {
    const s = sapgui({ assistant: true });
    s.outside.push({ handle: "42", title: "Performance Assistant" });
    const call = await serve([s.surface]);
    const r = await call("sap_look", { id: "help:ctxtVBAK-AUART" });
    // The fake's F1 opens a second one: that one, the help's own, is closed; the person's stays.
    expect(s.asked.filter((x) => x.op === "closeOutside").map((x) => x.params.handle)).toEqual(["185205382"]);
    expect(s.outside).toEqual([{ handle: "42", title: "Performance Assistant" }]);
    expect(r.text).toContain("(closed again)");
  });
});
