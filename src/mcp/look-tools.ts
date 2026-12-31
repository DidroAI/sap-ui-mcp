/**
 * sap_look: the screen, a part of it, a search in it, and SAP's help.
 */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { normalizeAction } from "../guard/action.js";
import { NotRun } from "../act/batch.js";
import { fail, text, answer } from "./answers.js";
import { asJudged } from "../guard/guard.js";
import { queryView, searchView } from "../view/query.js";
import { hasRows, positionButton, searchRows, unquoted } from "../view/rowsearch.js";
import { fieldHelp, type HelpSteps, helpTarget, keptControl, screenHelp } from "../session/help.js";
import { allColumns, capRows, cutFull, MAX_READ_ROWS, type ReadArgs, readCols, readRange, rowControls } from "../core/reads.js";
import { ActionError, type Driver, type LookOptions, messageOf, type SessionInfo } from "../core/types.js";
import { parseScreen, stillWorking } from "../view/screen.js";
import { refusedOn } from "../act/ledger.js";
import { ALWAYS_LOAD } from "./schema.js";
import type { ServerState } from "./server-state.js";
import type { ActEngine } from "./act-engine.js";

/**
 * The first line of sap_look's answer when the screen is the one the last
 * sap_act answer ended on; the whole view follows it (one call, not two).
 */
export const UNCHANGED = "Unchanged since your last sap_act (same screen); the whole view:";

/** The rows read when "cols" comes without "rows": from the first row on. */
const COLS_ONLY_ROWS = { from: 0, to: 49 };

/** Readers that take "cols":"*" (view/rows.ts readRows): SAP GUI scripting and Web GUI. */
const everyColumnReader = (info: SessionInfo): boolean => (info.surface === "sapgui" || info.surface === "webgui") && info.method !== "diag";

