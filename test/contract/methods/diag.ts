/**
 * DIAG (the network reader): the scenario's screens as SAP sends them
 * (synthetic DIAG messages, test/surfaces/diag/decoder/build.ts), decoded by the real decoder,
 * read and acted on by the real DIAG driver. What stands in for SAP GUI is a
 * fake input host that logs each input (a click at a point, typed text, a
 * key); on Enter the fake SAP takes the values SAP GUI held as typed and
 * answers with the next screen.
 */
import { DiagDecoder } from "../../../src/surfaces/diag/decoder/decoder.js";
import type { DiagScreen } from "../../../src/surfaces/diag/decoder/index.js";
import { DiagDriver } from "../../../src/surfaces/diag/index.js";
import { Traffic } from "../../../src/surfaces/diag/traffic.js";
import { areaLevel, areaName, areaSize, elem, elementList, END, idItem, keys, message, RESET, screenHead, sessionInfo, tableControl, title, windowStart } from "../../surfaces/diag/decoder/build.js";
import type { MethodFixture, Opened } from "../contract.js";
import type { Items, Place, Scenario } from "../scenario.js";

/** Where the fake SAP GUI window's screen area is, in pixels (as the input host reports it). */
export const AREA: [number, number, number, number] = [8, 128, 1264, 571];
export const SIZE = { rows: 20, cols: 100 };
const PROGRAM = "SAPMV45A";
/** The filter field above the filtered items. */
export const FILTER = "RV45A-MATFI";

const items = (t: Items, row: number, name: string) => [
  RESET,
  areaLevel(5, row, 1, 60, t.rows.length + 2),
  areaName(name, PROGRAM, "4001"),
  ...tableControl({ program: PROGRAM, name, title: t.title, columns: t.names.map((n, i) => ({ name: n, title: t.columns[i] ?? n, width: 12, etype: 131 })), rows: t.rows.map((values) => ({ values })) }),
];

/** The bytes of one screen of the scenario, as SAP sends it. `typed`: values SAP got with the Enter. */
export function frame(s: Scenario, at: Place | "after", typed: Record<string, string> = {}, cursor?: { row: number; col: number }): Buffer {
  const lang = idItem(0x04, 0x1b, s.language === "DE" ? "D" : "E");
  const fkeys = keys(4, [
    [0, "Enter"],
    [3, s.language === "DE" ? "Zurück" : "Back"],
    [11, s.language === "DE" ? "Sichern" : "Save"],
    [12, s.language === "DE" ? "Abbrechen" : "Cancel"],
  ]);
  const at0 = (focus?: { row: number; col: number }) => (focus ? [idItem(0x09, 0x0b, [1, 0, focus.row, 0, focus.col, 0, 0, 0, 0, 0])] : []);
  if (at === "entry" || at === "after") {
    const f = s.entry.field;
    const value = at === "after" ? s.entry.value : (typed[f.name] ?? "");
    const head = screenHead({ tcode: at === "after" ? "VA02" : s.transaction, program: PROGRAM, dynpro: "0102", title: at === "after" ? s.popup.after : s.entry.title, ...SIZE });
    return message([...head, lang, fkeys, RESET, elementList(elem.label(2, 1, f.label), elem.field(2, 20, value, { width: 10 }), elem.name(2, 20, f.name)), ...at0(cursor ?? { row: 2, col: 20 }), END]);
  }
  if (at === "display") {
    const head = screenHead({ tcode: s.transaction, program: PROGRAM, dynpro: "4001", title: s.display.title, ...SIZE });
    const fields = s.display.header.flatMap((f, i) => [elem.label(2 + i, 1, f.label), elem.field(2 + i, 20, f.value, { width: 16, output: true }), elem.name(2 + i, 20, f.name)]);
    return message([...head, lang, fkeys, RESET, elementList(...fields), ...items(s.display.items, 8, "TC_ITEMS"), sessionInfo(0x0b, `${s.display.status.type}: ${s.display.status.text}`), END]);
  }
  if (at === "filtered") {
    // The filter on top of the list: an input field, then the rows it leaves.
    const head = screenHead({ tcode: "VA05", program: PROGRAM, dynpro: "4001", title: s.filtered.title, ...SIZE });
    const filter = elementList(elem.label(2, 1, s.filtered.columns[1] ?? ""), elem.field(2, 20, typed[FILTER] ?? "M-02", { width: 18 }), elem.name(2, 20, FILTER));
    return message([...head, lang, fkeys, RESET, filter, ...items(s.filtered, 4, "TC_FILTERED"), END]);
  }
  // Back from a changed order: the main window, then the popup that asks whether to save.
  const head = screenHead({ tcode: "VA02", program: PROGRAM, dynpro: "4001", title: s.popup.behind, ...SIZE });
  const ref = s.display.header[2];
  return message([
    ...head,
    lang,
    fkeys,
    RESET,
    elementList(elem.label(2, 1, ref?.label ?? ""), elem.field(2, 20, "PO-1", { width: 16 }), elem.name(2, 20, ref?.name ?? "")),
    windowStart({ index: 1, row: 4, col: 20, rows: 8, cols: 50 }),
    areaSize(8, 50),
    sessionInfo(0x0d, "SAPLSPO1".padEnd(40)),
    sessionInfo(0x0e, "0100"),
    title(s.popup.title),
    RESET,
    elementList(
      ...s.popup.lines.flatMap((l, i) => [elem.field(1 + i, 2, l, { width: 45, output: true }), elem.name(1 + i, 2, `SPOP-TEXTLINE${i + 1}`)]),
      elem.button(5, 2, s.popup.yes, "OPT1"),
      elem.button(5, 14, s.popup.no, "OPT2"),
      elem.button(5, 26, s.popup.cancel, "CANC"),
    ),
    END,
  ]);
}

