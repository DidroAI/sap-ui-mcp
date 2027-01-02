/**
 * SAP_MASK_FIELDS (SAP-43): the ways a listed value took around the masker, one test each, and what must stay
 * readable so the agent can still address the screen. Synthetic screens and values only.
 */
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { compact } from "../../src/view/compact.js";
import { policyFromEnv } from "../../src/guard/guard.js";
import { MASKED, Masker, masker, parseMaskFields, resetMasker, setMasker, useMasker } from "../../src/mask/mask.js";
import type { Action, Assessment, Driver, ObservedStep, SurfaceName } from "../../src/core/types.js";
import { Ledger } from "../../src/act/ledger.js";
import { captureValue } from "../../src/record/checks.js";
import { checksCommand } from "../../src/cli/record.js";
import { exportTest, TARGET_NAMES } from "../../src/record/export/index.js";
import { actionWith, FORMAT, inputsOf, maskTest, parseTest, type SapTest, serializeTest } from "../../src/view/format.js";
import { proposalText } from "../../src/record/propose.js";
import { Recorder, recorderOptionsFromEnv } from "../../src/record/recorder.js";
import { parseScreen } from "../../src/view/screen.js";
import { writeErrorContext } from "../../src/runner/error-context.js";
import { workflowEnv } from "../../src/runner/isolated-workflow.js";
import { identity, sameIdentity } from "../../src/sdk/lock.js";
import { connect } from "../../src/sdk/index.js";
import { createServer } from "../../src/mcp/server.js";
import { type FakeSession, FakeSurface } from "../helpers/fakes.js";
import { FakeControl, installPage, removePage } from "../helpers/fiori-fixtures.js";
import { FakeSap } from "../helpers/record-fakes.js";
import { tempDirs } from "../helpers/tmp.js";
import { ui5Look } from "../../src/surfaces/fiori/page/look.js";

const tmp = tempDirs();
afterEach(() => resetMasker());

const m = (list: string) => new Masker(parseMaskFields(list));
const HEAD = "TRANSACTION VA03  PROGRAM SAPMV45A  SCREEN 4001  SYSTEM XYZ (100)";
const navigate = (a: Action): Assessment => ({ risk: "navigate", reason: a.do });

const START = `${HEAD}\nWINDOW wnd[0]  "Display Order: Initial Screen"\nwnd[0]/usr/ctxtVBAK-VBELN  field  Order = ""  (edit)`;
const OPENED = [
  HEAD,
  'WINDOW wnd[0]  "Display Order: Miller GmbH 77"',
  'wnd[0]/usr/txtVBAK-NETWR  field  Net value = "2.880,00"  (read-only)',
  'wnd[0]/usr/txtKNA1-NAME1  field  Name = "Miller GmbH 77"  (read-only)',
  'wnd[0]/usr/txtVBAK-WAERK  field  Currency = "EUR"  (read-only)',
  "wnd[0]/sbar  status  S: Net value 2.880,00 checked for Miller GmbH 77",
].join("\n");

async function serverOn(list: string, view: string, o: { surface?: SurfaceName; after?: string } = {}) {
  const dir = await tmp("sap-mask-path-");
  const surface = new FakeSurface(o.surface ?? "webgui");
  const s = surface.add({ id: "chrome:1", system: "XYZ", client: "100", transaction: "VA03" }, { assess: navigate, view, fullView: view });
  if (o.after) s.onAct = (_a, x) => void ((x.view = o.after as string), (x.fullView = o.after as string));
  const panel: Record<string, unknown>[] = [];
  const systems = { list: async () => [], logon: async () => ({}) as never, panel: () => {}, activity: (e: Record<string, unknown>) => panel.push(e) };
  const { server } = createServer({
    recordTools: true,
    code: true,
    policy: policyFromEnv({ SAP_WRITE: "on" }),
    surfaces: [surface],
    record: recorderOptionsFromEnv({ SAP_RECORD_DIR: join(dir, "rec") }, "test"),
    ledger: new Ledger(join(dir, "ledger"), "mcp", () => new Date("2026-12-21T10:00:00Z"), {}),
    systems,
    pollMs: 5,
    mask: m(list),
  });
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const said: string[] = [];
  const progress: string[] = [];
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args }, undefined, { onprogress: (p) => void progress.push(p.message ?? "") })) as { isError?: boolean; content: { text?: string }[]; structuredContent?: unknown };
    const text = r.content.map((x) => x.text ?? "").join("\n");
    said.push(text, JSON.stringify(r.structuredContent ?? null));
    return { error: r.isError === true, text };
  };
  const files = async (sub: string) => {
    const all = (await readdir(join(dir, sub), { recursive: true, withFileTypes: true })).filter((f) => f.isFile());
    return (await Promise.all(all.map((f) => readFile(join(f.parentPath, f.name), "utf8")))).join("\n");
  };
  return { dir, call, said, progress, panel, surface, files };
}

