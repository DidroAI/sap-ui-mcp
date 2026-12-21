/**
 * GitHub #183: the system of a Web Dynpro tab from its own page (sap-contextid in its form's action), the client from
 * its address, and SAP's session cookies only where the page does not tell. Made-up values only.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { identityOf } from "../../src/webdynpro/driver.js";
import { extractWdaFacts } from "../../src/webdynpro/facts.js";
import { cookieIdentity } from "../../src/webgui/screen.js";

const ORIGIN = "https://vhcala4hci.example.test:44300";
const HREF = `${ORIGIN}/sap/bc/webdynpro/sap/z_test?sap-client=110&sap-language=EN`;
const OPAQUE = "MADEUP0123456789opaque";
const ctx = (instance: string, kind = "SID") => encodeURIComponent(`${kind}:ANON:${instance}:${OPAQUE}`);
const action = (id: string, base = "") => `${base}/sap/bc/webdynpro/sap/z_test?sap-contextid=${id}&sap-client=110`;

type Form = { id?: string; action: string };
const g = globalThis as unknown as Record<string, unknown>;
const saved = { document: g.document, location: g.location, getComputedStyle: g.getComputedStyle };
afterEach(() => {
  g.document = saved.document;
  g.location = saved.location;
  g.getComputedStyle = saved.getComputedStyle;
});

/** extractWdaFacts on a page with these forms (and a logon form when `logon`). */
function factsOf(forms: Form[], logon = false) {
  const password = { getBoundingClientRect: () => ({ width: 10, height: 10 }) };
  g.location = { href: HREF, origin: ORIGIN };
  g.document = {
    forms: forms.map((f) => ({ id: f.id ?? "", getAttribute: (n: string) => (n === "action" ? f.action : null) })),
    querySelector: (sel: string) => (logon && sel.includes("#sap-user") ? {} : null),
    querySelectorAll: (sel: string) => (logon && sel.includes("password") ? [password] : []),
    getElementById: () => null,
    documentElement: { lang: "en" },
    title: "Test",
  };
  g.getComputedStyle = () => ({ visibility: "visible", display: "block" });
  return extractWdaFacts();
}

describe("the system a Web Dynpro page names in sap-contextid", () => {
  test("the SID at the end of the instance name, whatever the host holds", () => {
    expect(factsOf([{ id: "sap.client.SsrClient.form", action: action(ctx("vhcala4hci_DEV_00")) }]).system).toBe("DEV");
    expect(factsOf([{ action: action(ctx("my_app_host_01_DEV_12")) }]).system).toBe("DEV");
    expect(factsOf([{ action: action(encodeURIComponent(ctx("vhcala4hci_DEV_00"))) }]).system).toBe("DEV");
    expect(factsOf([{ action: action(ctx("vhcala4hci_DEV_00"), ORIGIN) }]).system).toBe("DEV");
  });

  test("never the session part", () => {
    expect(JSON.stringify(factsOf([{ action: action(ctx("vhcala4hci_DEV_00")) }]))).not.toContain(OPAQUE);
  });

  test("SAP's form first; nothing when the forms disagree", () => {
    const ssr = { id: "sap.client.SsrClient.form", action: action(ctx("vhcala4hci_DEV_00")) };
    expect(factsOf([{ action: action(ctx("vhcala4hci_QAS_00")) }, ssr]).system).toBe("DEV");
    expect(factsOf([{ action: action(ctx("vhcala4hci_QAS_00")) }, { action: action(ctx("vhcala4hci_DEV_00")) }]).system).toBe("");
    expect(factsOf([{ action: action(ctx("vhcala4hci_DEV_00")) }, { action: action("%E0%A4%A") }]).system).toBe("");
  });

  test("nothing when the page does not tell", () => {
    expect(factsOf([]).system).toBe("");
    expect(factsOf([{ action: "/sap/bc/webdynpro/sap/z_test?sap-client=110" }]).system).toBe("");
    expect(factsOf([{ action: action(ctx("vhcala4hci")) }]).system).toBe("");
    expect(factsOf([{ action: action(ctx("vhcala4hci_DEV_0")) }]).system).toBe("");
    expect(factsOf([{ action: action(ctx("vhcala4hci_DEV_00", "XYZ")) }]).system).toBe("");
    expect(factsOf([{ action: action(ctx("vhcala4hci_DEV_00"), "https://other.example.test") }]).system).toBe("");
    // A logon page belongs to no session yet.
    expect(factsOf([{ action: action(ctx("vhcala4hci_DEV_00")) }], true)).toMatchObject({ logon: true, system: "" });
  });
});