export function decode(bytes: Buffer): DiagScreen {
  const d = new DiagDecoder();
  d.push(1, bytes);
  const s = d.screen();
  if (!s) throw new Error("the decoder gave no screen");
  return s;
}

/** Traffic in which SAP answers a request the fake SAP marked as answered, at once. */
class Answering extends Traffic {
  answered = false;
  override async wait(...args: Parameters<Traffic["wait"]>): ReturnType<Traffic["wait"]> {
    if (!this.answered) return super.wait(...args);
    this.answered = false;
    return { requested: true, answered: true, closed: false, requests: 1, start: 1, sap: 1, settle: 0 };
  }
}

/** The fake SAP and SAP GUI of one DIAG session. */
export class DiagWorld {
  place: Place | "after";
  current: DiagScreen;
  /** Every input the input host was asked for (clicks, typed text, keys), in order. */
  inputs: Record<string, unknown>[] = [];
  readonly traffic = new Answering();
  readonly conn: { n: number; target: { host: string; service: string }; decoder: { screen: () => DiagScreen; screens: () => Map<number, DiagScreen> }; open: boolean; traffic: Traffic; steps: Map<number, number>; typed: Map<number, { name: string; value: string }[]> };
  constructor(
    readonly s: Scenario,
    at: Place,
  ) {
    this.place = at;
    this.current = decode(frame(s, at));
    this.conn = { n: 0, target: { host: "h", service: "3200" }, decoder: { screen: () => this.current, screens: () => new Map([[0, this.current]]) }, open: true, traffic: this.traffic, steps: new Map([[0, 1]]), typed: new Map() };
  }

  /** SAP sends the next screen. */
  show(at: Place | "after", typed: Record<string, string> = {}): void {
    this.place = at;
    this.current = decode(frame(this.s, at, typed));
    this.conn.steps.set(0, (this.conn.steps.get(0) ?? 0) + 1);
  }

  /** What SAP does with a key or a button SAP GUI sends (with the values typed on the screen). */
  private send(vk: number | undefined, fcode: string | undefined): void {
    const typed = Object.fromEntries((this.conn.typed.get(0) ?? []).map((t) => [t.name, t.value]));
    this.traffic.answered = true;
    if (this.place === "entry" && vk === 0) {
      if ((typed[this.s.entry.field.name] ?? "").trim() === this.s.entry.value) this.show("display");
      else this.show("entry", typed);
    } else if (this.place === "filtered" && vk === 0) this.show("filtered", typed);
    else if (this.place === "popup" && fcode === "OPT2") this.show("after");
    else this.traffic.answered = false;
  }

  /** The input host; `before` may refuse a request first, as the real one does (a popup it was not told of). */
  host(before?: (op: string, params: Record<string, unknown>) => void) {
    return {
      request: async <T>(op: string, params: Record<string, unknown> = {}): Promise<T> => {
        before?.(op, params);
        const title = this.current.windows[0]?.title ?? "";
        if (op === "windows") return { windows: [{ hwnd: 1, kind: "session", title, foreground: true }] } as T;
        if (op === "area") return { windows: [{ hwnd: 1, kind: "session", title, area: AREA, controls: [] }] } as T;
        if (op === "valueset") return { entries: [] } as T;
        if (op === "act") {
          const step = params.action as Record<string, unknown>;
          this.inputs.push(step);
          if (step.do === "key") this.send(Number(step.key), undefined);
          if (step.do === "click") {
            // A click on one of the popup's buttons: the button at that point.
            const b = this.buttonAt(Number(step.x), Number(step.y));
            if (b) this.send(undefined, b);
          }
        }
        return {} as T;
      },
      close() {},
    };
  }

  /** The function code of the popup's button a click hit: the one whose cells hold the click's column. */
  private buttonAt(x: number, _y: number): string | undefined {
    const w = this.current.windows[1];
    if (!w) return undefined;
    const col = Math.floor((x - AREA[0]) / (AREA[2] / SIZE.cols)) - (w.position?.col ?? 0);
    return w.elements.find((e) => e.kind === "button" && col >= e.col && col < e.col + e.text.trim().length + 4)?.fcode;
  }
}

export async function openDiag(s: Scenario, at: Place, before?: (op: string, params: Record<string, unknown>) => void): Promise<Opened & { world: DiagWorld }> {
  const world = new DiagWorld(s, at);
  const driver = new DiagDriver({ id: "sapgui:diag:0:0", surface: "sapgui", method: "diag", where: "DIAG synthetic" } as never, world.conn as never, 0, world.host(before) as never, { bound: new Map(), live: () => true, env: { SAP_DIAG_REQUEST_MS: "50" } } as never);
  return { driver, world, sent: () => world.inputs, close: () => driver.close() };
}

export const diag: MethodFixture = {
  method: "diag",
  title: "DIAG (network reader)",
  open: openDiag,
  ids: (s) => ({
    field: (key) => s.display.header.find((f) => f.key === key)?.name ?? key,
    entry: s.entry.field.name,
    table: "TC_ITEMS",
    filtered: "TC_FILTERED",
  }),
  differences: {},
};
