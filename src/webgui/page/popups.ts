/** Web GUI's own windows and messages. Runs in the page. */

/** One of Web GUI's own dialogs (session timeout, connection lost): see extractClientPopups. */
export interface ClientPopup {
  id: string;
  title: string;
  text: string;
  buttons: string[];
}

/**
 * Web GUI's own dialogs (session timeout, connection lost) are popup windows
 * of the page, not SAP windows: they carry no scripting id, so extractLook
 * does not list them, yet they block the screen. The reader lists them as
 * WINDOW browser.
 */
export function extractClientPopups(): ClientPopup[] {
  const out: ClientPopup[] = [];
  const clean = (t: string | null | undefined) => (t ?? "").replace(/\s+/g, " ").replace(/^ | $/g, "");
  for (const el of Array.from(document.querySelectorAll<HTMLElement>("div[ct^='PW']"))) {
    const st = getComputedStyle(el);
    if (st.display === "none" || st.visibility === "hidden" || el.offsetWidth === 0) continue;
    // An SAP popup window holds controls with scripting ids; those are read by extractLook.
    if (el.querySelector("[lsdata*='wnd[']")) continue;
    // ECC, then the popup of S/4HANA 2025 (ct="PW_standards": a header with a heading, a content section).
    const title = clean(el.querySelector(".urPWTitleText,[id$='-header-title-txt'],[role='heading']")?.textContent);
    const body = el.querySelector<HTMLElement>(".urPWContent,.lsPWNewContentSection");
    // ECC draws its buttons as Lightspeed buttons without ct (the session timeout listed none, live 2026-11-23).
    const buttons = Array.from(new Set(el.querySelectorAll<HTMLElement>("[ct='B'],button,[role='button'],.urBtnStd,.urBtnEmph,.lsButton,[class*='urBtn']")))
      .filter((b) => !b.parentElement?.closest("[ct='B'],button,[role='button'],.urBtnStd,.urBtnEmph,.lsButton,[class*='urBtn']"))
      .map((b) => clean(b.textContent))
      .filter((t) => t.length > 0);
    const text = clean(body?.innerText);
    out.push({ id: el.id, title, text, buttons });
  }
  return out;
}

/**
 * The text of a message on the page that says the connection to the server dropped ("Server connection not
 * available"), when one is drawn; "" otherwise. Web GUI draws it over the screen with no scripting id and not as one
 * of its popup windows (bench 2026-12-07: the view showed the old screen, and every click timed out). Found by its
 * words at the start of a text, drawn (in view, not hidden, not see-through), and outside SAP's own controls
 * (`lsdata`, `data-ls`): a status bar, a list line or a field that says the same is the screen's content, not the page's.
 */
export function extractConnectionLost(): string {
  const said =
    /^\s*(?:server connection (?:is )?not available|(?:the )?connection to (?:the )?server (?:is |was |has been )?(?:lost|interrupted|not available|unavailable)|no connection to (?:the )?server|serververbindung (?:ist )?nicht verfügbar|(?:die )?verbindung zum server (?:ist )?(?:nicht verfügbar|unterbrochen|verloren)|(?:la )?connexion (?:au|avec le) serveur (?:est )?(?:non disponible|indisponible|interrompue|perdue)|(?:la )?conexión (?:con el|al) servidor no (?:está )?disponible)/i;
  const clean = (t: string | null | undefined) => (t ?? "").replace(/\s+/g, " ").replace(/^ | $/g, "");
  if (!document.body) return "";
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const t = n.nodeValue ?? "";
    if (t.length > 200 || !said.test(t)) continue;
    const el = n.parentElement;
    if (!el || el.closest("[lsdata],[data-ls],script,style,template")) continue;
    const check = (el as HTMLElement & { checkVisibility?: (o: object) => boolean }).checkVisibility;
    if (typeof check === "function" && !check.call(el, { opacityProperty: true, visibilityProperty: true })) continue;
    const st = getComputedStyle(el);
    if (st.display === "none" || st.visibility === "hidden" || Number(st.opacity) === 0) continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0 || r.bottom <= 0 || r.right <= 0 || r.top >= window.innerHeight || r.left >= window.innerWidth) continue;
    // The message with its next lines ("Try again later"), from the nearest box that holds a little more text.
    let box: HTMLElement = el;
    for (let i = 0; i < 3 && box.parentElement && box.parentElement !== document.body && clean(box.parentElement.innerText).length <= 200; i++) box = box.parentElement;
    return clean(box.innerText || t).slice(0, 200);
  }
  return "";
}

/**
 * Clicks button `n` of Web GUI's own dialogs, counted as extractClientPopups
 * lists them (the view names them browser/btn[n]). Answers its text, or ""
 * when there is no such button.
 */
export function clickClientButton(n: number): string {
  const clean = (t: string | null | undefined) => (t ?? "").replace(/\s+/g, " ").replace(/^ | $/g, "");
  const sel = "[ct='B'],button,[role='button'],.urBtnStd,.urBtnEmph,.lsButton,[class*='urBtn']";
  let i = 0;
  for (const el of Array.from(document.querySelectorAll<HTMLElement>("div[ct^='PW']"))) {
    const st = getComputedStyle(el);
    if (st.display === "none" || st.visibility === "hidden" || el.offsetWidth === 0) continue;
    if (el.querySelector("[lsdata*='wnd[']")) continue;
    const buttons = Array.from(new Set(el.querySelectorAll<HTMLElement>(sel))).filter((b) => !b.parentElement?.closest(sel) && clean(b.textContent).length > 0);
    for (const b of buttons) {
      if (i++ !== n) continue;
      const text = clean(b.textContent);
      b.click();
      return text;
    }
  }
  return "";
}

/**
 * The highest window number on screen: 0 when no popup is open. Runs in the
 * Web GUI frame; reads `lsdata` itself.
 */
export function topWindowOpen(): number {
  let max = 0;
  for (const el of Array.from(document.querySelectorAll("[lsdata*='wnd[']"))) {
    const m = /wnd\[(\d+)\]/.exec(el.getAttribute("lsdata") ?? "");
    if (m && (el as HTMLElement).offsetWidth > 0) max = Math.max(max, Number(m[1]));
  }
  // A dialog shell (the error log of an editable grid) is a popup whose controls keep ids of wnd[0]: its ModalNo says it is one.
  for (const el of Array.from(document.querySelectorAll("div[ct='PW'][lsdata]"))) {
    const m = /"?ModalNo"?:(\d+)/.exec(el.getAttribute("lsdata") ?? "");
    if (m && (el as HTMLElement).offsetWidth > 0) max = Math.max(max, Number(m[1]));
  }
  return max;
}

/** Marks the x in the title of the popup in front (data-sap-act="close"): false when it has none. */
export function markWindowClose(): boolean {
  for (const e of Array.from(document.querySelectorAll("[data-sap-act]"))) e.removeAttribute("data-sap-act");
  // A popup window as the view finds it: ct="PW" on ECC, ct="PW_standards" on S/4HANA 2025, or any element that says it is a modal window.
  const open = Array.from(document.querySelectorAll("[ct^='PW'],[lsdata*='GuiModalWindow']")).filter((e) => e.id && (e as HTMLElement).offsetWidth > 0);
  const x = document.getElementById(`${open[open.length - 1]?.id ?? ""}-close`);
  if (!x || x.offsetWidth <= 0) return false;
  x.setAttribute("data-sap-act", "close");
  return true;
}
