/**
 * `sap.odata(service).get(...)` (SAP-49) on a fake tab that serves a synthetic OData service: a test reads an order by
 * OData after creating it in the UI; reads run with writes off and on; every refused request (another method, headers,
 * a body, $batch, a function import, a method override) reaches the tab never, with writes off and on; each request is
 * in the ledger, none as a write; what comes back is masked with SAP_MASK_FIELDS; SAP's errors say what to do. Never an
 * MCP tool: a workflow the server runs may not call it. Synthetic systems, hosts and data only.
 */
import { afterEach, describe, expect as bunExpect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { resetMasker } from "../../src/mask/mask.js";
import type { Driver, ODataAnswer, SurfaceName } from "../../src/core/types.js";
import { type LedgerEntry, ledgerLine, mayHaveWritten } from "../../src/act/ledger.js";
import { FioriDriver } from "../../src/surfaces/fiori/driver.js";
import { staticFacts } from "../../src/record/code-checks.js";
import { WebDynproDriver } from "../../src/surfaces/webdynpro/driver.js";
import { connect, expect, OData, Refused } from "../../src/sdk/index.js";
import { ledgerWithTestSurfaces } from "../../src/sdk/session.js";
import { FakeSap } from "../helpers/record-fakes.js";
import { tempDirs } from "../helpers/tmp.js";
import { V2_METADATA } from "../helpers/odata-fixtures.js";

const tmp = tempDirs();
afterEach(() => resetMasker());

const ORIGIN = "https://sap.example.com";
const SERVICE = "/sap/opu/odata/sap/ZSALES_SRV";
const HR = "/sap/opu/odata/sap/ZHR_SRV";
/** The sales service with employees, keyed by their personnel number. */
const HR_METADATA = V2_METADATA.replace("<EntityContainer", '<EntityType Name="Employee"><Key><PropertyRef Name="PersonnelNumber"/></Key><Property Name="PersonnelNumber" Type="Edm.String"/></EntityType><EntityContainer').replace(
  '<EntitySet Name="Items"',
  '<EntitySet Name="Employees" EntityType="ZSALES_SRV.Employee"/><EntitySet Name="Items"',
);
const json = (status: number, body: unknown): ODataAnswer => ({ status, statusText: status === 200 ? "OK" : "Not Found", type: "application/json", body: JSON.stringify(body) });

/** FakeSap's Web GUI tab with a synthetic OData service over its orders, at ORIGIN, in client 100. */
class ODataSap extends FakeSap {
  /** Every request the tab sent, as the driver got it. */
  calls: { url: string; as: string }[] = [];
  /** An answer of the tab instead of the service's (a redirect, a tab that moved, no answer). */
  instead: ODataAnswer | undefined;
  constructor(name: SurfaceName = "webgui") {
    super(name, "SBX");
    this.info = { ...this.info, client: "100", url: `${ORIGIN}/sap/bc/gui/sap/its/webgui` };
  }
  override driver(): Driver {
    const d = super.driver();
    if (this.name === "webgui" || this.name === "fiori")
      d.odataGet = async (url, as) => {
        this.calls.push({ url, as });
        return this.instead ?? this.serve(new URL(url));
      };
    return d;
  }
  private serve(u: URL): ODataAnswer {
    if (u.origin !== ORIGIN || u.searchParams.get("sap-client") !== "100") return json(400, { error: { message: { value: "wrong origin or client" } } });
    const path = decodeURIComponent(u.pathname);
    if (path === `${SERVICE}/$metadata`) return { status: 200, statusText: "OK", type: "application/xml", body: V2_METADATA };
    if (path === `${HR}/$metadata`) return { status: 200, statusText: "OK", type: "application/xml", body: HR_METADATA };
    // As SAP Gateway answers a service it does not have, and one the user may not read.
    if (path === "/sap/opu/odata/sap/ZSALE_SRV/$metadata") return json(404, { error: { code: "/IWFND/MED/170", message: { lang: "en", value: "No service found for namespace 'sap', name 'ZSALE_SRV', version '0001'" } } });
    if (path === "/sap/opu/odata/sap/ZSECRET_SRV/$metadata") return { ...json(403, { error: { code: "/IWFND/CM_CONSUMER/101", message: { lang: "en", value: "No authorization to access service 'ZSECRET_SRV'" } } }), statusText: "Forbidden" };
    if (path === `${HR}/Employees` && u.searchParams.has("$apply")) return json(200, { d: { results: [{ PersonnelNumber: "1001", Pay: 85000 }] } });
    const row = (n: string) => {
      const o = this.orders.get(n);
      return o && { __metadata: { uri: `${ORIGIN}${SERVICE}/SalesOrders('${n}')` }, OrderId: n, Customer: o.customer, Quantity: o.quantity };
    };
    if (path === `${SERVICE}/SalesOrders`) return json(200, { d: { results: [...this.orders.keys()].map(row) } });
    if (path === `${SERVICE}/SalesOrders/$count`) return { status: 200, statusText: "OK", type: "text/plain", body: String(this.orders.size) };
    const one = /^\/sap\/opu\/odata\/sap\/ZSALES_SRV\/SalesOrders\('(\d+)'\)$/.exec(path);
    if (one && row(one[1] as string)) return json(200, { d: row(one[1] as string) });
    if (path === `${HR}/Employees('1001')`) return json(200, { d: { PersonnelNumber: "1001", Name: "Jane Roe", AnnualSalary: "85000.00", Active: true, Note: "raised to 85000.00" } });
    if (path === `${HR}/Employees('1001')/AnnualSalary/$value`) return { status: 200, statusText: "OK", type: "text/plain", body: "85000.00" };
    // As a V4 service answers a property: its value alone, and a collection-valued one as an array.
    if (path === `${HR}/Employees('1001')/AnnualSalary`) return json(200, { "@odata.context": "$metadata#Employees('1001')/AnnualSalary", value: 85000 });
    if (path === `${HR}/Employees('1001')/AnnualSalary_History`) return json(200, { "@odata.context": "$metadata#Employees('1001')/AnnualSalary_History", value: ["80000.00", "82500.00"] });
    if (path === `${HR}/Employees('1002')`) return json(200, { d: { PersonnelNumber: "1002", BankAccount: { Iban: "DE00 1234 5678 9012", Bank: "Example Bank" } } });
    // As Gateway's catalog keys a service by its technical name: a property that is no key inside the entity's key.
    if (path === `${HR}/Employees`) {
      const at = `${ORIGIN}${HR}/Employees('ROE_JANE_0001')`;
      return json(200, { d: { results: [{ __metadata: { id: at, uri: at, type: "ZHR_SRV.Employee" }, PersonnelNumber: "ROE_JANE_0001", UserName: "ROE_JANE" }] } });
    }
    if (path === `${HR}/Employees('ROE_JANE_0001')`) return json(200, { "@odata.id": `Employees('ROE_JANE_0001')`, id: "ROE_JANE_0001", PersonnelNumber: "ROE_JANE_0001", UserName: "ROE_JANE" });
    return json(404, { error: { code: "/IWBEP/CM_MGW_RT/020", message: { lang: "en", value: `Resource not found for segment '${path.split("/").pop()}'` } } });
  }
}

/** A connected script with the ledger on, in a folder of its own: its entries. */
async function withLedger<T>(fake: ODataSap, write: "on" | "off", f: (sap: Awaited<ReturnType<typeof connect>>) => Promise<T>, env: Record<string, string> = {}) {
  const dir = await tmp("sap-odata-ledger-");
  ledgerWithTestSurfaces(true);
  try {
    const sap = await connect({ surfaces: [fake], write, env: { SAP_LEDGER_DIR: dir, ...env } });
    try {
      await f(sap);
    } finally {
      await sap.close();
    }
  } finally {
    ledgerWithTestSurfaces(false);
  }
  const text = await readFile(join(dir, `${new Date().toISOString().slice(0, 10)}.jsonl`), "utf8").catch(() => "");
  return text
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as LedgerEntry);
}

