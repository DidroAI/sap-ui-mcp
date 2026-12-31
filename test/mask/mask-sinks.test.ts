/**
 * SAP_MASK_FIELDS (SAP-43), per sink and per fake surface: with a field listed, its value is in none of the sinks
 * of docs/security.md that the server writes or answers: tool answers (text and data), the ledger, recordings,
 * exports, the side panel's activity, sap_history. The runner's sinks (trace, reports, lock, printed lines) and
 * replay's (printed result, JUnit) are below. Every value is made up.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { type AgentContext, agentCommand } from "../../src/cli/agent.js";
import { type Daemon, startDaemon } from "../../src/cli/daemon.js";
import { policyFromEnv } from "../../src/core/guard.js";
import { Masker, MASKED, parseMaskFields, resetMasker, useMasker } from "../../src/core/mask.js";
import type { Action, Assessment, Surface } from "../../src/core/types.js";
import { Ledger } from "../../src/act/ledger.js";
import { TARGET_NAMES } from "../../src/record/export/index.js";
import { checksCommand, replayCommand } from "../../src/cli/record.js";
import { FORMAT, parseTest, type SapTest, serializeTest, type Step } from "../../src/screen/format.js";
import { propose } from "../../src/record/propose.js";
import { recorderOptionsFromEnv } from "../../src/record/recorder.js";
import { parseScreen } from "../../src/screen/screen.js";
import { testCommand } from "../../src/runner/cli.js";
import { writeLibrary } from "../../src/cli/library.js";
import { showTraceCommand, traceCommand } from "../../src/trace/cli.js";
import { createServer } from "../../src/mcp/server.js";
import { FakeDiagSap } from "../helpers/diag-record-fakes.js";
import { FakeSurface } from "../helpers/fakes.js";
import { poGeneral } from "../fixtures/fiori-views.js";
import { FakeSap } from "../helpers/record-fakes.js";
import { tempDirs } from "../helpers/tmp.js";
import { FakeWda } from "../helpers/webdynpro-record-fakes.js";

const tmp = tempDirs();
afterEach(() => resetMasker());

/** Every file under a folder, as text. */
async function allText(dir: string): Promise<string> {
  const files = (await readdir(dir, { recursive: true, withFileTypes: true })).filter((f) => f.isFile());
  return (await Promise.all(files.map((f) => readFile(join(f.parentPath, f.name), "utf8")))).join("\n");
}

interface Case {
  name: string;
  surface: () => Surface;
  /** SAP_MASK_FIELDS. */
  list: string;
  /** What SAP shows in the listed field, and what the agent types into it. */
  shown: string;
  typed: string;
  /** The actions: they bring the listed field on screen, and type into it. */
  steps: Record<string, unknown>[];
}

const navigate = (a: Action): Assessment => ({ risk: "navigate", reason: a.do });

const CASES: Case[] = [
  ...(["sapgui", "webgui"] as const).map(
    (name): Case => ({
      name: name === "sapgui" ? "SAP GUI scripting" : "Web GUI",
      surface: () => {
        const f = new FakeSap(name);
        f.orders.set("5000", { customer: "CUST-7781-X", quantity: "2", rush: false });
        return f;
      },
      list: "Customer",
      shown: "CUST-7781-X",
      typed: "TYPED-4455-Z",
      steps: [
        { do: "okcode", value: "/nZA03" },
        { do: "set", id: "ctxtZORD-VBELN", value: "5000" },
        { do: "key", key: 0 },
        { do: "okcode", value: "/nZA01" },
        { do: "set", id: "ctxtZORD-KUNNR", value: "TYPED-4455-Z" },
      ],
    }),
  ),
  {
    name: "DIAG",
    surface: () => {
      const f = new FakeDiagSap();
      f.orders.set("5000", { customer: "CUST-7781-X", net: "1.250,00", material: "M-08" });
      return f;
    },
    list: "ZORD-KUNNR, ZORD-VBELN",
    shown: "CUST-7781-X",
    typed: "5000",
    steps: [
      { do: "okcode", value: "/nZA03" },
      { do: "set", id: "ZORD-VBELN", value: "5000" },
      { do: "key", key: 0 },
    ],
  },
  {
    name: "Web Dynpro",
    surface: () => {
      const f = new FakeWda();
      f.orders.set("9361", { customer: "Customer 7781 X", net: "1,250.00", items: [{ item: "Vehicle 1", quantity: "1" }] });
      return f;
    },
    list: "Customer, Order",
    shown: "Customer 7781 X",
    typed: "9361",
    steps: [
      { do: "set", id: "inp_order", value: "9361" },
      { do: "press", id: "fpm_ca_footer_toolbar_init_fpm_leave_initial_screen_1" },
    ],
  },
  {
    name: "Fiori",
    surface: () => {
      const s = new FakeSurface("fiori");
      s.add({ id: "chrome:f1", system: "XYZ", client: "100", transaction: "PurchaseOrder-manage" }, { assess: navigate, view: poGeneral, fullView: poGeneral });
      return s;
    },
    list: "Net Value",
    shown: "250.00",
    typed: "777.42",
    steps: [{ do: "set", id: "PurchaseOrderNetAmount::Value", value: "777.42" }],
  },
];

