/**
 * A DIAG driver with a fake decoder, traffic and input host, for tests of what the driver sends:
 * the screen is given (and changed with `show`), every request to the input host is logged.
 */
import type { DiagElement, DiagScreen, DiagTable, DiagWindow } from "../../../src/surfaces/diag/decoder/index.js";
import { DiagDriver } from "../../../src/surfaces/diag/index.js";
import { Traffic } from "../../../src/surfaces/diag/traffic.js";

export const AREA: [number, number, number, number] = [8, 128, 1264, 571];

export interface Fake {
  d: DiagDriver;
  /** The connection's typed values, by mode (what the view shows as typed). */
  typed: Map<number, unknown[]>;
  log: Record<string, unknown>[];
  traffic: Traffic;
  /** The connection's step count, by mode (SAP's next screen moves it). */
  steps: Map<number, number>;
  show(s: DiagScreen): void;
}

export interface FakeHost {
  /** Called with each input step the driver sends; throw to fail it as the input host would (new HostError("NOT_INPUT: ...")). */
  act?(action: Record<string, unknown>): Record<string, unknown> | void;
  /** Titles of SAP GUI windows over the session's that the traffic does not describe. */
  onTop?: string[];
}

export function fakeDriver(s: DiagScreen, entries: { key: string; value: string }[] = [], hostTitle?: string, fake: FakeHost = {}): Fake {
  let current = s;
  const traffic = new Traffic();
  const conn = { n: 0, target: { host: "h", service: "3200" }, decoder: { screen: () => current, screens: () => new Map([[0, current]]) }, open: true, traffic, steps: new Map(), typed: new Map() };
  const log: Record<string, unknown>[] = [];
  const host = {
    async request<T>(op: string, params: Record<string, unknown> = {}): Promise<T> {
      log.push({ op, ...params });
      const title = hostTitle ?? current.windows[0]?.title ?? "";
      if (op === "windows") return { windows: [{ hwnd: 1, kind: "session", title, foreground: true }] } as T;
      if (op === "area") return { windows: [{ hwnd: 1, kind: "session", title, area: AREA, controls: [] }, ...(fake.onTop ?? []).map((t, i) => ({ hwnd: 2 + i, kind: "popup", title: t, area: AREA, controls: [] }))] } as T;
      if (op === "valueset") return { entries } as T;
      if (op === "act") return (fake.act?.(params.action as Record<string, unknown>) ?? {}) as T;
      return {} as T;
    },
    close() {},
  };
  const d = new DiagDriver({ id: "sapgui:diag:0:0", surface: "sapgui" } as never, conn as never, 0, host as never, { bound: new Map(), live: () => true, env: { SAP_DIAG_REQUEST_MS: "50" } });
  return { d, log, traffic, typed: conn.typed, steps: conn.steps, show: (x) => (current = x) };
}

/** The inputs sent to SAP GUI, by their kind ("set", "click", "vk", "combo"...). */
export const sent = (f: Fake) => f.log.filter((x) => x.op === "act").map((x) => (x.action as { do: string }).do);

export const cell = (column: number, text: string, kind: DiagElement["kind"] = "field", input = true) => ({ column, text, kind, input, hidden: false, ...(kind === "dropdown" ? { key: text, valueList: "0123456789ABCDEF0123456789ABCDEF" } : {}) });

export function win(over: Partial<DiagWindow> = {}): DiagWindow {
  return { index: 0, modal: false, title: "Synthetic", program: "SAPMF05A", dynpro: "1001", guiStatus: "", guiStatusProgram: "", size: { rows: 20, cols: 156 }, menus: [], toolbar: [], keys: [], elements: [], tabstrips: [], tables: [], controls: [], containers: [], ...over } as DiagWindow;
}

export const screen = (windows: DiagWindow[]): DiagScreen => ({ mode: 0, step: 1, session: { system: "XYZ", client: "100", user: "U", language: "E" }, windows }) as DiagScreen;

export type { DiagTable };
