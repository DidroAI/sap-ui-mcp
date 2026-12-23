/**
 * `sap.odata(service)`: OData reads from the session's Web GUI or Fiori tab, for test setup and checks (SAP-49):
 *
 *   const so = sap.odata("/sap/opu/odata/sap/API_SALES_ORDER_SRV");
 *   const order = await so.get(`A_SalesOrder('${number}')`);
 *   expect(order.SoldToParty).toBe("17100001");
 *
 * GET only, with writes on or off; SDK only, never an MCP tool. Each request goes normalise → assess (by the service's
 * $metadata, read once per `odata()` object) → guard (core/guard.ts decideOData) → the tab's fetch (browser/odata.ts),
 * and is written to the ledger, refused or not. What comes back is masked (core/mask.ts `data`): with SAP_MASK_FIELDS,
 * a listed property reads "[masked]".
 */
import { decideOData, type Policy } from "../core/guard.js";
import { MASKED, masker } from "../core/mask.js";
import { assessOData, metadataRequest, normalizeOData, type ODataAssessment, type ODataKind, type ODataMetadata, type ODataRequest, parseMetadata, segmentName } from "../core/odata.js";
import type { Driver, ODataAnswer, SessionInfo } from "../core/types.js";
import { ledgerOf } from "../ledger.js";

/** How long one request may take in the tab. */
export const ODATA_TIMEOUT = 30_000;

/** What an OData object needs of its session (sdk/session.ts `odata`). */
export interface ODataHost {
  /** The session's driver, and its facts read again. */
  session(): Promise<{ driver: Driver; info: SessionInfo }>;
  readonly policy: Policy;
  /** The error the guard's refusal throws (the SDK's `Refused`). */
  refuse(message: string): Error;
}

/** SAP's own error text in an answer (V2: error.message.value; V4: error.message; XML: <message>). */
function sapError(a: ODataAnswer): string {
  const body = a.body ?? "";
  try {
    const j = JSON.parse(body) as { error?: { message?: string | { value?: string } } };
    const m = j.error?.message;
    const text = typeof m === "string" ? m : m?.value;
    if (text) return text;
  } catch {}
  // Bounded, and no part of the pattern crosses a "<": a long answer cannot make it slow.
  return /<message(?:\s[^<>]*)?>([^<]{1,300})<\/message>/.exec(body.slice(0, 20_000))?.[1] ?? "";
}

/** The data of a JSON answer, one level unwrapped: V2's `d` (its `results` for a collection), V4's `value` for a collection or a property. */
function unwrapped(j: unknown): unknown {
  if (!j || typeof j !== "object") return j;
  const o = j as Record<string, unknown>;
  if ("d" in o && Object.keys(o).length === 1) {
    const d = o.d as Record<string, unknown> | null;
    return d && typeof d === "object" && Array.isArray(d.results) ? d.results : d;
  }
  const own = Object.keys(o).filter((k) => !k.startsWith("@"));
  return own.length === 1 && own[0] === "value" ? o.value : o;
}

/**
 * The OData reads of one service from a session's tab: what `sap.odata(service)` returns.
 * @experimental
 */
export class OData {
  /** The service's $metadata, once read. */
  private metadata: ODataMetadata | undefined;

  constructor(
    private readonly host: ODataHost,
    /** The service root, as given: "/sap/opu/odata/sap/API_SALES_ORDER_SRV". */
    readonly service: string,
  ) {}

  /**
   * Reads below the service: an entity set ("A_SalesOrder", an array), an entity ("A_SalesOrder('4711')", an object),
   * its navigation or a property, "…/$count" (a number), "…/$value" (a text) or "$metadata" (its XML). `query`: OData's
   * read options, `{ $filter, $select, $expand, $orderby, $top, $skip }`. Throws `Refused` when the guard says no, an
   * Error with SAP's message when SAP answers with an error (a 404 for an entity that does not exist).
   */
  // biome-ignore lint/suspicious/noExplicitAny: a test reads the answer's properties as SAP names them.
  async get<T = any>(resource: string, query?: Record<string, string | number | boolean>, ...more: never[]): Promise<T> {
    // What untyped code passes after the query (a method, headers, a body) is kept, so that the guard refuses it.
    const asked = (more as unknown[])[0];
    const extra = asked && typeof asked === "object" ? (asked as { method?: unknown; headers?: unknown; body?: unknown }) : {};
    const { driver, info } = await this.host.session();
    const req = normalizeOData({ service: this.service, resource, ...(query !== undefined ? { query } : {}), method: extra.method, headers: extra.headers, body: extra.body }, info);
    let assessed = assessOData(req, this.metadata);
    let verdict = decideOData(this.host.policy, info, req, assessed);
    // Only the service's $metadata is missing: read it (a read, through the guard and the ledger too), then judge again.
    if (verdict.metadata) {
      const meta = await this.meta(driver, info, req);
      assessed = typeof meta === "string" ? { read: false, reason: meta } : assessOData(req, meta);
      verdict = decideOData(this.host.policy, info, req, assessed);
    }
    const answer = await this.send(driver, info, req, assessed, verdict);
    return this.value(req, assessed, answer) as T;
  }

