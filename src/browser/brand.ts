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

/** The brand of a program file, from its path; undefined when the path does not tell. */
export function brandOfPath(exe: string): Brand | undefined {
  const name = exe.toLowerCase();
  if (name.includes("edge")) return "edge";
  if (name.includes("brave")) return "brave";
  if (name.includes("chromium")) return "chromium";
  if (name.includes("chrome")) return "chrome";
  return undefined;
}
