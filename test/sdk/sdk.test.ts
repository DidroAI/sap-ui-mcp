import { describe, expect as bunExpect, setSystemTime, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type NormalizedAction, normalizeAction } from "../../src/core/action.js";
import { decide } from "../../src/core/guard.js";
import { ActionError, type Action, type Assessment, type Driver, type SessionInfo, type Surface } from "../../src/core/types.js";
import { parseTest } from "../../src/record/format.js";
import { bareLabel, callOf, codeOf, connect, draftTest, expect, ExpectError, parseGrid, policyOf, Refused } from "../../src/sdk/index.js";
import { withPollMs } from "../../src/sdk/session.js";
import { onFakeClock } from "../helpers/advancing-fake-clock.js";
import { FAKE_PNG, FakeSap } from "../helpers/record-fakes.js";
import { tempDirs } from "../helpers/tmp.js";

const tmp = tempDirs();

const quick = { timeout: 300 };

describe("connect", () => {
  test("attaches to the session of the system asked for", async () => {
    const fake = new FakeSap("webgui", "ABA");
    const sap = await connect({ surfaces: [fake], system: "ABA" });
    bunExpect(sap.info.system).toBe("ABA");
    await sap.close();
  });
  test('a session that names none ("", "active", "*") connects as when left out, to the session that fits', async () => {
    for (const session of ["", "active", "*"]) {
      const sap = await connect({ surfaces: [new FakeSap("webgui", "ABA")], session, system: "ABA" });
      bunExpect(sap.info.system).toBe("ABA");
      await sap.close();
    }
    await bunExpect(connect({ surfaces: [new FakeSap("webgui", "ABA")], session: "active", system: "PRD" })).rejects.toThrow(/No open SAP session with system PRD/);
  });
  test("no session at all: what a surface says of it follows (extension mode: the copy that holds the tabs, SAP-48)", async () => {
    const held = "2 SAP tabs are held by another copy of sap-ui-automation (port 47823): a tab belongs to one copy until that copy stops.";
    const surface: Surface = { name: "webgui", discover: async () => [], open: async () => Promise.reject(new Error("none")), doctor: async () => [], whenEmpty: () => held };
    await bunExpect(connect({ surfaces: [surface] })).rejects.toThrow(`No open SAP session. ${held}`);
  });
  test("says what is open when nothing fits", async () => {
    const fake = new FakeSap("webgui", "ABA");
    await bunExpect(connect({ surfaces: [fake], session: "chrome:9" })).rejects.toThrow('session "chrome:9"');
    await bunExpect(connect({ surfaces: [fake], system: "PRD" })).rejects.toThrow(/No open SAP session with system PRD\. Open now: webgui ABA\/800/);
  });
});