export function lookTool(shared: ServerState, engine: ActEngine) {
  const { server, session, watched, serial, READS, settingNotice, attach, said, views, actShown, fingerprint, masked, tell, busyWaitMs } = shared;
  const { judge, unsettledText, actAsJudged, settled } = engine;
  server.registerTool(
    "sap_look",
    {
      title: "Look at the SAP screen",
      description: `Use to see the SAP screen when you do not know it, then only for what the last answer lacks: more rows or columns of a table (id with rows/cols), a menu (id mbar), or an id not listed (full).`,
      inputSchema: {
        session,
        full: z.boolean().optional().describe("every id and toolbar button (larger)"),
        diff: z.boolean().optional().describe("only what changed since your last view"),
        id: z.string().optional().describe("a dropdown, grid, table, tree or list read whole; mbar: the menus; help:<id>: SAP's F1 help of a field; help: a report's documentation"),
        rows: z.string().optional().describe(`with id: rows from 0, e.g. 120-180 (${MAX_READ_ROWS} at most)`),
        cols: z.string().optional().describe('with id: columns by id or title, e.g. "VBELN,NETWR"; "*": all'),
        query: z.string().optional().describe('lines with this text or id part, and their containers; with id, all its rows with it ("A=1&B=2")'),
      },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
      // Claude Code loads MCP tools on demand; the two every task needs are there from the start.
      _meta: ALWAYS_LOAD,
    },
    ({ session: raw, full, diff, id, rows, cols, query }) =>
      // A look at one control may scroll it (Web GUI sends SAP a request): that is the server acting, not a read.
      watched(() => answer(() => serial(raw, "sap_look", (at) => look(at, full, diff, id, rows, cols, query), id ? {} : READS))).then(settingNotice),
  );

  async function look(ref: string | undefined, full: boolean | undefined, diff: boolean | undefined, id: string | undefined, rows: string | undefined, cols: string | undefined, query?: string): Promise<CallToolResult> {
    // SAP's own help, asked for by its look target (session/help.ts): it sends SAP steps, each judged by the guard.
    const asked = helpTarget(id);
    if (asked) return help(ref, asked.field);
    const { driver, info } = await attach(ref);
    // A query reads the view and answers the lines that hold it: like a read of one control, not a view of the screen.
    if (id?.trim() || rows !== undefined || cols !== undefined || query !== undefined) {
      const r = await part(driver, info.id, { ...(id !== undefined ? { id } : {}), ...(rows !== undefined ? { rows } : {}), ...(cols !== undefined ? { cols } : {}), ...(full ? { full } : {}), ...(query !== undefined ? { query } : {}) });
      if (r.screen === undefined) return text(r.text);
      // No table to read here: the screen, with what to send.
      return text(await said(driver, info.id, r.screen, `${r.text}\n\n${views.present(info.id, r.screen, true)}`));
    }
    // What the last sap_act answer ended on, if nothing came between: asked once.
    const acted = actShown.get(info.id);
    actShown.delete(info.id);
    if (full) {
      // A Fiori page's full view runs to 70-97k characters: cut, with the ids that read the rest.
      const all = await driver.look({ compact: false });
      const whole = info.surface === "fiori" ? cutFull(all) : all;
      // The full view holds everything the compact one does: later changes are counted from here, and the hints
      // start over (the agent holds the full view's columns, not the compact one's).
      const c = await driver.look({ compact: true });
      views.shownFull(info.id, c);
      return text(await said(driver, info.id, c, views.decorate(whole, info.id)));
    }
    const view = await driver.look({ compact: true });
    // Asked for the changes ("diff"): those, also right after an action (live 2026-11-23: the whole 8 KB view came back).
    if (acted !== undefined && acted === fingerprint(view)) return text(await said(driver, info.id, view, diff ? views.present(info.id, view, false) : `${UNCHANGED}\n${views.present(info.id, view, true)}`));
    return text(await said(driver, info.id, view, views.present(info.id, view, !diff)));
  }

  /**
   * A read of one control, as sap_look with "id", "rows", "cols" answers it, and a read step of sap_act too.
   * Tolerant (core/reads.ts): quotes trimmed, a long range cut with a note, "rows" or "cols" without an id read
   * the only table of the screen. With no id and not one table, `screen` is the compact view to show with
   * `text`, the hint. What the agent holds of the screen stays as it is: one control is not the screen.
   */
  async function part(driver: Driver, session: string, a: ReadArgs): Promise<{ text: string; screen?: string }> {
    if (helpTarget(a.id)) throw new ActionError(`help is read by sap_look ({"id":"${a.id?.trim()}"}), not by a step of "actions": it opens SAP's help window and closes it again.`);
    const notes: string[] = [];
    let id = a.id?.trim();
    if (!id && a.query !== undefined && a.rows === undefined && a.cols === undefined) {
      // The screen searched (view/query.ts): its lines that hold the query, with their containers; on Fiori the
      // whole page, also the part scrolled away. Not in the compact view: the full one (every id), in the same call.
      const all = await driver.look({ compact: !a.full, page: true });
      let hit = searchView(all, a.query, a.full ? { full: true } : { anyWords: false });
      if (!hit.found && !a.full) {
        const more = searchView(await driver.look({ compact: false, page: true }), a.query, { full: true, anyWords: false });
        // Found nowhere: said once, without {"full":true} (it was searched).
        hit = more.found ? { ...more, text: `(not in the compact view: found in the full view)\n${more.text}` } : searchView(all, a.query, { full: true, both: true });
      }
      return { text: await said(driver, session, all, driver.info.surface === "fiori" ? cutFull(hit.text) : hit.text) };
    }
    if (!id) {
      if (a.full) {
        const all = await driver.look({ compact: false });
        const whole = driver.info.surface === "fiori" ? cutFull(all) : all;
        return { text: await said(driver, session, whole, whole) };
      }
      const v = await driver.look({ compact: true });
      const all = rowControls(v);
      const what = a.rows !== undefined ? `"rows"` : `"cols"`;
      if (all.length !== 1)
        return {
          text: all.length
            ? `${what} needs "id": this screen has ${all.length} controls with rows (${all.map((c) => c.id).join(", ")}). Send it again with "id", e.g. ${JSON.stringify({ id: all[0]?.id, ...(a.rows !== undefined ? { rows: a.rows } : {}), ...(a.cols !== undefined ? { cols: a.cols } : {}) })}. The screen:`
            : `${what} reads a grid, table, tree or list, and this screen has none. The screen:`,
          screen: v,
        };
      id = all[0]?.id as string;
      notes.push(`(no "id" sent: ${id} is the only control with rows on this screen)`);
    }
    // A query in a grid, table control, tree or list: every row searched, not only those in view (view/rowsearch.ts).
    if (a.query !== undefined) {
      const searched = await searchControl(driver, id, a, notes);
      if (searched !== undefined) return { text: await said(driver, session, searched.view, searched.text) };
    }
    // Columns without rows: the rows from the first one on (a page of them; the answer says where it ends).
    const asked = a.rows !== undefined ? readRange(a.rows) : undefined;
    if (asked?.note) notes.push(asked.note);
    const range = asked ?? (a.cols !== undefined ? COLS_ONLY_ROWS : undefined);
    const named = a.cols !== undefined ? readCols(a.cols) : undefined;
    // "*": every column. SAP GUI scripting and Web GUI read it (view/rows.ts); any other reader gives every column it has
    // when asked for none.
    const every = allColumns(named);
    const cols = every && !everyColumnReader(driver.info) ? undefined : named;
    const options: LookOptions = { compact: !a.full, id, ...(range ? { rows: { from: range.from, to: range.to } } : {}), ...(cols?.length ? { cols } : {}) };
    const got = await driver.look(options).catch(async (e: unknown) => {
      // A window or the status bar by its id: agents read them so (bench 2026-12-05: "wnd[1]", "wnd[0]", "sbar" failed
      // as "no control", and the agent looked again). A window is the screen; the status bar, its line.
      const window = /^wnd\[\d+\]$/.test(id);
      const status = /^(?:wnd\[0\]\/)?sbar$/.test(id);
      if (!(e instanceof ActionError) || range || (!window && !status)) throw e;
      const v = await driver.look({ compact: !a.full });
      if (window) return v;
      return v.split("\n").find((l) => /^(?:wnd\[0\]\/)?sbar {2}status {2}/.test(l)) ?? "sbar  status  (empty: no message)";
    });
    // One control searched: its line, and the rows that hold the query. Every column of many rows is cut to what an answer holds.
    const searched = a.query !== undefined ? queryView(got, a.query, { full: true, read: !!range }) : got;
    const shown = every && range ? capRows(searched, id) : searched;
    return { text: await said(driver, session, got, notes.length ? `${notes.join("\n")}\n${shown}` : shown) };
  }

  /**
   * A query in a control with rows: its rows that hold it, among all of them (or among "rows"), read page by page
   * as a read of rows does. Undefined when the control has no rows (a dropdown, the menu bar): searched as a view.
   */
  async function searchControl(driver: Driver, id: string, a: ReadArgs, notes: string[]): Promise<{ text: string; view: string } | undefined> {
    const view = await driver.look({ compact: !a.full, id }).catch(() => undefined);
    if (view === undefined || !hasRows(view)) return undefined;
    let from = 0;
    let to = Number.MAX_SAFE_INTEGER;
    if (a.rows !== undefined) {
      const m = /^\s*(\d+)\s*(?:(?:-|to|\.\.|:)\s*(\d+))?\s*$/.exec(unquoted(a.rows.trim()));
      if (!m) throw new ActionError('"rows" is a range counted from 0, such as "120-180".');
      from = Number(m[1]);
      // "120" is row 120, as in a read of rows.
      to = m[2] === undefined ? from : Number(m[2]);
      if (to < from) [from, to] = [to, from];
    }
    const named = a.cols !== undefined ? readCols(a.cols) : undefined;
    const cols = allColumns(named) && !everyColumnReader(driver.info) ? undefined : named;
    // The screen's Position button, read only when rows are left and a term is on the key column (SAP-161).
    const position = async () => positionButton(await driver.look({ compact: false }));
    const r = await searchRows((f, t, c) => driver.look({ compact: !a.full, id, rows: { from: f, to: t }, ...(c?.length ? { cols: c } : {}) }), id, a.query ?? "", from, to, cols, { position });
    return { text: notes.length ? `${notes.join("\n")}\n${r.text}` : r.text, view };
  }

  /** Help answers kept per session, screen and control (SAP-24: SAP's documentation does not change under the agent; a session keeps its logon language). */
  const helpKept = new Map<string, string>();
  const HELP_KEPT_MAX = 200;

  /**
   * SAP's F1 help of `field`, or a report's documentation without one (session/help.ts), on SAP GUI by scripting and
   * Web GUI. Each step (the cursor, F1, Technical Information, the closing) goes through the guard as an action of
   * sap_act does: normalised, judged by the surface and decide on the screen as it is, refused as it would be. A step
   * rated a write is never sent, writes on or off: help is a read (sap_look is marked read-only). Steps are written in
   * the ledger (the driver's) and shown in the side panel; they are not the agent's actions, so neither its history nor
   * a recording keeps them. The windows' views are masked before their text is taken (SAP_MASK_FIELDS).
   */
  async function help(at: string | undefined, field: string | undefined): Promise<CallToolResult> {
    const { driver, info } = await attach(at);
    if (info.surface !== "webgui" && !(info.surface === "sapgui" && info.method !== "diag"))
      return fail(`help works on SAP GUI (scripting) and Web GUI screens; this is a ${info.surface === "sapgui" ? "SAP GUI session read by the network reader (SAP_GUI_METHOD=diag)" : info.surface === "fiori" ? "Fiori" : "Web Dynpro"} session.`);
    // Kept by the control's whole id on this screen of this session, and only where its help is its own (session/help.ts keptControl).
    const whole = await driver.look({ compact: false });
    const here = parseScreen(whole);
    const control = field === undefined ? "" : keptControl(whole, field);
    const keepable = control !== undefined;
    const key = [info.id, info.system, info.client, info.user, here.transaction, here.program, here.screen, control ?? ""].join("|");
    const kept = keepable ? helpKept.get(key) : undefined;
    if (kept !== undefined) return text(`${kept}\n(kept from an earlier ask on this system: nothing sent)`);
    const steps: HelpSteps = {
      full: async () => {
        const v = await driver.look({ compact: false });
        return masked.on ? masked.text(v) : v;
      },
      step: async (raw) => {
        const why = (e: unknown) => messageOf(e).split("\n")[0] ?? "";
        // Once the act ran, anything that fails after it failed with the step in SAP's hands.
        let acted = false;
        try {
          const action = normalizeAction(raw);
          const j = await judge(at, action, false, undefined, true);
          if ("refused" in j) {
            refusedOn(j.driver, action, String(j.refused));
            return { why: `Refused: ${j.refused}` };
          }
          if ("unsettled" in j && j.unsettled) return { why: `Not run: ${unsettledText(j.unsettled.why, "it", "ask again")}` };
          const { driver: d, info: on, assessment, verdict, screen } = j;
          // Help is a read: a step rated a write is not sent, whatever SAP_WRITE allows.
          const refused = !verdict.run ? verdict.refused : assessment.risk === "commit" ? `help sends no step that may write (${assessment.reason})` : undefined;
          if (refused) {
            tell(on, action, "refused", undefined, assessment.risk);
            refusedOn(d, action, refused, assessment.risk);
            return { why: `Refused: ${refused}` };
          }
          const acting = asJudged(j.action, assessment);
          try {
            await actAsJudged(d, acting, screen ?? "");
          } catch (e) {
            // NotRun: the screen moved before the act, nothing was sent. Any other error of the act may have reached SAP.
            return { why: why(e), sent: !(e instanceof NotRun) };
          }
          acted = true;
          tell(on, acting, "ran");
          if (stillWorking(await settled(d))) return { why: `SAP was still working on it after ${Math.round(busyWaitMs / 1000)} s`, sent: true };
          return undefined;
        } catch (e) {
          return { why: why(e), ...(acted ? { sent: true } : {}) };
        }
      },
      wait: (ms) => new Promise((r) => setTimeout(r, ms)),
      // SAP GUI sends a key to the session's active window, which need not be the one in front (an amodal window).
      ...(driver.activeWindow ? { front: driver.activeWindow.bind(driver) } : {}),
      // SAP GUI's windows outside the session (the Performance Assistant): the help names the one its step opened, and
      // closes it again with its x's Windows message (WM_SYSCOMMAND SC_CLOSE), not a step through the guard. The x
      // raises the window's close event in the ABAP program that owns it: of the Performance Assistant SAP's help, which
      // writes nothing and hides it. Only a window with its title is closed (session/help.ts, and the host checks it too);
      // any other, whose program is the application's, is named and left open.
      ...(driver.outsideWindows ? { outside: driver.outsideWindows.bind(driver) } : {}),
      ...(driver.closeOutside ? { closeOutside: driver.closeOutside.bind(driver) } : {}),
    };
    const r = field === undefined ? await screenHelp(steps) : await fieldHelp(steps, field);
    if (!r.closed) {
      // Something the help opened is still in front: the agent sees the screen as it is, and acts on it first.
      const now = await driver.look({ compact: true }).catch(() => undefined);
      return fail(now === undefined ? r.text : await said(driver, info.id, now, `${r.text}\n\n${views.present(info.id, now, true)}`));
    }
    if (r.keep && keepable) {
      if (helpKept.size >= HELP_KEPT_MAX) helpKept.delete(helpKept.keys().next().value as string);
      helpKept.set(key, r.text);
    }
    return text(r.text);
  }

  return { look, part };
}

/** What `lookTool` gives. */
export type LookTool = ReturnType<typeof lookTool>;
