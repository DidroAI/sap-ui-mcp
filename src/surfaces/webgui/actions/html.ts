/** Elements of an HTML viewer (html[n] ids). */
import { wantsOn } from "../../../core/tick.js";
import { ActionError, type Action } from "../../../core/types.js";
import { readViewer, viewerFrames } from "../screen.js";
import { LEAVE_MS, type WebGuiSession } from "../session.js";

/**
 * The refusal of a click on an HTML viewer itself: it would land on whatever the viewer's page shows in its
 * middle, a button or a link ("Approve", "Log off"), which the guard has not judged (assess.ts rates it a commit).
 */
export const viewerClick = (sid: string, doing: string): string =>
  `${sid} is an HTML viewer: "${doing}" on it would click whatever its page shows in the middle. Press one of its elements by its html[n] id, as sap_look lists them.`;

/** Why an action may not run on this element of an HTML viewer, or undefined when it may. */
export function htmlRefusal(doing: string, tag: string, inputType: string, id: string): string | undefined {
  const button = tag === "BUTTON" || tag === "A" || (tag === "INPUT" && /^(button|submit|image|reset)$/.test(inputType));
  // Value help is SAP's, on a field of the screen: the viewer's page has none, and nothing there is clicked for it.
  if (doing === "f4") return `${id} is in an HTML viewer, which has no value help: f4 works on fields of the SAP screen. Use "set" to type into it, "press" for a button or a link.`;
  if (doing === "set") {
    if (inputType === "password") return `${id} is a password field: this server never types a password. Type it yourself.`;
    if (button || (tag === "INPUT" && /^(checkbox|radio|file)$/.test(inputType))) return `${id} is not a field: "set" types into fields only. Use "press" for a button or a link.`;
    if (tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "SELECT") return `${id} is not a field: "set" types into fields only.`;
  }
  if (doing === "combo" && tag !== "SELECT") return `${id} is not a dropdown.`;
  if (doing === "check" && !(tag === "INPUT" && /^(checkbox|radio)$/.test(inputType))) return `${id} is not a checkbox.`;
  return undefined;
}

/** Actions on controls of an HTML viewer (html[n] from the view). */
export async function actHtml(session: WebGuiSession, a: Action): Promise<string> {
  const id = String(a.id);
  const n = /html\[(\d+)\]$/.exec(id)?.[1];
  const viewers = await viewerFrames(session);
  // Only the viewer the id names.
  const v = viewers.find((x) => id.startsWith(`${x.sid}/`));
  if (!v || !n) throw new ActionError(`no HTML viewer control ${id} on this screen: take its id from sap_look`);
  const { frames } = await readViewer(session, v.frame); // numbers the controls as the view did
  const hit = frames.find((x) => Number(n) >= x.from && Number(n) <= x.to);
  if (!hit) throw new ActionError(`no HTML viewer control ${id}`);
  const loc = hit.frame.locator(`[data-sap-html="${n}"]`);
  const { tag, type } = await session.answer(loc.evaluate((e) => ({ tag: e.tagName, type: e.tagName === "INPUT" ? (e as HTMLInputElement).type || "text" : "" })), hit.frame);
  const refusal = htmlRefusal(a.do, tag, type, id);
  if (refusal) throw new ActionError(refusal);
  if (a.do === "combo" && a.key === undefined && a.value === undefined) {
    // No key: the entries, and nothing is chosen (the guard rates it a read), as for a dropdown of the SAP screen.
    const entries = await session.answer(loc.evaluate((e) => Array.from((e as HTMLSelectElement).options).map((o) => `${o.value}:${o.text.replace(/\s+/g, " ").trim()}`)), hit.frame);
    return entries.length ? `${id} has ${entries.length} entries: ${entries.join(", ")}` : `${id} has no entries`;
  }
  const before = session.posts;
  if (a.do === "combo" || (a.do === "set" && tag === "SELECT")) {
    const want = String(a.key ?? a.value ?? "");
    const r = await loc.selectOption(want).catch(async (e: unknown) => {
      // By its text only when the first try sent nothing and the page answers (an option given to a page that holds its
      // script is chosen when it answers again).
      if (session.allPosts > before || (await session.roundtripPending())) throw e;
      return loc.selectOption({ label: want });
    });
    await session.waitRoundtrip(1500, before, LEAVE_MS);
    return `selected ${r.join(",")} in ${id}`;
  }
  // The focus only: a click would press the button or follow the link (the guard rates focus as a read).
  if (a.do === "focus") {
    await loc.focus();
    return `focus ${id}`;
  }
  if (a.do === "set") await loc.fill(String(a.value ?? ""));
  else if (a.do === "dblclick") await loc.dblclick();
  else if (a.do === "check")
    await loc.setChecked(wantsOn(a.value));
  else if (a.do === "press" || a.do === "click" || a.do === "select") await loc.click();
  else throw new ActionError(`"${a.do}" does not work on ${id}, an element of an HTML viewer: use "press" for a button or a link, "set" for a field.`);
  // The viewer's frame tells Web GUI by a message: its event reaches the queue a moment after the click.
  await session.waitRoundtrip(1200, before, LEAVE_MS);
  return `${a.do} ${id}`;
}