describe("the order of the sinks", () => {
  test("the ledger's status bar, when the field and the message that repeats it appear together", async () => {
    const s = await serverOn("VBAK-NETWR,Name", START, { after: OPENED });
    expect((await s.call("sap_act", { action: { do: "key", key: 0 } })).error).toBe(false);
    const ledger = await s.files("ledger");
    expect(ledger).toContain(`Net value ${MASKED} checked for ${MASKED}`);
    expect(ledger).not.toMatch(/2\.880|Miller/);
  });

  test("a batch's progress notifications, with a value of any length", async () => {
    const view = `${HEAD}\nWINDOW wnd[0]  "Create"\nwnd[0]/usr/ctxtVBAK-KUNNR  field  Customer = ""  (edit)`;
    const s = await serverOn("Customer", view);
    for (const value of ["SECRETCUST-1", "7Q"]) await s.call("sap_act", { actions: [{ do: "set", id: "ctxtVBAK-KUNNR", value }, { do: "key", key: 0 }] });
    expect(s.progress.length).toBeGreaterThan(1);
    expect(s.progress.join("\n")).toContain("ctxtVBAK-KUNNR");
    expect([...s.progress, ...s.said].join("\n")).not.toMatch(/SECRETCUST-1|7Q/);
  });

  test("the side panel's title and value", async () => {
    const s = await serverOn("Customer", `${HEAD}\nWINDOW wnd[0]  "x"\nwnd[0]/usr/ctxtVBAK-KUNNR  field  Customer = "Miller GmbH 77"  (edit)`);
    (s.surface.sessions[0] as { info: { title?: string } }).info.title = "Order of Miller GmbH 77";
    await s.call("sap_look");
    await s.call("sap_act", { action: { do: "set", id: "ctxtVBAK-KUNNR", value: "OTHER-99" } });
    expect(JSON.stringify(s.panel)).toContain(MASKED);
    expect(JSON.stringify(s.panel)).not.toMatch(/Miller|OTHER-99/);
  });
});

describe("a listed text editor of many lines", () => {
  const E = "wnd[0]/usr/cntlREMARK/shellcont/shell";
  const view = (lines: string[]) =>
    [HEAD, 'WINDOW wnd[0]  "Change Order: Remarks"', `${E}  text-editor  ${lines.length} lines`, ...lines.map((l, i) => `  line ${i + 1}: ${l}`), `wnd[0]/sbar  status  S: Remark "${lines[0]}" taken over`].join("\n");
  const was = ["Prefers calls before noon", "Qx", "Pays by cheque only"];
  const typed = ["Prefers letters to calls", "Qz", "Pays in cash and never by card"];

  test("its lines, read or typed, are in no answer, ledger, panel, recording, export or error context", async () => {
    const s = await serverOn("REMARK", view(was), { after: view(typed) });
    await s.call("sap_record", { op: "start", name: "remark" });
    await s.call("sap_look", {});
    await s.call("sap_look", { full: true });
    expect((await s.call("sap_act", { action: { do: "set", id: "cntlREMARK/shell", value: typed.join("\n") } })).error).toBe(false);
    await s.call("sap_look", { query: "Pays" });
    await s.call("sap_history", {});
    await s.call("sap_record", { op: "code" });
    expect((await s.call("sap_record", { op: "stop" })).error).toBe(false);
    for (const to of TARGET_NAMES) await s.call("sap_record", { op: "export", name: "remark", to, replace: true });
    const context = join(s.dir, "error-context.md");
    await writeErrorContext(context, { title: "remark", where: "check", error: `line 3 is not "${typed[2]}"`, screen: view(typed), next: [] });
    const said = { answers: s.said.join("\n"), panel: JSON.stringify(s.panel), files: await s.files("."), context: await readFile(context, "utf8") };
    expect(said.answers).toContain(`  line 2: ${MASKED}`);
    expect(said.context).toContain(`  line 2: ${MASKED}`);
    for (const [sink, text] of Object.entries(said)) expect({ sink, shown: /calls before|cheque|letters|in cash|\bQ[xz]\b/.exec(text)?.[0] }).toEqual({ sink, shown: undefined });
  });

  test("one listed by its label is hidden when the first read is of the editor alone; one that is not listed is shown", async () => {
    const alone = (rows: string) => [HEAD, 'WINDOW wnd[0]  "Change Order: Remarks"', `${E}  text-editor  3 lines`, rows].join("\n");
    const whole = view(was).replace(`${E}  text`, `wnd[0]/usr/lblREMARK  label  Internal remark\n${E}  text`);
    for (const [list, shown] of [["Internal remark", false], ["Salary", true]] as const) {
      for (const rows of [undefined, "0-1"]) {
        const s = await serverOn(list, whole);
        (s.surface.sessions[0] as FakeSession).lookId = () => alone("  line 1: Prefers calls before noon\n  line 2: Qx");
        const r = await s.call("sap_look", { id: "cntlREMARK/shell", ...(rows ? { rows } : {}) });
        expect({ list, rows, error: r.error, shown: /calls before|Qx/.test(r.text) }).toEqual({ list, rows, error: false, shown });
        expect(r.text).toContain("  line 2: ");
      }
    }
  });
});

describe("a refusal that quotes the typed value", () => {
  test("is hidden, though nothing was sent to the driver", async () => {
    const s = await serverOn("Terms", `${HEAD}\nWINDOW wnd[0]  "x"\nwnd[0]/usr/cmbA-ZTERM  dropdown  Terms = "0001" At once  (edit)`);
    (s.surface.sessions[0] as { assess?: unknown }).assess = (a: Action) => {
      throw new Error(`the dropdown has no entry ${String(a.value)}`);
    };
    const r = await s.call("sap_act", { action: { do: "combo", id: "cmbA-ZTERM", value: "Q1SECRET" } });
    expect(r.error).toBe(true);
    expect(r.text).toContain(`no entry ${MASKED}`);
  });
});

