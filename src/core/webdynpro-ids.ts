/**
 * Handles for Web Dynpro's stable ids, and which control a handle means.
 *
 * A stable id is a path of the component, its views and the element,
 * joined by "." and ":" (`fpm_ovp_component./scmtms/fre_order:page_header.fpm_ca_toolbar_element_id_2`);
 * a segment of digits only (".1") belongs to the segment before it. The view
 * shows a handle instead: the last segment when no other control on the
 * screen ends with it, else as many of the last segments as make it unique
 * (`page_header.fpm_ca_toolbar_element_id_2`). A segment that ends with a
 * GUID, as FPM names generated elements (`fgl2_5e7a0c3d9b2f4e61a1c8d0f2633e9b04`),
 * is cut to the shortest end or start of the GUID, 8 characters or more,
 * that keeps the handle unique (`fgl2_9e909d96`, `fgl2_f60e8c50`): the
 * GUIDs of newer systems share their start (a clock), older ones their end.
 *
 * A handle names a stable id when the id ends with it at a segment's start,
 * a GUID's end or start standing for the whole GUID. Case does not matter. A
 * handle that names several controls is never guessed among.
 */

const GUID = /^(.*?)([0-9a-f]{32})(.*)$/;

/** The segments of a stable id, each with the separator in front of it ("" for the first). */
function segments(sid: string): { sep: string; seg: string }[] {
  const out: { sep: string; seg: string }[] = [];
  const re = /([.:]?)([^.:]+)/g;
  for (let m = re.exec(sid); m; m = re.exec(sid)) {
    const sep = m[1] ?? "";
    const seg = m[2] ?? "";
    const last = out[out.length - 1];
    if (last && sep === "." && /^\d+$/.test(seg)) last.seg += `.${seg}`;
    else out.push({ sep, seg });
  }
  return out;
}

/** The last `n` segments of `sid`, as written in it. */
function tail(sid: string, n: number): string {
  const s = segments(sid);
  return s
    .slice(-n)
    .map((x, i) => (i === 0 ? x.seg : `${x.sep}${x.seg}`))
    .join("");
}

/** Does the handle `h` name the stable id `sid`? */
export function namesSid(sid: string, h: string): boolean {
  const want = segments(h.trim().toLowerCase());
  const have = segments(sid.toLowerCase());
  if (!want.length || want.length > have.length) return false;
  const off = have.length - want.length;
  return want.every((w, i) => {
    const s = have[off + i] as { sep: string; seg: string };
    if (i > 0 && w.sep !== s.sep) return false;
    if (w.seg === s.seg) return true;
    // A GUID cut short: the same name before it, its last or first 8 or more characters, the same number after it.
    const g = GUID.exec(s.seg);
    const [name = "", guid = "", after = ""] = g ? g.slice(1) : [];
    if (!g || !w.seg.startsWith(name) || !w.seg.endsWith(after)) return false;
    const cut = w.seg.slice(name.length, w.seg.length - after.length);
    return /^[0-9a-f]{8,31}$/.test(cut) && (guid.endsWith(cut) || guid.startsWith(cut));
  });
}

/** The handle of each stable id among `sids`: the shortest that names it alone. */
export function wdaHandles(sids: Iterable<string>): Map<string, string> {
  const all = [...new Set([...sids].filter(Boolean))];
  const out = new Map<string, string>();
  const unique = (h: string) => all.filter((o) => namesSid(o, h)).length === 1;
  for (const sid of all) {
    const n = segments(sid).length;
    let chosen = sid;
    for (let k = 1; k <= n; k++) {
      const t = tail(sid, k);
      if (!unique(t)) continue;
      chosen = t;
      // The GUID of the first segment of the handle, cut to as short an end or start as stays unique.
      const g = /^(.*?)([0-9a-f]{32})(.*)$/s.exec(t);
      const guid = g?.[2] ?? "";
      if (g)
        for (let len = 8; len < 32; len++) {
          const cut = [guid.slice(32 - len), guid.slice(0, len)].map((x) => `${g[1]}${x}${g[3]}`).find(unique);
          if (cut) {
            chosen = cut;
            break;
          }
        }
      break;
    }
    out.set(sid, chosen);
  }
  return out;
}

export type WdaResolved = { sid: string } | { none: true } | { several: string[] };

/** The one stable id of `sids` the handle `h` means. */
export function resolveWda(sids: Iterable<string>, h: string): WdaResolved {
  const all = [...new Set(sids)];
  const want = h.trim().toLowerCase();
  if (!want) return { none: true };
  if (all.includes(want)) return { sid: want };
  const hits = all.filter((s) => namesSid(s, want));
  if (!hits.length) return { none: true };
  return hits.length === 1 ? { sid: hits[0] as string } : { several: hits };
}
