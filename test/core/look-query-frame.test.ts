/**
 * A look query whose text is only on a line kept whatever the query (the status bar, the PAGE or WINDOW line): the
 * answer says so, not "no line matches" above the very line that holds it (bench 2026-12-09, P2P-01 r1: "sbar" after
 * a save in ME51N). Not counted as found: a field searched for goes on to the full view. Synthetic views.
 */
import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { policyFromEnv } from "../../src/core/guard.js";
import { searchView } from "../../src/core/query.js";
import { createServer } from "../../src/server.js";
import { FakeSurface } from "../helpers/fakes.js";

const GUI = [
  "TRANSACTION ZT05  PROGRAM ZPROG  SCREEN 100  SYSTEM XYZ (100)",
  'WINDOW wnd[0]  "Synthetic Delivery"',
  "okcd  command-field",
  'ctxtLIKP-VBELN  field  Delivery = "99999999"  (edit)',
  "btnENTER  button  Continue",
  "sbar  status  E: Delivery 99999999 does not exist",
].join("\n");

describe("searchView: a match only on a frame line", () => {
  test("the status bar: said, with the line; found stays 0", () => {
    for (const q of ["sbar", "status", "does not exist"]) {
      const r = searchView(GUI, q);
      expect(r.found).toBe(0);
      expect(r.text).toStartWith(`QUERY "${q}": only the status bar matches (below); no other line of 3 does; without "query", the whole view.`);
      expect(r.text).toEndWith("sbar  status  E: Delivery 99999999 does not exist");
    }
  });

  test("the WINDOW line, and both views searched", () => {
    expect(searchView(GUI, "Synthetic", { full: true, both: true }).text).toStartWith('QUERY "Synthetic": only the WINDOW line matches (below); no other line of the compact or the full view does;');
  });

  test("a match on a control's line is counted as before; none at all is still no line", () => {
    expect(searchView(GUI, "99999999").text).toStartWith('QUERY "99999999": 1 of 3 lines match');
    expect(searchView(GUI, "nowhere").text).toStartWith('QUERY "nowhere": no line of 3 matches. Try a shorter word');
  });
});

test("sap_look query: a word only in the status bar is said to be there", async () => {
  const gui = new FakeSurface("webgui");
  const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [gui], pollMs: 5 });
  const client = new Client({ name: "test", version: "0" }, { capabilities: {} });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  gui.add({ id: "chrome:1", system: "XYZ", transaction: "ZT05" }, { view: GUI, fullView: GUI });
  const r = (await client.callTool({ name: "sap_look", arguments: { query: "sbar" } })) as { isError?: boolean; content: { text?: string }[] };
  const text = r.content.map((c) => c.text ?? "").join("\n");
  expect(text).toContain('QUERY "sbar": only the status bar matches (below); no other line of the compact or the full view does;');
  expect(text).not.toContain("no line of");
  expect(text).toContain("sbar  status  E: Delivery 99999999 does not exist");
});
