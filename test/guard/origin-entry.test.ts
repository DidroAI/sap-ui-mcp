/**
 * SAP_ALLOW_SYSTEMS=origin:https://host[:port] (GitHub #137): a cloud launchpad names no system (getLogonSystem has
 * no SID and no client), so a list of systems hid it. An origin entry allows the sessions at exactly that origin that
 * name no system, and nothing else: a session that names a system must match a system entry, and the systems the
 * apps inside such a launchpad name are checked against the system entries too. The SDK may narrow, never widen.
 * Synthetic hosts only.
 */
import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { originEntry, policyFromEnv, systemAllowed, systemRefusal } from "../../src/guard/guard.js";
import { hiddenLines, Registry } from "../../src/session/registry.js";
import type { SessionInfo } from "../../src/core/types.js";
import { Ledger } from "../../src/act/ledger.js";
import { policyOf } from "../../src/sdk/index.js";
import { FakeSurface } from "../helpers/fakes.js";
import { sessionOf } from "../../src/surfaces/fiori/session.js";

const FLP = "https://flp.example.com";
const tab = (over: Partial<SessionInfo> = {}): SessionInfo => ({ id: "chrome:1", surface: "fiori", where: "browser tab", url: `${FLP}/cp.portal/site`, ...over });

describe("the entry", () => {
  test("is kept as the scheme, host and port, lower case, without a default port", () => {
    const p = policyFromEnv({ SAP_ALLOW_SYSTEMS: "ABA/800, origin:HTTPS://Flp.Example.COM:443 origin:http://lab.example.com:8010/" });
    expect(p.allowSystems).toEqual(["ABA/800", `origin:${FLP}`, "origin:http://lab.example.com:8010"]);
    expect(originEntry("ORIGIN:https://flp.example.com")).toBe(`origin:${FLP}`);
  });
  test("anything else after origin: is refused at startup, with what to write", () => {
    for (const bad of ["origin:https://flp.example.com/cp.portal", "origin:https://flp.example.com\\x", "origin:https://fl%70.example.com", "origin:https://*.example.com", "origin:*.example.com", "origin:flp.example.com", "origin:ftp://flp.example.com", "origin:", "origin:https://user@flp.example.com", "origin:https://flp.example.com?x=1", "origin:https://flp.example.com:99999"]) {
      expect(() => policyFromEnv({ SAP_ALLOW_SYSTEMS: bad })).toThrow(`SAP_ALLOW_SYSTEMS: "${bad}" is not an origin entry. Write origin:https://host or origin:https://host:port`);
    }
    // Neither is an address alone a system.
    expect(() => policyFromEnv({ SAP_ALLOW_SYSTEMS: FLP })).toThrow(/origin:https:\/\/host\[:port\]/);
  });
});

describe("what it allows", () => {
  const p = policyFromEnv({ SAP_ALLOW_SYSTEMS: `ABA/800,origin:${FLP}` });
  test("a session at that origin that names no system", () => {
    expect(systemAllowed(p, tab())).toBe(true);
    expect(systemAllowed(p, tab({ client: "100" }))).toBe(true);
  });
  test("a session that names a system is judged by the system entries only", () => {
    expect(systemRefusal(p, tab({ system: "PRD", client: "100" }))).toBe("System PRD/100 is outside SAP_ALLOW_SYSTEMS.");
    expect(systemAllowed(p, tab({ system: "ABA", client: "800" }))).toBe(true);
  });
  test("only exactly that origin: not another port, scheme or host", () => {
    for (const url of ["https://flp.example.com:8443/x", "http://flp.example.com/x", "https://other.example.com/x", "https://x.flp.example.com/x"]) expect([url, systemAllowed(p, tab({ url }))]).toEqual([url, false]);
    // SAP GUI has no address.
    expect(systemAllowed(p, { id: "sapgui:ses[0]", surface: "sapgui", where: "SAP GUI" })).toBe(false);
  });
  test("a list of systems alone still hides it, and says which entry would allow it", () => {
    const sids = policyFromEnv({ SAP_ALLOW_SYSTEMS: "ABA/800" });
    expect(systemRefusal(sids, tab())).toBe(`SAP names no system for this launchpad. To allow it, the user adds origin:${FLP} to SAP_ALLOW_SYSTEMS.`);
    expect(systemAllowed(policyFromEnv({}), tab())).toBe(true);
  });
  test("only a Fiori launchpad: a Web GUI or Web Dynpro tab whose system was not read is not allowed by its origin", () => {
    for (const surface of ["webgui", "webdynpro"] as const) expect(systemRefusal(p, tab({ surface }))).toBe("System (unknown) is outside SAP_ALLOW_SYSTEMS.");
  });
  test("an app inside it that names no system: allowed only at an origin the list names; one not read: refused", () => {
    expect(systemAllowed(p, tab({ inner: [{ origin: FLP }] }))).toBe(true);
    expect(systemRefusal(p, tab({ inner: [{ origin: "https://apps.example.com" }] }))).toBe("The app in this launchpad tab runs at https://apps.example.com and names no system: it is outside SAP_ALLOW_SYSTEMS.");
    expect(systemRefusal(p, tab({ inner: [{}] }))).toContain("could not be read");
  });
  test("the systems the apps inside the launchpad name are checked against the system entries", () => {
    expect(systemAllowed(p, tab({ inner: [{ system: "ABA", client: "800" }] }))).toBe(true);
    expect(systemRefusal(p, tab({ inner: [{ system: "ABA", client: "800" }, { system: "PRD", client: "100" }] }))).toBe("System PRD/100, which the app in this launchpad tab runs on, is outside SAP_ALLOW_SYSTEMS.");
    expect(systemAllowed(p, tab({ inner: [{ system: "ABA", client: "200" }] }))).toBe(false);
  });
});

