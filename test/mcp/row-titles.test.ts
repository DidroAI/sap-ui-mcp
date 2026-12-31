/**
 * What the tools answer with for an ALV grid: its titles under its line, in the rows' shape (view/row-titles.ts),
 * after the masker, which reads a grid's rows right under its line.
 *
 * The screen is synthetic, in the shape of the benchmark's VA05 list (REP-01 on S/4): the first column holds the
 * customer's reference, numbers that look like document numbers; the order is the fourth cell.
 */
import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { policyFromEnv } from "../../src/guard/guard.js";
import { MASKED, maskerFromEnv } from "../../src/mask/mask.js";
import { createServer } from "../../src/mcp/server.js";
import { FakeSurface } from "../helpers/fakes.js";

const COLS = "BSTKD=Customer Reference | AUDAT=Doc. Date | AUART=Sales Doc. Type | VBELN=Sales Document | POSNR=SD Item | KUNNR=Sold-to | MATNR=Material | KWMENG=Order Quantity (Item) | VRKME=Sales Unit | VBAP_NETWR=Net Value (Item) | WAERK=Currency";
const NOTE = "  (each row: Customer Reference | Doc. Date | Sales Doc. Type | Sales Document | SD Item | Sold-to | Material | Order Quantity (Item) | Sales Unit | Net Value (Item) | Currency)";
const rows = (n: number, value = "1,440.00") => Array.from({ length: n }, (_, i) => `  row ${i}: 99000000${10 + i} | 11/06/2018 | ZZ | ${701 + i} | 10 | ZCUST | ZM-${i} | ${i + 2} | PC | ${i === 0 ? value : `${i},080.00`} | USD`);
const list = (n = 3, value?: string) =>
  [
    "TRANSACTION ZT05  PROGRAM ZLIST  SCREEN 500  SYSTEM XYZ (100)",
    `WINDOW wnd[0]  "Synthetic List of Orders (${n} Entries)"`,
    "okcd  command-field",
    "btn[30]  button  Total (Ctrl+F6)",
    `cntlGRID1/shell  grid  ${n} rows; rows can be selected; columns: ${COLS}`,
    ...rows(n, value),
    "mbar  menubar  List {menu[0]}, Edit {menu[1]}, Goto {menu[2]}",
  ].join("\n");
const SELECTION = ["TRANSACTION ZT05  PROGRAM ZSEL  SCREEN 1000  SYSTEM XYZ (100)", 'WINDOW wnd[0]  "Synthetic List of Orders"', 'ctxtZKUNNR-LOW  field  Sold-To Party = ""  (edit)', "btn[8]  button  Execute (F8)"].join("\n");

async function setup(maskFields?: string) {
  const surface = new FakeSurface("webgui");
  const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [surface], code: false, mask: maskerFromEnv({ SAP_MASK_FIELDS: maskFields ?? "" }) });
  const client = new Client({ name: "test", version: "0" }, { capabilities: {} });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { type: string; text?: string }[] };
    return r.content.map((c) => c.text ?? `<${c.type}>`).join("\n").split("\n");
  };
  return { surface, call };
}
const headAt = (lines: string[]) => lines.findIndex((l) => l.includes("  grid  "));

describe("a grid's titles under its line, in every answer that lists its columns", () => {
  test("sap_look: the titles stand between the grid's line and row 0", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "XYZ", transaction: "ZT05" }, { view: list() });
    const out = await call("sap_look");
    const at = headAt(out);
    expect(out.slice(at, at + 3)).toEqual([`cntlGRID1/shell  grid  3 rows; rows can be selected; columns: ${COLS}`, NOTE, rows(3)[0] as string]);
    // Nothing else of the screen changed (the server's own line on how numbers are written aside).
    expect(out.filter((l) => l !== NOTE && !l.startsWith("NUMBERS "))).toEqual(list().split("\n"));
  });
  test("sap_act: the screen an action leads to has them too", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "XYZ", transaction: "ZT05" }, { view: SELECTION, onAct: (_a, x) => void (x.view = list()) });
    await call("sap_look");
    const out = await call("sap_act", { action: { do: "key", key: "F8" } });
    const at = headAt(out);
    expect(out[at + 1]).toBe(NOTE);
    expect(out[at + 2]).toBe(rows(3)[0] as string);
  });
  test("the next answer of the same screen says the columns as listed before, and the titles not again", async () => {
    const { surface, call } = await setup();
    // A longer list, so that the change is worth a diff.
    const s = surface.add({ id: "chrome:1", system: "XYZ", transaction: "ZT05" }, { view: list(12) });
    expect(await call("sap_look")).toContain(NOTE);
    s.onAct = (_a, x) => void (x.view = list(12, "9,999.00"));
    const out = await call("sap_act", { action: { do: "press", id: "btn[30]" } });
    expect(out.join("\n")).toContain("9,999.00");
    expect(out).not.toContain(NOTE);
    expect(out.some((l) => l.includes("(each row:"))).toBe(false);
  });
});

describe("with SAP_MASK_FIELDS, the titles come after the masker", () => {
  test("a listed column's cells are hidden in every row, and the titles still stand under the grid's line", async () => {
    const { surface, call } = await setup("Net Value (Item)");
    surface.add({ id: "chrome:1", system: "XYZ", transaction: "ZT05" }, { view: list() });
    const out = await call("sap_look");
    const at = headAt(out);
    expect(out[at + 1]).toBe(NOTE);
    expect(out[at + 2]).toBe(`  row 0: 9900000010 | 11/06/2018 | ZZ | 701 | 10 | ZCUST | ZM-0 | 2 | PC | ${MASKED} | USD`);
    expect(out[at + 3]).toBe(`  row 1: 9900000011 | 11/06/2018 | ZZ | 702 | 10 | ZCUST | ZM-1 | 3 | PC | ${MASKED} | USD`);
    expect(out.join("\n")).not.toMatch(/1,440\.00|1,080\.00|2,080\.00/);
  });
  test("the first column listed: its numbers are in no line of the answer", async () => {
    const { surface, call } = await setup("Customer Reference");
    surface.add({ id: "chrome:1", system: "XYZ", transaction: "ZT05" }, { view: list() });
    const out = await call("sap_look");
    expect(out).toContain(NOTE);
    expect(out.join("\n")).not.toContain("99000000");
    expect(out.filter((l) => l.startsWith("  row ")).every((l) => l.includes(`: ${MASKED} | 11/06/2018 | ZZ | 70`))).toBe(true);
  });
});
