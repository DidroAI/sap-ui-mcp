/**
 * Windows scripting: the real SAP GUI driver (src/surfaces/sapgui) over a fake of the
 * PowerShell host, which answers with the facts SAP GUI scripting would give
 * (src/surfaces/sapgui/facts.ts) for the scenario's screens, and moves between them
 * as SAP would on Enter and on a popup's answer.
 */
import type { Control, Screen, SessionFacts, SessionsFacts, Transport } from "../../../src/surfaces/sapgui/facts.js";
import { HostError } from "../../../src/surfaces/sapgui/host.js";
import { sapguiSurface } from "../../../src/surfaces/sapgui/index.js";
import type { MethodFixture, Opened } from "../contract.js";
import type { Field, Items, Place, Scenario } from "../scenario.js";

export const SESSION = "/app/con[0]/ses[0]";
const btn = (n: number, tip: string): Control => ({ id: `wnd[0]/tbar[0]/btn[${n}]`, type: "GuiButton", name: `btn[${n}]`, text: "", tip, changeable: true });
const TOOLBAR: Control[] = [
  { id: "wnd[0]/tbar[0]/okcd", type: "GuiOkCodeField", name: "okcd", changeable: true },
  btn(0, "Enter   (Enter)"),
  btn(11, "Save   (Ctrl+S)"),
  btn(3, "Back   (F3)"),
  btn(12, "Cancel   (F12)"),
];
const status = (type: string, text: string): Control => ({ id: "wnd[0]/sbar", type: "GuiStatusbar", name: "sbar", text, messageType: type });
const field = (f: Field, prefix = "txt"): Control => ({ id: `wnd[0]/usr/${prefix}${f.name}`, type: prefix === "ctxt" ? "GuiCTextField" : "GuiTextField", name: f.name, text: f.value, label: f.label, changeable: f.editable === true });

/** A table control of the items, as SAP GUI scripting reads one: its line, then a cell per column and row. */
function tableControl(items: Items): Control[] {
  const table = `wnd[0]/usr/tblSAPMV45ATCTRL_U_ERF_AUFTRAG`;
  const out: Control[] = [{ id: table, type: "GuiTableControl", name: "SAPMV45ATCTRL_U_ERF_AUFTRAG", rowCount: items.rows.length, visibleRowCount: items.rows.length, columns: items.columns }];
  items.rows.forEach((row, r) => row.forEach((v, c) => out.push({ id: `${table}/txt${items.names[c]}[${c},${r}]`, type: "GuiTextField", name: items.names[c] ?? "", text: v, changeable: false })));
  return out;
}

/** An ALV grid of the items: what a filter leaves is all SAP GUI gives (the grid's row count is the filtered one). */
function grid(items: Items): Control[] {
  return [
    { id: "wnd[0]/usr/cntlGRID1", type: "GuiCustomControl", name: "GRID1" },
    { id: "wnd[0]/usr/cntlGRID1/shellcont", type: "GuiContainerShell", name: "shellcont" },
    {
      id: "wnd[0]/usr/cntlGRID1/shellcont/shell",
      type: "GuiShell",
      name: "shell",
      sub: "GridView",
      grid: { cols: items.names.map((n) => n.split("-")[1] ?? n), titles: items.columns, rowCount: items.rows.length, rows: items.rows },
    },
  ];
}

const win = (id: string, title: string, controls: Control[]) => ({ id, title, controls: [{ id, type: id === "wnd[0]" ? "GuiMainWindow" : "GuiModalWindow", name: id, text: title }, ...controls] });

/** The fake SAP GUI of one session: what the host reads, and what SAP does with the actions it is sent. */
export class SapGuiWorld {
  place: Place | "after";
  /** What was typed on the screen on show, by control id. */
  typed = new Map<string, string>();
  message: [string, string] = ["", ""];
  sent: Record<string, unknown>[] = [];
  /** The session is gone (closed by the user): every request about it fails as the host's does. */
  closed = false;
  constructor(
    readonly s: Scenario,
    at: Place,
  ) {
    this.place = at;
  }

