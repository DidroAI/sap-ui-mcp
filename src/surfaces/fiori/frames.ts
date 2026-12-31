/** The frames of a launchpad page: which are shown, have the focus, or cannot be read. */
import type { Frame } from "playwright-core";
import { within } from "../browser/tab.js";
import { originOfUrl } from "./requests.js";

/**
 * The line of a Web Dynpro app in the launchpad whose frame gave nothing to read: it has not loaded (yet). In place of
 * the line that points to the frame's view below (page/look.ts): M5 open-ended set, three answers in a row pointed to a
 * frame that was not there, and the agent listed the sessions and opened the app again.
 */
export const FRAME_NOT_LOADED = (app: string): string => `FRAME Web Dynpro app ${app}: its frame has not loaded yet, so nothing of the app can be read. Look again in a few seconds; if it stays so, open the app again.`;

const FRAME_POINTER = /^FRAME Web Dynpro app (\S+): see WEBDYNPRO FRAME below$/;

/**
 * The parts of a view, with the line that points to a Web Dynpro app's view kept only when such a view follows;
 * without one it is FRAME_NOT_LOADED for the app it names. A view with the frame's part is as it was read, also the
 * launchpad's home page over the frame of an app it did not close (0.9.0 check, after a Back that did nothing): the
 * frame is drawn there, and whether the user sees it is not known from the page.
 */
export function framePointers(parts: string[]): string[] {
  if (parts.some((p) => p.startsWith(WEBDYNPRO_MARK))) return parts;
  return parts.map((p) =>
    p.includes("see WEBDYNPRO FRAME below")
      ? p
          .split("\n")
          .map((l) => {
            const m = FRAME_POINTER.exec(l);
            return m ? FRAME_NOT_LOADED(m[1] as string) : l;
          })
          .join("\n")
      : p,
  );
}

/** Is the iframe of this frame drawn (not hidden by the launchpad, not of zero size)? A frame that cannot say counts as shown. */
export async function frameShown(f: Pick<Frame, "frameElement">): Promise<boolean> {
  const ask = async () => {
    const el = await f.frameElement();
    return el.evaluate((node) => {
      const e = node as Element;
      const s = getComputedStyle(e);
      const r = e.getBoundingClientRect();
      return s.visibility !== "hidden" && s.display !== "none" && r.width > 0 && r.height > 0;
    });
  };
  return within(Promise.resolve().then(ask), 3000, true);
}

/** Is the focus in one of these frames (its iframe is the active element of the page around it)? A frame that cannot say counts as focused. */
export async function focusIn(frames: Pick<Frame, "frameElement">[]): Promise<boolean> {
  for (const f of frames) {
    const ask = async () => (await f.frameElement()).evaluate((node) => (node as Element).ownerDocument.activeElement === node);
    if (await within(Promise.resolve().then(ask), 3000, true)) return true;
  }
  return false;
}

/** A frame that gave no answer in this time is checked for being out of reach (outOfReach), before the whole wait. */
export const REACH_MS = 1500;
/** How long a frame known to be out of reach is asked again: it answers at once when it has come within reach. */
export const REACH_AGAIN_MS = 100;

/**
 * Can no answer come from this frame? A page of another site that the extension does not share runs apart, and the
 * extension keeps it from the server: Playwright lists the frame, without an address or with the one it had before,
 * and a read of it never ends (#368: a look took 52 s). Asked only of a frame that did not answer. The page around it
 * tells: it could read a frame that is still empty, or that is at an address of its own site, and cannot read this one.
 * A frame of another site it can never read: that one is out of reach when it has no connection of its own, for then
 * it runs with the page around it, which has just answered. Any other frame (it waits for its server, is slow, or
 * holds its script) is within reach, and waited for as before.
 */
export async function outOfReach(f: Pick<Frame, "url" | "parentFrame" | "frameElement" | "page">): Promise<boolean> {
  const around = f.parentFrame();
  if (!around) return false;
  const seen = await within(
    Promise.resolve().then(async () => (await f.frameElement()).evaluate((e) => ({ closed: (e as HTMLIFrameElement).contentDocument === null, sandbox: (e as HTMLIFrameElement).hasAttribute("sandbox") }))),
    1000,
    undefined,
  ).catch(() => undefined);
  if (!seen?.closed) return false;
  if (!f.url() || f.url().startsWith("about:") || originOfUrl(f.url()) === originOfUrl(around.url())) return !seen.sandbox;
  const own = Promise.resolve()
    .then(() => f.page().context().newCDPSession(f as Frame))
    .then(
      (s) => {
        void s.detach().catch(() => {});
        return true;
      },
      (e: unknown) => !/separate CDP session/.test(String(e)),
    );
  return !(await within(own, 1000, true));
}

/** A frame smaller than this (CSS pixels) is no part of the screen a user works in: a tracker, a keep-alive. */
export const FRAME_MIN = { w: 100, h: 50 };

/** The line of a view for a frame on screen that is not read (#368). `why`: what is known of it. */
export function unreadFrameNote(origin: string | undefined, why: "page" | "loading" | "apart"): string {
  const from = `NOTE a frame from ${origin ?? "a site that is not known"} is on this screen and is not in this view`;
  if (why === "page") return `${from}: it is no SAPUI5, Web GUI or Web Dynpro page. sap_screenshot may show it; ask the user to do the steps in it.`;
  if (why === "loading") return `${from}: it is still loading, or does not answer. Look again in a few seconds.`;
  return `${from}: the browser gives no access to it. With the Chrome extension, its site is not shared: the user can add it as a system in the side panel and reload the tab. Else ask the user to do the steps in it.`;
}

export const WEBGUI_MARK = "WEBGUI FRAME";
export const WEBDYNPRO_MARK = "WEBDYNPRO FRAME";
