/**
 * OData reads from the logged-on tab (SAP-49), for test setup and checks: the SDK's `sap.odata(service).get(...)`,
 * never an MCP tool. The request runs inside the Web GUI or Fiori tab (surfaces/browser/odata.ts), so the user's logon, client
 * and authorisations apply and no password is needed.
 *
 * Owner rule (2026-12-21): GET only, with writes on or off. No other method is in this code path: the request object
 * holds the method a caller asked only so that the guard can refuse it, and the tab's fetch has its method fixed.
 *
 *   normalise (normalizeOData) → assess (assessOData, by the service's $metadata) → guard (guard/guard.ts decideOData) → act
 *   (Driver `odataGet`), each request written to the ledger, its answer masked (mask/mask.ts `data`).
 *
 * What reads: a GET of an entity set, an entity, its navigation or a property, `$count`, `$value`, and `$metadata`,
 * below a SAP Gateway service root (/sap/opu/odata/ or /sap/opu/odata4/). Refused, with writes on too: another
 * method, headers or a body (a header can turn a GET into another method), `$batch` (sent as a multipart request
 * that can hold change sets), any function or action import (it may change data also when called as a GET: the agent
 * notes on SAP-49 treat them all as writes), a bound operation or a qualified name, a query option OData reads do not
 * take (a custom one can be a function's parameter or a method override), a system alias (`;o=`) and any address
 * that is not an OData service (other SAP addresses can run code on a GET: Web GUI takes a function code in its URL).
 */
import type { SessionInfo } from "./types.js";

/** What a script asked: `sap.odata(service).get(resource, query)`. */
export interface ODataAsk {
  /** The service root: "/sap/opu/odata/sap/API_SALES_ORDER_SRV", or that address with the tab's origin in front. */
  service: string;
  /** Below the root: "A_SalesOrder('4711')", "A_SalesOrder/$count", "$metadata"; a query after "?" too. */
  resource: string;
  /** Query options, after the resource's own: `{ $filter: "SoldToParty eq '17100001'", $top: 5 }`. */
  query?: Record<string, unknown>;
  /** Anything else untyped code passed along: kept so that the guard refuses it. Absent: the request is a GET. */
  method?: unknown;
  headers?: unknown;
  body?: unknown;
}

/** One request, as the guard judges it and the tab sends it. */
export interface ODataRequest {
  /** The method asked, upper case: "GET" unless untyped code asked another one (refused). */
  method: string;
  /** The origin the address names, or the tab's when it is a path; undefined when neither is known. */
  origin: string | undefined;
  /** The service root path, without its trailing slash: "/sap/opu/odata/sap/API_SALES_ORDER_SRV;v=0002". */
  service: string;
  /** The root's matrix parameters, as written: ";v=0002" is ["v=0002"]. */
  matrix: string[];
  /** The resource path below the root, one decoded segment each, keys included: ["A_SalesOrder('4711')", "to_Item"]. */
  segments: string[];
  /** The query options, decoded, in order. sap-client is the tab's client when the script gave none. */
  query: [string, string][];
  /** What else was asked: "headers", "body". */
  extra: string[];
  /** What is sent: the path and its query, encoded, relative to the origin. */
  path: string;
}

/** The names a service's $metadata gives (parseMetadata). */
export interface ODataMetadata {
  /** Entity sets and singletons: what a request may start with. */
  sets: Set<string>;
  /** Function and action imports. */
  imports: Set<string>;
  /** Functions and actions (bound or not), by their name without namespace. */
  operations: Set<string>;
  /** The key properties of its entity types: masking hides a key written without its name when one is listed. */
  keys: Set<string>;
}

/** What a read gives back: JSON data, a number ($count), a text ($value) or the service's $metadata (XML). */
export type ODataKind = "data" | "count" | "value" | "metadata";

export type ODataAssessment =
  | { read: true; kind: ODataKind; reason: string }
  /** `metadata`: refused only because the service's $metadata is not known yet; read it, then assess again. */
  | { read: false; reason: string; metadata?: true };