describe("the process environment is a ceiling for connect's options (2026-12-05)", () => {
  const GUARD = ["SAP_WRITE", "SAP_ALLOW_LOGOFF", "SAP_ALLOW_SYSTEMS", "SAP_ALLOW_TCODES", "SAP_BLOCK_TCODES"];
  function withEnv<T>(vars: Record<string, string>, f: () => T): T {
    const saved = Object.fromEntries(GUARD.map((k) => [k, process.env[k]]));
    for (const k of GUARD) delete process.env[k];
    Object.assign(process.env, vars);
    const restore = () => {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    };
    try {
      const r = f();
      if (r instanceof Promise) return r.finally(restore) as T;
      restore();
      return r;
    } catch (e) {
      restore();
      throw e;
    }
  }

  test("SAP_WRITE=off: write on, or an env saying on, still refuses a save", () =>
    withEnv({ SAP_WRITE: "off" }, async () => {
      for (const o of [{ write: "on" as const }, { env: { SAP_WRITE: "on" } }, { write: "on" as const, env: { SAP_WRITE: "on" } }]) {
        bunExpect(policyOf(o).write).toBe("off");
        const fake = new FakeSap();
        const sap = await connect({ surfaces: [fake], ...o });
        await sap.okcode("/nZA01");
        await sap.set("ctxtZORD-KUNNR", "2200");
        await sap.key(0);
        await bunExpect(sap.key(11)).rejects.toBeInstanceOf(Refused);
        bunExpect(fake.orders.size).toBe(new FakeSap().orders.size);
        await sap.close();
      }
    }));

  test("SAP_ALLOW_LOGOFF=off: allowLogoff, or an env saying on, still refuses /nex", () =>
    withEnv({ SAP_ALLOW_LOGOFF: "off" }, () => {
      const nex = normalizeAction({ do: "okcode", value: "/nex" });
      for (const o of [{ allowLogoff: true }, { env: { SAP_ALLOW_LOGOFF: "on" } }, { allowLogoff: true, env: { SAP_ALLOW_LOGOFF: "on" } }]) {
        bunExpect(policyOf(o).allowLogoff).toBe(false);
        bunExpect(decide(policyOf(o), nex, { risk: "navigate", reason: "/nex ends the logon", closes: true }).run).toBe(false);
      }
    }));

  test("SAP_ALLOW_LOGOFF unset is a default, on lets options decide", () => {
    withEnv({}, () => {
      bunExpect(policyOf({}).allowLogoff).toBe(false);
      bunExpect(policyOf({ allowLogoff: true }).allowLogoff).toBe(true);
    });
    withEnv({ SAP_ALLOW_LOGOFF: "on" }, () => {
      bunExpect(policyOf({}).allowLogoff).toBe(true);
      bunExpect(policyOf({ allowLogoff: false }).allowLogoff).toBe(false);
    });
  });

  test("SAP_WRITE=confirm (removed, means off) is a ceiling too", () => withEnv({ SAP_WRITE: "confirm" }, () => bunExpect(policyOf({ write: "on" }).write).toBe("off")));

  test("unset or on: options decide, and may narrow", () => {
    withEnv({}, () => {
      bunExpect(policyOf({}).write).toBe("on");
      bunExpect(policyOf({ write: "off" }).write).toBe("off");
    });
    withEnv({ SAP_WRITE: "on" }, () => bunExpect(policyOf({ write: "off" }).write).toBe("off"));
  });

  test("SAP_BLOCK_TCODES is always blocked; options add to it", () =>
    withEnv({ SAP_BLOCK_TCODES: "SE38" }, () => {
      bunExpect(policyOf({ blockTcodes: ["va01"] }).blockTcodes.sort()).toEqual(["SE38", "VA01"]);
      bunExpect(policyOf({ blockTcodes: [] }).blockTcodes).toEqual(["SE38"]);
      bunExpect(policyOf({ env: {} }).blockTcodes).toEqual(["SE38"]);
    }));

  test("allow lists may only narrow SAP_ALLOW_TCODES and SAP_ALLOW_SYSTEMS", () =>
    withEnv({ SAP_ALLOW_TCODES: "VA03,MM03", SAP_ALLOW_SYSTEMS: "DEV" }, () => {
      bunExpect(policyOf({ allowTcodes: ["VA03"] }).allowTcodes).toEqual(["VA03"]);
      bunExpect(policyOf({ allowTcodes: [] }).allowTcodes).toEqual(["VA03", "MM03"]);
      bunExpect(policyOf({ env: {} }).allowTcodes).toEqual(["VA03", "MM03"]);
      bunExpect(() => policyOf({ allowTcodes: ["VA03", "VA01"] })).toThrow('allowTcodes: "VA01" is not in SAP_ALLOW_TCODES (VA03, MM03). Remove it, or change SAP_ALLOW_TCODES where the run is started.');
      bunExpect(policyOf({ allowSystems: ["DEV/100"] }).allowSystems).toEqual(["DEV/100"]);
      bunExpect(policyOf({ env: {} }).allowSystems).toEqual(["DEV"]);
      bunExpect(() => policyOf({ allowSystems: ["PRD"] })).toThrow(/allowSystems: "PRD" is not in SAP_ALLOW_SYSTEMS \(DEV\)/);
    }));

  test("a client-pinned SAP_ALLOW_SYSTEMS does not admit another client", () =>
    withEnv({ SAP_ALLOW_SYSTEMS: "DEV/100" }, () => {
      bunExpect(() => policyOf({ allowSystems: ["DEV"] })).toThrow(/not in SAP_ALLOW_SYSTEMS/);
      bunExpect(() => policyOf({ allowSystems: ["DEV/200"] })).toThrow(/not in SAP_ALLOW_SYSTEMS/);
    }));
});

