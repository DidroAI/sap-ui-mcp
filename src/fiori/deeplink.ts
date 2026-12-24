/**
 * Open an object of a Fiori app by its key: {"do":"open","app":"#Customer-manage","key":"USCU_S04"}.
 *
 * Everything is read live from the app the launchpad just opened, never from a list kept here:
 * - the object page's route, from the app's router (Fiori elements V2 builds "C_X({keys1})", V4 declares
 *   "X({key}):?query:" in its manifest) and, for V4, the entity set its target binds;
 * - the entity set's key properties and their types, from the app's OData metadata;
 * - with properties that are not keys ({"Customer":"USCU_S04"} where the key is BusinessPartner), the one object
 *   that has those values, by a filtered read of at most two;
 * - whether the object exists and has a draft, by reading it (one GET of its keys).
 * The page is then opened in display mode: a draft-enabled key gets IsActiveEntity=true (V2 also the empty
 * DraftUUID); an object that has a draft is not opened (Fiori elements would show the draft, in edit mode).
 *
 * When there is no such page or object (a freestyle app, a key that is not found), the list the app shows is
 * filtered by the key instead (`ui5FilterList`): the filter bar's own API, then its search, which only reads.
 *
 * An address of one object without its draft keys (the PAGE line leaves them out, SAP-256) is opened as it was asked;
 * when the app needs the draft keys (SAP's message page after it, or the app on screen says so before), `addressObject`
 * reads its keys and the route is read again from the app, with them. After an open of an object's address,
 * `ui5Landed` says what the page shows: that object, another, or SAP's message page.
 *
 * Both functions run in the browser (page.evaluate): they use nothing from outside themselves.
 */

/**
 * What `ui5DeepLink` found: the route to open, why there is none, or that the app is not ready yet. `sure`: the route
 * and keys were read, and the object is not there or has a draft (no address of it would open it in display mode).
 */
export type DeepLink =
  | { wait: true }
  | { route: string; set: string; keys: string }
  | { why: string; values?: Record<string, string>; framed?: true; sure?: true };

/**
 * The object page route of `key` in the app the launchpad shows for `intent`, read from the running app; with `set`,
 * the route of that name only (the one an address named). `{wait:true}` while the launchpad still shows another app
 * or the app has not started.
 */
