/**
 * SAP_WRITE_SYSTEMS (GitHub #301): writes run only on the systems it names; on every other system a write is refused
 * and handed over exactly as with SAP_WRITE=off. It only narrows: SAP_WRITE=off holds everywhere, no list changes
 * nothing, reads run everywhere, and a session whose system cannot be read is not listed. Two-way on every surface
 * (SAP GUI scripting, Web GUI, Fiori, Web Dynpro, DIAG), through the MCP server, a batch, the SDK, replay, the ledger.
 * Synthetic systems and hosts only.
 */
import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { decide, policyFromEnv, policyOn, preparedStep, systemRefusal, unlistedWriteSystem, writesOn } from "../../src/guard/guard.js";
import { Registry } from "../../src/session/registry.js";
import type { Action, Assessment, SessionInfo, SurfaceName } from "../../src/core/types.js";
import { pageIdentity } from "../../src/surfaces/webgui/index.js";
import { openTestPage } from "../helpers/shared-chrome.js";
import { Ledger, type LedgerEntry } from "../../src/act/ledger.js";
import { writeMode } from "../../src/cli/route.js";
import { parseTest } from "../../src/view/format.js";
import { recorderOptionsFromEnv } from "../../src/record/recorder.js";
import { replay } from "../../src/record/replay.js";
import { connect, policyOf } from "../../src/sdk/index.js";
import { createServer } from "../../src/mcp/server.js";
import { FakeSurface } from "../helpers/fakes.js";
import { FakeSap } from "../helpers/record-fakes.js";
import { tempDirs } from "../helpers/tmp.js";
import { sessionOf, targetApp } from "../../src/surfaces/fiori/session.js";
import { extractFacts } from "../../src/surfaces/webgui/page/control.js";
import { sessionLine, writeRule, writesLine } from "../../src/mcp/texts.js";
import { panelPolicy } from "../../src/mcp/options.js";

const tmp = tempDirs();
const FLP = "https://flp.example.com";
const SAVE: Assessment = { risk: "commit", reason: "key 11: Save (Ctrl+S)" };
/** Save (key 11) may write; anything else navigates. */
const assess = (a: Action): Assessment => (a.do === "key" && Number(a.key) === 11 ? SAVE : { risk: "navigate", reason: a.do });
const listed = policyFromEnv({ SAP_WRITE_SYSTEMS: "SBX/100" });
const session = (over: Partial<SessionInfo> = {}): SessionInfo => ({ id: "s:1", surface: "sapgui", where: "fake", ...over });

describe("the setting", () => {
  test("entries as SAP_ALLOW_SYSTEMS writes them: upper case, an origin as scheme, host and port", () => {
    expect(policyFromEnv({ SAP_WRITE_SYSTEMS: "sbx/100, dev origin:HTTPS://Flp.Example.COM:443" }).writeSystems).toEqual(["SBX/100", "DEV", `origin:${FLP}`]);
  });
  test("unset or empty: no list, and the policy is the one without it", () => {
    for (const v of [undefined, "", "  ", ","]) expect(policyFromEnv({ SAP_WRITE_SYSTEMS: v })).toEqual(policyFromEnv({}));
    expect(policyFromEnv({}).writeSystems).toBeUndefined();
  });
  test('"SBX 100" (a space for the slash) is refused, not read as every client of SBX', () => {
    expect(() => policyFromEnv({ SAP_WRITE_SYSTEMS: "SBX 100" })).toThrow('SAP_WRITE_SYSTEMS: "100" is a client, not a system: write the system and its client together, as ABA/100.');
    expect(() => policyFromEnv({ SAP_ALLOW_SYSTEMS: "SBX, 100" })).toThrow("SAP_ALLOW_SYSTEMS");
  });
  test("a malformed entry stops the server at start, naming the variable", () => {
    expect(() => policyFromEnv({ SAP_WRITE_SYSTEMS: "SBX*" })).toThrow('SAP_WRITE_SYSTEMS: "SBX*" is not a system');
    expect(() => policyFromEnv({ SAP_WRITE_SYSTEMS: "origin:https://flp.example.com/cp.portal" })).toThrow("SAP_WRITE_SYSTEMS");
  });
  test("with SAP_ALLOW_SYSTEMS set, it must lie inside it; otherwise the server does not start", () => {
    expect(policyFromEnv({ SAP_ALLOW_SYSTEMS: "SBX", SAP_WRITE_SYSTEMS: "SBX/100" }).writeSystems).toEqual(["SBX/100"]);
    expect(policyFromEnv({ SAP_ALLOW_SYSTEMS: `SBX/100,origin:${FLP}`, SAP_WRITE_SYSTEMS: `SBX/100,origin:${FLP}` }).writeSystems).toEqual(["SBX/100", `origin:${FLP}`]);
    expect(() => policyFromEnv({ SAP_ALLOW_SYSTEMS: "SBX", SAP_WRITE_SYSTEMS: "PRD" })).toThrow('SAP_WRITE_SYSTEMS: "PRD" is not inside SAP_ALLOW_SYSTEMS (SBX): the server never works there.');
    // Every client of SBX is more than client 100.
    expect(() => policyFromEnv({ SAP_ALLOW_SYSTEMS: "SBX/100", SAP_WRITE_SYSTEMS: "SBX" })).toThrow('SAP_WRITE_SYSTEMS: "SBX" names every client of SBX, but SAP_ALLOW_SYSTEMS allows only SBX/100. Write those clients (SBX/<client>), or add SBX to SAP_ALLOW_SYSTEMS.');
    expect(() => policyFromEnv({ SAP_ALLOW_SYSTEMS: "SBX/100", SAP_WRITE_SYSTEMS: `origin:${FLP}` })).toThrow("is not inside SAP_ALLOW_SYSTEMS");
  });
  test("SAP_WRITE=off (and confirm, which reads as off) keeps writes off everywhere, the list or not", () => {
    for (const w of ["off", "confirm"]) {
      const p = policyFromEnv({ SAP_WRITE: w, SAP_WRITE_SYSTEMS: "SBX/100" });
      expect(writesOn(p, session({ system: "SBX", client: "100" }))).toBe("off");
      expect(policyOn(p, session({ system: "SBX", client: "100" }))).toBe(p);
    }
  });
});

