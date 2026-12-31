/**
 * OData reads from a tab (SAP-49): GET only, SDK only, never an MCP tool. Two-way, through normalise, assess and the
 * guard: a GET of an entity set, an entity, its navigation, a property, $count, $value and $metadata runs; another
 * method, headers or a body, $batch (with a change set or without), a function or action import (also one SAP calls
 * with GET), a bound operation, a custom query option (a method override), a system alias, a path out of the service
 * and an address that is no OData service are refused, with writes off, on, and on a system SAP_WRITE_SYSTEMS names.
 * SAP_ALLOW_SYSTEMS, the tab's origin and its client apply. Synthetic systems, hosts and services only.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { decideOData, policyFromEnv } from "../../src/guard/guard.js";
import { assessOData, metadataRequest, normalizeOData, type ODataAsk, type ODataMetadata, parseMetadata } from "../../src/core/odata.js";
import type { SessionInfo } from "../../src/core/types.js";
import { V2_METADATA, V4_METADATA } from "../helpers/odata-fixtures.js";

const ORIGIN = "https://sap.example.com";
const TAB: SessionInfo = { id: "chrome:1", surface: "webgui", system: "SBX", client: "100", where: "browser tab", url: `${ORIGIN}/sap/bc/gui/sap/its/webgui` };
const SERVICE = "/sap/opu/odata/sap/ZSALES_SRV";

const V2 = parseMetadata(V2_METADATA) as ODataMetadata;
const V4 = parseMetadata(V4_METADATA) as ODataMetadata;

/** The settings a read is judged under: writes off, on, and on a system SAP_WRITE_SYSTEMS names. None may differ. */
const SETTINGS: Record<string, Record<string, string>> = {
  "writes off": { SAP_WRITE: "off" },
  "writes on": { SAP_WRITE: "on" },
  "writes on, SAP_WRITE_SYSTEMS naming the system": { SAP_WRITE: "on", SAP_WRITE_SYSTEMS: "SBX/100" },
  "writes on, SAP_WRITE_SYSTEMS naming another": { SAP_WRITE: "on", SAP_WRITE_SYSTEMS: "DEV" },
};

function judge(ask: Partial<ODataAsk> & { resource: string }, o: { env?: Record<string, string>; session?: SessionInfo; meta?: ODataMetadata } = {}) {
  const session = o.session ?? TAB;
  const req = normalizeOData({ service: SERVICE, ...ask }, session);
  return { req, verdict: decideOData(policyFromEnv(o.env ?? {}), session, req, assessOData(req, o.meta ?? V2)) };
}
const runs = (ask: Partial<ODataAsk> & { resource: string }, o: Parameters<typeof judge>[1] = {}) => judge(ask, o).verdict;

