/**
 * The user's notation (decimal sign, date format): what a screen tells of it, the note on a typed number that reads
 * differently in it, and the NUMBERS line the answers carry (P1): unknown at first, then known for the session and
 * for the sessions of the same logon. Synthetic views; the server on a fake surface.
 */
import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { policyFromEnv } from "../../src/guard/guard.js";
import { dateFormatOf, decimalOf, hasPointOrComma, notationIn, notationNote, withNumbers } from "../../src/core/notation.js";
import { WHOLE_SCREEN } from "../../src/view/views.js";
import { createServer } from "../../src/mcp/server.js";
import { FakeSurface } from "../helpers/fakes.js";
import { notationOfCodes } from "../../src/surfaces/fiori/open.js";

const COMMA = ['wnd[0]/usr/txtNETWR  field  Net value = "1.250,00"  (read-only)', "wnd[0]/usr/tbl  table  rows 3; selected rows 0,7", "  row 0: Item=10; Quantity=1,000"].join("\n");
const POINT = ["wnd[0]/usr/cntlG/shell  grid  2 rows; columns: A=Amount | B=Curr.", "  row 0: 422.94 | USD", "  row 1: 1,193.50 | USD"].join("\n");

test("the screen tells the decimal sign by an amount it shows (ECCSCR-10)", () => {
  expect(decimalOf(COMMA)).toEqual({ sign: ",", example: "1.250,00" });
  expect(decimalOf(POINT)).toEqual({ sign: ".", example: "422.94" });
  // Nothing that is clearly an amount: nothing is said. "selected rows 0,7" and a quantity "1,000" are not evidence.
  expect(decimalOf('wnd[0]/usr/ctxtA  field  Type = "OR"  (edit)\n  row 0: Item=10; Quantity=1,000')).toBeUndefined();
  expect(decimalOf(`${COMMA}\n${POINT}`)).toBeUndefined();
});

test("a typed number that reads differently in the user's notation gets a note", () => {
  expect(notationNote("1.000", COMMA)).toBe('numbers on this screen have a decimal comma, e.g. "1.250,00": if this field is a number, "1.000" is read as 1000');
  expect(notationNote("1.5", COMMA)).toBe('numbers on this screen have a decimal comma, e.g. "1.250,00": if this field is a number, "1.5" is not a number in that notation (1,5 is)');
  expect(notationNote("1,234.50", COMMA)).toContain("(1234,50 is)");
  expect(notationNote("1,000", POINT)).toContain('"1,000" is read as 1000');
  for (const fine of ["1,5", "1.000,00", "1000", "17.11.2026", "M-17", "OR", "10"]) expect(notationNote(fine, COMMA)).toBeUndefined();
  expect(notationNote("1.5", POINT)).toBeUndefined();
  expect(notationNote("1.5", 'wnd[0]/usr/ctxtA  field  Type = "OR"  (edit)')).toBeUndefined();
});

describe("the session's notation, on every answer that shows such a number (P1)", () => {
  const MB51 = [
    "TRANSACTION MB51  PROGRAM RM07DOCS  SCREEN 120",
    'WINDOW wnd[0]  "Material Document List"',
    "cntlGRID1/shell  grid  3 rows; columns: BWART=MvT | MENGE=Qty | MEINS=EUn",
    "  row 0: 561 | 1.000 | PC",
    "  row 1: 561 | 1- | PC",
  ].join("\n");
  test("a number with a point or a comma; not a date, an id or a plain number", () => {
    expect(hasPointOrComma(MB51)).toBe(true);
    expect(hasPointOrComma("  [-] Full | 312,000 | | 100,000  {node 1}")).toBe(true);
    expect(hasPointOrComma('ctxtA  field  Date = "31.03.2015"\n  row 0: 4711 | 10 | PC')).toBe(false);
    expect(hasPointOrComma("usr  list  (cell ids: usr/lbl[col,row]; columns 1,6,11,20)")).toBe(false);
  });
  test("what a screen tells: its NUMBERS line, its amounts, its dates", () => {
    expect(notationIn('NUMBERS 1.234,56  (decimal comma: ...)')).toEqual({ sign: ",", spaced: false, from: "screen" });
    expect(notationIn('~ txtA  field  Net = "87.75"  (read-only)')).toEqual({ sign: ".", spaced: false, from: "screen" });
    expect(notationIn(MB51)).toBeUndefined();
    expect(dateFormatOf('ctxtA  field  Date = "11/23/2026"\n  row 0: 4711 | 03/12/2018')).toBe("MM/DD/YYYY");
    expect(dateFormatOf('ctxtA  field  Date = "23.11.2026"')).toBe("DD.MM.YYYY");
    expect(dateFormatOf("nothing")).toBeUndefined();
  });
  test("a known notation goes under the header; an unknown one says so and where to find it", () => {
    const known = withNumbers(MB51, { sign: ",", date: "DD.MM.YYYY", from: "screen" }).split("\n");
    expect(known[1]).toStartWith('NUMBERS 1.234,56  (decimal comma: "1.000" is one thousand');
    expect(known[1]).toEndWith("; as seen on an earlier screen; dates DD.MM.YYYY)");
    const unknown = withNumbers(MB51, undefined).split("\n");
    expect(unknown[1]).toStartWith("NUMBERS unknown");
    expect(unknown[1]).toContain("SU3");
    // A read of rows has no header: the line comes first. A diff has its CHANGED line.
    expect(withNumbers("cntlGRID1/shell  grid  3 rows\n  row 0: 1.000", { sign: "." }).split("\n")[0]).toStartWith("NUMBERS 1,234.56");
    expect(withNumbers('CHANGED 1 of 9 lines on MB51\n~ txtA  field  Qty = "1.000"', { sign: "," }).split("\n")[1]).toStartWith("NUMBERS 1.234,56");
    // The answer says it already, or shows no such number: left as it is.
    expect(withNumbers(`${MB51}\nNUMBERS 1,234.56  (x)`, { sign: "," })).toBe(`${MB51}\nNUMBERS 1,234.56  (x)`);
    expect(withNumbers("TRANSACTION X\n  row 0: 4711", undefined)).toBe("TRANSACTION X\n  row 0: 4711");
    // A scroll's answer that lists the rows it brought into view, over a screen with no change: its note stays first.
    expect(withNumbers("scrolled GRID1: rows 30 to 49 of 52\nrows now in view:\n  row 30: 1.000\n\nNO CHANGE on VA05 (60 lines, exactly as in your last view).", { sign: "." }).split("\n")[0]).toBe("scrolled GRID1: rows 30 to 49 of 52");
  });
  test("the user's settings in SAP's codes", () => {
    expect(notationOfCodes("X", "2")).toEqual({ sign: ".", date: "MM/DD/YYYY" });
    expect(notationOfCodes(" ", "1")).toEqual({ sign: ",", date: "DD.MM.YYYY" });
    expect(notationOfCodes("Y", null)).toEqual({ sign: ",", spaced: true });
    expect(notationOfCodes(null, null)).toBeUndefined();
  });
});

