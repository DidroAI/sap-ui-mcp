/**
 * The full view of a Fiori page, cut (bench 2026-12-07: full views of 70-97k characters, "exceeds maximum allowed
 * tokens", then a detour through a saved file): past FULL_CAP characters it ends at a line, and a NOTE names the
 * ids left out around the cut, each read with sap_look "id". Synthetic controls (test/helpers/fiori-fixtures.ts).
 */
import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { policyFromEnv } from "../../src/core/guard.js";
import { cutFull, FULL_CAP } from "../../src/core/reads.js";
import { createServer } from "../../src/server.js";
import { FakeControl } from "../helpers/fiori-fixtures.js";
import { surfaceOf } from "../contract/contract.js";
import { openFiori } from "../contract/methods/fiori.js";
import { ORDER_EN } from "../contract/scenario.js";

describe("cutFull", () => {
  test("a view that fits is given as it is", () => {
    expect(cutFull("a\nb", 10)).toBe("a\nb");
  });
  test("a longer one ends at a line, and names the control the cut is in and the outermost ones after it", () => {
    const view = ["PAGE X", "sap.m.Page id=page", "  sap.m.Text id=t1 text=\"aaaaaaaa\"", "  sap.ui.table.Table id=tbl", "    sap.ui.table.Row id=r1", "    sap.ui.table.Row id=r2", "  sap.m.Text id=t9", "sap.uxap.ObjectPageSection id=sec2", "  sap.m.Text id=t2 text=\"bbbbbbbb\"", "sap.uxap.ObjectPageSection id=sec3", "  sap.m.Text id=t3"].join("\n");
    const out = cutFull(view, 120);
    const lines = out.split("\n");
    expect(lines.at(-2)).toBe("    sap.ui.table.Row id=r1");
    expect(lines.at(-1)).toBe(
      `NOTE the full view has ${view.length} characters, cut after the first ${out.length - lines.at(-1)!.length - 1}: the cut is inside Table tbl: sap_look {"id":"tbl"} reads it whole (a table: add "rows"); after it come 3 more, each read by its id: t9, sec2, sec3.`,
    );
  });
  test("what comes after the cut is named at every level around it, in order; one id is said as one", () => {
    const view = ["PAGE X", "sap.m.Page id=page", "  sap.m.Text id=t1 text=\"aaaaaaaa\"", "  sap.ui.table.Table id=tbl", "    sap.ui.table.Row id=r1", "    sap.ui.table.Row id=r2", "  sap.m.Bar id=footerSave", "    sap.m.Button id=save", "sap.uxap.ObjectPageSection id=sec2"].join("\n");
    expect(cutFull(view, 120)).toEndWith(`the cut is inside Table tbl: sap_look {"id":"tbl"} reads it whole (a table: add "rows"); after it come 2 more, each read by its id: footerSave, sec2.`);
    const one = ["PAGE X", "sap.m.Page id=page", "  sap.m.Text id=t1 text=\"aaaaaaaa\"", "  sap.ui.table.Table id=tbl", "    sap.ui.table.Row id=r1", "    sap.ui.table.Row id=r2", "sap.uxap.ObjectPageSection id=sec2"].join("\n");
    expect(cutFull(one, 120)).toEndWith(`; after it comes one more, read by its id: sec2.`);
  });
});

describe("sap_look full on a Fiori page", () => {
  test("past FULL_CAP characters: cut, with the ids that read the rest", async () => {
    const o = await openFiori(ORDER_EN, "display");
    const controls: FakeControl[] = [];
    for (let i = 0; i < 400; i++) controls.push(new FakeControl({ type: "sap.m.Text", id: `app--text${i}`, props: { text: `Synthetic text number ${i} `.repeat(4) } }));
    o.world.controls = controls;
    o.world.draw = () => {};
    const whole = await o.driver.look({ compact: false });
    expect(whole.length).toBeGreaterThan(FULL_CAP);
    const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [surfaceOf("fiori", o)] });
    const client = new Client({ name: "t", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const r = (await client.callTool({ name: "sap_look", arguments: { full: true } })) as { content: { text?: string }[] };
    const text = r.content.map((c) => c.text ?? "").join("\n");
    expect(text.length).toBeLessThan(FULL_CAP + 2000);
    expect(text).toContain(`NOTE the full view has ${whole.length.toLocaleString("en-US")} characters, cut after`);
    expect(text).toMatch(/after it come \d+ more, each read by its id: app--text\d+/);
  });
});