describe("sap.odata reads from the tab (SAP-49)", () => {
  test("a test reads an order by OData after creating it in the UI", async () => {
    const fake = new ODataSap();
    const sap = await connect({ surfaces: [fake], write: "on" });
    await sap.okcode("/nZA01");
    await sap.set("ctxtZORD-KUNNR", "2200");
    await sap.set("txtZORD-MENGE", "3");
    await sap.key(0);
    await sap.save();
    const number = await expect(sap.status()).capture(/Order (\d+) has been saved/);
    const order = await sap.odata(SERVICE).get(`SalesOrders('${number}')`);
    bunExpect(order).toMatchObject({ OrderId: number, Customer: "2200", Quantity: "3" });
    // The tab read the service's $metadata once, then the order: GETs of its own origin, in the session's client.
    bunExpect(fake.calls.map((c) => [new URL(c.url).pathname, c.as])).toEqual([
      [`${SERVICE}/$metadata`, "xml"],
      [`${SERVICE}/SalesOrders('${number}')`, "json"],
    ]);
    await sap.close();
  });

  for (const write of ["off", "on"] as const)
    test(`writes ${write}: an entity set is an array, an entity an object, a count a number`, async () => {
      const fake = new ODataSap();
      const sap = await connect({ surfaces: [fake], write });
      const so = sap.odata(SERVICE);
      bunExpect(so).toBeInstanceOf(OData);
      bunExpect(await so.get("SalesOrders")).toEqual([{ __metadata: { uri: `${ORIGIN}${SERVICE}/SalesOrders('5000')` }, OrderId: "5000", Customer: "2200", Quantity: "2" }]);
      bunExpect((await so.get("SalesOrders('5000')")).Customer).toBe("2200");
      bunExpect(await so.get("SalesOrders/$count")).toBe(1);
      bunExpect(await so.get("$metadata")).toContain("<EntitySet Name=\"SalesOrders\"");
      // $metadata once per odata() object.
      bunExpect(fake.calls.filter((c) => c.url.includes("$metadata")).length).toBe(2);
      await sap.close();
    });

  test("SAP's 404 is an Error with SAP's message, not a refusal", async () => {
    const sap = await connect({ surfaces: [new ODataSap()] });
    const e = await sap.odata(SERVICE).get("SalesOrders('4711')").catch((x: unknown) => x as Error);
    bunExpect(e).toBeInstanceOf(Error);
    bunExpect(e).not.toBeInstanceOf(Refused);
    bunExpect((e as Error).message).toBe("odata GET /sap/opu/odata/sap/ZSALES_SRV/SalesOrders('4711')?sap-client=100: SAP answered 404 Not Found: Resource not found for segment 'SalesOrders('4711')'.");
    await sap.close();
  });

  test("a redirect (SAP's logon page), a web page, a tab that moved and no answer each say what to do", async () => {
    const fake = new ODataSap();
    const sap = await connect({ surfaces: [fake] });
    const so = sap.odata(SERVICE);
    await so.get("SalesOrders");
    fake.instead = { redirect: true };
    await bunExpect(so.get("SalesOrders")).rejects.toThrow(/redirect, often to its logon page: log on in the tab, then call again/);
    fake.instead = { status: 200, type: "text/html; charset=utf-8", body: "<html>Logon</html>" };
    await bunExpect(so.get("SalesOrders")).rejects.toThrow(/a web page, not OData \(a logon page\?\)/);
    fake.instead = { moved: "https://idp.example.com" };
    const moved = await so.get("SalesOrders").catch((x: unknown) => x as Error);
    bunExpect(moved).toBeInstanceOf(Refused);
    bunExpect((moved as Error).message).toMatch(/the tab is at https:\/\/idp\.example\.com now, not at the origin judged\. Nothing was sent/);
    // SAP's answer to an expired logon: the tab gets it, as Chrome's password prompt is cancelled (surfaces/browser/odata.ts).
    fake.instead = { status: 401, statusText: "Unauthorized", type: "text/html", body: "<html>Logon</html>" };
    await bunExpect(so.get("SalesOrders")).rejects.toThrow(/SAP answered 401 Unauthorized\. Log on in the tab, then call again/);
    fake.instead = { error: "no answer within 30000 ms" };
    await bunExpect(so.get("SalesOrders")).rejects.toThrow(/no answer from SAP \(no answer within 30000 ms\)/);
    fake.instead = { status: 200, type: "application/json", body: "x".repeat(10), cut: true };
    await bunExpect(so.get("SalesOrders")).rejects.toThrow(/larger than 10 MB: narrow it with \$top, \$select or \$filter/);
    await sap.close();
  });

  test("the first read's $metadata: SAP's error, a redirect or a logon page is an Error that says so, not a refusal", async () => {
    const fake = new ODataSap();
    const sap = await connect({ surfaces: [fake] });
    const said = (p: Promise<unknown>) => p.then(() => new Error("no error"), (x: unknown) => x as Error);
    const unknown = await said(sap.odata("/sap/opu/odata/sap/ZSALE_SRV").get("SalesOrders('1')"));
    bunExpect(unknown).not.toBeInstanceOf(Refused);
    bunExpect(unknown.message).toBe("odata GET /sap/opu/odata/sap/ZSALE_SRV/$metadata?sap-client=100: SAP answered 404 Not Found: No service found for namespace 'sap', name 'ZSALE_SRV', version '0001'.");
    const forbidden = await said(sap.odata("/sap/opu/odata/sap/ZSECRET_SRV").get("SalesOrders"));
    bunExpect(forbidden).not.toBeInstanceOf(Refused);
    bunExpect(forbidden.message).toBe("odata GET /sap/opu/odata/sap/ZSECRET_SRV/$metadata?sap-client=100: SAP answered 403 Forbidden: No authorization to access service 'ZSECRET_SRV'.");
    const answers: [ODataAnswer, RegExp][] = [
      [{ redirect: true }, /\$metadata\?sap-client=100: SAP answered with a redirect, often to its logon page: log on in the tab, then call again/],
      [{ status: 200, statusText: "OK", type: "text/html", body: "<html>Logon</html>" }, /\$metadata\?sap-client=100: SAP answered with a web page, not OData \(a logon page\?\)/],
      [{ status: 401, statusText: "Unauthorized", type: "text/html", body: "<html>Logon</html>" }, /\$metadata\?sap-client=100: SAP answered 401 Unauthorized\. Log on in the tab, then call again/],
    ];
    for (const [answer, why] of answers) {
      fake.instead = answer;
      // The first read of a service, and a read of $metadata itself: neither hands a logon page back as metadata.
      for (const e of [await said(sap.odata(SERVICE).get("SalesOrders")), await said(sap.odata(SERVICE).get("$metadata"))]) {
        bunExpect(e).not.toBeInstanceOf(Refused);
        bunExpect(e.message).toMatch(why);
      }
    }
    // A $metadata cut at the most taken is not read in part: what it names after the cut (an action) would be missed.
    fake.instead = { status: 200, statusText: "OK", type: "application/xml", body: V2_METADATA, cut: true };
    bunExpect((await said(sap.odata(SERVICE).get("SalesOrders"))).message).toMatch(/\$metadata\?sap-client=100: the service's \$metadata is larger than 10 MB, so what a request names cannot be checked/);
    bunExpect(fake.calls.at(-1)?.url).toContain("/$metadata");
    fake.instead = { status: 200, statusText: "OK", type: "application/xml", body: "<nothing/>" };
    bunExpect((await said(sap.odata(SERVICE).get("SalesOrders"))).message).toBe("odata GET /sap/opu/odata/sap/ZSALES_SRV/$metadata?sap-client=100: SAP's answer is no OData $metadata: check the service root.");
    await sap.close();
  });

  test("the Fiori driver reads from its tab as Web GUI's does (test/surfaces/browser/odata-chrome.test.ts); Web Dynpro's does not", () => {
    bunExpect(typeof FioriDriver.prototype.odataGet).toBe("function");
    bunExpect((WebDynproDriver.prototype as { odataGet?: unknown }).odataGet).toBeUndefined();
  });

  test("a SAP GUI session cannot read OData: refused, nothing sent", async () => {
    const fake = new ODataSap("sapgui");
    const sap = await connect({ surfaces: [fake] });
    await bunExpect(sap.odata(SERVICE).get("SalesOrders")).rejects.toThrow(/through a Web GUI or Fiori tab, and this session is sapgui/);
    bunExpect(fake.calls).toEqual([]);
    await sap.close();
  });
});

describe("what is not a GET read never reaches the tab, with writes off and on (SAP-49)", () => {
  /** Each is refused before anything is sent: no $metadata read either. */
  const early: [string, (so: OData) => Promise<unknown>][] = [
    ...["POST", "PUT", "PATCH", "MERGE", "DELETE"].map((m): [string, (so: OData) => Promise<unknown>] => [m, (so) => (so.get as (...a: unknown[]) => Promise<unknown>)("SalesOrders('5000')", undefined, { method: m, body: { Customer: "9" } })]),
    ["a method override header", (so) => (so.get as (...a: unknown[]) => Promise<unknown>)("SalesOrders('5000')", undefined, { headers: { "X-HTTP-Method": "DELETE" } })],
    ["a method override in the query", (so) => so.get("SalesOrders('5000')", { "x-http-method": "DELETE" })],
    ["a batch with a change set", (so) => (so.get as (...a: unknown[]) => Promise<unknown>)("$batch", undefined, { method: "POST", body: "--batch\r\nContent-Type: multipart/mixed; boundary=changeset\r\n" })],
    ["a batch", (so) => so.get("$batch")],
    ["another client", (so) => so.get("SalesOrders", { "sap-client": "000" })],
    ["another origin", (so) => new OData((so as unknown as { host: ConstructorParameters<typeof OData>[0] }).host, `https://other.example.com${SERVICE}`).get("SalesOrders")],
    ["a system alias", (so) => new OData((so as unknown as { host: ConstructorParameters<typeof OData>[0] }).host, `${SERVICE};o=PRD`).get("SalesOrders")],
    ["Web GUI's address with a function code", (so) => new OData((so as unknown as { host: ConstructorParameters<typeof OData>[0] }).host, "/sap/bc/gui/sap/its/webgui").get("x?~okcode=SAVE")],
    // A function import as the root's last segment: not even the first read's $metadata is sent.
    ["a function import SAP calls with GET as the root's last segment", (so) => new OData((so as unknown as { host: ConstructorParameters<typeof OData>[0] }).host, `${SERVICE}/ReleaseOrder`).get("SalesOrders")],
    ["the $metadata of a function import as the root's last segment", (so) => new OData((so as unknown as { host: ConstructorParameters<typeof OData>[0] }).host, `${SERVICE}/CancelOrder`).get("$metadata")],
  ];
  /** Refused once the service's $metadata says what they name: only that GET is sent. */
  const named: [string, string][] = [
    ["a function import SAP calls with GET", "ReleaseOrder"],
    ["a function import that is not side-effect-free", "CancelOrder"],
    ["a function import after a navigation", "SalesOrders('5000')/CancelOrder"],
    ["a name the service does not have", "Customers"],
  ];
  for (const write of ["off", "on"] as const) {
    test.each(early)(`writes ${write}: %s is refused, and the tab sends nothing`, async (...row) => {
      const [, ask] = row;
      const fake = new ODataSap();
      const entries = await withLedger(fake, write, async (sap) => {
        const e = await ask(sap.odata(SERVICE)).catch((x: unknown) => x);
        bunExpect(e).toBeInstanceOf(Refused);
      });
      bunExpect(fake.calls).toEqual([]);
      bunExpect(entries.map((e) => e.outcome)).toEqual(["refused"]);
      bunExpect(entries.filter(mayHaveWritten)).toEqual([]);
    });
    test.each(named)(`writes ${write}: %s is refused; only the service's $metadata is read`, async (...row) => {
      const [, resource] = row;
      const fake = new ODataSap();
      const entries = await withLedger(fake, write, async (sap) => {
        await bunExpect(sap.odata(SERVICE).get(resource)).rejects.toBeInstanceOf(Refused);
      });
      bunExpect(fake.calls.map((c) => new URL(c.url).pathname)).toEqual([`${SERVICE}/$metadata`]);
      bunExpect(entries.map((e) => [e.outcome, e.action.method])).toEqual([
        ["ran", "GET"],
        ["refused", "GET"],
      ]);
    });
  }

  test("writes on with SAP_WRITE_SYSTEMS naming the system: a DELETE is still refused, a GET runs", async () => {
    const fake = new ODataSap();
    const sap = await connect({ surfaces: [fake], write: "on", writeSystems: ["SBX/100"] });
    const so = sap.odata(SERVICE);
    await bunExpect((so.get as (...a: unknown[]) => Promise<unknown>)("SalesOrders('5000')", undefined, { method: "DELETE" })).rejects.toThrow(/DELETE is no read: .*with writes on or off/);
    bunExpect(fake.calls).toEqual([]);
    bunExpect((await so.get("SalesOrders('5000')")).OrderId).toBe("5000");
    await sap.close();
  });

  test("SAP_ALLOW_SYSTEMS: a tab that moved to a system outside is not read", async () => {
    const fake = new ODataSap();
    const sap = await connect({ surfaces: [fake], allowSystems: ["SBX"] });
    fake.info = { ...fake.info, system: "PRD" };
    await bunExpect(sap.odata(SERVICE).get("SalesOrders")).rejects.toThrow(/System PRD\/100 is outside SAP_ALLOW_SYSTEMS/);
    bunExpect(fake.calls).toEqual([]);
    await sap.close();
  });
});

describe("the ledger and masking (SAP-49)", () => {
  test("every request is one line, rated a read: what ran, what was refused with the method it asked; none may have written", async () => {
    const fake = new ODataSap();
    const entries = await withLedger(fake, "off", async (sap) => {
      const so = sap.odata(SERVICE);
      await so.get("SalesOrders('5000')");
      await so.get("SalesOrders('4711')").catch(() => {});
      await (so.get as (...a: unknown[]) => Promise<unknown>)("SalesOrders('5000')", undefined, { method: "DELETE" }).catch(() => {});
    });
    bunExpect(entries.map((e) => [e.outcome, e.action.do, e.action.method, e.action.url, e.risk, e.note?.slice(0, 40), e.via, e.write, e.system, e.client])).toEqual([
      ["ran", "odata", "GET", `${SERVICE}/$metadata?sap-client=100`, "read", "200 OK", "sdk", "off", "SBX", "100"],
      ["ran", "odata", "GET", `${SERVICE}/SalesOrders('5000')?sap-client=100`, "read", "200 OK", "sdk", "off", "SBX", "100"],
      ["ran", "odata", "GET", `${SERVICE}/SalesOrders('4711')?sap-client=100`, "read", "404 Not Found", "sdk", "off", "SBX", "100"],
      ["refused", "odata", "DELETE", `${SERVICE}/SalesOrders('5000')?sap-client=100`, undefined, "DELETE is no read: OData reads take a GE", "sdk", "off", "SBX", "100"],
    ]);
    bunExpect(entries.filter(mayHaveWritten)).toEqual([]);
    bunExpect(ledgerLine(entries[1] as LedgerEntry)).toMatch(/ran {6}SBX\/100 SMEN {2}odata GET \/sap\/opu\/odata\/sap\/ZSALES_SRV\/SalesOrders\('5000'\)\?sap-client=100 {2}→ 200 OK {2}· sdk, writes off$/);
  });

  test("SAP_MASK_FIELDS: a listed property reads [masked] in the answer, its value in no ledger line or error", async () => {
    const fake = new ODataSap();
    let employee: Record<string, unknown> = {};
    let raw: unknown;
    let error = "";
    let v4: unknown;
    let history: unknown;
    let account: Record<string, unknown> = {};
    const env = { SAP_MASK_FIELDS: '"Annual Salary",AnnualSalary_History,BankAccount' };
    const entries = await withLedger(
      fake,
      "off",
      async (sap) => {
        const hr = sap.odata(HR);
        employee = await hr.get("Employees('1001')");
        raw = await hr.get("Employees('1001')/AnnualSalary/$value");
        v4 = await hr.get("Employees('1001')/AnnualSalary");
        history = await hr.get("Employees('1001')/AnnualSalary_History");
        account = await hr.get("Employees('1002')");
        await hr.get("Employees", { $filter: "AnnualSalary gt 99000" }).catch(() => {});
        // The value first, in a function, in a list: every value of an option that names a listed property.
        await hr.get("Employees", { $filter: "91000 lt AnnualSalary or substringof('92000', AnnualSalary) or AnnualSalary in (93000, 94000)" }).catch(() => {});
        error = await hr.get("Employees(PersonnelNumber='1001',AnnualSalary='77000')").then(
          () => "",
          (e: Error) => e.message,
        );
      },
      env,
    );
    // The label "Annual Salary" names the property AnnualSalary; the value it hid is hidden in the other properties too.
    bunExpect(employee).toEqual({ PersonnelNumber: "1001", Name: "Jane Roe", AnnualSalary: "[masked]", Active: true, Note: "raised to [masked]" });
    bunExpect(raw).toBe("[masked]");
    // A property read alone (V4: its value alone, or an array) is masked by the property's name.
    bunExpect(v4).toBe("[masked]");
    bunExpect(history).toBe("[masked]");
    // A listed property that holds an object is masked whole.
    bunExpect(account).toEqual({ PersonnelNumber: "1002", BankAccount: "[masked]" });
    const ledger = JSON.stringify(entries);
    for (const v of ["85000.00", "99000", "77000", "91000", "92000", "93000", "94000"]) bunExpect([v, ledger.includes(v), error.includes(v)]).toEqual([v, false, false]);
    bunExpect(entries.find((e) => String(e.action.url).includes("$filter"))?.action.url).toBe(`${HR}/Employees?$filter=AnnualSalary gt [masked]&sap-client=100`);
    // No key property is listed: a key stays as written.
    bunExpect(entries.map((e) => e.action.url)).toContain(`${HR}/Employees('1001')?sap-client=100`);
  });

  test("SAP_MASK_FIELDS listing a key property: a key written without its name is hidden in the ledger and in errors", async () => {
    const fake = new ODataSap();
    let employee: Record<string, unknown> = {};
    const errors: string[] = [];
    const entries = await withLedger(
      fake,
      "off",
      async (sap) => {
        // Refused before the service's $metadata is read: its keys are not known, so every key value is hidden.
        errors.push(await (sap.odata(HR).get as (...a: unknown[]) => Promise<unknown>)("Employees('1001')", undefined, { method: "DELETE" }).then(() => "", (e: Error) => e.message));
        const hr = sap.odata(HR);
        employee = await hr.get("Employees('1001')");
        errors.push(await hr.get("Employees('1003')").then(() => "", (e: Error) => e.message));
      },
      { SAP_MASK_FIELDS: "PersonnelNumber" },
    );
    bunExpect(employee).toMatchObject({ PersonnelNumber: "[masked]", Name: "Jane Roe" });
    const all = `${JSON.stringify(entries)}${errors.join("\n")}`;
    for (const v of ["1001", "1003"]) bunExpect([v, all.includes(v)]).toEqual([v, false]);
    bunExpect(entries.map((e) => [e.outcome, e.action.url])).toEqual([
      ["refused", `${HR}/Employees([masked])?sap-client=100`],
      ["ran", `${HR}/$metadata?sap-client=100`],
      ["ran", `${HR}/Employees([masked])?sap-client=100`],
      ["ran", `${HR}/Employees([masked])?sap-client=100`],
    ]);
  });

  test("SAP_MASK_FIELDS: a query option named as a listed property hides its value in the refusal and the ledger", async () => {
    const fake = new ODataSap();
    const errors: string[] = [];
    const entries = await withLedger(
      fake,
      "off",
      async (sap) => {
        const hr = sap.odata(HR);
        for (const ask of [() => hr.get("Employees", { AnnualSalary: 99000 }), () => hr.get("Employees?AnnualSalary=98000")]) {
          const e = await ask().catch((x: unknown) => x as Error);
          bunExpect(e).toBeInstanceOf(Refused);
          errors.push((e as Error).message);
        }
      },
      { SAP_MASK_FIELDS: "AnnualSalary" },
    );
    bunExpect(fake.calls).toEqual([]);
    const all = `${JSON.stringify(entries)}${errors.join("\n")}`;
    for (const v of ["99000", "98000"]) bunExpect([v, all.includes(v)]).toEqual([v, false]);
    bunExpect(errors[0]).toMatch(/^odata GET \/sap\/opu\/odata\/sap\/ZHR_SRV\/Employees\?AnnualSalary=\[masked\]&sap-client=100: the query option AnnualSalary is not one a read takes/);
  });

  test("SAP_MASK_FIELDS: a $apply or $compute that names a listed property is refused, nothing sent; without the list it runs", async () => {
    const apply = { $apply: "groupby((PersonnelNumber),aggregate(AnnualSalary with max as Pay))" };
    const fake = new ODataSap();
    const entries = await withLedger(
      fake,
      "off",
      async (sap) => {
        const hr = sap.odata(HR);
        for (const query of [apply, { $expand: "Items($compute=AnnualSalary mul 1 as Pay)" }]) {
          const e = await hr.get("Employees", query).catch((x: unknown) => x as Error);
          bunExpect(e).toBeInstanceOf(Refused);
          bunExpect((e as Error).message).toMatch(/: \$(?:apply|expand) names AnnualSalary, which SAP_MASK_FIELDS lists: SAP could give its value under another name\. Leave it out of \$apply and \$compute/);
        }
      },
      { SAP_MASK_FIELDS: "Annual Salary" },
    );
    bunExpect(fake.calls).toEqual([]);
    bunExpect(entries.map((e) => e.outcome)).toEqual(["refused", "refused"]);
    const sap = await connect({ surfaces: [new ODataSap()] });
    bunExpect(await sap.odata(HR).get("Employees", apply)).toEqual([{ PersonnelNumber: "1001", Pay: 85000 }]);
    await sap.close();
  });

  test("SAP_MASK_FIELDS listing a property that is no key: its value is hidden in __metadata's id as in its uri, and in a property called id", async () => {
    let rows: Record<string, unknown>[] = [];
    let one: Record<string, unknown> = {};
    await withLedger(
      new ODataSap(),
      "off",
      async (sap) => {
        rows = await sap.odata(HR).get("Employees");
        one = await sap.odata(HR).get("Employees('ROE_JANE_0001')");
      },
      { SAP_MASK_FIELDS: "UserName" },
    );
    const at = `${ORIGIN}${HR}/Employees('[masked]_0001')`;
    bunExpect(rows).toEqual([{ __metadata: { id: at, uri: at, type: "ZHR_SRV.Employee" }, PersonnelNumber: "[masked]_0001", UserName: "[masked]" }]);
    bunExpect(JSON.stringify(rows)).not.toContain("ROE_JANE");
    bunExpect(one).toEqual({ "@odata.id": "Employees('[masked]_0001')", id: "[masked]_0001", PersonnelNumber: "[masked]_0001", UserName: "[masked]" });
  });

  test("without SAP_MASK_FIELDS the answer is as SAP gives it", async () => {
    const sap = await connect({ surfaces: [new ODataSap()] });
    bunExpect((await sap.odata(HR).get("Employees('1001')")).AnnualSalary).toBe("85000.00");
    await sap.close();
  });
});

describe("SDK only, never an MCP tool (SAP-49)", () => {
  test("a workflow the server runs may not call it", () => {
    const code = `import { test } from "sap-ui-automation/test";\ntest("x", async ({ sap }) => {\n  await sap.odata("/sap/opu/odata/sap/ZSALES_SRV").get("SalesOrders");\n});\n`;
    bunExpect(staticFacts(code).problems.join("\n")).toMatch(/odata/);
  });
});