describe("OData GET runs, with writes off and on (SAP-49)", () => {
  const reads: [string, Partial<ODataAsk> & { resource: string }, ODataMetadata?][] = [
    ["an entity set", { resource: "SalesOrders" }],
    ["an entity", { resource: "SalesOrders('4711')" }],
    ["its navigation", { resource: "SalesOrders('4711')/Items" }],
    ["an entity of its navigation", { resource: "SalesOrders('4711')/Items('10')" }],
    ["a property", { resource: "SalesOrders('4711')/Status" }],
    ["a property's raw value", { resource: "SalesOrders('4711')/Status/$value" }],
    ["the count", { resource: "SalesOrders/$count" }],
    ["the service metadata", { resource: "$metadata" }],
    ["the read options", { resource: "SalesOrders", query: { $filter: "Status eq 'A'", $select: "OrderId", $expand: "Items", $orderby: "OrderId desc", $top: 5, $skip: 0, $format: "json", "sap-language": "EN" } }],
    ["a query in the resource", { resource: "SalesOrders?$top=2&$filter=Status%20eq%20'A'" }],
    ["a version in the root", { service: `${SERVICE};v=0002`, resource: "SalesOrders" }],
    ["the root with the tab's origin", { service: `${ORIGIN}${SERVICE}`, resource: "SalesOrders" }],
    ["the session's own client", { resource: "SalesOrders", query: { "sap-client": "100" } }],
    ["a V4 entity set", { service: "/sap/opu/odata4/sap/zsales/srvd/sap/zsales/0001", resource: "SalesOrder('1')" }, V4],
    ["a V4 singleton", { service: "/sap/opu/odata4/sap/zsales/srvd/sap/zsales/0001", resource: "Me" }, V4],
    ["the V4 search and apply options", { service: "/sap/opu/odata4/sap/zsales/srvd/sap/zsales/0001", resource: "SalesOrder", query: { $search: "x", $apply: "groupby((SalesOrder))" } }, V4],
    ["a V2 root of another namespace, with a version", { service: "/sap/opu/odata/IWBEP/ZSALES_SRV;v=2", resource: "SalesOrders" }],
  ];
  for (const [setting, env] of Object.entries(SETTINGS))
    // A rest parameter: Bun takes a callback with more parameters than the row has values for one with a done callback.
    test.each(reads)(`${setting}: %s`, (...row) => {
      const [, ask, meta] = row;
      expect(runs(ask, { env, ...(meta ? { meta } : {}) })).toEqual({ run: true });
    });

  test("the request is a GET at the tab's origin, in the session's client when the script names none", () => {
    const { req } = judge({ resource: "SalesOrders('4711')/Items", query: { $top: 1 } });
    expect(req.method).toBe("GET");
    expect(req.origin).toBe(ORIGIN);
    expect(req.path).toBe(`${SERVICE}/SalesOrders('4711')/Items?%24top=1&sap-client=100`);
    expect(new URL(req.path, req.origin).origin).toBe(ORIGIN);
  });

  test("a value with a space or a plus is sent as written", () => {
    const { req } = judge({ resource: "SalesOrders", query: { $filter: "Note eq 'a+b c'" } });
    expect(new URL(req.path, ORIGIN).searchParams.get("$filter")).toBe("Note eq 'a+b c'");
  });

  test("$metadata needs no metadata; any other read is judged on it (the first read of a service reads it)", () => {
    const req = normalizeOData({ service: SERVICE, resource: "SalesOrders" }, TAB);
    const a = assessOData(req);
    expect(a).toMatchObject({ read: false, metadata: true });
    expect(decideOData(policyFromEnv({}), TAB, req, a)).toMatchObject({ run: false, metadata: true });
    const m = metadataRequest(req);
    expect(m.path).toBe(`${SERVICE}/$metadata?sap-client=100`);
    expect(decideOData(policyFromEnv({ SAP_WRITE: "off" }), TAB, m, assessOData(m))).toEqual({ run: true });
  });
});