describe("acting and asserting", () => {
  test("a display flow with web-first assertions", async () => {
    const sap = await connect({ surfaces: [new FakeSap()], ...quick });
    await sap.okcode("/nZA03");
    await sap.set("ctxtZORD-VBELN", "5000");
    await sap.key(0);
    await expect(sap).toHaveTransaction("ZA03");
    await expect(sap).toHaveTitle(/Display Order 5000/);
    await expect(sap.field("ZORD-KUNNR")).toHaveValue("2200");
    await expect(sap.field("ZORD-KUNNR")).toBeReadOnly();
    await expect(sap.field("ZORD-KUNNR")).not.toBeEditable();
    await expect(sap.field("ZORD-RUSH")).toBeChecked();
    await expect(sap.field("NOPE-X")).not.toBeVisible();
    bunExpect(await sap.field("ctxtZORD-VBELN").value()).toBe("5000");
    bunExpect(sap.code()).toEqual(['await sap.okcode("/nZA03");', 'await sap.set("ctxtZORD-VBELN", "5000");', "await sap.key(0);"]);
    bunExpect(sap.history.every((h) => h.ms >= 0)).toBe(true);
    await sap.close();
  });
  test("a negated matcher on a control that is not on the screen fails; only .not.toBeVisible passes then", async () => {
    const { FakeSurface } = await import("../helpers/fakes.js");
    const view = (box: string) => ["TRANSACTION VA03  PROGRAM SAPMV45A  SCREEN 4001", 'WINDOW wnd[0]  "Display Standard Order 4711: Overview"', 'wnd[0]/usr/txtVBAK-VBELN  field  Standard Order = "4711"  (read-only)', box, "wnd[0]/sbar  status  S: ok"].filter(Boolean).join("\n");
    const surface = new FakeSurface("sapgui");
    const s = surface.add({ id: "s1", system: "DEM", client: "100", transaction: "VA03" }, { fullView: view(""), view: view("") });
    const sap = await connect({ surfaces: [surface], ...quick });
    const box = "wnd[0]/usr/chkVBAK-AUTLF";
    try {
      await bunExpect(expect(sap.field(box)).not.toBeChecked()).rejects.toThrow(`expect(control ${box}).not.toBeChecked(): it is not on the screen`);
      for (const negated of [() => expect(sap.field(box)).not.toHaveValue("x"), () => expect(sap.field(box)).not.toContainValue("x"), () => expect(sap.field(box)).not.toBeEmpty(), () => expect(sap.field(box)).not.toBeEditable(), () => expect(sap.field(box)).not.toBeReadOnly(), () => expect(sap.field(box)).not.toHaveLabel("x")])
        await bunExpect(negated()).rejects.toThrow("it is not on the screen");
      await expect(sap.field(box)).not.toBeVisible();
      // On the screen and unticked: it passes.
      Object.assign(s, { fullView: view(`${box}  checkbox  [ ] Complete dlv.  (edit)`), view: view(`${box}  checkbox  [ ] Complete dlv.  (edit)`) });
      await expect(sap.field(box)).not.toBeChecked();
      await expect(sap.field(box)).not.toHaveValue("true");
    } finally {
      await sap.close();
    }
  });
  test("a regex with /g or /y gives the same answer on every reading (review P2)", async () => {
    const sap = await connect({ surfaces: [new FakeSap()], ...quick });
    await sap.okcode("/nZA03");
    await sap.set("ctxtZORD-VBELN", "5000");
    await sap.key(0);
    const g = /Display Order/g;
    for (let i = 0; i < 3; i++) await expect(sap).toHaveTitle(g);
    for (let i = 0; i < 3; i++) await expect(sap.field("ZORD-KUNNR")).toHaveValue(/2200/y);
    const re = /a/g;
    for (let i = 0; i < 3; i++) expect("a").toMatch(re);
    bunExpect(re.lastIndex).toBe(0);
    expect("1122").not.toMatch(/22/y);
    for (let i = 0; i < 3; i++) await expect(sap.field("ZORD-KUNNR")).not.toHaveValue(/200/y);
    await sap.close();
  });
  test("toEqual compares values, not their JSON (review P2)", () => {
    expect({ a: 1, b: 2 }).toEqual({ b: 2, a: 1 });
    bunExpect(() => expect(new Map([["k", 1]])).toEqual(new Map([["k", 2]]))).toThrow(ExpectError);
    bunExpect(() => expect([Number.NaN]).toEqual([null])).toThrow(ExpectError);
    expect([Number.NaN]).toEqual([Number.NaN]);
    bunExpect(() => expect({ when: new Date(0) }).toEqual({ when: new Date(1) })).toThrow(ExpectError);
  });
  test("toEqual reads a key that holds undefined as missing, as Jest does (review)", () => {
    expect({ a: 1, b: undefined }).toEqual({ a: 1 });
    expect({ found: true, label: undefined }).toEqual({ found: true });
    expect([{ a: 1, b: { c: undefined } }]).toEqual([{ a: 1, b: {} }]);
    bunExpect(() => expect({ a: 1, b: undefined }).toEqual({ a: 1, b: null })).toThrow(ExpectError);
    bunExpect(() => expect({ a: 1 }).not.toEqual({ a: 1, b: undefined })).toThrow(ExpectError);
  });
  test("a failing assertion says what is there, after waiting", async () => {
    const sap = await connect({ surfaces: [new FakeSap()], timeout: 250 });
    await sap.okcode("/nZA03");
    await sap.set("ctxtZORD-VBELN", "9999");
    await sap.key(0);
    await expect(sap.status()).toBeError();
    const t0 = Date.now();
    const e = await expect(sap.status()).toBeSuccess().catch((x: Error) => x);
    bunExpect(e).toBeInstanceOf(ExpectError);
    bunExpect((e as Error).message).toContain('the status bar is E: "Order 9999 does not exist"');
    bunExpect(Date.now() - t0).toBeGreaterThanOrEqual(240);
  });
  test("the guard applies to scripts: a save is refused with writes off", async () => {
    const fake = new FakeSap();
    const sap = await connect(withPollMs({ surfaces: [fake], write: "off" }, 5));
    await sap.okcode("/nZA01");
    await sap.set("ctxtZORD-KUNNR", "2200");
    await sap.key(0);
    await bunExpect(sap.key(11)).rejects.toBeInstanceOf(Refused);
    bunExpect(fake.orders.size).toBe(1);
  });
  test("by default (no write, SAP_WRITE unset) a script's save runs, once", async () => {
    const fake = new FakeSap();
    const sap = await connect({ surfaces: [fake], env: {} });
    bunExpect(sap.policy.write).toBe("on");
    await sap.okcode("/nZA01");
    await sap.set("ctxtZORD-KUNNR", "2200");
    await sap.key(0);
    await sap.key(11);
    await expect(sap.status()).toContainText("has been saved");
    bunExpect(fake.orders.size).toBe(2);
    bunExpect(fake.acts.filter((a) => a.do === "key" && a.key === 11)).toHaveLength(1);
  });
  test("SAP_WRITE=confirm in the environment: read as off, and the refusal says confirm was removed", async () => {
    const fake = new FakeSap();
    const sap = await connect({ surfaces: [fake], env: { SAP_WRITE: "confirm" } });
    await sap.okcode("/nZA01");
    await sap.set("ctxtZORD-KUNNR", "2200");
    await sap.key(0);
    const e = await sap.key(11).catch((x: Error) => x);
    bunExpect(e).toBeInstanceOf(Refused);
    bunExpect((e as Error).message).toContain("SAP_WRITE=confirm was removed and now means off");
    bunExpect(fake.orders.size).toBe(1);
    // A write set in code wins over the environment, and says nothing of confirm.
    const on = await connect({ surfaces: [new FakeSap()], env: { SAP_WRITE: "confirm" }, write: "on" });
    bunExpect(on.policy).toMatchObject({ write: "on" });
    bunExpect(on.policy.confirmRemoved).toBeUndefined();
  });
  test("code that still asks for confirm mode is told at connect, before anything runs", async () => {
    const fake = new FakeSap();
    await bunExpect(connect({ surfaces: [fake], onConfirm: () => true } as never)).rejects.toThrow('onConfirm was removed with confirm mode: writes follow write, "on" (the default) or "off"');
    await bunExpect(connect({ surfaces: [fake], write: "confirm" } as never)).rejects.toThrow('write must be "on" or "off" (got "confirm"): confirm mode was removed');
    await bunExpect(connect({ surfaces: [fake], write: "yes" } as never)).rejects.toThrow('write must be "on" or "off" (got "yes").');
    bunExpect(fake.acts).toEqual([]);
  });
  test("blocked transactions are refused", async () => {
    const sap = await connect({ surfaces: [new FakeSap()], blockTcodes: ["ZA01"] });
    await bunExpect(sap.okcode("/nZA01")).rejects.toThrow(/blocked/);
  });
  test("a trace records steps with timings, screens and SDK lines", async () => {
    const dir = await tmp("sdk-trace-");
    const sap = await connect({ surfaces: [new FakeSap()], trace: { dir, name: "trace one", screenshots: true } });
    await sap.okcode("/nZA03");
    await sap.set("ctxtZORD-VBELN", "5000");
    const { trace } = await sap.close();
    bunExpect(trace).toBe(join(dir, "trace-one.saptest.json"));
    const t = parseTest(await readFile(trace as string, "utf8"));
    bunExpect(t.steps.length).toBe(2);
    bunExpect(t.steps[0]?.code).toBe('await sap.okcode("/nZA03");');
    bunExpect(typeof t.steps[0]?.ms).toBe("number");
    bunExpect(t.steps[1]?.screen).toContain("ZORD-VBELN");
    bunExpect(t.steps[1]?.shot).toBe("trace-one.trace/step-2.png");
    bunExpect(await readFile(join(dir, "trace-one.trace/step-2.png"))).toEqual(FAKE_PNG);
  });
});