describe("which sessions it names (fail closed)", () => {
  const all = policyFromEnv({ SAP_WRITE_SYSTEMS: `SBX,DEV/200,origin:${FLP}` });
  test("a system alone names every client; a system and client only that client; a session that shows no client is not in a client entry", () => {
    expect(unlistedWriteSystem(all, session({ system: "SBX", client: "300" }))).toBeUndefined();
    expect(unlistedWriteSystem(all, session({ system: "sbx" }))).toBeUndefined();
    expect(unlistedWriteSystem(all, session({ system: "DEV", client: "200" }))).toBeUndefined();
    expect(unlistedWriteSystem(all, session({ system: "DEV", client: "100" }))).toBe("DEV/100");
    expect(unlistedWriteSystem(all, session({ system: "DEV" }))).toBe("DEV (the server cannot read its client)");
    expect(unlistedWriteSystem(all, session({ system: "PRD", client: "100" }))).toBe("PRD/100");
  });
  test("a session whose system the server cannot read is not listed", () => {
    expect(unlistedWriteSystem(all, session())).toBe("a system the server cannot read");
    expect(unlistedWriteSystem(all, session({ system: "  " }))).toBe("a system the server cannot read");
  });
  test("a launchpad that names no system: only by an origin entry of exactly its origin, as in SAP_ALLOW_SYSTEMS", () => {
    expect(unlistedWriteSystem(all, session({ surface: "fiori", url: `${FLP}/cp.portal/site` }))).toBeUndefined();
    expect(unlistedWriteSystem(all, session({ surface: "fiori", url: "https://flp.example.com:8443/x" }))).toBe("https://flp.example.com:8443 (SAP names no system there)");
    expect(unlistedWriteSystem(all, session({ surface: "fiori", url: "http://flp.example.com/x" }))).toBe("http://flp.example.com (SAP names no system there)");
  });
  test("a Web GUI or Web Dynpro tab that names no system (its logon page, still loading) is not listed by its origin", () => {
    for (const surface of ["webgui", "webdynpro"] as const) expect(unlistedWriteSystem(all, session({ surface, url: `${FLP}/sap/bc/gui/sap/its/webgui` }))).toBe("a system the server cannot read");
  });
  test("a tab that names its system is judged by its system only, at a listed origin too", () => {
    expect(unlistedWriteSystem(all, session({ surface: "webgui", system: "PRD", client: "100", url: `${FLP}/x` }))).toBe("PRD/100");
  });
  test("each app inside a launchpad tab is judged too; one that could not be read is not listed", () => {
    const flp = (inner: NonNullable<SessionInfo["inner"]>, over: Partial<SessionInfo> = {}) => session({ surface: "fiori", url: `${FLP}/cp.portal/site`, inner, ...over });
    expect(unlistedWriteSystem(all, flp([{ system: "SBX", client: "100" }, { origin: FLP }]))).toBeUndefined();
    expect(unlistedWriteSystem(all, flp([{ system: "PRD", client: "100" }]))).toBe("PRD/100, which the app in this launchpad tab runs on");
    expect(unlistedWriteSystem(all, flp([{ origin: "https://apps.example.com" }]))).toBe("https://apps.example.com (SAP names no system there), which the app in this launchpad tab runs on");
    expect(unlistedWriteSystem(all, flp([{}]))).toBe("a system the server cannot read, which the app in this launchpad tab runs on");
    // A launchpad that names a listed system, with a Web GUI app on a back end the list leaves out (a hub).
    expect(unlistedWriteSystem(all, flp([{ system: "PRD", client: "100" }], { system: "SBX", client: "100" }))).toBe("PRD/100, which the app in this launchpad tab runs on");
  });
  test("a frame the server does not read, and a system alias, are not listed; SAP_ALLOW_SYSTEMS leaves them out as before", () => {
    const flp = (inner: NonNullable<SessionInfo["inner"]>) => session({ surface: "fiori", system: "SBX", client: "100", url: `${FLP}/x`, inner });
    expect(unlistedWriteSystem(all, flp([{ origin: "https://prd.example.com", unread: true }]))).toBe("https://prd.example.com (a page the server does not read), which the app in this launchpad tab runs on");
    expect(unlistedWriteSystem(all, flp([{ origin: FLP, unread: true }]))).toBeUndefined();
    expect(unlistedWriteSystem(all, flp([{ alias: "PRD", unread: true }]))).toBe("the system alias PRD (sap-system), which no entry can name, which the app in this launchpad tab runs on");
    // The systems the server may touch: a launchpad that names none, with such apps inside, is judged as before.
    const allow = policyFromEnv({ SAP_ALLOW_SYSTEMS: `origin:${FLP}` });
    expect(systemRefusal(allow, session({ surface: "fiori", url: `${FLP}/x`, inner: [{ origin: "https://prd.example.com", unread: true }, { alias: "PRD", unread: true }] }))).toBeUndefined();
  });
  test("where a launchpad address goes (targetApp): an alias, another origin, not known; LOCAL and its own origin are the launchpad's", () => {
    const page = `${FLP}/sap/bc/ui2/flp?sap-client=100#Shell-home`;
    expect(targetApp("#SalesOrder-manage?sap-system=prd", page)).toEqual({ alias: "PRD", unread: true });
    expect(targetApp("/sap/bc/gui/sap/its/webgui;?%7etransaction=VA02&sap-system=LOCAL", page)).toBeUndefined();
    expect(targetApp("/sap/bc/ui5_ui5/sap/sd_so_manages1/~C6~5?sap-xapp-state=X", page)).toBeUndefined();
    expect(targetApp("https://prd.example.com/sap/bc/gui/sap/its/webgui?~transaction=*VA02", page)).toEqual({ origin: "https://prd.example.com" });
    expect(targetApp(null, page)).toEqual({});
    // The tab's own address: an app the launchpad started on a system alias.
    const info = { ui5: true, launchpad: true, title: "Sales", sources: {}, system: "SBX", client: "100" } as Parameters<typeof sessionOf>[2];
    expect(sessionOf({ id: "1", title: "Sales", url: `${FLP}/x#SalesOrder-manage?sap-system=PRD` }, 0, info, undefined, undefined, undefined, true).inner).toEqual([{ alias: "PRD", unread: true }]);
    expect(sessionOf({ id: "1", title: "Sales", url: `${FLP}/x#SalesOrder-manage?sap-system=PRD` }, 0, info).inner).toBeUndefined();
  });
  test("an open on a listed launchpad that writes on another system is refused there; one that stays runs", () => {
    const sbx = policyOn(listed, session({ surface: "fiori", system: "SBX", client: "100", url: `${FLP}/x` }));
    const open = { do: "open", app: "#SalesOrder-change" } as Action;
    const writes: Assessment = { risk: "commit", reason: "open #SalesOrder-change: the launchpad starts it in edit mode", refusal: "open #SalesOrder-change was not run: it starts in edit mode." };
    const r = decide(sbx, open, { ...writes, writesTo: { origin: "https://prd.example.com" } }, false, "fiori", "tab");
    expect(r.run).toBe(false);
    expect(!r.run && r.refused).toContain("SAP_WRITE_SYSTEMS allows writes only on SBX/100");
    expect(decide(sbx, open, { ...writes, writesTo: { alias: "PRD", unread: true } }, false, "fiori", "tab").run).toBe(false);
    expect(decide(sbx, open, { ...writes, writesTo: {} }, false, "fiori", "tab").run).toBe(false);
    expect(decide(sbx, open, writes, false, "fiori", "tab").run).toBe(true);
    // Reads go anywhere.
    expect(decide(sbx, open, { risk: "navigate", reason: "open", writesTo: { alias: "PRD", unread: true } }, false, "fiori", "tab").run).toBe(true);
  });
  test("Web GUI's identity: a cookie of another system gives no client to a page that names its system", () => {
    const url = new URL("https://sap.example.com/sap/bc/gui/sap/its/webgui");
    expect(pageIdentity({ system: "SBX" }, { system: "PRD", client: "100" }, url)).toEqual({ system: "SBX" });
    expect(pageIdentity({ system: "SBX" }, { system: "SBX", client: "100" }, url)).toEqual({ system: "SBX", client: "100" });
    expect(pageIdentity(undefined, { system: "PRD", client: "100" }, url)).toEqual({ system: "PRD", client: "100" });
    expect(pageIdentity({ system: "SBX" }, { system: "PRD", client: "200" }, new URL(`${url}?sap-client=100`))).toEqual({ system: "SBX", client: "100" });
  });
  test.skipIf(!process.env.SAP_TEST_CHROME)("Web GUI's identity: the status bar's message is no system of the session (S/4HANA 2025 status bar)", async () => {
    const { context, page } = await openTestPage();
    try {
      await page.setContent(`<html><body><input id="ToolbarOkCode" lsdata="{0:'x'}"><div id="msgarea"><div id="wnd[0]/sbar_msg"><span ct="TV">Material SBX (100) does not exist</span></div><span ct="TV">PRD (300)</span></div></body></html>`);
      expect(await page.evaluate(extractFacts)).toMatchObject({ system: "PRD", client: "300" });
      await page.setContent(`<html><body><input id="ToolbarOkCode" lsdata="{0:'x'}"><div id="msgarea"><div id="wnd[0]/sbar_msg"><span ct="TV">Material SBX (100) does not exist</span></div></div></body></html>`);
      expect(await page.evaluate(extractFacts)).toMatchObject({ system: "", client: "" });
    } finally {
      await context.close();
    }
  });
  test("with writeSystems set, a launchpad that names its system keeps the systems of its apps (FioriDriver.readsInner)", () => {
    const info = { ui5: true, launchpad: true, title: "Home", sources: {}, system: "SBX", client: "100" } as Parameters<typeof sessionOf>[2];
    const inner = [{ system: "PRD", client: "100" }];
    expect(sessionOf({ id: "1", title: "Home", url: `${FLP}/x#Shell-home` }, 0, info, undefined, undefined, inner).inner).toBeUndefined();
    expect(sessionOf({ id: "1", title: "Home", url: `${FLP}/x#Shell-home` }, 0, info, undefined, undefined, inner, true).inner).toEqual(inner);
  });
  test("the registry has the Fiori drivers read them only while the list is set", async () => {
    for (const [env, reads] of [[{}, false], [{ SAP_WRITE_SYSTEMS: "SBX" }, true]] as const) {
      const fiori = new FakeSurface("fiori");
      fiori.add({ id: "chrome:1", system: "SBX", client: "100" });
      const open = fiori.open.bind(fiori);
      fiori.open = async (i) => Object.assign(await open(i), { readsInner: false });
      const r = new Registry([fiori], policyFromEnv(env));
      const { driver } = await r.session("chrome:1");
      expect((driver as unknown as { readsInner: boolean }).readsInner).toBe(reads);
    }
  });
});