async function serverOn(c: Case, list = c.list) {
  const dir = await tmp("sap-mask-");
  const surface = c.surface();
  const ledger = new Ledger(join(dir, "ledger"), "mcp", () => new Date("2026-12-21T10:00:00Z"), {});
  const panel: Record<string, unknown>[] = [];
  const systems = { list: async () => [], logon: async () => ({}) as never, panel: () => {}, activity: (e: Record<string, unknown>) => panel.push(e) };
  const record = recorderOptionsFromEnv({ SAP_RECORD_DIR: join(dir, "rec") }, "test");
  const mask = new Masker(parseMaskFields(list));
  const { server } = createServer({ recordTools: true, policy: policyFromEnv({ SAP_WRITE: "on" }), surfaces: [surface], record, ledger, systems, pollMs: 5, mask });
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const said: string[] = [];
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text?: string }[]; structuredContent?: unknown };
    const text = r.content.map((x) => x.text ?? "").join("\n");
    said.push(text, JSON.stringify(r.structuredContent ?? null));
    return { error: r.isError === true, text };
  };
  return { dir, call, said, panel, surface, mask };
}

describe.each(CASES)("SAP_MASK_FIELDS on $name", (c) => {
  test("answers, the ledger, the recording, every export, sap_history and the side panel hold no listed value", async () => {
    const s = await serverOn(c);
    expect((await s.call("sap_record", { op: "start", name: "masked" })).error).toBe(false);
    for (const step of c.steps) {
      const r = await s.call("sap_act", { action: step });
      expect({ step, text: r.error ? r.text : "" }).toEqual({ step, text: "" });
    }
    // The field was on screen: the agent read [masked] there.
    const looked = await s.call("sap_look", {});
    expect(looked.text).toContain(MASKED);
    await s.call("sap_look", { full: true });
    await s.call("sap_history", {});
    await s.call("sap_record", { op: "code" });
    expect((await s.call("sap_record", { op: "stop" })).error).toBe(false);
    for (const to of TARGET_NAMES) await s.call("sap_record", { op: "export", name: "masked", to, replace: true });

    const files = await allText(s.dir);
    const recording = JSON.parse(await readFile(join(s.dir, "rec", "masked.saptest.json"), "utf8"));
    for (const [sink, text] of [
      ["answers", s.said.join("\n")],
      ["ledger", await allText(join(s.dir, "ledger"))],
      ["recording and exports", files],
      ["side panel", JSON.stringify(s.panel)],
    ] as const) {
      expect({ sink, shown: text.includes(c.shown) }).toEqual({ sink, shown: false });
      expect({ sink, typed: text.includes(c.typed) ? text.slice(Math.max(0, text.indexOf(c.typed) - 300), text.indexOf(c.typed) + 60) : false }).toEqual({ sink, typed: false });
    }
    // The typed value became a variable a replay asks for, as a password's does.
    expect(Object.values(recording.variables as Record<string, { secret?: boolean; description?: string }>).some((v) => v.secret && /SAP_MASK_FIELDS/.test(v.description ?? ""))).toBe(true);
    // ... and the step uses it: the placeholder is never a step's value.
    const typed = (recording.steps as { action?: { do: string; value?: string } }[]).filter((x) => x.action?.do === "set").map((x) => x.action?.value);
    expect(typed.length).toBeGreaterThan(0);
    expect(typed.filter((v) => /^\$\{masked(?:_\d+)?\}$/.test(v ?? "")).length).toBeGreaterThan(0);
    expect(files.includes(`"value": "${MASKED}"`)).toBe(false);
    // The driver acted with the value as typed: masking is on what goes out, not on what is sent to SAP.
    const { acts, log } = s.surface as { acts?: unknown; log?: { op: string; action?: Action }[] };
    const sent = Array.isArray(acts) ? (acts as Action[]) : (log ?? []).filter((l) => l.op === "act").map((l) => l.action as Action);
    expect(sent.some((a) => a.value === c.typed)).toBe(true);
  });
});

