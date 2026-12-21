/**
 * Fiori: the shared contract, then what only this method has: Edit makes a
 * draft on the server (a write, though nothing is saved yet) that Save
 * activates and Discard throws away; and how a test asserts a field.
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/core/action.js";
import { decide, policyFromEnv } from "../../src/core/guard.js";
import { evaluate } from "../../src/record/checks.js";
import { parseScreen } from "../../src/record/screen.js";
import { ExpectError, expect as sdkExpect } from "../../src/sdk/expect.js";
import { connect, Refused } from "../../src/sdk/session.js";
import { contract, surfaceOf } from "./contract.js";
import { fiori, openFiori } from "./methods/fiori.js";
import { ORDER_EN } from "./scenario.js";

contract(fiori);

const press = (id: string) => normalizeAction({ do: "press", id });
const OFF = policyFromEnv({ SAP_WRITE: "off" });

describe("Fiori: draft versus commit", () => {
  test("Edit is a write: it makes a draft on the server, which locks the order", async () => {
    const o = await openFiori(ORDER_EN, "object");
    const a = await o.driver.assess(press("edit"));
    expect(a.risk).toBe("commit");
    expect(a.reason).toContain("creates a draft on the server, which locks the document");
    expect(decide(OFF, press("edit"), a).run).toBe(false);
  });

  test("on a draft the session did not open: Save is a write, and with writes off so are Discard Draft and typing (SAP-164)", async () => {
    const o = await openFiori(ORDER_EN, "draft");
    expect(await o.driver.look({ compact: true })).toContain('DRAFT this page is a draft, kept on the server: it locks the document for other users. Leaving the page keeps it; "Discard Draft" (#discard) deletes it, Save activates it.');
    expect(await o.driver.assess(press("activate"))).toMatchObject({ risk: "commit" });
    // The draft was on screen when the session came: the user's. Discard deletes it, and typing changes it on the server.
    const discard = await o.driver.assess(press("discard"), { writes: "off" });
    expect(discard).toMatchObject({ risk: "commit", reason: expect.stringContaining("deletes a draft this session did not open") });
    expect(decide(OFF, press("discard"), discard).run).toBe(false);
    const set = normalizeAction({ do: "set", id: "soldTo", value: "1001" });
    const typed = await o.driver.assess(set, { writes: "off" });
    expect(typed).toMatchObject({ risk: "commit", reason: expect.stringContaining("changes a draft this session did not open") });
    expect(decide(OFF, set, typed).run).toBe(false);
    // With writes on nothing is refused: both stay as they were judged.
    expect((await o.driver.assess(press("discard"), { writes: "on" })).risk).not.toBe("commit");
    expect((await o.driver.assess(set, { writes: "on" })).risk).not.toBe("commit");
  });

  test("with writes off, the SDK refuses Edit and Save before anything reaches the page, and discards the draft the user opened for it", async () => {
    const object = await openFiori(ORDER_EN, "object");
    const sap = await connect({ surfaces: [surfaceOf("fiori", object)], write: "off", env: {}, timeout: 500 });
    await expect(sap.press("edit")).rejects.toBeInstanceOf(Refused);
    expect(object.sent()).toEqual([]);
    // The user presses Edit, as the hand-over asked: that draft is the session's to fill in and to discard.
    object.world.place = "draft";
    object.world.draw();
    await expect(sap.press("activate")).rejects.toBeInstanceOf(Refused);
    expect(object.sent()).toEqual([]);
    await sap.set("soldTo", "1001");
    await sap.press("discard");
    expect(object.sent()).toContain("click so::Obj--discard");
    expect(await sap.look()).not.toContain("DRAFT");
    await sap.close();

    // A draft found on screen is not the session's: its Discard is refused, and nothing reaches the page.
    const draft = await openFiori(ORDER_EN, "draft");
    const off = await connect({ surfaces: [surfaceOf("fiori", draft)], write: "off", env: {}, timeout: 500 });
    await expect(off.press("discard")).rejects.toBeInstanceOf(Refused);
    expect(draft.sent()).toEqual([]);
    expect(await off.look()).toContain("DRAFT");
    await off.close();
  });

  test("with writes on, Edit makes the draft and Save activates it: the view follows each step", async () => {
    const o = await openFiori(ORDER_EN, "object");
    const sap = await connect({ surfaces: [surfaceOf("fiori", o)], env: {}, timeout: 500 });
    await sap.press("edit");
    expect(await sap.look()).toContain("DRAFT this page is a draft");
    await sap.press("activate");
    const view = await sap.look();
    expect(view).not.toContain("DRAFT");
    expect(view).toContain('TOAST "Sales order 4711 was saved"');
    await sap.close();
  });
});

describe("Fiori: a table whose binding gives no length", () => {
  test("its rows read for a range, and its row count is said to be unknown, not 0 (round 2 of #55)", async () => {
    const o = await openFiori(ORDER_EN, "display");
    o.world.unbound = true;
    o.world.draw();
    const sap = await connect({ surfaces: [surfaceOf("fiori", o)], env: {}, timeout: 100 });
    const grid = sap.grid("items");
    expect(await grid.rowCount()).toBeUndefined();
    expect((await grid.state({ from: 0, to: 2 })).rows.map((r) => r.cells)).toEqual(ORDER_EN.display.items.rows);
    expect(await grid.cell(1, "Quantity")).toBe("1,250.000");
    for (const n of [0, 3]) await expect(sdkExpect(grid).toHaveRowCount(n, { timeout: 100 })).rejects.toThrow("its row count is not known");
    await expect(sdkExpect(grid).not.toHaveRowCount(5, { timeout: 100 })).rejects.toThrow("its row count is not known");
    await sap.close();
  });

  test("a table that gives its count is counted as before", async () => {
    const o = await openFiori(ORDER_EN, "display");
    const sap = await connect({ surfaces: [surfaceOf("fiori", o)], env: {}, timeout: 100 });
    await sdkExpect(sap.grid("items")).toHaveRowCount(3, { timeout: 100 });
    await sdkExpect(sap.grid("items")).not.toHaveRowCount(0, { timeout: 100 });
    await sap.close();
  });
});

describe("Fiori: field assertions", () => {
  const soldTo = ORDER_EN.display.header[1] as { key: string; label: string; value: string };

  test("the agent reads a field's label and value on one line of the view", async () => {
    const o = await openFiori(ORDER_EN, "display");
    expect((await o.driver.look({ compact: true })).split("\n")).toContain(`Input #${soldTo.key} "${soldTo.label}": "${soldTo.value}" (read-only)`);
  });

  test("today an SDK field assertion finds no Fiori field (backlog L3); an assertion on the view's text holds", async () => {
    const o = await openFiori(ORDER_EN, "display");
    const sap = await connect({ surfaces: [surfaceOf("fiori", o)], env: {}, timeout: 100 });
    const e = (await sdkExpect(sap.field(soldTo.key)).toHaveValue(soldTo.value).catch((x: unknown) => x)) as Error;
    expect(e).toBeInstanceOf(ExpectError);
    expect(e.message).toContain("not on the screen");
    await sdkExpect(sap).toContainText(`"${soldTo.label}": value="${soldTo.value}"`);
    await sap.close();
  });

  test("today a recorded field check says the field is not on the screen; a text check holds", async () => {
    const o = await openFiori(ORDER_EN, "display");
    const screen = parseScreen(await o.driver.look({ compact: false }));
    expect(evaluate(screen, { check: "field", id: soldTo.key, op: "equals", value: soldTo.value }, {})).toMatchObject({
      ok: false,
      text: `(${soldTo.key}) is not on the screen; expected it to be "${soldTo.value}"`,
    });
    expect(evaluate(screen, { check: "text", op: "contains", value: `"${soldTo.label}": value="${soldTo.value}"` }, {}).ok).toBe(true);
  });

  test.todo("a field assertion reads a Fiori field by its id (backlog L3: parseScreen reads no Fiori controls)");
});