describe("decide on a session the list leaves out: as with SAP_WRITE=off", () => {
  const off = policyFromEnv({ SAP_WRITE: "off" });
  const prd = policyOn(listed, session({ system: "PRD", client: "100" }));
  const sbx = policyOn(listed, session({ system: "SBX", client: "100" }));
  const cases: [Action, Assessment][] = [
    [{ do: "key", key: 11 }, SAVE],
    [{ do: "press", id: "btn[0]" }, { risk: "commit", reason: 'button "OK" is not known to be safe' }],
    [{ do: "key", key: 11 }, { ...SAVE, editing: false }],
    [{ do: "key", key: 11 }, { ...SAVE, popup: "Save changes?" }],
    [{ do: "key", key: 99 }, { risk: "commit", reason: "key 99 has no button, so what it does is unknown" }],
    [{ do: "okcode", value: "/h" }, { risk: "navigate", reason: "/h", refusal: "/h starts the ABAP debugger." }],
    [{ do: "set", id: "ctxtA", value: "1" }, { risk: "navigate", reason: "set" }],
    [{ do: "key", key: 0 }, { risk: "read", reason: "Enter" }],
    [{ do: "okcode", value: "/nex" }, { risk: "commit", reason: "/nex ends the logon", closes: true }],
  ];
  test("the same verdict as writes off for every kind of action, on every surface, seen or not, first or again", () => {
    for (const [action, a] of cases)
      for (const surface of [false, "fiori", "webdynpro"] as const)
        for (const visible of [undefined, "window", "tab"] as const)
          for (const again of [false, true]) expect([action, a.reason, surface, visible, again, decide(prd, action, a, again, surface, visible).run]).toEqual([action, a.reason, surface, visible, again, decide(off, action, a, again, surface, visible).run]);
  });
  test("the text: writes are off on this system, allowed only on the listed ones, and the hand-over of writes off", () => {
    const r = decide(prd, { do: "key", key: 11 }, SAVE, false, false, "window");
    const w = decide(off, { do: "key", key: 11 }, SAVE, false, false, "window");
    if (r.run || w.run) throw new Error("ran");
    expect(r.refused).toStartWith("this action may write to SAP (key 11: Save (Ctrl+S)) and writes are off on PRD/100.");
    expect(r.refused).toEndWith("SAP_WRITE_SYSTEMS allows writes only on SBX/100; only the user can change it.");
    // The hand-over between the two is that of writes off, word for word.
    const body = (t: string) => t.replace(/^this action may write to SAP \([^)]*\)\) and writes are off( on PRD\/100)?\./, "").replace(/ (Only the user can allow writes \(SAP_WRITE=on\)|SAP_WRITE_SYSTEMS allows writes only on SBX\/100; only the user can change it)\.$/, "");
    expect(body(r.refused)).toBe(body(w.refused));
    expect(r.refused).toContain('stop and ask the user to press "Save (Ctrl+S)" in their SAP window');
  });
  test("a listed session runs the write; reads run on every session", () => {
    expect(decide(sbx, { do: "key", key: 11 }, SAVE).run).toBe(true);
    for (const p of [prd, sbx]) {
      expect(decide(p, { do: "set", id: "ctxtA", value: "1" }, { risk: "navigate", reason: "set" }).run).toBe(true);
      expect(decide(p, { do: "key", key: 0 }, { risk: "read", reason: "Enter" }).run).toBe(true);
    }
  });
  test("fail closed: a policy with a write list that was not judged on its session (policyOn) runs no write", () => {
    expect(decide(listed, { do: "key", key: 11 }, SAVE).run).toBe(false);
    expect(decide({ ...sbx }, { do: "key", key: 11 }, SAVE).run).toBe(false);
    const r = decide(listed, { do: "key", key: 11 }, SAVE);
    expect(!r.run && r.refused).toContain("writes are off on a session the server did not check");
    // Reads still run, and without a list nothing changes.
    expect(decide(listed, { do: "key", key: 0 }, { risk: "read", reason: "Enter" }).run).toBe(true);
    expect(decide(policyFromEnv({}), { do: "key", key: 11 }, SAVE).run).toBe(true);
  });
  test("PREPARED: a replay's write on a session the list leaves out is handed to the person; on a listed one it runs", () => {
    expect(preparedStep(prd, { do: "key", key: 11 }, SAVE)).toBe('press "Save (Ctrl+S)"');
    expect(preparedStep(sbx, { do: "key", key: 11 }, SAVE)).toBeUndefined();
  });
});

