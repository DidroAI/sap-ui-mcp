/**
 * `doctor`: what the server can reach on this machine, as a short report a person or an agent can
 * act on. One block per area (Chrome serves Web GUI, Fiori and Web Dynpro, so its checks appear once), one line
 * per check (✓ passed, ✗ failed, – not checked), and under a failed one its fix after a →. Then the
 * routes (src/cli/route.ts): how far each is from a first verified read of the SAP screen, with its
 * one next action after a → (the fix of the check that holds it is said there, not twice), and the
 * write mode of this shell. Nothing is wrapped: one line per item, paths under the home folder as ~.
 * The last line starts with "Ready." once a route has read a screen, else "Not ready yet:" (agents
 * and the docs wait for it).
 */
import { homedir } from "node:os";
import type { DoctorCheck, Surface } from "../core/types.js";
import { AGENTS, type Ctx, sharedSkills } from "./agents.js";
import { orderRoutes, probeRoute, type RouteState, routeBlock, routesOf, surfacesOf, writeMode, writesBlock } from "./route.js";
import type { SkillDrift } from "./skills.js";
import { diagNotStarted } from "../surfaces/diag/remote-session.js";

const AREAS: Record<string, string> = {
  webgui: "Browser: Web GUI, Fiori, Web Dynpro",
  webdynpro: "Browser: Web GUI, Fiori, Web Dynpro",
  fiori: "Browser: Web GUI, Fiori, Web Dynpro",
  sapgui: "SAP GUI for Windows",
  "sapgui (diag)": "SAP GUI for Windows: network reader (DIAG)",
};

export interface DoctorReport {
  text: string;
  ok: boolean;
  /** Each route's stage and next action. */
  routes: RouteState[];
}

export interface DoctorOptions {
  /** The environment the routes and the write mode are read from. Default: process.env. */
  env?: Record<string, string | undefined>;
  /** Passed to each route's probe (tests). */
  windowStatus?: Parameters<typeof probeRoute>[2]["windowStatus"];
  /** Shown as ~ in paths. Default: the user's home folder. */
  home?: string;
  /** The Node.js version the check judges (tests). Default: this process's; none under Bun. */
  node?: string | undefined;
  /** Installed skills that are not this version's (skillDrift over setupSkillDirs): a note with its step, never a failure. */
  skills?: SkillDrift[] | undefined;
}

/**
 * The skill folders `setup --yes` writes now: those of the agents found on this machine, and the shared one first
 * when there is any. An agent no longer installed reads no skills, and setup would not update its folder.
 */
export function setupSkillDirs(env: Record<string, string | undefined>, platform: NodeJS.Platform, home: string, has: (cmd: string) => boolean, cwd: string = home): string[] {
  const ctx: Ctx = { home, env, platform, cwd, has };
  const dirs = AGENTS.flatMap((a) => (a.skills && a.detect(ctx) ? [a.skills(ctx)] : []));
  return dirs.length ? [...new Set([sharedSkills(ctx), ...dirs])] : [];
}

const SETUP = "npx -y sap-ui-automation setup";

/** The Skills block: one line per folder, its step under it. Empty when every copy is this version's. */
function skillsBlock(drift: SkillDrift[], short: (text: string) => string): string[] {
  if (!drift.length) return [];
  const out = ["Skills"];
  for (const d of drift) {
    const what = `${short(d.dir)}: ${d.names.join(", ")} ${d.names.length > 1 ? "differ" : "differs"} from this version's`;
    const it = d.names.length > 1 ? "them" : "it";
    if (d.ours) out.push(`  • ${what}`, `    → Run ${SETUP} to update ${it}, then restart your agent.`);
    else out.push(`  • ${what}; setup did not install ${it} and leaves ${it}`, `    → Remove ${it} from that folder, then run ${SETUP}.`);
  }
  return [...out, ""];
}

/** The oldest Node.js the package runs on (package.json engines), and the one that loads TypeScript without a flag. */
const NODE_MIN = [22, 0];
const NODE_TS = [22, 18];

/** The Node.js check: ✗ under 22 (npm only warns, EBADENGINE), and a note under 22.18 for TypeScript tests and workflows. */
export function nodeCheck(version: string): DoctorCheck {
  const [major = 0, minor = 0] = version.replace(/^v/, "").split(".").map(Number);
  const below = (v: number[]) => major < (v[0] ?? 0) || (major === v[0] && minor < (v[1] ?? 0));
  if (below(NODE_MIN))
    return { ok: false, check: "Node.js", detail: `${version} is too old: this package needs Node.js 22 or later`, fix: "Install Node.js 22 LTS or later (https://nodejs.org), open a new terminal, then run doctor again." };
  if (below(NODE_TS)) return { ok: true, check: "Node.js", detail: `${version} (TypeScript tests and workflows, *.sap.ts and sap_workflow_run, want 22.18 or later)` };
  return { ok: true, check: "Node.js", detail: version };
}

/**
 * The last line once a route has read a screen: the agent may not have the server yet. The user is
 * logged on by then; how to log on in a headless SAP window is the route's → step before it.
 */
const READY = `Ready. Ask your agent to look at your SAP screen. (Agent does not list the sap-ui-automation tools? Run ${SETUP}, then restart the agent.)`;

/** doctorReport, then stops what the checks started (the surfaces' hosts, the Chrome connection), even when it throws. */
export async function doctorAndClose(surfaces: Surface[], version: string, disconnect: () => Promise<void>, platform: NodeJS.Platform = process.platform, options: DoctorOptions = {}): Promise<DoctorReport> {
  try {
    return await doctorReport(surfaces, version, platform, options);
  } finally {
    for (const s of surfaces) await s.close?.().catch(() => {});
    await disconnect().catch(() => {});
  }
}

