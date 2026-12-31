/** Commands and keys: okcode, key. */
import { buttonText, normalizeKey } from "../../../guard/action.js";
import { ActionError, type Action } from "../../../core/types.js";
import { okcodeKind } from "../../../guard/words.js";
import { noKeyOrButton, popupButton, questionRefusal } from "../assess.js";
import { clean, clickForRoundtrip, evalLs, isExactly, SURE_START_MS } from "../controls.js";
import { controlOfMac, LOCAL_KEY, macPage, vkey, vkeyNumber } from "../keys.js";
import { showOnlyHint, topPopup } from "../popups.js";
import { focusOf, freshView, LOGGED_OFF, loggedOff } from "../screen.js";
import { type WebGuiSession } from "../session.js";
import { topWindowOpen } from "../page/popups.js";
import { markControl } from "../page/control.js";
import { openOverlay } from "../page/menus.js";
import { focusedTreeNode } from "../page/tree.js";
import { type Run, NOTHING_TO_SAP, windowBlock } from "./shared.js";
import { closeWindow } from "./buttons.js";

/** A key sent with its round trip (none awaited for one that only moves in the page); gives the key sent (session.pressKey). */
async function sendKey(session: WebGuiSession, k: string): Promise<string> {
  let sent = k;
  await session.roundtrip(async () => {
    sent = await session.pressKey(k);
  }, LOCAL_KEY.test(k) ? 800 : SURE_START_MS);
  return sent;
}

/** Said when the key sent is not the key asked: Web GUI on macOS takes Cmd for SAP's Ctrl (keys.ts macKey). */
const asSent = (k: string, sent: string): string => (sent === k ? "" : ` (sent as ${sent}: Web GUI on macOS takes Cmd for SAP's Ctrl)`);

/** A command into the command field. */
export async function okCode(session: WebGuiSession, a: Action): Promise<string> {
  const page = session.page;
  const value = String(a.value ?? "");
  if (okcodeKind(value).kind !== "closes") {
    await session.okCode(value);
    return `okcode ${value}`;
  }
  // /nex, /nend, /i: the guard let it run (SAP_ALLOW_LOGOFF=on). /nex logs off at once, and the
  // logoff page never looks idle: the answer comes from the page itself, within seconds.
  session.idleTimeoutMs = 15_000;
  const sent = session.okCode(value).then(
    () => "done" as const,
    (e: unknown) => e as Error,
  );
  for (let i = 0; i < 150; i++) {
    const r = await Promise.race([sent, page.waitForTimeout(100).then(() => undefined)]);
    if (await loggedOff(session)) return `okcode ${value}: ${LOGGED_OFF}`;
    if (r === "done") return `okcode ${value}`; // /i and /nend ask first: their Log Off popup is on the screen
    if (r instanceof Error) throw r;
  }
  return `okcode ${value} (no answer from SAP within 15 s)`;
}