describe("where the setting is said", () => {
  test("the first answer, the instructions, the tool description and the side panel name the systems", () => {
    expect(writesLine(listed)).toBe("WRITES on only on SBX/100 (SAP_WRITE_SYSTEMS): actions that may save, post or delete run there; on any other system they are refused and the user saves.");
    expect(writeRule(listed)).toContain("runs only on SBX/100 (SAP_WRITE_SYSTEMS); on any other system it is refused. Follow the refusal");
    expect(panelPolicy(listed)).toMatchObject({ write: "listed", writeSystems: ["SBX/100"] });
    // Unchanged without the list, and with writes off.
    expect(writesLine(policyFromEnv({}))).toBe("WRITES on (SAP_WRITE=on): actions that may save, post or delete run.");
    expect(writesLine(policyFromEnv({ SAP_WRITE: "off", SAP_WRITE_SYSTEMS: "SBX" }))).toStartWith("WRITES off (SAP_WRITE=off)");
    expect(panelPolicy(policyFromEnv({}))).toEqual({ write: "on", systems: [], transactions: [], blocked: [], logoff: false });
    expect(panelPolicy(policyFromEnv({ SAP_WRITE: "off", SAP_WRITE_SYSTEMS: "SBX" })).write).toBe("off");
  });
  test("sap_sessions marks a session the list leaves out", () => {
    expect(sessionLine(session({ system: "PRD", client: "100" }), 0, false, listed)).toEndWith("writes off (not in SAP_WRITE_SYSTEMS)");
    expect(sessionLine(session({ system: "SBX", client: "100" }), 0, false, listed)).not.toContain("writes off");
    expect(sessionLine(session({ system: "PRD", client: "100" }), 0, false, policyFromEnv({}))).not.toContain("writes off");
  });
  test("doctor: the systems, that SAP_WRITE=off overrides them, and a list the server does not start with", () => {
    expect(writeMode(undefined, { SAP_WRITE_SYSTEMS: "SBX/100" }).text).toBe("on only on SBX/100 (SAP_WRITE_SYSTEMS); off on every other system (SAP_WRITE=off for read-only everywhere)");
    expect(writeMode("on", { SAP_WRITE_SYSTEMS: "SBX/100" }).text).toBe("on only on SBX/100 (SAP_WRITE_SYSTEMS); off on every other system");
    expect(writeMode("off", { SAP_WRITE_SYSTEMS: "SBX/100" }).text).toBe("off (SAP_WRITE=off): read-only; SAP_WRITE_SYSTEMS has no effect");
    expect(writeMode("on", { SAP_WRITE_SYSTEMS: "PRD", SAP_ALLOW_SYSTEMS: "SBX" })).toMatchObject({ ok: false });
    expect(writeMode("on").text).toBe("on (SAP_WRITE=on)");
  });
});