  /** The service's $metadata, or why it could not be read (asked again next time). */
  private async meta(driver: Driver, info: SessionInfo, req: ODataRequest): Promise<ODataMetadata | string> {
    const m = metadataRequest(req);
    const assessed = assessOData(m);
    const a = await this.send(driver, info, m, assessed, decideOData(this.host.policy, info, m, assessed));
    if (a.status !== 200) return `the service's $metadata could not be read (SAP answered ${a.redirect ? "with a redirect, often to its logon page" : `${a.status ?? "nothing"}${a.statusText ? ` ${a.statusText}` : ""}`}), so what the request names cannot be checked`;
    this.metadata = parseMetadata(a.body ?? "");
    return this.metadata ?? "the service's $metadata is no OData metadata, so what the request names cannot be checked";
  }

  /** One request the guard judged, through the tab and the ledger: SAP's answer, or throws (refused, no answer). */
  private async send(driver: Driver, info: SessionInfo, req: ODataRequest, assessed: ODataAssessment, verdict: ReturnType<typeof decideOData>): Promise<ODataAnswer> {
    const ledger = ledgerOf(driver);
    const shown = masker().odataPath(req.path);
    const refuse = (why: string, then = "") => {
      ledger?.odata(info, req.method, shown, "refused", why);
      return this.host.refuse(masker().text(`odata ${req.method} ${shown}: ${why}${then}`));
    };
    if (!verdict.run) throw refuse(verdict.refused);
    if (!driver.odataGet) throw refuse(`this ${info.surface} session cannot read OData`, ". Connect to a Web GUI or Fiori tab of the same system.");
    const url = new URL(req.path, req.origin).href;
    const as = assessed.read && assessed.kind === "data" ? "json" : assessed.read && assessed.kind === "metadata" ? "xml" : "text";
    const t0 = Date.now();
    const a = await driver.odataGet(url, as, ODATA_TIMEOUT);
    const ms = Date.now() - t0;
    if (a.moved !== undefined) throw refuse(`the tab is at ${a.moved} now, not at the origin judged`, ". Nothing was sent: look at the session again.");
    if (a.error !== undefined) {
      ledger?.odata(info, req.method, shown, "failed", a.error, ms);
      throw new Error(masker().text(`odata GET ${shown}: no answer from SAP (${a.error}).`));
    }
    ledger?.odata(info, req.method, shown, "ran", a.redirect ? "a redirect, not followed" : `${a.status ?? "?"}${a.statusText ? ` ${a.statusText}` : ""}`, ms);
    return a;
  }

  /** What `get` gives for SAP's answer: the data, masked; or throws with SAP's error. */
  private value(req: ODataRequest, assessed: ODataAssessment, a: ODataAnswer): unknown {
    const kind: ODataKind = assessed.read ? assessed.kind : "data";
    const fail = (why: string) => new Error(masker().text(`odata GET ${masker().odataPath(req.path)}: ${why}`));
    if (a.redirect) throw fail("SAP answered with a redirect, often to its logon page: log on in the tab, then call again.");
    const status = a.status ?? 0;
    if (status < 200 || status > 299) {
      const said = sapError(a);
      throw fail(`SAP answered ${status}${a.statusText ? ` ${a.statusText}` : ""}${said ? `: ${said}` : ""}.`);
    }
    if (a.cut) throw fail("the answer is larger than 10 MB: narrow it with $top, $select or $filter.");
    const body = a.body ?? "";
    if (kind === "metadata") return body;
    if (/text\/html/i.test(a.type ?? "")) throw fail("SAP answered with a web page, not OData (a logon page?): log on in the tab, then call again.");
    if (kind === "count") {
      const n = Number(body.trim());
      return Number.isFinite(n) ? n : masker().text(body);
    }
    if (kind === "value") {
      const property = req.segments.at(-2) ?? "";
      return masker().listedColumn(property, property) ? (masker().learn(body), MASKED) : masker().text(body);
    }
    let j: unknown;
    try {
      j = JSON.parse(body);
    } catch {
      throw fail(`SAP's answer is no JSON (${a.type || "no content type"}): add $format: "json" to the query.`);
    }
    const data = unwrapped(j);
    // A navigation or a property read alone: V4 gives a property's value alone or as an array, without its name. It
    // is masked by the name the address gives it, as a value of the object it is part of would be.
    const name = req.segments.length > 1 ? (segmentName(req.segments.at(-1) ?? "") ?? "") : "";
    const named = !!data && typeof data === "object" && !Array.isArray(data) && name in data;
    return name && !named ? (masker().data({ [name]: data }) as Record<string, unknown>)[name] : masker().data(data);
  }
}