/**
 * SAP Gateway's service roots, the service alone: V2 /sap/opu/odata/<namespace>/<service>, V4
 * /sap/opu/odata4/<namespace>/<group or binding>/<repository>/<namespace>/<service>/<version>. A longer "root" would
 * end in a name the $metadata checks do not see (a function import).
 */
const ROOT = /^\/sap\/opu\/(?:odata(?:\/[^/]+){2}|odata4(?:\/[^/]+){6})$/i;
/** What a service root is written with ("/sap/opu/odata/sap/API_SALES_ORDER_SRV;v=0002"): no escape, no blank. */
const ROOT_CHARS = /^[A-Za-z0-9_/;=.-]*$/;
/** An OData simple identifier. */
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** The query options a read takes: OData's own for reading, SAP's client and language, and SAP's V2 search. */
const QUERY = new Set(["$filter", "$select", "$expand", "$orderby", "$top", "$skip", "$search", "$apply", "$format", "sap-client", "sap-language", "search"]);
/** What SAP gives beside the data, which get() does not return: a count, the next page's address. */
const BESIDE = new Set(["$inlinecount", "$count", "$skiptoken"]);

/** A query value as text: strings, numbers and booleans only. */
function queryValue(name: string, v: unknown): string {
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  throw new Error(`odata: the query option ${name} takes a string, a number or a boolean (got ${v === null ? "null" : typeof v}).`);
}

/** The origin of a web address ("https://host:8443"), or undefined. */
function originOfUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : undefined;
  } catch {
    return undefined;
  }
}

/** A path's segments, decoded; a "%" that does not decode stays as written (assess refuses what it cannot name). */
function decodedSegments(path: string): string[] {
  return path.split("/").map((s) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  });
}

/**
 * Normalise: what a script asked, as one request on this session's tab. The service is a path (or an address of the
 * tab's origin, which the guard compares); the resource is relative to it. sap-client is set to the tab's client when
 * the script gave none, so the read is in the client the session shows. Throws an Error only for what is no address at
 * all; everything the rules refuse is kept for assess and the guard to say.
 */
export function normalizeOData(ask: ODataAsk, session: Pick<SessionInfo, "url" | "client">): ODataRequest {
  if (typeof ask.service !== "string" || !ask.service.trim()) throw new Error('odata: give the service root, as "/sap/opu/odata/sap/API_SALES_ORDER_SRV".');
  if (typeof ask.resource !== "string") throw new Error('odata: give what to read below the service, as "A_SalesOrder(\'4711\')" or "A_SalesOrder/$count".');
  const tab = originOfUrl(session.url);
  const service = ask.service.trim();
  let root: URL;
  try {
    root = new URL(service, tab ?? "http://tab.invalid");
  } catch {
    throw new Error(`odata: "${service}" is no address. Give the service root, as "/sap/opu/odata/sap/API_SALES_ORDER_SRV".`);
  }
  if (root.search || root.hash || service.includes("\\")) throw new Error(`odata: the service root "${service}" holds a query or a fragment: give the root alone, and the query in get().`);
  // An address with a scheme, or one that starts with "//", names its own origin: the guard compares it with the tab's.
  const named = /^[a-z][a-z0-9+.-]*:|^\/\//i.test(service) ? root.origin : undefined;
  const rootPath = root.pathname.replace(/\/+$/, "");
  const resource = ask.resource.replace(/^\/(?!\/)/, "");
  if (/^[a-z][a-z0-9+.-]*:/i.test(resource) || resource.startsWith("//") || resource.includes("\\") || resource.includes("#"))
    throw new Error(`odata: "${ask.resource}" is no path below the service: give it relative to the root, as "A_SalesOrder('4711')".`);
  const at = resource.indexOf("?");
  const path = at < 0 ? resource : resource.slice(0, at);
  const query: [string, string][] = [];
  if (at >= 0) for (const [k, v] of new URLSearchParams(resource.slice(at + 1))) query.push([k, v]);
  if (ask.query !== undefined) {
    if (ask.query === null || typeof ask.query !== "object" || Array.isArray(ask.query)) throw new Error("odata: the query is an object of options: { $filter: \"...\", $top: 5 }.");
    for (const [k, v] of Object.entries(ask.query)) if (v !== undefined) query.push([k, queryValue(k, v)]);
  }
  if (session.client && !query.some(([k]) => k.toLowerCase() === "sap-client")) query.push(["sap-client", session.client]);
  const [servicePath = "", ...matrix] = rootPath.split(";");
  const segments = path ? decodedSegments(path) : [];
  const extra = [ask.headers !== undefined && ask.headers !== null && "headers", ask.body !== undefined && ask.body !== null && "body"].filter((x): x is string => !!x);
  const search = new URLSearchParams(query).toString().replace(/\+/g, "%20");
  return {
    method: ask.method === undefined ? "GET" : String(ask.method).toUpperCase(),
    origin: named ?? tab,
    service: rootPath,
    matrix: servicePath && matrix.length ? matrix : [],
    segments,
    query,
    extra,
    path: `${rootPath}/${path}${search ? `?${search}` : ""}`,
  };
}