/** The MCP server on fake surfaces of one kind, writes as `env` says; the ledger in a folder of its own. */
async function served(name: SurfaceName, env: Record<string, string>, method?: string) {
  const surface = new FakeSurface(name, method);
  const dir = await tmp("sap-write-systems-");
  const ledger = new Ledger(dir, "mcp", () => new Date("2026-12-23T10:00:00Z"));
  const { server } = createServer({ policy: policyFromEnv(env), surfaces: [surface], pollMs: 5, ledger, sayWrites: true });
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (tool: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name: tool, arguments: args })) as { isError?: boolean; content: { text?: string }[] };
    return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
  };
  const entries = async (): Promise<LedgerEntry[]> =>
    (await readFile(join(dir, "2026-12-23.jsonl"), "utf8").catch(() => ""))
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as LedgerEntry);
  return { surface, call, entries };
}

const SURFACES: [string, SurfaceName, string | undefined][] = [
  ["SAP GUI scripting", "sapgui", undefined],
  ["DIAG", "sapgui", "diag"],
  ["Web GUI", "webgui", undefined],
  ["Fiori", "fiori", undefined],
  ["Web Dynpro", "webdynpro", undefined],
];

describe.each(SURFACES)("%s, through sap_act", (_label, name, method) => {
  const add = (surface: FakeSurface, id: string, over: Partial<SessionInfo>) => surface.add({ id, transaction: "VA02", ...(name === "sapgui" ? {} : { url: "https://sap.example.com/x" }), ...over }, { assess });

  test("two-way: a write runs on the listed system, is refused on another and on one whose system is unknown; reads run on all", async () => {
    const s = await served(name, { SAP_WRITE: "on", SAP_WRITE_SYSTEMS: "SBX/100" }, method);
    add(s.surface, "s:sbx", { system: "SBX", client: "100" });
    add(s.surface, "s:prd", { system: "PRD", client: "100" });
    add(s.surface, "s:sbx200", { system: "SBX", client: "200" });
    add(s.surface, "s:unknown", {});
    // The first answer says the setting.
    const first = await s.call("sap_sessions");
    expect(first.text.split("\n")[0]).toStartWith("WRITES on only on SBX/100 (SAP_WRITE_SYSTEMS)");
    const save = { do: "key", key: 11 };
    for (const id of ["s:prd", "s:sbx200", "s:unknown"]) {
      const r = await s.call("sap_act", { session: id, ...save });
      expect([id, r.error]).toEqual([id, true]);
      expect(r.text).toStartWith("Refused: this action may write to SAP (key 11: Save (Ctrl+S)) and writes are off on ");
      expect(r.text).toContain("SAP_WRITE_SYSTEMS allows writes only on SBX/100");
      // Handed over: the control the user presses.
      expect(r.text).toContain('"Save (Ctrl+S)"');
      // Reads and input still run there.
      expect((await s.call("sap_act", { session: id, do: "set", id: "ctxtA", value: "1" })).error).toBe(false);
    }
    expect(s.surface.acts().some((a) => a.do === "key")).toBe(false);
    const ok = await s.call("sap_act", { session: "s:sbx", ...save });
    expect(ok.error).toBe(false);
    expect(s.surface.acts().filter((a) => a.do === "key")).toEqual([{ do: "key", key: 11 }]);
    // The ledger: each entry with the write setting on its session.
    const e = await s.entries();
    const by = (outcome: string, session: string) => e.find((x) => x.outcome === outcome && x.session === session && x.action.do === "key");
    expect(by("refused", "s:prd")?.write).toBe("off");
    expect(by("refused", "s:unknown")?.write).toBe("off");
    expect(by("ran", "s:sbx")?.write).toBe("on");
  });

  test("SAP_WRITE=off with the list set still refuses on every system, the listed one too", async () => {
    const s = await served(name, { SAP_WRITE: "off", SAP_WRITE_SYSTEMS: "SBX/100" }, method);
    add(s.surface, "s:sbx", { system: "SBX", client: "100" });
    add(s.surface, "s:prd", { system: "PRD", client: "100" });
    for (const id of ["s:sbx", "s:prd"]) {
      const r = await s.call("sap_act", { session: id, do: "key", key: 11 });
      expect(r.error).toBe(true);
      expect(r.text).toContain("writes are off.");
      expect(r.text).not.toContain("SAP_WRITE_SYSTEMS");
    }
    expect(s.surface.acts()).toEqual([]);
  });

  test("without the list nothing changes: the write runs on any system", async () => {
    const s = await served(name, { SAP_WRITE: "on" }, method);
    add(s.surface, "s:prd", { system: "PRD", client: "100" });
    add(s.surface, "s:unknown", {});
    for (const id of ["s:prd", "s:unknown"]) expect((await s.call("sap_act", { session: id, do: "key", key: 11 })).error).toBe(false);
    expect(s.surface.acts().filter((a) => a.do === "key").length).toBe(2);
  });

  test("a batch: the steps before the write run, the write on a system the list leaves out does not", async () => {
    const s = await served(name, { SAP_WRITE: "on", SAP_WRITE_SYSTEMS: "SBX/100" }, method);
    add(s.surface, "s:prd", { system: "PRD", client: "100" });
    const r = await s.call("sap_act", { session: "s:prd", actions: [{ do: "set", id: "ctxtA", value: "1" }, { do: "key", key: 11 }, { do: "set", id: "ctxtB", value: "2" }] });
    expect(r.error).toBe(true);
    expect(r.text).toContain(`action 2 (${JSON.stringify({ do: "key", key: 11 })}) was refused: this action may write to SAP`);
    expect(r.text).toContain("writes are off on PRD/100");
    expect(s.surface.acts()).toEqual([{ do: "set", id: "ctxtA", value: "1" }]);
  });

  test("a session that moves to another system is judged on the system it is on now", async () => {
    const s = await served(name, { SAP_WRITE: "on", SAP_WRITE_SYSTEMS: "SBX/100" }, method);
    const one = add(s.surface, "s:1", { system: "SBX", client: "100" });
    expect((await s.call("sap_act", { session: "s:1", do: "key", key: 11 })).error).toBe(false);
    one.info = { ...one.info, system: "PRD" };
    expect((await s.call("sap_act", { session: "s:1", do: "key", key: 11 })).error).toBe(true);
    const { client: _client, ...noClient } = one.info;
    one.info = { ...noClient, system: "SBX" };
    expect((await s.call("sap_act", { session: "s:1", do: "key", key: 11 })).error).toBe(true);
    expect(s.surface.acts().filter((a) => a.do === "key").length).toBe(1);
  });
});

