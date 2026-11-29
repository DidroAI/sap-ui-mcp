/**
 * Development only: what the DIAG method (SAP_GUI_METHOD=diag) costs an agent
 * per task, in calls and tokens, without SAP. The real decoder (src/diag)
 * reads the screens of the DIAG fixtures (test/fixtures/diag, cut from a
 * capture); the real traffic tracker, driver and MCP server answer an
 * in-memory client. Only the network and SAP GUI's input host are fake: the
 * host takes every input, and an input that makes SAP GUI send a request
 * (okcode, key, double-click, press) gets SAP's next screen from the flow.
 *
 *   bun test/dev/diag-tokens.ts [--json FILE] [--show] [--flow NAME]
 *
 * Each flow is a task as agents run it on DIAG (batches first, as in the
 * benchmark transcripts), with the facts the answers must carry: status bar
 * messages, rows, the screen's identity, refusals. A flow whose facts are
 * missing is reported FAIL: a change that saves tokens there lost something.
 *
 * Layers, said in each column:
 * - "answer": the text of the tool results, what the server writes;
 * - "args": the tool inputs, what the model writes (output tokens);
 * - "prefix": tools/list and the server instructions, sent with every model
 *   call (the client's own system prompt is not counted);
 * - "context": what the model reads over the task, every call reading the
 *   prefix and all earlier args and answers: sum over model calls (calls + 1,
 *   the last one writes the result). With prompt caching most of it is
 *   cache reads, the largest token count of a real run;
 * - "weighted": input-token units at cached prompt prices: every arg and
 *   answer written to the cache once (x1.25), all else of the context read
 *   from it (x0.1, the prefix too: a warm cache), args as output (x5).
 *
 * Calls are grouped as discovery (sap_sessions), read (sap_look of a screen
 * or a control), input (sap_act) and settle (a sap_look right after an
 * action, for the screen the action's answer already gave).
 *
 * Tokens come from the Anthropic count_tokens API when ANTHROPIC_API_KEY is
 * set (tokens.ts); else they are estimated as characters / 4 and the table
 * says so.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { policyFromEnv } from "../../src/core/guard.js";
import type { SessionInfo, Surface } from "../../src/core/types.js";
import { DiagDecoder, statusLine } from "../../src/diag/index.js";
import type { DiagElement, DiagKey, DiagMenuEntry, DiagScreen, DiagTable } from "../../src/diag/index.js";
import type { Transport } from "../../src/sapgui/facts.js";
import { DiagDriver } from "../../src/sapgui-diag/index.js";
import { Traffic } from "../../src/sapgui-diag/traffic.js";
import { createServer } from "../../src/server.js";
import { idItem, message, windowStart } from "../diag/build.js";
import { cell, screen as screenOf, win } from "../sapgui-diag/fake-driver.js";
import { countTokens, tokenModel } from "./tokens.js";

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

type Chunk = { dir: 0 | 1; bytes: Buffer };

/** A fixture's chunks, cut into SAP's steps: each step ends with the chunk that completed a screen. */
function sapSteps(name: string): Chunk[][] {
  const buf = readFileSync(new URL(`../fixtures/diag/${name}`, import.meta.url));
  const probe = new DiagDecoder();
  let done = false;
  probe.onScreen = () => {
    done = true;
  };
  const steps: Chunk[][] = [];
  let step: Chunk[] = [];
  for (let off = 0; off < buf.length; ) {
    const dir = buf[off] as 0 | 1;
    const len = buf.readUInt32LE(off + 9);
    const bytes = buf.subarray(off + 13, off + 13 + len);
    off += 13 + len;
    step.push({ dir, bytes });
    probe.push(dir, bytes);
    if (done) {
      steps.push(step);
      step = [];
      done = false;
    }
  }
  return steps;
}

/** What SAP GUI sends when the user's input makes a request (Enter, a key, a function code). */
const request = (mode: number) => message([windowStart(), idItem(0x04, 0x09, "100")], { mode, info: 0 });