export async function doctorReport(surfaces: Surface[], version: string, platform: NodeJS.Platform = process.platform, options: DoctorOptions = {}): Promise<DoctorReport> {
  const env = options.env ?? process.env;
  const home = options.home ?? homedir();
  // Either separator: on Windows, a path may come with / (from a setting or another tool) as well as \.
  const short = (text: string) => (home.length > 1 ? ["/", "\\"].reduce((t, s) => t.split(home + s).join(`~${s}`), text) : text);
  const areas = new Map<string, DoctorCheck[]>();
  const node = "node" in options ? options.node : process.versions.bun ? undefined : process.versions.node;
  if (node) areas.set("Node.js", [nodeCheck(node)]);
  const seen = new Set<string>();
  /** Each surface's checks and the time they took (they reach Chrome or SAP GUI first). */
  const ran = new Map<Surface, { checks: DoctorCheck[]; ms: number }>();
  for (const s of surfaces) {
    const key = s.method ? `${s.name} (${s.method})` : s.name;
    const area = AREAS[key] ?? key;
    const list = areas.get(area) ?? [];
    areas.set(area, list);
    let checks: DoctorCheck[];
    const t0 = Date.now();
    try {
      checks = await s.doctor();
    } catch (e) {
      checks = [{ ok: false, check: s.name, detail: (e as Error).message }];
    }
    ran.set(s, { checks, ms: Date.now() - t0 });
    for (const c of checks) {
      const key = `${area}|${c.check}|${c.detail}`;
      if (seen.has(key)) continue;
      seen.add(key);
      list.push(c);
    }
  }

  // The routes: one real read of the SAP screen each, through the surfaces just checked.
  const probed: RouteState[] = [];
  for (const route of routesOf(surfaces, env)) {
    const mine = surfacesOf(route, surfaces);
    const checks = mine.flatMap((s) => ran.get(s)?.checks ?? []);
    const spentMs = mine.reduce((n, s) => n + (ran.get(s)?.ms ?? 0), 0);
    probed.push(await probeRoute(route, surfaces, { env, checks, spentMs, ...(options.windowStatus ? { windowStatus: options.windowStatus } : {}) }));
  }
  const routes = orderRoutes(probed, env);
  // A check that holds a route back: its fix is that route's → step, said there only.
  const held = new Set(routes.filter((r) => r.stage < 4 && r.check).map((r) => r.check));

  const out: string[] = [`sap-ui-automation ${version}`, ""];
  // SAP GUI read both ways (surfaces made in code; SAP_GUI_METHOD picks one): alternatives, one that works is enough.
  const gui = AREAS.sapgui ?? "";
  const diag = AREAS["sapgui (diag)"] ?? "";
  const either = areas.has(gui) && areas.has(diag);
  const areaOk = (a: string) => (areas.get(a) ?? []).every((c) => c.ok);
  const guiOk = areaOk(gui) || areaOk(diag);
  let ok = true;
  const shown = new Set<string>();
  for (const [area, checks] of areas) {
    out.push(either && area === diag ? `${area}, or scripting above: one is enough` : area);
    if (either && (area === gui || area === diag)) ok &&= guiOk;
    for (const c of checks) {
      if (!(either && (area === gui || area === diag))) ok &&= c.ok;
      shown.add(c.check);
      // – : a check that could not run (another one says why); it still counts as not passed.
      out.push(`  ${c.ok ? "✓" : c.detail.startsWith("not checked") ? "–" : "✗"} ${c.check}: ${short(c.detail)}`);
      if (!c.ok && c.fix && !held.has(c.check)) out.push(`    → ${short(c.fix)}`);
    }
    out.push("");
  }
  if (platform !== "win32" && !areas.has(gui)) out.push(gui, "  – not checked: it runs only on Windows (Web GUI and Fiori work here)", "");
  // The network reader is opt-in (surfaces.ts, SAP-168): said, so that nobody looks for it.
  const skipped = platform === "win32" && areas.has(gui) && !areas.has(diag) ? diagNotStarted(env) : undefined;
  if (skipped) out.push(diag, `  – not started: ${skipped}`, "");

  // Before the routes: the last line's "the → step above" is the route's, and a skills update never makes doctor Ready.
  out.push(...skillsBlock(options.skills ?? [], short));
  if (routes.length) out.push(...routeBlock(routes.map((r) => ({ ...r, next: short(r.next), ...(r.found ? { found: short(r.found) } : {}) })), { steps: true, shown }), "");
  // This process's environment: an agent's MCP entry (or its client) sets its own.
  const mode = writeMode(env.SAP_WRITE, env);
  out.push(...writesBlock([{ label: "this shell", mode: { ...mode, text: `${mode.text}. Each agent's MCP entry sets its own.` } }]), "");
  const waiting = routes.filter((r) => r.stage < 4).length;
  if (routes.some((r) => r.stage === 4)) out.push(READY);
  else if (waiting) out.push(`Not ready yet: do ${waiting > 1 ? "one of the → steps" : "the → step"} above, then run doctor again.`);
  else out.push(ok ? READY : "Not ready yet: fix the ✗ above, then run doctor again.");
  // Ready: a route read the screen, so the alternatives that did not (SAP GUI on a Web GUI machine) do not fail
  // doctor. A Node.js that is too old still does.
  const nodeOk = (areas.get("Node.js") ?? []).every((c) => c.ok);
  return { text: out.join("\n"), ok: nodeOk && (ok || routes.some((r) => r.stage === 4)), routes };
}
