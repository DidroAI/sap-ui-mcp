/**
 * The Web Dynpro residue of SAP-139 (SAP-160), from the field tests of 2026-12-15 and 2026-12-16:
 * - {"do":"open","app":"/S_EPM_FPM_PO"}: a name with one slash and no namespace, taken as an address and refused;
 * - Cancel of FPM's "Restrict Results" popover answered "idle", and the popover stayed open (only Escape closed it);
 * - Web GUI's E status for a code that is no transaction, in the live wording ("E: Transaction XX does not exist",
 *   Web GUI on ECC and S/4, bench transcripts 2026-12-04..12-14).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { normalizeAction, oneSlashName, transactionOf, writtenWdaNameOf } from "../src/core/action.js";
import { decide, policyFromEnv, tcodeOf } from "../src/core/guard.js";
import { popupReadBack } from "../src/core/reads.js";
import type { Action, Assessment, SurfaceName } from "../src/core/types.js";
import { createServer } from "../src/server.js";
import { type FakeSession, FakeSurface } from "./fakes.js";

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

const navigate = (a: Action): Assessment => ({ risk: "navigate", reason: a.do });

async function setup(surfaceName: SurfaceName, transaction: string, session: Partial<FakeSession> = {}, env: Record<string, string> = {}) {
  const surface = new FakeSurface(surfaceName);
  surface.add({ id: "s1", system: "S4H", client: "300", transaction }, { assess: navigate, ...session });
  const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off", ...env }), surfaces: [surface], pollMs: 5 });
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  closers.push(() => client.close());
  const call = async (args: Record<string, unknown>) => {
    const r = (await client.callTool({ name: "sap_act", arguments: args })) as { isError?: boolean; content: { text?: string }[] };
    return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
  };
  const assessed = () => surface.log.filter((l) => l.op === "assess").map((l) => l.action);
  return { surface, call, assessed };
}

describe('an application\'s name with one slash: "/S_EPM_FPM_PO" (SAP-160)', () => {
  test("is the name, for open and for the lists", () => {
    expect(oneSlashName(" /S_EPM_FPM_PO ")).toBe("S_EPM_FPM_PO");
    expect(normalizeAction({ do: "open", app: "/S_EPM_FPM_PO" })).toMatchObject({ do: "open", app: "S_EPM_FPM_PO" });
    expect(writtenWdaNameOf(oneSlashName("/S_EPM_FPM_PO"))).toBe("S_EPM_FPM_PO");
    expect(tcodeOf(normalizeAction({ do: "open", app: "/S_EPM_FPM_PO" }))).toBe("S_EPM_FPM_PO");
    // A report transaction written so is its transaction code.
    expect(transactionOf(oneSlashName("/S_ALR_87012326"))).toBe("S_ALR_87012326");
  });
  test("anything else as written: commands, namespaces, addresses, intents, words without _", () => {
    for (const app of ["/nVA03", "/NS_EPM_FPM_PO", "/oS_ALR_87012326", "/i", "/n", "/SCMTMS/FRE_ORDER", "/sap/bc/webdynpro/sap/s_epm_fpm_po", "#Shell-startWDA?sap-ui2-wd-app-id=S_EPM_FPM_PO", "/MMBE", "/S EPM", "S_EPM_FPM_PO"])
      expect([app, oneSlashName(app)]).toEqual([app, app.trim()]);
  });
  test("the lists judge the name both ways: blocked when listed, allowed when allowed", () => {
    const open = normalizeAction({ do: "open", app: "/S_EPM_FPM_PO" });
    const ok: Assessment = { risk: "navigate", reason: "open" };
    expect(decide(policyFromEnv({ SAP_WRITE: "off", SAP_BLOCK_TCODES: "S_EPM_FPM_PO" }), open, ok, false, "fiori").run).toBe(false);
    expect(decide(policyFromEnv({ SAP_WRITE: "off", SAP_ALLOW_TCODES: "VA03" }), open, ok, false, "fiori").run).toBe(false);
    expect(decide(policyFromEnv({ SAP_WRITE: "off", SAP_ALLOW_TCODES: "S_EPM_FPM_PO" }), open, ok, false, "fiori").run).toBe(true);
  });
  test("a Fiori tab: the open is judged and run with the name, never the slash", async () => {
    for (const args of [{ do: "open", app: "/S_EPM_FPM_PO" }, { actions: [{ do: "open", app: "/S_EPM_FPM_PO" }] }]) {
      const { surface, assessed } = await setup("fiori", "Shell-home").then(async (s) => ({ ...s, r: await s.call(args) }));
      expect(surface.acts()).toEqual([{ do: "open", app: "S_EPM_FPM_PO" }] as Action[]);
      expect(assessed()).toEqual(surface.acts());
    }
  });
  test("a blocked name is refused with the slash too, and nothing runs", async () => {
    const { surface, call } = await setup("fiori", "Shell-home", {}, { SAP_BLOCK_TCODES: "S_EPM_FPM_PO" });
    const r = await call({ do: "open", app: "/S_EPM_FPM_PO" });
    expect(r.error).toBe(true);
    expect(r.text).toContain("S_EPM_FPM_PO");
    expect(surface.acts()).toEqual([]);
  });
  test("Web GUI: the okcode of the name, then the application when SAP says (live wording) it is no transaction", async () => {
    const { surface, call } = await setup("webgui", "SMEN", { onAct: (a, s) => void (a.do === "okcode" && (s.view = "SCREEN SMEN\nsbar  status  E: Transaction S_EPM_FPM_PO does not exist")) });
    const r = await call({ app: "/S_EPM_FPM_PO" });
    expect(r.error).toBe(false);
    expect(r.text).toStartWith('okcode /nS_EPM_FPM_PO: SAP answered "Transaction S_EPM_FPM_PO does not exist"; S_EPM_FPM_PO is opened as a Web Dynpro application.');
    expect(surface.acts()).toEqual([{ do: "okcode", value: "/nS_EPM_FPM_PO" }, { do: "open", app: "/sap/bc/webdynpro/sap/s_epm_fpm_po" }] as Action[]);
  });
});

/** The view of S_EPM_FPM_PO with FPM's "Restrict Results" popover open, as the field test read it (shortened). */
const MAIN = [
  "WEBDYNPRO S_EPM_FPM_PO  SYSTEM S4H (300)",
  'WINDOW main  "Search: Purchase Orders"',
  'tb_header_fpm_search_4f235c8b.1  dropdown  View = "Standard *"  (edit)',
  'tk_attr_10  field  Purchase Order ID = "*"  (edit, f4)',
  "  (18 more lines behind the popup: buttons, links, empty fields, tables; sap_look full=true shows them)",
];
const POPOVER = ['WINDOW popup1  "Maximum Number of Results"', "chk_max_nr_hits  checkbox  [x] Restrict result", 'inp_max_nr_hits.1  field  Limit to = "100"  (edit)', "btn_ok  button  OK  (emphasized)", "btn_cancel  button  Cancel"];
const OPEN_VIEW = [...MAIN, ...POPOVER].join("\n");
const CLOSED_VIEW = [MAIN[0], MAIN[1], MAIN[2], MAIN[3], "tk_attr_6  field  Employee ID = \"\"  (edit, f4)"].join("\n");
const F4_VIEW = [...MAIN, 'WINDOW popup1  "Employee ID"', 'tk_attr_1  field  First Name = ""  (edit, f4)', "wdr_f4_elementary_h_epm_em:v_select_options.fiori_go  button  Go  (emphasized)", "btn_cancel  button  Cancel"].join("\n");
const STILL_OPEN = 'the popup popup1 "Maximum Number of Results" is still open: Cancel did not close it. Close it with {"do":"key","key":"Escape"}';