/** One step of SAP: the fixture's bytes that bring a screen, or a synthetic screen as the decoder would give it. */
type SapStep = Chunk[] | DiagScreen;

/**
 * One routed connection, wired as sapguiDiagSurface wires it (src/sapgui-diag/index.ts). A synthetic
 * screen stands in for the decoder's until the next bytes bring one.
 */
function connection() {
  const real = new DiagDecoder();
  let synthetic: DiagScreen | undefined;
  const decoder = {
    screen: (mode: number) => (synthetic && synthetic.mode === mode ? synthetic : real.screen(mode)),
    screens: () => (synthetic ? new Map([[synthetic.mode, synthetic]]) : real.screens()),
    sentCells: (mode: number) => (synthetic ? [] : real.sentCells(mode)),
  };
  const c = { n: 0, target: { host: "sap.test", service: "3200" }, decoder, open: true, traffic: new Traffic(), steps: new Map<number, number>(), typed: new Map(), messages: new Map<number, { step: number; line: string }[]>() };
  const onScreen = (screen: DiagScreen, mode: number) => {
    c.steps.set(mode, (c.steps.get(mode) ?? 0) + 1);
    if (screen.message?.text) {
      const kept = (c.messages.get(mode) ?? []).slice(-9);
      kept.push({ step: c.steps.get(mode) ?? 0, line: statusLine(screen.message) });
      c.messages.set(mode, kept);
    }
    c.traffic.screen(mode);
  };
  real.onScreen = (screen, mode) => {
    synthetic = undefined;
    onScreen(screen, mode);
  };
  real.onTrouble = (mode) => c.traffic.trouble(mode);
  real.onServerMessage = (mode: number) => c.traffic.serverMessage(mode);
  const data = (dir: 0 | 1, chunk: Buffer) => {
    if (dir === 0) c.traffic.client(chunk);
    else c.traffic.server();
    real.push(dir, chunk);
  };
  const play = (step: SapStep) => {
    if (Array.isArray(step)) {
      for (const k of step) data(k.dir, k.bytes);
      return;
    }
    c.traffic.server();
    synthetic = step;
    onScreen(step, step.mode);
  };
  return { c, data, play };
}

/** Inputs after which SAP GUI sends a request to SAP (the flows click only on buttons). */
const SENDS = new Set(["okcode", "key", "click", "dblclick", "press"]);

interface Call {
  phase: "discovery" | "read" | "input" | "settle";
  tool: string;
  args: Record<string, unknown>;
}
interface Flow {
  name: string;
  task: string;
  write: "on" | "off";
  /** Steps on screen before the first call, then the steps SAP answers the requests with, in order (the last one again when they run out). */
  start: SapStep[];
  sap: SapStep[];
  calls: Call[];
  /** What the answers must carry, each as [the call it is in (1-based), text]. */
  facts: [number, string][];
}


/**
 * A synthetic FB50 (G/L document entry), no captured data: the screen real
 * runs most often got whole again on the same screen (FIN-01, FIN-07: the
 * diff after a batch of entries came out longer than the share Views takes).
 * `items`: the line items SAP has after an Enter, with its texts, totals and
 * balance; `popup`: the "Exit Editing" question over it.
 */