describe("recordings", () => {
  const observed = (after: string): ObservedStep => ({ action: { do: "key", key: 0 }, before: START, after, at: new Date("2026-01-02T03:04:05Z"), ms: 5 }) as ObservedStep;

  test("a person recording: title, status and proposed checks", async () => {
    const dir = await tmp("sap-mask-person-");
    useMasker({ SAP_MASK_FIELDS: "VBAK-NETWR,Name" });
    const recorder = new Recorder({ dir, auto: false, by: "test", pollMs: 5 });
    const info = { id: "chrome:1", surface: "webgui" as const, where: "fake", system: "XYZ" };
    let on: ((s: ObservedStep) => void | Promise<void>) | undefined;
    const driver = { info, look: async () => START, act: async () => "", close: async () => {}, watchPerson: async (_b: () => boolean, f: typeof on) => ((on = f), { stop: async () => {} }) } as unknown as Driver;
    await recorder.watch(driver, info, "person", { busy: () => false });
    await on?.(observed(OPENED));
    await recorder.stop();
    const file = await readFile(join(dir, "person.saptest.json"), "utf8");
    expect(file).toContain(MASKED);
    expect(file).not.toMatch(/2\.880|Miller/);
  });

  test("a check on a listed field, or on a text that holds its value, is refused", async () => {
    const s = await serverOn("VBAK-NETWR", OPENED);
    await s.call("sap_record", { op: "start", name: "checks" });
    await s.call("sap_act", { action: { do: "key", key: 0 } });
    for (const a of [{ check: "field", id: "txtVBAK-NETWR" }, { check: "status" }]) {
      const r = await s.call("sap_record", { op: "assert", ...a });
      expect({ a, error: r.error, why: /SAP_MASK_FIELDS/.test(r.text) }).toEqual({ a, error: true, why: true });
    }
    expect((await s.call("sap_record", { op: "assert", check: "field", id: "txtVBAK-WAERK" })).error).toBe(false);
  });

  const recording = (more: Partial<SapTest>): SapTest => ({ format: FORMAT, name: "t", recorded: { at: "2026-12-01T00:00:00Z", surface: "sapgui" }, start: {}, variables: {}, steps: [], ...more });

  test("a part captured from a listed field, or from a message that repeats it", () => {
    useMasker({ SAP_MASK_FIELDS: "VBAK-NETWR" });
    const screen = parseScreen(OPENED);
    const field = { var: "net", from: "field" as const, id: "txtVBAK-NETWR", pattern: "^([\\d.]+)" };
    // Not learned yet (a file read back): the capture says where the value came from.
    expect(maskTest(recording({ variables: { net: { value: "2.880" } }, steps: [{ capture: [field] }] })).variables.net?.value).toBe("");
    expect(captureValue(screen, field)).toEqual({ value: "2.880" });
    expect(useMasker({ SAP_MASK_FIELDS: "VBAK-NETWR" }).text('Variables: ${net} = "2.880"')).toBe(`Variables: \${net} = "${MASKED}"`);
    resetMasker();
    const k = useMasker({ SAP_MASK_FIELDS: "VBAK-NETWR" });
    k.learnView(OPENED);
    expect(captureValue(screen, { var: "net", from: "status", pattern: "([\\d]+,\\d\\d)" })).toEqual({ value: "880,00" });
    expect(k.text("880,00 left")).toBe(`${MASKED} left`);
    // Another part of the same message stays readable.
    captureValue(screen, { var: "who", from: "status", pattern: "for (\\w+)" });
    expect(k.text("for Miller")).toBe("for Miller");
  });

  test("a checks list and the lock's identity", async () => {
    const dir = await tmp("sap-mask-checks-");
    const file = join(dir, "p.saptest.json");
    const { writeFile } = await import("node:fs/promises");
    useMasker({});
    await writeFile(file, serializeTest(recording({ steps: [{ action: { do: "key", key: 0 } }], proposed: [{ step: 1, expect: { check: "status", op: "equals", value: "Net 2.880,00 checked" } }] as never })));
    const k = useMasker({ SAP_MASK_FIELDS: "VBAK-NETWR" });
    k.learnView(OPENED);
    const out: string[] = [];
    await checksCommand([file], (l) => out.push(l));
    expect(out.join("\n")).toContain(MASKED);
    expect(out.join("\n")).not.toContain("2.880,00");
    expect(identity({ do: "combo", id: "cmbVBAK-NETWR", key: "Z030" })).not.toContain("Z030");
  });

  test("the lock's identity of an action is the same before and after its value is learned; the lock's placeholder stands for it", () => {
    const k = useMasker({ SAP_MASK_FIELDS: "VBAK-VBELN" });
    const open = { do: "open", app: "#SalesOrder-display?SalesOrder=4711" };
    const before = identity(open);
    k.learnView('wnd[0]/usr/ctxtVBAK-VBELN  field  Order = "4711"  (read-only)');
    expect(identity(open)).toBe(before);
    expect(identity({ do: "combo", id: "cmbX-Y", key: "4711" })).toBe(identity({ do: "combo", id: "cmbX-Y", key: "4711" }));
    // The lock keeps no learned value: its entry, written at the end of the run, has the placeholder there.
    const kept = identity(k.json(open));
    expect(kept).toBe(`open:#SalesOrder-display?SalesOrder=${MASKED}`);
    expect(sameIdentity(kept, before)).toBe(true);
    expect(sameIdentity(kept, identity({ do: "open", app: "#PurchaseOrder-display?PurchaseOrder=4711" }))).toBe(false);
    expect([sameIdentity(`open:#A?x=${MASKED}&y=${MASKED}`, "open:#A?x=1&y=2&y=3"), sameIdentity(`open:#A?x=${MASKED}&y=${MASKED}`, "open:#A?x=1&z=2")]).toEqual([true, false]);
    // A listed parameter is hidden on both sides, whatever was learned.
    useMasker({ SAP_MASK_FIELDS: "Sales Order" });
    expect(identity(open)).toBe(`open:#SalesOrder-display?SalesOrder=${MASKED}`);
  });

  test("a check's pattern that is only a date's or a time's shape holds no value: kept and not learned; a pattern with a value is hidden", () => {
    const k = useMasker({ SAP_MASK_FIELDS: "Req. deliv.date" });
    const id = "wnd[0]/usr/ctxtZORD-KETDAT";
    const shapes = ["^\\d{2}\\.\\d{2}\\.\\d{4}$", "^\\d{4}-\\d{2}-\\d{2}$", "^\\d{2}/\\d{2}/\\d{4}$", "^\\d{2}:\\d{2}:\\d{2}$", "^\\d{2}\\.\\d{2}\\.\\d{4} \\d{2}:\\d{2}$"];
    for (const value of shapes) {
      const c = { check: "field", id, label: "Req. deliv.date", op: "matches", value };
      expect(k.json(c)).toEqual(c);
      expect(k.hides(value)).toBe(false);
    }
    // A pattern with a part of the value: hidden and learned, as the value of an "equals" check.
    expect(k.json({ check: "field", id, label: "Req. deliv.date", op: "matches", value: "^23\\.12\\.\\d{4}$" }).value).toBe(MASKED);
    expect(k.hides("^23\\.12\\.\\d{4}$")).toBe(true);
    expect(k.json({ check: "field", id, label: "Req. deliv.date", op: "equals", value: "23.12.2026" }).value).toBe(MASKED);
    // In a file: a shape check stays, on the listed field and on another (it was dropped with the other); a value
    // becomes a variable.
    const t = maskTest(
      recording({
        steps: [
          {
            action: { do: "key", key: 0 },
            expect: [
              { check: "field", id, label: "Req. deliv.date", op: "matches", value: shapes[0] as string },
              { check: "field", id: "wnd[0]/usr/ctxtZORD-AUDAT", label: "Doc. date", op: "matches", value: shapes[0] as string },
              { check: "field", id, label: "Req. deliv.date", op: "equals", value: "24.12.2026" },
            ],
          },
        ],
      }),
    );
    expect(t.steps[0]?.expect?.map((c) => [c.label, c.op, c.value])).toEqual([
      ["Req. deliv.date", "matches", shapes[0]],
      ["Doc. date", "matches", shapes[0]],
      ["Req. deliv.date", "equals", "${masked}"],
    ]);
    expect(Object.keys(t.variables)).toEqual(["masked"]);
    // A proposal of a file written before the list: the listed field's value is not said, and is hidden elsewhere.
    const proposal = { step: 1, expect: { check: "field" as const, id, label: "Req. deliv.date", op: "equals" as const, value: "25.12.2026" } };
    expect(proposalText(proposal)).toBe(`field "Req. deliv.date" (ZORD-KETDAT) is "${MASKED}" after step 1`);
    expect(k.text("delivery on 25.12.2026")).toBe(`delivery on ${MASKED}`);
    useMasker({});
    expect(proposalText(proposal)).toBe('field "Req. deliv.date" (ZORD-KETDAT) is "25.12.2026" after step 1');
  });

  test("no step screenshot when only the full view has the field (a popup in front)", async () => {
    const lines = Array.from({ length: 8 }, (_, i) => `wnd[0]/usr/txtA-F${i}  field  Field ${i} = "v${i}"  (read-only)`);
    const full = [HEAD, 'WINDOW wnd[0]  "Order"', ...lines, 'wnd[0]/usr/txtVBAK-NETWR  field  Net value = "2.880,00"  (read-only)', 'WINDOW wnd[1]  "Note"', "wnd[1]/tbar[0]/btn[0]  button  Continue"].join("\n");
    expect(compact(full)).not.toContain("2.880,00");
    for (const list of ["VBAK-NETWR", "OTHER-FIELD"]) {
      resetMasker();
      const dir = await tmp("sap-mask-shot-");
      const surface = new FakeSurface("webgui");
      surface.add({ id: "chrome:1", system: "XYZ", client: "100" }, { assess: navigate, view: compact(full), fullView: full });
      const sap = await connect({ surfaces: [surface], trace: { dir, name: "t", screenshots: true }, env: { SAP_MASK_FIELDS: list } });
      await sap.key(0);
      await sap.close();
      const shots = (await readdir(dir, { recursive: true })).filter((f) => f.endsWith(".png"));
      expect({ list, shots: shots.length }).toEqual({ list, shots: list === "VBAK-NETWR" ? 0 : 1 });
    }
  });

  test("a step on a row: the cells that name it hold no listed value, and a cell check on one is refused", async () => {
    const grid = "wnd[0]/usr/cntlG/shellcont/shell";
    const view = [HEAD, 'WINDOW wnd[0]  "List"', `${grid}  grid  2 rows; columns: VBELN=Order | NAME1=Customer | CITY=City`, "  row 0: 4711 | Miller GmbH 77 | Ulm", "  row 1: 4712 | Other AG 88 | Bonn"].join("\n");
    const s = await serverOn("KNA1-NAME1", view);
    Object.assign(s.surface.sessions[0] as object, { lookId: () => view });
    await s.call("sap_record", { op: "start", name: "rows" });
    expect((await s.call("sap_act", { action: { do: "grid", id: grid, row: 0, col: "VBELN", how: "double" } })).error).toBe(false);
    const cell = await s.call("sap_record", { op: "assert", check: "cell", id: grid, row: { VBELN: "4711" }, col: "Customer" });
    expect(cell).toMatchObject({ error: true });
    expect(cell.text).toContain("SAP_MASK_FIELDS");
    expect((await s.call("sap_record", { op: "assert", check: "cell", id: grid, row: { VBELN: "4711" }, col: "CITY" })).text).toContain("Check added");
    await s.call("sap_record", { op: "stop" });
    const t = parseTest(await readFile(join(s.dir, "rec", "rows.saptest.json"), "utf8"));
    expect(t.steps[0]?.row?.key).toEqual({ VBELN: "4711", CITY: "Ulm" });
    expect([...s.said, JSON.stringify(t)].join("\n")).not.toContain("Miller");
  });

  test("a row's key with a listed cell: the variable of the value typed before; a key left hidden is exported as the replay's error", async () => {
    useMasker({ SAP_MASK_FIELDS: "VBAK-VBELN" });
    const grid = "wnd[0]/usr/cntlGRID1/shellcont/shell";
    const t = maskTest(
      recording({
        recorded: { at: "2026-12-01T00:00:00Z", surface: "sapgui", system: "DEM", client: "100" },
        steps: [
          { action: { do: "set", id: "wnd[0]/usr/ctxtVBAK-VBELN", value: "4711" }, target: { id: "wnd[0]/usr/ctxtVBAK-VBELN", type: "field", label: "Order" } },
          {
            action: { do: "key", key: 0 },
            expect: [
              { check: "cell", id: grid, row: { VBELN: "4711", POSNR: "10" }, col: "MATNR", op: "equals", value: "M-01" },
              { check: "cell", id: grid, row: { VBELN: "4712", POSNR: "20" }, col: "MATNR", op: "equals", value: "M-02" },
            ],
          },
          { action: { do: "grid", id: grid, row: 0, col: "MATNR", how: "double" }, row: { table: grid, key: { VBELN: "4711", POSNR: "10" } } },
          { action: { do: "grid", id: grid, row: 1, col: "MATNR", how: "double" }, row: { table: grid, key: { VBELN: "4712", POSNR: "20" } } },
        ],
      }),
    );
    // The order typed and the order in the key are one value: one variable.
    expect(t.steps[0]?.action?.value).toBe("${masked}");
    expect(t.steps[1]?.expect?.[0]?.row).toEqual({ VBELN: "${masked}", POSNR: "10" });
    expect(t.steps[2]?.row?.key).toEqual({ VBELN: "${masked}", POSNR: "10" });
    // Another order, never typed: no variable holds it.
    expect(t.steps[3]?.row?.key).toEqual({ VBELN: MASKED, POSNR: "20" });
    const ts = exportTest(t, "sap-ts").text;
    expect(ts).toContain(`sap.grid(${JSON.stringify(grid)}).row({"VBELN":vars.masked,"POSNR":"10"}).double("MATNR")`);
    expect(ts).toContain('throw new Error("the recording does not keep VBELN (a masked or secret value)');
    expect(ts).not.toContain('"VBELN":"[masked]"');
    const { workflowTypeProblems } = await import("../../src/record/workflow-types.js");
    expect(await workflowTypeProblems(ts)).toEqual([]);
    const vbs = exportTest(t, "vbs").text;
    expect(vbs).toContain('Array("VBELN", "POSNR"), Array(v_masked, "10")');
    expect(vbs).toContain('Fail 4, "the recording does not keep VBELN (a masked or secret value)');
    expect(vbs).not.toContain('"[masked]"');
  }, 30_000);

  test("a row's key takes a variable only if it holds the value by then: never one captured at that step or later", () => {
    useMasker({ SAP_MASK_FIELDS: "VBAK-VBELN" });
    const grid = "wnd[0]/usr/cntlGRID1/shellcont/shell";
    const double = (row: number, VBELN: string) => ({ action: { do: "grid", id: grid, row, col: "VBELN", how: "double" }, row: { table: grid, key: { VBELN, KUNNR: "C1" } } }) as SapTest["steps"][number];
    const capture = (v: string) => [{ var: v, from: "field" as const, id: "wnd[0]/usr/ctxtVBAK-VBELN" }];
    const t = maskTest(
      recording({
        recorded: { at: "2026-12-01T00:00:00Z", surface: "sapgui", system: "DEM", client: "100" },
        // A recording made before the list: its variables still hold the values.
        variables: { order: { value: "0001" }, first: { value: "0002" }, typed: { value: "0003" } },
        steps: [
          { action: { do: "key", key: 0 }, capture: capture("first") },
          // Captured from the screen this double-click opens: not known when the row is looked for.
          { ...double(0, "0001"), capture: capture("order") },
          // Captured at step 1: known here.
          double(1, "0002"),
          // A variable no step captures: an input, which the replay asks for.
          double(2, "0003"),
          // The check of a step runs after its captures: it may use one.
          { action: { do: "key", key: 0 }, capture: capture("order"), expect: [{ check: "cell", id: grid, row: { VBELN: "0001" }, col: "KUNNR", op: "equals", value: "C1" }] },
        ],
      }),
    );
    expect(t.steps[1]?.row?.key).toEqual({ VBELN: MASKED, KUNNR: "C1" });
    expect(t.steps[2]?.row?.key).toEqual({ VBELN: "${first}", KUNNR: "C1" });
    expect(t.steps[3]?.row?.key).toEqual({ VBELN: "${typed}", KUNNR: "C1" });
    expect(t.steps[4]?.expect?.[0]?.row).toEqual({ VBELN: "${order}" });
    // The input lost its value: a secret the replay asks for, not an empty text that finds an empty cell.
    expect(t.variables.typed).toMatchObject({ value: "", secret: true });
    expect(inputsOf(t)).toEqual(["typed"]);
    const ts = exportTest(t, "sap-ts").text;
    expect(ts).not.toContain('row({"VBELN":vars.order,"KUNNR":"C1"})');
    expect(ts).toContain('row({"VBELN":vars.order}).cell("KUNNR")');
  });

  test("a title that contains a hidden text: exported as a text to contain, not a pattern", async () => {
    useMasker({ SAP_MASK_FIELDS: "MAKT-MAKTX" });
    masker().learnView('wnd[0]/usr/txtMAKT-MAKTX  field  Description = "Display Material 100-100 (Finished product)"  (read-only)');
    const t = maskTest(recording({ steps: [{ action: { do: "key", key: 0 }, expect: [{ check: "title", op: "contains", value: "Display Material 100-100 (Finished product)" }, { check: "transaction", op: "contains", value: "MM0" }] }] }));
    const code = exportTest(t, "sap-ts").text;
    expect(code).toContain('expect((await sap.screen()).title ?? "").toContain(vars.masked);');
    expect(code).toContain('expect((await sap.screen()).transaction ?? "").toContain("MM0");');
    expect(code).not.toContain("new RegExp(vars.");
    // It runs: the title it was recorded on passes.
    const surface = new FakeSurface("sapgui");
    const view = 'TRANSACTION MM03  PROGRAM SAPLMGMM  SCREEN 4004\nWINDOW wnd[0]  "Display Material 100-100 (Finished product)"';
    surface.add({ id: "s1", system: "DEM", client: "100", transaction: "MM03" }, { view, fullView: view });
    const sap = await connect({ surfaces: [surface], env: {} } as never);
    try {
      const vars = { masked: "Display Material 100-100 (Finished product)" };
      const { expect: sdkExpect } = await import("../../src/sdk/index.js");
      sdkExpect((await sap.screen()).title ?? "").toContain(vars.masked);
      sdkExpect((await sap.screen()).transaction ?? "").toContain("MM0");
    } finally {
      await sap.close();
    }
  });

  test("open with the key in the address: ledger, recording, answers and exports; the replay asks for it", async () => {
    const page = 'PAGE Purchase Order (#PurchaseOrder-manage)\nTitle #t "Order"';
    const s = await serverOn("PurchaseOrder", page, { surface: "fiori" });
    await s.call("sap_record", { op: "start", name: "open" });
    expect((await s.call("sap_act", { action: { do: "open", app: "#PurchaseOrder-manage?PurchaseOrder=4500000001&mode=x" } })).error).toBe(false);
    await s.call("sap_record", { op: "code" });
    await s.call("sap_record", { op: "stop" });
    expect([...s.said, await s.files("ledger"), await s.files("rec")].join("\n")).not.toContain("4500000001");
    expect(s.surface.acts()[0]?.app).toBe("#PurchaseOrder-manage?PurchaseOrder=4500000001&mode=x");
    const t = parseTest(await readFile(join(s.dir, "rec", "open.saptest.json"), "utf8"));
    expect(t.steps[0]?.action?.app).toBe("#PurchaseOrder-manage?PurchaseOrder=${masked}&mode=x");
    expect(inputsOf(t)).toEqual(["masked"]);
    expect(actionWith(t.steps[0]?.action as Record<string, unknown>, { masked: "4500000002" }).app).toBe("#PurchaseOrder-manage?PurchaseOrder=4500000002&mode=x");
    const code = exportTest(t, "sap-ts").text;
    expect(code).toContain("PurchaseOrder=${vars.masked}&mode=x");
  });

  test("open's key by its properties is a variable too, and routes with a key are hidden", () => {
    useMasker({ SAP_MASK_FIELDS: "PurchaseOrder" });
    const t = maskTest(recording({ steps: [{ action: { do: "open", app: "#PurchaseOrder-manage", key: { PurchaseOrder: "4500000001", Type: "NB" } } }] }));
    expect(t.steps[0]?.action?.key).toEqual({ PurchaseOrder: "${masked}", Type: "NB" });
    expect(inputsOf(t)).toEqual(["masked"]);
    const k = m("PurchaseOrder");
    expect(k.action({ do: "open", app: "#PO-manage&/C_PO(PurchaseOrder='45%2F1',IsActiveEntity=true)" })).toEqual({ do: "open", app: `#PO-manage&/C_PO(PurchaseOrder='${MASKED}',IsActiveEntity=true)` });
    expect(k.text("order 45/1")).toBe(`order ${MASKED}`);
  });

  test("apps opened with different keys are a variable each; a key opened again keeps its own (SAP-43 R)", () => {
    useMasker({ SAP_MASK_FIELDS: "PurchaseOrder" });
    const route = (n: string) => ({ action: { do: "open", app: `#PO-manage&/C_PO(PurchaseOrder='${n}',IsActiveEntity=true)` } });
    const t = maskTest(
      recording({
        steps: [route("4500000001"), route("4500000002"), route("4500000001"), { action: { do: "open", app: "#PO-manage", key: { PurchaseOrder: "4500000002" } } }, { action: { do: "open", app: "#PO-manage?PurchaseOrder=4500000003&PurchaseOrder=4500000001" } }],
      }),
    );
    expect(t.steps.map((s) => s.action?.app)).toEqual([
      "#PO-manage&/C_PO(PurchaseOrder='${masked}',IsActiveEntity=true)",
      "#PO-manage&/C_PO(PurchaseOrder='${masked_2}',IsActiveEntity=true)",
      "#PO-manage&/C_PO(PurchaseOrder='${masked}',IsActiveEntity=true)",
      "#PO-manage",
      "#PO-manage?PurchaseOrder=${masked_3}&PurchaseOrder=${masked}",
    ]);
    expect(t.steps[3]?.action?.key).toEqual({ PurchaseOrder: "${masked_2}" });
    expect(JSON.stringify(t)).not.toMatch(/450000000/);
  });
});