/** The server on one Web GUI surface, writes off: the NUMBERS line in its answers. */
async function setup() {
  const surface = new FakeSurface("webgui");
  const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [surface], pollMs: 5 });
  const client = new Client({ name: "test", version: "0" }, { capabilities: {} });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { type: string; text?: string }[] };
    return { error: r.isError === true, text: r.content.map((c) => c.text ?? `<${c.type}>`).join("\n") };
  };
  return { surface, call };
}

describe("the NUMBERS line on screens that do not show the notation (P1)", () => {
  const VA03 = 'TRANSACTION VA03  PROGRAM SAPMV45A  SCREEN 4001\nNUMBERS 1.234,56  (decimal comma: "1.000" is one thousand, "1,000" is one, "312,000" is 312)\ntxtVBAK-NETWR  field  Net Value = "1.250,00"  (read-only)\nctxtVBAK-AUDAT  field  Doc. Date = "31.05.2018"  (read-only)';
  const MB51 = 'TRANSACTION MB51  PROGRAM RM07DOCS  SCREEN 120\ncntlGRID1/shell  grid  2 rows; columns: BWART=MvT | MENGE=Qty\n  row 0: 561 | 1.000\n  row 1: 561 | 1-';
  test("unknown at first, and said so; known for the session once a screen showed it", async () => {
    const { surface, call } = await setup();
    const s = surface.add({ id: "chrome:1", system: "ABA", transaction: "MB51" }, { view: MB51 });
    const first = (await call("sap_look")).text.split("\n");
    expect(first[1]).toStartWith("NUMBERS unknown");
    s.view = VA03;
    expect((await call("sap_look")).text).not.toContain("NUMBERS unknown");
    s.view = MB51;
    const later = (await call("sap_look")).text.split("\n");
    expect(later[1]).toBe('NUMBERS 1.234,56  (decimal comma: "1.000" is one thousand, "1,000" is one, "312,000" is 312; as seen on an earlier screen; dates DD.MM.YYYY)');
    // An act's answer that shows such a number says it too, under its header; one that shows none says nothing.
    expect((await call("sap_act", { do: "key", key: 0 })).text).not.toContain("NUMBERS");
    s.onAct = (_a, x) => (x.view = MB51.replace("1.000", "2.000"));
    const acted = (await call("sap_act", { do: "key", key: 0 })).text.split("\n");
    expect(acted[2]).toBe(WHOLE_SCREEN);
    expect(acted[3]).toStartWith("TRANSACTION MB51");
    expect(acted[4]).toStartWith("NUMBERS 1.234,56");
  });
  test("whole once per session, then in brief while it stays the same; a new date format, or another session, whole again", async () => {
    const { surface, call } = await setup();
    const s = surface.add({ id: "chrome:1", system: "ABA", transaction: "MB51" }, { view: VA03.replace(/\nNUMBERS .*\n/, "\n").replace(/\nctxtVBAK-AUDAT.*$/, "") });
    const whole = 'NUMBERS 1.234,56  (decimal comma: "1.000" is one thousand, "1,000" is one, "312,000" is 312; as seen on an earlier screen)';
    expect((await call("sap_look")).text.split("\n")[1]).toBe(whole);
    s.view = MB51;
    expect((await call("sap_look")).text.split("\n")[1]).toBe("NUMBERS 1.234,56  (decimal comma)");
    // An act's answer too: the notation is in it, its examples are not.
    s.onAct = (_a, x) => (x.view = MB51.replace("1.000", "2.000"));
    expect((await call("sap_act", { do: "key", key: 0 })).text.split("\n")[4]).toBe("NUMBERS 1.234,56  (decimal comma)");
    // A date: the notation the session knows has changed, and is said whole.
    s.view = VA03;
    await call("sap_look");
    s.view = MB51;
    expect((await call("sap_look")).text.split("\n")[1]).toBe(`${whole.slice(0, -1)}; dates DD.MM.YYYY)`);
    expect((await call("sap_look")).text.split("\n")[1]).toBe("NUMBERS 1.234,56  (decimal comma; dates DD.MM.YYYY)");
    surface.add({ id: "chrome:2", system: "XYZ", transaction: "MB51" }, { view: VA03.replace(/\nNUMBERS .*\n/, "\n").replace(/\nctxtVBAK-AUDAT.*$/, "") });
    expect((await call("sap_look", { session: "chrome:2" })).text.split("\n")[1]).toBe(whole);
    // The same session id with another logon is a new session: whole again.
    s.info.user = "OTHER";
    s.view = VA03.replace(/\nNUMBERS .*\n/, "\n");
    expect((await call("sap_look", { session: "chrome:1" })).text.split("\n")[1]).toBe(`${whole.slice(0, -1)}; dates DD.MM.YYYY)`);
  });
  test("a session of the same logon (an /o session) takes the notation its sibling learnt; another user's does not", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "ABA", client: "800", user: "U1", transaction: "VA03" }, { view: VA03 });
    expect((await call("sap_look", { session: "chrome:1" })).text).toContain("NUMBERS 1.234,56");
    surface.add({ id: "chrome:2", system: "ABA", client: "800", user: "U1", transaction: "MB51" }, { view: MB51 });
    surface.add({ id: "chrome:3", system: "ABA", client: "800", user: "U2", transaction: "MB51" }, { view: MB51 });
    surface.add({ id: "chrome:4", system: "ABA", client: "900", user: "U1", transaction: "MB51" }, { view: MB51 });
    await call("sap_sessions");
    expect((await call("sap_look", { session: "chrome:2" })).text.split("\n")[1]).toStartWith("NUMBERS 1.234,56  (decimal comma");
    expect((await call("sap_look", { session: "chrome:3" })).text.split("\n")[1]).toStartWith("NUMBERS unknown");
    expect((await call("sap_look", { session: "chrome:4" })).text.split("\n")[1]).toStartWith("NUMBERS unknown");
  });
  test("the user's setting, when the surface reads it, comes first", async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "ABA", transaction: "MB51" }, { view: MB51, notation: { sign: ".", date: "MM/DD/YYYY" } });
    const v = (await call("sap_look")).text.split("\n");
    expect(v[1]).toBe('NUMBERS 1,234.56  (decimal point: "1,000" is one thousand, "1.000" is one; the user\'s setting; dates MM/DD/YYYY)');
  });
});

