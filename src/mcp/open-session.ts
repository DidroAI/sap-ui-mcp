/**
 * Opens a new session of the user's (`newSession`, `/o`), and checks that it is of the same logon.
 */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { type NormalizedAction } from "../guard/action.js";
import { popupPart, shortNote } from "../act/batch.js";
import { fail, reasonOf, text } from "./answers.js";
import { currentTcode, sessionRefusal, tcodeOf } from "../guard/guard.js";
import { lockDesktopOpen } from "../surfaces/sapgui/open-lock.js";
import { type Driver, type SessionInfo } from "../core/types.js";
import { parseScreen } from "../view/screen.js";
import { codeOf } from "../view/code.js";
import { screenOf, withData } from "./structured.js";
import { originOf } from "./texts.js";
import type { ServerState } from "./server-state.js";

export function sessionOpener(shared: ServerState) {
  const { views, data, ranOn, registry, runWithHistory, recorder, codeLine, policy, actShown, fingerprint, said, pollMs } = shared;
  function desktopLogon(s: SessionInfo): string | undefined {
    return /^(sapgui:.*\/con\[\d+\])\/ses\[\d+\]$/i.exec(s.id)?.[1]
      ?? /^(sapgui:diag:\d+):\d+$/.exec(s.id)?.[1];
  }

  function sessionLimitShown(view: string): boolean {
    const message = /maximum number of (?:sap gui |gui )?sessions|maximale anzahl.*modi|nombre maximal de sessions/i;
    return message.test(popupPart(view)) || view.split("\n").some(line => /^(?:(?:wnd\[0\]\/)?sbar\s+status|STATUS [IEWA]:)/i.test(line) && message.test(line));
  }

  /** The session a "/o" opened, by the session it was sent from: newSession's actions run there (openRequestedSession). */
  const openedFrom = new Map<string, string>();

  /** `agent`: the CLI agent whose active session the new one becomes (ServerOptions `agents`); undefined: the shared one. */
  async function openSession(d: Driver, action: NormalizedAction, risk?: string, agent?: string): Promise<CallToolResult> {
    const source = d.info;
    const logon = desktopLogon(source);
    if (source.surface === "sapgui" && !logon) return fail("Cannot identify this SAP GUI logon. List sessions with sap_sessions.");
    const release = logon ? await lockDesktopOpen() : undefined;
    /** What the okcode did, once it was sent. */
    let ran: string | undefined;
    const limitResult = (v: string, ran: number) => {
      const next = source.surface === "webgui"
        ? "Use a separate tab opened from the system’s normal Web GUI start URL, then list sap_sessions and verify its ID."
        : "Use another available session or logon.";
      const msg = `SAP reports a session limit on this logon. Source: ${source.id}. Dismiss any information popup before continuing there. Do not repeat /o while this message is shown. ${next}`;
      return withData(fail(`${msg}\n\n${views.present(source.id, v, true)}`), data(() => ({ ...ranOn(v), ran, sessionOpen: { source: source.id, outcome: "limit" } })));
    };
    try {
      const before = await registry.discover();
      if (!before.sessions.some(s => s.id === source.id)) return fail("The source session could not be verified. Call sap_sessions before opening another.");
      const existing = new Set(before.sessions.map(s => s.id));
      const transaction = tcodeOf(action)?.toUpperCase();
      const initialView = await d.look({ compact: true });
      if (sessionLimitShown(initialView)) return limitResult(initialView, 0);
      const { note, entry } = await runWithHistory(source.id, action, () => recorder.act(d, action, risk, () => d.act(action)));
      const done = shortNote(note);
      ran = done;
      const line = codeLine() ? `\ncode: ${codeOf(action)}` : "";
      const afterCommand = await d.look({ compact: true });
      entry.outcome = screenOf(afterCommand);
      if (sessionLimitShown(afterCommand)) return limitResult(afterCommand, 1);
      const seenChildren = new Set<string>();
      for (let i = 0; i < 10; i++) {
        const candidates = (await registry.discover()).sessions.filter(s =>
          !existing.has(s.id) && s.surface === source.surface && s.method === source.method &&
          (logon ? desktopLogon(s) === logon : s.openerSession === source.id)
        );
        const previouslySeen = seenChildren.size > 0;
        for (const candidate of candidates) seenChildren.add(candidate.id);
        if (seenChildren.size > 1) break;
        const child = candidates[0];
        // A second desktop discovery catches windows that appeared in successive reads.
        if (child && (!logon || previouslySeen) && transaction && currentTcode(child) === transaction) {
          const { driver, info } = await registry.session(child.id);
          const sameIdentity = (["system", "client", "user"] as const).every(key =>
            !source[key] || source[key]?.toUpperCase() === info[key]?.toUpperCase()
          );
          if (sameIdentity && info.surface === source.surface && info.method === source.method &&
              currentTcode(info) === transaction && !sessionRefusal(policy, info)) {
            if (logon) {
              const current = await d.look({ compact: true });
              if (sessionLimitShown(current)) return limitResult(current, 1);
              const status = parseScreen(current).status;
              if (popupPart(current) || (status?.type && ["E", "A", "X"].includes(status.type))) {
                return fail(`SAP shows a popup or error on the source. Could not verify which session opened. Inspect "${source.id}" and list sap_sessions.\n${current}`);
              }
            }
            const v = await driver.look({ compact: true });
            registry.use(child.id, agent);
            openedFrom.set(source.id, child.id);
            actShown.set(child.id, fingerprint(v));
            const msg = `${done}\nA new session opened (${child.where}); it is now the active one. To work in both, pass its id, session "${child.id}" for this one and "${source.id}" for the one before.${line}\n\n${views.present(child.id, v, true)}`;
            return withData(text(await said(driver, child.id, v, msg)), data(() => ({ ...ranOn(v), sessionOpen: { source: source.id, child: child.id, outcome: "opened" } })));
          }
        }
        await new Promise(r => setTimeout(r, pollMs ?? 500));
      }
      const v = await d.look({ compact: true });
      if (sessionLimitShown(v)) return limitResult(v, 1);
      const ambiguous = seenChildren.size > 1;
      const why = ambiguous ? "Several new sessions match this logon or opener."
        : "Could not verify a new session at the requested transaction within 5 s.";
      const msg = `${done}\n${why} This is still the previous session. Source: ${source.id}. List sap_sessions before retrying.${line}\n\n${views.present(source.id, v, true)}`;
      return withData(fail(msg), data(() => ({ ...ranOn(v), sessionOpen: { source: source.id, outcome: ambiguous ? "ambiguous" : "timeout" } })));
    } catch (e) {
      if (ran === undefined) throw e;
      // It was sent: another /o would open one more session.
      return withData(
        fail(`${ran}\nIt ran, but what it opened could not be read (${reasonOf(e)}). A new session may be open: list sap_sessions before you send it again. Source: ${source.id}.`),
        data(() => ({ ran: 1, total: 1, screen: {}, sessionOpen: { source: source.id, outcome: "needs_attention" } })),
      );
    } finally {
      await release?.();
    }
  }

  function sameWebGuiLogon(expected: SessionInfo, actual: SessionInfo): boolean {
    return actual.surface === "webgui" && originOf(expected) === originOf(actual) &&
      (["system", "client", "user"] as const).every(k => !expected[k] || expected[k]?.toUpperCase() === actual[k]?.toUpperCase());
  }
  const changedTab = "The new tab's Web GUI origin or SAP logon changed. Verify its identity before continuing.";

  return { openedFrom, openSession, sameWebGuiLogon, changedTab };
}

/** What `sessionOpener` gives. */
export type SessionOpener = ReturnType<typeof sessionOpener>;
