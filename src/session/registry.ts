/**
 * Sessions across surfaces: discovery, the active session, and one open
 * driver per session, checked each time it is used.
 */
import { originOf, systemAllowed, systemRefusal, type Policy, unnamedLaunchpad } from "../guard/guard.js";
import { masker } from "../mask/mask.js";
import { type Driver, messageOf, NotOpenYet, type SessionInfo, type Surface, type SurfaceName } from "../core/types.js";

const SURFACE_NAMES: readonly string[] = ["sapgui", "webgui", "webdynpro", "fiori"] satisfies SurfaceName[];

const NO_SESSION = new Set(["", "active", "current", "default", "*"]);
/**
 * A "session" that names no session: blank, "active", "current", "default", or "*" (the mark sap_sessions puts on the
 * active one). The field says "default: the active session", and agents wrote that (M5, 2026-12-22: 11 calls failed
 * with 'No open SAP session matches "active"'). It is the session a call that leaves the field out uses.
 */
export const namesNoSession = (ref: string): boolean => NO_SESSION.has(ref.trim().toLowerCase());

/** A Web GUI tab and a Fiori tab can carry the same id (the Chrome target): the surface is part of the key. */
/** A surface and the way it is read ("sapgui (diag)"): SAP GUI can be read two ways at once, and each fails on its own. */
const readerOf = (s: { surface?: string; name?: string; method?: string | undefined }) => {
  const name = s.surface ?? s.name ?? "";
  return s.method ? `${name} (${s.method})` : name;
};
const keyOf = (s: Pick<SessionInfo, "surface" | "id" | "method">) => `${readerOf(s)}|${s.id}`;


export interface Discovery {
  sessions: SessionInfo[];
  hidden: number;
  /** Of the hidden sessions, those that name no system (a cloud launchpad), by origin: an origin entry can allow them. */
  hiddenOrigins?: Record<string, number>;
  /** Of the hidden sessions, the other browser tabs that name no system (Web GUI, Web Dynpro: e.g. two logons of one host). */
  hiddenUnnamed?: number;
  /** Of the hidden sessions, the browser tabs on SAP's logon page. */
  hiddenLogon?: number;
  /** Of the hidden sessions, the browser tabs of a listed system that show no client (an address without sap-client). */
  hiddenNoClient?: number;
  /** One line per failure; surfaces that failed the same way share a line ("webgui, fiori: ..."). */
  errors: string[];
  /** Did every surface fail? */
  allFailed: boolean;
  /** With no session found: what a surface says the user has to do (the SAP window is open, log on there). */
  hint?: string;
}

/**
 * What sap_sessions says of the sessions SAP_ALLOW_SYSTEMS hides: those that name no system by their origin, with the
 * entry that would allow them; the others in one line.
 */
export function hiddenLines(d: Pick<Discovery, "hidden" | "hiddenOrigins" | "hiddenUnnamed" | "hiddenLogon" | "hiddenNoClient">): string[] {
  const lines: string[] = [];
  let rest = d.hidden;
  for (const [origin, n] of Object.entries(d.hiddenOrigins ?? {})) {
    rest -= n;
    lines.push(`${n} launchpad session(s) at ${origin} hidden: SAP names no system there. To allow them, the user adds origin:${origin} to SAP_ALLOW_SYSTEMS.`);
  }
  const logon = Math.min(rest, d.hiddenLogon ?? 0);
  rest -= logon;
  if (logon > 0) lines.push(`${logon} browser tab(s) on SAP's logon page hidden: SAP names their system once the user has logged on.`);
  const unknown = Math.min(rest, d.hiddenUnnamed ?? 0);
  rest -= unknown;
  if (unknown > 0)
    lines.push(`${unknown} browser tab(s) hidden: SAP shows no system for them, so SAP_ALLOW_SYSTEMS cannot allow them. With logons to two clients of one host, open each tab from an address with its sap-client.`);
  const noClient = Math.min(rest, d.hiddenNoClient ?? 0);
  rest -= noClient;
  if (noClient > 0)
    lines.push(`${noClient} browser tab(s) hidden: their address names no client (sap-client), so SAP_ALLOW_SYSTEMS cannot tell which client they run in. Open each from an address with its sap-client.`);
  if (rest > 0) lines.unshift(`${rest} session(s) of systems outside SAP_ALLOW_SYSTEMS are hidden.`);
  return lines;
}

/** A loose session reference ("ABA", "VA03") that fits several sessions. */
export class AmbiguousRef extends Error {
  constructor(ref: string, readonly candidates: string[]) {
    super(`"${ref}" fits ${candidates.length} sessions: ${candidates.join("; ")}. Name one by its number or id.`);
  }
}