function fb50(o: { items?: number; popup?: boolean } = {}): DiagScreen {
  const f = (row: number, col: number, name: string, text: string, input = true, width = 10): DiagElement => ({ kind: "field", name, text, row, col, width, input, hidden: false, path: [], etype: 0 }) as unknown as DiagElement;
  const l = (row: number, col: number, text: string): DiagElement => ({ kind: "label", name: "", text, row, col, width: text.length, input: false, hidden: false, path: [], etype: 0 }) as unknown as DiagElement;
  const k = (vkey: number, key: string, text: string, tooltip = ""): DiagKey => ({ vkey, key, text, tooltip, icon: "", enabled: true });
  const m = (i: number, text: string): DiagMenuEntry => ({ path: [i], text, accelerator: text[0] ?? "", enabled: true, separator: false, children: [] });
  const n = o.items ?? 0;
  const done = n > 0;
  const col = (index: number, name: string, title: string, width: number, at: number) => ({ index, position: index, name, title, width, col: at, visible: true });
  const items: [string, string, string, string, string][] = [
    ["476000", "Office supplies", "S", "125,40", "ZTEST-0001"],
    ["113100", "Dte Bank (domestic)", "H", "125,40", "ZTEST-0001"],
  ];
  const table = {
    name: "TABLE", program: "SAPLFSKB", title: `${n} Items ( No entry variant selected )`, row: 11, col: 1, width: 150, height: 6,
    columns: [col(0, "ACGL_ITEM-HKONT", "G/L acct", 10, 3), col(1, "ACGL_ITEM-KONTO_TXT", "Short Text", 20, 14), col(2, "ACGL_ITEM-SHKZG", "D/C", 8, 35), col(3, "ACGL_ITEM-WRBTR", "Amount in doc.curr.", 16, 44), col(4, "ACGL_ITEM-DMBTR", "Loc.curr.amount", 16, 61), col(5, "ACGL_ITEM-ZUONR", "Assignment", 18, 78), col(6, "ACGL_ITEM-SGTXT", "Text", 30, 97), col(7, "ACGL_ITEM-BUKRS", "Company code", 4, 128), col(8, "ACGL_ITEM-GSBER", "Business area", 4, 133)],
    rows: [0, 1, 2, 3, 4].map((i) => {
      const it = i < n ? items[i] : undefined;
      return { index: i, row: 13 + i, empty: !it, cells: [cell(0, it?.[0] ?? ""), cell(1, it?.[1] ?? "", "field", false), cell(2, it?.[2] ?? "", "dropdown"), cell(3, it?.[3] ?? ""), cell(4, it ? it[3] : "", "field", false), cell(5, ""), cell(6, it?.[4] ?? ""), cell(7, it ? "1000" : "", "field", false), cell(8, it ? "9900" : "")] };
    }),
    totalRows: 14, visibleRows: 5, fixedColumns: 4, path: [],
  } as unknown as DiagTable;
  const main = win({
    title: "Enter G/L Account Document: Company Code 1000", program: "SAPMF05A", dynpro: "1001", size: { rows: 26, cols: 185 },
    menus: ["Document", "Edit", "Goto", "Extras", "Settings", "Environment", "System", "Help"].map((t, i) => m(i + 1, t)),
    keys: [k(2, "F2", "Choose"), k(3, "F3", "Back"), k(6, "F6", "Complex posting"), k(11, "F11", "Post"), k(12, "F12", "Cancel"), k(15, "Shift+F3", "Exit"), k(18, "Shift+F6", "Correspondence"), k(21, "Shift+F9", "Post with Reference")],
    toolbar: [k(13, "Shift+F1", "Tree on", "Display Templates"), k(7, "F7", "Company Code", "Switch Company Code"), k(5, "F5", "Hold", "Hold Document"), k(9, "F9", "Simulate", "Simulate Document Posting"), k(26, "Ctrl+F2", "Park", "Park Document"), k(16, "Shift+F4", "Editing options")],
    elements: [
      l(1, 1, "Basic data"), l(1, 14, "Details"),
      l(2, 1, "Document Date"), f(2, 17, "ACGL_HEAD-BLDAT", done ? "26.11.2026" : ""), l(2, 33, "Currency"), f(2, 42, "ACGL_HEAD-WAERS", "EUR", true, 5), l(2, 60, "Total Dr."),
      l(3, 1, "Posting Date"), f(3, 17, "ACGL_HEAD-BUDAT", "26.11.2026"), f(3, 69, "ACGL_HEAD-SUMSOLL", n >= 1 ? "125,40" : "0,00", false, 16), f(3, 88, "ACGL_HEAD-WAERS", "EUR", false, 5),
      l(4, 1, "Reference"), f(4, 17, "ACGL_HEAD-XBLNR", "", true, 16),
      l(5, 1, "Doc.Header Text"), f(5, 17, "ACGL_HEAD-BKTXT", done ? "ZTEST-0001" : "", true, 25), l(5, 60, "Total Cr."),
      l(6, 1, "Cross-CCode No."), f(6, 17, "ACGL_HEAD-BVORG", "", true, 16), f(6, 69, "ACGL_HEAD-SUMHABEN", n >= 2 ? "125,40" : "0,00", false, 16), f(6, 88, "ACGL_HEAD-WAERS", "EUR", false, 5),
      l(8, 1, "Company Code"), f(8, 17, "ACGL_HEAD-BUKRS", "1000", false, 4), f(8, 22, "ACGL_HEAD-BUTXT", "Best Run (do not change!)", false, 25),
      f(8, 69, "RF05A-AMPEL", n === 2 ? "@08\\QBalance equals zero@" : n ? "@0A\\QBal. not equal to zero@" : "@09\\QBalance not yet determined@", false, 4),
    ],
    tables: [table],
  });
  const windows = [main];
  if (o.popup)
    windows.push(win({
      index: 1, modal: true, title: "Exit Editing", program: "SAPLSPO1", dynpro: "0200", size: { rows: 6, cols: 46 }, position: { row: 6, col: 25 },
      elements: [f(0, 6, "SPOP-DIAGNOSE", "Data will be lost.", false, 30), l(2, 0, "Caution"), f(2, 6, "SPOP-TEXTLINE1", "Do you want to exit editing?", false, 30), { kind: "button", name: "SPOP-OPTION1", text: "Yes", fcode: "YES", row: 5, col: 6, width: 8, input: true, hidden: false, path: [], etype: 0 } as unknown as DiagElement, { kind: "button", name: "SPOP-OPTION2", text: "No", fcode: "NO", row: 5, col: 24, width: 8, input: true, hidden: false, path: [], etype: 0 } as unknown as DiagElement],
      keys: [k(0, "Enter", "Continue"), k(12, "F12", "Cancel")],
    }));
  const s = screenOf(windows);
  return { ...s, session: { system: "XYZ", client: "100", user: "TESTER", language: "E", tcode: "FB50" } } as DiagScreen;
}

