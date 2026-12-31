/**
 * Opening an app or a page of the launchpad (`open`), also a transaction and a Web Dynpro app, and knowing when it did not open.
 */
import type { Dialog } from "playwright-core";
import { type WdaAddress, wdaOfAddress } from "../../guard/action.js";
import { type Action, ActionError, type Risk } from "../../core/types.js";
import { isFresh, orAppOf, originOf, startGuiTcodes } from "../../guard/guard.js";
import { notFrozen, unlessFrozen } from "../browser/frozen.js";
import { webdynproPopupInFrame } from "../webdynpro/index.js";
import { type AddressObject, addressObject, type DeepLink, ui5DeepLink, ui5FilterList, ui5Landed, ui5ObjectShown } from "./deeplink.js";
import { assessAction, intentOf, keyText } from "./risk.js";
import { ui5Open, ui5CurrentApp, type CurrentApp } from "./page/shell.js";
import { CONFIG_HELP, OPEN_HELP, notOpened, NO_TCODE, DIALOG_GRACE_MS, wdaKeyNote, STUCK, NO_TRANSACTION, openDialogText, missedAnswer, type Landed } from "./open.js";
import { ui5Apps } from "./page/apps.js";
import { FioriReader } from "./reader.js";

/** A Fiori tab that opens apps. */
export abstract class FioriOpener extends FioriReader {
  /** The risk each open was judged at (assessNow), by its app as written and as judged; read once by its act (openMayWrite). */
  protected openJudged = new Map<string, Risk>();
  /** The session put input in a Web Dynpro app of the tab (a set, check, combo or select) since the last open. */
  protected wdaInput = false;
  /**
   * The launchpad's dirty flag was clear when the session first put input in the Web Dynpro app (wdaInput): a flag on
   * since then is the session's input alone, which leaving may discard.
   */
  protected wdaOwnOnly = false;

  /**
   * Why a Web Dynpro app on screen is not started again by an open of its own address; undefined when nothing can be
   * lost: the launchpad's dirty flag is clear, the session put no input in the app since it was opened, and no popup
   * shows. A Web Dynpro app may not tell the launchpad of input in it: the session's own is counted apart.
   */
  private async keepsWda(before: CurrentApp | undefined): Promise<string | undefined> {
    // The launchpad's home page at the app's address (it did not open it): nothing of the app to lose.
    if (before?.home) return undefined;
    // Leaving an app with input the launchpad knows of raises its "unsaved data" question, left for the user: not a
    // way to point to (live S/4 2026-12-19: Back froze the tab on it).
    const input = "it may hold unsaved input, which starting it again would lose. Work on in it, or ask the user to save or discard that input first";
    if (!before || before.dirty) return `${input} (the launchpad says so)`;
    if (this.wdaInput) return `${input} (it was set in it since it was opened)`;
    const { ui5, webdynpro: wd } = await this.frames();
    const popup = "a popup is open in it. Close the popup first, then open the app again";
    if (await this.popupOpen(ui5)) return popup;
    for (const f of wd) if (await webdynproPopupInFrame(f)) return popup;
    return undefined;
  }

  /** Has the launchpad not opened `app` (notOpened)? Asked twice, a second apart: an app may still come. */
  private async notOpenedNow(app: string, before: CurrentApp): Promise<boolean> {
    const now = () => this.quick(() => this.page.mainFrame().evaluate(ui5CurrentApp).catch((): CurrentApp | undefined => undefined), 3000, undefined);
    const first = await now();
    if (!first || !notOpened(app, before, first)) return false;
    await this.page.waitForTimeout(1000);
    const second = await now();
    return !!second && notOpened(app, before, second);
  }