describe("code answers", () => {
  test("sap_record's code is masked as code: a learned value that is a word of the code leaves it as it is, the typed value goes", async () => {
    const c = CASES[0] as Case;
    const s = await serverOn(c);
    await s.call("sap_record", { op: "start", name: "masked" });
    for (const step of c.steps) await s.call("sap_act", { action: step });
    s.mask.learn("test");
    s.mask.learn("expect");
    const { text } = await s.call("sap_record", { op: "code" });
    expect(text).toContain('import { expect, test } from "sap-ui-automation/test";');
    expect(text).toContain('test("masked", async ({ sap }) => {');
    expect(text.includes(c.typed)).toBe(false);
    // Any other answer is masked as text.
    expect((await s.call("sap_record", { op: "status" })).text.includes("sap-ui-automation/test")).toBe(false);
  });

  test("sap_record's export shows the code it wrote, and its tidy code is code: masked as code, not as text", async () => {
    const c = CASES[0] as Case;
    const s = await serverOn(c);
    await s.call("sap_record", { op: "start", name: "masked" });
    for (const step of c.steps) await s.call("sap_act", { action: step });
    expect((await s.call("sap_record", { op: "stop" })).error).toBe(false);
    for (const w of ["test", "expect", "session", "Error", "100"]) s.mask.learn(w);
    for (const to of TARGET_NAMES) {
      const { error, text } = await s.call("sap_record", { op: "export", name: "masked", to, replace: true });
      expect({ to, error }).toEqual({ to, error: false });
      const file = (/^Written to (.+)$/m.exec(text)?.[1] ?? "").trim();
      // What the answer shows is what the file holds (its start, for a long one).
      const shown = text.slice(text.indexOf("\n") + 1).replace(/\n\.\.\. \(\d+ more characters in the file\)$/, "");
      expect({ to, shown: shown.length > 100 && (await readFile(file, "utf8")).startsWith(shown) }).toEqual({ to, shown: true });
    }
    const tidy = await s.call("sap_record", { op: "code", tidy: true, name: "masked" });
    expect(tidy.error).toBe(false);
    expect(tidy.text).toContain('import { expect, test } from "sap-ui-automation/test";');
    expect(tidy.text).toContain("Changes (tidy):");
    expect(tidy.text.includes(c.typed)).toBe(false);
  });

  test("sap_library's source is masked as code", async () => {
    const before = process.env.SAP_CODE_TOOLS;
    process.env.SAP_CODE_TOOLS = "on";
    try {
      const s = await serverOn(CASES[0] as Case, "ZORD-KUNNR");
      s.mask.learn("test");
      s.mask.learn("CUST-7781-X");
      await mkdir(join(s.dir, "rec"), { recursive: true });
      const src = 'import { expect, test } from "sap-ui-automation/test";\ntest("lookup", async ({ sap }) => {\n  await sap.set("ctxtZORD-KUNNR", "TYPED-4455-Z");\n  await expect(sap.status()).toContainText("CUST-7781-X");\n  await expect(sap.field("ctxtZORD-KUNNR")).toHaveValue(/^CUST-7781-X$/);\n});\n';
      await writeFile(join(s.dir, "rec", "lookup.sap.ts"), src);
      const { text } = await s.call("sap_library", { name: "lookup" });
      expect(text).toContain('import { expect, test } from "sap-ui-automation/test";\ntest("lookup", async ({ sap }) => {');
      expect(text).toContain(`sap.set("ctxtZORD-KUNNR", "${MASKED}")`);
      expect(text).toContain(`toContainText("${MASKED}")`);
      expect(text).toContain(`toHaveValue(/^${MASKED}$/)`);
      expect(text.includes("CUST-7781-X")).toBe(false);
    } finally {
      if (before === undefined) delete process.env.SAP_CODE_TOOLS;
      else process.env.SAP_CODE_TOOLS = before;
    }
  });
});

describe.each(CASES)("without SAP_MASK_FIELDS on $name", (c) => {
  test("the same steps show the value: the checks above are not empty", async () => {
    const s = await serverOn(c, "");
    for (const step of c.steps) await s.call("sap_act", { action: step });
    await s.call("sap_look", {});
    expect(s.said.join("\n")).toContain(c.shown);
  });
});

