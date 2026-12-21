/**
 * SAP-123 (field test 2026-12-14): on S/4, SAP Easy Access is SMEN on Web GUI and SESSION_MANAGER on SAP GUI. A batch
 * expects an okcode to land on the transaction it names, and compared the two literally: "/nSESSION_MANAGER" on Web GUI
 * answered "Action 1: expected transaction SESSION_MANAGER (it is SMEN)", and the agent sent it three times. The home
 * screens (SMEN, SESSION_MANAGER, S000) are one, as the guard already reads them (core/guard.ts sameTransaction).
 * The note for "/nSMEN" sent as "/n" quoted SAP's "Cannot start transaction SMEN": three runs read it as an error.
 * The real server on a fake surface; synthetic screens.
 */
import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { parseBatch, stopAfter } from "../../src/batch.js";
import { homeOkcode, normalizeAction, setAsOkcode } from "../../src/core/action.js";
import { policyFromEnv } from "../../src/core/guard.js";
import type { ParsedScreen } from "../../src/record/screen.js";
import { createServer } from "../../src/server.js";
import { FakeSurface } from "../helpers/fakes.js";

const at = (transaction: string, program = "SAPLSMTR_NAVIGATION", title = "SAP Easy Access"): ParsedScreen => ({ transaction, program, screen: "100", title, windows: [{ id: "wnd[0]", title }] }) as ParsedScreen;
const VA03 = at("VA03", "SAPMV45A", "Display Sales Order: Initial Screen");

describe("a batch's okcode to SAP Easy Access is met by any of its names", () => {
  test("/nSESSION_MANAGER and /nSMEN go on when the header names SMEN, SESSION_MANAGER or S000", () => {
    for (const okcode of ["/nSESSION_MANAGER", "/nSMEN", "/nsmen"])
      for (const there of ["SMEN", "SESSION_MANAGER", "S000"]) {
        const [step] = parseBatch([{ do: "okcode", value: okcode }, { do: "look" }]);
        expect([okcode, there, stopAfter(step!.action, VA03, at(there), step!.expect)]).toEqual([okcode, there, undefined]);
      }
  });
  test("another transaction still ends the batch, and an okcode to a transaction is not met by Easy Access", () => {
    const [home] = parseBatch([{ do: "okcode", value: "/nSESSION_MANAGER" }, { do: "look" }]);
    expect(stopAfter(home!.action, VA03, at("VA03", "SAPMV45A"), home!.expect)).toEqual({ why: "expect", text: "expected transaction SESSION_MANAGER (it is VA03)" });
    const [va03] = parseBatch([{ do: "okcode", value: "/nVA03" }, { do: "look" }]);
    expect(stopAfter(va03!.action, at("SMEN"), at("SESSION_MANAGER"), va03!.expect)).toEqual({ why: "expect", text: "expected transaction VA03 (it is SESSION_MANAGER)" });
    expect(stopAfter(va03!.action, at("SMEN"), at("VA03", "SAPMV45A"), va03!.expect)).toBeUndefined();
  });
});

describe("the note for /nSMEN sent as /n says where it went, without SAP's error", () => {
  test("setAsOkcode", () => {
    const a = homeOkcode(normalizeAction({ do: "okcode", value: "/nSMEN" }), { surface: "webgui", transaction: "VA03" });
    expect(a.value).toBe("/n");
    expect(setAsOkcode(a)).toBe(" (sent as /n, which goes from a transaction to SAP Easy Access)");
    expect(setAsOkcode(a)).not.toContain("Cannot start");
  });
});

describe("Web GUI on S/4 (the server on a fake surface): /nSESSION_MANAGER from a transaction", () => {
  test("lands on Easy Access, which the header names SMEN: the batch goes on, no expectation is unmet", async () => {
    const surface = new FakeSurface("webgui");
    const s = surface.add({ id: "webgui:1", system: "S4H", client: "300", transaction: "VA03" });
    const draw = (tcode: string, program: string, title: string) => {
      s.info.transaction = tcode;
      s.view = [`TRANSACTION ${tcode}  PROGRAM ${program}  SCREEN 100  SYSTEM S4H (300)`, `WINDOW wnd[0]  "${title}"`, "wnd[0]/tbar[0]/okcd  command-field"].join("\n");
      s.fullView = s.view;
    };
    draw("VA03", "SAPMV45A", "Display Sales Order: Initial Screen");
    s.onAct = (a) => {
      if (a.do === "okcode" && /^\/n(SESSION_MANAGER|SMEN)?$/i.test(String(a.value))) draw("SMEN", "SAPLSMTR_NAVIGATION", "SAP Easy Access");
    };
    const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [surface], pollMs: 5 });
    const client = new Client({ name: "test", version: "0" });
    const [x, y] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(x), client.connect(y)]);
    const call = async (args: Record<string, unknown>) => {
      const r = (await client.callTool({ name: "sap_act", arguments: args })) as { isError?: boolean; content: { text?: string }[] };
      return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
    };
    const r = await call({ actions: [{ do: "okcode", value: "/nSESSION_MANAGER" }, { do: "okcode", value: "/nSESSION_MANAGER" }] });
    expect(r.error).toBe(false);
    expect(r.text).not.toContain("expected transaction");
    expect(r.text.split("\n")[0]).toBe("Ran 2 actions.");
    await client.close();
  });
});