describe("code lines", () => {
  test("one line per action, shorthand where there is one", () => {
    bunExpect(codeOf({ do: "okcode", value: "/nVA03" })).toBe('await sap.okcode("/nVA03");');
    bunExpect(codeOf({ do: "set", id: "ctxtVBAK-VBELN", value: "4711" })).toBe('await sap.set("ctxtVBAK-VBELN", "4711");');
    bunExpect(codeOf({ do: "set", id: "grid", row: 0, col: "X", value: "1" })).toBe('await sap.set("grid", "1", {"row":0,"col":"X"});');
    bunExpect(codeOf({ do: "check", id: "c", value: false })).toBe('await sap.check("c", false);');
    bunExpect(codeOf({ do: "check", id: "c", value: true })).toBe('await sap.check("c");');
    bunExpect(codeOf({ do: "check", id: "c", timeout: 30 })).toBe('await sap.check("c", true, {"timeout":30});');
    bunExpect(codeOf({ do: "combo", id: "c", key: 1 })).toBe('await sap.act({"do":"combo","id":"c","key":1});');
    bunExpect(callOf({ do: "grid", id: "g", row: 1, col: "VBELN", how: "double" })).toBe('sap.act({"do":"grid","id":"g","row":1,"col":"VBELN","how":"double"})');
    bunExpect(codeOf({ do: "key", key: "Enter" })).toBe('await sap.key("Enter");');
  });
  test("a draft is a test file", () => {
    bunExpect(draftTest({ name: "va03", lines: ['await sap.okcode("/nVA03");'] })).toBe(
      'import { expect, test } from "sap-ui-automation/test";\n\ntest("va03", async ({ sap }) => {\n  await sap.okcode("/nVA03");\n});\n',
    );
  });
});

