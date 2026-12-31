/** The apps the launchpad offers this user. Runs in the page. */

/**
 * An app of the launchpad: its title (and subtitle) and the intent that opens it, with the parameters its tile passes
 * ("#FinanceApplicationJob-scheduleAccPayableJobs?JobCatalogEntryName=..."). `open`: what an open action sends for it
 * when that is shorter than the intent: its title, which names this app alone.
 */
export interface LaunchpadApp {
  title: string;
  subtitle?: string;
  intent: string;
  open?: string;
}

/**
 * In the page: whether the launchpad can open `hash` (its Navigation service), and else, or for a `title` that is no
 * intent, the apps of the user's catalogs whose titles are closest (SearchableContent): the same title first, then
 * the most words of the title or of the intent ("#CustomerLineItem-manage": customer, line, item, manage). An app's
 * intent carries the parameters its tile passes: a target mapping can need them (field test 2026-12-13, F10:
 * "#FinanceApplicationJob-scheduleAccPayableJobs" alone is no app; with its tile's JobCatalogEntryName it is). Only
 * apps the launchpad says it can open are named or picked; `unstartable`: those of the catalogs it says it cannot.
 * `ok` undefined: the launchpad did not say. `pick`: the intent the address, a business object or a title stands for,
 * when the catalogs name one: for a bare intent the launchpad cannot open, its one app with the tile's parameters; of
 * a semantic object, the only app, or its only "manage", or its only "display" app; else the one app of that exact
 * title; else for a transaction code (`tcode`), the one tile that starts it, else Shell-startGUI with it when the
 * launchpad can open that and no app matches the word (else offered among the apps). `gui` false: the launchpad
 * cannot start the code with Shell-startGUI. `searched`: the catalogs were read. `apps` names an address once: a tile
 * under a second title opens the same app (0.9.0 open-ended set: 10 of the 19 lists named an address twice, 11 of
 * their 95 entries). `more`: how many more apps have those words than `apps` names. Runs in the browser: it uses nothing from
 * outside itself.
 */
