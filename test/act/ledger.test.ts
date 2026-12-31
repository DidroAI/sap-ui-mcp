/**
 * The ledger: one line per action that ran, was refused or failed, through the MCP server, the SDK, the runner and
 * replay; secrets masked; the write setting and version on each entry; `ledger` and `ledger --writes` to read it.
 */
import { describe, expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { asJudged, policyFromEnv } from "../../src/guard/guard.js";
import { Registry } from "../../src/session/registry.js";
import type { Action, Assessment, Driver } from "../../src/core/types.js";
import { defaultLedgerDir, Ledger, type LedgerEntry, ledgerCommand, ledgerFromEnv, ledgerLine, mask, mayHaveWritten, NO_ANSWER, refusedOn } from "../../src/act/ledger.js";
import { replayCommand } from "../../src/cli/record.js";
import { recorderOptionsFromEnv } from "../../src/record/recorder.js";
import { configFor } from "../../src/runner/config.js";
import { runTests } from "../../src/runner/run.js";
import { connect, ledgerWithTestSurfaces, SDK_VERSION } from "../../src/sdk/session.js";
import { createServer } from "../../src/mcp/server.js";
import { SERVER_VERSION } from "../../src/core/version.js";
import { surfaceOf } from "../contract/contract.js";
import { type FioriPlace, openFiori } from "../contract/methods/fiori.js";
import { ORDER_EN } from "../contract/scenario.js";
import { FakeSurface } from "../helpers/fakes.js";
import { FakeSap } from "../helpers/record-fakes.js";
import { tempDirs } from "../helpers/tmp.js";

const tmp = tempDirs();

const DAY = "2026-12-05";
const clock = () => new Date(`${DAY}T10:00:00Z`);

async function ledgerIn() {
  const dir = await tmp("sap-ledger-");
  const ledger = new Ledger(dir, "mcp", clock);
  const entries = async (): Promise<LedgerEntry[]> =>
    (await readFile(join(dir, `${DAY}.jsonl`), "utf8").catch(() => ""))
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as LedgerEntry);
  return { dir, ledger, entries };
}

async function server(write: "on" | "off", env: Record<string, string> = {}) {
  const { dir, ledger, entries } = await ledgerIn();
  const sap = new FakeSap();
  const record = recorderOptionsFromEnv({ SAP_RECORD_DIR: dir }, "test");
  const { server } = createServer({ recordTools: true, policy: policyFromEnv({ SAP_WRITE: write, ...env }), surfaces: [sap], record, ledger, pollMs: 5 });
  const client = new Client({ name: "Claude Code", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text?: string }[] };
    return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
  };
  const act = (action: Record<string, unknown>) => call("sap_act", { action });
  return { sap, act, call, entries, dir };
}

describe("the ledger, through the MCP server", () => {
  test("a write whose screen could not be read after it: it ran and may have written, alone and in a batch", async () => {
    const { ledger, entries } = await ledgerIn();
    const surface = new FakeSurface("webgui");
    let gone = false;
    surface.add({ id: "chrome:1", system: "ABA", transaction: "ZA01" }, { assess: () => ({ risk: "commit", reason: "Save" }), onAct: () => void (gone = true), failLook: () => (gone ? new Error("the tab closed") : undefined) });
    const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "on" }), surfaces: [surface], ledger, pollMs: 5 });
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const save = { do: "key", key: 11 };
    for (const args of [save, { actions: [save] }]) {
      gone = false;
      await client.callTool({ name: "sap_act", arguments: args });
    }
    // The entry waits for a status bar that does not come: written when the next screen is read.
    gone = false;
    await client.callTool({ name: "sap_look", arguments: {} });
    const e = await entries();
    expect(e.map((x) => [x.outcome, x.risk, mayHaveWritten(x)])).toEqual([["ran", "commit", true], ["ran", "commit", true]]);
  });
  test("each action that ran is one line: who, where, what, and SAP's status bar after it", async () => {
    const s = await server("on");
    await s.act({ do: "okcode", value: "/nZA01" });
    await s.act({ do: "set", id: "ctxtZORD-KUNNR", value: "2200" });
    await s.act({ do: "key", key: 0 });
    const saved = await s.act({ do: "key", key: 11 });
    expect(saved.error).toBe(false);
    const e = await s.entries();
    expect(e.map((x) => [x.outcome, x.action.do])).toEqual([
      ["ran", "okcode"],
      ["ran", "set"],
      ["ran", "key"],
      ["ran", "key"],
    ]);
    const save = e[3]!;
    expect(save).toMatchObject({ via: "mcp", agent: "Claude Code", surface: "webgui", system: "ABA", client: "800", action: { do: "key", key: 11 }, risk: "commit" });
    expect(save.status?.text).toMatch(/Order \d+ has been saved/);
    expect(save.status?.type).toBe("S");
    expect(e[1]!.action).toEqual({ do: "set", id: "ctxtZORD-KUNNR", value: "2200" });
    expect(e[0]!.at).toBe(`${DAY}T10:00:00.000Z`);
  });

  test("SAP_WRITE=off: the refused save is in the ledger, with why: the write left for the user", async () => {
    const s = await server("off");
    await s.act({ do: "okcode", value: "/nZA01" });
    await s.act({ do: "set", id: "ctxtZORD-KUNNR", value: "2200" });
    await s.act({ do: "key", key: 0 });
    expect((await s.act({ do: "key", key: 11 })).error).toBe(true);
    const last = (await s.entries()).at(-1)!;
    expect(last).toMatchObject({ outcome: "refused", action: { do: "key", key: 11 }, risk: "commit", transaction: "ZA01" });
    expect(last.note).toContain("writes are off");
    expect(s.sap.acts.some((a) => a.do === "key" && a.key === 11)).toBe(false);
  });

  test("a batch: each action is a line, and the refused one too", async () => {
    const s = await server("off");
    // A batch stops when the screen changes (Enter leads to the overview), so it starts there.
    await s.call("sap_act", { actions: [{ do: "okcode", value: "/nZA01" }, { do: "set", id: "ctxtZORD-KUNNR", value: "2200" }, { do: "key", key: 0 }] });
    await s.call("sap_look", {});
    const r = await s.call("sap_act", { actions: [{ do: "key", key: 11 }] });
    expect(r.text).toContain("refused");
    expect((await s.entries()).map((x) => `${x.outcome} ${x.action.do}`)).toEqual(["ran okcode", "ran set", "ran key", "refused key"]);
  });

  test("an action SAP could not do is a failed line with the reason", async () => {
    const s = await server("on");
    await s.act({ do: "okcode", value: "/nZA03" });
    await s.act({ do: "set", id: "ctxtNOPE-FIELD", value: "1" });
    const last = (await s.entries()).at(-1);
    // Either the guard or the driver says no; neither runs it, and the ledger says which.
    expect(last?.action).toMatchObject({ do: "set", id: "ctxtNOPE-FIELD" });
    expect(["failed", "refused"]).toContain(last!.outcome);
    expect(last!.note).toBeTruthy();
  });
});