describe("the runner's sinks", () => {
  const RUNNER = JSON.stringify(resolve(import.meta.dir, "../../src/runner/index.ts"));
  test("trace, list output, junit, json, html and the lock hold no listed value; the test still reads it", async () => {
    const dir = await tmp("sap-mask-run-");
    await writeFile(join(dir, "sap.config.json"), JSON.stringify({ expectTimeout: 100, reporter: ["list", "junit", "json", "html"], use: { trace: "always" } }));
    await writeFile(
      join(dir, "orders.sap.ts"),
      `import { expect, test } from ${RUNNER};
test("reads the customer", async ({ sap, output }) => {
  await sap.okcode("/nZA03");
  await sap.set("ctxtZORD-VBELN", "5000");
  await sap.key(0);
  output.customer = await sap.field("ZORD-KUNNR").value();
  await expect(sap.field("ZORD-KUNNR")).toHaveValue("NOT-THIS");
});
test("types a customer", async ({ sap }) => {
  await sap.okcode("/nZA01");
  await sap.set("ctxtZORD-KUNNR", "TYPED-4455-Z");
});
`,
    );
    const fake = new FakeSap("sapgui");
    fake.orders.set("5000", { customer: "CUST-7781-X", quantity: "2", rush: false });
    const lines: string[] = [];
    const before = process.env.SAP_MASK_FIELDS;
    process.env.SAP_MASK_FIELDS = "ZORD-KUNNR";
    try {
      useMasker(process.env);
      const code = await testCommand([], { cwd: dir, surfaces: [fake], print: (l) => lines.push(l) });
      expect(code).toBe(1);
    } finally {
      if (before === undefined) delete process.env.SAP_MASK_FIELDS;
      else process.env.SAP_MASK_FIELDS = before;
    }
    const written = await allText(join(dir, "sap-results"));
    // error-context.md of the failed test (SAP-42), and the trace read as text.
    const context = await readFile(join(dir, "sap-results", "orders-reads-the-customer", "error-context.md"), "utf8");
    expect(context).toContain(MASKED);
    expect(written).toContain("reads the customer");
    expect(written).toContain(MASKED);
    expect(written.includes("CUST-7781-X")).toBe(false);
    expect(written.includes("TYPED-4455-Z")).toBe(false);
    expect(lines.join("\n").includes("CUST-7781-X")).toBe(false);
    // The passing test wrote its lock: the typed value is not in it.
    const lock = await readFile(join(dir, "orders.sap.lock.json"), "utf8");
    expect(lock).toContain("ctxtZORD-KUNNR");
    expect(lock.includes("TYPED-4455-Z")).toBe(false);
    expect(fake.acts.some((a) => a.value === "TYPED-4455-Z")).toBe(true);
  }, 20_000);

  test("a check of a listed field that fails: neither the value expected nor the value on screen is written", async () => {
    const dir = await tmp("sap-mask-expect-");
    await writeFile(join(dir, "sap.config.json"), JSON.stringify({ expectTimeout: 100, reporter: ["list", "junit", "json"], use: { trace: "always", reset: false } }));
    // As an exported test checks a listed field: against the value the person gives (SAP_VAR_MASKED).
    await writeFile(
      join(dir, "pay.sap.ts"),
      `import { expect, test } from ${RUNNER};
test("checks the salary", async ({ sap }) => {
  await expect(sap.field("wnd[0]/usr/txtQ0008-ANSAL")).toHaveValue(process.env.SAP_VAR_MASKED ?? "");
});
test("compares a value read", async ({ sap }) => {
  expect((await sap.field("wnd[0]/usr/txtQ0008-ANSAL").value()).trim()).toBe(process.env.SAP_VAR_MASKED_2 ?? "");
});
test("compares a cell", async ({ sap }) => {
  expect((await sap.grid("wnd[0]/usr/cntlGRID1/shellcont/shell").row({ PERNR: "1001" }).cell("ANSAL")).trim()).toBe(process.env.SAP_VAR_MASKED_3 ?? "");
});
`,
    );
    const surface = new FakeSurface("sapgui");
    const full = ["TRANSACTION PA20  PROGRAM MP000800  SCREEN 2000", 'WINDOW wnd[0]  "Display Basic Pay"', 'wnd[0]/usr/txtQ0008-ANSAL  field  Annual salary = "61.234,56"  (read-only)', "wnd[0]/sbar  status  S: ok"].join("\n");
    const grid = ["wnd[0]/usr/cntlGRID1/shellcont/shell  grid  2 rows, columns: PERNR=Pers.No. | ANSAL=Annual salary", "  row 0: 1001 | 62.345,67", "  row 1: 1002 | 63.456,78"].join("\n");
    surface.add({ id: "s1", system: "DEM", client: "100", transaction: "PA20" }, { fullView: full, view: full, lookId: () => grid });
    const lines: string[] = [];
    const before = { ...process.env };
    Object.assign(process.env, { SAP_MASK_FIELDS: "Annual salary", SAP_VAR_MASKED: "58.000,00", SAP_VAR_MASKED_2: "57.111,22", SAP_VAR_MASKED_3: "56.222,33" });
    try {
      useMasker(process.env);
      expect(await testCommand([], { cwd: dir, surfaces: [surface], print: (l) => lines.push(l) })).toBe(1);
    } finally {
      for (const k of ["SAP_MASK_FIELDS", "SAP_VAR_MASKED", "SAP_VAR_MASKED_2", "SAP_VAR_MASKED_3"]) if (before[k] === undefined) delete process.env[k];
      else process.env[k] = before[k];
    }
    const written = `${await allText(join(dir, "sap-results"))}\n${lines.join("\n")}`;
    expect(written).toContain("checks the salary");
    expect(written).toContain("compares a cell");
    expect(written).toContain(MASKED);
    for (const v of ["61.234,56", "58.000,00", "57.111,22", "62.345,67", "56.222,33"]) expect({ v, found: written.includes(v) }).toEqual({ v, found: false });
  }, 20_000);
});

