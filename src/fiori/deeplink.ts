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
 * Both functions run in the browser (page.evaluate): they use nothing from outside themselves.
 */

/** What `ui5DeepLink` found: the route to open, why there is none, or that the app is not ready yet. */
export type DeepLink =
  | { wait: true }
  | { route: string; set: string; keys: string }
  | { why: string; values?: Record<string, string>; framed?: true };

/**
 * The object page route of `key` in the app the launchpad shows for `intent`, read from the running app.
 * `{wait:true}` while the launchpad still shows another app or the app has not started.
 */
export async function ui5DeepLink(req: { intent: string; key: string | Record<string, string> }): Promise<DeepLink> {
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
  const mine = routes.length > 1 && listSet ? routes.filter((r) => r.set === listSet) : routes;
  const route = mine.length === 1 ? mine[0] : undefined;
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
    return asked(
      got.late ? "the service did not answer within 15 s" : got.status === 404 ? `there is no ${route.set} ${named(values)}` : `the service did not give ${route.set} ${named(values)}${got.status ? ` (HTTP ${got.status})` : ""}`,
      values,
    );
  }
  if (got.data.HasDraftEntity === true) return asked(`${route.set} ${named(values)} has a draft: its page would open the draft, in edit mode`, values);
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