describe("Ledger.watch", () => {
  test("without a screen read after it, an action is written anyway: at the next act or at close", async () => {
    const { ledger, entries } = await ledgerIn();
    const sap = new FakeSap();
    const registry = new Registry([sap], policyFromEnv({}), (d) => ledger.watch(d));
    const { driver } = await registry.session();
    await driver.act({ do: "okcode", value: "/nZA03" });
    expect(await entries()).toEqual([]);
    await driver.act({ do: "okcode", value: "/n" });
    expect((await entries()).length).toBe(1);
    await registry.closeAll();
    expect((await entries()).map((e) => e.action.value)).toEqual(["/nZA03", "/n"]);
  });

  // SAP-46 T: `test` exits once its run is over; a reset cut off by the test's timeout was still sending.
  // An entry written at the exit has the time the action was sent: in that day's file, listed in its place by `ledger`.
  test("when the process exits, each entry not written yet is written: not answered as sent, at the time sent; not read after as ran; none twice", async () => {
    const dir = await tmp("sap-ledger-exit-");
    const src = (p: string) => JSON.stringify(join(import.meta.dir, "../..", p));
    const script = join(dir, "exit.ts");
    await writeFile(
      script,
      `import { Ledger } from ${src("src/act/ledger.ts")};
import { Registry } from ${src("src/session/registry.ts")};
import { policyFromEnv } from ${src("src/guard/guard.ts")};
import { FakeSap } from ${src("test/helpers/record-fakes.ts")};
class Hangs extends FakeSap {
  driver() {
    const d = super.driver();
    const act = d.act.bind(d);
    d.act = async (a) => (a.do === "key" ? new Promise<string>(() => {}) : act(a));
    return d;
  }
}
let clock = Date.parse("2026-12-22T23:59:59.000Z");
const ledger = new Ledger(${JSON.stringify(join(dir, "ledger"))}, "sdk", () => new Date(clock));
const open = async (s: FakeSap) => (await new Registry([s], policyFromEnv({}), (d) => ledger.watch(d)).session()).driver;
const read = await open(new FakeSap());
await read.act({ do: "okcode", value: "/nZA03" });
await read.look({ compact: true });
const hangs = await open(new Hangs());
clock = Date.parse("2026-12-22T23:59:59.200Z");
void hangs.act({ do: "key", key: 0 });
clock = Date.parse("2026-12-22T23:59:59.500Z");
await read.act({ do: "okcode", value: "/nZA01" });
await read.look({ compact: true });
clock = Date.parse("2026-12-23T00:00:01.000Z");
await read.act({ do: "okcode", value: "/nZA02" });
await new Promise((r) => setTimeout(r, 20));
process.exit(0);
`,
    );
    const r = Bun.spawnSync([process.execPath, script], { cwd: dir, env: { ...process.env, SAP_PASSWORD: "", SAP_LEDGER: "on" }, stdout: "pipe", stderr: "pipe", timeout: 30_000 });
    expect(r.exitCode).toBe(0);
    const read = async (day: string) =>
      (await readFile(join(dir, "ledger", `${day}.jsonl`), "utf8"))
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as LedgerEntry);
    expect((await readdir(join(dir, "ledger"))).sort()).toEqual(["2026-12-22.jsonl", "2026-12-23.jsonl"]);
    const sentDay = await read("2026-12-22");
    // Written in this order: the sent one last, at the exit.
    expect(sentDay.map((x) => [x.outcome, x.action.value ?? x.action.key, x.at.slice(11)])).toEqual([
      ["ran", "/nZA03", "23:59:59.000Z"],
      ["ran", "/nZA01", "23:59:59.500Z"],
      ["sent", 0, "23:59:59.200Z"],
    ]);
    expect((await read("2026-12-23")).map((x) => [x.outcome, x.action.value])).toEqual([["ran", "/nZA02"]]);
    const sent = sentDay[2] as LedgerEntry;
    expect(sent.note).toBe(NO_ANSWER);
    expect(sent.ms).toBeUndefined();
    // Not rated, and SAP may have run it: `ledger --writes` keeps it.
    expect(mayHaveWritten(sent)).toBe(true);
    expect(ledgerLine(sent)).toContain(`sent     ABA/800 SMEN  key 0 (not rated)  → ${NO_ANSWER}`);
    // `ledger` lists the day by time, as sent.
    for (const args of [[], ["--json"]]) {
      const out: string[] = [];
      await ledgerCommand(["--day", "2026-12-22", ...args], { SAP_LEDGER_DIR: join(dir, "ledger") }, (l) => out.push(l));
      expect(out.map((l) => (args.length ? (JSON.parse(l) as LedgerEntry).at.slice(11, 23) : l.slice(11, 19)))).toEqual(args.length ? ["23:59:59.000", "23:59:59.200", "23:59:59.500"] : ["23:59:59", "23:59:59", "23:59:59"]);
      expect(out.map((l) => /key"?:? ?0|nZA0\d/.exec(l)?.[0]?.replace(/\W+/, " "))).toEqual(["nZA03", "key 0", "nZA01"]);
    }
  }, 30_000);

  test("a driver is watched once, however often it is handed over", async () => {
    const { ledger, entries } = await ledgerIn();
    const { driver } = await new Registry([new FakeSap()], policyFromEnv({})).session();
    ledger.watch(driver);
    ledger.watch(driver);
    await driver.act({ do: "okcode", value: "/nZA03" });
    await driver.close();
    expect((await entries()).length).toBe(1);
  });

  test("a driver's own act inside its act is part of that action: one entry, one failure", async () => {
    const { ledger, entries } = await ledgerIn();
    const { driver } = await new Registry([new FakeSap()], policyFromEnv({})).session();
    const own = driver.act.bind(driver);
    // As SapguiDriver.act does for a table cell: it calls this.act with the cell's id.
    driver.act = async function (this: typeof driver, a) {
      if (a.id === "tbl" && a.row !== undefined) return this.act({ do: a.do, id: "cell", value: a.value });
      if (a.id === "cell" && a.value === "bad") throw new Error("No control cell");
      return own(a);
    };
    ledger.watch(driver);
    await expect(driver.act({ do: "set", id: "tbl", row: 99, value: "bad" })).rejects.toThrow("No control");
    await driver.act({ do: "okcode", value: "/nZA03" });
    await driver.close();
    const e = await entries();
    expect(e.map((x) => [x.outcome, x.action.id ?? x.action.value])).toEqual([
      ["failed", "tbl"],
      ["ran", "/nZA03"],
    ]);
  });

  test("the folder and its files are its owner's only", async () => {
    if (process.platform === "win32") return;
    const dir = await tmp("sap-ledger-");
    const below = join(dir, "ledger");
    const l = new Ledger(below, "mcp", clock, {});
    l.write({ outcome: "ran", session: "s", surface: "sapgui", action: { do: "key", key: 0 } });
    expect((await stat(below)).mode & 0o777).toBe(0o700);
    expect((await stat(l.file())).mode & 0o777).toBe(0o600);
  });

  test("a ledger it cannot write never fails the action", async () => {
    const dir = await tmp("sap-ledger-");
    await writeFile(join(dir, "file"), "");
    const ledger = new Ledger(join(dir, "file", "below"), "sdk", clock);
    const { driver } = await new Registry([new FakeSap()], policyFromEnv({}), (d) => ledger.watch(d)).session();
    const err = process.stderr.write;
    const said: string[] = [];
    process.stderr.write = ((s: string) => (said.push(s), true)) as typeof process.stderr.write;
    try {
      await driver.act({ do: "okcode", value: "/nZA03" });
      await driver.close();
    } finally {
      process.stderr.write = err;
    }
    expect(said.join("")).toContain("the ledger could not be written");
  });

  describe("the rating the guard judged is the one written", () => {
    // A day of its own, and a driver whose assess resolves a near id or an app title as the guard does.
    const DAY = "2026-12-09";

    /** A driver whose assess resolves a near id ("btn[1l]" -> "btn[11]") as the guard does, and rates it "commit". */
    function nearDriver(assessment: Partial<Assessment>): Driver {
      return {
        info: { id: "s1", surface: "webgui", where: "fake s1", system: "ABA", client: "800" },
        refresh: async function () {
          return this.info;
        },
        look: async () => "",
        assess: async () => ({ risk: "commit", reason: 'button "Save"', ...assessment }),
        act: async (a: Action) => `pressed ${a.id ?? a.app}`,
        screenshot: async () => Buffer.from(""),
        close: async () => {},
      } as Driver;
    }

    async function run(action: Action, assessment: Partial<Assessment>): Promise<LedgerEntry> {
      const dir = await mkdtemp(join(tmpdir(), "sap-ledger-judged-"));
      try {
        const ledger = new Ledger(dir, "mcp", () => new Date(`${DAY}T10:00:00Z`), {});
        const d = ledger.watch(nearDriver(assessment));
        const a = await d.assess(action);
        // What the server does: the act goes to the control the guard judged.
        await d.act(asJudged(action, a));
        await d.close();
        const lines = (await readFile(join(dir, `${DAY}.jsonl`), "utf8")).split("\n").filter(Boolean);
        expect(lines).toHaveLength(1);
        return JSON.parse(lines[0]!) as LedgerEntry;
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    }

    test("an id written nearly right: the ledger keeps the guard's 'commit' for the act on the judged id", async () => {
      const e = await run({ do: "press", id: "btn[1l]" } as Action, { resolved: "btn[11]" });
      expect(e.action).toEqual({ do: "press", id: "btn[11]" });
      expect(e.risk).toBe("commit");
    });

    test("an open by app title: the ledger keeps the rating for the intent opened", async () => {
      const e = await run({ do: "open", app: "Manage Orders" } as Action, { app: "#SalesOrder-manage" });
      expect(e.action).toEqual({ do: "open", app: "#SalesOrder-manage" });
      expect(e.risk).toBe("commit");
    });
  });
});

describe("masking: the ledger never holds a secret", () => {
  test("a password a surface refused to type is ***, in the action and in the note", async () => {
    const { ledger, entries } = await ledgerIn();
    const { driver } = await new Registry([new FakeSap()], policyFromEnv({})).session();
    driver.act = async (a) => {
      throw new Error(`${a.id} is a password field: this server never types a password (got ${String(a.value)}). Type it yourself.`);
    };
    ledger.watch(driver);
    await expect(driver.act({ do: "set", id: "ctxtLOGON-FIELD", value: "Hunter2!" })).rejects.toThrow("password field");
    refusedOn(driver, { do: "set", id: "ctxtLOGON-FIELD", value: "Hunter2!" }, "ctxtLOGON-FIELD is a password field: this server never types a password. Type it yourself.");
    const e = await entries();
    expect(e.map((x) => [x.outcome, x.action.value])).toEqual([
      ["failed", "***"],
      ["refused", "***"],
    ]);
    expect(JSON.stringify(e)).not.toContain("Hunter2!");
  });

  test("a value typed into a field whose name looks secret is ***; the field stays", () => {
    for (const id of ["pwdRSYST-BCODE", "wnd[0]/usr/txtZCFG-API_KEY", "ctxtZUSR-KENNWORT", "txtZ-CLIENT_SECRET", "txtZ-TOKEN"]) {
      expect(mask({ action: { do: "set", id, value: "s3cr3t-value" }, note: "typed s3cr3t-value" }, {})).toEqual({ action: { do: "set", id, value: "***" }, note: "typed ***" });
    }
    expect(mask({ action: { do: "grid", id: "shell", row: 0, col: "PASSWORD", value: "x" } }, {}).action.value).toBe("***");
  });

  test("SAP_PASSWORD and a secret-named SAP_VAR_* are *** wherever they appear", () => {
    const env = { SAP_PASSWORD: "Sommer2026", SAP_VAR_API_TOKEN: "tok-abc-123", SAP_VAR_ORDER: "4711" };
    const e = mask({ action: { do: "okcode", value: "/nZA01 Sommer2026" }, note: "sent tok-abc-123", status: { type: "E", text: "Sommer2026 is not a command" } }, env);
    expect(e).toEqual({ action: { do: "okcode", value: "/nZA01 ***" }, note: "sent ***", status: { type: "E", text: "*** is not a command" } });
    // An ordinary variable is no secret.
    expect(mask({ action: { do: "set", id: "ctxtVBAK-VBELN", value: "4711" } }, env).action.value).toBe("4711");
  });

  test("a value hidden as typed is *** where SAP's status bar repeats it too", () => {
    const e = mask({ action: { do: "set", id: "wnd[0]/usr/txtZCFG-API_KEY", value: "sk-live-abc123" }, note: "set to sk-live-abc123", status: { type: "E", text: "Entry sk-live-abc123 does not exist (check entry)" } }, {});
    expect(e).toEqual({ action: { do: "set", id: "wnd[0]/usr/txtZCFG-API_KEY", value: "***" }, note: "set to ***", status: { type: "E", text: "Entry *** does not exist (check entry)" } });
  });

  test("the ledger masks the secrets of the environment it was made from, and the secret-named variables it is given", async () => {
    const dir = await tmp("sap-ledger-");
    const before = process.env.SAP_PASSWORD;
    delete process.env.SAP_PASSWORD;
    try {
      const ledger = ledgerFromEnv("sdk", { SAP_LEDGER_DIR: dir, SAP_PASSWORD: "Herbst2026", SAP_VAR_API_TOKEN: "s3cr3tTOKEN" })!;
      ledger.hide({ api_token: "tok-123", order: "4711" });
      ledger.write({ outcome: "ran", session: "s", surface: "sapgui", action: { do: "set", id: "txtZCFG-ENDPOINT", value: "https://x?key=s3cr3tTOKEN&pw=Herbst2026&t=tok-123&o=4711" } });
      const text = await readFile(ledger.file(), "utf8");
      expect(JSON.parse(text).action.value).toBe("https://x?key=***&pw=***&t=***&o=4711");
    } finally {
      if (before !== undefined) process.env.SAP_PASSWORD = before;
    }
  });

  test("the ledger masks with the process's own SAP_PASSWORD", async () => {
    const { ledger, entries } = await ledgerIn();
    const before = process.env.SAP_PASSWORD;
    process.env.SAP_PASSWORD = "Winter2026";
    try {
      ledger.write({ outcome: "failed", session: "s", surface: "sapgui", action: { do: "set", id: "ctxtZ-NOTE", value: "pw Winter2026" }, note: "no field for Winter2026" });
    } finally {
      if (before === undefined) delete process.env.SAP_PASSWORD;
      else process.env.SAP_PASSWORD = before;
    }
    expect((await entries())[0]).toMatchObject({ action: { value: "pw ***" }, note: "no field for ***" });
  });

  test("an ordinary value is kept as typed", async () => {
    const { ledger, entries } = await ledgerIn();
    const { driver } = await new Registry([new FakeSap()], policyFromEnv({}), (d) => ledger.watch(d)).session();
    await driver.act({ do: "okcode", value: "/nZA01" });
    await driver.act({ do: "set", id: "ctxtZORD-KUNNR", value: "2200" });
    await driver.close();
    expect((await entries()).map((x) => x.action.value)).toEqual(["/nZA01", "2200"]);
  });
});

describe("settings and reading", () => {
  test("SAP_LEDGER: on by default, off turns it off, anything else is an error; SAP_LEDGER_DIR moves it", () => {
    expect(ledgerFromEnv("mcp", { SAP_LEDGER_DIR: "/x" })?.dir).toBe("/x");
    expect(ledgerFromEnv("mcp", { SAP_LEDGER: "off" })).toBeUndefined();
    expect(() => ledgerFromEnv("mcp", { SAP_LEDGER: "yes" })).toThrow('SAP_LEDGER must be on or off (got "yes")');
  });

  test("the default folder is the user's local state, per platform", () => {
    expect(defaultLedgerDir({ LOCALAPPDATA: "C:\\Users\\a\\AppData\\Local" }, "win32", "C:\\Users\\a")).toContain(join("sap-ui-automation", "ledger"));
    expect(defaultLedgerDir({}, "darwin", "/Users/a")).toBe(join("/Users/a", "Library", "Logs", "sap-ui-automation", "ledger"));
    expect(defaultLedgerDir({}, "linux", "/home/a")).toBe(join("/home/a", ".local", "state", "sap-ui-automation", "ledger"));
    expect(defaultLedgerDir({ XDG_STATE_HOME: "/s" }, "linux", "/home/a")).toBe(join("/s", "sap-ui-automation", "ledger"));
  });

  test("ledger prints a day as lines a person reads; --json as written", async () => {
    const s = await server("off");
    await s.act({ do: "okcode", value: "/nZA01" });
    await s.act({ do: "set", id: "ctxtZORD-KUNNR", value: "2200" });
    await s.act({ do: "key", key: 0 });
    await s.act({ do: "key", key: 11 });
    const out: string[] = [];
    expect(await ledgerCommand(["--day", DAY], { SAP_LEDGER_DIR: s.dir }, (l) => out.push(l))).toBe(0);
    // The transaction is the one the action was sent from.
    expect(out[0]).toBe(`${DAY} 10:00:00  ran      ABA/800 SMEN  okcode "/nZA01"  · Claude Code, writes off`);
    expect(out[3]).toMatch(/^2026-12-05 10:00:00 {2}refused {2}ABA\/800 ZA01 {2}key 11 \(may write\) {2}→ .*writes are off.* · Claude Code, writes off$/);
    const json: string[] = [];
    await ledgerCommand(["--day", DAY, "--json"], { SAP_LEDGER_DIR: s.dir }, (l) => json.push(l));
    expect(JSON.parse(json[0]!).action).toEqual({ do: "okcode", value: "/nZA01" });
  });

  test("ledger says when a day has nothing, and refuses an unknown option or a bad date", async () => {
    const out: string[] = [];
    await ledgerCommand(["--day", "2020-01-01"], { SAP_LEDGER_DIR: "/nonexistent-ledger" }, (l) => out.push(l));
    expect(out[0]).toContain("Nothing in the ledger for 2020-01-01");
    await expect(ledgerCommand(["--all"], {}, () => {})).rejects.toThrow("Unknown option --all");
    await expect(ledgerCommand(["--day", "yesterday"], {}, () => {})).rejects.toThrow("--day takes a date as YYYY-MM-DD");
  });

  test("ledgerLine says the row (and column) of a table cell", () => {
    const base = { at: `${DAY}T10:00:00.000Z`, via: "mcp" as const, outcome: "ran" as const, session: "s", surface: "sapgui", system: "ABA", client: "800", transaction: "VA01" };
    expect(ledgerLine({ ...base, action: { do: "set", id: "ctxtRV45A-MABNR", row: 0, value: "M-17" } })).toContain('set ctxtRV45A-MABNR row 0 "M-17"');
    expect(ledgerLine({ ...base, action: { do: "set", id: "grid", row: 3, col: "MATNR", value: "M-18" } })).toContain('set grid row 3 col MATNR "M-18"');
    expect(ledgerLine({ ...base, action: { do: "set", id: "ctxtVBAK-AUART", value: "OR" } })).toContain('set ctxtVBAK-AUART "OR"');
  });
  test("ledgerLine shows a status bar after an action that ran", () => {
    const line = ledgerLine({ at: `${DAY}T10:00:00.000Z`, via: "sdk", outcome: "ran", session: "s", surface: "sapgui", system: "DEV", client: "100", transaction: "VA01", action: { do: "key", key: 11 }, risk: "commit", status: { type: "S", text: "Standard Order 12345 has been saved" } });
    expect(line).toBe(`${DAY} 10:00:00  ran      DEV/100 VA01  key 11 (may write)  → S: Standard Order 12345 has been saved  · sdk`);
  });
});

describe("no secret slips through", () => {
  test("a long value is masked whole, then cut: no part of a secret is left in the note or the value", async () => {
    const { dir, entries } = await ledgerIn();
    const jwt = `eyJ${"A".repeat(397)}`;
    const pw = "Sup3rS3cret!";
    const l = new Ledger(dir, "mcp", clock, { SAP_PASSWORD: pw });
    l.write({ outcome: "ran", session: "s", surface: "sapgui", action: { do: "set", id: "ZCLIENT_SECRET", value: jwt }, note: `set ZCLIENT_SECRET = "${jwt}" (typed, sent with the next Enter)` });
    l.write({ outcome: "ran", session: "s", surface: "sapgui", action: { do: "set", id: "TXT", value: `${"x".repeat(296)}${pw}` } });
    const text = await readFile(l.file(), "utf8");
    expect(text).not.toContain("eyJA");
    expect(text).not.toContain("Sup3");
    const e = await entries();
    expect(e[0]!.action.value).toBe("***");
    expect(e[0]!.note).toBe('set ZCLIENT_SECRET = "***" (typed, sent with the next Enter)');
    expect(e[1]!.action.value).toBe(`${"x".repeat(296)}***`);
  });

  test("a long ordinary text is still cut", async () => {
    const { ledger, entries } = await ledgerIn();
    ledger.write({ outcome: "ran", session: "s", surface: "sapgui", action: { do: "set", id: "TXT", value: "y".repeat(400) }, note: "n".repeat(400), status: { text: "s".repeat(400) } });
    const [e] = await entries();
    expect(e!.action.value).toBe(`${"y".repeat(300)}…`);
    expect(e!.note).toBe(`${"n".repeat(300)}…`);
    expect(e!.status?.text).toBe(`${"s".repeat(300)}…`);
  });

  test("a value hidden for its field stays hidden in the entries after it (DIAG's next note, a status bar)", async () => {
    const { dir, entries } = await ledgerIn();
    const l = new Ledger(dir, "mcp", clock, {});
    l.write({ outcome: "ran", session: "s", surface: "sapgui", action: { do: "set", id: "ZTOKEN", value: "abc-secret-1" }, note: "typed, sent with the next Enter" });
    l.write({ outcome: "ran", session: "s", surface: "sapgui", action: { do: "key", key: 0 }, note: 'ZTOKEN shows "" after this step, not the typed "abc-secret-1"', status: { type: "E", text: "Token abc-secret-1 invalid" } });
    expect(await readFile(l.file(), "utf8")).not.toContain("abc-secret-1");
    expect((await entries())[1]).toMatchObject({ note: 'ZTOKEN shows "" after this step, not the typed "***"', status: { text: "Token *** invalid" } });
  });

  test("a refusal before the driver rated the action: a typed value is *** (its target may be a password field)", async () => {
    const { dir, entries } = await ledgerIn();
    const l = new Ledger(dir, "mcp", clock, {});
    const info = { id: "s", surface: "fiori" as const, where: "", transaction: "SU01" };
    l.refused(info, { do: "set", id: "__input3", value: "Init#2026" }, "this session is in a transaction the agent may not work in: SU01 is in SAP_BLOCK_TCODES");
    // Rated by the driver: its target is known, and an ordinary value is kept.
    l.refused(info, { do: "set", id: "__input4", value: "4711" }, "this action may write", "commit");
    // The command field is never a password field, and an okcode names no target.
    l.refused(info, { do: "set", id: "wnd[0]/tbar[0]/okcd", value: "/nSE16" }, '"set" on the command field is not allowed');
    l.refused(info, { do: "okcode", value: "/nSE16" }, "SE16 is in SAP_BLOCK_TCODES");
    expect((await entries()).map((x) => x.action.value)).toEqual(["***", "4711", "/nSE16", "/nSE16"]);
  });

  test("a batch refused up front (SAP_BLOCK_TCODES, the command field) is in the ledger, as a single action is", async () => {
    const s = await server("on", { SAP_BLOCK_TCODES: "SE16" });
    const batch = await s.call("sap_act", { actions: [{ do: "okcode", value: "/nSE16" }] });
    expect(batch.text).toContain("Nothing ran");
    expect((await s.act({ do: "set", id: "wnd[0]/tbar[0]/okcd", value: "=SAVE" })).error).toBe(true);
    // A command set on the command field is that okcode, judged and logged as one.
    expect((await s.act({ do: "set", id: "wnd[0]/tbar[0]/okcd", value: "/nSE16" })).error).toBe(true);
    const e = await s.entries();
    expect(e.map((x) => [x.outcome, x.action.do, x.action.value])).toEqual([
      ["refused", "okcode", "/nSE16"],
      ["refused", "set", "=SAVE"],
      ["refused", "okcode", "/nSE16"],
    ]);
    expect(e[0]!.note).toContain("SE16");
  });

  test('sap_replay: a secret-named variable is *** in the ledger, from "variables" and from the recording', async () => {
    const s = await server("on");
    await s.call("sap_record", { op: "start", name: "lookup" });
    await s.act({ do: "okcode", value: "/nZA03" });
    await s.act({ do: "set", id: "ctxtZORD-VBELN", value: "5000" });
    await s.call("sap_record", { op: "variable", name: "api_token", value: "5000" });
    await s.call("sap_record", { op: "stop" });
    const before = (await s.entries()).length;
    for (const variables of [undefined, { api_token: "5000" }]) {
      const r = await s.call("sap_replay", { name: "lookup", ...(variables ? { variables } : {}) });
      expect(r.text).not.toContain("FAIL");
      await s.call("sap_look", {});
    }
    const after = (await s.entries()).slice(before);
    const sets = after.filter((x) => x.action.id === "ctxtZORD-VBELN");
    expect(sets.length).toBe(2);
    expect(sets.every((x) => x.action.value === "***")).toBe(true);
    expect(JSON.stringify(after)).not.toContain("5000");
  });
});

describe("the SDK's and the runner's ledger", () => {
  /** Runs `f` with these process environment variables and a ledger on the fake surfaces, then puts them back. */
  async function withProcessEnv<T>(vars: Record<string, string | undefined>, f: () => Promise<T>): Promise<T> {
    const was = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
    const put = (v: Record<string, string | undefined>) => {
      for (const [k, x] of Object.entries(v)) {
        if (x === undefined) delete process.env[k];
        else process.env[k] = x;
      }
    };
    put(vars);
    ledgerWithTestSurfaces(true);
    try {
      return await f();
    } finally {
      ledgerWithTestSurfaces(false);
      put(was);
    }
  }
  const read = async (dir: string) => readFile(join(dir, `${new Date().toISOString().slice(0, 10)}.jsonl`), "utf8").catch(() => "");

  test("SAP_LEDGER=off in the process environment wins over a script's env", async () => {
    const dir = await tmp("sap-ledger-");
    await withProcessEnv({ SAP_LEDGER: "off" }, async () => {
      const sap = await connect({ surfaces: [new FakeSap()], env: { SAP_LEDGER_DIR: dir } });
      await sap.okcode("/nZA03");
      await sap.close();
    });
    expect(await read(dir)).toBe("");
  });

  test("the process's SAP_PASSWORD is masked even when a script passes its own env", async () => {
    const dir = await tmp("sap-ledger-");
    await withProcessEnv({ SAP_LEDGER: undefined, SAP_PASSWORD: "Fruehling2026" }, async () => {
      const sap = await connect({ surfaces: [new FakeSap()], env: { SAP_LEDGER_DIR: dir } });
      await sap.okcode("/nZA03");
      await sap.set("ctxtZORD-VBELN", "pw Fruehling2026");
      await sap.close();
    });
    const text = await read(dir);
    expect(text).toContain("pw ***");
    expect(text).not.toContain("Fruehling2026");
  });

  test("sap-ui-automation test: a secret-named --var is *** in the ledger (withLedgerSecrets)", async () => {
    const dir = await tmp("sap-runner-ledger-");
    const ledgerDir = join(dir, "ledger");
    const runner = JSON.stringify(join(import.meta.dir, "../../src/runner/index.ts"));
    await writeFile(
      join(dir, "lookup.sap.ts"),
      `// @sap-workflow ${JSON.stringify({ description: "Look up", inputs: { api_token: "a token" }, verifies: "the field" })}
import { test } from ${runner};
test("lookup", async ({ sap, input }) => {
  await sap.okcode("/nZA03");
  await sap.set("ctxtZORD-VBELN", input("api_token"));
});
`,
    );
    const r = await withProcessEnv({ SAP_LEDGER: undefined, SAP_LEDGER_DIR: ledgerDir }, async () => runTests({ config: await configFor(dir), surfaces: [new FakeSap()], inputs: { api_token: "tok-live-123" } }));
    expect(r.tests.map((t) => t.status)).toEqual(["passed"]);
    const text = await read(ledgerDir);
    expect(text).toContain('"id":"ctxtZORD-VBELN","value":"***"');
    expect(text).not.toContain("tok-live-123");
  });
});

/** Each entry says the write setting it ran under and the version that wrote it; `ledger --writes` lists what may have written. */
describe("the write setting in the ledger", () => {
  // A day and a server of their own (not the ones above): the server here records nothing.
  const DAY = "2026-12-16";
  const clock = () => new Date(`${DAY}T10:00:00Z`);

  const read = async (dir: string, day = DAY): Promise<LedgerEntry[]> =>
    (await readFile(join(dir, `${day}.jsonl`), "utf8").catch(() => ""))
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as LedgerEntry);

  async function server(write: "on" | "off") {
    const dir = await tmp("sap-ledger-writes-");
    const ledger = new Ledger(dir, "mcp", clock, {});
    const sap = new FakeSap();
    const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: write }), surfaces: [sap], ledger, pollMs: 5 });
    const client = new Client({ name: "Claude Code", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const act = async (action: Record<string, unknown>) => {
      const r = (await client.callTool({ name: "sap_act", arguments: { action } })) as { isError?: boolean };
      return r.isError === true;
    };
    return { dir, sap, act };
  }

  /** Opens ZA01, types a customer, Enter, then Save (F11): under off the save is refused. */
  async function order(s: Awaited<ReturnType<typeof server>>) {
    await s.act({ do: "okcode", value: "/nZA01" });
    await s.act({ do: "set", id: "ctxtZORD-KUNNR", value: "2200" });
    await s.act({ do: "key", key: 0 });
    return s.act({ do: "key", key: 11 });
  }

  describe("each entry says the write setting and the server version", () => {
    test("the MCP server, writes on: every line says write on and the server's version", async () => {
      const s = await server("on");
      expect(await order(s)).toBe(false);
      const e = await read(s.dir);
      expect(e).toHaveLength(4);
      for (const x of e) expect(x).toMatchObject({ write: "on", version: SERVER_VERSION });
    });

    test("the MCP server, writes off: the refusal and the reads that ran say write off; the save never reached SAP", async () => {
      const s = await server("off");
      expect(await order(s)).toBe(true);
      const e = await read(s.dir);
      expect(e.map((x) => [x.outcome, x.write, x.version])).toEqual([
        ["ran", "off", SERVER_VERSION],
        ["ran", "off", SERVER_VERSION],
        ["ran", "off", SERVER_VERSION],
        ["refused", "off", SERVER_VERSION],
      ]);
      expect(s.sap.acts.some((a) => a.do === "key" && a.key === 11)).toBe(false);
    });

    test("ledgerFromEnv takes SAP_WRITE from the environment (confirm reads as off); a caller with a policy sets it", () => {
      expect(ledgerFromEnv("mcp", { SAP_LEDGER_DIR: "/x" })?.writes).toBe("on");
      expect(ledgerFromEnv("mcp", { SAP_LEDGER_DIR: "/x", SAP_WRITE: "off" })?.writes).toBe("off");
      expect(ledgerFromEnv("mcp", { SAP_LEDGER_DIR: "/x", SAP_WRITE: "confirm" })?.writes).toBe("off");
    });

    test("an SDK script: write as its options say (narrower than the environment), and the SDK's version", async () => {
      const dir = await tmp("sap-ledger-writes-");
      ledgerWithTestSurfaces(true);
      try {
        const sap = await connect({ surfaces: [new FakeSap()], write: "off", env: { SAP_LEDGER_DIR: dir } });
        await sap.okcode("/nZA03");
        await sap.close();
      } finally {
        ledgerWithTestSurfaces(false);
      }
      const e = await read(dir, new Date().toISOString().slice(0, 10));
      expect(e.length).toBeGreaterThan(0);
      for (const x of e) expect(x).toMatchObject({ via: "sdk", write: "off", version: SDK_VERSION });
    });

    test("replay: the write setting written is the policy it runs under, not the environment's", async () => {
      const dir = await tmp("sap-ledger-writes-");
      const ledger = new Ledger(dir, "replay", clock, {});
      // A replay of no file fails before any step: the ledger is set up from the policy all the same.
      await replayCommand([], [new FakeSap()], policyFromEnv({ SAP_WRITE: "off" }), () => {}, ledger).catch(() => {});
      expect(ledger.writes).toBe("off");
    });

    test("the line a person reads says writes off", () => {
      const line = ledgerLine({ at: `${DAY}T10:00:00.000Z`, via: "mcp", agent: "Claude Code", write: "off", version: "0.7.5", outcome: "ran", session: "s", surface: "sapgui", system: "ABA", client: "800", transaction: "VA03", action: { do: "okcode", value: "/nVA03" }, risk: "navigate" });
      expect(line).toBe(`${DAY} 10:00:00  ran      ABA/800 VA03  okcode "/nVA03"  · Claude Code, writes off`);
    });
  });

  describe("ledger --writes: only the actions that may have written", () => {
    const base = { via: "mcp" as const, agent: "Claude Code", write: "on" as const, version: "0.7.5", session: "s", surface: "sapgui", system: "ABA", client: "800", transaction: "VA02" };
    const entries: LedgerEntry[] = [
      { ...base, at: `${DAY}T10:00:00.000Z`, outcome: "ran", action: { do: "set", id: "ctxtVBAK-VBELN", value: "4711" }, risk: "read" },
      { ...base, at: `${DAY}T10:00:01.000Z`, outcome: "ran", action: { do: "key", key: 0 }, risk: "navigate" },
      { ...base, at: `${DAY}T10:00:02.000Z`, outcome: "ran", action: { do: "key", key: 11 }, risk: "commit", status: { type: "S", text: "Order 4711 has been saved" } },
      { ...base, at: `${DAY}T10:00:03.000Z`, outcome: "failed", action: { do: "press", id: "btn[11]" }, risk: "commit", note: "timeout" },
      { ...base, at: `${DAY}T10:00:04.000Z`, outcome: "refused", action: { do: "key", key: 11 }, risk: "commit", note: "writes are off", write: "off" },
      { ...base, at: `${DAY}T10:00:05.000Z`, outcome: "ran", action: { do: "okcode", value: "/n" } },
    ];
    async function ledgerDir() {
      const dir = await tmp("sap-ledger-writes-");
      await Bun.write(join(dir, `${DAY}.jsonl`), `${entries.map((e) => JSON.stringify(e)).join("\n")}\n`);
      return dir;
    }

    test("lists what ran or failed rated 'may write', and what was never rated; not reads, navigation or refusals", async () => {
      const dir = await ledgerDir();
      const out: string[] = [];
      expect(await ledgerCommand(["--day", DAY, "--writes"], { SAP_LEDGER_DIR: dir }, (l) => out.push(l))).toBe(0);
      expect(out).toHaveLength(3);
      expect(out[0]).toContain("key 11 (may write)  → S: Order 4711 has been saved");
      expect(out[1]).toMatch(/failed .*press btn\[11\] \(may write\)/);
      expect(out[2]).toContain('okcode "/n" (not rated)');
    });

    test("--writes with --json: the same entries, as written", async () => {
      const dir = await ledgerDir();
      const out: string[] = [];
      await ledgerCommand(["--writes", "--json", "--day", DAY], { SAP_LEDGER_DIR: dir }, (l) => out.push(l));
      expect(out.map((l) => (JSON.parse(l) as LedgerEntry).at.slice(11, 19))).toEqual(["10:00:02", "10:00:03", "10:00:05"]);
    });

    test("an entry without an outcome is shown as unreadable and the listing goes on to the save after it", async () => {
      const dir = await tmp("sap-ledger-writes-");
      const odd = JSON.stringify({ at: `${DAY}T10:00:01Z`, action: { do: "key", key: 11 } });
      await Bun.write(join(dir, `${DAY}.jsonl`), [JSON.stringify(entries[0]), odd, JSON.stringify(entries[2])].join("\n"));
      for (const args of [[], ["--writes"]]) {
        const out: string[] = [];
        expect(await ledgerCommand(["--day", DAY, ...args], { SAP_LEDGER_DIR: dir }, (l) => out.push(l))).toBe(0);
        expect(out.filter((l) => l.startsWith("(a line that is not a ledger entry"))).toHaveLength(1);
        expect(out.at(-1)).toContain("key 11 (may write)  → S: Order 4711 has been saved");
      }
    });

    test("a day without any: says so", async () => {
      const dir = await tmp("sap-ledger-writes-");
      await Bun.write(join(dir, `${DAY}.jsonl`), `${JSON.stringify(entries[0])}\n`);
      const out: string[] = [];
      await ledgerCommand(["--day", DAY, "--writes"], { SAP_LEDGER_DIR: dir }, (l) => out.push(l));
      expect(out).toEqual([`No action that may have written on ${DAY}.`]);
    });

    test("a person's step that may have written is listed, marked person (a Save by hand); one rated read (a tree folder opened by hand) is not", async () => {
      const tree = "wnd[0]/usr/cntlIMAGE_CONTAINER/shellcont/shell/shellcont[0]/shell";
      const person = { via: "person" as const, write: "off" as const, version: "0.8.4", session: "s", surface: "webgui", system: "S4H", client: "300", transaction: "SMEN" };
      const folder: LedgerEntry[] = [
        { ...person, at: `${DAY}T10:00:06.000Z`, outcome: "ran", action: { do: "tree", id: tree, node: "0000000013", how: "expand" }, risk: "read" },
        { ...person, at: `${DAY}T10:00:07.000Z`, outcome: "ran", action: { do: "tree", id: tree, node: "0000000013", how: "collapse" }, risk: "read" },
      ];
      const save: LedgerEntry = { ...person, at: `${DAY}T10:00:08.000Z`, transaction: "VA01", outcome: "ran", action: { do: "key", key: 11 }, risk: "commit", status: { type: "S", text: "Standard Order 12345 has been saved" } };
      // A click the recorder could not map: it cannot tell what it did, so it may have written.
      const unmapped: LedgerEntry = { ...person, at: `${DAY}T10:00:09.000Z`, outcome: "ran", action: { do: "by hand", value: `action/8/${tree}` }, risk: "commit" };
      const run = async (lines: LedgerEntry[], ...args: string[]) => {
        const dir = await tmp("sap-ledger-writes-");
        await Bun.write(join(dir, `${DAY}.jsonl`), `${lines.map((e) => JSON.stringify(e)).join("\n")}\n`);
        const out: string[] = [];
        await ledgerCommand(["--day", DAY, "--writes", ...args], { SAP_LEDGER_DIR: dir }, (l) => out.push(l));
        return out;
      };
      const writes = await run([...entries, ...folder, save, unmapped]);
      expect(writes.map((l) => l.slice(11, 19))).toEqual(["10:00:02", "10:00:03", "10:00:05", "10:00:08", "10:00:09"]);
      expect(writes[3]).toBe(`${DAY} 10:00:08  ran      S4H/300 VA01  key 11 (may write)  → S: Standard Order 12345 has been saved  · person, writes off`);
      expect(writes[4]).toContain(`by hand "action/8/${tree}" (may write)`);
      expect(writes.join("\n")).not.toContain("tree ");
      const json = await run([...entries, ...folder, save, unmapped], "--json");
      expect(json.map((l) => (JSON.parse(l) as LedgerEntry).at.slice(11, 19))).toEqual(["10:00:02", "10:00:03", "10:00:05", "10:00:08", "10:00:09"]);
      // Two-way: a day with only the person's Save lists it, as text and as JSON; with only the folders, none.
      expect(await run([...folder, save])).toEqual(writes.slice(3, 4));
      expect((await run([...folder, save], "--json")).map((l) => JSON.parse(l) as LedgerEntry)).toEqual([save]);
      expect(await run(folder)).toEqual([`No action that may have written on ${DAY}.`]);
    });

    test("writes off through the server: --writes lists no save, the refused one stays in the plain listing", async () => {
      const s = await server("off");
      await order(s);
      const all: string[] = [];
      const writes: string[] = [];
      await ledgerCommand(["--day", DAY], { SAP_LEDGER_DIR: s.dir }, (l) => all.push(l));
      await ledgerCommand(["--day", DAY, "--writes"], { SAP_LEDGER_DIR: s.dir }, (l) => writes.push(l));
      expect(all.some((l) => l.includes("refused") && l.includes("key 11"))).toBe(true);
      expect(writes.some((l) => l.includes("key 11"))).toBe(false);
    });
  });
});

