/**
 * SAP_MASK_FIELDS never changes a verdict (SAP-43, AGENTS.md: the guard is the product). The masker runs on what
 * goes out, after `decide()`: the same actions, on the same screens, under SAP_WRITE=off and on, run or are refused
 * the same with no list and with a list that names every field, label and value on screen, buttons' words included.
 * The surfaces judge with their real judges where the fakes have one (Web GUI's assessAction on its view, DIAG's
 * assessDiag, Web Dynpro's assessWda). Synthetic screens only.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { normalizeAction } from "../../src/guard/action.js";
import { policyFromEnv } from "../../src/guard/guard.js";
import { Masker, parseMaskFields, resetMasker } from "../../src/mask/mask.js";
import type { Action, Surface } from "../../src/core/types.js";
import { Ledger } from "../../src/act/ledger.js";
import { createServer } from "../../src/mcp/server.js";
import { assessAction, lineCells, parseView } from "../../src/surfaces/webgui/assess.js";
import { noControlLook } from "../../src/surfaces/webgui/controls.js";
import { FakeDiagSap } from "../helpers/diag-record-fakes.js";
import { FakeSurface } from "../helpers/fakes.js";
import { FakeSap } from "../helpers/record-fakes.js";
import { tempDirs } from "../helpers/tmp.js";
import { FakeWda } from "../helpers/webdynpro-record-fakes.js";

const tmp = tempDirs();
afterEach(() => resetMasker());

/** A Web GUI change screen in the shared full format; its listed field holds the words of the Save button. */
const WEBGUI = [
  "TRANSACTION ZP30  PROGRAM SAPMZP30  SCREEN 2010  SYSTEM XYZ (100)",
  'WINDOW wnd[0]  "Change Basic Pay"',
  "wnd[0]/tbar[0]/okcd  command-field",
  "wnd[0]/tbar[0]/btn[11]  button  Save (Ctrl+S)",
  "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
  "wnd[0]/tbar[1]/btn[8]  button  Execute (F8)",
  'wnd[0]/usr/txtQ0008-ANSAL  field  Annual salary = "Save"  (edit)',
  'wnd[0]/usr/txtQ0008-NOTE  field  Note = "Delete"  (edit)',
  "wnd[0]/usr/btnDELE  button  Delete",
].join("\n");

function webgui(): Surface {
  const s = new FakeSurface("webgui");
  s.add({ id: "chrome:w", system: "XYZ", client: "100", transaction: "ZP30" }, { view: WEBGUI, fullView: WEBGUI, assess: (a) => assessAction(normalizeAction(a as Action), WEBGUI, [], { language: "EN" }) });
  return s;
}

interface Run {
  name: string;
  surface: () => Surface;
  /** A list that names everything on screen: labels, ids, values, button words. */
  list: string;
  actions: Record<string, unknown>[];
}

const RUNS: Run[] = [
  {
    name: "Web GUI (its judge on its view)",
    surface: webgui,
    list: "Annual salary, Note, Q0008-*, Save, Delete, Back, Execute, btn[11], btnDELE",
    actions: [
      { do: "set", id: "txtQ0008-ANSAL", value: "Save" },
      { do: "press", id: "btn[11]" },
      { do: "key", key: 11 },
      { do: "press", id: "btnDELE" },
      { do: "press", id: "btn[3]" },
      { do: "okcode", value: "/nZP30" },
    ],
  },
  {
    name: "SAP GUI scripting (record fake)",
    surface: () => new FakeSap("sapgui"),
    list: "Customer, Quantity, Order, ZORD-*, 2200, Save",
    actions: [
      { do: "okcode", value: "/nZA01" },
      { do: "set", id: "ctxtZORD-KUNNR", value: "2200" },
      { do: "set", id: "txtZORD-MENGE", value: "5" },
      { do: "key", key: 0 },
      { do: "key", key: 11 },
      { do: "press", id: "btn[11]" },
    ],
  },
  {
    name: "DIAG (assessDiag)",
    surface: () => new FakeDiagSap(),
    list: "Order, Customer, Net value, ZORD-*, ZPOS-*, Material, 2200, 5000",
    actions: [
      { do: "okcode", value: "/nZA03" },
      { do: "set", id: "ZORD-VBELN", value: "5000" },
      { do: "key", key: 0 },
      { do: "key", key: 11 },
      { do: "key", key: 5 },
      { do: "key", key: 3 },
    ],
  },
  {
    name: "Web Dynpro (assessWda)",
    surface: () => new FakeWda(),
    list: "Order, Customer, Net Value, inp_order, inp_customer, 4711, Edit, Save",
    actions: [
      { do: "set", id: "inp_order", value: "4711" },
      { do: "press", id: "fpm_ca_footer_toolbar_init_fpm_leave_initial_screen_1" },
      { do: "press", id: "fpm_ca_toolbar_element_id_2" },
      { do: "press", id: "fpm_ca_toolbar_element_id_37" },
    ],
  },
];