describe("browser tabs that name no system, and apps inside a launchpad", () => {
  test("an origin entry lets the tab at exactly that origin write; another origin does not", async () => {
    const s = await served("fiori", { SAP_WRITE: "on", SAP_WRITE_SYSTEMS: `origin:${FLP}` });
    s.surface.add({ id: "chrome:1", url: `${FLP}/cp.portal/site`, transaction: "SalesOrder-change" }, { assess });
    s.surface.add({ id: "chrome:2", url: "https://other.example.com/cp.portal/site", transaction: "SalesOrder-change" }, { assess });
    expect((await s.call("sap_act", { session: "chrome:1", do: "key", key: 11 })).error).toBe(false);
    const r = await s.call("sap_act", { session: "chrome:2", do: "key", key: 11 });
    expect(r.error).toBe(true);
    expect(r.text).toContain("writes are off on https://other.example.com (SAP names no system there)");
  });
  test("a launchpad on a listed system whose Web GUI app runs on another: the write in the app is refused", async () => {
    const s = await served("fiori", { SAP_WRITE: "on", SAP_WRITE_SYSTEMS: "SBX/100" });
    s.surface.add({ id: "chrome:1", system: "SBX", client: "100", url: `${FLP}/x`, transaction: "Shell-startGUI", gui: "VA02", inner: [{ system: "PRD", client: "100" }] }, { assess });
    const r = await s.call("sap_act", { do: "key", key: 11 });
    expect(r.error).toBe(true);
    expect(r.text).toContain("writes are off on PRD/100, which the app in this launchpad tab runs on");
    expect(s.surface.acts()).toEqual([]);
  });
});

