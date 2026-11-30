/**
 * `doctor`: what the server can reach on this machine, as a short report a
 * person can act on. One block per area (Chrome serves Web GUI and Fiori, so
 * its checks appear once), a mark per check, and the one thing to do when a
 * check fails. Then the route: how far it is from a first verified read of
 * the SAP screen (src/cli/route.ts), its one next action, and the write mode
 * of this shell. The last line starts with "Ready." once a route has read a
 * screen, else "Not ready yet:" (agents and the docs wait for it).
 */
import type { DoctorCheck, Surface } from "../core/types.js";
import { probeRoute, type RouteState, routeLine, routesOf, surfacesOf, writeMode } from "./route.js";

const AREAS: Record<string, string> = {
  webgui: "Chrome: Web GUI and Fiori",
  fiori: "Chrome: Web GUI and Fiori",
  sapgui: "SAP GUI for Windows",
  "sapgui (diag)": "SAP GUI for Windows: network reader (DIAG)",
};

/** Wraps text to the terminal width, indenting every line. */
function wrap(text: string, indent: string, width: number): string {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (const w of words) {
    if (line && indent.length + line.length + 1 + w.length > width) {
      lines.push(line);
      line = w;
    } else line = line ? `${line} ${w}` : w;
  }
  if (line) lines.push(line);
  return lines.map((l) => indent + l).join("\n");
}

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
}

/** The last line once a route has read a screen: the agent may not have the server yet. */
const READY = "Ready. Ask your agent to look at your SAP screen (no SAP tools in it? npx -y sap-ui-automation setup, then restart it).";

export async function doctorReport(
  surfaces: Surface[],
  version: string,
  platform: NodeJS.Platform = process.platform,
  width = Math.min(process.stdout.columns || 88, 100),
  options: DoctorOptions = {},
): Promise<DoctorReport> {
  const env = options.env ?? process.env;
  const areas = new Map<string, DoctorCheck[]>();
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
  const out: string[] = [`sap-ui-automation ${version}`, ""];
  // SAP GUI read both ways (SAP_GUI_METHOD unset): the two are alternatives, one that works is enough.
  const gui = AREAS.sapgui ?? "";
  const diag = AREAS["sapgui (diag)"] ?? "";
  const either = areas.has(gui) && areas.has(diag);
  const areaOk = (a: string) => (areas.get(a) ?? []).every((c) => c.ok);
  const guiOk = areaOk(gui) || areaOk(diag);
  let ok = true;
  for (const [area, checks] of areas) {
    out.push(area);
    if (either && (area === gui || area === diag)) {
      ok &&= guiOk;
      if (area === diag) out.push(`  ${wrap("Either way of reading SAP GUI is enough; the agent uses the one that sees your session.", "    ", width).slice(4)}`);
    }
    for (const c of checks) {
      if (!(either && (area === gui || area === diag))) ok &&= c.ok;
      out.push(`  ${wrap(`${c.ok ? "✓" : "✗"} ${c.check}: ${c.detail}`, "    ", width).slice(4)}`);
      if (!c.ok && c.fix) out.push(wrap(`→ ${c.fix}`, "    ", width));
    }
    out.push("");
  }
  if (platform !== "win32" && !areas.has(AREAS.sapgui ?? "")) out.push("SAP GUI for Windows", "  – not checked: it runs only on Windows. On this machine, use Web GUI or Fiori in Chrome.", "");

  // The route: one real read of the SAP screen, through the surfaces just checked.
  const routes: RouteState[] = [];
  for (const route of routesOf(surfaces, env)) {
    const mine = surfacesOf(route, surfaces);
    const checks = mine.flatMap((s) => ran.get(s)?.checks ?? []);
    const spentMs = mine.reduce((n, s) => n + (ran.get(s)?.ms ?? 0), 0);
    routes.push(await probeRoute(route, surfaces, { env, checks, spentMs, ...(options.windowStatus ? { windowStatus: options.windowStatus } : {}) }));
  }
  if (routes.length) out.push(routes.length > 1 ? "Routes" : "Route");
  for (const r of routes) {
    out.push(`  ${wrap(routeLine(r), "    ", width).slice(4)}`);
    // At 4/4 the step is the Ready line's.
    if (r.stage < 4) out.push(wrap(`→ ${r.next}`, "    ", width));
  }
  // This process's environment: an agent's MCP entry (or its client) sets its own.
  const writes = wrap(`Writes in this shell: ${writeMode(env)}. An agent's MCP entry sets its own SAP_WRITE.`, "    ", width).slice(4);
  out.push(routes.length ? `  ${writes}` : writes, "");
  const waiting = routes.filter((r) => r.stage < 4).length;
  if (routes.some((r) => r.stage === 4)) out.push(READY);
  else if (waiting) out.push(`Not ready yet: do ${waiting > 1 ? "one of the → steps" : "the → step"} above, then run doctor again.`);
  else out.push(ok ? READY : "Not ready yet: fix the ✗ above, then run doctor again.");
  return { text: out.join("\n"), ok, routes };
}
