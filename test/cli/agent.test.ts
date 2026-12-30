/** The agent CLI (cli/agent.ts, cli/daemon.ts): look, act, sessions and use, the daemon's settings and life, screenshot and record. */
import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AgentContext, actionOf, agentCommand, daemonRunning, screenSummary, writeAnswer } from "../../src/cli/agent.js";
import { CLI_CLIENT, type Daemon, daemonAddress, type Env, SETTINGS, settingsDiff, settingsOf, startDaemon, underLock } from "../../src/cli/daemon.js";
import { ActionError, type Action, type Assessment } from "../../src/core/types.js";
import { FakeSurface } from "../helpers/fakes.js";

// A synthetic screen (no SAP data), the size of a small real one.
const SCREEN = [
  "TRANSACTION ZT01  PROGRAM ZPROG  SCREEN 100  SYSTEM XYZ (100) host",
  'WINDOW wnd[0]  "Synthetic Order: Overview"',
  "okcd  command-field",
  "tbar[0]/btn[3]  button  Back (F3)",
  "tbar[0]/btn[11]  button  Save (Ctrl+S)",
  'ctxtZHDR-TYPE  field  Order Type = "AB"  (edit)',
  'ctxtZHDR-ORG  field  Sales Org. = "1000"  (edit)',
  'ctxtZHDR-CUST  field  Customer = "4711"  (edit)',
  "chkZHDR-DONE  checkbox  [x] Complete",
  'txtZHDR-NOTE  field  Note = ""  (read-only)',
  'tblZPROGTC_ITEMS  table  rows 3 (visible 3) "All items"  (cell id: <id>[col,row], e.g. txtZITM-POSNR[0,0])',
  "  columns: 0 Item=txtZITM-POSNR, 1 Material=ctxtZITM-MATNR, 2 Qty=txtZITM-QTY, 3 Done=chkZITM-DONE",
  "  row 0: Item=10; Material=WIDGET-1; Qty=5; Done [x]",
  "  row 1: Item=20; Material=WIDGET-2; Qty=1; Done [ ]",
  "  row 2: Item=30; Material=WIDGET-3; Qty=12; Done [ ]",
  "cntlGRID/shell  grid  4 rows; columns: A=Col A | B=Col B | C=Col C",
  "  row 0: a | b | c",
  "  row 1: d | e | f",
  "  row 2: g | h | i",
  "  row 3: j | k | l",
  "sbar  status  S: Ready",
].join("\n");

/** Save (key 11) commits; everything else navigates. */
const assess = (a: Action): Assessment => (a.do === "key" && a.key === 11 ? { risk: "commit", reason: "key 11: Save" } : { risk: "navigate", reason: a.do });

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

function setup(env: Env = {}, idleMs = 60_000) {
  const dir = mkdtempSync(join(tmpdir(), "sapcli-"));
  const surface = new FakeSurface("webgui");
  const daemons: Daemon[] = [];
  const base: Env = { SAP_CLI_STATE_DIR: join(dir, "state"), SAP_RECORD_DIR: join(dir, "tests"), ...env };
  cleanups.push(async () => {
    for (const d of daemons) await d.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  });
  const run = async (argv: string[], more: Env = {}) => {
    const out: string[] = [];
    const err: string[] = [];
    const ctx: AgentContext = {
      env: { ...base, ...more },
      cwd: dir,
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      start: async (address, c) => {
        daemons.push(await startDaemon({ address, env: c.env, cwd: c.cwd, surfaces: [surface], idleMs }));
      },
      startTimeoutMs: 2000,
    };
    const code = await agentCommand(argv, ctx);
    return { code, out: out.join("\n"), err: err.join("\n"), lines: out.join("\n").split("\n") };
  };
  const screens = () => (existsSync(join(dir, ".sap-gui", "screens")) ? readdirSync(join(dir, ".sap-gui", "screens")).sort((a, b) => parseInt(a) - parseInt(b)) : []);
  const read = (rel: string) => readFileSync(join(dir, rel), "utf8");
  return { dir, surface, daemons, run, screens, read, base };
}

const pathOf = (out: string) => /(?:screen|full answer|screenshot): (\S+)$/m.exec(out)?.[1] ?? "";

/** A screen as the network reader (DIAG) writes it: its menu, keys, toolbar and a table's columns are long. */
const DIAG_SCREEN = [
  "TRANSACTION VA03  PROGRAM SAPMV45A  SCREEN 4001  SYSTEM XYZ (100)  USER TESTER  MODE 0",
  'WINDOW 0  "Display Order 4711: Overview"  area 26x185',
  'menu: Sales document | Edit | Goto | Extras | Environment | System | Help  (every entry: sap_look with id "mbar")',
  "keys: Item (F2) | Back (F3) | Display material (F8) | Select (F9) | Cancel (F12) | Exit (Shift+F3) | Header (Shift+F4)",
  "toolbar: Display document flow (F5) | Status overview (Ctrl+F12) | Display sales summary (Shift+F7) | Display sold-to party (F6)",
  'r0  Order  VBAK-VBELN@17="4711"  Net value  VBAK-NETWR@56="2.880.000,00"',
  `r16  table TCTRL_ITEMS "All items"  1 rows (1 with data on show), 30 columns: ${Array.from({ length: 30 }, (_, i) => `Title ${i} VBAP-F${i}`).join(" | ")}`,
  "  row 0 r18: Title 0=10; Title 1=WIDGET-1",
  "sbar  status  S: Ready",
].join("\n");