export interface Attached {
  driver: Driver;
  info: SessionInfo;
}

/** What an agent of the CLI daemon has of its own (SAP_CLI_AGENT, cli/daemon.ts): its active session, its list's ids in order. */
interface Own {
  active?: string;
  listed?: string[];
}

/** @experimental */
export class Registry {
  private drivers = new Map<string, Driver>();
  /**
   * Discoveries run at once (two tool calls): each reads the tabs when it starts. One that started before the last
   * one applied is older news: it keeps the session list as it is. `opened`: the discoveries started when each driver
   * opened; a discovery closes only drivers opened before it started.
   */
  private started = 0;
  private applied = 0;
  private opened = new Map<string, number>();
  private lastDiscovery: Discovery | undefined;
  private last: SessionInfo[] = [];
  private lastErrors: string[] = [];
  private lastHint: string | undefined;
  /** The surface of every session id seen since the server started: a session that closed is still known by it. */
  /** Session id (lower case) to its reader, as readerOf names it. */
  private surfaces_ = new Map<string, string>();
  /** The active session of the calls that name no agent: the MCP server's, and the CLI's without SAP_CLI_AGENT. */
  active: string | undefined;
  /** Each CLI agent's own (SAP_CLI_AGENT): passed in by name, never read from the call's context. */
  private own = new Map<string, Own>();

  /**
   * The active session of `agent`, or the shared one. An agent without one takes the shared one as its own the first
   * time it needs one: from then on, only its own use and new sessions move it.
   */
  activeOf(agent?: string): string | undefined {
    if (agent === undefined) return this.active;
    const o = this.ownOf(agent);
    if (o.active === undefined && this.active !== undefined) o.active = this.active;
    return o.active;
  }

  /** Makes `id` the active session of `agent`, or the shared one. */
  use(id: string, agent?: string): void {
    if (agent === undefined) this.active = id;
    else this.ownOf(agent).active = id;
  }

  /** The sessions an agent's list showed, in order: its list numbers name them until its next list. */
  listed(sessions: SessionInfo[], agent?: string): void {
    if (agent !== undefined) this.ownOf(agent).listed = sessions.map((s) => s.id);
  }

  private ownOf(agent: string): Own {
    let o = this.own.get(agent);
    if (!o) this.own.set(agent, (o = {}));
    return o;
  }

  constructor(
    readonly surfaces: Surface[],
    private policy: Policy,
    /** Called once with each driver this registry opens, before any use: the ledger wraps its `act` (src/act/ledger.ts). */
    private readonly onOpen?: (d: Driver) => void,
  ) {}

