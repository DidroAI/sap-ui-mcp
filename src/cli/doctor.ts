/**
 * `doctor`: what the server can reach on this machine, as a short report a
 * person can act on. One block per area (Chrome serves Web GUI and Fiori, so
 * its checks appear once), a mark per check, and the one thing to do when a
 * check fails.
 */
import type { DoctorCheck, Surface } from "../core/types.js";
import { diagNotStarted, type SessionProbe } from "../sapgui-diag/remote-session.js";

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
}

export async function doctorReport(surfaces: Surface[], version: string, platform: NodeJS.Platform = process.platform, width = Math.min(process.stdout.columns || 88, 100), o: { env?: Record<string, string | undefined>; session?: SessionProbe } = {}): Promise<DoctorReport> {
  const areas = new Map<string, DoctorCheck[]>();
  const seen = new Set<string>();
  for (const s of surfaces) {
    const key = s.method ? `${s.name} (${s.method})` : s.name;
    const area = AREAS[key] ?? key;
    const list = areas.get(area) ?? [];
    areas.set(area, list);
    let checks: DoctorCheck[];
    try {
      checks = await s.doctor();
    } catch (e) {
      checks = [{ ok: false, check: s.name, detail: (e as Error).message }];
    }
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
  // Left out on a machine several people use (surfaces.ts), decided the same way: said, so that nobody looks for it.
  const skipped = platform === "win32" && areas.has(gui) && !areas.has(diag) ? diagNotStarted(o.env ?? process.env, { platform, ...(o.session ? { session: o.session } : {}) }) : undefined;
  if (skipped) out.push(diag, wrap(`– not started: ${skipped}`, "  ", width), "");
  // A headless SAP window (SAP_CHROME_HEADLESS) has no window to log on in: its check says how instead.
  const headless = [...areas.values()].some((checks) => checks.some((c) => c.check === "SAP window logon"));
  const logon = headless ? "log on through chrome://inspect, as SAP window logon says" : "log on in the Chrome window the server opens";
  out.push(ok ? `Ready. Ask your agent to look at your SAP screen; for Web GUI and Fiori, ${logon}. (Agent does not list the sap-ui-automation tools? Run npx -y sap-ui-automation setup, then restart the agent.)` : "Not ready yet: fix the ✗ above, then run doctor again.");
  return { text: out.join("\n"), ok };
}
