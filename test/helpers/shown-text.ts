/**
 * The text a person sees on the fake page of fiori-fixtures: the reader's shownText walks an element's text nodes,
 * which the fake page has none of. `texts` gives an element its own texts, `withTexts` lets the page's tree walker
 * hand them out (call it after installPage, which puts a walker that finds nothing).
 */
import type { FakeControl, FakeEl } from "./fiori-fixtures.js";

/** The page's text as a person sees it: each element's own `texts` (shownText walks them). */
export function withTexts(): void {
  const g = globalThis as unknown as { document: { createTreeWalker: (d: FakeEl) => { nextNode: () => unknown } } };
  g.document.createTreeWalker = (d: FakeEl) => {
    const nodes = ((d as unknown as { texts?: string[] }).texts ?? []).map((t) => ({ nodeValue: t, parentElement: d }));
    let i = 0;
    return { nextNode: () => nodes[i++] ?? null };
  };
}
export const texts = (c: FakeControl, ...t: string[]) => Object.assign(c.dom as FakeEl, { texts: t });