describe("sap_sessions and the registry", () => {
  test("a hidden session that names no system is said with the entry that allows it", async () => {
    const fiori = new FakeSurface("fiori");
    fiori.add({ id: "chrome:1", url: `${FLP}/cp.portal/site` });
    fiori.add({ id: "chrome:2", system: "PRD", client: "100" });
    const registry = new Registry([fiori], policyFromEnv({ SAP_ALLOW_SYSTEMS: "ABA" }));
    const found = await registry.discover();
    expect(found.sessions).toEqual([]);
    expect(hiddenLines(found)).toEqual([
      "1 session(s) of systems outside SAP_ALLOW_SYSTEMS are hidden.",
      `1 launchpad session(s) at ${FLP} hidden: SAP names no system there. To allow them, the user adds origin:${FLP} to SAP_ALLOW_SYSTEMS.`,
    ]);
  });
  test("hidden Web GUI or Web Dynpro tabs with no system, on a logon page, or with no client are said apart, with what to do (GitHub #183)", async () => {
    const wda = new FakeSurface("webdynpro");
    wda.add({ id: "chrome:1", url: "https://sap.test/sap/bc/webdynpro/sap/app" });
    wda.add({ id: "chrome:2", system: "PRD", client: "100" });
    wda.add({ id: "chrome:3", url: "https://sap.test/sap/bc/webdynpro/sap/app", logon: true });
    wda.add({ id: "chrome:5", system: "DEV", url: "https://sap.test/sap/bc/webdynpro/sap/app" });
    const fiori = new FakeSurface("fiori");
    fiori.add({ id: "chrome:4", url: `${FLP}/cp.portal/site` });
    const found = await new Registry([wda, fiori], policyFromEnv({ SAP_ALLOW_SYSTEMS: "DEV/100" })).discover();
    expect(found.sessions).toEqual([]);
    expect(hiddenLines(found)).toEqual([
      "1 session(s) of systems outside SAP_ALLOW_SYSTEMS are hidden.",
      `1 launchpad session(s) at ${FLP} hidden: SAP names no system there. To allow them, the user adds origin:${FLP} to SAP_ALLOW_SYSTEMS.`,
      "1 browser tab(s) on SAP's logon page hidden: SAP names their system once the user has logged on.",
      "1 browser tab(s) hidden: SAP shows no system for them, so SAP_ALLOW_SYSTEMS cannot allow them. With logons to two clients of one host, open each tab from an address with its sap-client.",
      "1 browser tab(s) hidden: their address names no client (sap-client), so SAP_ALLOW_SYSTEMS cannot tell which client they run in. Open each from an address with its sap-client.",
    ]);
  });
  test("a driver that checks again before it acts in an app's frame gets the list's check, only while a list is set", async () => {
    for (const [env, set] of [[{ SAP_ALLOW_SYSTEMS: `origin:${FLP}` }, true], [{}, false]] as const) {
      const fiori = new FakeSurface("fiori");
      fiori.add({ id: "chrome:1", url: `${FLP}/cp.portal/site` });
      const open = fiori.open.bind(fiori);
      fiori.open = async (s) => Object.assign(await open(s), { systemCheck: undefined as ((i: SessionInfo) => string | undefined) | undefined });
      const registry = new Registry([fiori], policyFromEnv(env));
      const d = (await registry.driver("chrome:1")) as unknown as { systemCheck?: (i: SessionInfo) => string | undefined };
      expect(typeof d.systemCheck === "function").toBe(set);
      if (set) expect(d.systemCheck?.(tab({ inner: [{ system: "PRD" }] }))).toContain("PRD");
    }
  });
  test("allowed by its origin it is listed and used; once its app names a system outside the list, refused", async () => {
    const fiori = new FakeSurface("fiori");
    const s = fiori.add({ id: "chrome:1", url: `${FLP}/cp.portal/site` });
    const registry = new Registry([fiori], policyFromEnv({ SAP_ALLOW_SYSTEMS: `origin:${FLP},ABA` }));
    expect((await registry.discover()).sessions.map((x) => x.id)).toEqual(["chrome:1"]);
    await registry.driver("chrome:1");
    s.info = { ...s.info, inner: [{ system: "PRD", client: "100" }] };
    await expect(registry.driver("chrome:1")).rejects.toThrow("System PRD/100, which the app in this launchpad tab runs on, is outside SAP_ALLOW_SYSTEMS.");
    // The launchpad logs on to a system: the origin entry no longer counts.
    const { inner: _, ...rest } = s.info;
    s.info = { ...rest, system: "PRD" };
    await expect(registry.driver("chrome:1")).rejects.toThrow("System PRD is outside SAP_ALLOW_SYSTEMS.");
  });
});