describe("the screen files are whole (the agent opens a file only when it needs it)", () => {
  test("a DIAG screen's menu, keys, toolbar and columns in each look file and in an act's whole answer, never as listed before", async () => {
    const { surface, run, read } = setup({ SAP_WRITE: "off" });
    // The fake surface is Web GUI's; the hints go by the view's lines, which are DIAG's here. Enter opens a popup over the screen.
    const popup = `${DIAG_SCREEN}\nWINDOW 1 popup  "Partners"  SAPLV09A 0100  at r6 c25  area 12x80\nr0  SPOP-TEXTLINE1@6="Partners"`;
    surface.add({ id: "chrome:1", system: "XYZ", transaction: "VA03" }, { view: DIAG_SCREEN, onAct: (_a, x) => (x.view = popup) });
    const whole = DIAG_SCREEN.split("\n").slice(2, 7);
    for (const argv of [["look"], ["look"], ["act", '{"do":"key","key":0}'], ["look"]]) {
      const r = await run(argv);
      expect({ argv, code: r.code, err: r.err }).toEqual({ argv, code: 0, err: "" });
      const file = read(pathOf(r.out));
      expect(file).not.toContain("as listed before");
      for (const line of whole) expect(file).toContain(line);
      // The NUMBERS line too: whole in every file.
      expect(file).toContain('NUMBERS 1.234,56  (decimal comma: "1.000" is one thousand');
    }
  });
});

describe("act prints a long list line in short, with what a scroll changes", () => {
  // A Web GUI list (synthetic): its explanation of the row numbers puts the cell id of row N past the cut.
  const list = (first: number) =>
    [
      "TRANSACTION FBL5N  PROGRAM RFITEMAR  SCREEN 1000  SYSTEM XYZ (100) host",
      'WINDOW wnd[0]  "Customer Line Item Display"',
      `usr  list  201 rows (visible 6, first ${first}, below 2 title rows; scroll for the others)  (rows numbered in the whole list below its 2 title rows: "rows" and "row" in actions take these numbers, e.g. {"do":"dblclick","id":"usr","row":N,"col":<col>}; a cell id counts rows on the screen: row N is usr/lbl[col,N${first ? `-${first - 2}` : "+2"}] now, col in braces; rows without braces have their cells in columns 1,3; a checkbox is chk[col,...])`,
      ...Array.from({ length: 6 }, (_, i) => `  row ${first + i}: ${4711 + first + i} | 1.000,00`),
      "sbar  status  S: Ready",
    ].join("\n");
  test("the cell id of row N and the columns of rows without braces in each act's printed lines", async () => {
    const { surface, run } = setup({ SAP_WRITE: "off" });
    let at = 0;
    surface.add({ id: "chrome:1", system: "XYZ", transaction: "FBL5N" }, { view: list(0), onAct: (_a, x) => (x.view = list((at += 6))) });
    await run(["look"]);
    for (const offset of ["-4", "-10"]) {
      const r = await run(["act", '{"do":"scroll","id":"usr","to":"next"}']);
      expect(r.code).toBe(0);
      const line = r.lines.find((l) => /usr {2}list/.test(l)) ?? "";
      expect(line).toContain(`row N is usr/lbl[col,N${offset}]`);
      expect(line).toContain("cells in columns 1,3");
      expect(line.length).toBeLessThanOrEqual(240);
    }
  });
});

