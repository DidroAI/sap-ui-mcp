/**
 * Which Chromium browser: Google Chrome, Microsoft Edge, Chromium or Brave.
 * Every way in is the DevTools protocol, so any of them works; the brand only
 * decides what to start and what messages say.
 */

export type Brand = "chrome" | "edge" | "chromium" | "brave";

export const BRAND_NAMES: Record<Brand, string> = { chrome: "Google Chrome", edge: "Microsoft Edge", chromium: "Chromium", brave: "Brave" };

/** The brand of a user agent: "Edg/" is Edge. Brave and Chromium send no token of their own, so anything else reads as Chrome. */
export function brandOfUserAgent(userAgent: string | undefined): Brand {
  return /\bEdg\//.test(userAgent ?? "") ? "edge" : "chrome";
}

/** The browser's name for messages, from its user agent: "Microsoft Edge", else "Chrome". */
export function browserName(userAgent: string | undefined): string {
  return brandOfUserAgent(userAgent) === "edge" ? "Microsoft Edge" : "Chrome";
}

/**
 * The brand of a program file, from its name; undefined when the name does not tell. Only the file name
 * counts, and for chrome(.exe) the two folders above it (Chromium's own build is chrome.exe in a Chromium
 * folder): the rest of the path holds the user's name, which may contain "edge" or "brave".
 */
export function brandOfPath(exe: string): Brand | undefined {
  const parts = exe.toLowerCase().split(/[\\/]+/).filter(Boolean);
  const name = (parts.at(-1) ?? "").replace(/\.exe$/, "");
  if (name === "msedge" || /^microsoft[ -]edge/.test(name)) return "edge";
  if (name === "brave" || /^brave[ -]browser/.test(name)) return "brave";
  if (/^chromium(-browser)?$/.test(name)) return "chromium";
  if (name === "chrome") return parts.slice(-3, -1).some((d) => /^chromium(-browser)?$/.test(d)) ? "chromium" : "chrome";
  if (/^google[ -]chrome/.test(name)) return "chrome";
  return undefined;
}