describe("grids", () => {
  test("parses a grid's rows and cells", () => {
    const g = parseGrid("wnd[0]/usr/cntlGRID1/shellcont/shell  grid  52 rows; columns: VBELN=Sales Doc. | NETWR=Net value\n  row 0: 4700 | 100.00\n  row 1: 4701 | 200.00", "g");
    bunExpect(g.columns).toEqual(["VBELN", "NETWR"]);
    bunExpect(g.titles).toEqual(["Sales Doc.", "Net value"]);
    bunExpect(g.total).toBe(52);
    bunExpect(g.rows[1]?.cells).toEqual(["4701", "200.00"]);
  });

  /** A session whose look of one control throws `error`. */
  async function lookThrows(error: Error) {
    const fake = new FakeSap();
    const open = fake.open.bind(fake);
    fake.open = async () => {
      const d = await open();
      const out: Driver = Object.create(d);
      out.look = async (o) => {
        if (o.id) throw error;
        return d.look(o);
      };
      return out;
    };
    return connect({ surfaces: [fake], ...quick });
  }

  test("a grid not on the screen is not visible; a look that fails otherwise is no answer (review P1 #5)", async () => {
    const gone = await lookThrows(new ActionError('No control "cntlGRID1" on this screen. Use an id from sap_look (the screen may have changed).'));
    await expect(gone.grid("cntlGRID1")).not.toBeVisible();
    bunExpect((await gone.grid("cntlGRID1").state()).found).toBe(false);
    await gone.close();
    const broken = await lookThrows(new Error("The SAP GUI session was closed."));
    await bunExpect(expect(broken.grid("cntlGRID1")).not.toBeVisible()).rejects.toThrow("reading it failed: The SAP GUI session was closed.");
    await bunExpect(broken.grid("cntlGRID1").state()).rejects.toThrow("session was closed");
    await broken.close();
    // An isolated workflow rebuilds host errors as plain Errors with the name copied (runner/workflow-worker.ts).
    const rebuilt = await lookThrows(Object.assign(new Error('No control "cntlGRID1" on this screen.'), { name: "ActionError" }));
    await expect(rebuilt.grid("cntlGRID1")).not.toBeVisible();
    bunExpect((await rebuilt.grid("cntlGRID1").state()).found).toBe(false);
    await rebuilt.close();
    const drift = Object.assign(new Error("Drift in step 1"), { name: "Drift" });
    const drifted = await lookThrows(drift);
    const t0 = Date.now();
    await bunExpect(expect(drifted.grid("cntlGRID1")).toBeVisible({ timeout: 5000 })).rejects.toBe(drift);
    bunExpect(Date.now() - t0).toBeLessThan(1000);
    await drifted.close();
  });
});