describe("a press that leaves a Web Dynpro popup open says so (SAP-160)", () => {
  test("Cancel, by its handle or its whole stable id, with the popup still there: said", () => {
    expect(popupReadBack({ do: "press", id: "btn_cancel" }, OPEN_VIEW, OPEN_VIEW)).toBe(STILL_OPEN);
    expect(popupReadBack({ do: "press", id: "wd_select_options_20.s_epm_fpm_po.max_hits:v_edit.btn_cancel" }, OPEN_VIEW, OPEN_VIEW)).toBe(STILL_OPEN);
    expect(popupReadBack({ do: "press", id: "btn_ok" }, OPEN_VIEW, OPEN_VIEW)).toBe(STILL_OPEN.replace("Cancel did not", "OK did not"));
    // Inside the launchpad (the WEBDYNPRO FRAME of a Fiori view), the same.
    const framed = `FIORI  Shell-startWDA  system S4H/300\nFRAME Web Dynpro app S_EPM_FPM_PO: see WEBDYNPRO FRAME below\nWEBDYNPRO FRAME (a Web Dynpro app inside the launchpad)\n${OPEN_VIEW}`;
    expect(popupReadBack({ do: "press", id: "btn_cancel" }, framed, framed)).toBe(STILL_OPEN);
  });
  test("nothing said when the popup closed, the press was no Cancel/OK of it, or another popup is on top", () => {
    expect(popupReadBack({ do: "press", id: "btn_cancel" }, OPEN_VIEW, CLOSED_VIEW)).toBe("");
    expect(popupReadBack({ do: "press", id: "tk_attr_10" }, OPEN_VIEW, OPEN_VIEW)).toBe("");
    expect(popupReadBack({ do: "press", id: "wdr_f4_elementary_h_epm_em:v_select_options.fiori_go" }, F4_VIEW, F4_VIEW)).toBe("");
    expect(popupReadBack({ do: "press", id: "btn_cancel" }, OPEN_VIEW, F4_VIEW)).toBe("");
    expect(popupReadBack({ do: "set", id: "btn_cancel" }, OPEN_VIEW, OPEN_VIEW)).toBe("");
    expect(popupReadBack({ do: "press", id: "btn_cancel" }, CLOSED_VIEW, CLOSED_VIEW)).toBe("");
    // SAP GUI's popups (wnd[1]) are not Web Dynpro's.
    const gui = 'WINDOW wnd[1]  "Information"\nwnd[1]/tbar[0]/btn[12]  button  Cancel';
    expect(popupReadBack({ do: "press", id: "wnd[1]/tbar[0]/btn[12]" }, gui, gui)).toBe("");
  });
  test("sap_act: the press's answer names the open popup, alone and in a batch", async () => {
    const { surface, call } = await setup("webdynpro", "S_EPM_FPM_PO", { view: OPEN_VIEW });
    const one = await call({ do: "press", id: "btn_cancel" });
    expect(one.error).toBe(false);
    expect(one.text).toContain(`(${STILL_OPEN})`);
    const batch = await call({ actions: [{ do: "press", id: "btn_cancel" }, { do: "f4", id: "tk_attr_10" }] });
    expect(batch.text).toContain(`1. did press (${STILL_OPEN})`);
    expect(surface.acts().length).toBe(3);
    // A Cancel that closes the popup: nothing more.
    const closes = await setup("webdynpro", "S_EPM_FPM_PO", { view: OPEN_VIEW, onAct: (_a, s) => void (s.view = CLOSED_VIEW) });
    expect((await closes.call({ do: "press", id: "btn_cancel" })).text).not.toContain("still open");
  });
});