  /**
   * Reloads the tab at the launchpad address `app` (judged), and waits for the app: what the wait says, or undefined
   * when the launchpad has not opened it then either.
   */
  private async reloadAt(app: string): Promise<string | undefined> {
    const hash = app.startsWith("#") ? app : `#${app}`;
    const top = this.page.mainFrame();
    // The address is set without a hashchange (a launchpad that still listens would start the app twice).
    await this.give(top, () => top.evaluate((h) => history.replaceState(history.state, "", h), hash));
    // A reload is no read of the page: it has its own time limit, as long as a launchpad may take to start.
    notFrozen(this.page);
    await this.page.reload({ waitUntil: "domcontentloaded", timeout: 60_000 });
    await this.page.waitForFunction(() => !!(window as unknown as { sap?: { ushell?: { Container?: unknown } } }).sap?.ushell?.Container, undefined, { timeout: 30_000 }).catch(() => {});
    // Held as an action (ui5Idle's ACT_HOLD_MS), as ui5Open holds an open.
    await this.ev(top)(() => {
      ((window as unknown as { __sapMcpInput?: { at: number } }).__sapMcpInput ??= { at: 0 }).at = Date.now();
    }).catch(unlessFrozen(undefined));
    const note = await this.idle();
    return (await this.notOpenedNow(app, { hash: "", home: false, dirty: false })) ? undefined : note;
  }

  /** The names SAP said are no transaction on this tab's launchpad (NO_TCODE), upper case. */
  protected noTcode(): Set<string> {
    const key = `${originOf({ url: this.page.url() }) ?? ""}|${this.info.client ?? ""}`;
    let names = NO_TCODE.get(key);
    if (!names) NO_TCODE.set(key, (names = new Set()));
    return names;
  }

  /**
   * The Shell-startWDA intent that opens the Web Dynpro app an open's address names ("/sap/bc/webdynpro/sap/x"), or
   * `named`, on this tab's host and client; undefined when "app" is no such address. An address that cannot open here is refused.
   */
  protected async startWda(action: Action, named?: WdaAddress | { why: string }): Promise<string | undefined> {
    const w = named ?? (typeof action.app === "string" ? wdaOfAddress(action.app) : undefined);
    if (!w) return undefined;
    const sent = String(action.app).trim().slice(0, 120);
    if ("why" in w) throw new ActionError(`open ${sent}: ${w.why}. Nothing was opened.`);
    const here = originOf({ url: this.page.url() });
    if (w.origin && here && w.origin.toLowerCase() !== here.toLowerCase())
      throw new ActionError(`open ${sent}: that address is on ${w.origin}, and this tab on ${here}; nothing was opened. Open it in a session of that host (sap_sessions lists them).`);
    if (w.client && this.info.client && w.client !== this.info.client) throw new ActionError(`open ${sent}: that address is for client ${w.client}, and this tab is logged on to client ${this.info.client}; nothing was opened.`);
    if (action.key !== undefined) throw new ActionError('open\'s "key" opens an object of a launchpad app; a Web Dynpro app opens at its first screen: open it without "key".');
    // The configuration named as "config", as a Web Dynpro tab takes it; named twice, refused as there.
    const own = typeof action.config === "string" ? action.config.trim().toUpperCase() : undefined;
    if (own && w.config) throw new ActionError(`open ${sent}: the address names configuration ${w.config}, and "config" ${own}; send one of them. Nothing was opened.`);
    const config = own ?? w.config;
    const intent = `#Shell-startWDA?sap-ui2-wd-app-id=${w.app}${config ? `&sap-ui2-wd-conf-id=${config}` : ""}`;
    const can = await this.quick(() => this.page.mainFrame().evaluate(ui5Apps, { hash: intent }), 8000, { apps: [] } as Awaited<ReturnType<typeof ui5Apps>>);
    if (can.ok === false) throw new ActionError(`open ${sent}: this launchpad cannot start Web Dynpro apps (#Shell-startWDA), so nothing was opened. Press a tile that starts the app (search the launchpad for its title).`);
    return intent;
  }

  /** Does the launchpad's dirty flag say the app holds unsaved input? Only a flag that answers true counts. */
  protected async launchpadDirty(): Promise<boolean> {
    const ask = () => {
      try {
        const c = (window as unknown as { sap?: { ushell?: { Container?: { getDirtyFlag?: () => unknown } } } }).sap?.ushell?.Container;
        return typeof c?.getDirtyFlag === "function" && c.getDirtyFlag() === true;
      } catch {
        return false;
      }
    };
    return this.quick(() => this.page.mainFrame().evaluate(ask).catch(() => false), 3000, false);
  }

