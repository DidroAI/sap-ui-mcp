/**
 * SAP-205, review of #243: an action done through a control's API (a combo, a row's navigation, a token) or opening an
 * app by its address sends no mouse or key, yet the page may answer it late as it answers a press. ui5Control and
 * ui5Open mark it as the page's input listeners mark a press, and ui5Idle holds the wait after it (ACT_HOLD_MS). A
 * read marks nothing. Synthetic pages: no SAP data.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { FakeControl, installPage, item, removePage } from "../../helpers/fiori-fixtures.js";
import { ui5Control } from "../../../src/surfaces/fiori/page/control.js";
import { ui5Idle } from "../../../src/surfaces/fiori/page/idle.js";
import { ui5Open } from "../../../src/surfaces/fiori/page/shell.js";

afterAll(removePage);

const g = globalThis as unknown as { __sapMcpInput?: { at: number } };
const markedAt = () => g.__sapMcpInput?.at ?? 0;

function select() {
  const items = [item("01", "Reversal in current period"), item("02", "Reversal in closed period")];
  const c = new FakeControl({ type: "sap.m.Select", id: "app::Reverse--selectReason", isA: ["sap.m.Select"], props: { enabled: true, editable: true }, methods: { getItems: () => items, setSelectedItem: (() => {}) as never } });
  installPage([c]);
  return c;
}

describe("SAP-205: an action through a control's API is held as a press", () => {
  beforeEach(() => {
    delete g.__sapMcpInput;
  });

  test("a combo choice marks the action; the quick look right after is busy", async () => {
    select();
    const t0 = Date.now();
    expect(ui5Control({ handle: "selectReason", op: "combo", value: "01" }).status).toBe("DONE");
    expect(markedAt()).toBeGreaterThanOrEqual(t0);
    expect(await ui5Idle({ timeoutMs: 0, recordReplay: true, quick: true })).toBe("busy");
  });

  test("reads mark nothing: facts, and a combo with no value (the entries listed, nothing chosen)", async () => {
    select();
    expect(ui5Control({ handle: "selectReason", op: "facts" }).status).toBe("FACTS");
    expect(ui5Control({ handle: "selectReason", op: "combo" }).note).toContain("nothing chosen");
    expect(markedAt()).toBe(0);
    expect(await ui5Idle({ timeoutMs: 0, recordReplay: true, quick: true })).not.toBe("busy");
  });

  test("opening an app by its address marks the action; the same address again marks nothing", () => {
    installPage([], { hash: "#Shell-home" });
    (globalThis as unknown as { sap: { ushell: unknown } }).sap.ushell = { Container: {} };
    expect(ui5Open("#Shell-home")).toBe("SAME");
    expect(markedAt()).toBe(0);
    expect(ui5Open("#JournalEntry-manage")).toBe("OK");
    expect(markedAt()).toBeGreaterThan(0);
  });
});