/** The request for the service's $metadata, on the same tab and client. */
export function metadataRequest(req: ODataRequest): ODataRequest {
  const client = req.query.find(([k]) => k.toLowerCase() === "sap-client");
  const query: [string, string][] = client ? [client] : [];
  const search = new URLSearchParams(query).toString();
  return { method: "GET", origin: req.origin, service: req.service, matrix: req.matrix, segments: ["$metadata"], query, extra: [], path: `${req.service}/$metadata${search ? `?${search}` : ""}` };
}

/** The names of a service's $metadata (EDMX, V2 or V4); undefined when the text is no service metadata. */
export function parseMetadata(xml: string): ODataMetadata | undefined {
  if (!/<(?:\w+:)?Edmx\b/.test(xml) || !/<(?:\w+:)?EntityContainer\b/.test(xml)) return undefined;
  // No part of the pattern crosses a "<": each try ends at the next tag, so a long $metadata cannot make it slow.
  const names = (tags: string) => new Set([...xml.matchAll(new RegExp(`<(?:\\w+:)?(?:${tags})\\b[^<>]*?\\sName="([^"<>]+)"`, "g"))].map((m) => m[1] as string));
  return { sets: names("EntitySet|Singleton"), imports: names("FunctionImport|ActionImport"), operations: names("Function|Action"), keys: names("PropertyRef") };
}

/** A segment's name and whether a key follows it: "A_SalesOrder('4711')" is A_SalesOrder; undefined when it is no name with an optional key. */
export function segmentName(segment: string): string | undefined {
  const open = segment.indexOf("(");
  const name = open < 0 ? segment : segment.slice(0, open);
  if (open >= 0 && !segment.endsWith(")")) return undefined;
  return name;
}

const ONLY = "OData reads take a GET of an entity set, an entity, its navigation or a property, $count, $value or $metadata";

/**
 * Assess: is the request a read? By its form first (method, headers, body, address, $batch, query options), then, for
 * what it starts with, by the service's $metadata: an entity set or singleton reads; a function or action import, or a
 * name the metadata does not give, does not. Without `meta` a request that needs it is not judged yet (`metadata`).
 */