describe("a field without a label", () => {
  test.each(["", " "])("its value is hidden in the title, and its line keeps its form (%p)", (gap) => {
    const view = ['WINDOW wnd[0]  "PO 4500000001 terms Z030NET"', `wnd[0]/usr/txtX-EBELN  field  ${gap}= "4500000001"  (read-only)`, `wnd[0]/usr/cmbX-ZTERM  dropdown  ${gap}= "Z030NET" Net 30 days  (edit)`].join("\n");
    expect(m("txtX-EBELN,cmbX-ZTERM").text(view).split("\n")).toEqual([
      `WINDOW wnd[0]  "PO ${MASKED} terms ${MASKED}"`,
      `wnd[0]/usr/txtX-EBELN  field  ${gap}= "${MASKED}"  (read-only)`,
      `wnd[0]/usr/cmbX-ZTERM  dropdown  ${gap}= "${MASKED}"  (edit)`,
    ]);
  });
});

describe("a cell typed by row and col, named another way than in the list", () => {
  const TABLE = [
    HEAD,
    'WINDOW wnd[0]  "Items"',
    "wnd[0]/usr/tblTC  table  rows 3 (visible 3); columns: Item | Net price",
    '  row 0: Item=10; Net price=1,00',
    'wnd[0]/usr/tblTC/txtVBAP-POSNR[0,0]  field  = "10"  (read-only)',
    'wnd[0]/usr/tblTC/txtVBAP-NETPR[1,0]  field  = "1,00"  (edit)',
  ].join("\n");
  const GRID = [HEAD, 'WINDOW wnd[0]  "List"', "wnd[0]/usr/cntlG/shellcont/shell  grid  1 rows; columns: VBELN=Order | NETWR=Net value", "  row 0: 4711 | 5,00"].join("\n");
  test.each([
    ["VBAP-NETPR", TABLE, "tblTC", "Net price"],
    ["VBAP-NETPR", TABLE, "tblTC", "1"],
    ["Net price", TABLE, "tblTC", "txtVBAP-NETPR"],
    ["Net price", TABLE, "tblTC", "Net price"],
    ["Net value", GRID, "wnd[0]/usr/cntlG/shellcont/shell", "NETWR"],
    ["VBAK-NETWR", GRID, "wnd[0]/usr/cntlG/shellcont/shell", "Net value"],
  ])("list %s", async (list, view, id, col) => {
    const s = await serverOn(list, view);
    await s.call("sap_record", { op: "start", name: "cell" });
    for (const value of ["777,45", "8,q"]) expect((await s.call("sap_act", { action: { do: "set", id, row: 0, col, value } })).error).toBe(false);
    await s.call("sap_record", { op: "code" });
    await s.call("sap_record", { op: "stop" });
    expect([...s.said, ...s.progress, await s.files("ledger"), await s.files("rec")].join("\n")).not.toMatch(/777,45|8,q/);
    expect(s.surface.acts().map((a) => a.value)).toEqual(["777,45", "8,q"]);
  });
  test("another column of the same table stays", () => {
    const k = m("VBAP-NETPR");
    k.learnView(TABLE);
    for (const col of ["Item", "0", 0]) expect(k.action({ do: "set", id: "tblTC", row: 0, col, value: "777" } as Action).value).toBe("777");
    expect(k.action({ do: "set", id: "tblTC", row: 0, col: 1, value: 7 } as unknown as Action).value).toBe(MASKED);
  });
});