describe("table controls", () => {
  test("parses the compact table control format into aligned cells", () => {
    const text = [
      "tblSAPMV45ATCTRL_U_ERF_AUFTRAG  table  rows 3 (visible 3)  (cell id: <id>[col,row], e.g. txtVBAP-POSNR[0,0])",
      "  columns: 0 Item=txtVBAP-POSNR (read-only), 1 Material=ctxtRV45A-MABNR (read-only), 2 Order Quantity=txtRV45A-KWMENG (read-only), 3 Rej=chkVBAP-ABGRU",
      "  row 0: Item=10; Material=M-01; Order Quantity=5; Rej [ ]",
      "  row 1: Item=20; Material=M-02; Order Quantity=1; Rej [x]",
      "  row 2: Rej [ ]",
    ].join("\n");
    const g = parseGrid(text, "tbl");
    bunExpect(g.titles).toEqual(["Item", "Material", "Order Quantity", "Rej"]);
    bunExpect(g.columns).toEqual(["VBAP-POSNR", "RV45A-MABNR", "RV45A-KWMENG", "VBAP-ABGRU"]);
    bunExpect(g.total).toBe(3);
    bunExpect(g.rows[0]?.cells).toEqual(["10", "M-01", "5", "false"]);
    bunExpect(g.rows[1]?.cells).toEqual(["20", "M-02", "1", "true"]);
    bunExpect(g.rows[2]?.cells).toEqual(["", "", "", "false"]);
  });

  test("a legend with columns scrolled out, and two columns with one title (VA03 items on ECC Web GUI)", () => {
    const text = [
      'tblSAPMV45ATCTRL_U_ERF_AUFTRAG  table  rows 9 (visible 9) "All items"; rows can be selected  (cell id: <id>[col,row], e.g. txtVBAP-POSNR[0,0])',
      '  columns: 0 Item=txtVBAP-POSNR (read-only), 1 Material=ctxtRV45A-MABNR (read-only), 4 Description=txtVBAP-ARKTX (read-only), 5 S=chkVBAPD-EPMEH (read-only), 67 Description=txtTPRIT-BEZEI; 41 more to the right (scroll "to":"right"): Ship./Receiving Pnt, Route, ...',
      "  row 0: Item=10; Material=PUMP-01; Description [col 4]=Synthetic pump; S [x]; Description [col 67]=Standard item",
    ].join("\n");
    const g = parseGrid(text, "tbl");
    bunExpect(g.columns).toEqual(["VBAP-POSNR", "RV45A-MABNR", "VBAP-ARKTX", "VBAPD-EPMEH", "TPRIT-BEZEI"]);
    bunExpect(g.rows[0]?.cells).toEqual(["10", "PUMP-01", "Synthetic pump", "true", "Standard item"]);
  });

  test("a Fiori table's columns hidden for width are no titles of its head, with a row count or without one", () => {
    // Review of #325: "(hidden for width: ...)" was read as part of the last column's title when no count came before it.
    const bare = parseGrid('Table #table columns: Business Partner | City (hidden for width: Role; sap_look {"id":"table","rows":"0-0"} reads their cells)\n  row 0 #r0: 1000 | Berlin', "table");
    bunExpect(bare.titles).toEqual(["Business Partner", "City"]);
    bunExpect(bare.rows[0]?.cells).toEqual(["1000", "Berlin"]);
    const counted = parseGrid("Table #table columns: Business Partner | City (2 rows, 2 loaded) (hidden for width: Role (main))", "table");
    bunExpect(counted.titles).toEqual(["Business Partner", "City"]);
    bunExpect(counted.total).toBe(2);
  });

  test("long adversarial lines are read in linear time", () => {
    const t0 = performance.now();
    parseGrid(`g  grid  ${"9".repeat(50_000)}; columns: ${"columns: a".repeat(20_000)}`, "g");
    const legend = `  columns: ${"; 9 more to the left (".repeat(20_000)}\r`;
    parseGrid(`tbl  table  rows 1\n${legend}\n  row 0: ${"=a".repeat(50_000)}\r`, "tbl");
    bunExpect(bareLabel(`${" ".repeat(50_000)}x`)).toBe("x");
    bunExpect(bareLabel("Continue (Enter) ")).toBe("Continue");
    bunExpect(performance.now() - t0).toBeLessThan(200);
  });
});