describe("replay's sinks", () => {
  test("the printed result, --json and --junit hold no listed value", async () => {
    const dir = await tmp("sap-mask-replay-");
    const c = CASES[0] as Case;
    const s = await serverOn(c);
    await s.call("sap_record", { op: "start", name: "display" });
    for (const step of c.steps.slice(0, 3)) await s.call("sap_act", { action: step });
    await s.call("sap_record", { op: "stop" });
    const file = join(s.dir, "rec", "display.saptest.json");
    const fake = new FakeSap("sapgui");
    fake.orders.set("5000", { customer: "CUST-7781-X", quantity: "2", rush: false });
    // A question the recording did not have: the replay fails there and says the screen, the field on it.
    fake.popupsFor.set("5000", [{ title: "Customer check", text: "Go on?", question: true }]);
    // Without the list the failure shows the value: the check below is not empty.
    useMasker({});
    const plain: string[] = [];
    await replayCommand([file, "--json"], [fake], policyFromEnv({ SAP_WRITE: "off" }), (l) => plain.push(l));
    expect(plain.join("\n")).toContain("CUST-7781-X");
    fake.popups = [];
    useMasker({ SAP_MASK_FIELDS: "Customer" });
    const out: string[] = [];
    const junit = join(dir, "junit.xml");
    await replayCommand([file, "--junit", junit], [fake], policyFromEnv({ SAP_WRITE: "off" }), (l) => out.push(l));
    await replayCommand([file, "--json"], [fake], policyFromEnv({ SAP_WRITE: "off" }), (l) => out.push(l));
    expect(out.join("\n")).toContain(MASKED);
    expect(out.join("\n").includes("CUST-7781-X")).toBe(false);
    expect((await readFile(junit, "utf8").catch(() => "")).includes("CUST-7781-X")).toBe(false);
  });
});