export async function ui5DeepLink(req: { intent: string; key: string | Record<string, string>; set?: string }): Promise<DeepLink> {
  // biome-ignore lint/suspicious/noExplicitAny: UI5 and launchpad objects
  type C = any;
  const w = window as C;
  const c = w.sap?.ushell?.Container;
  if (!c?.getServiceAsync) return { why: "this tab runs no launchpad" };
  const intentOf = (h: string) => h.replace(/^#/, "").split(/[?&~/]/)[0] ?? "";
  if (intentOf(String(location.hash)) !== intentOf(req.intent)) return { wait: true };
  let comp: C;
  try {
    const app: C = (await c.getServiceAsync("AppLifeCycle")).getCurrentApplication();
    // The launchpad may still name the app before this one.
    const i: C = await app?.getIntent?.();
    if (i?.semanticObject && `${i.semanticObject}-${i.action}` !== intentOf(req.intent)) return { wait: true };
    comp = app?.componentInstance;
    // A transaction, a Web Dynpro app or a UI5 app the launchpad runs in an iframe: no page of it to read here, and
    // no filter bar in this frame. Said at once, not waited for (a Customer-display mapped to XD03).
    const type = typeof app?.applicationType === "string" ? app.applicationType : undefined;
    const other = type && type !== "UI5" ? type : undefined;
    const framed = !other && !comp && typeof document !== "undefined" && [...document.querySelectorAll("iframe")].some((f) => f.id.startsWith("application-") && f.id.includes(intentOf(req.intent)));
    if (other || framed) return { why: `the app is a ${other ?? "framed"} app, not a Fiori elements page: enter the key on its screen`, framed: true };
  } catch {
    comp = undefined;
  }
  if (!comp?.getManifest) return { wait: true };
  const given: Record<string, string> = typeof req.key === "string" ? {} : { ...req.key };
  const asked = (why: string, values?: Record<string, string>): DeepLink => ({ why, ...(values ? { values } : Object.keys(given).length ? { values: given } : {}) });
  const manifest: C = comp.getManifest() ?? {};
  const router: C = comp.getRouter?.();
  const model: C = comp.getModel?.();
  const meta: C = model?.getMetaModel?.();
  if (!router || !meta) return asked("the app has no router or no OData model to read its object pages from");

  // The routes of one object: "Set({key})", with an optional query.
  const routing: C = manifest["sap.ui5"]?.routing ?? {};
  const declared: C[] = Array.isArray(routing.routes) ? routing.routes : Object.entries(routing.routes ?? {}).map(([name, r]) => ({ name, ...(r as object) }));
  const patterns = new Map<string, { pattern: string; target?: unknown }>();
  for (const r of declared) if (typeof r?.pattern === "string") patterns.set(String(r.name), { pattern: r.pattern, target: r.target });
  for (const [name, r] of Object.entries((router._oRoutes ?? {}) as Record<string, C>)) {
    const pattern = r?.getPattern?.() ?? r?._oConfig?.pattern;
    if (typeof pattern === "string" && !patterns.has(name)) patterns.set(name, { pattern });
  }
  const targets: C = routing.targets ?? {};
  const setOf = (target: unknown): string | undefined => {
    for (const t of Array.isArray(target) ? target : [target]) {
      const s = targets[String(t)]?.options?.settings;
      const set = s?.entitySet ?? (typeof s?.contextPath === "string" ? s.contextPath.replace(/^\//, "") : undefined);
      if (typeof set === "string" && /^[A-Za-z_][\w.]*$/.test(set)) return set;
    }
    return undefined;
  };
  // The list's entity set: Fiori elements V2 (sap.ui.generic.app) or V4 (its ListReport target).
  const pages: C = manifest["sap.ui.generic.app"]?.pages;
  const first: C = Array.isArray(pages) ? pages[0] : pages && typeof pages === "object" ? Object.values(pages)[0] : undefined;
  const listTarget = Object.values(targets).find((t: C) => /ListReport|AnalyticalListPage/.test(String(t?.name ?? "")));
  const listSet: string | undefined = first?.entitySet ?? setOf(Object.keys(targets).find((k) => targets[k] === listTarget));
  const routes: { prefix: string; set: string }[] = [];
  for (const { pattern, target } of patterns.values()) {
    const m = /^([A-Za-z_][\w.]*)\(\{\w+\}\)(?:\{\?\w+\}|:\?\w+:)?$/.exec(pattern);
    if (m?.[1] && !routes.some((r) => r.prefix === m[1])) routes.push({ prefix: m[1], set: setOf(target) ?? m[1] });
  }
  const mine = req.set ? routes.filter((r) => r.prefix === req.set) : routes.length > 1 && listSet ? routes.filter((r) => r.set === listSet) : routes;
  const route = mine.length === 1 ? mine[0] : undefined;
  if (!route && req.set) return asked(`the app has no object page of ${req.set}`);
  if (!route) return asked(routes.length ? `the app has object pages of ${routes.map((r) => r.set).join(", ")}, and its list says none of them` : "the app has no object page route");

  // The entity set's keys and their types, from the service's metadata.
  const v4 = typeof meta.requestObject === "function";
  let keys: string[] = [];
  const types: Record<string, string> = {};
  let drafts = false;
  try {
    if (v4) {
      const t: C = await meta.requestObject(`/${route.set}/`);
      if (!t || !Array.isArray(t.$Key)) return asked(`the service has no entity set ${route.set}`);
      if (t.$Key.some((k: unknown) => typeof k !== "string")) return asked(`${route.set} has a key with an alias`);
      keys = t.$Key;
      for (const [k, v] of Object.entries(t as Record<string, C>)) if (v?.$kind === "Property") types[k] = String(v.$Type ?? "");
      drafts = !!t.HasDraftEntity;
    } else {
      await meta.loaded?.();
      const set: C = meta.getODataEntitySet?.(route.set);
      const t: C = set && meta.getODataEntityType?.(set.entityType);
      if (!t?.key?.propertyRef) return asked(`the service has no entity set ${route.set}`);
      keys = t.key.propertyRef.map((p: C) => String(p.name));
      for (const p of t.property ?? []) types[String(p.name)] = String(p.type);
      drafts = (t.property ?? []).some((p: C) => p.name === "HasDraftEntity");
    }
  } catch (e) {
    return asked(`the app's metadata could not be read (${String((e as Error)?.message ?? e).slice(0, 80)})`);
  }

  // Each value as an OData literal of its type, V2's or V4's way; `inPath` escapes it for an address.
  const literal = (type: string, v: string, inPath = true): string | undefined => {
    if (type === "Edm.String") return `'${inPath ? encodeURIComponent(v.replace(/'/g, "''")) : v.replace(/'/g, "''")}'`;
    if (type === "Edm.Guid") return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v) ? (v4 ? v : `guid'${v}'`) : undefined;
    if (type === "Edm.Boolean") return /^(true|false)$/.test(v) ? v : undefined;
    if (/^Edm\.(Byte|SByte|Int16|Int32)$/.test(type)) return /^-?\d{1,10}$/.test(v) ? v : undefined;
    if (type === "Edm.Int64") return /^-?\d{1,19}$/.test(v) ? (v4 ? v : `${v}L`) : undefined;
    if (type === "Edm.Decimal") return /^-?\d{1,31}(\.\d{1,31})?$/.test(v) ? (v4 ? v : `${v}M`) : undefined;
    if (type === "Edm.Date" && v4) return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined;
    if (type === "Edm.DateTime" && !v4) return /^\d{4}-\d{2}-\d{2}$/.test(v) ? `datetime'${v}T00${inPath ? "%3A" : ":"}00${inPath ? "%3A" : ":"}00'` : undefined;
    return undefined;
  };
  // Reads (GET, never more): one object by its path, or up to two of the entity set by a filter. A V2 read and a V4
  // binding alike; every answer within 15 s.
  // The timeout ends with the answer: a promise left pending holds UI5's autowaiter for 1,000 ms (SAP-205).
  const timed = <T,>(p: Promise<T>, late: T) =>
    new Promise<T>((done, fail) => {
      const t = setTimeout(() => done(late), 15000);
      p.then(
        (v) => (clearTimeout(t), done(v)),
        (e) => (clearTimeout(t), fail(e)),
      );
    });
  const get = (path: string, query: Record<string, string>): Promise<{ data?: C; status?: number | undefined; late?: true }> =>
    timed(
      new Promise((done) => {
        try {
          if (v4) {
            const list = !path.includes("(");
            // A V4 list binding takes no $top: requestContexts(0, 2) asks for two.
            const { $top: _top, ...params } = query;
            const b: C = list ? model.bindList(`/${path}`, undefined, undefined, undefined, params) : model.bindContext(`/${path}`, undefined, params);
            (list ? b.requestContexts(0, 2).then((cs: C[]) => cs.map((x) => x.getObject())) : b.requestObject()).then(
              (d: C) => {
                done({ data: d });
                b.destroy?.();
              },
              (e: C) => {
                done({ status: Number(e?.status) || undefined });
                b.destroy?.();
              },
            );
          } else {
            model.read(`/${path}`, {
              urlParameters: query,
              success: (d: C) => done({ data: Array.isArray(d?.results) ? d.results : d }),
              error: (e: C) => done({ status: Number(e?.statusCode) || undefined }),
            });
          }
        } catch {
          done({});
        }
      }),
      { late: true },
    );

  // The agent's key on the entity set's keys: an id alone fills the one key that is not a draft's. Properties that
  // are not keys ("Customer" where the key is BusinessPartner) find the one object that has those values.
  const DRAFT = new Set(["IsActiveEntity", "DraftUUID"]);
  const own = keys.filter((k) => !DRAFT.has(k));
  const named = (o: Record<string, string>) =>
    Object.entries(o)
      .map(([k, v]) => `${k}=${v}`)
      .join(",");
  const select = [...keys, ...(drafts ? ["HasDraftEntity"] : [])].join(",");
  let values: Record<string, string> = {};
  if (typeof req.key === "string") {
    if (own.length !== 1) return asked(`${route.set} has the keys ${own.join(", ")}: name each, e.g. "key":"${own.map((k) => `${k}=...`).join(",")}"`);
    values[own[0] as string] = req.key;
  } else {
    const props: Record<string, string> = {};
    for (const [n, v] of Object.entries(req.key)) {
      const k = Object.keys(types).find((x) => x.toLowerCase() === n.toLowerCase());
      if (!k) return asked(`${route.set} has no property ${n} (its keys: ${own.join(", ")})`);
      if (DRAFT.has(k)) return asked(`${k} is not given: the object opens as saved, never as a draft`);
      props[k] = v;
    }
    if (Object.keys(props).every((k) => keys.includes(k))) {
      const missing = own.filter((k) => !(k in props));
      if (missing.length) return asked(`${route.set} needs the key${missing.length > 1 ? "s" : ""} ${missing.join(", ")} too`, props);
      values = props;
    } else {
      const terms: string[] = [];
      for (const [k, v] of Object.entries(props)) {
        const l = literal(types[k] ?? "", v, false);
        if (l === undefined) return asked(`${k} = "${v}" is no ${types[k] || "value of a known type"}`, props);
        terms.push(`${k} eq ${l}`);
      }
      if (keys.includes("IsActiveEntity")) terms.push("IsActiveEntity eq true");
      const found = await get(route.set, { $filter: terms.join(" and "), $select: own.join(","), $top: "2" });
      const rows: C[] = Array.isArray(found.data) ? found.data : [];
      if (rows.length !== 1)
        return asked(found.late ? "the service did not answer within 15 s" : found.data ? `${rows.length ? "more than one" : "no"} ${route.set} has ${named(props)}` : `the service did not list ${route.set}${found.status ? ` (HTTP ${found.status})` : ""}`, props);
      values = Object.fromEntries(own.map((k) => [k, String(rows[0]?.[k] ?? "")]));
    }
  }
  const all: Record<string, string> = { ...values };
  if (keys.includes("IsActiveEntity")) all.IsActiveEntity = "true";
  if (keys.includes("DraftUUID")) all.DraftUUID = "00000000-0000-0000-0000-000000000000";
  const parts: string[] = [];
  for (const k of keys) {
    const l = literal(types[k] ?? "", all[k] ?? "");
    if (l === undefined) return asked(`${k} = "${all[k]}" is no ${types[k] || "value of a known type"}`, values);
    parts.push(keys.length === 1 ? l : `${k}=${l}`);
  }
  const path = `${route.set}(${parts.join(",")})`;

  // Read the object (its keys only): there or not, and with a draft or not.
  const got = await get(path, { $select: select });
  if (!got.data) {
    if (got.status === 404) return { ...asked(`there is no ${route.set} ${named(values)}`, values), sure: true };
    return asked(got.late ? "the service did not answer within 15 s" : `the service did not give ${route.set} ${named(values)}${got.status ? ` (HTTP ${got.status})` : ""}`, values);
  }
  if (got.data.HasDraftEntity === true) return { ...asked(`${route.set} ${named(values)} has a draft: its page would open the draft, in edit mode`, values), sure: true };
  return { route: `${route.prefix}(${parts.join(",")})`, set: route.set, keys: named(values) };
}

/**
 * Filters the list the app shows by `values` (property -> value, each "equal to"), then searches: the filter bar
 * of Fiori elements V2 (SmartFilterBar) or V4 (an mdc FilterBar). `search` with no values: the bar's search field.
 * `{wait:true}` while no filter bar is ready. Searching reads; nothing else is pressed.
 */
export async function ui5FilterList(req: { values: Record<string, string>; search?: string }): Promise<{ done: string } | { why: string } | { wait: true }> {
  // biome-ignore lint/suspicious/noExplicitAny: UI5 objects
  type C = any;
  const sap = (window as C).sap;
  let all: Record<string, C> = {};
  try {
    all = sap?.ui?.require?.("sap/ui/core/Element")?.registry?.all?.() ?? {};
  } catch {
    all = {};
  }
  // On screen only: the launchpad keeps apps opened before in hidden containers, their filter bars included.
  const shown = (c: C) => {
    const el = c?.getDomRef?.();
    return !!el && el.offsetWidth > 0 && el.offsetHeight > 0;
  };
  const bars = Object.values(all).filter((c: C) => (c?.isA?.("sap.ui.comp.smartfilterbar.SmartFilterBar") || c?.isA?.("sap.ui.mdc.FilterBar")) && shown(c));
  const bar: C = bars[0];
  if (!bar) return { wait: true };
  const entries = Object.entries(req.values);
  const said = entries.map(([k, v]) => `${k} = ${v}`).join(", ");
  try {
    if (bar.isA("sap.ui.comp.smartfilterbar.SmartFilterBar")) {
      if (bar.isInitialised && !bar.isInitialised()) return { wait: true };
      const names = new Set((bar.getAllFilterItems?.(false) ?? []).map((i: C) => i.getName?.()));
      const known = entries.filter(([k]) => names.has(k));
      if (known.length && known.length === entries.length) {
        const data: Record<string, unknown> = {};
        for (const [k, v] of known) {
          const control: C = bar.determineControlByName?.(k);
          data[k] = control?.isA?.("sap.m.MultiInput") || !control?.setValue ? { items: [], ranges: [{ exclude: false, operation: "EQ", value1: v, value2: null, keyField: k }], value: null } : v;
        }
        bar.setFilterData(data, false);
        bar.search();
        return { done: `the list is filtered by ${said}` };
      }
      const text = req.search ?? (entries.length === 1 ? entries[0]?.[1] : undefined);
      const basic: C = bar.getBasicSearchControl?.();
      if (text && basic?.setValue) {
        basic.setValue(text);
        bar.setBasicSearchValue?.(text);
        bar.search();
        return { done: `the list is searched for "${text}"` };
      }
      return { why: `its filter bar has no filter ${entries.filter(([k]) => !names.has(k)).map(([k]) => k).join(", ") || "for the key"} and no search field` };
    }
    // Fiori elements V4: the mdc FilterBar takes its conditions through StateUtil.
    if (!entries.length) return { why: "the key's properties are not known, and a V4 filter bar is filtered by property" };
    await bar.initialized?.();
    const StateUtil: C = await new Promise((done) => sap.ui.require(["sap/ui/mdc/p13n/StateUtil"], done, () => done(undefined)));
    if (!StateUtil?.applyExternalState) return { why: "the filter bar cannot be set from outside (no StateUtil)" };
    await StateUtil.applyExternalState(bar, { filter: Object.fromEntries(entries.map(([k, v]) => [k, [{ operator: "EQ", values: [v] }]])) });
    const set = bar.getConditions?.() ?? {};
    const miss = entries.filter(([k]) => !set[k]?.length).map(([k]) => k);
    if (miss.length) return { why: `its filter bar has no filter ${miss.join(", ")}` };
    await bar.triggerSearch?.();
    return { done: `the list is filtered by ${said}` };
  } catch (e) {
    return { why: `the filter bar failed (${String((e as Error)?.message ?? e).slice(0, 80)})` };
  }
}

/**
 * Has the object page of `set` its object? A Fiori elements page on screen whose binding context is an object of
 * the entity set, with its data loaded. False while it loads; the driver waits for it after opening the page.
 */
export function ui5ObjectShown(set: string): boolean {
  // biome-ignore lint/suspicious/noExplicitAny: UI5 objects
  type C = any;
  const sap = (window as C).sap;
  let all: Record<string, C> = {};
  try {
    all = sap?.ui?.require?.("sap/ui/core/Element")?.registry?.all?.() ?? {};
  } catch {
    return true;
  }
  for (const c of Object.values(all)) {
    if (!c?.isA?.("sap.uxap.ObjectPageLayout")) continue;
    const el = c.getDomRef?.();
    if (!el || !(el.offsetWidth > 0)) continue;
    const ctx = c.getBindingContext?.();
    if (ctx && String(ctx.getPath?.() ?? "").startsWith(`/${set}(`) && ctx.getObject?.() !== undefined) return true;
  }
  return false;
}

/** The object an address names: see `addressObject`. */
export interface AddressObject {
  /** The address before its inner route: the intent and its parameters ("#Customer-manage"). */
  intent: string;
  /** The last object of the route: its entity set or navigation property ("C_BusinessPartnerCustomer", "to_Item"). */
  set: string;
  /** Its keys as written (name -> literal, "" for an unnamed one). */
  literals: Record<string, string>;
  /** Its own keys (no draft key) as open's "key" takes them: one id, or name -> value; undefined when a value is of no type read here. */
  key: string | Record<string, string> | undefined;
  /** How many objects the route names: 1 for an object of the app's list, more for an item of one. */
  objects: number;
  /** The route is that one object and nothing more, with no draft key: open rebuilds it from the app's metadata. */
  alone: boolean;
}

/** A key literal of an address as open's "key" takes it: 'O''B%2F1' is O'B/1, guid'…' its guid; a number, a boolean, a V4 guid as written. */
function keyValue(lit: string): string | undefined {
  const quoted = /^'((?:[^']|'')*)'$/.exec(lit);
  if (quoted) {
    try {
      return decodeURIComponent(quoted[1] ?? "").replace(/''/g, "'");
    } catch {
      return undefined;
    }
  }
  const guid = /^(?:guid'([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})'|([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}))$/i.exec(lit);
  if (guid) return guid[1] ?? guid[2];
  if (/^-?\d{1,31}(?:\.\d{1,31})?[LM]?$/i.test(lit)) return lit.replace(/[LM]$/i, "");
  return /^(?:true|false)$/.test(lit) ? lit : undefined;
}

