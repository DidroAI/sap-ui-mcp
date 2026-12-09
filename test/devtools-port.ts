/**
 * Chrome's DevToolsActivePort in a user data dir, waited for. Playwright's launch returns as soon as its own
 * pipe answers; Chrome writes this file a moment later, and under load (the full suite, CI) later still: read at
 * once, it may not be there yet (CI on c0cb9cf, "Web Dynpro tabs in a real Chrome").
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";

export async function devToolsActivePort(dir: string, timeoutMs = 15_000): Promise<{ port: string; path: string }> {
  const file = join(dir, "DevToolsActivePort");
  const until = Date.now() + timeoutMs;
  for (;;) {
    const [port = "", path = ""] = (await readFile(file, "utf8").catch(() => "")).trim().split(/\r?\n/);
    if (/^\d+$/.test(port) && path.startsWith("/devtools/browser/")) return { port, path };
    if (Date.now() > until) throw new Error(`Chrome wrote no DevToolsActivePort in ${dir} within ${timeoutMs} ms`);
    await Bun.sleep(25);
  }
}