describe("anything but a GET read is refused, with writes off and on (SAP-49)", () => {
  const refused: [string, Partial<ODataAsk> & { resource: string }, RegExp, ODataMetadata?][] = [
    ...["POST", "PUT", "PATCH", "MERGE", "DELETE", "post", "HEAD", "OPTIONS"].map((method): [string, Partial<ODataAsk> & { resource: string }, RegExp] => [`method ${method}`, { resource: "SalesOrders('4711')", method }, /is no read.*GET only, with writes on or off/]),
    ["a method override header", { resource: "SalesOrders('4711')", headers: { "X-HTTP-Method": "DELETE" } }, /no headers may be given/],
    ["a method override header on a GET", { resource: "SalesOrders('4711')", method: "GET", headers: { "X-HTTP-Method-Override": "MERGE" } }, /no headers may be given/],
    ["a body", { resource: "SalesOrders('4711')", body: { Status: "X" } }, /no body may be given/],
    ["a method override in the query", { resource: "SalesOrders('4711')?x-http-method=DELETE" }, /query option x-http-method is not one a read takes/],
    ["a method override in the query object", { resource: "SalesOrders('4711')", query: { $method: "DELETE" } }, /query option \$method/],
    ["a batch", { resource: "$batch" }, /\$batch is sent as one multipart request/],
    ["a batch with a change set", { resource: "$batch", method: "POST", body: "--batch_1\r\nContent-Type: multipart/mixed; boundary=changeset_1\r\n\r\n--changeset_1\r\n" }, /is no read/],
    ["a batch as a GET with a change set", { resource: "$batch", body: "--changeset_1" }, /no body may be given/],
    ["a batch further down", { resource: "SalesOrders/$batch" }, /\$batch/],
    ["a function import SAP calls with GET", { resource: "ReleaseOrder?OrderId='4711'" }, /query option OrderId/],
    ["a function import SAP calls with GET, without parameters", { resource: "ReleaseOrder" }, /ReleaseOrder is a function or action import of this service: it may change data, also when called as a GET/],
    ["a function import that is not side-effect-free", { resource: "CancelOrder" }, /CancelOrder is a function or action import/],
    ["a function import in a key's place", { resource: "ReleaseOrder()" }, /ReleaseOrder is a function or action import/],
    ["a function import after a navigation", { resource: "SalesOrders('1')/CancelOrder" }, /CancelOrder is a function or action/],
    ["a V4 action import", { service: "/sap/opu/odata4/sap/zsales/srvd/sap/zsales/0001", resource: "SubmitAllOrders" }, /SubmitAllOrders is a function or action import/, V4],
    ["a V4 function import", { service: "/sap/opu/odata4/sap/zsales/srvd/sap/zsales/0001", resource: "TopOrders()" }, /TopOrders is a function or action import/, V4],
    ["a V4 bound action, qualified", { service: "/sap/opu/odata4/sap/zsales/srvd/sap/zsales/0001", resource: "SalesOrder('1')/com.example.sales.Release" }, /qualified name/, V4],
    ["a V4 bound action, unqualified", { service: "/sap/opu/odata4/sap/zsales/srvd/sap/zsales/0001", resource: "SalesOrder('1')/Release" }, /Release is a function or action of this service/, V4],
    ["a V4 bound function", { service: "/sap/opu/odata4/sap/zsales/srvd/sap/zsales/0001", resource: "SalesOrder('1')/GetTotal()" }, /GetTotal is a function or action/, V4],
    ["a V4 parameter alias", { service: "/sap/opu/odata4/sap/zsales/srvd/sap/zsales/0001", resource: "SalesOrder", query: { "@p1": "1" } }, /query option @p1/, V4],
    ["a name the metadata does not give", { resource: "Customers" }, /Customers is no entity set of this service \(its \$metadata names SalesOrders, Items\)/],
    ["a system alias", { service: `${SERVICE};o=PRD`, resource: "SalesOrders" }, /;o=PRD in the service root names a system alias/],
    ["a system alias and a version", { service: `${SERVICE};v=2;mo`, resource: "SalesOrders" }, /;mo in the service root/],
    ["Web GUI's address with a function code", { service: "/sap/bc/gui/sap/its/webgui", resource: "?~okcode=SAVE" }, /is no OData service root/],
    ["another ICF service", { service: "/sap/bc/srt/rfc/sap/zservice", resource: "x" }, /is no OData service root/],
    ["a root that leaves the service", { service: "/sap/opu/odata/../../bc/gui/sap/its/webgui", resource: "x" }, /is no OData service root/],
    ["a root that leaves the service, its slashes escaped", { service: "/sap/opu/odata/x%2F..%2F..%2F..%2Fbc%2Fgui%2Fsap%2Fits%2Fwebgui", resource: "$metadata" }, /holds a character a service root has not/],
    ["a system alias, escaped", { service: "/sap/opu/odata/sap/ZSALES_SRV%3Bo%3DPRD", resource: "SalesOrders" }, /holds a character a service root has not/],
    ["a root with a space", { service: "/sap/opu/odata/sap/ZSALES SRV", resource: "SalesOrders" }, /holds a character a service root has not/],
    // The root is the service alone: SAP Gateway's V2 root has two segments below /sap/opu/odata/, its V4 root six.
    ["a function import as the root's last segment, its $metadata", { service: `${SERVICE}/CancelOrder`, resource: "$metadata" }, /is no OData service root: give SAP Gateway's root alone/],
    ["a function import SAP calls with GET as the root's last segment", { service: `${SERVICE}/ReleaseOrder`, resource: "SalesOrders" }, /is no OData service root/],
    ["a function import with a version in the root", { service: `${SERVICE};v=2/ReleaseOrder`, resource: "$metadata" }, /is no OData service root/],
    ["a V4 action import as the root's last segment", { service: "/sap/opu/odata4/sap/zsales/srvd/sap/zsales/0001/SubmitAllOrders", resource: "$metadata" }, /is no OData service root/, V4],
    ["a V2 root without its service", { service: "/sap/opu/odata/sap", resource: "$metadata" }, /is no OData service root/],
    ["a V4 root without its version", { service: "/sap/opu/odata4/sap/zsales/srvd/sap/zsales", resource: "$metadata" }, /is no OData service root/, V4],
    ["a path out of the service", { resource: "SalesOrders/../../../../bc/gui/sap/its/webgui" }, /\.\. is a qualified name/],
    ["a path out of the service, escaped", { resource: "SalesOrders/%2e%2e/%2E%2E/x" }, /\.\. is a qualified name/],
    ["an empty segment", { resource: "SalesOrders//Items" }, /no entity set, navigation or property name/],
    ["a %2F in a key", { resource: "SalesOrders('a%2F..%2F..')" }, /holds a %2F/],
    ["the metadata with more", { resource: "$metadata/SalesOrders" }, /\$metadata stands alone/],
    ["another system segment (links)", { resource: "SalesOrders('1')/$links/Items" }, /\$links is not read here/],
    ["a count alone", { resource: "$count" }, /follows what it counts/],
    ["nothing below the root", { resource: "" }, /name what to read below the service/],
    ["an XML answer", { resource: "SalesOrders", query: { $format: "xml" } }, /only JSON answers are read/],
    // get() gives the data alone: a count or a next page SAP sends beside it would be lost.
    ["an inline count", { resource: "SalesOrders", query: { $inlinecount: "allpages" } }, /\$inlinecount is not read here: get\(\) gives the data alone\. Read "SalesOrders\/\$count", and page with \$top and \$skip/],
    ["a V4 inline count", { service: "/sap/opu/odata4/sap/zsales/srvd/sap/zsales/0001", resource: "SalesOrder", query: { $count: true } }, /\$count is not read here/, V4],
    ["a skip token", { resource: "SalesOrders?$skiptoken=10" }, /\$skiptoken is not read here/],
  ];
  for (const [setting, env] of Object.entries(SETTINGS))
    test.each(refused)(`${setting}: %s`, (...row) => {
      const [, ask, why, meta] = row;
      const v = runs(ask, { env, ...(meta ? { meta } : {}) });
      expect(v.run).toBe(false);
      expect(v.run ? "" : v.refused).toMatch(why);
    });

  test("the same verdict under every setting: writes on lets no request through that writes off refuses", () => {
    for (const [, ask, , meta] of refused) {
      const verdicts = Object.values(SETTINGS).map((env) => JSON.stringify(runs(ask, { env, ...(meta ? { meta } : {}) })));
      expect(new Set(verdicts).size).toBe(1);
    }
  });

  test("a refused request is refused before $metadata is read: no metadata read for a method, headers, a body or $batch", () => {
    for (const ask of [{ method: "DELETE" }, { headers: {} }, { body: "x" }, { resource: "$batch" }]) {
      const req = normalizeOData({ service: SERVICE, resource: "SalesOrders", ...ask }, TAB);
      expect(assessOData(req)).not.toHaveProperty("metadata");
      expect(decideOData(policyFromEnv({}), TAB, req, assessOData(req))).not.toHaveProperty("metadata");
    }
  });
});

describe("the systems, the origin and the client (SAP-49)", () => {
  test("SAP_ALLOW_SYSTEMS: a session outside is refused, one inside runs", () => {
    expect(runs({ resource: "SalesOrders" }, { env: { SAP_ALLOW_SYSTEMS: "PRD" } })).toEqual({ run: false, refused: "System SBX/100 is outside SAP_ALLOW_SYSTEMS." });
    expect(runs({ resource: "SalesOrders" }, { env: { SAP_ALLOW_SYSTEMS: "SBX/200" } }).run).toBe(false);
    expect(runs({ resource: "SalesOrders" }, { env: { SAP_ALLOW_SYSTEMS: "SBX/100" } })).toEqual({ run: true });
    expect(runs({ resource: "SalesOrders" }, { env: { SAP_ALLOW_SYSTEMS: "SBX" } })).toEqual({ run: true });
  });

  test("a cloud launchpad that names no system runs only with its origin in SAP_ALLOW_SYSTEMS", () => {
    const flp: SessionInfo = { id: "chrome:2", surface: "fiori", where: "browser tab", url: "https://flp.example.com/ui" };
    expect(runs({ resource: "SalesOrders" }, { session: flp, env: { SAP_ALLOW_SYSTEMS: "origin:https://flp.example.com" } })).toEqual({ run: true });
    expect(runs({ resource: "SalesOrders" }, { session: flp, env: { SAP_ALLOW_SYSTEMS: "SBX" } }).run).toBe(false);
    // No client shown: none is added, and one given cannot be checked.
    expect(judge({ resource: "SalesOrders" }, { session: flp }).req.query).toEqual([]);
    expect(runs({ resource: "SalesOrders", query: { "sap-client": "100" } }, { session: flp })).toMatchObject({ run: false, refused: expect.stringMatching(/shows no client/) });
  });

  test("another origin than the tab's is refused; a path or the tab's own origin runs", () => {
    for (const service of ["https://other.example.com/sap/opu/odata/sap/ZSALES_SRV", "http://sap.example.com/sap/opu/odata/sap/ZSALES_SRV", "https://sap.example.com:8443/sap/opu/odata/sap/ZSALES_SRV", "//other.example.com/sap/opu/odata/sap/ZSALES_SRV"])
      for (const env of Object.values(SETTINGS)) expect(runs({ service, resource: "SalesOrders" }, { env })).toMatchObject({ run: false, refused: expect.stringMatching(/is not the tab's origin \(https:\/\/sap\.example\.com\)/) });
    expect(runs({ service: `${ORIGIN}${SERVICE}`, resource: "SalesOrders" })).toEqual({ run: true });
  });

  test("a resource that is an address of its own is no path below the service", () => {
    for (const resource of ["https://other.example.com/x", "//other.example.com/x", "SalesOrders#x", "Sales\\Orders"]) expect(() => normalizeOData({ service: SERVICE, resource }, TAB)).toThrow(/no path below the service/);
    expect(() => normalizeOData({ service: `${SERVICE}?$top=1`, resource: "x" }, TAB)).toThrow(/holds a query or a fragment/);
  });

  test("another client than the session's is refused, the session's runs", () => {
    for (const env of Object.values(SETTINGS)) {
      expect(runs({ resource: "SalesOrders", query: { "sap-client": "200" } }, { env })).toMatchObject({ run: false, refused: expect.stringMatching(/sap-client=200 is not the session's client \(100\)/) });
      expect(runs({ resource: "SalesOrders?SAP-CLIENT=000" }, { env }).run).toBe(false);
    }
    expect(runs({ resource: "SalesOrders?sap-client=100" })).toEqual({ run: true });
  });

  test("only a Web GUI or Fiori tab reads OData", () => {
    for (const surface of ["sapgui", "webdynpro"] as const) expect(runs({ resource: "SalesOrders" }, { session: { ...TAB, surface } })).toMatchObject({ run: false, refused: expect.stringMatching(/through a Web GUI or Fiori tab/) });
    expect(runs({ resource: "SalesOrders" }, { session: { ...TAB, surface: "fiori" } })).toEqual({ run: true });
    const { url: _, ...noUrl } = TAB;
    expect(runs({ resource: "SalesOrders" }, { session: noUrl })).toMatchObject({ run: false, refused: expect.stringMatching(/address is not known/) });
  });

  test("a tab on SAP's logon page is not read: nothing is sent before the user logs on", () => {
    for (const env of Object.values(SETTINGS)) expect(runs({ resource: "$metadata" }, { env, session: { ...TAB, logon: true } })).toMatchObject({ run: false, refused: expect.stringMatching(/shows SAP's logon page: log on in the tab, then call again/) });
  });

  test("the transaction lists do not apply: a service is no transaction", () => {
    expect(runs({ resource: "SalesOrders" }, { env: { SAP_ALLOW_TCODES: "VA03", SAP_BLOCK_TCODES: "SE16" }, session: { ...TAB, transaction: "SE16" } })).toEqual({ run: true });
  });
});

describe("the service's $metadata (SAP-49)", () => {
  test("names its entity sets, singletons, imports and operations, V2 and V4", () => {
    expect([...V2.sets]).toEqual(["SalesOrders", "Items"]);
    expect([...V2.imports]).toEqual(["ReleaseOrder", "CancelOrder"]);
    expect([...V4.sets]).toEqual(["SalesOrder", "Me"]);
    expect([...V4.imports]).toEqual(["SubmitAllOrders", "TopOrders"]);
    expect([...V4.operations].sort()).toEqual(["GetTotal", "Release", "SubmitAll", "TopOrders"]);
  });
  test("names the key properties of its entity types", () => {
    expect([...V2.keys]).toEqual(["OrderId", "ItemNo"]);
    expect([...V4.keys]).toEqual(["SalesOrder"]);
  });
  test("a text that is no service metadata gives none: the read is refused", () => {
    expect(parseMetadata("<html><body>Logon</body></html>")).toBeUndefined();
    expect(parseMetadata('{"d":{}}')).toBeUndefined();
  });
});

describe("no write verb in the code path, never an MCP tool (SAP-49)", () => {
  const root = join(import.meta.dir, "../..");
  const read = (rel: string) => readFileSync(join(root, rel), "utf8");
  test("the OData modules and the guard's decision name no method but GET, and no method override", () => {
    // replay --verify's read of a Fiori save (SAP-245) and the page's binding it reads first, too.
    const code = [read("src/core/odata.ts"), read("src/surfaces/browser/odata.ts"), read("src/act/odata.ts"), read("src/record/odata-proof.ts"), read("src/surfaces/fiori/binding.ts"), decideOData.toString()].join("\n");
    expect(code.match(/\b(?:POST|PUT|PATCH|MERGE|DELETE)\b|X-HTTP-Method/gi) ?? []).toEqual([]);
    // The tab's fetch: its method fixed, its only header Accept.
    expect(read("src/surfaces/browser/odata.ts")).toMatch(/fetch\(u\.href, \{ method: "GET", credentials: "same-origin", redirect: "manual", cache: "no-store", headers: \{ Accept: a\.accept \}, signal: stop\.signal \}\)/);
  });
  test("the MCP server and the agent CLI do not reach it", () => {
    // sap_replay (mcp/record-tools.ts) never asks replay for the OData read of a save (SAP-245); the CLI's replay does.
    for (const f of [...readdirSync(new URL("../../src/mcp", import.meta.url)).map((n) => `src/mcp/${n}`), "src/cli/agent.ts", "src/act/batch.ts"]) expect([f, /odata/i.test(read(f))]).toEqual([f, false]);
    expect(read("src/cli/record.ts")).toMatch(/odata: true/);
  });
});