  screen(): Screen {
    const s = this.s;
    const head = { system: "DEM", client: "100", language: s.language, activeWindow: "wnd[0]" };
    const typed = (c: Control): Control => (this.typed.has(c.id) ? { ...c, text: this.typed.get(c.id) as string } : c);
    if (this.place === "entry")
      return { ...head, transaction: s.transaction, program: "SAPMV45A", screen: "102", focus: `wnd[0]/usr/ctxt${s.entry.field.name}`, windows: [win("wnd[0]", s.entry.title, [...TOOLBAR, typed(field(s.entry.field, "ctxt")), status(...this.message)])] };
    if (this.place === "display")
      return { ...head, transaction: s.transaction, program: "SAPMV45A", screen: "4001", windows: [win("wnd[0]", s.display.title, [...TOOLBAR, ...s.display.header.map((f) => field(f)), ...tableControl(s.display.items), status(s.display.status.type, s.display.status.text)])] };
    if (this.place === "filtered")
      return { ...head, transaction: "VA05", program: "SAPLSLVC_FULLSCREEN", screen: "500", windows: [win("wnd[0]", s.filtered.title, [...TOOLBAR, ...grid(s.filtered), status("", "")])] };
    if (this.place === "after")
      return { ...head, transaction: "VA02", program: "SAPMV45A", screen: "102", windows: [win("wnd[0]", s.popup.after, [...TOOLBAR, field({ ...s.entry.field, value: "4711" }, "ctxt"), status("", "")])] };
    // Back from a changed order: SAP asks whether to save (POPUP_TO_CONFIRM).
    const line = (n: number, text: string): Control => ({ id: `wnd[1]/usr/txtSPOP-TEXTLINE${n}`, type: "GuiTextField", name: `SPOP-TEXTLINE${n}`, text, changeable: false });
    const answer = (name: string, text: string, tip = ""): Control => ({ id: `wnd[1]/usr/btn${name}`, type: "GuiButton", name, text, tip, changeable: true });
    return {
      ...head,
      transaction: "VA02",
      program: "SAPLSPO1",
      screen: "100",
      activeWindow: "wnd[1]",
      windows: [
        win("wnd[0]", s.popup.behind, [...TOOLBAR, { id: "wnd[0]/usr/txtVBAK-BSTNK", type: "GuiTextField", name: "VBAK-BSTNK", text: "PO-1", label: s.display.header[2]?.label ?? "", changeable: true }, status("", "")]),
        win("wnd[1]", s.popup.title, [...s.popup.lines.map((l, i) => line(i + 1, l)), answer("SPOP-OPTION1", s.popup.yes), answer("SPOP-OPTION2", s.popup.no), answer("SPOP-OPTION_CAN", s.popup.cancel, "Cancel   (F12)")]),
      ],
    };
  }

  info(): SessionFacts {
    const sc = this.screen();
    return { id: SESSION, busy: false, system: "DEM", client: "100", user: "TESTER", transaction: sc.transaction, program: sc.program, screen: sc.screen, sessionNumber: 1, language: this.s.language, activeWindow: sc.activeWindow ?? "wnd[0]", windows: sc.windows.map((w) => ({ id: w.id, title: w.title })) };
  }

  /** What SAP does with an action the host sends. */
  act(a: Record<string, unknown>): void {
    this.sent.push(a);
    if (a.do === "set" && typeof a.id === "string") this.typed.set(a.id, String(a.value ?? ""));
    const enter = (a.do === "key" && a.key === 0) || (a.do === "press" && a.id === "wnd[0]/tbar[0]/btn[0]");
    if (enter && this.place === "entry") {
      const v = this.typed.get(`wnd[0]/usr/ctxt${this.s.entry.field.name}`) ?? "";
      if (v === this.s.entry.value) {
        this.place = "display";
        this.typed.clear();
      } else this.message = ["E", "Fill in all required entry fields"];
    }
    if (this.place === "popup" && a.do === "press" && a.id === "wnd[1]/usr/btnSPOP-OPTION2") this.place = "after";
  }

  transport(): Transport {
    return {
      request: async <T>(op: string, params: Record<string, unknown> = {}): Promise<T> => {
        if (op === "sessions") {
          const all: SessionsFacts = { active: this.closed ? "" : SESSION, connections: [{ id: "/app/con[0]", description: "DEM synthetic", disabledByServer: false, sessions: this.closed ? [] : [this.info()] }] };
          return all as T;
        }
        if (this.closed || params.session !== SESSION) throw new HostError(`NO_SESSION: session ${String(params.session)} is closed`);
        if (op === "info") return this.info() as T;
        if (op === "screen") return structuredClone(this.screen()) as T;
        if (op === "describe") return { found: false } as T;
        if (op === "act") {
          this.act(params.action as Record<string, unknown>);
          return { done: true } as T;
        }
        if (op === "screenshot") return { png: Buffer.from("PNG").toString("base64") } as T;
        throw new HostError(`UNKNOWN_OP: ${op}`);
      },
      close() {},
    };
  }
}

export async function openSapGui(s: Scenario, at: Place): Promise<Opened & { world: SapGuiWorld }> {
  const world = new SapGuiWorld(s, at);
  const surface = sapguiSurface({}, { platform: "win32", transport: world.transport() });
  const [info] = await surface.discover();
  if (!info) throw new Error("the fake SAP GUI has no session");
  const driver = await surface.open(info);
  return { driver, world, sent: () => world.sent, close: () => driver.close() };
}

export const sapgui: MethodFixture = {
  method: "sapgui",
  title: "Windows scripting (fake COM)",
  open: openSapGui,
  ids: (s) => ({
    field: (key) => `wnd[0]/usr/txt${s.display.header.find((f) => f.key === key)?.name ?? key}`,
    entry: `wnd[0]/usr/ctxt${s.entry.field.name}`,
    table: "wnd[0]/usr/tblSAPMV45ATCTRL_U_ERF_AUFTRAG",
    filtered: "wnd[0]/usr/cntlGRID1/shellcont/shell",
  }),
  differences: {},
};