describe("quantities with three decimals, and tree nodes (MMBE, live 2026-11-25: NUMBERS unknown)", () => {
  test("a comma after grouped thousands is a decimal comma, whatever the decimals", () => {
    expect(decimalOf('x  field  Q = "9.983,000"')?.sign).toBe(",");
    expect(decimalOf('x  field  Q = "9,983.000"')?.sign).toBe(".");
    // Still ambiguous alone: 40,000 and 1.000.
    expect(decimalOf('x  field  Q = "40,000"')).toBeUndefined();
    expect(decimalOf('x  field  Q = "1.000"')).toBeUndefined();
  });
  test("the nodes of a column tree tell it", () => {
    const view = "shell[1]  tree  9 nodes shown; columns: Plant | Unrestricted use\n  [-] Full | 9.983,000  {node 1}\n    0001 Main Store | 9.815,000  {node 5}";
    expect(decimalOf(view)?.sign).toBe(",");
    expect(notationIn(view)?.sign).toBe(",");
  });
  test("linear time on adversarial long lines (CodeQL js/polynomial-redos)", () => {
    const n = 20_000;
    const hostile = [
      `  row 9${"0".repeat(n)}`,
      `  title 9${"0".repeat(n)}`,
      `  row 0: ${" ".repeat(n)}x | ${"  {node ".repeat(n / 10)}x`,
      `  [+] a | ${" ".repeat(n)}x`,
    ].join("\n");
    const t0 = performance.now();
    expect(decimalOf(hostile)).toBeUndefined();
    expect(hasPointOrComma(hostile)).toBe(false);
    expect(performance.now() - t0).toBeLessThan(1000);
  });
});