describe("Fiori", () => {
  test("a placeholder names the field: it is not learned, and ids stay", () => {
    const k = m("supplier");
    const view = [
      "PAGE Manage Supplier Invoices (#Supplier-manage)",
      'Input #Supplier "Supplier": placeholder="Supplier" (f4)',
      'Input #SupplierName "Name": "Supplier A"',
    ].join("\n");
    expect(k.text(view)).toBe(view);
    expect(k.text('Input #Supplier "Supplier": "Miller" placeholder="Supplier" (error: Enter "17") (f4)')).toBe(`Input #Supplier "Supplier": "${MASKED}" placeholder="Supplier" (error: Enter "${MASKED}") (f4)`);
    expect(k.text("Miller called; Enter stays")).toBe(`${MASKED} called; Enter stays`);
    expect(k.text('sap.m.Input id=a--Supplier "Supplier": value="17300001" placeholder="Supplier" tooltip="Help" {value:/Supplier}')).toBe(`sap.m.Input id=a--Supplier "Supplier": value="${MASKED}" placeholder="Supplier" tooltip="${MASKED}" {value:/Supplier}`);
    expect(k.text("Help stays")).toBe("Help stays");
  });

  test("the FILTERS line, by the field's name, short values too", () => {
    const note = '  (set in the filter bar, maybe from before: they apply with Go; set "" clears one)';
    expect(m("Supplier").text(`FILTERS Supplier "=17300001", "!(=22)"; Plant "1010"${note}`)).toBe(`FILTERS Supplier "${MASKED}"; Plant "1010"${note}`);
    expect(m("Plant").text(`FILTERS Supplier "a "b"; c"; Plant "10"${note}`)).toBe(`FILTERS Supplier "a "b"; c"; Plant "${MASKED}"${note}`);
    const more = 'FILTERS 7 more in "Adapt Filters", not in the bar: sap_look {"id":"Bar"} lists them';
    expect(m("Supplier").text(more)).toBe(more);
  });

  test("tokens after a listed field, with no name of their own", () => {
    const view = ['MultiInput #m1 "Plant": (and 1 token not shown: "1720")', '  Token #__token1 "17"', 'MultiInput #m2 "Type":', '  Token #__token2 "NB"', "1720"].join("\n");
    expect(m("Plant").text(view).split("\n")).toEqual([`MultiInput #m1 "Plant": (and 1 token not shown: "${MASKED}")`, `  Token #__token1 "${MASKED}"`, 'MultiInput #m2 "Type":', '  Token #__token2 "NB"', MASKED]);
  });

  describe("read by the real reader", () => {
    beforeEach(() => {
      const bar = new FakeControl({ type: "sap.ui.comp.smartfilterbar.SmartFilterBar", id: "bar", isA: ["sap.ui.comp.filterbar.FilterBar"] });
      const field = new FakeControl({ type: "sap.ui.comp.smartfilterbar.SFBMultiInput", id: "bar-filterItemControl_BASIC-Supplier", isA: ["sap.m.MultiInput", "sap.m.InputBase"], parent: bar, props: { value: "", placeholder: "Supplier" }, methods: { getTokens: () => [token], getValue: () => "", getPlaceholder: () => "Supplier" } });
      const token: FakeControl = new FakeControl({ type: "sap.m.Token", id: "__token1", parent: field, props: { text: "=17300001" } });
      installPage([bar, field, token], { title: "Manage Supplier Invoices", hash: "#Supplier-manage" });
    });
    afterAll(removePage);
    test.each([true, false])("compact %p", (c) => {
      const view = ui5Look({ compact: c });
      expect(view).toContain("17300001");
      const shown = m("supplier").text(view);
      expect(shown).not.toContain("17300001");
      expect(shown).toContain("Manage Supplier Invoices (#Supplier-manage)");
      expect(shown).toContain('Supplier placeholder="Supplier"');
    });
  });
});

