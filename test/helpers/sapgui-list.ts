/**
 * A classic list of test/fixtures/lists.ts on the SAP GUI surface: the host scrolls it as SAP GUI does (its
 * scrollbar counts the lines below the title rows, from 0 to the last page) and records every step sent.
 * F2 is "Post" or "Choose" in the main window's application toolbar: a double-click on a line is F2.
 */
import type { Control, Screen, Transport } from "../../src/surfaces/sapgui/facts.js";
import { HostError } from "../../src/surfaces/sapgui/host.js";
import { sapguiSurface } from "../../src/surfaces/sapgui/index.js";
import type { ListFixture } from "../fixtures/lists.js";

const AREA = "wnd[0]/usr";

const ctl = (id: string, type: string, text = "", extra: Partial<Control> = {}): Control => ({ id, type, name: id.slice(id.lastIndexOf("/") + 1), text, tip: "", ...extra });

/** The cells of a fixture line ("a {1} | b {12}") at screen row r. A cell "[ ]" or "[x]" is a checkbox (chk). */
function cells(text: string, r: number): Control[] {
  if (!text) return [];
  return text.split(" | ").map((cell) => {
    const m = /^(.*) \{(\d+)\}$/.exec(cell);
    const t = m?.[1] ?? cell;
    const c = m?.[2] ?? "1";
    if (/^\[[ x]\]$/.test(t)) return ctl(`${AREA}/chk[${c},${r}]`, "GuiCheckBox", "", { changeable: true, selected: t === "[x]" });
    return ctl(`${AREA}/lbl[${c},${r}]`, "GuiLabel", t);
  });
}

export interface ListHost {
  f: ListFixture;
  /** The first line below the title rows on the screen (SAP's scrollbar). */
  pos: number;
  /** Every step sent but the scrolls. */
  acts: { do: string; id?: string; to?: unknown; value?: unknown }[];
  /** The scrolls sent, by line. */
  scrolls: number[];
  /** Screen reads so far (FBL5N's page size is one off after the first). */
  reads: number;
}

/** The list as SAP GUI scripting reads it, scrolled to `h.pos`. */
export function listScreen(h: ListHost, f2: "Post" | "Choose"): Screen {
  const f = h.f;
  const controls: Control[] = [
    ctl("wnd[0]", "GuiMainWindow", f.title),
    ctl("wnd[0]/tbar[0]/okcd", "GuiOkCodeField"),
    ctl("wnd[0]/tbar[0]/btn[3]", "GuiButton", "", { tip: "Back   (F3)" }),
    ctl("wnd[0]/tbar[1]/btn[2]", "GuiButton", f2, { tip: `${f2}   (F2)` }),
    ctl(AREA, "GuiUserArea", "", { scroll: { position: h.pos, maximum: f.lines.length - f.shown, pageSize: f.reported(h.reads) } }),
  ];
  for (const [r, t] of f.titles(h.pos)) controls.push(...cells(t, r));
  for (let i = 0; i < f.shown && h.pos + i < f.lines.length; i++) controls.push(...cells(f.lines[h.pos + i] ?? "", f.titleRows + i));
  const program = /PROGRAM (\S+)/.exec(f.header)?.[1] ?? "SAPMSSY0";
  const transaction = /TRANSACTION (\S+)/.exec(f.header)?.[1] ?? "ZLIST";
  return { transaction, program, screen: "0120", language: "EN", activeWindow: "wnd[0]", windows: [{ id: "wnd[0]", title: f.title, controls }] };
}

/** The SAP GUI surface on the list, at line `pos`; `edit` changes the screen read before it is answered. */
export async function listSurface(f: ListFixture, options: { pos?: number; f2?: "Post" | "Choose"; edit?: (s: Screen, h: ListHost) => Screen } = {}) {
  const h: ListHost = { f, pos: options.pos ?? 0, acts: [], scrolls: [], reads: 0 };
  const max = f.lines.length - f.shown;
  const host: Transport = {
    async request<T>(op: string, params: Record<string, unknown> = {}): Promise<T> {
      if (op === "screen") {
        const s = listScreen(h, options.f2 ?? "Post");
        h.reads++;
        return (options.edit ? options.edit(s, h) : s) as T;
      }
      if (op === "info") return { id: "/app/con[0]/ses[0]", busy: false } as T;
      if (op === "describe") return { found: false } as T;
      if (op === "act") {
        const a = params.action as ListHost["acts"][number];
        const from = h.pos;
        if (a.do === "scroll" && typeof a.to === "number") {
          h.scrolls.push(a.to);
          h.pos = Math.max(0, Math.min(max, a.to));
        } else if (a.do === "scroll") {
          h.scrolls.push(Number.NaN);
          h.pos = a.to === "first" ? 0 : a.to === "last" ? max : a.to === "next" ? Math.min(max, h.pos + f.shown) : a.to === "prev" ? Math.max(0, h.pos - f.shown) : h.pos;
        } else h.acts.push(a);
        // As the host answers: SAP's scrollbar, which counts the lines below the title rows.
        return { done: true, from, first: h.pos, visible: f.shown, total: f.lines.length } as T;
      }
      throw new HostError(`UNKNOWN_OP: ${op}`);
    },
    close() {},
  };
  const d = await sapguiSurface({}, { platform: "win32", transport: host }).open({ id: "sapgui:/app/con[0]/ses[0]", surface: "sapgui", where: "test" });
  return { d, h };
}