describe("the SDK and the test runner", () => {
  test("connect: a write on a system writeSystems leaves out is Refused, PREPARED-able; on a listed one it runs", async () => {
    for (const [system, runs] of [["ABA", true], ["PRD", false]] as const) {
      const sap = new FakeSap("webgui", system);
      const s = await connect({ surfaces: [sap], write: "on", writeSystems: ["ABA/800"], env: {}, timeout: 50 });
      await s.okcode("/nZA01");
      await s.set("ctxtZORD-KUNNR", "2200");
      await s.key(0);
      const orders = sap.orders.size;
      const save = s.key(11);
      if (runs) await save;
      else await expect(save).rejects.toMatchObject({ name: "Refused", prepared: expect.stringContaining("Save") });
      expect(s.writes).toBe(runs ? "on" : "off");
      expect(sap.orders.size).toBe(orders + (runs ? 1 : 0));
      await s.close();
    }
  });
  test("SAP_WRITE_SYSTEMS of the process is a ceiling: a script may narrow it, never widen it, and keeps it when it names none", () => {
    const before = process.env.SAP_WRITE_SYSTEMS;
    process.env.SAP_WRITE_SYSTEMS = "SBX";
    try {
      expect(policyOf({ env: {} }).writeSystems).toEqual(["SBX"]);
      expect(policyOf({ writeSystems: ["sbx/100"], env: {} }).writeSystems).toEqual(["SBX/100"]);
      expect(() => policyOf({ writeSystems: ["PRD"], env: {} })).toThrow('writeSystems: "PRD" is not in SAP_WRITE_SYSTEMS (SBX)');
      // A script that narrows allowSystems keeps the inherited list: it only narrows further.
      expect(policyOf({ allowSystems: ["DEV"], env: {} })).toMatchObject({ allowSystems: ["DEV"], writeSystems: ["SBX"] });
      // write "off" of the process holds whatever the script says.
    } finally {
      if (before === undefined) delete process.env.SAP_WRITE_SYSTEMS;
      else process.env.SAP_WRITE_SYSTEMS = before;
    }
    expect(() => policyOf({ allowSystems: ["SBX"], writeSystems: ["PRD"], env: {} })).toThrow('writeSystems: "PRD" is not inside allowSystems (SBX)');
  });
});