describe("recording, then replay (defect C)", () => {
  test("the replay asks for the hidden value, types what it is given, and never the placeholder", async () => {
    const c = CASES[0] as Case;
    const s = await serverOn(c);
    await s.call("sap_record", { op: "start", name: "create" });
    for (const step of c.steps.slice(3)) await s.call("sap_act", { action: step });
    await s.call("sap_record", { op: "stop" });
    const file = join(s.dir, "rec", "create.saptest.json");
    const run = async (args: string[], path = file) => {
      const fake = new FakeSap("sapgui");
      const out: string[] = [];
      const code = await replayCommand([path, ...args], [fake], policyFromEnv({ SAP_WRITE: "off" }), (l) => out.push(l), undefined, join(s.dir, "state"));
      return { code, out: out.join("\n"), typed: fake.acts.filter((a) => a.do === "set").map((a) => a.value) };
    };
    const asked = await run([]);
    expect(asked.code).toBe(1);
    expect(asked.out).toContain("masked");
    expect(asked.typed).toEqual([]);
    const given = await run(["--var", "masked=TYPED-9999-Q"]);
    expect({ code: given.code, typed: given.typed }).toEqual({ code: 0, typed: ["TYPED-9999-Q"] });
    expect(given.out).not.toContain("TYPED-9999-Q");
    expect((await run(["--var", `masked=${MASKED}`])).typed).toEqual([]);
    // A file that holds the placeholder as a value (written by hand or by an earlier build): refused, list or no list.
    const bad = join(s.dir, "rec", "bad.saptest.json");
    await writeFile(bad, (await readFile(file, "utf8")).replaceAll("${masked}", MASKED));
    for (const list of ["", "Customer"]) {
      useMasker({ SAP_MASK_FIELDS: list });
      const r = await run([], bad);
      expect({ list, code: r.code, typed: r.typed }).toEqual({ list, code: 1, typed: [] });
      expect(r.out).toContain("never sent to SAP");
    }
    // Receipts and the failure files of the replays.
    expect((await allText(join(s.dir, "state"))).includes("TYPED-9999-Q")).toBe(false);
  });

  test("sap_replay, sap_act and the SDK refuse the placeholder", async () => {
    const c = CASES[0] as Case;
    const s = await serverOn(c);
    const before = (s.surface as FakeSap).acts;
    await s.call("sap_act", { action: { do: "okcode", value: "/nZA01" } });
    const r = await s.call("sap_act", { action: { do: "set", id: "ctxtZORD-KUNNR", value: MASKED } });
    expect(r.error).toBe(true);
    expect(r.text).toContain("not the value");
    const { connect } = await import("../../src/sdk/index.js");
    const fake = new FakeSap("sapgui");
    const sap = await connect({ surfaces: [fake] });
    await sap.okcode("/nZA01");
    await expect(sap.set("ctxtZORD-KUNNR", MASKED)).rejects.toThrow(/not the value/);
    await sap.close();
    expect([...before, ...fake.acts].filter((a) => a.do === "set")).toEqual([]);
  });

  test("a short value typed or chosen is a variable too", async () => {
    const s = await serverOn(CASES[0] as Case);
    await s.call("sap_record", { op: "start", name: "short" });
    await s.call("sap_act", { action: { do: "okcode", value: "/nZA01" } });
    await s.call("sap_act", { action: { do: "set", id: "ctxtZORD-KUNNR", value: "7" } });
    await s.call("sap_record", { op: "stop" });
    const t = JSON.parse(await readFile(join(s.dir, "rec", "short.saptest.json"), "utf8"));
    expect(t.steps[1].action.value).toBe("${masked}");
  });

  test("a listed field cleared is an empty value, not a second variable; a value typed stays one (defect J)", async () => {
    const s = await serverOn(CASES[0] as Case);
    await s.call("sap_record", { op: "start", name: "cleared" });
    await s.call("sap_act", { action: { do: "okcode", value: "/nZA01" } });
    await s.call("sap_act", { action: { do: "set", id: "ctxtZORD-KUNNR", value: "TYPED-4455-Z" } });
    const cleared = await s.call("sap_act", { action: { do: "set", id: "ctxtZORD-KUNNR", value: "" } });
    await s.call("sap_act", { action: { do: "set", id: "ctxtZORD-KUNNR", value: "TYPED-4455-Z" } });
    await s.call("sap_record", { op: "stop" });
    const file = join(s.dir, "rec", "cleared.saptest.json");
    const t = JSON.parse(await readFile(file, "utf8"));
    expect(t.steps.slice(1).map((x: { action: Action }) => x.action.value)).toEqual(["${masked}", "", "${masked}"]);
    expect(Object.keys(t.variables)).toEqual(["masked"]);
    const text = await readFile(file, "utf8");
    expect(text.includes("TYPED-4455-Z")).toBe(false);
    // The replay asks for that one value, types it, clears the field and types it again.
    const fake = new FakeSap("sapgui");
    const out: string[] = [];
    const code = await replayCommand([file, "--var", "masked=TYPED-9999-Q"], [fake], policyFromEnv({ SAP_WRITE: "off" }), (l) => out.push(l), undefined, join(s.dir, "state"));
    expect({ code, typed: fake.acts.filter((a) => a.do === "set").map((a) => a.value) }).toEqual({ code: 0, typed: ["TYPED-9999-Q", "", "TYPED-9999-Q"] });
    expect(out.join("\n")).not.toContain("TYPED-9999-Q");
    // The answer's code says what was typed: nothing. The field's line on the screen stays hidden, empty or not.
    expect(cleared.text).toContain('sap.set("ctxtZORD-KUNNR", "")');
  });

  test("two values typed into one listed field are a variable each; one value typed twice stays one (defect R)", async () => {
    const s = await serverOn(CASES[0] as Case);
    await s.call("sap_record", { op: "start", name: "two values" });
    await s.call("sap_act", { action: { do: "okcode", value: "/nZA01" } });
    // As a filter and its exclusion: two values of one field, then the first again.
    for (const value of ["=TYPED-1730-A", "!=TYPED-1730-B", "=TYPED-1730-A"]) await s.call("sap_act", { action: { do: "set", id: "ctxtZORD-KUNNR", value } });
    await s.call("sap_record", { op: "stop" });
    const file = join(s.dir, "rec", "two-values.saptest.json");
    const text = await readFile(file, "utf8");
    const t = JSON.parse(text);
    expect(t.steps.slice(1).map((x: { action: Action }) => x.action.value)).toEqual(["${masked}", "${masked_2}", "${masked}"]);
    expect(Object.keys(t.variables)).toEqual(["masked", "masked_2"]);
    expect(text).not.toMatch(/TYPED-1730/);
    for (const said of s.said) expect(said).not.toMatch(/TYPED-1730/);
    const run = async (...vars: string[]) => {
      const fake = new FakeSap("sapgui");
      const out: string[] = [];
      const code = await replayCommand([file, ...vars.flatMap((v) => ["--var", v])], [fake], policyFromEnv({ SAP_WRITE: "off" }), (l) => out.push(l), undefined, join(s.dir, "state"));
      return { code, out: out.join("\n"), typed: fake.acts.filter((a) => a.do === "set").map((a) => a.value) };
    };
    // The replay types each value where it was typed, and asks for both.
    const both = await run("masked==GIVEN-1", "masked_2=!=GIVEN-2");
    expect({ code: both.code, typed: both.typed }).toEqual({ code: 0, typed: ["=GIVEN-1", "!=GIVEN-2", "=GIVEN-1"] });
    const one = await run("masked==GIVEN-1");
    expect({ code: one.code, typed: one.typed }).toEqual({ code: 1, typed: [] });
    expect(one.out).toContain("masked_2");
  });

  test("set after the recording, the list makes each value of a field its own variable, typed or checked (defect R)", async () => {
    const steps: Step[] = ["=TYPED-1730-A", "!=TYPED-1730-B", "=TYPED-1730-A"].map((value, i) => ({
      action: { do: "set", id: "wnd[0]/usr/ctxtZORD-KUNNR", value },
      target: { id: "wnd[0]/usr/ctxtZORD-KUNNR", label: "Customer" },
      expect: [{ check: "field", id: "wnd[0]/usr/ctxtZORD-KUNNR", label: "Customer", op: "equals", value: ["CUST-A-1", "CUST-B-2", "CUST-A-1"][i] as string }],
    }));
    const t: SapTest = { format: FORMAT, name: "later", recorded: { at: "", surface: "sapgui" }, start: {}, variables: {}, steps };
    useMasker({ SAP_MASK_FIELDS: "Customer" });
    const text = serializeTest(t);
    expect(text).not.toMatch(/TYPED-1730|CUST-[AB]/);
    const back = parseTest(text);
    expect(back.steps.map((x) => x.action?.value)).toEqual(["${masked}", "${masked_3}", "${masked}"]);
    expect(back.steps.map((x) => x.expect?.[0]?.value)).toEqual(["${masked_2}", "${masked_4}", "${masked_2}"]);
  });
});