describe("a Web Dynpro tab's system and client: page, address, cookies", () => {
  const c = (...ids: string[]) => ids.map((id) => ({ system: id.slice(0, 3), client: id.slice(4) }));
  test("the page's system and the address's client, with two logons of one host (#183)", () => {
    expect(identityOf({ system: "DEV", client: "110" }, c("DEV/100", "DEV/110"))).toEqual({ system: "DEV", client: "110" });
    // ECC and S/4 on one host, one client: only the page tells.
    expect(identityOf({ system: "DEV", client: "100" }, c("DEV/100", "QAS/100"))).toEqual({ system: "DEV", client: "100" });
    expect(identityOf({ system: "DEV", client: "110" }, [])).toEqual({ system: "DEV", client: "110" });
  });
  test("page, address and cookies disagree: the system is unknown", () => {
    expect(identityOf({ system: "DEV", client: "100" }, c("QAS/100"))).toEqual({ client: "100" });
    expect(identityOf({ system: "DEV", client: "" }, c("QAS/100", "QAS/110"))).toEqual({});
    // The address names 110, the host's only logon is DEV/100: the tab may well run in 100 (review of #183).
    expect(identityOf({ system: "DEV", client: "110" }, c("DEV/100"))).toEqual({ client: "110" });
    expect(identityOf({ system: "DEV", client: "110" }, c("DEV/100", "QAS/110"))).toEqual({ client: "110" });
  });
  test("no client in the address: a client only from the host's one logon, of the page's system", () => {
    expect(identityOf({ system: "DEV", client: "" }, c("DEV/110"))).toEqual({ system: "DEV", client: "110" });
    // A logon that sets no cookie (another service) must not borrow another logon's client.
    expect(identityOf({ system: "DEV", client: "" }, c("DEV/110", "QAS/100"))).toEqual({ system: "DEV" });
    expect(identityOf({ system: "DEV", client: "" }, c("DEV/100", "DEV/110"))).toEqual({ system: "DEV" });
  });
  test("the page names none: the one cookie of the address's client", () => {
    expect(identityOf({ system: "", client: "110" }, c("DEV/100", "DEV/110"))).toEqual({ system: "DEV", client: "110" });
    expect(identityOf({ system: "", client: "110" }, c("DEV/100"))).toEqual({ client: "110" });
    expect(identityOf({ system: "", client: "" }, c("DEV/100", "DEV/110"))).toEqual({});
    expect(identityOf({ system: "", client: "" }, c("DEV/100"))).toEqual({ system: "DEV", client: "100" });
    expect(identityOf({ system: "", client: "100" }, c("DEV/100", "QAS/100"))).toEqual({ client: "100" });
  });
});

test("SAP's session cookie: the address's sap-client picks among a host's logons (#183)", async () => {
  const page = (names: string[]) => ({ context: () => ({ cookies: async () => names.map((name) => ({ name, value: "x" })) }) }) as never;
  const both = page(["SAP_SESSIONID_DEV_100", "SAP_SESSIONID_DEV_110", "sap-usercontext"]);
  expect(await cookieIdentity(both, `${ORIGIN}/sap/bc/gui/sap/its/webgui?SAP-CLIENT=110`)).toEqual({ system: "DEV", client: "110" });
  expect(await cookieIdentity(both, `${ORIGIN}/sap/bc/gui/sap/its/webgui`)).toEqual({});
  expect(await cookieIdentity(page(["SAP_SESSIONID_DEV_100", "SAP_SESSIONID_QAS_100"]), `${ORIGIN}/x?sap-client=100`)).toEqual({});
});