/**
 * SAP-199: a Fiori draft keeps each change on the server at once, and Discard deletes it. The guard runs both on the
 * session's own draft with writes off (SAP-164), and on any draft with writes on; the ledger marks them "(may write)"
 * all the same, so that `ledger --writes` lists them. The guard's verdicts do not change.
 */
describe("a Fiori draft's changes in the ledger", () => {
  // A day of its own, and the contract's Fiori app (an order with a draft) on the server.
  const DAY = "2026-12-17";
  const clock = () => new Date(`${DAY}T00:30:00Z`);

  async function on(at: FioriPlace, write: "on" | "off") {
    const dir = await tmp("sap-ledger-draft-");
    const ledger = new Ledger(dir, "mcp", clock, {});
    const o = await openFiori(ORDER_EN, at);
    const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: write }), surfaces: [surfaceOf("fiori", o)], ledger, pollMs: 5 });
    const client = new Client({ name: "Claude Code", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const act = async (args: Record<string, unknown>) => {
      const r = (await client.callTool({ name: "sap_act", arguments: args })) as { isError?: boolean };
      return r.isError === true;
    };
    const entries = async (): Promise<LedgerEntry[]> => {
      await client.close();
      return (await readFile(join(dir, `${DAY}.jsonl`), "utf8").catch(() => ""))
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as LedgerEntry);
    };
    const writes = async () => {
      const out: string[] = [];
      await ledgerCommand(["--day", DAY, "--writes"], { SAP_LEDGER_DIR: dir }, (l) => out.push(l));
      return out;
    };
    const userEdits = () => {
      o.world.place = "draft";
      o.world.draw();
    };
    return { o, act, entries, writes, userEdits };
  }

  const TYPE = { do: "set", id: "reference", value: "PO-1" };
  const ran = (e: LedgerEntry[], what: (a: Record<string, unknown>) => boolean) => e.find((x) => x.outcome === "ran" && what(x.action));

  describe("writes off: the session's own draft (the hand-over of Edit)", () => {
    test("typing into it and Discard Draft run, and the ledger marks both 'may write'", async () => {
      const s = await on("object", "off");
      expect(await s.act({ do: "press", id: "edit" })).toBe(true);
      s.userEdits();
      expect(await s.act(TYPE)).toBe(false);
      expect(await s.act({ do: "key", key: "Tab" })).toBe(false);
      expect(await s.act({ do: "press", id: "discard" })).toBe(false);
      const e = await s.entries();
      const set = ran(e, (a) => a.do === "set" || a.do === "fill");
      const discard = ran(e, (a) => a.do === "press" && String(a.id).endsWith("discard"));
      const tab = ran(e, (a) => a.do === "key");
      expect(set && mayHaveWritten(set)).toBe(true);
      expect(discard && mayHaveWritten(discard)).toBe(true);
      // The guard's rating is kept: it ran them as no write.
      expect(set?.risk).not.toBe("commit");
      expect(discard?.risk).not.toBe("commit");
      // Tab moves: not a write.
      expect(tab && mayHaveWritten(tab)).toBe(false);
      const out = await s.writes();
      expect(out.some((l) => l.includes("reference") && l.includes("(may write)"))).toBe(true);
      expect(out.some((l) => l.includes("discard") && l.includes("(may write)"))).toBe(true);
      expect(out.some((l) => l.includes("key Tab"))).toBe(false);
    });
  });

  describe("writes on: any draft", () => {
    test("typing into a draft and Discard are marked 'may write'", async () => {
      const s = await on("draft", "on");
      expect(await s.act(TYPE)).toBe(false);
      expect(await s.act({ do: "press", id: "discard" })).toBe(false);
      const e = await s.entries();
      expect(e.filter((x) => x.outcome === "ran").map((x) => mayHaveWritten(x))).toEqual([true, true]);
    });
    test("typing into a page that is no draft is not (two-way)", async () => {
      const s = await on("entry", "on");
      expect(await s.act({ do: "set", id: "order", value: "4711" })).toBe(false);
      const e = await s.entries();
      expect(e.filter((x) => x.outcome === "ran").map((x) => mayHaveWritten(x))).toEqual([false]);
    });
  });

  describe("writes off: the user's own draft is still refused (two-way)", () => {
    test("typing and Discard are refused, and --writes lists neither", async () => {
      const s = await on("draft", "off");
      expect(await s.act(TYPE)).toBe(true);
      expect(await s.act({ do: "press", id: "discard" })).toBe(true);
      expect(s.o.sent()).toEqual([]);
      expect(await s.writes()).toEqual([`No action that may have written on ${DAY}.`]);
    });
  });

  describe("the line a person reads", () => {
    test("a draft change says '(may write)' and keeps the guard's rating in the JSON", () => {
      const e: LedgerEntry = { at: `${DAY}T00:30:06.000Z`, via: "mcp", write: "off", outcome: "ran", session: "s", surface: "fiori", action: { do: "set", id: "reference", value: "X" }, risk: "navigate", draft: true };
      expect(ledgerLine(e)).toContain('set reference "X" (may write)');
      expect(mayHaveWritten(e)).toBe(true);
      expect(mayHaveWritten({ ...e, outcome: "refused" })).toBe(false);
      const { draft: _d, ...plain } = e;
      expect(mayHaveWritten(plain)).toBe(false);
    });
  });

  describe("the ledger's watch passes the write setting on to the driver", () => {
    test("assess gets the options the caller gave: with writes on, a Fiori page is not judged as with writes off", async () => {
      const seen: unknown[] = [];
      const driver = {
        info: { id: "s1", surface: "fiori", where: "fake" },
        assess: async (_a: unknown, o?: unknown) => (seen.push(o), { risk: "read", reason: "r" }),
        act: async () => "",
        look: async () => "",
        close: async () => {},
      } as unknown as Parameters<Ledger["watch"]>[0];
      const d = new Ledger(await tmp("sap-ledger-draft-"), "mcp", clock, {}).watch(driver);
      await d.assess({ do: "key", key: "Tab" }, { writes: "on" });
      await d.assess({ do: "key", key: "Tab" });
      expect(seen).toEqual([{ writes: "on" }, undefined]);
    });
  });
});
