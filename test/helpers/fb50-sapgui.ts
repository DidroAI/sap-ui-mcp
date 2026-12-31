/**
 * FB50 on the SAP GUI surface over a fake host, in a few controls (SAP-256): Post answers a warning first, the Enter
 * that acknowledges it posts. Synthetic values, no SAP data.
 */
import type { Control, Screen, Transport } from "../../src/surfaces/sapgui/facts.js";
import { HostError } from "../../src/surfaces/sapgui/host.js";
import { sapguiSurface } from "../../src/surfaces/sapgui/index.js";

const ctl = (id: string, type: string, text = "", extra: Partial<Control> = {}): Control => ({ id, type, name: id.slice(id.lastIndexOf("/") + 1), text, tip: "", ...extra });
export const SES = "/app/con[0]/ses[0]";
export const DATE = "wnd[0]/usr/ctxtACGL_HEAD-BLDAT";
export const TEXT = "wnd[0]/usr/txtACGL_HEAD-BKTXT";
export const AMOUNT = "wnd[0]/usr/txtACGL_ITEM-WRBTR";
export const WARNING = "G/L account 476000 is relevant to tax; check code";
export const posted = (n: number) => `Document ${100000104 + n} was posted in company code 1000`;

/**
 * FB50 as the bench met it. Post (Ctrl+S) with a date answers a warning the first time; the Enter that acknowledges it
 * posts and comes back to the entry screen, empty, with "S: Document … was posted" (`followUp`: to another screen,
 * 0100, that has the date field too). Post or Enter without a date: "E: Enter valid date". Enter on a filled screen
 * with no warning pending: "S: Line items are complete" (a message that says no save).
 */
export function fb50(write: "on" | "off", followUp = false) {
  const s = { date: "", text: "", amount: "", pending: false, screen: "1001", type: "", message: "", posted: [] as string[] };
  const log: string[] = [];
  const say = (type: string, message: string) => {
    s.type = type;
    s.message = message;
  };
  const scr = (): Screen => ({
    transaction: "FB50",
    program: "SAPMF05A",
    screen: s.screen,
    system: "ABA",
    client: "800",
    language: "EN",
    activeWindow: "wnd[0]",
    focus: DATE,
    windows: [
      {
        id: "wnd[0]",
        title: s.screen === "1001" ? "Enter G/L Account Document: Company Code 1000" : "Enter G/L Account Document",
        controls: [
          ctl("wnd[0]", "GuiMainWindow", "Enter G/L Account Document"),
          ctl("wnd[0]/tbar[0]/okcd", "GuiOkCodeField", "", { changeable: true }),
          ctl("wnd[0]/tbar[0]/btn[0]", "GuiButton", "", { tip: "Enter   (Enter)" }),
          ctl("wnd[0]/tbar[0]/btn[11]", "GuiButton", "", { tip: "Post   (Ctrl+S)" }),
          ctl("wnd[0]/tbar[0]/btn[3]", "GuiButton", "", { tip: "Back   (F3)" }),
          ctl(DATE, "GuiCTextField", s.date, { label: "Document Date", changeable: true }),
          ...(s.screen === "1001"
            ? [ctl(TEXT, "GuiTextField", s.text, { label: "Doc.Header Text", changeable: !s.pending }), ctl(AMOUNT, "GuiTextField", s.amount, { label: "Amount", changeable: !s.pending })]
            : []),
          ctl("wnd[0]/sbar", "GuiStatusbar", s.message, { messageType: s.type }),
        ],
      },
    ],
  });
  const host: Transport = {
    async request<T>(op: string, params: Record<string, unknown> = {}): Promise<T> {
      if (op === "act") {
        const a = params.action as Record<string, unknown>;
        const key = a.do === "key" ? Number(a.key) : undefined;
        log.push(a.do === "key" ? `key ${String(a.key)}` : `${String(a.do)} ${String(a.id ?? "").slice(String(a.id ?? "").lastIndexOf("/") + 1)}`);
        if (a.do === "set") {
          const id = String(a.id);
          if (id.endsWith("BLDAT")) s.date = String(a.value);
          else if (id.endsWith("BKTXT")) s.text = String(a.value);
          else if (id.endsWith("WRBTR")) s.amount = String(a.value);
          return { done: true } as T;
        }
        if (key === 11 || (key === 0 && s.pending)) {
          if (!s.date) say("E", "Enter valid date");
          else if (!s.pending && key === 11) {
            s.pending = true;
            say("W", WARNING);
          } else {
            s.posted.push(String(100000104 + s.posted.length));
            Object.assign(s, { date: "", text: "", amount: "", pending: false, screen: followUp ? "0100" : "1001" });
            say("S", posted(s.posted.length - 1));
          }
        } else if (key === 0) {
          if (!s.date) say("E", "Enter valid date");
          else if (s.amount) say("S", "Line items are complete");
          else say("", "");
        } else say("", "");
        return { done: true } as T;
      }
      if (op === "screen") return scr() as T;
      if (op === "info")
        return { id: SES, busy: false, system: "ABA", client: "800", transaction: "FB50", program: "SAPMF05A", screen: s.screen, sessionNumber: 1, activeWindow: "wnd[0]", windows: [{ id: "wnd[0]", title: "Enter G/L Account Document" }] } as T;
      if (op === "sessions") return { active: SES, connections: [{ id: "/app/con[0]", description: "DEM", disabledByServer: false, sessions: [{ id: SES, busy: false, system: "ABA", client: "800", transaction: "FB50", sessionNumber: 1 }] }] } as T;
      if (op === "describe") return { found: false } as T;
      throw new HostError(`UNKNOWN_OP: ${op}`);
    },
    close() {},
  };
  const surface = sapguiSurface({ SAP_WRITE: write }, { platform: "win32", transport: host, watchTransport: host });
  return { s, log, surface, write };
}

/** Where a person left FB50: the document typed, Post pressed, SAP's warning on screen, nothing posted yet. */
export function atWarning(w: ReturnType<typeof fb50>): void {
  Object.assign(w.s, { date: "24.12.2026", text: "SYNTH-01", amount: "236,80", pending: true, type: "W", message: WARNING });
}
