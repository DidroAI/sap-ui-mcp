import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { policyFromEnv } from "../src/core/guard.js";
import { Registry } from "../src/core/registry.js";
import { defaultLedgerDir, Ledger, type LedgerEntry, ledgerCommand, ledgerFromEnv, ledgerLine, mask, refusedOn } from "../src/ledger.js";
import { recorderOptionsFromEnv } from "../src/record/recorder.js";
import { configFor } from "../src/runner/config.js";
import { runTests } from "../src/runner/run.js";
import { connect, ledgerWithTestSurfaces } from "../src/sdk/session.js";
import { createServer } from "../src/server.js";
import { FakeSap } from "./record-fakes.js";

const DAY = "2026-12-05";
const clock = () => new Date(`${DAY}T10:00:00Z`);

async function ledgerIn() {
  const dir = await mkdtemp(join(tmpdir(), "sap-ledger-"));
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
    const dir = await mkdtemp(join(tmpdir(), "sap-ledger-"));
    const below = join(dir, "ledger");
    const l = new Ledger(below, "mcp", clock, {});
    l.write({ outcome: "ran", session: "s", surface: "sapgui", action: { do: "key", key: 0 } });
    expect((await stat(below)).mode & 0o777).toBe(0o700);
    expect((await stat(l.file())).mode & 0o777).toBe(0o600);
  });

  test("a ledger it cannot write never fails the action", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sap-ledger-"));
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
    const dir = await mkdtemp(join(tmpdir(), "sap-ledger-"));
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
    expect(out[0]).toBe(`${DAY} 10:00:00  ran      ABA/800 SMEN  okcode "/nZA01"  · Claude Code`);
    expect(out[3]).toMatch(/^2026-12-05 10:00:00 {2}refused {2}ABA\/800 ZA01 {2}key 11 \(may write\) {2}→ .*writes are off.* · Claude Code$/);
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
    const dir = await mkdtemp(join(tmpdir(), "sap-ledger-"));
    await withProcessEnv({ SAP_LEDGER: "off" }, async () => {
      const sap = await connect({ surfaces: [new FakeSap()], env: { SAP_LEDGER_DIR: dir } });
      await sap.okcode("/nZA03");
      await sap.close();
    });
    expect(await read(dir)).toBe("");
  });

  test("the process's SAP_PASSWORD is masked even when a script passes its own env", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sap-ledger-"));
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
    const dir = await mkdtemp(join(tmpdir(), "sap-runner-ledger-"));
    const ledgerDir = join(dir, "ledger");
    const runner = JSON.stringify(join(import.meta.dir, "../src/runner/index.ts"));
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