describe("the SDK narrows, never widens", () => {
  const GUARD = ["SAP_WRITE", "SAP_ALLOW_LOGOFF", "SAP_ALLOW_SYSTEMS", "SAP_ALLOW_TCODES", "SAP_BLOCK_TCODES"];
  function withEnv(vars: Record<string, string>, f: () => void) {
    const saved = Object.fromEntries(GUARD.map((k) => [k, process.env[k]]));
    for (const k of GUARD) delete process.env[k];
    Object.assign(process.env, vars);
    try {
      f();
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  }
  test("an origin entry only when the environment names that origin", () =>
    withEnv({ SAP_ALLOW_SYSTEMS: `DEV,origin:${FLP}` }, () => {
      expect(policyOf({ allowSystems: [`origin:${FLP.toUpperCase()}`] }).allowSystems).toEqual([`origin:${FLP}`]);
      expect(policyOf({ allowSystems: ["DEV/100"] }).allowSystems).toEqual(["DEV/100"]);
      expect(() => policyOf({ allowSystems: ["origin:https://other.example.com"] })).toThrow(/not in SAP_ALLOW_SYSTEMS/);
    }));
  test("a list of systems in the environment admits no origin entry", () =>
    withEnv({ SAP_ALLOW_SYSTEMS: "DEV" }, () => {
      expect(() => policyOf({ allowSystems: [`origin:${FLP}`] })).toThrow(/not in SAP_ALLOW_SYSTEMS/);
    }));
  test("an origin entry in the environment admits no system entry", () =>
    withEnv({ SAP_ALLOW_SYSTEMS: `origin:${FLP}` }, () => {
      expect(() => policyOf({ allowSystems: ["DEV"] })).toThrow(/not in SAP_ALLOW_SYSTEMS/);
      expect(() => policyOf({ allowSystems: ["origin:bad"] })).toThrow("is not an origin entry");
    }));
});

test("the ledger names the origin of a session that names no system; a refusal never rated stays masked", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ledger-origin-"));
  try {
    const ledger = new Ledger(dir, "mcp", () => new Date("2026-12-11T10:00:00Z"), {});
    ledger.refused(tab(), { do: "set", id: "inp", value: "secret-ish" }, "SAP names no system for this session");
    const entry = JSON.parse((await readFile(ledger.file(), "utf8")).trim());
    expect(entry).toMatchObject({ outcome: "refused", origin: FLP, action: { value: "***" } });
    expect(entry.system).toBeUndefined();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a Fiori tab carries the systems of its apps only when the launchpad names none", () => {
  const info = { ui5: true, launchpad: true, title: "Home", sources: {} };
  const inner = [{ system: "PRD", client: "100" }];
  expect(sessionOf({ id: "1", title: "Home", url: `${FLP}/cp.portal/site#Shell-home` }, 0, info, undefined, undefined, inner).inner).toEqual(inner);
  expect(sessionOf({ id: "1", title: "Home", url: `${FLP}/cp.portal/site#Shell-home` }, 0, { ...info, system: "ABA" }, undefined, undefined, inner).inner).toBeUndefined();
});