  /** Every session the surfaces find now; sessions of systems outside SAP_ALLOW_SYSTEMS are left out. */
  async discover(): Promise<Discovery> {
    const seq = ++this.started;
    const failed = new Map<string, string[]>();
    /** Surfaces that would have to open their browser window first. */
    const closed: Surface[] = [];
    const ask = (surfaces: Surface[], quiet: boolean) =>
      Promise.all(
        surfaces.map((s) =>
          s.discover({ quiet }).catch((e: unknown) => {
            if (quiet && e instanceof NotOpenYet) closed.push(s);
            else {
              const message = messageOf(e);
              failed.set(message, [...(failed.get(message) ?? []), readerOf(s)]);
            }
            return [] as SessionInfo[];
          }),
        ),
      );
    let found = (await ask(this.surfaces, true)).flat();
    // Nothing is open anywhere: now the SAP window is opened, for the user to log on in.
    if (!found.length && closed.length) found = (await ask(closed, false)).flat();
    const errors = [...failed].map(([message, names]) => `${names.join(", ")}: ${message}`);
    const failures = [...failed.values()].reduce((n, names) => n + names.length, 0);
    const sessions = found.filter((s) => systemAllowed(this.policy, s));
    for (const s of sessions) this.surfaces_.set(s.id.toLowerCase(), readerOf(s));
    const allFailed = this.surfaces.length > 0 && failures === this.surfaces.length;
    // The newer list stands: a list number the agent reads must name the session `resolve` finds by it.
    if (seq < this.applied && this.lastDiscovery) return this.lastDiscovery;
    this.applied = seq;
    this.last = sessions;
    this.lastErrors = errors;
    this.lastHint = sessions.length || found.length ? undefined : this.surfaces.map((s) => s.whenEmpty?.()).find(Boolean);
    // Stored before the closes below are awaited: an older discovery that ends meanwhile answers this list.
    const hiddenOrigins: Record<string, number> = {};
    let hiddenUnnamed = 0;
    let hiddenLogon = 0;
    let hiddenNoClient = 0;
    const listed = new Set(this.policy.allowSystems.map((a) => (a.split("/")[0] ?? "").toUpperCase()));
    for (const s of found) {
      if (sessions.includes(s)) continue;
      const o = unnamedLaunchpad(s) ? originOf(s) : undefined;
      if (o) hiddenOrigins[o] = (hiddenOrigins[o] ?? 0) + 1;
      else if (!s.system?.trim() && (s.surface === "webgui" || s.surface === "webdynpro")) {
        if (s.logon) hiddenLogon++;
        else hiddenUnnamed++;
      } else if ((s.surface === "webgui" || s.surface === "webdynpro") && !s.client?.trim() && listed.has(s.system?.trim().toUpperCase() ?? "")) hiddenNoClient++;
    }
    const discovery: Discovery = { sessions, hidden: found.length - sessions.length, ...(Object.keys(hiddenOrigins).length ? { hiddenOrigins } : {}), ...(hiddenUnnamed ? { hiddenUnnamed } : {}), ...(hiddenLogon ? { hiddenLogon } : {}), ...(hiddenNoClient ? { hiddenNoClient } : {}), errors, allFailed, ...(this.lastHint ? { hint: this.lastHint } : {}) };
    this.lastDiscovery = discovery;
    // A surface that failed this time says nothing about its sessions: they may still be open.
    const unread = new Set<string>([...failed.values()].flat());
    // Drop drivers of sessions that are gone, or that another surface owns now.
    for (const [key, d] of this.drivers)
      if ((this.opened.get(key) ?? 0) < seq && !unread.has(key.split("|", 1)[0] ?? "") && !sessions.some((s) => keyOf(s) === key)) {
        this.drivers.delete(key);
        this.opened.delete(key);
        await d.close().catch(() => {});
      }
    // The active session moves only when it is gone, never because its surface failed once: the next action
    // without a session named would run in another session, maybe on another system.
    const gone = (id: string) => !unread.has(this.surfaces_.get(id.toLowerCase()) ?? "") && !sessions.some((s) => s.id === id);
    const activeUnread = !!this.active && unread.has(this.surfaces_.get(this.active.toLowerCase()) ?? "");
    if (!activeUnread && (!this.active || !sessions.some((s) => s.id === this.active))) this.active = sessions[0]?.id;
    // An agent's session that is gone goes too: the agent is back on the shared one.
    for (const o of this.own.values()) if (o.active && gone(o.active)) delete o.active;
    return discovery;
  }

  /**
   * Find a session by a list number from sap_sessions, its id, where it lives,
   * a surface name ("fiori": the active session if it is one, else the first),
   * or a loose reference ("ABA", "VA03", part of a title). `agent`: a CLI agent's active session and list numbers.
   */
  resolve(ref: string, agent?: string): SessionInfo | undefined {
    if (namesNoSession(ref)) return this.last.find((s) => s.id === this.activeOf(agent));
    const r = ref.trim().toLowerCase();
    const n = /^\d+$/.test(r) ? Number(r) : undefined;
    // An agent's numbers are those of the list it was shown, whatever another agent listed since.
    const listed = agent === undefined ? undefined : this.own.get(agent)?.listed;
    if (n !== undefined && listed) return this.last.find((s) => s.id === listed[n - 1]);
    if (n !== undefined && this.last[n - 1]) return this.last[n - 1];
    const exact = this.last.find((s) => s.id.toLowerCase() === r);
    if (exact) return exact;
    if (n !== undefined || this.surfaces_.has(r) || /^(?:chrome|sapgui|webgui|webdynpro|fiori):/.test(r)) return undefined;
    if (SURFACE_NAMES.includes(r)) {
      const of = this.last.filter((s) => s.surface === r);
      return of.find((s) => s.id === this.activeOf(agent)) ?? of[0];
    }
    const location = this.last.find((s) => s.where.toLowerCase() === r);
    if (location) return location;
    const hits = this.last.filter((s) => [s.system, s.transaction, s.title, s.where].some((x) => x?.toLowerCase().includes(r)));
    if (hits.length <= 1) return hits[0];
    // Several fit: the active one if it is among them, else the agent names one; never the first by chance.
    const active = hits.find((s) => s.id === this.activeOf(agent));
    if (active) return active;
    const number = (s: SessionInfo) => (listed ? listed.indexOf(s.id) : this.last.indexOf(s)) + 1;
    throw new AmbiguousRef(ref, hits.map((s) => `${number(s) ? `${number(s)}. ` : ""}${s.id} (${[s.system && (s.client ? `${s.system}/${s.client}` : s.system), s.transaction, s.title].filter(Boolean).join(", ")})`));
  }

  private find(ref: string | undefined, agent?: string): SessionInfo | undefined {
    return ref !== undefined && !namesNoSession(ref) ? this.resolve(ref, agent) : this.last.find((s) => s.id === this.activeOf(agent));
  }