  /** Opens a launchpad app by its intent: the launchpad's own hash, on the page the tab is on. */
  protected async open(action: Action): Promise<string> {
    const wda = await this.startWda(action);
    const asked = wda ?? intentOf(action.app);
    // "config" opens a Web Dynpro app's configuration: here only in the Shell-startWDA intent judged with it (asJudged).
    const conf = typeof action.config === "string" ? `&sap-ui2-wd-conf-id=${action.config.trim().toUpperCase()}` : undefined;
    if (!wda && conf !== undefined && !(asked && /^#?Shell-startWDA\?/i.test(asked) && asked.toUpperCase().endsWith(conf.toUpperCase()))) throw new ActionError(CONFIG_HELP);
    if (!asked) throw new ActionError(OPEN_HELP);
    const app = asked;
    const key = action.key;
    // The open may write (judged so: edit mode, a function code, a target mapping that starts the app writing; it runs
    // with writes on only): its answer never says that nothing was changed, and the object's draft is where it lands.
    const mayWrite = this.openMayWrite(action, asked);
    // The object an address names, if any: where the open lands is checked (openedAddress).
    const object = !wda && key === undefined ? addressObject(asked) : undefined;
    // A browser dialog the open raised blocks the page, and every read of it, until it is answered: "Invalid
    // transaction code" for a word Shell-startGUI took for a transaction (0.7.2 release check: two runs hung 900 s).
    // Dismissed (OK of an alert, Cancel of a question: nothing is left or confirmed) and said.
    const dialogs: string[] = [];
    let seen: () => void = () => {};
    const dialogSeen = new Promise<void>((r) => (seen = r));
    const onDialog = (d: Dialog) => {
      dialogs.push(d.message().replace(/\s+/g, " ").trim());
      void d.dismiss().catch(() => {});
      seen();
    };
    const listens = typeof this.page.on === "function" && typeof this.page.off === "function";
    if (listens) this.page.on("dialog", onDialog);
    try {
      // SAP GUI for HTML raises its dialog a moment after the address changed (0.6 s in the lab), maybe after the page looks idle.
      const late = async (from: number) => {
        const left = DIALOG_GRACE_MS - (Date.now() - from);
        if (!dialogs.length && left > 0 && /^#?Shell-startGUI\b/i.test(app)) await Promise.race([dialogSeen, new Promise((res) => setTimeout(res, left))]);
      };
      if (isFresh(action)) {
        const said = await this.openFresh(app, dialogs, dialogSeen, late);
        if (said === undefined) return await this.afterDialog(action, app, dialogs.filter(Boolean));
        const wdaApp = /^#?Shell-startWDA\?/i.test(app);
        if (key !== undefined && !wdaApp) return await this.openObject(app, key as string | Record<string, string>, mayWrite);
        const reopened = object && !wdaApp ? await this.openedAddress(asked, object, mayWrite) : undefined;
        return reopened ?? `${said}${wdaApp ? wdaKeyNote(action) : ""}`;
      }
      // The PAGE line's address of an object (no draft keys, SAP-256), its app on screen: the object's route read from
      // the app first, and opened alone when the app needs the draft keys the address leaves out.
      if (object && this.reopens(object, mayWrite)) {
        const link = await this.quick(() => this.page.mainFrame().evaluate(ui5DeepLink, { intent: object.intent, key: object.key as string | Record<string, string>, set: object.set }), 20_000, { wait: true } as DeepLink);
        if ("route" in link && /\bIsActiveEntity=/.test(link.route)) {
          const r = await this.openRoute(object.intent, link, mayWrite);
          if ("said" in r) return r.said;
        }
      }
      const before = await this.quick(() => this.page.mainFrame().evaluate(ui5CurrentApp).catch((): CurrentApp | undefined => undefined), 3000, undefined);
      // The launchpad's own open, within the action's wait: one that does not answer may still run (TabFrozen says so).
      const openOn = (hash: string) => this.give(this.page.mainFrame(), () => this.page.mainFrame().evaluate(ui5Open, hash)).catch(unlessFrozen("NOANSWER" as const));
      let r = await openOn(app);
      // A Web Dynpro app on screen stays at the object it shows, and the launchpad does not start it again for the same
      // address (0.8.2 release check: "already on screen", then a call more for Back). Started again at its first screen
      // as Back and open do it: the launchpad home, then the app.
      let again = false;
      // Only when nothing can be lost by it (as for a reload below): no input the launchpad knows of, none the session
      // put in the app since it was opened, and no popup. Else the app stays, and the answer says how to start it again.
      let kept: string | undefined;
      if (r === "SAME" && /^#?Shell-startWDA\?/i.test(app)) kept = await this.keepsWda(before);
      if (r === "SAME" && /^#?Shell-startWDA\?/i.test(app) && kept === undefined) {
        if ((await openOn("#Shell-home")) === "OK") {
          await this.idle().catch(unlessFrozen(""));
          if (!dialogs.length) {
            r = await openOn(app);
            again = r === "OK";
          }
        }
      }
      const opened = Date.now();
      if (r === "NOSHELL") throw new ActionError("open works in a Fiori launchpad tab only; this tab runs no launchpad. In a Web GUI tab use okcode.");
      if (r === "NOANSWER") await late(opened);
      if (r === "NOANSWER" && !dialogs.length) throw new ActionError("The launchpad could not take the open, so nothing was opened. Look at the screen, then try again.");
      // Bounded: a page that stops answering does not hold the call; a dialog ends the wait (a moment for SAP to
      // finish what it does once it is closed). An error of the wait (the logon expired) is said as it is.
      let timer: ReturnType<typeof setTimeout> | undefined;
      const idling = this.idle();
      // A wait that ends after the race (a dialog, the time limit) fails unheard.
      idling.catch(() => {});
      const note = await Promise.race([
        idling,
        dialogSeen.then(() => ""),
        new Promise<string>((r) => (timer = setTimeout(() => r("busy: the launchpad did not finish loading the app"), this.options.idleTimeoutMs + 10_000))),
      ]).finally(() => clearTimeout(timer));
      await late(opened);
      if (dialogs.length) {
        return await this.afterDialog(action, app, dialogs);
      }
      // The launchpad did not open the app (it opens none after a failed Web GUI start): the tab reloaded at its address,
      // when nothing on screen can be lost by it; else the way out is said.
      let reloaded: string | undefined;
      // Also an address the launchpad already holds while it shows its home page (a "has not opened" before).
      if (before && ((r === "OK" && (await this.notOpenedNow(app, before))) || (r === "SAME" && notOpened(app, before, before)))) {
        const after = await this.quick(() => this.page.mainFrame().evaluate(ui5CurrentApp).catch((): CurrentApp | undefined => undefined), 3000, undefined);
        const { ui5 } = await this.frames();
        if (!after || (!after.home && after.dirty) || (await this.popupOpen(ui5)))
          throw new ActionError(`open ${app}: the launchpad did not open it; it still shows ${after?.home ? "its home page" : "the app before it"}, which may hold unsaved input, so the tab was not reloaded. ${STUCK(app)}`);
        const reloadedAt = Date.now();
        reloaded = await this.reloadAt(app);
        // A Web GUI start SAP answers with its dialog again, in the reloaded tab: said as that dialog.
        await late(reloadedAt);
        if (dialogs.length) {
          const tcode = startGuiTcodes(app)?.[0];
          if (tcode && NO_TRANSACTION.test(dialogs.join(" "))) this.noTcode().add(tcode.toUpperCase());
          throw new ActionError(openDialogText(app, dialogs));
        }
        if (reloaded === undefined) throw new ActionError(`open ${app}: the launchpad did not open it, not even in the tab reloaded at its address. ${STUCK(app)}`);
      }
      // The app on screen was left: the session's input in it went with it.
      if (r === "OK" || again || reloaded !== undefined) this.wdaInput = this.wdaOwnOnly = false;
      // A Web Dynpro app opens at its first screen: a key the agent gave with its name is said as not used (SAP-176).
      const at = /^#?Shell-startWDA\?/i.test(app) ? `${app}${wdaKeyNote(action)}` : app;
      if (key !== undefined && at === app) return await this.openObject(app, key as string | Record<string, string>, mayWrite);
      // An object's address: the page shows that object, else the answer says what it shows instead (thrown: a batch
      // stops here, before an action meant for that object acts on another).
      const reopened = object && (r !== "SAME" || reloaded !== undefined) && !again ? await this.openedAddress(at, object, mayWrite) : undefined;
      if (reopened !== undefined) return reopened;
      if (reloaded !== undefined) return `open ${at}: the launchpad did not open it and stayed where it was (it opens no app after a failed start), so the tab was reloaded at its address; ${reloaded}`;
      if (again) return `open ${at}: the app was already on screen, so it was started again at its first screen (by way of the launchpad home); ${note}`;
      if (kept !== undefined && r === "SAME") return `open ${at}: this app is already on screen, and was not started again: ${kept}; ${note}`;
      return r === "SAME" ? `open ${at}: this app is already on screen; ${note}` : `open ${at}; ${note}`;
    } finally {
      if (listens) this.page.off("dialog", onDialog);
    }
  }

  /** How long open with a key waits for the app to start (ui5DeepLink), then for its list's filter bar (ui5FilterList). Tests shorten them. */
  keyWaitMs = { start: 20_000, filter: 10_000 };

  /** SAP answered an open with a dialog, dismissed by now: the application judged with it (`orApp`) is opened, else what the dialog said is the error. */
  private async afterDialog(action: Action, app: string, dialogs: string[]): Promise<string> {
    // SAP finishes what it does once the dialog is closed (the launchpad goes home) before the screen is read.
    await new Promise((res) => setTimeout(res, 1000));
    // A name that is no transaction, judged with the Web Dynpro application of that name (orApp, SAP-139): that one.
    const or = orAppOf(action);
    const tcode = startGuiTcodes(app)?.[0];
    if (tcode && NO_TRANSACTION.test(dialogs.join(" "))) this.noTcode().add(tcode.toUpperCase());
    if (or && tcode && NO_TRANSACTION.test(dialogs.join(" "))) {
      // After that start the launchpad opens no app, whatever the address, until the tab is reloaded (live
      // 2026-12-19, 3 of 3): the tab is reloaded at the application's address, which the launchpad then starts.
      // The app shown before was left for the transaction already.
      const said = await this.reloadAt(or);
      if (said === undefined) throw new ActionError(`${tcode} is no transaction of this system (SAP: "${dialogs[0]}"). ${STUCK(or)}`);
      this.wdaInput = this.wdaOwnOnly = false;
      return `${tcode} is no transaction of this system (SAP: "${dialogs[0]}"), so it was opened as the Web Dynpro application, in the tab reloaded at its address (after a failed transaction start the launchpad opens no app until then): open ${or}${wdaKeyNote(action)}; ${said}`;
    }
    throw new ActionError(openDialogText(app, dialogs));
  }

  /**
   * The clean start of a replay (guard.ts asFresh): the tab reloaded at the app's address, so the app's filters, tokens
   * and popups, and the apps the launchpad kept, are gone. Input the launchpad knows of is the user's to keep or lose:
   * nothing is reloaded then, nor when the page asks before it goes (the question is dismissed, the page stays).
   * Undefined when SAP answered with a dialog (dismissed): afterDialog says it.
   */
  private async openFresh(app: string, dialogs: string[], dialogSeen: Promise<void>, late: (from: number) => Promise<void>): Promise<string | undefined> {
    const top = this.page.mainFrame();
    const kept = `open ${app}: the page holds unsaved input, which a fresh start would lose, so nothing was opened. Save or discard that input first (the user decides), then run it again.`;
    const shell = await this.quick(() => top.evaluate(() => !!(window as unknown as { sap?: { ushell?: { Container?: unknown } } }).sap?.ushell?.Container).catch(() => false), 3000, false);
    if (!shell) throw new ActionError("open works in a Fiori launchpad tab only; this tab runs no launchpad.");
    if (await this.launchpadDirty()) throw new ActionError(kept);
    const was = await this.ev(top)(() => location.hash).catch(unlessFrozen(""));
    const reload = this.reloadAt(app);
    // Ends unheard when a dialog came first.
    reload.catch(() => {});
    const from = Date.now();
    const note = await Promise.race([reload, dialogSeen.then(() => undefined)]);
    await late(from);
    if (dialogs.length) {
      if (dialogs.some(Boolean)) return undefined;
      // The page's own question before it goes has no text: the page stayed, and gets its address back.
      await this.quick(() => top.evaluate((h) => history.replaceState(history.state, "", h || "#"), was).catch(() => {}), 3000, undefined);
      throw new ActionError(kept);
    }
    if (note === undefined) throw new ActionError(`open ${app}: the launchpad did not open it in the tab reloaded at its address. ${STUCK(app)}`);
    this.wdaInput = this.wdaOwnOnly = false;
    return `open ${app}, in the tab reloaded at its address; ${note}`;
  }

  /**
   * After open with a key: the object's page, its route read from the app (ui5DeepLink), in display mode; else
   * the app's list filtered by the key (ui5FilterList). The address opened is judged again first: only navigation
   * runs, never one that carries a function code or opens edit mode. `mayWrite`: the open was judged a write (a target
   * mapping that starts the app in edit mode): the answer does not say "display", nor that nothing was changed.
   */
  private async openObject(app: string, key: string | Record<string, string>, mayWrite = false): Promise<string> {
    const top = this.page.mainFrame();
    const link = await this.deepLink({ intent: app, key });
    const given = keyText(key);
    let why = "wait" in link ? "the app did not start within 20 s" : "why" in link ? link.why : "";
    if ("route" in link) {
      const r = await this.openRoute(app, link, mayWrite);
      if ("said" in r) return r.said;
      why = r.why;
    }
    // An app in a frame of its own (a transaction, Web Dynpro): no list here to filter.
    if ("framed" in link) return `open ${app}; key ${given} not used (${why}); ${await this.idle()}`;
    // No page to open: the list, filtered by the key.
    const values = "why" in link && link.values ? link.values : {};
    const search = typeof key === "string" ? key : undefined;
    let f: Awaited<ReturnType<typeof ui5FilterList>> = { wait: true };
    const by = Date.now() + this.keyWaitMs.filter;
    while ("wait" in f && Date.now() < by) {
      // The filter bar is filled and searched, within the action's wait: one that does not answer may still search
      // (TabFrozen says so).
      f = await this.give(top, () => top.evaluate(ui5FilterList, { values, ...(search ? { search } : {}) })).catch(unlessFrozen({ why: "the filter bar could not be filled" }));
      if ("wait" in f) await this.page.waitForTimeout(500);
    }
    if ("done" in f) return `open ${app}; no page for key ${given} (${why}): ${f.done}; ${await this.idle()}`;
    const fail = "why" in f ? f.why : "the app shows no filter bar";
    return `open ${app}; key ${given} not used (${why}; ${fail}): filter the list yourself; ${await this.idle()}`;
  }

  /** The object page route of a key in the app of `req.intent` (ui5DeepLink), once the app has started (at most keyWaitMs.start). */
  private async deepLink(req: { intent: string; key: string | Record<string, string>; set?: string }): Promise<DeepLink> {
    const top = this.page.mainFrame();
    const until = Date.now() + this.keyWaitMs.start;
    let link: DeepLink = { wait: true };
    while ("wait" in link && Date.now() < until) {
      link = await this.quick(() => top.evaluate(ui5DeepLink, req), 20_000, { why: "the app did not answer within 20 s" } as DeepLink);
      if ("wait" in link) await this.page.waitForTimeout(500);
    }
    return link;
  }

  /**
   * The object page route ui5DeepLink read (`link`), opened in the app of `app` when that address is judged
   * navigation: the answer, once the page shows that object; `why` when it was not opened. Throws when the page shows
   * something else (missedAnswer).
   */
  private async openRoute(app: string, link: { route: string; set: string; keys: string }, mayWrite: boolean): Promise<{ said: string } | { why: string }> {
    const top = this.page.mainFrame();
    const hash = `${app}&/${link.route}`;
    const judged = intentOf(hash) ? assessAction({ do: "open", app: hash }, undefined) : undefined;
    if (judged?.risk !== "navigate") return { why: `its address was not opened (${judged?.reason ?? "no intent"})` };
    // Within the action's wait: an open that does not answer may still run (TabFrozen says so).
    const r = await this.give(top, () => top.evaluate(ui5Open, hash)).catch(unlessFrozen("NOANSWER" as const));
    if (r !== "OK" && r !== "SAME") return { why: "the launchpad could not take the open" };
    // The page is idle before its object has come (OData V4 loads it after): waited for, up to 10 s.
    const by = Date.now() + 10_000;
    let note = await this.idle();
    while (Date.now() < by && !(await this.quick(() => top.evaluate(ui5ObjectShown, link.set), 3000, true))) await this.page.waitForTimeout(300);
    if (Date.now() < by) note = await this.idle();
    const said = `open ${app}, ${link.set} ${link.keys}${mayWrite ? "" : " (display)"}`;
    const built = addressObject(hash);
    const missed = built ? missedAnswer(said, await this.landed(), built, { mayWrite, byKey: false }) : undefined;
    if (missed) throw missed;
    return { said: `${said}; ${note}` };
  }

  /**
   * After an open of an object's address (`asked`): undefined when the page shows that object, or a page of another
   * kind (nothing is said of it); else throws what it shows instead (missedAnswer). An address of one object without
   * the draft keys its app needs (the PAGE line's, SAP-256: "The requested data was not found.") is opened again by
   * the object's route, read from the app with them: that open's answer.
   */
  private async openedAddress(asked: string, object: AddressObject, mayWrite: boolean): Promise<string | undefined> {
    const seen = await this.landed();
    let link: DeepLink | undefined;
    if ((seen.message !== undefined || seen.loading) && this.reopens(object, mayWrite)) {
      link = await this.deepLink({ intent: object.intent, key: object.key as string | Record<string, string>, set: object.set });
      if ("route" in link && /\bIsActiveEntity=/.test(link.route)) {
        const r = await this.openRoute(object.intent, link, mayWrite);
        if ("said" in r) return r.said;
        link = { why: r.why };
      }
    }
    const missed = missedAnswer(`open ${asked}`, seen, object, { mayWrite, ...(link ? { link } : {}) });
    if (missed) throw missed;
    return undefined;
  }

  /** The address names one object alone, with no draft key, and its open was judged navigation: its route may be read from the app and opened. */
  private reopens(object: AddressObject, mayWrite: boolean): boolean {
    return object.alone && !mayWrite && !!intentOf(object.intent);
  }

  /** What the page shows after an open of an object's address (ui5Landed), once its object page has its object (at most 10 s). */
  private async landed(): Promise<Landed> {
    const top = this.page.mainFrame();
    const by = Date.now() + 10_000;
    for (;;) {
      const seen = await this.quick(() => top.evaluate(ui5Landed), 3000, {} as Landed);
      if (!seen.loading || Date.now() >= by) return seen;
      await this.page.waitForTimeout(300);
    }
  }

  /**
   * Whether an open may write: judged a write when the guard asked (assessNow: edit mode, a function code, a target
   * mapping that starts the app writing), or its address says so. Read once, by the open it was judged for.
   */
  private openMayWrite(action: Action, asked: string): boolean {
    const app = typeof action.app === "string" ? action.app : undefined;
    const judged = app === undefined ? undefined : this.openJudged.get(app);
    if (app !== undefined) this.openJudged.delete(app);
    return judged === "commit" || assessAction({ do: "open", app: asked }, undefined).risk === "commit";
  }
}