/** Each action's verdict as the server gave it (ran, refused, failed), what reached the driver, and the ledger's rating. */
async function transcript(r: Run, write: "on" | "off", list: string) {
  const dir = await tmp("sap-mask-guard-");
  const surface = r.surface();
  const ledger = new Ledger(dir, "mcp", () => new Date("2026-12-21T10:00:00Z"), {});
  const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: write }), surfaces: [surface], ledger, pollMs: 5, mask: new Masker(parseMaskFields(list)) });
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const errors: boolean[] = [];
  for (const action of r.actions) {
    const res = (await client.callTool({ name: "sap_act", arguments: { action } })) as { isError?: boolean };
    errors.push(res.isError === true);
  }
  const { acts, log } = surface as { acts?: unknown; log?: { op: string; action?: Action }[] };
  const sent = Array.isArray(acts) ? (acts as Action[]) : (log ?? []).filter((l) => l.op === "act").map((l) => l.action as Action);
  const entries = (await readFile(join(dir, "2026-12-21.jsonl"), "utf8").catch(() => ""))
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as { outcome: string; risk?: string; action: { do: string } });
  return { errors, sent: JSON.stringify(sent), ledger: entries.map((e) => `${e.action.do} ${e.outcome} ${e.risk ?? ""}`) };
}

describe.each(RUNS)("the same verdicts with SAP_MASK_FIELDS: $name", (r) => {
  for (const write of ["off", "on"] as const)
    test(`SAP_WRITE=${write}`, async () => {
      const plain = await transcript(r, write, "");
      const masked = await transcript(r, write, r.list);
      expect(masked).toEqual(plain);
      // Not vacuous: something ran, and with writes off something was refused.
      expect(plain.ledger.some((l) => l.includes(" ran "))).toBe(true);
      if (write === "off") expect(plain.ledger.some((l) => l.includes(" refused"))).toBe(true);
    });
});

describe("the masker and the driver", () => {
  test("look returns the view as the driver read it; the masker only learns from it", async () => {
    const s = new FakeSurface("webgui");
    s.add({ id: "chrome:w", system: "XYZ", client: "100" }, { view: WEBGUI });
    const [info] = await s.discover();
    const d = await s.open(info as never);
    const m = new Masker(parseMaskFields("Annual salary"));
    m.watch(d);
    expect(await d.look({ compact: true })).toBe(WEBGUI);
    // What it learned hides the value in what goes out.
    expect(m.text("the salary is Save now")).toBe("the salary is [masked] now");
    // assess is not wrapped.
    expect(Object.hasOwn(d, "assess") ? String(d.assess).includes("learnView") : false).toBe(false);
  });
});

// PR #352 review: the cells a Web GUI list line has, named in the refusal of a cell it does not have (SAP-247), were cut
// at 30 characters. The masker hides a learned value only where it stands whole, so the start of a long masked value
// went out in the refusal, the "No control" answer and the ledger's note, where a look hid it. Synthetic value.
describe("a list line's cells in an answer: whole or not at all", () => {
  const NAME = "Becker Berlin Distribution Center Ltd";
  const SHORT = "Becker GmbH";
  const VIEW = [
    "TRANSACTION ZLIST  PROGRAM ZLIST  SCREEN 100  SYSTEM XYZ (100)",
    'WINDOW wnd[0]  "List"',
    "wnd[0]/usr  list  6 rows (visible 6)",
    "wnd[0]/usr/lbl[2,4]  label  0000100042",
    `wnd[0]/usr/lbl[14,4]  label  ${NAME}`,
    "wnd[0]/usr/lbl[2,5]  label  0000100043",
    `wnd[0]/usr/lbl[14,5]  label  ${SHORT}`,
  ].join("\n");
  function learned(): Masker {
    const m = new Masker(parseMaskFields("KNA1-NAME1"));
    for (const v of [NAME, SHORT]) m.text(['WINDOW wnd[0]  "Display Customer"', `wnd[0]/usr/txtKNA1-NAME1  field  Name = "${v}"  (read-only)`].join("\n"));
    return m;
  }
  test("a look hides both values; the refusal, the No control answer and the ledger's note hold no part of either", () => {
    const m = learned();
    expect(m.text(VIEW)).not.toContain("Becker");
    for (const row of [4, 5]) {
      const v = assessAction({ do: "select", id: `usr/lbl[0,${row}]` } as Action, VIEW, [], { language: "EN" });
      // Not vacuous: the refusal names the line's cells.
      expect(v.reason).toContain(`row ${row} has usr/lbl[2,${row}]`);
      expect(v.reason).toContain(`usr/lbl[14,${row}]`);
      const no = noControlLook(`usr/lbl[0,${row}]`, lineCells(parseView(VIEW), `usr/lbl[0,${row}]`)).message;
      for (const out of [m.text(v.reason), m.text(no), JSON.stringify(m.json({ outcome: "refused", note: v.reason }))]) expect(out).not.toContain("Becker");
    }
    // A short text goes whole, so the masker finds it; a long one is not written at all (its id alone).
    const short = assessAction({ do: "select", id: "usr/lbl[0,5]" } as Action, VIEW, [], { language: "EN" }).reason;
    expect(short).toContain(`usr/lbl[14,5] "${SHORT}"`);
    expect(m.text(short)).toContain('usr/lbl[14,5] "[masked]"');
    expect(assessAction({ do: "select", id: "usr/lbl[0,4]" } as Action, VIEW, [], { language: "EN" }).reason).toContain("usr/lbl[14,4])");
  });
});