describe("look", () => {
  test("prints the header line and the file that holds the screen", async () => {
    const { surface, run, read } = setup({ SAP_WRITE: "off" });
    surface.add({ id: "chrome:1", system: "XYZ", transaction: "ZT01" }, { view: SCREEN });
    const r = await run(["look"]);
    expect(r.code).toBe(0);
    expect(r.lines).toEqual(["TRANSACTION ZT01  PROGRAM ZPROG  SCREEN 100  SYSTEM XYZ (100) host", "sbar  status  S: Ready", "screen: .sap-gui/screens/1-look.txt"]);
    expect(read(pathOf(r.out))).toBe(SCREEN);
  });
  test("--print prints the whole screen; --id, --rows and --cols reach sap_look", async () => {
    const { surface, run } = setup({ SAP_WRITE: "off" });
    surface.add({ id: "chrome:1", system: "XYZ" }, { view: SCREEN });
    expect((await run(["look", "--print"])).out).toBe(SCREEN);
    await run(["look", "--id", "cntlGRID/shell", "--rows=2-3", "--cols", "A,B"]);
    expect(surface.log.at(-1)).toEqual({ op: "look", options: { compact: true, id: "cntlGRID/shell", rows: { from: 2, to: 3 }, cols: ["A", "B"] } });
  });
  test("--query prints the lines that hold it, with where they are", async () => {
    const { surface, run } = setup({ SAP_WRITE: "off" });
    surface.add({ id: "chrome:1", system: "XYZ" }, { view: SCREEN });
    const r = await run(["look", "--query", "order type"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain('QUERY "order type": 1 of');
    expect(r.out).toContain('ctxtZHDR-TYPE  field  Order Type = "AB"  (edit)');
    expect(r.out).not.toContain("ctxtZHDR-ORG");
  });
  test("--id help:<id> prints SAP's help as sap_look answers it (SAP-24)", async () => {
    const { surface, run } = setup({ SAP_WRITE: "off" });
    const help = `${SCREEN}\nWINDOW wnd[1]  "Performance Assistant"\nwnd[1]/usr/cntlH/shellcont/shell  html-viewer\n  Order type of the synthetic order.\nwnd[1]/tbar[0]/btn[12]  button  Cancel (F12)`;
    surface.add({ id: "chrome:1", system: "XYZ", transaction: "ZT01" }, { view: SCREEN, fullView: SCREEN, onAct: (a, s) => void (s.fullView = a.do === "key" && a.key === "F1" ? help : a.id === "wnd[1]/tbar[0]/btn[12]" ? SCREEN : (s.fullView ?? SCREEN)) });
    const r = await run(["look", "--id", "help:ctxtZHDR-TYPE"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain('F1 help of ctxtZHDR-TYPE "Order Type" (SAP\'s help window, closed again):\nOrder type of the synthetic order.');
  });
  test("a second look of the same screen with --diff says nothing changed", async () => {
    const { surface, run } = setup();
    surface.add({ id: "chrome:1", system: "XYZ" }, { view: SCREEN });
    await run(["look"]);
    const r = await run(["look", "--diff"]);
    expect(r.lines[0]).toStartWith("NO CHANGE on ZT01");
  });
});

describe("act", () => {
  test("prints the whole answer, as sap_act gives it: the note, then the lines that changed; and the file", async () => {
    const { surface, run, read, screens } = setup();
    surface.add({ id: "chrome:1", system: "XYZ", transaction: "ZT01" }, { view: SCREEN, onAct: (a, s) => a.do === "set" && (s.view = SCREEN.replace('Customer = "4711"', `Customer = "${a.value}"`)) });
    await run(["look"]);
    const r = await run(["act", '{"do":"set","id":"ctxtZHDR-CUST","value":"4712"}']);
    expect(r.code).toBe(0);
    expect(r.lines[0]).toBe("did set");
    expect(r.lines[1]).toBe("");
    expect(r.lines[2]).toStartWith("CHANGED 1 of");
    // The changed line itself, not only its count: no look or file read is needed to see it.
    expect(r.lines).toContain('~ ctxtZHDR-CUST  field  Customer = "4712"  (edit)');
    expect(r.lines.at(-1)).toBe("screen: .sap-gui/screens/2-act.txt");
    expect(r.lines.slice(0, -1).join("\n")).toBe(read(pathOf(r.out)));
    expect(screens()).toEqual(["1-look.txt", "2-act.txt"]);
  });
  test("an unchanged look saves the requested session's full view after another session acted", async () => {
    const { surface, run, read } = setup();
    surface.add({ id: "chrome:1", system: "XYZ", transaction: "ZT01" }, { view: SCREEN });
    surface.add({ id: "chrome:2", system: "XYZ" }, { view: "OTHER SESSION" });
    await run(["act", "set", "ctxtZHDR-CUST", "4711", "--session", "chrome:1", "--print"]);
    await run(["act", "key", "0", "--session", "chrome:2"]);
    const r = await run(["look", "--session", "chrome:1"]);
    expect(r.code).toBe(0);
    expect(r.lines[0]).toStartWith("Unchanged since your last sap_act");
    expect(read(pathOf(r.out))).toBe(SCREEN);
  });

  test("new-session returns ids for subsequent commands on either session", async () => {
    const { surface, run } = setup({ SAP_WRITE: "off" });
    surface.add({ id: "chrome:1", transaction: "SMEN" }, { onAct: () => {
      surface.add({ id: "chrome:2", openerSession: "chrome:1", transaction: "VA03" });
    } });
    const r = await run(["new-session", "VA03", "--session", "chrome:1"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain('session "chrome:2" for this one and "chrome:1"');
    expect((await run(["look", "--session", "chrome:1", "--print"])).out).toContain("SCREEN SMEN");
    expect((await run(["look", "--session", "chrome:2", "--print"])).out).toContain("SCREEN VA03");
  });
  test("screen lines are cut, notes and reasons never", async () => {
    const { surface, run } = setup();
    const long = "x".repeat(400);
    surface.add({ id: "chrome:1", system: "XYZ" }, { view: `${SCREEN}\nlblLONG  label  ${long}`, failAct: new ActionError(`No control ctxt${long} on this screen.`) });
    await run(["look"]);
    const r = await run(["act", "press", `ctxt${long}`]);
    expect(r.code).toBe(1);
    expect(r.err.split("\n")[0]).toBe(`No control ctxt${long} on this screen.`);
    const ok = setup();
    ok.surface.add({ id: "chrome:1", system: "XYZ" }, { view: `${SCREEN}\nlblLONG  label  ${long}` });
    const a = await ok.run(["act", "set", "ctxtZHDR-CUST", "1"]);
    const shown = a.lines.find((l) => l.startsWith("lblLONG"));
    expect(shown?.length).toBe(240);
    expect(shown).toEndWith("…");
  });
  test("okcode <cmd> and open <intent> are commands too: the act shorthand", async () => {
    const { surface, run } = setup();
    surface.add({ id: "chrome:1", system: "XYZ" }, { view: SCREEN });
    expect((await run(["okcode", "/nZT02"])).code).toBe(0);
    expect(surface.acts()).toEqual([{ do: "okcode", value: "/nZT02" }]);
    // open reaches sap_act, which says where it works (this fake session is a Web GUI tab).
    expect((await run(["open", "#SalesOrder-manage"])).err).toContain("open works in a Fiori launchpad or Web Dynpro tab only");
    expect((await run(["okcode"])).code).toBe(2);
    expect((await run(["open", "a", "b"])).code).toBe(2);
  });
  test("act '[...]' sends the actions as one batch; the answer starts with the Ran k of n line", async () => {
    const { surface, run } = setup();
    surface.add({ id: "chrome:1", system: "XYZ" }, { view: SCREEN });
    await run(["look"]);
    const r = await run(["act", '[{"do":"set","id":"ctxtZHDR-CUST","value":"4711"},{"do":"key","key":0}]']);
    expect(r.code).toBe(0);
    expect(r.lines[0]).toBe("Ran 2 actions.");
    expect(r.lines.at(-1)).toMatch(/^screen: .*-act\.txt$/);
    expect(surface.acts()).toEqual([
      { do: "set", id: "ctxtZHDR-CUST", value: "4711" },
      { do: "key", key: 0 },
    ]);
    for (const bad of ["[]", "[1]", '[{"do":"key","key":0}', '[{"do":"key","key":0}] extra']) expect((await run(["act", ...bad.split(" ")])).code).toBe(2);
  });
  test("act '{\"actions\":[...]}' (sap_act's shape, 0.9.0 after-fixes check N5): exit 2, the answer gives the list form act '[...]'", async () => {
    const { surface, run } = setup();
    surface.add({ id: "chrome:1", system: "XYZ" }, { view: SCREEN });
    const steps = [{ do: "set", id: "ctxtZHDR-CUST", value: "4711" }, { do: "key", key: 0 }];
    const r = await run(["act", JSON.stringify({ actions: steps })]);
    expect(r.code).toBe(2);
    expect(r.err).toContain(`act takes several actions as a JSON list: act '${JSON.stringify(steps)}'`);
    expect(r.err).not.toContain('An action needs "do"');
    // A value with a quote the shell would end the list at: the form, not the call.
    const quoted = await run(["act", JSON.stringify({ actions: [{ do: "set", id: "txtA", value: "O'Neil" }] })]);
    expect([quoted.code, quoted.err]).toEqual([2, expect.stringContaining(`act takes several actions as a JSON list: act '[{"do":"set","id":"...","value":"..."},{"do":"key","key":0}]'`)]);
    expect(surface.acts()).toEqual([]);
  });
  test("act '{\"session\":...,\"actions\":[...]}': the command it gives runs on that session, never the active one (review of #348)", async () => {
    // Writes on, Save rated a write: a step sent to the wrong session would save the other session's object.
    const { surface, run } = setup({ SAP_WRITE: "on" });
    const ran: string[] = [];
    for (const id of ["chrome:1", "chrome:2"]) surface.add({ id, system: "XYZ" }, { view: SCREEN, assess, onAct: (a) => ran.push(`${id} ${a.do}`) });
    await run(["look", "--session", "chrome:1"]);
    const steps = [{ do: "set", id: "ctxtZHDR-CUST", value: "x" }, { do: "key", key: 11 }];
    const form = `'[{"do":"set","id":"...","value":"..."},{"do":"key","key":0}]'`;
    // The command the answer gives, as the shell splits it.
    const given = (err: string) => [...(/: (act '.*)\.$/m.exec(err)?.[1] ?? "").matchAll(/'([^']*)'|(\S+)/g)].map((m) => (m[1] ?? m[2]) as string);
    const answer = async (argv: string[]) => {
      const r = await run(argv);
      expect([argv, r.code]).toEqual([argv, 2]);
      return r.err;
    };
    // The session named in the JSON, or with --session, or both the same: --session in the command given.
    for (const argv of [
      ["act", JSON.stringify({ session: "chrome:2", actions: steps })],
      ["act", JSON.stringify({ actions: steps }), "--session", "chrome:2"],
      ["act", JSON.stringify({ session: "chrome:2", actions: steps }), "--session", "chrome:2"],
    ]) expect(given(await answer(argv))).toEqual(["act", JSON.stringify(steps), "--session", "chrome:2"]);
    expect(ran).toEqual([]);
    const r = await run(given(await answer(["act", JSON.stringify({ session: "chrome:2", actions: steps, full: true })])));
    expect(r.code).toBe(0);
    expect(ran).toEqual(["chrome:2 set", "chrome:2 key"]);
    // "full" goes with it; a session the shell would split or glob is quoted.
    expect(given(await answer(["act", JSON.stringify({ actions: steps, full: true })]))).toEqual(["act", JSON.stringify(steps), "--full"]);
    expect(await answer(["act", JSON.stringify({ session: "/app/con[0]/ses[1]", actions: steps })])).toContain(`act '${JSON.stringify(steps)}' --session '/app/con[0]/ses[1]'.`);
    // Two sessions named, a new session, or an action's fields beside "actions": the form to fill, never these steps ready to run.
    const two = await answer(["act", JSON.stringify({ session: "chrome:2", actions: steps }), "--session", "chrome:1"]);
    expect(two).toContain(`act ${form}`);
    expect(two).toContain('"chrome:1"');
    expect(two).toContain('"chrome:2"');
    const opened = await answer(["act", JSON.stringify({ newSession: "VA02", actions: [{ do: "readTable", table: "VBAK", where: { VBELN: "4711" } }] })]);
    expect(opened).toContain("new-session VA02, then act");
    expect(opened).not.toContain("readTable");
    expect(await answer(["act", JSON.stringify({ newSession: "VA02", session: "chrome:2", actions: steps })])).toContain("new-session VA02 --session chrome:2, then act");
    for (const top of [{ do: "set", id: "ctxtZHDR-CUST", value: "y" }, { timeout: 60 }]) {
      const err = await answer(["act", JSON.stringify({ ...top, actions: steps })]);
      expect(err).toContain(`act ${form}`);
      expect(err).not.toContain(JSON.stringify(steps));
    }
    expect(ran).toEqual(["chrome:2 set", "chrome:2 key"]);
  });
  test("an error in the status bar comes first, as STATUS", async () => {
    const { surface, run } = setup();
    const error = SCREEN.replace("S: Ready", "E: Customer 4799 does not exist").replace("SCREEN 100", "SCREEN 200");
    surface.add({ id: "chrome:1", system: "XYZ" }, { view: SCREEN, onAct: (_a, s) => (s.view = error) });
    await run(["look"]);
    const r = await run(["act", "key", "0"]);
    expect(r.code).toBe(0);
    expect(r.lines.slice(0, 5)).toEqual(["did key", "STATUS E: Customer 4799 does not exist  (error: correct the input it names, then Enter)", "", "This is the whole screen.", error.split("\n")[0]!]);
    // A new screen is printed whole, as sap_act answers it.
    expect(r.lines.slice(4, -1).join("\n")).toBe(error);
  });
  test("on the same screen, the changed status bar line is printed", async () => {
    const { surface, run } = setup();
    surface.add({ id: "chrome:1", system: "XYZ" }, { view: SCREEN, onAct: (_a, s) => (s.view = SCREEN.replace("S: Ready", "E: Customer 4799 does not exist")) });
    await run(["look"]);
    const r = await run(["act", "key", "0"]);
    expect(r.lines.slice(0, 4)).toEqual(["did key", "", 'CHANGED 1 of 21 lines on ZT01 · "Synthetic Order: Overview" (same screen; every other line is unchanged):', "~ sbar  status  E: Customer 4799 does not exist"]);
  });
  test("an action that cannot run prints the message on stderr and exits 1", async () => {
    const { surface, run } = setup();
    surface.add({ id: "chrome:1", system: "XYZ" }, { view: SCREEN, failAct: new ActionError("No control ctxtNOPE on this screen.") });
    const r = await run(["act", "press", "ctxtNOPE"]);
    expect(r.code).toBe(1);
    expect(r.err.split("\n")[0]).toBe("No control ctxtNOPE on this screen.");
    expect(r.out).toBe("");
  });
  test("usage errors exit 2 and change nothing", async () => {
    const { surface, run } = setup();
    surface.add({ id: "chrome:1", system: "XYZ" });
    for (const argv of [["act"], ["act", "{nope"], ["act", "tree", "x"], ["act", "set", "a", "b", "c"], ["look", "--bogus"], ["confirm"], ["look", "--id", "--full"], ["look", "--query"], ["sessions", "extra"], ["screenshot", "out.png"]]) {
      expect([argv, (await run(argv)).code]).toEqual([argv, 2]);
    }
    expect(surface.log).toEqual([]);
  });
});

describe("writes in the CLI", () => {
  test("SAP_WRITE=confirm, removed: read as off, a write is refused (exit 1), and the first look says so", async () => {
    const { surface, run } = setup({ SAP_WRITE: "confirm" });
    surface.add({ id: "chrome:1", system: "XYZ", transaction: "ZT01" }, { view: SCREEN, assess });
    const look = await run(["look"]);
    expect(look.code).toBe(0);
    expect(look.lines[0]).toStartWith("NOTE: SAP_WRITE=confirm was removed and now means off.");
    const r = await run(["act", "key", "11"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("SAP_WRITE=on to allow writes");
    expect(surface.acts()).toEqual([]);
  });

  test("on is the default: a write runs (the user's command approval is the only question)", async () => {
    const { surface, run } = setup({});
    surface.add({ id: "chrome:1", system: "XYZ", transaction: "ZT01" }, { view: SCREEN, assess });
    const r = await run(["act", "key", "11"]);
    expect(r.code).toBe(0);
    expect(surface.acts()).toEqual([{ do: "key", key: 11 }]);
  });
});

describe("sessions and use", () => {
  test("sessions lists them with the active one marked; use switches", async () => {
    const { surface, run } = setup();
    surface.add({ id: "chrome:1", system: "XYZ", client: "100", transaction: "ZT01", title: "One" });
    surface.add({ id: "chrome:2", system: "ABC", client: "200", transaction: "VA03", title: "Two" }, { view: "TRANSACTION VA03  SCREEN 100  SYSTEM ABC (200)\nsbar  status  S: Hi" });
    const list = await run(["sessions"]);
    expect(list.lines).toHaveLength(2);
    expect(list.lines[0]).toContain("* webgui");
    const use = await run(["use", "2"]);
    expect(use.lines).toEqual(["TRANSACTION VA03  SCREEN 100  SYSTEM ABC (200)", "sbar  status  S: Hi", "screen: .sap-gui/screens/1-use.txt"]);
    expect((await run(["sessions"])).lines[1]).toContain("* webgui");
  });
  test("sessions goes through the daemon only when one runs", async () => {
    const { run, base, dir } = setup();
    expect(await daemonRunning({ env: base, cwd: dir })).toBe(false);
    await run(["daemon", "status"]);
    expect(await daemonRunning({ env: base, cwd: dir })).toBe(false);
    await run(["sessions"]);
    expect(await daemonRunning({ env: base, cwd: dir })).toBe(true);
  });
});

describe("sessions without a daemon", () => {
  // A cold `bun src/cli.ts` is slow when every core is busy: the test waits as long as the spawn may.
  test("an extra argument is refused, as with a daemon, before any SAP is read", () => {
    const dir = mkdtempSync(join(tmpdir(), "sap-ui-sessions-"));
    try {
      const r = spawnSync(process.execPath, [join(import.meta.dir, "../..", "src", "cli.ts"), "sessions", "2"], { cwd: dir, env: { ...process.env, HOME: dir, USERPROFILE: dir, XDG_STATE_HOME: dir }, encoding: "utf8", timeout: 30_000 });
      expect(r.status).toBe(2);
      expect(r.stderr).toContain('sessions takes no arguments, not "2"; to pick one: sap-ui-automation use <number>.');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});

describe("the daemon's settings", () => {
  test("a call whose SAP_* settings differ from the daemon's is refused before anything runs", async () => {
    const { surface, run } = setup();
    surface.add({ id: "chrome:1", system: "XYZ" }, { view: SCREEN, assess });
    expect((await run(["look"])).code).toBe(0);
    // Looser than the daemon: refused.
    const looser = await run(["act", "key", "11"], { SAP_WRITE: "on" });
    expect(looser.code).toBe(1);
    expect(looser.err).toContain('SAP_WRITE: daemon unset, this call "on"');
    expect(looser.err).toContain("sap-ui-automation daemon stop");
    // Stricter, or only different: refused too.
    expect((await run(["look"], { SAP_ALLOW_TCODES: "VA03" })).code).toBe(1);
    expect(surface.acts()).toEqual([]);
    // The CLI's own variables are not settings.
    expect((await run(["look"], { SAP_CLI_DIR: "elsewhere" })).code).toBe(0);
  });
  test("after daemon stop, the next call starts a daemon with its own settings", async () => {
    const { surface, run, daemons } = setup();
    surface.add({ id: "chrome:1", system: "XYZ" }, { view: SCREEN, assess });
    await run(["look"]);
    expect((await run(["daemon", "status"])).lines[1]).toBe("settings: SAP_RECORD_DIR=" + daemons[0]!.status().settings.SAP_RECORD_DIR);
    expect((await run(["daemon", "stop"])).out).toBe("sap-ui-automation daemon stopped.");
    await daemons[0]!.closed;
    expect((await run(["daemon", "status"])).out).toBe("No sap-ui-automation daemon runs for this directory.");
    const r = await run(["act", "key", "11"], { SAP_WRITE: "on" });
    expect(r.code).toBe(0);
    expect(daemons).toHaveLength(2);
    expect(daemons[1]!.status().settings.SAP_WRITE).toBe("on");
    expect(surface.acts()).toEqual([{ do: "key", key: 11 }]);
  });
  test("settingsOf keeps the server's SAP_* settings (upper-cased), not SAP_CLI_* or others; settingsDiff names each difference", () => {
    expect(settingsOf({ SAP_WRITE: "on", sap_view: "full", SAP_CLI_DIR: "x", PATH: "/bin", SAP_PASSWORD: "pw", SAP_USER: "me", SAP_VAR_X: "1" })).toEqual({ SAP_VIEW: "full", SAP_WRITE: "on" });
    expect(settingsDiff({ SAP_WRITE: "confirm" }, { SAP_WRITE: "on", SAP_VIEW: "full" })).toEqual(['SAP_VIEW: daemon unset, this call "full"', 'SAP_WRITE: daemon "confirm", this call "on"']);
    expect(settingsDiff({ SAP_EXTENSION_CODE: "AAAA-BBBB" }, { SAP_EXTENSION_CODE: "CCCC-DDDD" })).toEqual(["SAP_EXTENSION_CODE: daemon set (hidden), this call set (hidden)"]);
    expect(settingsDiff({}, { SAP_EXTENSION_CODE: "CCCC-DDDD" })).toEqual(["SAP_EXTENSION_CODE: daemon unset, this call set (hidden)"]);
  });
  test("the settings list holds every SAP_* variable the server reads", () => {
    const seen = new Set<string>();
    const walk = (d: string) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (p.endsWith(".ts")) for (const m of readFileSync(p, "utf8").matchAll(/\b(?:env|process\.env)\??\.(SAP_[A-Z0-9_]+)/g)) seen.add(m[1]!);
      }
    };
    walk(join(import.meta.dir, "../..", "src"));
    // The CLI's own, serve --http's (read before the server starts), the exported scripts' and the test runner's are not the server's settings.
    const notSettings = /^SAP_(CLI_|HTTP_|VAR_|USER$|PASSWORD$|TEST_STRIP_TYPES$|TEST_OPEN_LOCK_SCOPE$)/;
    const missing = [...seen].filter((n) => !notSettings.test(n) && !(SETTINGS as readonly string[]).includes(n));
    expect(missing).toEqual([]);
  });
  test("daemon status and the settings error never print a secret", async () => {
    const { surface, run } = setup({ SAP_EXTENSION_CODE: "SECRET-CODE1" });
    surface.add({ id: "chrome:1", system: "XYZ" });
    expect((await run(["look"])).code).toBe(0);
    const status = await run(["daemon", "status"]);
    expect(status.out).toContain("SAP_EXTENSION_CODE=(hidden)");
    expect(status.out).not.toContain("SECRET-CODE1");
    const other = await run(["look"], { SAP_EXTENSION_CODE: "OTHER-CODE2" });
    expect(other.code).toBe(1);
    expect(other.err).toContain("SAP_EXTENSION_CODE");
    expect(other.err).not.toContain("SECRET-CODE1");
    expect(other.err).not.toContain("OTHER-CODE2");
  });
  test("one daemon per directory, or per SAP_CLI_SESSION", () => {
    const s = { SAP_CLI_STATE_DIR: join(tmpdir(), "sapcli-addr") };
    cleanups.push(() => rmSync(s.SAP_CLI_STATE_DIR, { recursive: true, force: true }));
    expect(daemonAddress(s, "/a").key).not.toBe(daemonAddress(s, "/b").key);
    expect(daemonAddress({ ...s, SAP_CLI_SESSION: "x" }, "/a").key).toBe(daemonAddress({ ...s, SAP_CLI_SESSION: "x" }, "/b").key);
    expect(daemonAddress(s, "C:\\Work", "win32").path).toMatch(/^\\\\\.\\pipe\\sap-gui-.+-[0-9a-f]{16}$/);
  });
});

describe("the daemon's life", () => {
  test("it exits after the idle time without a call", async () => {
    // Wide margins: a slow Windows runner takes over 100 ms for one call.
    const { surface, run, daemons } = setup({}, 1000);
    surface.add({ id: "chrome:1", system: "XYZ" });
    await run(["look"]);
    let closed = false;
    void daemons[0]!.closed.then(() => (closed = true));
    await new Promise((r) => setTimeout(r, 500));
    await run(["look"]);
    await new Promise((r) => setTimeout(r, 600));
    // The second call put the idle time back to its start.
    expect(closed).toBe(false);
    await daemons[0]!.closed;
    expect((await run(["daemon", "status"])).out).toBe("No sap-ui-automation daemon runs for this directory.");
  });
  test("a line that is not JSON does not stop the idle exit", async () => {
    const { surface, run, daemons, base, dir } = setup({}, 150);
    surface.add({ id: "chrome:1", system: "XYZ" });
    await run(["look"]);
    const answer = await new Promise<string>((r) => {
      const s = connect(daemonAddress(base, dir).path);
      let buf = "";
      s.setEncoding("utf8");
      s.on("data", (c: string) => (buf += c));
      s.on("close", () => r(buf));
      s.on("connect", () => s.write("not json\n"));
    });
    expect(JSON.parse(answer)).toMatchObject({ ok: false, code: "bad-request" });
    const closed = await Promise.race([daemons[0]!.closed.then(() => true), new Promise((r) => setTimeout(() => r(false), 2000))]);
    expect(closed).toBe(true);
  });
  test("two daemons starting together: the lock lets one in at a time", async () => {
    const dir = mkdtempSync(join(tmpdir(), "saplock-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const lock = join(dir, "x.lock");
    const order: string[] = [];
    const step = (n: string) => underLock(lock, async () => {
      order.push(`${n} in`);
      await new Promise((r) => setTimeout(r, 40));
      order.push(`${n} out`);
    });
    await Promise.all([step("a"), step("b")]);
    expect(order).toEqual(["a in", "a out", "b in", "b out"]);
    // The lock went, and no file of the takeover is left.
    expect(readdirSync(dir)).toEqual([]);
    // A lock left by a process that is gone (nobody touches it any more) is taken over.
    writeFileSync(lock, "999999999");
    const then = new Date(Date.now() - 60_000);
    utimesSync(lock, then, then);
    expect(await underLock(lock, async () => "ran")).toBe("ran");
  });
  test("calls made at the same time on two browser sessions overlap, on one session they run one after the other", async () => {
    const { surface, run, daemons } = setup();
    surface.add({ id: "chrome:1", system: "XYZ" }, { actMs: 150 });
    surface.add({ id: "chrome:2", system: "ABC" }, { actMs: 150 });
    await run(["sessions"]);
    const [a, b] = await Promise.all([run(["act", "key", "0", "--session", "1"]), run(["act", "key", "0", "--session", "2"])]);
    expect([a.code, b.code]).toEqual([0, 0]);
    const ops = () => surface.log.filter((l) => l.op === "act" || l.op === "act-end").map((l) => l.op);
    expect(ops()).toEqual(["act", "act", "act-end", "act-end"]);
    surface.log.length = 0;
    await Promise.all([run(["act", "key", "0", "--session", "1"]), run(["act", "key", "3", "--session", "1"])]);
    expect(ops()).toEqual(["act", "act-end", "act", "act-end"]);
    expect(daemons).toHaveLength(1);
  });
  test("a call with a wrong token is refused", async () => {
    const { surface, run, base, dir } = setup();
    surface.add({ id: "chrome:1", system: "XYZ" });
    await run(["look"]);
    const { send } = await import("../../src/cli/daemon.js");
    const r = await send(daemonAddress(base, dir).path, { token: "nope", op: "call", settings: settingsOf(base), tool: "sap_look", args: {} });
    expect(r).toEqual({ ok: false, code: "token", error: "Wrong daemon token." });
  });
});

describe("screenshot and record", () => {
  test("screenshot writes a PNG and prints its path", async () => {
    const { surface, run, read } = setup();
    surface.add({ id: "chrome:1", system: "XYZ" });
    const r = await run(["screenshot"]);
    expect(r.out).toBe("screenshot: .sap-gui/screens/1-screenshot.png");
    expect(read(pathOf(r.out))).toBe("png");
  });
  test("record start <name> ... stop goes to sap_record", async () => {
    const { surface, run } = setup();
    surface.add({ id: "chrome:1", system: "XYZ", transaction: "ZT01" }, { view: SCREEN });
    const start = await run(["record", "start", "my test"]);
    expect(start.code).toBe(0);
    expect((await run(["record", "status"])).out).toContain("my test");
    expect((await run(["record", "assert", '{"check":"text","contains":"Order"}'])).code).toBe(0);
    const bad = await run(["record", "assert", "status"]);
    expect(bad.code).toBe(2);
  });
});

describe("answers stay out of git", () => {
  /** A state folder outside the project: git sees only what the CLI writes into it. */
  function project(env: Env = {}) {
    const state = mkdtempSync(join(tmpdir(), "sapcli-state-"));
    cleanups.push(() => rmSync(state, { recursive: true, force: true }));
    const s = setup({ SAP_CLI_STATE_DIR: state, SAP_RECORD_DIR: join(state, "tests"), ...env });
    s.surface.add({ id: "chrome:1", system: "XYZ", transaction: "ZT01" }, { view: SCREEN });
    return s;
  }
  test("in a git repository, look and screenshot leave git status empty: .sap-gui/.gitignore holds *", async () => {
    const { dir, run, read } = project();
    const git = (...args: string[]) => spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    // No git on this machine: nothing to check.
    if (git("init", "-q").status !== 0) return;
    expect((await run(["look"])).code).toBe(0);
    expect((await run(["screenshot"])).code).toBe(0);
    expect(readdirSync(join(dir, ".sap-gui", "screens")).sort()).toEqual(["1-look.txt", "2-screenshot.png"]);
    expect(git("status", "--porcelain", "--untracked-files=all").stdout).toBe("");
    expect(read(".sap-gui/.gitignore")).toBe("*\n");
  });
  test("a .gitignore already there is kept; a folder chosen with SAP_CLI_DIR gets none", async () => {
    const { dir, run, read } = project();
    mkdirSync(join(dir, ".sap-gui"));
    writeFileSync(join(dir, ".sap-gui", ".gitignore"), "screens/\n");
    await run(["look"]);
    expect(read(".sap-gui/.gitignore")).toBe("screens/\n");
    const other = project({ SAP_CLI_DIR: "elsewhere" });
    const r = await other.run(["look"]);
    expect(r.lines.at(-1)).toBe("screen: elsewhere/1-look.txt");
    expect(readdirSync(join(other.dir, "elsewhere"))).toEqual(["1-look.txt"]);
    expect(existsSync(join(other.dir, ".sap-gui"))).toBe(false);
  });
});

describe("helpers", () => {
  test("actionOf: JSON, or a shorthand with typed arguments", () => {
    expect(actionOf(['{"do":"key","key":0}'])).toEqual({ do: "key", key: 0 });
    expect(actionOf(["okcode", "/nVA03"])).toEqual({ do: "okcode", value: "/nVA03" });
    expect(actionOf(["check", "chkA", "false"])).toEqual({ do: "check", id: "chkA", value: false });
    expect(actionOf(["scroll", "tblA", "120"])).toEqual({ do: "scroll", id: "tblA", to: 120 });
    expect(actionOf(["scroll", "tblA", "next"])).toEqual({ do: "scroll", id: "tblA", to: "next" });
    // A value typed into a field stays text.
    expect(actionOf(["set", "ctxtA", "0010"])).toEqual({ do: "set", id: "ctxtA", value: "0010" });
  });
  test("screenSummary keeps the notes, the screen's first line, a code line and the status bar", () => {
    const answer = `did set\ncode: await sap.set("ctxtA", "1")\n\n${SCREEN}`;
    expect(screenSummary(answer)).toEqual(["did set", 'code: await sap.set("ctxtA", "1")', SCREEN.split("\n")[0]!, "sbar  status  S: Ready"]);
  });
  test("writeAnswer numbers files past the highest one and keeps the last 200", () => {
    const dir = mkdtempSync(join(tmpdir(), "sapcli-w-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    for (let i = 0; i < 205; i++) writeAnswer(dir, "look", "txt", String(i));
    const files = readdirSync(dir);
    expect(files.length).toBeLessThanOrEqual(201);
    expect(files).toContain("205-look.txt");
    expect(files).not.toContain("1-look.txt");
  });
});

test("the CLI's MCP client goes by the product's name in the side panel", async () => {
  const { agentName } = await import("../../src/mcp/options.js");
  expect(agentName(CLI_CLIENT)).toBe("sap-ui-automation CLI");
});