const va03 = sapSteps("va03-error.bin");
const FLOWS: Flow[] = [
  {
    name: "va03-lookup",
    task: "VA03: a mistyped order (error), then the right one; sold-to, net value and the items' net values",
    write: "off",
    start: sapSteps("easy-access.bin"),
    sap: [va03[0] as Chunk[], va03[1] as Chunk[], ...sapSteps("va03-items.bin")],
    calls: [
      { phase: "read", tool: "sap_look", args: {} },
      { phase: "input", tool: "sap_act", args: { actions: [{ do: "okcode", value: "/nVA03" }, { do: "set", id: "VBAK-VBELN", value: "50455045" }, { do: "key", key: 0 }] } },
      { phase: "input", tool: "sap_act", args: { actions: [{ do: "set", id: "VBAK-VBELN", value: "5045" }, { do: "key", key: 0 }] } },
      { phase: "read", tool: "sap_look", args: { id: "TCTRL_U_ERF_AUFTRAG", cols: "VBAP-POSNR,VBAP-NETWR" } },
      { phase: "settle", tool: "sap_look", args: {} },
    ],
    facts: [
      [1, "SAP Easy Access"],
      [2, "E: SD document 50455045 is not in the database"],
      [2, "VBAK-VBELN"],
      [3, "Display Rush Order 5045: Overview"],
      [3, 'KUAGV-KUNNR@17="1000"'],
      [3, "2.880.000,00"],
      [3, "DEM"],
      [3, "S: Consider the subsequent documents"],
      [3, "Net value=2.750.000,00"],
      [3, "Net value=130.000,00"],
      [4, "2.750.000,00"],
      [4, "130.000,00"],
      [5, "Display Rush Order 5045: Overview"],
    ],
  },
  {
    name: "va02-save-refused",
    task: "VA02 with SAP_WRITE=off: change the PO number, Save is refused twice, Back",
    write: "off",
    start: sapSteps("va02-scrolled.bin"),
    sap: [],
    calls: [
      { phase: "read", tool: "sap_look", args: {} },
      { phase: "input", tool: "sap_act", args: { actions: [{ do: "set", id: "VBKD-BSTKD", value: "BE-876002" }, { do: "key", key: 11 }] } },
      { phase: "input", tool: "sap_act", args: { action: { do: "key", key: 11 } } },
    ],
    facts: [
      [1, "Change Rush Order 5045: Overview"],
      [1, "Item=20"],
      [2, "Ran 1 of 2"],
      [2, "refused"],
      [2, "SAP_WRITE"],
      [2, "typed"],
      [3, "Refused"],
    ],
  },
  {
    name: "me23n-items",
    task: "ME23N (a second session of the logon): which session, the PO's header and items",
    write: "off",
    start: sapSteps("me23n-items.bin"),
    sap: [],
    calls: [
      { phase: "discovery", tool: "sap_sessions", args: {} },
      { phase: "read", tool: "sap_look", args: {} },
      { phase: "read", tool: "sap_look", args: { id: "TC_1211" } },
    ],
    facts: [
      [1, "ME23N"],
      [2, "Standard PO 4500019825"],
      [2, "Material=100-100"],
      [2, "Net Price=195,38"],
      [2, "Best Run Germany"],
      [3, "100-100"],
    ],
  },
  {
    name: "mb52-select",
    task: "MB52 selection screen: fill material and plant, Execute (SAP stays on the screen)",
    write: "off",
    start: sapSteps("mb52-radio.bin"),
    sap: [],
    calls: [
      { phase: "read", tool: "sap_look", args: {} },
      { phase: "input", tool: "sap_act", args: { actions: [{ do: "set", id: "MATNR-LOW", value: "M-02" }, { do: "set", id: "WERKS-LOW", value: "1000" }, { do: "key", key: 8 }] } },
      { phase: "settle", tool: "sap_look", args: {} },
    ],
    facts: [
      [1, "Display Warehouse Stocks of Material"],
      [1, "MATNR-LOW"],
      [2, "Ran 3"],
      [3, "Display Warehouse Stocks of Material"],
    ],
  },
  {
    name: "mmbe-tree",
    task: "MMBE stock overview: the stock tree, then its nodes",
    write: "off",
    start: sapSteps("mmbe-tree.bin"),
    sap: [],
    calls: [
      { phase: "read", tool: "sap_look", args: {} },
      { phase: "read", tool: "sap_look", args: { id: "shell 108" } },
    ],
    facts: [
      [1, "Stock Overview: Basic List"],
      [1, "Unrestricted use=40,000"],
      [1, "Materiallager"],
      [2, "Full | Unrestricted use=40,000"],
    ],
  },
  {
    name: "fb50-entry",
    task: "FB50 (synthetic) with SAP_WRITE=off: header and item 1, Enter; item 2, Enter; Post refused; Back, the exit popup, No",
    write: "off",
    start: [fb50()],
    sap: [fb50({ items: 1 }), fb50({ items: 2 }), fb50({ items: 2, popup: true }), fb50({ items: 2 })],
    calls: [
      { phase: "read", tool: "sap_look", args: {} },
      {
        phase: "input",
        tool: "sap_act",
        args: {
          actions: [
            { do: "set", id: "ACGL_HEAD-BLDAT", value: "26.11.2026" },
            { do: "set", id: "ACGL_HEAD-BKTXT", value: "ZTEST-0001" },
            { do: "set", id: "TABLE", row: 0, col: "ACGL_ITEM-HKONT", value: "476000" },
            { do: "set", id: "TABLE", row: 0, col: "ACGL_ITEM-SHKZG", value: "S" },
            { do: "set", id: "TABLE", row: 0, col: "ACGL_ITEM-WRBTR", value: "125,40" },
            { do: "set", id: "TABLE", row: 0, col: "ACGL_ITEM-SGTXT", value: "ZTEST-0001" },
            { do: "key", key: 0 },
          ],
        },
      },
      {
        phase: "input",
        tool: "sap_act",
        args: {
          actions: [
            { do: "set", id: "TABLE", row: 1, col: "ACGL_ITEM-HKONT", value: "113100" },
            { do: "set", id: "TABLE", row: 1, col: "ACGL_ITEM-SHKZG", value: "H" },
            { do: "set", id: "TABLE", row: 1, col: "ACGL_ITEM-WRBTR", value: "125,40" },
            { do: "set", id: "TABLE", row: 1, col: "ACGL_ITEM-SGTXT", value: "ZTEST-0001" },
            { do: "key", key: 0 },
          ],
        },
      },
      { phase: "input", tool: "sap_act", args: { action: { do: "key", key: 11 } } },
      { phase: "input", tool: "sap_act", args: { action: { do: "key", key: 3 } } },
      { phase: "input", tool: "sap_act", args: { action: { do: "press", id: "{NO}" } } },
    ],
    facts: [
      [1, "Enter G/L Account Document"],
      [2, "Ran 7 actions"],
      [2, "Office supplies"],
      [2, "Bal. not equal to zero"],
      [3, "Ran 5 actions"],
      [3, "Dte Bank (domestic)"],
      [3, "Balance equals zero"],
      [3, "2 Items"],
      [4, "Refused"],
      [5, "Exit Editing"],
      [5, "Do you want to exit editing?"],
      [5, "{NO}"],
      [6, "Enter G/L Account Document"],
    ],
  },
  {
    name: "fb50-agent-ids",
    task: "FB50 (synthetic): the first batch with the cell ids agents wrote live (FIN-01, FIN-07: the column's or the structure's field name)",
    write: "off",
    start: [fb50()],
    sap: [fb50({ items: 1 })],
    calls: [
      { phase: "read", tool: "sap_look", args: {} },
      {
        phase: "input",
        tool: "sap_act",
        args: {
          actions: [
            { do: "set", id: "ACGL_HEAD-BLDAT", value: "26.11.2026" },
            { do: "set", id: "ACGL_HEAD-BKTXT", value: "ZTEST-0001" },
            { do: "set", id: "ACGL_ITEM-HKONT", row: 0, col: "G/L acct", value: "476000" },
            { do: "set", id: "ACGL_ITEM", row: 0, col: "SHKZG", value: "S" },
            { do: "set", id: "ACGL_ITEM", row: 0, col: "WRBTR", value: "125,40" },
            { do: "key", key: 0 },
          ],
        },
      },
    ],
    facts: [
      [1, "Enter G/L Account Document"],
      [2, "Ran 6 actions"],
      [2, "Office supplies"],
    ],
  },
];