/** A key: on a popup its button bound to that key, on an open menu or list Escape for it alone, else the key itself. */
export async function key(session: WebGuiSession, a: Action, run: Run): Promise<string> {
  const asked = a.key ?? a.value;
  // A button's text that names no one button (assess.ts meantAction presses one that does): no key to send.
  const text = normalizeKey(asked) === undefined ? buttonText(asked) : undefined;
  if (text) throw new ActionError(noKeyOrButton(text));
  const k = vkey(asked);
  // On macOS Meta (Cmd) is SAP's Ctrl: a popup's button for Meta+F12 is the one for Ctrl+F12 (keys.ts controlOfMac).
  const raw = typeof asked === "string" && /meta/i.test(asked) && (await session.evaluate(macPage).catch(() => false)) ? controlOfMac(asked) : asked;
  // In a popup, SAP binds toolbar button btn[N] to virtual key N ("Continue (Enter)" is btn[0]).
  // Pressing that button works whether or not the keyboard focus is in the popup. A key spelled
  // ("F8", "Escape") is its number, as the guard takes it (assess.ts `popupButton`).
  const n = vkeyNumber(raw);
  if (k === "Escape") {
    // A menu or a list is open above the screen: Escape closes it, as for a person, and SAP gets
    // nothing. Pressing the window's Cancel button instead left the transaction with the menu open.
    const overlay = await session.evaluate(openOverlay).catch(() => "" as const);
    if (overlay) {
      const what = overlay === "list" ? "list" : "menu";
      // Escape closes one level of a menu (a submenu, then the menu): pressed until nothing is left open.
      let still: "" | typeof overlay = overlay;
      for (let i = 0; i < 3 && still; i++) {
        await session.roundtrip(() => session.pressKey("Escape"), 800);
        if (session.started) break;
        still = await session.evaluate(openOverlay).catch(() => "" as const);
      }
      // The menu bar's menu can keep its top level open (the focus was in the submenu that closed): its Menu button closes it.
      if (still === "menubar" && !session.started) {
        await session.frame.locator("#cua2sapmenu_btn").click({ timeout: 3000 }).catch(() => {});
        await session.page.waitForTimeout(session.uiWait(150));
        still = await session.evaluate(openOverlay).catch(() => "" as const);
      }
      if (session.started) return `key ${k} (a ${what} was open: Escape went to it)`;
      if (still) throw new ActionError(`Escape did not close the open ${what}. Nothing else was pressed: look at the screen.`);
      return `key ${k} (closed the open ${what}; the screen under it is as it was, ${NOTHING_TO_SAP}`;
    }
  }
  if (n !== undefined && (typeof raw === "number" || typeof raw === "string")) {
    // The button the key presses on the popup, as the guard judged it (assess.ts `popupButton`): it is
    // pressed by its id and named in the answer, so the agent knows which answer SAP got.
    const view = await freshView(session);
    const hit = popupButton(view, raw, (await focusOf(session))?.sid);
    const label = (c: { id: string; text: string }) => `${c.id} "${clean(c.text)}"`;
    if (hit?.control) {
      // A greyed-out button takes no click: the click would wait 10 s and fail (SAP-158, a value help's OK).
      if (/\(greyed out\b/.test(hit.control.text)) {
        const p = topPopup(view);
        throw new ActionError(`key ${k} was not sent: on this popup it presses ${hit.control.id}, which is greyed out. ${(p && showOnlyHint(p)) || "SAP does not offer it now: look at the popup."}`);
      }
      await clickForRoundtrip(session, hit.control.id);
      return `key ${k} (pressed ${label(hit.control)})`;
    }
    // A question popup (Yes / No in its body): Enter presses nothing, whatever has the focus.
    if (hit?.asksDefault) throw new ActionError(questionRefusal(hit));
  }
  if (n !== undefined) {
    const f = session.frame;
    const top = await session.evaluate(topWindowOpen);
    // Cancel (12) on the main window is its Cancel button: the browser's Escape in a field typed into
    // only takes the typing back, and sends SAP nothing. Save (11) is its Save button: Chrome can keep
    // Ctrl+S for itself (live 2026-11-25: the key did nothing, the button saved).
    if (top > 0 || n === 12 || n === 11)
      for (const bar of [0, 1]) {
        const sid = `wnd[${top}]/tbar[${bar}]/btn[${n}]`;
        // Only a button of the popup itself counts.
        if (!isExactly(await evalLs(session, markControl, sid), sid)) continue;
        await clickForRoundtrip(session, sid, true, true);
        return `key ${k} (pressed ${sid})`;
      }
    // A popup whose toolbar has no Cancel (no button at all, or its answers sit in its body: Yes / No /
    // Cancel): the x in its title is SAP's Cancel for a popup. The answer says what was done, and claims
    // nothing about the popup's buttons.
    if (top > 0 && n === 12 && (await closeWindow(session))) return `key ${k} (closed the popup with the x in its title, which cancels it: nothing was answered)`;
    // No such button in the popup: give the popup the keyboard focus (a click on its title bar
    // does nothing else), so the key reaches it and not the screen behind. A control of the popup
    // that has the focus keeps it: F1 on a popup's field is that field's help.
    if (top > 0) {
      // Said, so the agent knows the key went to the popup and that no button of it is bound to this key by id.
      const title = /^WINDOW wnd\[\d+\]  "(.*)"$/m.exec(windowBlock(await freshView(session).catch(() => ""), top))?.[1];
      const held = await focusOf(session).catch(() => undefined);
      if (!held?.sid.startsWith(`wnd[${top}]/`) || held.type === "html")
        await f.locator(".urPWTitleText, .lsPWNewHeader [role='heading']").filter({ visible: true }).last().click({ timeout: 3000 }).catch(() => {});
      const sent = await sendKey(session, k);
      return `key ${k}${asSent(k, sent)} (sent to the popup${title === undefined ? "" : ` "${title}"`}, which has no toolbar button for it)`;
    }
  }
  // Right and Left on a tree node open and close it in SAP GUI; a Web GUI tree ignores them: its expander is
  // clicked instead (GitHub #273).
  if (k === "ArrowRight" || k === "ArrowLeft") {
    const on = await evalLs(session, focusedTreeNode, undefined).catch(() => undefined);
    if (on) {
      const how = k === "ArrowRight" ? "expand" : "collapse";
      // No node has the focus (S/4HANA 2023 leaves it on the page after a round trip): the node SAP holds as selected.
      const which = on.held ? `on node ${on.node} (the node SAP holds as selected; the focus is on no node)` : `on node ${on.node}`;
      try {
        return `key ${k} ${which}: ${await run(session, { do: "tree", id: on.sid, node: on.node, how })}`;
      } catch (e) {
        // A leaf, or a node whose state the page does not show: the key would do nothing on it either.
        if (!on.held || !(e instanceof ActionError)) throw e;
        return `key ${k} ${which}: ${e.message} To open or close another node, select it first: {"do":"tree","id":"${on.sid}","node":"<key>","how":"select"}.`;
      }
    }
  }
  // An SAP function key always sends a request: it is waited for, also when the browser is slow to
  // hand the key on. Keys that only move in the page (Tab, arrows) send none.
  const sent = await sendKey(session, k);
  return `key ${k}${asSent(k, sent)}`;
}