  /** Resolve once before queuing so an alias or list number cannot move while the call waits. `agent`: as in `resolve`. */
  async target(ref?: string, agent?: string): Promise<SessionInfo> {
    if (!this.find(ref, agent)) await this.discover();
    const info = this.find(ref, agent);
    if (!info) throw this.notFound(ref !== undefined && namesNoSession(ref) ? undefined : ref, agent);
    return info;
  }

  private async drop(info: SessionInfo): Promise<void> {
    const key = keyOf(info);
    const d = this.drivers.get(key);
    this.drivers.delete(key);
    this.opened.delete(key);
    await d?.close().catch(() => {});
  }

  private notFound(ref: string | undefined, agent?: string): Error {
    const why = this.lastErrors.length ? ` Discovery failed: ${this.lastErrors.join(" | ")}` : "";
    if (ref !== undefined) return new Error(`No open SAP session matches "${ref}". Call sap_sessions to list them.${why}`);
    const active = this.activeOf(agent);
    if (active && this.last.length) return new Error(`The active session ${active} could not be read now; no other session is used in its place. Try again, or name a session (sap_sessions lists them).${why}`);
    if (why) return new Error(`No open SAP session found.${why}`);
    if (this.lastHint) return new Error(`No open SAP session found. ${this.lastHint}`);
    return new Error("No open SAP session found. Open SAP GUI, or a Web GUI or Fiori tab in Chrome (see sap_sessions for how the server finds them).");
  }

  /** A driver that is still on its session, with the session's facts as they are now; or why there is none. */
  private async attach(info: SessionInfo): Promise<Attached | { stale: Error | undefined }> {
    const key = keyOf(info);
    let d = this.drivers.get(key);
    if (d?.valid && !(await d.valid().catch(() => false))) {
      await this.drop(info);
      return { stale: undefined };
    }
    try {
      if (!d) {
        // SAP GUI can be read two ways at once: the session's method picks which.
        const named = this.surfaces.filter((s) => s.name === info.surface);
        const surface = named.find((s) => s.method === info.method) ?? (named.length === 1 ? named[0] : undefined);
        if (!surface) throw new Error(`No surface ${info.surface}`);
        d = await surface.open(info);
        // A Fiori driver checks the list again before it acts in an app's frame (surfaces/fiori/page-access.ts checkedFrame).
        if (this.policy.allowSystems.length && "systemCheck" in d) (d as { systemCheck?: (i: SessionInfo) => string | undefined }).systemCheck = (i) => systemRefusal(this.policy, i);
        // SAP_WRITE_SYSTEMS judges the systems of the apps in a launchpad's frames too (surfaces/fiori/page-access.ts readsInner).
        if (this.policy.writeSystems?.length && "readsInner" in d) (d as { readsInner: boolean }).readsInner = true;
        // SAP_MASK_FIELDS: each view this driver reads teaches the masker (what `look` returns is unchanged). Before the
        // ledger, which writes an action's entry when the next view is read: the masker knows that view's values by then.
        masker().watch(d);
        this.onOpen?.(d);
        this.drivers.set(key, d);
        this.opened.set(key, this.started);
      }
      return { driver: d, info: await d.refresh() };
    } catch (e) {
      await this.drop(info);
      return { stale: e as Error };
    }
  }

  /**
   * The driver for a session reference, or for the active session, and the
   * session's fresh facts. Discovers when needed. A cached driver whose tab
   * closed, whose browser connection dropped, or whose tab moved to another
   * surface is dropped; the session is then found and opened again, once.
   * Refuses a session whose system is outside SAP_ALLOW_SYSTEMS: every tool
   * that touches a session comes through here.
   */
  async session(ref?: string): Promise<Attached> {
    const info = await this.target(ref);
    let hit = await this.attach(info);
    if ("stale" in hit) {
      // What we knew is stale: look again, and follow the session to the surface that owns it now.
      const { id } = info;
      const first = hit.stale;
      await this.discover();
      const current = this.last.find((s) => s.id === id);
      if (!current) throw this.notFound(ref ?? id);
      hit = await this.attach(current);
      if ("stale" in hit) throw hit.stale ?? first ?? this.notFound(ref ?? id);
    }
    const outside = systemRefusal(this.policy, hit.info);
    if (outside) throw new Error(outside);
    return hit;
  }

  /** As `session`, the driver only. */
  async driver(ref?: string): Promise<Driver> {
    return (await this.session(ref)).driver;
  }

  async closeAll(): Promise<void> {
    for (const d of this.drivers.values()) await d.close().catch(() => {});
    this.drivers.clear();
  }
}