describe("a hidden number stays readable where it names a place", () => {
  test("ids, screens, rows, nodes and ready-made calls", () => {
    const k = m("Plant");
    k.learnView('wnd[0]/usr/ctxtA-WERKS  field  Plant = "1000"  (edit)');
    for (const line of [
      'wnd[0]/usr/subSUB:SAPLMEGUI:1000/txtA-B  field  Text = "x"  (edit)',
      "wnd[0]/usr/subSUB:SAPLMEGUI:1000/btnGO  button  Go",
      "TRANSACTION ZX  PROGRAM SAPLX  SCREEN 1000  SYSTEM XYZ (100)",
      "  row 1000: Item=5",
      "  Folder  {node 1000}",
      'sap_look {"id":"tblT","rows":"1000-1299"}',
      "No control subSUB:SAPLMEGUI:1000/txtA-B on SAPLMEGUI/1000",
      "wnd[0]/usr/tblT  table  1000 rows; columns: A | B",
    ])
      expect(k.text(line)).toBe(line);
    // A value elsewhere, near such words too, is still hidden.
    for (const line of ["Plant 1000 is locked", 'txtA-WERKS=1000', '{"value":"1000"}', "Quantity of 1000 PC", "row 1000,50 is a value", 'x  {"PLANT":"1000"}']) expect({ line, held: /\b1000\b/.test(k.text(line)) }).toEqual({ line, held: false });
  });

  test("a node's key goes when it is the hidden value itself", () => {
    const k = m("Plant");
    const tree = ["wnd[0]/usr/shell  tree  2 nodes shown; columns: Plant | Name", "  1000 | Hamburg  {node 1000}", "  1010 | Berlin  {node 7}"].join("\n");
    expect(k.text(tree).split("\n").slice(1)).toEqual([`  ${MASKED} | Hamburg  {node ${MASKED}}`, `  ${MASKED} | Berlin  {node 7}`]);
  });

  test("in data: places stay, but a name a person chose is no place", () => {
    const k = m("Order");
    k.learn("4500000001");
    const v = "4500000001";
    expect(k.json({ number: v, outputs: { number: v, type: v }, variables: { client: v, at: { value: v } }, action: { do: "open", key: { number: v } } })).toEqual({
      number: v,
      outputs: { number: MASKED, type: MASKED },
      variables: { client: MASKED, at: { value: MASKED } },
      action: { do: "open", key: { number: MASKED } },
    } as never);
  });
});