interface Measured {
  flow: string;
  n: number;
  phase: string;
  tool: string;
  args: string;
  answer: string;
  error: boolean;
}

async function runFlow(flow: Flow): Promise<{ measured: Measured[]; prefix: string[] }> {
  const { c, data, play } = connection();
  for (const step of flow.start) play(step);
  const queue = [...flow.sap];
  let last: SapStep = flow.start.at(-1) ?? [];
  const screen = () => [...c.decoder.screens().values()][0] as DiagScreen;
  const mode = () => [...c.decoder.screens().keys()][0] ?? 0;
  const windows = () => {
    const s = screen();
    return s.windows.map((w, i) => ({ hwnd: i + 1, kind: i ? "popup" : "session", title: w.title, foreground: i === s.windows.length - 1 }));
  };
  const host: Transport = {
    async request<T>(op: string, params: Record<string, unknown> = {}): Promise<T> {
      if (op === "windows") return { windows: windows() } as T;
      if (op === "area") return { windows: windows().map((w) => ({ ...w, area: [8, 128, 1264, 700], controls: [] })) } as T;
      if (op === "act") {
        const a = params.action as { do: string };
        if (SENDS.has(a.do)) {
          data(0, request(mode()));
          const next = queue.shift() ?? last;
          last = next;
          setTimeout(() => {
            play(next);
          }, 5);
        }
      }
      if (op === "valueset") return { entries: [{ key: "S", value: "Debit" }, { key: "H", value: "Credit" }] } as T;
      return {} as T;
    },
    async close() {},
  } as Transport;
  const shared = { bound: new Map<number, string>(), live: () => true, routedTitles: () => [screen().windows[0]?.title ?? ""], env: { SAP_DIAG_REQUEST_MS: "300" } };
  const describe = (m: number, s: DiagScreen): SessionInfo => ({
    id: `sapgui:diag:0:${m}`,
    surface: "sapgui",
    method: "diag",
    where: `SAP GUI connection to sap.test:3200 through the DIAG router${m ? " (a further session of that logon)" : ""}`,
    ...(s.session.system ? { system: s.session.system } : {}),
    ...(s.session.client ? { client: s.session.client } : {}),
    ...(s.session.user ? { user: s.session.user } : {}),
    ...(s.session.tcode ? { transaction: s.session.tcode } : {}),
    ...(s.windows[0]?.title ? { title: s.windows[0].title } : {}),
  });
  const surface: Surface = {
    name: "sapgui",
    method: "diag",
    async discover() {
      return [...c.decoder.screens()].map(([m, s]) => describe(m, s));
    },
    async open(info) {
      const m = Number(/:(\d+)$/.exec(info.id)?.[1] ?? 0);
      return new DiagDriver(info, c as never, m, host, shared);
    },
    async doctor() {
      return [];
    },
  };
  const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: flow.write }), surfaces: [surface] });
  const client = new Client({ name: "diag-tokens", version: "0" }, { capabilities: {} });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const { tools } = await client.listTools();
  const prefix = [...tools.map((t) => JSON.stringify(t)), client.getInstructions() ?? ""];
  const measured: Measured[] = [];
  for (const [i, call] of flow.calls.entries()) {
    const r = (await client.callTool({ name: call.tool, arguments: call.args })) as { content: { type: string; text?: string }[]; isError?: boolean };
    measured.push({ flow: flow.name, n: i + 1, phase: call.phase, tool: call.tool, args: JSON.stringify(call.args), answer: r.content.map((x) => x.text ?? `<${x.type}>`).join("\n"), error: !!r.isError });
  }
  await client.close();
  return { measured, prefix };
}

