/** The draft on screen, and what an answer says of one left behind. */
import type { Frame } from "playwright-core";
import { type BoundDraft } from "./page/draft.js";
import { route } from "./open.js";

/**
 * What an answer says after the agent left a draft (see ui5Draft): the draft stays, and so does its lock. A draft known
 * only by its fields' binding (`bound`, SAP-189) is an app's own: it shows no Discard Draft, and how it keeps the draft is its own.
 */
export function leftDraftNote(before: { title: string; hash: string; bound?: unknown[] } | null, after: { title: string; hash: string } | null): string {
  if (!before || (after && after.hash === before.hash)) return "";
  const title = before.title ? ` ("${before.title}")` : "";
  if (before.bound?.length) return `\nNOTE the page you left had fields open in a draft${title}: it may stay on the server. The app shows no "Discard Draft": ask the user how it removes a draft.`;
  return `\nNOTE the page you left was a draft${title}: it stays on the server and keeps the document locked for other users. To remove it, open the document again and press "Discard Draft".`;
}

/** A draft on screen (draftOn): the app and frame it is in, and its parts, each with the keys it is known by. */
export interface OnScreenDraft {
  app: string;
  frame: Frame;
  parts: { keys: string[]; own: boolean; path?: string }[];
}

/**
 * The parts of a draft ui5Draft found, with the keys of each (prefixed with its app): one, by its address (draftKey),
 * when the page shows it as a draft; else one per field binding context, by its path cut at the draft key and by each
 * draft id it names (an item's parent draft is the same draft).
 */
export function draftParts(app: string, r: { hash: string; bound?: BoundDraft[] }): OnScreenDraft["parts"] {
  if (!r.bound?.length) return [{ keys: [`${app} ${draftKey(r.hash)}`], own: false }];
  return r.bound.map((b) => ({ keys: [`${app} ${draftKey(b.path)}`, ...b.ids.map((i) => `${app} draft ${i}`)], own: b.own, path: b.path }));
}

/**
 * One draft, whatever page of it is shown (SAP-164): the address up to the key that makes it a draft
 * (IsActiveEntity=false, a DraftUUID that is not all zeros), without the launchpad's state keys; an item's page of the
 * draft is the same draft. An address with no such key (a draft known by its Discard button): the whole address. A
 * draft known only by its fields' binding (SAP-189): their binding path, cut the same way.
 */
export function draftKey(hash: string): string {
  let h = hash;
  try {
    h = decodeURIComponent(hash);
  } catch {
    /* as it is */
  }
  h = route(h);
  const m = /\([^()]*(?:IsActiveEntity=false|DraftUUID=guid'(?!0{8}-0{4}-0{4}-0{4}-0{12}')[0-9a-f-]{36}')[^()]*\)/i.exec(h);
  return m ? h.slice(0, m.index + m[0].length) : h;
}