describe("an action sent while SAP is still working on a step before it (review B1)", () => {
  const head = (n: string) => `TRANSACTION ZA02  PROGRAM SAPMZA02  SCREEN ${n}  SYSTEM ABA (800)`;
  const LIST = [head("200"), 'WINDOW wnd[0]  "Change Order: Overview"', "wnd[0]/tbar[1]/btn[8]  button  Execute (F8)"].join("\n");
  const CHECK = [head("300"), 'WINDOW wnd[0]  "Change Order: Check"', "wnd[0]/tbar[1]/btn[8]  button  Post (F8)"].join("\n");
  const NOTE = "NOTE SAP is still working on a step (Web GUI has locked the page until its answer is drawn): this screen is from before that step and will change.";

  /** A Web GUI tab that shows the locked LIST for `busy` more reads, then CHECK, where F8 posts. */
  class Working implements Surface {
    readonly name = "webgui" as const;
    info: SessionInfo = { id: "fake:1", surface: "webgui", system: "ABA", client: "800", where: "fake", transaction: "ZA02", title: "Change Order" };
    posted = false;
    /** The screen once the lock is over. */
    next = CHECK;
    /** SAP locks the page again right after the guard's assess: `busy` reads, then `next`. */
    relock: { busy: number; next: string } | undefined;
    /** `act` waits a lock out, as Web GUI's wake() does one under 1 s. */
    waitsOut = false;
    /** Runs after each read (a relock that comes after a given read). */
    onLook: (() => void) | undefined;
    constructor(public busy: number) {}
    private shown = () => (this.busy > 0 ? `${LIST}\n${NOTE}` : this.next);
    driver(): Driver {
      const self = this;
      return {
        get info() {
          return self.info;
        },
        refresh: async () => ({ ...self.info }),
        valid: async () => true,
        look: async () => {
          const v = self.shown();
          if (self.busy > 0) self.busy--;
          self.onLook?.();
          return v;
        },
        assess: async (a: Action): Promise<Assessment> => {
          const r: Assessment = a.do === "key" && a.key === 8 && self.shown().includes("Post (F8)") ? { risk: "commit", reason: "key 8: Post" } : { risk: "navigate", reason: a.do };
          if (self.relock) ({ busy: self.busy, next: self.next } = self.relock);
          self.relock = undefined;
          return r;
        },
        act: async (a: Action) => {
          if (self.waitsOut) self.busy = 0;
          if (a.do === "key" && a.key === 8 && self.shown().includes("Post (F8)")) self.posted = true;
          return "key F8";
        },
        screenshot: async () => Buffer.from(""),
        close: async () => {},
      };
    }
    async discover() {
      return [{ ...this.info }];
    }
    async open() {
      return this.driver();
    }
    async doctor() {
      return [];
    }
  }

  test("writes off, with a trace: F8 is judged on the screen it acts on, where it posts, and is refused", async () => {
    const dir = await tmp("sdk-busy-");
    const fake = new Working(0);
    const sap = await connect(withPollMs({ surfaces: [fake], write: "off", trace: { dir, name: "busy" } }, 5));
    // A step sent before F8 still runs: the page shows LIST, locked, for three more reads.
    fake.busy = 3;
    await bunExpect(sap.key(8)).rejects.toBeInstanceOf(Refused);
    bunExpect(fake.posted).toBe(false);
    await sap.close();
  });
  test("writes off, with a trace: SAP locks again after the judgement; the trace's wait does not let F8 run as Post", async () => {
    const dir = await tmp("sdk-relock-");
    const fake = new Working(0);
    fake.next = LIST;
    const sap = await connect(withPollMs({ surfaces: [fake], write: "off", trace: { dir, name: "relock" } }, 5));
    fake.relock = { busy: 6, next: CHECK };
    await bunExpect(sap.key(8)).rejects.toThrow('The screen changed after {"do":"key","key":8} was judged, so nothing was done: it is now ZA02, program SAPMZA02, screen 300');
    bunExpect(fake.posted).toBe(false);
    await sap.close();
  });
  // The same dynpro back with another title and F8 = Post: the view is compared, not only where it is.
  const SAME_DYNPRO_POST = [head("200"), 'WINDOW wnd[0]  "Change Order: Check"', "wnd[0]/tbar[1]/btn[8]  button  Post (F8)"].join("\n");
  test("writes off, with a trace: a relock that ends on the same dynpro with F8 = Post does not let F8 run", async () => {
    const dir = await tmp("sdk-relock-");
    const fake = new Working(0);
    fake.next = LIST;
    const sap = await connect(withPollMs({ surfaces: [fake], write: "off", trace: { dir, name: "relock" } }, 5));
    fake.relock = { busy: 4, next: SAME_DYNPRO_POST };
    await bunExpect(sap.key(8)).rejects.toThrow('The screen changed after {"do":"key","key":8} was judged, so nothing was done: it is now ZA02, program SAPMZA02, screen 200 ("Change Order: Check")');
    bunExpect(fake.posted).toBe(false);
    await sap.close();
  });
  test("writes off, with a trace: a repair's action (rated by the repair) runs only on the screen read when it was rated", async () => {
    const dir = await tmp("sdk-relock-");
    const fake = new Working(0);
    fake.next = LIST;
    const sap = await connect(withPollMs({ surfaces: [fake], write: "off", trace: { dir, name: "repair" } }, 5));
    const perform = (sap as unknown as { perform(a: NormalizedAction, rated: Assessment): Promise<unknown> }).perform.bind(sap);
    // SAP locks right after perform's first read, and the trace's read waits it out.
    fake.onLook = () => {
      fake.onLook = undefined;
      ({ busy: fake.busy, next: fake.next } = { busy: 4, next: SAME_DYNPRO_POST });
    };
    await bunExpect(perform(normalizeAction({ do: "key", key: 8 }), { risk: "navigate", reason: "repair" })).rejects.toThrow('The screen changed after {"do":"key","key":8} was judged');
    bunExpect(fake.posted).toBe(false);
    // Locked when it is read: not run, and nothing waits.
    fake.busy = 3;
    await bunExpect(perform(normalizeAction({ do: "key", key: 8 }), { risk: "navigate", reason: "repair" })).rejects.toThrow('SAP began working again after {"do":"key","key":8} was rated');
    bunExpect(fake.posted).toBe(false);
    await sap.close();
  });
  test("writes off, no trace: a lock under 1 s right after the judgement, which the act would wait out, stops it", async () => {
    const fake = new Working(0);
    fake.next = LIST;
    fake.waitsOut = true;
    const sap = await connect(withPollMs({ surfaces: [fake], write: "off" }, 5));
    fake.relock = { busy: 2, next: CHECK };
    await bunExpect(sap.key(8)).rejects.toThrow('SAP began working again after {"do":"key","key":8} was judged');
    bunExpect(fake.posted).toBe(false);
    await sap.close();
  });
  test("SAP still working after 15 s: nothing is judged and nothing runs", async () => {
    const fake = new Working(Number.POSITIVE_INFINITY);
    const sap = await connect(withPollMs({ surfaces: [fake], write: "off" }, 5));
    const t0 = Date.now();
    setSystemTime(new Date(t0));
    const tick = setInterval(() => setSystemTime(new Date(Date.now() + 5_000)), 50);
    try {
      await bunExpect(sap.key(8)).rejects.toThrow("SAP is still working on a step sent before");
    } finally {
      clearInterval(tick);
      setSystemTime();
    }
    bunExpect(fake.posted).toBe(false);
    await sap.close();
  });
});