describe("files read back: a trace written before the list", () => {
  test("trace summary, steps and step, show-trace, and the library page", async () => {
    const c = CASES[0] as Case;
    const s = await serverOn(c, "");
    await s.call("sap_record", { op: "start", name: "plain", description: "for CUST-7781-X" });
    for (const step of c.steps) await s.call("sap_act", { action: step });
    await s.call("sap_record", { op: "stop" });
    const file = join(s.dir, "rec", "plain.saptest.json");
    const t = JSON.parse(await readFile(file, "utf8"));
    t.steps[2].screen = 'ctxtZORD-KUNNR  field  Customer = "CUST-7781-X"  (read-only)';
    await writeFile(file, JSON.stringify(t));
    const read = async () => {
      const out: string[] = [];
      for (const argv of [["summary"], ["steps"], ["steps", "--json"], ["step", "3"], ["step", "5"], ["step", "3", "--json"]]) await traceCommand([...argv.filter((a) => a !== "--json"), file, ...argv.filter((a) => a === "--json")], (l) => out.push(l));
      const page = join(s.dir, "page.html");
      await showTraceCommand([file, "--out", page]);
      const lib = await writeLibrary(join(s.dir, "rec"), join(s.dir, "state"));
      return [out.join("\n"), await readFile(page, "utf8"), await readFile(lib.page, "utf8"), await allText(join(s.dir, "state", "library"))];
    };
    useMasker({});
    const plain = (await read()).join("\n");
    expect(plain).toContain(c.shown);
    expect(plain).toContain(c.typed);
    useMasker({ SAP_MASK_FIELDS: "Customer" });
    for (const text of await read()) {
      expect(text).not.toContain(c.shown);
      expect(text).not.toContain(c.typed);
    }
  });

  test("a person recording's checks proposed by a date's shape: the date of a listed field is in no file, answer or page", async () => {
    // Recorded on 2026-12-22 without the list: SAP filled both dates from that day, the status bar repeats one.
    const view = [
      "TRANSACTION ZA01  PROGRAM SAPMZA01  SCREEN 4001",
      'WINDOW wnd[0]  "Create Order: Overview"',
      'wnd[0]/usr/ctxtZORD-AUDAT  field  Doc. date = "22.12.2026"  (read-only)',
      'wnd[0]/usr/ctxtZORD-KUNNR  field  Customer = "2200"  (read-only)',
      'wnd[0]/usr/ctxtZORD-KETDAT  field  Req. deliv.date = "23.12.2026"',
    ].join("\n");
    const t: SapTest = { format: FORMAT, name: "dated", recorded: { at: "2026-12-22T12:00:00Z", surface: "sapgui", actor: "person" }, start: {}, variables: {}, steps: [{ action: { do: "key", key: 0 }, after: { transaction: "ZA01", status: { type: "S", text: "Delivery on 23.12.2026" } } }] };
    t.proposed = propose(t, parseScreen(view), undefined, new Date("2026-12-22T12:00:00Z"));
    const raw = JSON.stringify(t, null, 2);
    const customer = t.proposed.findIndex((p) => p.expect?.label === "Customer") + 1;
    const read = async (list: string) => {
      const s = await serverOn(CASES[0] as Case, list);
      const file = join(s.dir, "rec", "dated.saptest.json");
      const out: string[] = [];
      const said: string[] = [];
      // Each sink reads the file as it was written, before the list.
      await mkdir(join(s.dir, "rec"), { recursive: true });
      await writeFile(file, raw);
      await checksCommand([file], (l) => out.push(l));
      const lib = await writeLibrary(join(s.dir, "rec"), join(s.dir, "state"));
      said.push(await readFile(lib.page, "utf8"), await allText(join(s.dir, "state", "library")));
      await writeFile(file, raw);
      await checksCommand([file, "--accept", String(customer)], (l) => out.push(l));
      said.push(await readFile(file, "utf8"));
      await writeFile(file, raw);
      await s.call("sap_record", { op: "assert", name: "dated", accept: "all" });
      said.push(...s.said);
      const accepted = parseTest(await readFile(file, "utf8"));
      said.push(JSON.stringify(accepted));
      return { out: out.join("\n"), said: said.join("\n"), checks: (accepted.steps[0]?.expect ?? []).filter((c) => c.check === "field").map((c) => [c.label, c.op, c.value]) };
    };
    const shape = "^\\d{2}\\.\\d{2}\\.\\d{4}$";
    const plain = await read("");
    expect(plain.out).toContain('field "Req. deliv.date" (ZORD-KETDAT) is a date after step 1 (not "23.12.2026": no step typed it there, and SAP may set it from the day it runs)');
    expect(plain.said).toContain("23.12.2026");
    expect(plain.checks).toEqual([
      ["Doc. date", "matches", shape],
      ["Customer", "equals", "2200"],
      ["Req. deliv.date", "matches", shape],
    ]);
    const masked = await read("Req. deliv.date");
    for (const text of [masked.out, masked.said]) expect(text).not.toContain("23.12.2026");
    expect(masked.out).toContain('field "Req. deliv.date" (ZORD-KETDAT) is a date after step 1 (no step typed it there, and SAP may set it from the day it runs)');
    // The unlisted date stays readable, and every check is kept: a shape holds no value.
    expect(masked.out).toContain('(not "22.12.2026"');
    expect(masked.checks).toEqual(plain.checks);
  });
});