describe("workflows", () => {
  test("the worker gets the list, readable as the server reads it", () => {
    const list = 'VBAK-NETWR,"Bank, Account"';
    setMasker(m(list));
    const env = workflowEnv(policyFromEnv({ SAP_WRITE: "off" }));
    expect(parseMaskFields(env.SAP_MASK_FIELDS)).toEqual(parseMaskFields(list));
  });

  test("history evidence saved with a workflow", async () => {
    const dir = await tmp("sap-mask-history-");
    const fake = new FakeSap("sapgui");
    const before = process.env.SAP_CODE_TOOLS;
    process.env.SAP_CODE_TOOLS = "on";
    const { server } = createServer({ recordTools: true, code: true, policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [fake], record: recorderOptionsFromEnv({ SAP_RECORD_DIR: dir }, "test"), pollMs: 5, mask: m("ZORD-KUNNR") });
    if (before === undefined) delete process.env.SAP_CODE_TOOLS;
    else process.env.SAP_CODE_TOOLS = before;
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = async (name: string, args: Record<string, unknown>) => ((await client.callTool({ name, arguments: args })) as { content: { text?: string }[] }).content.map((x) => x.text ?? "").join("\n");
    await call("sap_act", { action: { do: "okcode", value: "/nZA01" } });
    await call("sap_act", { action: { do: "set", id: "ctxtZORD-KUNNR", value: "TYPED-4455-Z" } });
    const history = await call("sap_history", {});
    expect(history).not.toContain("TYPED-4455-Z");
    const source = (JSON.parse(history) as { source: Record<string, unknown> }).source;
    const code = `import { expect, test } from "sap-ui-automation/test";\n\ntest("x", async ({ sap }) => {\n  await sap.okcode("/nZA03");\n  await expect(sap).toHaveTransaction("ZA03");\n});\n`;
    const saved = await call("sap_workflow_save", { name: "x", code, workflow: { description: "Shows the order screen", inputs: {}, verifies: "the screen opens" }, source });
    expect(saved).toContain("Saved");
    const file = (await readdir(join(dir, ".workflows"))).find((f) => f.endsWith(".actions.json")) as string;
    const evidence = await readFile(join(dir, ".workflows", file), "utf8");
    expect(evidence).toContain(MASKED);
    expect(evidence).not.toContain("TYPED-4455-Z");
    // Saving a workflow type-checks its code: seconds of CPU, beyond Bun's 5 s when the whole suite runs.
  }, 30_000);
});
