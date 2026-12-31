/** HTML viewers and their elements. Runs in the page. */

/**
 * The HTML viewers of the screen (frames inside the Web GUI frame), by
 * scripting id and the DOM id of their iframe. Runs after normalizeLsdata.
 */
export function extractViewerIds(): { sid: string; dom: string }[] {
  return Array.from(document.querySelectorAll("iframe[data-ls*=\"Type:'GuiHtmlViewer'\"]"))
    .filter((e) => e.getBoundingClientRect().width > 0)
    .map((e) => ({
      sid: /SID:'((?:[^'\\]|\\.)*)'/.exec(e.getAttribute("data-ls") ?? "")?.[1] ?? "",
      dom: e.id,
    }));
}

/**
 * Runs in an HTML viewer's frame: its form controls and links, numbered, and
 * the text it shows (the documentation of F1, the long text of a message),
 * one entry per line of the page, at most `text` characters; `more` counts
 * the characters left out.
 */
export function extractViewer(a: { start: number; text: number }): {
  lines: string[];
  next: number;
  text: string[];
  more: number;
} {
  const norm = (s: string | null | undefined) =>
    (s ?? "").replace(/[\s\u00a0]+/g, " ").replace(/^ | $/g, "");
  const out: string[] = [];
  let n = a.start;
  for (const el of Array.from(
    document.querySelectorAll(
      "select,input:not([type=hidden]),textarea,button,a[href]",
    ),
  )) {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    n++;
    el.setAttribute("data-sap-html", String(n));
    const lab =
      norm(
        el.id
          ? document.querySelector(`label[for="${CSS.escape(el.id)}"]`)?.textContent
          : "",
      ) ||
      norm(el.getAttribute("title")) ||
      norm(el.getAttribute("aria-label"));
    if (el.tagName === "SELECT") {
      const s = el as HTMLSelectElement;
      const opts = Array.from(s.options).map(
        (o) => `${o.value}:${norm(o.text)}`,
      );
      out.push(
        `html[${n}]  dropdown  ${lab} = "${s.value}" ${norm(s.options[s.selectedIndex]?.text)}  options: ${opts.slice(0, 30).join(", ")}`,
      );
    } else if (el.tagName === "INPUT" || el.tagName === "TEXTAREA") {
      const i = el as HTMLInputElement;
      if (i.type === "checkbox" || i.type === "radio")
        out.push(`html[${n}]  ${i.type}  [${i.checked ? "x" : " "}] ${lab}`);
      else if (
        i.type === "button" ||
        i.type === "submit" ||
        i.type === "image" ||
        i.type === "reset"
      )
        out.push(`html[${n}]  button  ${norm(i.value) || lab}`);
      else if (i.type === "password")
        // A password is never written out.
        out.push(
          `html[${n}]  field  ${lab} = "${i.value ? "***" : ""}"  (${i.readOnly || i.disabled ? "read-only" : "edit"})`,
        );
      else
        out.push(
          `html[${n}]  field  ${lab} = "${norm(i.value)}"  (${i.readOnly || i.disabled ? "read-only" : "edit"})`,
        );
    } else {
      const t = norm((el as HTMLElement).innerText) || lab;
      if (t)
        out.push(`html[${n}]  ${el.tagName === "A" ? "link" : "button"}  ${t}`);
    }
  }
  // The text as the page shows it: one entry per line, the cells of a table row with " | " between them.
  // A line that is only the text of a button or a link is left out (its control line says it).
  const pressed = [...new Set(Array.from(document.querySelectorAll("button,a[href]")).map((b) => norm((b as HTMLElement).innerText)))].filter(Boolean).sort((x, y) => y.length - x.length);
  const onlyControls = (t: string) => {
    let rest = t;
    for (const p of pressed) rest = rest.split(p).join("");
    return !rest.replace(/[\s|]/g, "");
  };
  const text: string[] = [];
  let more = 0;
  let left = a.text;
  for (const raw of (document.body?.innerText ?? "").split("\n")) {
    const t = norm(raw.replace(/\t+/g, " | ")).replace(/^(\| )+|( \|)+$/g, "");
    if (!t || onlyControls(t)) continue;
    if (left <= 0) more += t.length;
    else if (t.length > left) {
      text.push(`${t.slice(0, left)}...`);
      more += t.length - left;
    } else text.push(t);
    left -= t.length;
  }
  return { lines: out, next: n, text, more };
}

/**
 * Runs in an HTML viewer's frame: the element that has the focus there. `inner` when the focus is in a frame
 * further in. `pressable` only for a button or a link itself, with its text.
 */
export function viewerFocus(): { pressable: boolean; text: string; inner: boolean } | null {
  const norm = (s: string | null | undefined) => (s ?? "").replace(/[\s\u00a0]+/g, " ").replace(/^ | $/g, "");
  const ae = document.activeElement;
  if (!ae || ae === document.body || ae === document.documentElement) return null;
  if (ae.tagName === "IFRAME" || ae.tagName === "FRAME") return { pressable: true, text: "", inner: true };
  // Pressable only when the element itself is a button or a link: a wrapper's onclick or role does not make
  // a field one, and a field is never judged by its value (the guard rates any other key there a write).
  const i = ae as HTMLInputElement;
  const pressable = ae.tagName === "BUTTON" || ae.tagName === "A" || (ae.tagName === "INPUT" && /^(button|submit|image|reset)$/.test(i.type));
  const text = ae.tagName === "INPUT" ? (pressable ? norm(i.value) : "") : pressable ? norm((ae as HTMLElement).innerText) : "";
  return { pressable, text: text || norm(ae.getAttribute("title")) || norm(ae.getAttribute("aria-label")), inner: false };
}
