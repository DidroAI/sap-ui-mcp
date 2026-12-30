/**
 * Which of several items (a grid's columns, a tree's nodes, a dropdown's entries) an action names. One rule for all of
 * them, so that an action never lands on an item that only looks like the one named.
 */

/** An item as an action may name it: its key (a column id, a node key, an entry's key; "" for none) and its texts. */
export interface Named {
  key: string;
  texts: readonly string[];
}

export interface Match {
  /** The places in `items` of those that fit: none, the one meant, or several, which the caller refuses. */
  hits: number[];
  /** When several fit: those, by text and key, for the refusal; "" otherwise. */
  several: string;
}

/**
 * The items `want` names: by the exact key, else by the exact text, else those whose text starts with it, else those
 * that hold it (`upTo`: the last of these rules to try). Spaces run together and case are ignored, but an item in the
 * very case asked for goes first. The first rule that finds an item decides; a key is never matched in part.
 *
 * Closes over nothing: a page function takes it as its second argument (`carriesMatcher`).
 */
export function matchNamed(items: readonly Named[], want: string, upTo: "text" | "start" | "part" = "part"): Match {
  // Not trim: Web GUI replaces String.prototype.trim in its pages.
  const clean = (s: string) => String(s).replace(/[\s\u00a0\u200b]+/g, " ").replace(/^ | $/g, "");
  const w = clean(want);
  const low = w.toLowerCase();
  if (!w) return { hits: [], several: "" };
  const text = (fits: (t: string) => boolean) => (i: Named) => i.texts.some((t) => fits(clean(t)));
  const rules = [
    (i: Named) => clean(i.key) === w,
    (i: Named) => clean(i.key).toLowerCase() === low,
    text((t) => t === w),
    text((t) => t.toLowerCase() === low),
    ...(upTo === "text" ? [] : [text((t) => t.toLowerCase().startsWith(low))]),
    ...(upTo === "part" ? [text((t) => t.toLowerCase().includes(low))] : []),
  ];
  for (const fits of rules) {
    const hits: number[] = [];
    items.forEach((x, i) => {
      // An item listed twice, with one key and one text, is that item once.
      if (fits(x) && !(x.key && hits.some((h) => items[h]?.key === x.key && items[h]?.texts[0] === x.texts[0]))) hits.push(i);
    });
    if (!hits.length) continue;
    if (hits.length === 1) return { hits, several: "" };
    const MOST = 8;
    const names = hits.slice(0, MOST).map((i) => {
      const x = items[i] as Named;
      const t = clean(x.texts[0] ?? "");
      const said = t.length > 60 ? `${t.slice(0, 60)}...` : t;
      return said ? `"${said}"${x.key ? ` (${clean(x.key)})` : ""}` : clean(x.key);
    });
    return { hits, several: `${names.join(", ")}${hits.length > MOST ? ` and ${hits.length - MOST} more` : ""}` };
  }
  return { hits: [], several: "" };
}

/**
 * Lets page function `fn` use matchNamed: a page function is sent to the page as its source text, which holds nothing
 * of this module, so `fn` takes the matcher as its second argument and its source text passes it along.
 */
export function carriesMatcher(fn: (arg: never, match?: typeof matchNamed) => unknown): void {
  const source = `(a) => (${fn})(a, ${matchNamed})`;
  Object.defineProperty(fn, "toString", { value: () => source });
}