describe("the agent CLI's sinks", () => {
  test("what it prints and the screen files it writes hold no listed value", async () => {
    const dir = await tmp("sap-mask-cli-");
    const view = [
      "TRANSACTION VA03  PROGRAM SAPMV45A  SCREEN 4001  SYSTEM XYZ (100)",
      'WINDOW wnd[0]  "Display Standard Order 4711: Overview"',
      'wnd[0]/usr/txtVBAK-VBELN  field  Standard Order = "4711"  (read-only)',
      'wnd[0]/usr/txtVBAK-NETWR  field  Net value = "2.880.000,00"  (read-only)',
      "wnd[0]/sbar  status  S: Net value 2.880.000,00 checked",
    ].join("\n");
    const surface = new FakeSurface("webgui");
    surface.add({ id: "chrome:1", system: "XYZ", client: "100", transaction: "VA03" }, { view, fullView: view, assess: navigate });
    const daemons: Daemon[] = [];
    const env = { SAP_CLI_STATE_DIR: join(dir, "state"), SAP_RECORD_DIR: join(dir, "tests"), SAP_MASK_FIELDS: "Net value", SAP_LEDGER: "off" };
    const out: string[] = [];
    try {
      for (const argv of [["look"], ["look", "--full"], ["act", '{"do":"key","key":0}']]) {
        const ctx: AgentContext = {
          env,
          cwd: dir,
          out: (l) => out.push(l),
          err: (l) => out.push(l),
          start: async (address, c) => {
            daemons.push(await startDaemon({ address, env: c.env, cwd: c.cwd, surfaces: [surface], idleMs: 60_000 }));
          },
          startTimeoutMs: 2000,
        };
        expect(await agentCommand(argv, ctx)).toBe(0);
      }
      const files = await allText(join(dir, ".sap-gui"));
      expect(files).toContain(`Net value = "${MASKED}"`);
      expect(files.includes("2.880.000,00")).toBe(false);
      expect(out.join("\n").includes("2.880.000,00")).toBe(false);
    } finally {
      for (const d of daemons) await d.close();
    }
  });
});