export function assessOData(req: ODataRequest, meta?: ODataMetadata): ODataAssessment {
  const no = (reason: string): ODataAssessment => ({ read: false, reason });
  if (req.method !== "GET") return no(`${req.method} is no read: ${ONLY}, with writes on or off`);
  if (req.extra.length) return no(`no ${req.extra.join(" or ")} may be given: a header can make a GET run as another method, a body can carry a change`);
  // As SAP names a root: an escape could hide a path (%2F) or a system alias (%3B) from the checks below.
  if (!ROOT_CHARS.test(req.service)) return no(`${req.service} holds a character a service root has not: write it as SAP names it, with letters, digits and _ - . / ; = only`);
  // Its shape without matrix parameters: "/sap/opu/odata/sap/X_SRV;v=2/Fn" has three segments below /sap/opu/odata/.
  if (!ROOT.test(req.service.replace(/;[^/]*/g, "")) || req.service.split("/").slice(1).some((s) => s === "." || s === ".." || s === ""))
    return no(
      `${req.service || "/"} is no OData service root: give SAP Gateway's root alone, /sap/opu/odata/<namespace>/<service> or /sap/opu/odata4/<namespace>/<group>/<repository>/<namespace>/<service>/<version>, and what to read in get() (other SAP addresses can run code on a GET)`,
    );
  const alias = req.matrix.find((m) => !/^v=\w+$/i.test(m));
  if (alias) return no(`;${alias} in the service root names a system alias or an option the guard cannot check: give the root without it (;v= for a version is fine)`);
  if (req.segments.some((s) => s.toLowerCase() === "$batch")) return no("$batch is sent as one multipart request that can hold change sets: read with one get() per request instead");
  for (const [k, v] of req.query) {
    if (BESIDE.has(k.toLowerCase())) {
      const set = req.segments[0] && segmentName(req.segments[0]);
      return no(`${k} is not read here: get() gives the data alone. Read "${set || "<entity set>"}/$count", and page with $top and $skip`);
    }
    if (!QUERY.has(k.toLowerCase())) return no(`the query option ${k} is not one a read takes (${[...QUERY].join(", ")}): a custom option can be a function's parameter or a method override`);
    if (k.toLowerCase() === "$format" && !/^(?:json|application\/json)\b/i.test(v)) return no(`$format=${v}: only JSON answers are read; leave $format out`);
  }
  const segs = req.segments;
  if (!segs.length) return no(`name what to read below the service: an entity set ("A_SalesOrder"), or "$metadata"`);
  if (segs[0] === "$metadata") return segs.length === 1 ? { read: true, kind: "metadata", reason: "the service's $metadata" } : no("$metadata stands alone");
  const last = segs[segs.length - 1] as string;
  const tail: ODataKind = last === "$count" ? "count" : last === "$value" ? "value" : "data";
  const body = tail === "data" ? segs : segs.slice(0, -1);
  if (!body.length) return no(`${last} follows what it counts or reads: "A_SalesOrder/${last}"`);
  const names: string[] = [];
  for (const s of body) {
    // SAP's web server reads a %2F as a path separator before Gateway sees the key (a / in a key is written %252F).
    if (s.includes("/")) return no(`"${s}" holds a %2F, which SAP's web server reads as a path: write a / in a key as %252F`);
    const name = segmentName(s);
    if (name === undefined || (s.startsWith("$") && name === s)) return no(`${s} is not read here: ${ONLY}`);
    if (name.includes(".")) return no(`${name} is a qualified name (a bound function or action, or a type cast): not read here`);
    if (!NAME.test(name)) return no(`"${s}" is no entity set, navigation or property name`);
    names.push(name);
  }
  if (!meta) return { read: false, reason: "the service's $metadata was not read, so what the request names cannot be checked", metadata: true };
  const [first, ...rest] = names as [string, ...string[]];
  if (meta.imports.has(first)) return no(`${first} is a function or action import of this service: it may change data, also when called as a GET`);
  if (!meta.sets.has(first)) return no(`${first} is no entity set of this service${meta.sets.size ? ` (its $metadata names ${[...meta.sets].slice(0, 8).join(", ")}${meta.sets.size > 8 ? ", ..." : ""})` : ""}`);
  const op = rest.find((n) => meta.operations.has(n) || meta.imports.has(n));
  if (op) return no(`${op} is a function or action of this service: it may change data, also when called as a GET`);
  return { read: true, kind: tail, reason: tail === "data" ? `a read of ${first}` : `${last} of ${first}` };
}