const only = opt("--flow");
const flows = FLOWS.filter((f) => !only || f.name === only);
const results: { flow: Flow; measured: Measured[]; missing: [number, string][] }[] = [];
let prefixTexts: string[] = [];
for (const flow of flows) {
  const { measured, prefix } = await runFlow(flow);
  prefixTexts = prefix;
  const missing = flow.facts.filter(([n, text]) => !measured[n - 1]?.answer.includes(text));
  results.push({ flow, measured, missing });
}

const texts = [...prefixTexts, ...results.flatMap((r) => r.measured.flatMap((m) => [m.args, m.answer]))];
const counted = await countTokens(texts);
const unit = counted ? `tokens (${tokenModel}, count_tokens API)` : "tokens estimated as characters / 4 (no ANTHROPIC_API_KEY)";
let at = 0;
const tok = (s: string) => {
  const i = at++;
  return counted?.[i] ?? Math.round(s.length / 4);
};
const prefixTokens = prefixTexts.reduce((sum, t) => sum + tok(t), 0);
const prefixChars = prefixTexts.reduce((sum, t) => sum + t.length, 0);

type Row = Measured & { argTokens: number; answerTokens: number };
const rows: Row[] = results.flatMap((r) => r.measured.map((m) => ({ ...m, argTokens: tok(m.args), answerTokens: tok(m.answer) })));