describe("a screen SAP is still working on when the wait is over", () => {
  test("no check passes on it, negated or not, and no value is read from it; once SAP is done they do", async () => {
    const fake = new FakeSap();
    const sap = await connect(withPollMs({ surfaces: [fake], write: "on", timeout: 20 }, 5));
    await sap.okcode("/nZA03");
    await sap.set("ctxtZORD-VBELN", "5000");
    await sap.key(0);
    await sap.select("tabpT\\02");
    // Nothing was sent since the last read of the whole screen: the table is read at once.
    await expect(sap.grid("tblITEMS")).toBeVisible();
    fake.lag = Number.POSITIVE_INFINITY;
    await sap.select("tabpT\\02");
    const field = () => sap.field("ZORD-KUNNR");
    const checks: [string, () => Promise<unknown>][] = [
      ["value", () => expect(field()).toHaveValue("2200")],
      ["not value", () => expect(field()).not.toHaveValue("1")],
      ["visible", () => expect(field()).toBeVisible()],
      ["not visible", () => expect(sap.field("NOPE")).not.toBeVisible()],
      ["status", () => expect(sap.status()).toBeEmpty()],
      ["not status", () => expect(sap.status()).not.toBeError()],
      ["title", () => expect(sap).toHaveTitle(/5000/)],
      ["not transaction", () => expect(sap).not.toHaveTransaction("ZA01")],
      ["rows", () => expect(sap.grid("tblITEMS")).toBeVisible()],
      ["not rows", () => expect(sap.grid("tblITEMS")).not.toContainText("77")],
      ["read value", () => field().value()],
    ];
    for (const [name, check] of checks) {
      const said = await onFakeClock(() => check().then(() => "passed", (e: Error) => e.message));
      bunExpect([name, said]).toEqual([name, bunExpect.stringContaining("SAP is still working on a step sent before")]);
    }
    fake.lag = 0;
    fake.done();
    for (const [name, check] of checks) bunExpect([name, await check().then(() => "passed", (e: Error) => e.message)]).toEqual([name, "passed"]);
    await sap.close();
  });

  test("save() with no answer from SAP throws, and says that whether it saved is not known", async () => {
    const fake = new FakeSap();
    const sap = await connect(withPollMs({ surfaces: [fake], write: "on" }, 5));
    await sap.okcode("/nZA01");
    await sap.set("ctxtZORD-KUNNR", "2200");
    await sap.key(0);
    fake.lag = Number.POSITIVE_INFINITY;
    await bunExpect(onFakeClock(() => sap.save())).rejects.toThrow("save: SAP is still working on it (waited 15 s), so whether it saved is not known");
    bunExpect(sap.mayHaveWritten).toBe("sap.key(11)");
    await sap.close();
  });
});