export async function ui5Apps(a: { hash?: string; title?: string; tcode?: string; wdaOnly?: boolean }): Promise<{ ok?: boolean; apps: LaunchpadApp[]; more?: number; pick?: string; resolved?: string | null; unstartable?: LaunchpadApp[]; gui?: false; searched?: true }> {
  // biome-ignore lint/suspicious/noExplicitAny: the launchpad's objects
  const c = (window as any).sap?.ushell?.Container;
  if (!c?.getServiceAsync) return { apps: [] };
  // The URL the launchpad starts an intent with: its target mapping's, with the mapping's default parameters
  // ("preferredMode=create") that the intent does not show. Read only, nothing opens. null: the launchpad did not say.
  const resolve = async (hash: string): Promise<string | null> => {
    try {
      const r = await (await c.getServiceAsync("ClientSideTargetResolution")).resolveHashFragment(hash.startsWith("#") ? hash : `#${hash}`);
      return typeof r?.url === "string" ? r.url : null;
    } catch {
      return null;
    }
  };
  // Whether the launchpad can open each address: true, false, or undefined where it did not say.
  const supported = async (hashes: string[]): Promise<(boolean | undefined)[]> => {
    if (!hashes.length) return [];
    try {
      const nav = await c.getServiceAsync("Navigation");
      const r = await nav.isNavigationSupported(hashes.map((h) => ({ target: { shellHash: h } })));
      return hashes.map((_, i) => (typeof r?.[i]?.supported === "boolean" ? r[i].supported : undefined));
    } catch {
      return hashes.map(() => undefined);
    }
  };
  const base = (intent: string) => intent.replace(/[?&].*$/, "");
  let ok: boolean | undefined;
  if (a.hash) {
    ok = (await supported([a.hash]))[0];
    if (ok !== false) return { ...(ok === undefined ? {} : { ok }), apps: [], resolved: await resolve(a.hash) };
  }
  const norm = (t: unknown) => String(t ?? "").replace(/\s+/g, " ").trim().toLowerCase();
  const words = (t: string) =>
    t
      .replace(/^#/, "")
      .replace(/\?.*$/, "")
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .split(/[^A-Za-z0-9]+/)
      .map((w) => w.toLowerCase().replace(/s$/, ""))
      .filter((w) => w.length > 1);
  const want = a.title ? norm(a.title) : "";
  const asked = [...new Set(words(a.title ?? a.hash ?? ""))];
  // biome-ignore lint/suspicious/noExplicitAny: the launchpad's objects
  let list: any[] = [];
  try {
    const svc = await c.getServiceAsync("SearchableContent");
    list = await svc.getApps({ includeAppsWithoutVisualizations: true });
  } catch {
    // The catalogs did not answer: a transaction code still opens with Shell-startGUI when the launchpad allows that.
    const address = a.tcode && !a.wdaOnly ? `#Shell-startGUI?sap-ui2-tcode=${encodeURIComponent(a.tcode)}` : undefined;
    if (address && (await supported([address]))[0] === true) return { apps: [], pick: address, resolved: await resolve(address) };
    return ok === undefined ? { apps: [] } : { ok, apps: [] };
  }
  // The parameters a tile passes, as an address writes them; not the launchpad's hints of where the tile is from.
  const hint = /^sap-ui-(?:app-id|tech)-hint$/i;
  // biome-ignore lint/suspicious/noExplicitAny: the launchpad's objects
  const paramsOf = (x: any): [string, string][] => {
    const p = x?.target?.parameters;
    const out: [string, string][] = [];
    if (Array.isArray(p)) for (const e of p) out.push([String(e?.name ?? ""), String(e?.value?.value ?? e?.value ?? "")]);
    else if (p && typeof p === "object")
      for (const [k, v] of Object.entries(p)) {
        // biome-ignore lint/suspicious/noExplicitAny: the launchpad's objects
        const val: any = v;
        out.push([k, String(val?.value?.value ?? val?.value ?? (Array.isArray(val) ? val[0] : val) ?? "")]);
      }
    else {
      const q = /^#[A-Za-z0-9_]+-[A-Za-z0-9_]+\?([^#]*)/.exec(String(x?.targetURL ?? ""))?.[1];
      if (q)
        for (const kv of q.split("&")) {
          const i = kv.indexOf("=");
          try {
            out.push([decodeURIComponent(i < 0 ? kv : kv.slice(0, i)), decodeURIComponent(i < 0 ? "" : kv.slice(i + 1))]);
          } catch {
            /* not one we can write again */
          }
        }
    }
    return out.filter(([k]) => k && !hint.test(k));
  };
  const scored: { app: LaunchpadApp; score: number; every: boolean }[] = [];
  const entries: { app: LaunchpadApp; have: string[]; bare: string; title: string }[] = [];
  const seen = new Set<string>();
  // A title, or a business object ("Customer", "sales order"): the intents of that exact title, or of that semantic object.
  const exact = new Set<string>();
  const byObject = new Map<string, LaunchpadApp>();
  // The tiles that start the transaction asked for (Shell-startGUI with its sap-ui2-tcode).
  const byTcode = new Map<string, LaunchpadApp>();
  const titles = new Map<string, Set<string>>();
  const byIntent = new Map<string, LaunchpadApp>();
  // The semantic objects of the catalogs: a title that is one of them ("Customer") is opened as that object, not as a title.
  const sos = new Set<string>();
  const bo = want.replace(/[\s_]+/g, "");
  // Whether an open by title or object can pick the intent: Shell-startGUI and Shell-startWDA tiles are named, never picked.
  const pickable = (intent: string) => !/^#Shell-/i.test(intent);
  for (const x of list) {
    const so = x?.target?.semanticObject;
    const ac = x?.target?.action;
    const bare = so && ac ? `#${so}-${ac}` : /^#[A-Za-z0-9_]+-[A-Za-z0-9_]+/.exec(String(x?.targetURL ?? ""))?.[0];
    const title = String(x?.title ?? "").trim();
    if (!bare || !title) continue;
    const params = paramsOf(x);
    const intent = params.length ? `${bare}?${params.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&")}` : bare;
    if (seen.has(`${title} ${intent}`)) continue;
    seen.add(`${title} ${intent}`);
    const app: LaunchpadApp = { title, ...(x?.subtitle ? { subtitle: String(x.subtitle) } : {}), intent };
    if (!byIntent.has(intent)) byIntent.set(intent, app);
    sos.add(bare.slice(1, bare.indexOf("-")).toLowerCase());
    const t = titles.get(norm(title)) ?? new Set<string>();
    t.add(intent);
    titles.set(norm(title), t);
    // A Web Dynpro app's tile starts it by sap-ui2-wd-app-id ("/SCMTMS/FRE_ORDER", "scmtms/fre_order/"): a name the agent wrote as a code.
    const wdaId = (v: string) => {
      const t = (v.trim().toUpperCase().split(/[;?\s]/)[0] ?? "").replace(/\/+$/, "");
      return /^[A-Z0-9_]+\/[A-Z0-9_]+$/.test(t) ? `/${t}` : t;
    };
    if (a.tcode && params.some(([k, v]) => (/^sap-ui2-tcode$/i.test(k) && v.replace(/^\s*(?:\*|\/[nNoO*])?\s*/, "").split(/[\s;]/)[0]?.toUpperCase() === a.tcode) || (/^sap-ui2-wd-app-id$/i.test(k) && wdaId(v) === a.tcode))) byTcode.set(intent, app);
    if (want && pickable(intent)) {
      if (norm(title) === want) exact.add(intent);
      if (bo && bare.slice(1, bare.indexOf("-")).toLowerCase() === bo && !byObject.has(intent)) byObject.set(intent, app);
    }
    entries.push({ app, have: [...new Set([...words(title), ...words(bare)])], bare, title });
  }
  // A word asked for matches a word of the app, or the start of one ("Docs" of "Documents"), 3 letters at least.
  // Words of letters only: a code ("VL06") is not the start of another ("VL06O").
  const matches = (w: string, have: string[]) => have.some((x) => x === w || (w.length >= 3 && x.length >= 3 && /^[a-z]+$/.test(w) && /^[a-z]+$/.test(x) && (x.startsWith(w) || w.startsWith(x))));
  // A word few apps have says more than one most have (SAP-174: "#SalesDocument-displayIncompleteDocs" named no app:
  // 3 of its 5 words matched "List of Incomplete Documents", short of 4; "incomplete" is the word that tells).
  const weight = new Map(asked.map((w) => [w, Math.log((entries.length + 1) / (entries.filter((e) => matches(w, e.have)).length + 1)) + 0.1]));
  const all = asked.reduce((n, w) => n + (weight.get(w) ?? 0), 0);
  // The intent's object ("Customer" of "#Customer-displayLineItems") weighs a little more than its other words.
  const object = a.hash ? words(a.hash.replace(/-.*$/, "")) : [];
  for (const { app, have, bare, title } of entries) {
    const got = asked.filter((w) => matches(w, have));
    const share = all > 0 ? got.reduce((n, w) => n + (weight.get(w) ?? 0), 0) / all : 0;
    const bonus = object.length && object.every((w) => matches(w, have)) ? 0.5 : 0;
    // The address asked for itself, with its tile's parameters: first.
    const same = a.hash && base(a.hash).toLowerCase() === bare.toLowerCase() ? 2000 : 0;
    // Then the same title; then every word; then most of them, the words few apps have counting most.
    const score = same || (want && norm(title) === want ? 1000 : got.length === asked.length && got.length > 0 ? 100 + got.length + share + bonus : got.length >= Math.max(2, asked.length - 1) || (got.length > 0 && share >= 0.5) ? 10 * share + bonus : 0);
    // For a transaction code, an app has every word only when it has each one as it is written.
    if (score > 0) scored.push({ app, score, every: score >= 100 && (!a.tcode || same > 0 || asked.every((w) => have.includes(w))) });
  }
  scored.sort((p, q) => q.score - p.score || p.app.title.length - q.app.title.length);
  const objects = [...byObject.keys()];
  // The apps an answer names, best first; the pick may be any of the catalogs' apps of that object, title or transaction.
  const candidates = [...(a.tcode ? byTcode.values() : []), ...(objects.length ? byObject.values() : scored.map((x) => x.app))];
  const checked = [...new Set([...candidates.slice(0, 10).map((x) => x.intent), ...objects, ...exact, ...byTcode.keys()])];
  // Only what the launchpad says it opens is named or picked: the catalog check and the suggestion agree.
  const can = await supported(checked);
  const startable = new Set(checked.filter((_, i) => can[i] !== false));
  const unstartable = checked.filter((i) => !startable.has(i)).map((i) => byIntent.get(i) as LaunchpadApp);
  const one = (l: string[]) => (l.length === 1 ? l[0] : undefined);
  const live = (l: string[]) => l.filter((i) => startable.has(i));
  // The address asked for, bare: its one app with the tile's parameters. Else one app of that title; else of that
  // business object, the one that manages it, else the one that displays it. Else the transaction's one tile.
  const sameApp = a.hash && !/[?&]/.test(a.hash) ? one(live(checked.filter((i) => base(i).toLowerCase() === a.hash?.toLowerCase()))) : undefined;
  const liveObjects = live(objects);
  let pick = sameApp ?? one(liveObjects) ?? one(liveObjects.filter((i) => /-manage(?:[?&]|$)/.test(i))) ?? one(liveObjects.filter((i) => /-display(?:[?&]|$)/.test(i))) ?? one(live([...exact])) ?? one(live([...byTcode.keys()]));
  // An answer names each address once, under the first of its titles (a tile's second title: "Manage Free Goods
  // (Sales)" and "Manage Free Goods - Sales" open the same). Only the list: what is picked above is judged on every
  // entry, as before. Tiles that pass other parameters are other addresses, and stay.
  const distinct = candidates.filter((x, i) => candidates.findIndex((y) => y.intent === x.intent) === i);
  const apps = distinct
    .filter((x) => startable.has(x.intent))
    .slice(0, 5)
    // A long intent is named by its title when an open by that title picks it: the title names it alone, is no
    // semantic object, and the app is no Shell- tile.
    .map((x) => (x.intent.length > 100 && pickable(x.intent) && titles.get(norm(x.title))?.size === 1 && !sos.has(norm(x.title).replace(/[\s_]+/g, "")) ? { ...x, open: x.title } : x));
  // The apps with those words that the answer does not name. What the launchpad says it cannot open is not counted;
  // what it was not asked about (past the first 10) is.
  const more = distinct.filter((x) => startable.has(x.intent) || !checked.includes(x.intent)).length - apps.length;
  // A transaction code no tile starts: Shell-startGUI with it, which the launchpad allows for any code (it does not
  // check the transaction exists). Picked only when nothing of the catalogs matches the word ("MRP" can be words of
  // titles); else offered beside the apps. `gui` false: the launchpad cannot start it so.
  let gui: boolean | undefined;
  // `wdaOnly`: the code is a Web Dynpro application's name that cannot be a transaction's; its tiles only.
  if (!pick && a.tcode && !a.wdaOnly && !exact.size && !objects.length) {
    const address = `#Shell-startGUI?sap-ui2-tcode=${encodeURIComponent(a.tcode)}`;
    gui = (await supported([address]))[0] === true;
    if (gui && !scored.some((x) => x.every)) pick = address;
    else if (gui) apps.push({ title: `transaction ${a.tcode} in Web GUI`, intent: address });
  }
  return { ...(ok === undefined ? {} : { ok }), apps, ...(more > 0 ? { more } : {}), ...(pick ? { pick, resolved: await resolve(pick) } : {}), ...(unstartable.length ? { unstartable: unstartable.slice(0, 3) } : {}), ...(gui === false ? { gui } : {}), searched: true };
}