console.log(`Unit: ${unit}. Prefix (tools/list + instructions): ${prefixChars} chars, ${prefixTokens} tokens.\n`);
console.log("| flow | # | phase | call | answer chars | answer tokens | args tokens |\n| --- | ---: | --- | --- | ---: | ---: | ---: |");
for (const r of rows) console.log(`| ${r.flow} | ${r.n} | ${r.phase} | ${r.tool} ${r.args.length > 60 ? `${r.args.slice(0, 57)}...` : r.args}${r.error ? " (error)" : ""} | ${r.answer.length} | ${r.answerTokens} | ${r.argTokens} |`);

const PHASES = ["discovery", "read", "input", "settle"] as const;
const summary = results.map(({ flow, missing }) => {
  const mine = rows.filter((r) => r.flow === flow.name);
  const calls = Object.fromEntries(PHASES.map((p) => [p, mine.filter((r) => r.phase === p).length]));
  const answerTokens = Object.fromEntries(PHASES.map((p) => [p, mine.filter((r) => r.phase === p).reduce((s, r) => s + r.answerTokens, 0)]));
  // Model calls: one per tool call, and the last one that writes the result. Each reads the prefix and everything before it.
  let history = 0;
  let context = 0;
  for (const r of mine) {
    context += prefixTokens + history;
    history += r.argTokens + r.answerTokens;
  }
  context += prefixTokens + history;
  const written = history;
  const argTokens = mine.reduce((s, r) => s + r.argTokens, 0);
  return {
    flow: flow.name,
    task: flow.task,
    calls,
    totalCalls: mine.length,
    answerChars: mine.reduce((s, r) => s + r.answer.length, 0),
    answerTokens,
    totalAnswerTokens: mine.reduce((s, r) => s + r.answerTokens, 0),
    argTokens,
    contextTokens: context,
    historyTokens: context - prefixTokens * (mine.length + 1),
    // Cached prompt prices relative to input: each arg and answer is written to the cache once (1.25) and read
    // back by every later call (0.1); the prefix is read by every call (a warm cache); args are output (5).
    weighted: Math.round(0.1 * (context - written) + 1.25 * written + 5 * argTokens),
    facts: `${flow.facts.length - missing.length}/${flow.facts.length}`,
    missing,
  };
});
console.log("\n| flow | calls (disc/read/input/settle) | answer chars | answer tokens (read/input/settle) | context tokens | of which history | weighted | facts |\n| --- | --- | ---: | --- | ---: | ---: | ---: | --- |");
for (const s of summary)
  console.log(`| ${s.flow} | ${s.totalCalls} (${PHASES.map((p) => s.calls[p]).join("/")}) | ${s.answerChars} | ${s.totalAnswerTokens} (${["read", "input", "settle"].map((p) => s.answerTokens[p]).join("/")}) | ${s.contextTokens} | ${s.historyTokens} | ${s.weighted} | ${s.facts}${s.missing.length ? " FAIL" : ""} |`);
const total = (k: "answerChars" | "totalAnswerTokens" | "contextTokens" | "historyTokens" | "totalCalls" | "weighted") => summary.reduce((s, x) => s + x[k], 0);
console.log(`| all | ${total("totalCalls")} | ${total("answerChars")} | ${total("totalAnswerTokens")} | ${total("contextTokens")} | ${total("historyTokens")} | ${total("weighted")} | ${summary.every((s) => !s.missing.length) ? "all kept" : "FAIL"} |`);
for (const s of summary) for (const [n, t] of s.missing) console.log(`MISSING ${s.flow} call ${n}: ${JSON.stringify(t)}`);

if (args.includes("--show")) for (const r of rows) console.log(`\n--- ${r.flow} ${r.n} ${r.tool} ${r.args}\n${r.answer}`);
const json = opt("--json");
if (json) writeFileSync(json, `${JSON.stringify({ unit, prefix: { chars: prefixChars, tokens: prefixTokens }, summary, rows: rows.map(({ answer: _a, ...r }) => ({ ...r, answerChars: _a.length })) }, null, 2)}\n`);
process.exit(summary.every((s) => !s.missing.length) ? 0 : 1);