describe("replay", () => {
  /** "create an order (save)" recorded through the server, writes on. */
  async function recorded(sap: FakeSap) {
    const dir = await tmp("sap-write-systems-rec-");
    const record = recorderOptionsFromEnv({ SAP_RECORD_DIR: dir }, "test");
    const { server } = createServer({ recordTools: true, policy: policyFromEnv({}), surfaces: [sap], record, pollMs: 5 });
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = (tool: string, args: Record<string, unknown>) => client.callTool({ name: tool, arguments: args });
    await call("sap_record", { op: "start", name: "Create" });
    for (const action of [{ do: "okcode", value: "/nZA01" }, { do: "set", id: "ctxtZORD-KUNNR", value: "2200" }, { do: "key", key: 0 }, { do: "key", key: 11 }]) await call("sap_act", { action });
    await call("sap_record", { op: "stop" });
    return parseTest(await readFile(join(dir, "create.saptest.json"), "utf8"));
  }
  test("two-way: PREPARED at the save on a system the list leaves out, the save never sent; it runs on a listed one", async () => {
    const sap = new FakeSap();
    const t = await recorded(sap);
    const orders = sap.orders.size;
    const out = await replay(sap.driver(), policyFromEnv({ SAP_WRITE_SYSTEMS: "PRD" }), t, { pollMs: 5 });
    expect(out.passed).toBe(false);
    expect(out.prepared?.step).toBe(4);
    expect(sap.orders.size).toBe(orders);
    const run = await replay(sap.driver(), policyFromEnv({ SAP_WRITE_SYSTEMS: "ABA/800" }), t, { pollMs: 5 });
    expect(run.passed).toBe(true);
    expect(sap.orders.size).toBe(orders + 1);
  });
});