/**
 * One object of a route at `pos`: "Set(K='1',N=2)" or "Set('1')", its name, what its parentheses hold and where it
 * ends. Read character by character (no regex that backtracks on "''''"): a parenthesis inside quotes is the value's.
 */
function segmentAt(s: string, pos: number): { set: string; body: string; end: number } | undefined {
  const set = /^[A-Za-z_][\w.]*/.exec(s.slice(pos))?.[0];
  if (!set || s[pos + set.length] !== "(") return undefined;
  const from = pos + set.length + 1;
  let quoted = false;
  for (let i = from; i < s.length; i++) {
    const ch = s[i];
    if (ch === "'") quoted = !quoted;
    else if (!quoted && ch === "(") return undefined;
    else if (!quoted && ch === ")") return { set, body: s.slice(from, i), end: i + 1 };
  }
  return undefined;
}

/** The keys of one object's parentheses, by name ("" for one unnamed): commas inside quotes stay in the value. */
function literalsOf(body: string): Record<string, string> | undefined {
  const parts: string[] = [];
  let cur = "";
  let quoted = false;
  for (const ch of body) {
    if (ch === "'") quoted = !quoted;
    if (ch === "," && !quoted) {
      parts.push(cur);
      cur = "";
    } else cur += ch;
  }
  parts.push(cur);
  const out: Record<string, string> = {};
  for (const p of parts) {
    const m = /^\s*([A-Za-z_]\w*)=(.+)$/s.exec(p);
    if (m) out[m[1] as string] = (m[2] as string).trim();
    else if (parts.length === 1 && p.trim()) out[""] = p.trim();
    else return undefined;
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * The object a launchpad address names: the last object of its inner route ("#Customer-manage&/C_X(K='1')/"), or
 * undefined when the route names none (the app, its list, a route of words). `path` alone ("/C_X(K='1')"): a
 * binding context's path, read the same way.
 */
export function addressObject(app: string): AddressObject | undefined {
  const at = app.indexOf("&/");
  const path = app.startsWith("/");
  if (at < 0 && !path) return undefined;
  const intent = path ? "" : app.slice(0, at);
  const inner = path ? app.slice(1) : app.slice(at + 2);
  const segments: { set: string; literals: Record<string, string> }[] = [];
  let pos = 0;
  for (;;) {
    const m = segmentAt(inner, pos);
    if (!m) break;
    const literals = literalsOf(m.body);
    if (!literals) return undefined;
    segments.push({ set: m.set, literals });
    pos = m.end;
    if (inner[pos] !== "/" || !/^\/[A-Za-z_]/.test(inner.slice(pos))) break;
    pos++;
  }
  const last = segments.at(-1);
  if (!last) return undefined;
  const rest = inner.slice(pos);
  if (rest && rest !== "/" && !rest.startsWith("?")) return undefined;
  const drafts = segments.some((s) => "IsActiveEntity" in s.literals || "DraftUUID" in s.literals);
  const values = ownKeys(last.literals).map(([k, v]) => [k, keyValue(v)] as const);
  const key = !values.length || values.some(([, v]) => v === undefined) ? undefined : values.length === 1 && values[0]?.[0] === "" ? values[0][1] : Object.fromEntries(values.filter(([k]) => k) as [string, string][]);
  return { intent, set: last.set, literals: last.literals, key, objects: segments.length, alone: segments.length === 1 && (rest === "" || rest === "/") && !drafts && key !== undefined };
}

/** An object's keys that are its own: not the draft's (DraftUUID, IsActiveEntity). */
const ownKeys = (literals: Record<string, string>) => Object.entries(literals).filter(([k]) => k !== "DraftUUID" && k !== "IsActiveEntity");

/** Keys as the answers write them: "BusinessPartner=17100013", an unnamed one by its value alone. */
const keysText = (literals: Record<string, string>) =>
  ownKeys(literals)
    .map(([k, v]) => `${k ? `${k}=` : ""}${keyValue(v) ?? v}`)
    .join(",");

/**
 * The object page shows another object than the address asked for (its binding context's `path`): what each is, for
 * the answer; undefined when it shows that object, or one of another entity set (an item's page: not compared).
 * A draft where the saved object was asked for, or the other way round, is another object too; but not the object's
 * draft after an open that `edits` (judged a write: edit mode makes a draft at once, risk.ts EDIT_MODE).
 */
export function otherObject(asked: AddressObject, path: string, edits = false): { shown: string; asked: string } | undefined {
  const shown = addressObject(path);
  if (!shown || shown.set !== asked.set) return undefined;
  // A guid compared in either case: SAP writes it in lower case, an address may have it in upper case.
  const value = (v: string) => {
    const x = keyValue(v) ?? v;
    return /^[0-9a-f-]{36}$/i.test(x) ? x.toLowerCase() : x;
  };
  const a = ownKeys(asked.literals);
  const b = ownKeys(shown.literals);
  const unnamed = a.length === 1 && a[0]?.[0] === "";
  const differs = unnamed ? b.length === 1 && value(b[0]?.[1] ?? "") !== value(a[0]?.[1] ?? "") : a.some(([k, v]) => shown.literals[k] !== undefined && value(shown.literals[k] as string) !== value(v));
  const active = asked.literals.IsActiveEntity;
  const now = shown.literals.IsActiveEntity;
  const draft = active !== undefined && now !== undefined && active !== now && !(edits && now === "false");
  if (!differs && !draft) return undefined;
  const of = (o: AddressObject, l: Record<string, string>) => `${keysText(l)}${draft ? (o.literals.IsActiveEntity === "false" ? " (a draft)" : " (saved)") : ""}`;
  return { shown: `${shown.set} ${of(shown, shown.literals)}`, asked: of(asked, asked.literals) };
}

/**
 * After an open of an object's address, what the page shows: the object page with its object (`path`, its binding
 * context), SAP's message page in place of the page (`message`, in SAP's words: "The requested data was not found."),
 * or the object page still loading (`loading`). `{}`: a page of another kind, of which nothing is said. Runs in the
 * browser: it uses nothing from outside itself.
 */
export function ui5Landed(): { path?: string; message?: string; loading?: true } {
  // biome-ignore lint/suspicious/noExplicitAny: UI5 objects
  type C = any;
  const sap = (window as C).sap;
  let all: Record<string, C> = {};
  try {
    all = sap?.ui?.require?.("sap/ui/core/Element")?.registry?.all?.() ?? {};
  } catch {
    return {};
  }
  const shown = (c: C) => {
    const el = c?.getDomRef?.();
    return !!el && el.offsetWidth > 0;
  };
  let loading = false;
  for (const c of Object.values(all)) {
    if (!c?.isA?.("sap.uxap.ObjectPageLayout") || !shown(c)) continue;
    const ctx = c.getBindingContext?.();
    const path = ctx?.getPath?.();
    if (path && ctx.getObject?.() !== undefined) return { path: String(path) };
    loading = true;
  }
  // An empty table's or a dialog's picture is no page of its own.
  const inside = (c: C) => {
    for (let p = c.getParent?.(), i = 0; p && i < 40; p = p.getParent?.(), i++)
      if (["sap.m.ListBase", "sap.ui.table.Table", "sap.ui.mdc.Table", "sap.ui.comp.smarttable.SmartTable", "sap.m.Dialog", "sap.m.Popover"].some((t) => p.isA?.(t))) return true;
    return false;
  };
  for (const c of Object.values(all)) {
    const picture = c?.isA?.("sap.m.IllustratedMessage");
    if ((!picture && !c?.isA?.("sap.m.MessagePage")) || !shown(c) || inside(c)) continue;
    const words = (picture ? [c.getTitle?.()] : [c.getText?.(), c.getTitle?.()]).map((x: unknown) => String(x ?? "").replace(/\s+/g, " ").trim()).find(Boolean);
    return { message: words || "an error page" };
  }
  return loading ? { loading: true } : {};
}
