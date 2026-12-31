/**
 * Release check 0.7.2 (2026-12-13): "/nSMEN" was always sent as "/n" (#178), and the answer said "/n opens SAP Easy
 * Access". Lab, SAP GUI and Web GUI, ECC and S/4: in a transaction "/nSMEN" leaves it and answers "Cannot start
 * transaction SMEN" in a popup, while "/n" goes to SAP Easy Access; on Easy Access "/n" goes to SAP's start screen
 * (SAPMSYST 0040), where "/n" does nothing and "/nSMEN" opens Easy Access. So "/n" is sent only in a transaction.
 * The real SAP GUI surface on the fake host (test/surfaces/sapgui/fixtures.ts) and synthetic answers; no data of any system.
 */
import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { asksHome, homeOkcode, normalizeAction, setAsOkcode } from "../../../src/guard/action.js";
import { decide, listRefusal, policyFromEnv } from "../../../src/guard/guard.js";
import { startScreenNote } from "../../../src/core/reads.js";
import type { LookOptions, Surface, SurfaceName } from "../../../src/core/types.js";
import type { Screen, SessionsFacts, Transport } from "../../../src/surfaces/sapgui/facts.js";
import { sapguiSurface } from "../../../src/surfaces/sapgui/index.js";
import { createServer } from "../../../src/mcp/server.js";
import { FORMAT, type SapTest } from "../../../src/view/format.js";
import { replay } from "../../../src/record/replay.js";
import { connect } from "../../../src/sdk/index.js";
import { FakeSurface } from "../../helpers/fakes.js";
import { fakeHost, screen, sessions } from "./fixtures.js";
import { fioriIntentOfOkcode } from "../../../src/surfaces/fiori/open.js";

async function serve(surfaces: Surface[], env: Record<string, string> = { SAP_WRITE: "off" }) {
  const { server } = createServer({ policy: policyFromEnv(env), surfaces, pollMs: 5 });
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (args: Record<string, unknown>) => {
    const r = (await client.callTool({ name: "sap_act", arguments: args })) as { isError?: boolean; content: { text?: string }[] };
    return { ...r, text: r.content.map((c) => c.text ?? "").join("\n") };
  };
  return { call, close: () => client.close() };
}

const OK = "/nSMEN";

describe("homeOkcode: /n only in a transaction", () => {
  test("in a transaction, SAP GUI and Web GUI: /n, and the answer says why", () => {
    for (const surface of ["sapgui", "webgui"])
      for (const transaction of ["VA03", "FB50", "va03 (start)", "/SCWM/MON"])
        for (const v of [OK, "/nsmen", " /n SMEN "]) {
          const a = homeOkcode(normalizeAction({ do: "okcode", value: v }), { surface, transaction });
          expect([surface, transaction, v, a.value]).toEqual([surface, transaction, v, "/n"]);
          expect(setAsOkcode(a)).toBe(' (sent as /n, which goes from a transaction to SAP Easy Access)');
          expect(asksHome(a)).toBe(true);
        }
  });

  test("on SAP Easy Access and on the start screen (S000 on ECC, no transaction on S/4): as written", () => {
    for (const surface of ["sapgui", "webgui"])
      for (const transaction of ["SMEN", "SESSION_MANAGER", "S000", "", undefined]) {
        const asked = normalizeAction({ do: "okcode", value: OK });
        const a = homeOkcode(asked, { surface, transaction });
        expect([surface, transaction, a]).toEqual([surface, transaction, asked]);
        expect(setAsOkcode(a)).toBe("");
      }
  });

  test('Web GUI naming the start transaction ("VA03 (start)") on Easy Access or the start screen: the screen read decides, as written', () => {
    const asked = normalizeAction({ do: "okcode", value: OK });
    const info = { surface: "webgui", transaction: "VA03 (start)" };
    for (const v of ["TRANSACTION   PROGRAM SAPMSYST  SCREEN 0040  SYSTEM S4H (300)", "TRANSACTION VA03 (start)  PROGRAM SAPLSMTR_NAVIGATION  SCREEN 0101", "TRANSACTION X  PROGRAM SAPMSDYP  SCREEN 10"])
      expect([v, homeOkcode(asked, info, `${v}\nWINDOW wnd[0]  "SAP"`)]).toEqual([v, asked]);
    expect(homeOkcode(asked, info, 'TRANSACTION VA03  PROGRAM SAPMV45A  SCREEN 0102\nWINDOW wnd[0]  "x"').value).toBe("/n");
    // The logon screen is SAPMSYST too, screen 20: not a home screen.
    expect(homeOkcode(asked, info, "TRANSACTION S000  PROGRAM SAPMSYST  SCREEN 20").value).toBe("/n");
  });

  test("normalizeAction no longer changes it; other commands and other surfaces stay as written", () => {
    expect(normalizeAction({ do: "okcode", value: OK }).value).toBe(OK);
    const set = normalizeAction({ do: "set", id: "wnd[0]/tbar[0]/okcd", value: OK });
    expect([set.do, set.value]).toEqual(["okcode", OK]);
    // From the command field, in a transaction: both notes.
    expect(setAsOkcode(homeOkcode(set, { surface: "sapgui", transaction: "VA03" }))).toBe(
      ' (set on the command field ran as okcode: it submitted, no Enter needed; sent as /n, which goes from a transaction to SAP Easy Access)',
    );
    for (const v of ["/oSMEN", "/nSMENX", "/nSMEN X=1", "/nSMEN;=SAVE", "/n*SMEN", "SMEN", "/nS000", "/nVA03", "/n"])
      expect([v, homeOkcode(normalizeAction({ do: "okcode", value: v }), { surface: "sapgui", transaction: "VA03" }).value]).toEqual([v, v]);
    for (const surface of ["fiori", "webdynpro"]) expect(homeOkcode(normalizeAction({ do: "okcode", value: OK }), { surface, transaction: "VA03" }).value).toBe(OK);
  });

  test("the guard: SAP_BLOCK_TCODES=SMEN refuses /nSMEN in every form, sent as written or as /n; an allow list need not name it", () => {
    const block = policyFromEnv({ SAP_WRITE: "off", SAP_BLOCK_TCODES: "SMEN" });
    const allow = policyFromEnv({ SAP_WRITE: "off", SAP_ALLOW_TCODES: "VA03" });
    const nav = { risk: "navigate", reason: "okcode" } as const;
    for (const transaction of ["VA03", "SMEN", ""])
      for (const raw of [{ do: "okcode", value: OK }, { do: "set", id: "wnd[0]/tbar[0]/okcd", value: "/nsmen" }]) {
        const a = homeOkcode(normalizeAction(raw), { surface: "sapgui", transaction });
        expect(decide(block, a, nav)).toEqual({ run: false, refused: "transaction SMEN is blocked (SAP_BLOCK_TCODES)" });
        expect(decide(allow, a, nav)).toEqual({ run: true });
      }
    expect(listRefusal(block, normalizeAction({ do: "okcode", value: "/n" }))).toBeUndefined();
    expect(listRefusal(allow, normalizeAction({ do: "okcode", value: "/nVA02" }))).toBe("transaction VA02 is not in SAP_ALLOW_TCODES");
    // A save code after SMEN is no /nSMEN: judged as written, and refused with writes off.
    const save = homeOkcode(normalizeAction({ do: "okcode", value: "/nSMEN;=SAVE" }), { surface: "sapgui", transaction: "VA03" });
    expect(save.value).toBe("/nSMEN;=SAVE");
    expect(asksHome(save)).toBe(false);
    expect(decide(policyFromEnv({ SAP_WRITE: "off" }), save, { risk: "commit", reason: "save" })).toHaveProperty("refused");
  });
});

/** The fake SAP GUI host with one more session on SAP's start screen, SAPMSYST 0040 (ses[8]); it records what it was asked. */
function sapgui(startTransaction = "S000") {
  const { host: base, asked } = fakeHost();
  const START: Screen = { ...screen("easy"), transaction: startTransaction, program: "SAPMSYST", screen: "40", windows: [{ id: "wnd[0]", title: "SAP", controls: [] }] };
  const facts = (): SessionsFacts => {
    const s = sessions();
    const con = s.connections[0]!;
    con.sessions.push({ ...con.sessions[7]!, id: "/app/con[0]/ses[8]", sessionNumber: 9, transaction: startTransaction, program: "SAPMSYST", screen: "40", windows: [{ id: "wnd[0]", title: "SAP" }] });
    return s;
  };
  const host: Transport = {
    async request<T>(op: string, params: Record<string, unknown> = {}, timeoutMs?: number): Promise<T> {
      const start = String(params.session ?? "").endsWith("ses[8]");
      if (op === "sessions") return facts() as T;
      if (start && op === "screen") return START as T;
      if (start && op === "info") return facts().connections[0]!.sessions[8] as T;
      if (start && op === "act") {
        asked.push({ op, params });
        return { done: true } as T;
      }
      return base.request<T>(op, params, timeoutMs);
    },
    close() {},
  };
  return { surface: sapguiSurface({}, { platform: "win32", transport: host }), okcodes: () => asked.filter((x) => x.op === "act").map((x) => (x.params.action as { value?: string }).value) };
}

describe("SAP GUI (the surface on the fake host): what reaches SAP GUI for /nSMEN", () => {
  for (const write of ["off", "on"] as const) {
    test(`SAP_WRITE=${write}: in VA03 /n, on Easy Access and on the start screen /nSMEN as written`, async () => {
      for (const [session, sent] of [
        ["sapgui:/app/con[0]/ses[1]", "/n"],
        ["sapgui:/app/con[0]/ses[7]", OK],
        ["sapgui:/app/con[0]/ses[8]", OK],
      ] as const) {
        const { surface, okcodes } = sapgui();
        const { call, close } = await serve([surface], { SAP_WRITE: write });
        const r = await call({ session, do: "okcode", value: OK });
        expect([session, r.isError ?? false]).toEqual([session, false]);
        expect([session, okcodes()]).toEqual([session, [sent]]);
        if (sent === "/n") expect(r.text).toContain("sent as /n, which goes from a transaction to SAP Easy Access");
        else expect(r.text).not.toContain("sent as /n");
        // In a batch, and as {"app":"SMEN"}: the same.
        const b = await call({ session, actions: [{ do: "okcode", value: OK }] });
        expect(b.isError ?? false).toBe(false);
        expect([session, okcodes()]).toEqual([session, [sent, sent]]);
        await close();
      }
    });
  }

  test("SAP_ALLOW_TCODES=VA03: /nSMEN runs (as /n in VA03); /nSMEN with more after it, /*SMEN and /oSMEN are refused and reach nothing", async () => {
    const { surface, okcodes } = sapgui();
    const { call, close } = await serve([surface], { SAP_WRITE: "off", SAP_ALLOW_TCODES: "VA03" });
    const session = "sapgui:/app/con[0]/ses[1]";
    for (const value of ["/nSMEN X=1", "/*SMEN", "/oSMEN", "/nSMEN;=SAVE"]) {
      const r = await call({ session, do: "okcode", value });
      expect([value, r.isError]).toEqual([value, true]);
    }
    expect(okcodes()).toEqual([]);
    expect((await call({ session, do: "okcode", value: OK })).isError ?? false).toBe(false);
    expect(okcodes()).toEqual(["/n"]);
    await close();
  });

  test("the start screen of S/4 has no transaction: /nSMEN as written too", async () => {
    const { surface, okcodes } = sapgui("");
    const { call, close } = await serve([surface]);
    await call({ session: "sapgui:/app/con[0]/ses[8]", do: "okcode", value: OK });
    expect(okcodes()).toEqual([OK]);
    await close();
  });

  test("SAP_BLOCK_TCODES=SMEN: refused in VA03, on Easy Access and on the start screen; nothing reaches SAP GUI", async () => {
    for (const session of ["sapgui:/app/con[0]/ses[1]", "sapgui:/app/con[0]/ses[7]", "sapgui:/app/con[0]/ses[8]"]) {
      const { surface, okcodes } = sapgui();
      const { call, close } = await serve([surface], { SAP_WRITE: "on", SAP_BLOCK_TCODES: "SMEN" });
      const r = await call({ session, do: "okcode", value: OK });
      expect(r.text).toContain("transaction SMEN is blocked (SAP_BLOCK_TCODES)");
      const b = await call({ session, actions: [{ do: "set", id: "wnd[0]/tbar[0]/okcd", value: OK }] });
      expect(b.text).toContain("transaction SMEN is blocked (SAP_BLOCK_TCODES)");
      expect([session, okcodes()]).toEqual([session, []]);
      await close();
    }
  });
});

/** SAP's answers on the lab, as views: Easy Access, the start screen, a transaction. */
const view = (t: string, program: string, dynpro: string, title: string) => `TRANSACTION ${t}  PROGRAM ${program}  SCREEN ${dynpro}  SYSTEM XYZ (100)\nWINDOW wnd[0]  "${title}"\nokcd  command-field`;
const EASY = view("SMEN", "SAPLSMTR_NAVIGATION", "101", "SAP Easy Access");
const START = view("S000", "SAPMSYST", "40", "SAP");
const VA03 = view("VA03", "SAPMV45A", "102", "Display Sales Order: Initial Screen");

describe("the answers tell what SAP did (Web GUI and SAP GUI, fake sessions)", () => {
  for (const name of ["webgui", "sapgui"] as SurfaceName[]) {
    /** A session that moves as the lab did: /n from a transaction to Easy Access, from Easy Access to the start screen. */
    function lab(at: "VA03" | "SMEN" | "S000") {
      const surface = new FakeSurface(name);
      const s = surface.add({ id: "s1", system: "XYZ", client: "100", transaction: at }, { view: at === "VA03" ? VA03 : at === "SMEN" ? EASY : START, actNote: (a) => `okcode ${a.value}` });
      s.onAct = (a, me) => {
        const was = me.info.transaction;
        const to = a.value === "/n" ? (was === "SMEN" ? "S000" : was === "S000" ? "S000" : "SMEN") : a.value === OK ? "SMEN" : String(a.value).slice(2);
        me.info.transaction = to;
        me.view = to === "SMEN" ? EASY : to === "S000" ? START : VA03;
      };
      return surface;
    }

    test(`${name}: /nSMEN in VA03 runs /n and lands on Easy Access; on Easy Access it stays; on the start screen it opens Easy Access`, async () => {
      for (const [at, sent] of [["VA03", "/n"], ["SMEN", OK], ["S000", OK]] as const) {
        const surface = lab(at);
        const { call, close } = await serve([surface]);
        const r = await call({ do: "okcode", value: OK });
        expect([at, surface.acts().map((a) => a.value)]).toEqual([at, [sent]]);
        expect(r.text).not.toContain("opens SAP Easy Access");
        expect(r.text).not.toContain("start screen");
        await close();
      }
    });

    test(`${name}: /n from Easy Access to the start screen says how Easy Access opens from there`, async () => {
      const surface = lab("SMEN");
      const { call, close } = await serve([surface]);
      const r = await call({ do: "okcode", value: "/n" });
      expect(r.text).toContain('okcode /n (this is SAP\'s start screen, not SAP Easy Access: {"do":"okcode","value":"/nSMEN"} opens Easy Access)');
      const b = await call({ actions: [{ do: "okcode", value: "/nSMEN" }, { do: "okcode", value: "/n" }] });
      expect(b.text).toContain("2. okcode /n (this is SAP's start screen");
      expect(surface.acts().map((a) => a.value)).toEqual(["/n", OK, "/n"]);
      await close();
    });
  }

  test("startScreenNote: only for an okcode that led there from elsewhere", () => {
    const note = 'this is SAP\'s start screen, not SAP Easy Access: {"do":"okcode","value":"/nSMEN"} opens Easy Access';
    expect(startScreenNote({ do: "okcode" }, EASY, START)).toBe(note);
    // S/4 writes no transaction, Web GUI the screen as 0040.
    expect(startScreenNote({ do: "okcode" }, VA03, view("", "SAPMSYST", "0040", "SAP").replace("TRANSACTION   ", "TRANSACTION  "))).toBe(note);
    expect(startScreenNote({ do: "okcode" }, START, START)).toBe("");
    expect(startScreenNote({ do: "key" }, EASY, START)).toBe("");
    expect(startScreenNote({ do: "okcode" }, START, EASY)).toBe("");
    // The logon screen is SAPMSYST too, screen 20.
    expect(startScreenNote({ do: "okcode" }, EASY, view("S000", "SAPMSYST", "20", "SAP"))).toBe("");
  });
});

describe("the SDK, replay and a Fiori tab send for /nSMEN what sap_act sends", () => {
  const surfaceAt = (transaction: string) => {
    const surface = new FakeSurface("sapgui");
    surface.add({ id: "s1", system: "XYZ", client: "100", transaction }, { view: transaction === "VA03" ? VA03 : EASY, actNote: (a) => `okcode ${a.value}` });
    return surface;
  };
  for (const [at, sent] of [["VA03", "/n"], ["SMEN", OK]] as const) {
    test(`SDK in ${at}: ${sent}`, async () => {
      const surface = surfaceAt(at);
      const sap = await connect({ surfaces: [surface], write: "off" });
      await sap.okcode(OK);
      expect(surface.acts().map((a) => a.value)).toEqual([sent]);
      await sap.close();
    });
    test(`replay in ${at}: ${sent}`, async () => {
      const surface = surfaceAt(at);
      const driver = await surface.open(surface.sessions[0]!.info);
      const t = { format: FORMAT, name: "home", recorded: { at: "now", surface: "sapgui" }, start: {}, variables: {}, steps: [{ action: { do: "okcode", value: OK } }] } as unknown as SapTest;
      await replay(driver, policyFromEnv({ SAP_WRITE: "off" }), t, { pollMs: 5 });
      expect(surface.acts().map((a) => a.value)[0]).toBe(sent);
    });
  }
  test("SAP_BLOCK_TCODES=SMEN: the SDK refuses it in VA03 too, and nothing is sent", async () => {
    const surface = surfaceAt("VA03");
    const sap = await connect({ surfaces: [surface], write: "on", env: { SAP_BLOCK_TCODES: "SMEN" } });
    await expect(sap.okcode(OK)).rejects.toThrow("transaction SMEN is blocked (SAP_BLOCK_TCODES)");
    expect(surface.acts()).toEqual([]);
    await sap.close();
  });
  test("a Fiori tab: /nSMEN is the launchpad's home, as /n", () => {
    for (const v of ["/n", OK, "/n smen"]) expect([v, fioriIntentOfOkcode(v)]).toEqual([v, "#Shell-home"]);
    expect(fioriIntentOfOkcode("/nSMEN X")).toBeUndefined();
  });
});

describe("a key SAP GUI does not have (Ctrl+A, INV-06): no write handed to the user, the keys there are", () => {
  for (const write of ["off", "on"] as const)
    test(`SAP GUI on the fake host, SAP_WRITE=${write}: nothing reaches SAP GUI, and the answer names the keys`, async () => {
      for (const key of ["Control+a", "Ctrl+A"]) {
        const { surface, okcodes } = sapgui();
        const { call, close } = await serve([surface], { SAP_WRITE: write });
        for (const args of [{ session: "sapgui:/app/con[0]/ses[1]", do: "key", key }, { session: "sapgui:/app/con[0]/ses[1]", actions: [{ do: "key", key }] }]) {
          const r = await call(args);
          expect(r.isError).toBe(true);
          expect(r.text).toContain("is not a key of SAP GUI, so nothing was sent. SAP GUI's keys: Enter, F1 to F12");
          expect(r.text).not.toContain("may write");
          expect(r.text).not.toContain("ask the user to press");
        }
        expect(okcodes()).toEqual([]);
        await close();
      }
    });

  test("the DIAG method says the same, before anything is typed", async () => {
    const { assessDiag } = await import("../../../src/surfaces/diag/index.js");
    const { screen: diagScreen, win } = await import("../diag/fake-driver.js");
    const s = diagScreen([win({ program: "SAPMM07R", title: "Material Documents", dynpro: "0100", keys: [], elements: [] })]);
    expect(() => assessDiag(s, { do: "key", key: "Control+a" })).toThrow("Control+a is not a key of SAP GUI, so nothing was sent.");
  });
});

describe.skipIf(!process.env.SAP_TEST_CHROME)("Web GUI (synthetic pages in Chromium): what the command field sends for /nSMEN", () => {
  const ls = (s: string) => `'${s.replace(/'/g, "\\x27").replace(/ /g, "\\x20")}'`;
  const sid = (id: string, type: string) => `{ModalNo:0,SID:'${id}',Type:'${type}'}`;
  /** A screen as Web GUI draws it: title, command field, the header facts (transaction, program/screen). */
  const screenOf = (t: string, dynpro: string, title: string) =>
    `<div id="cuaheader" lsdata="{1:${ls(title)}}">${title}</div><input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:${sid("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">${[`TRANSACTION:${t}`, `DYNPRO:${dynpro}`, "SYSTEM:XYZ", "CLIENT:100", "USER:TESTER"]
      .map((e) => `<div id="sysInfoAreaMenuItemSAPITS_MBAR_${e.split(":")[0]}" lsdata="{13:'${e.split(":")[1]}'}"></div>`)
      .join("")}`;
  const SCREENS: Record<string, string> = {
    VA03: screenOf("VA03", "SAPMV45A/0102", "Display Sales Order: Initial Screen"),
    SMEN: screenOf("SMEN", "SAPLSMTR_NAVIGATION/0101", "SAP Easy Access"),
    S000: screenOf("S000", "SAPMSYST/0040", "SAP"),
  };
  const page = (inner: string) => `<!doctype html><html><body><div id="screen">${inner}</div><script>
  window.oLS = { n: 0, bLocked: function () { return this.n > 0; } };
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter') return;
    setTimeout(function () {
      window.oLS.n++;
      fetch('/sap/bc/gui/sap/its/webgui/post', { method: 'POST', body: document.getElementById('ToolbarOkCode').value })
        .then(function (r) { return r.text(); }).then(function (next) { document.getElementById('screen').innerHTML = next; window.oLS.n--; });
    }, 10);
  });
</script></body></html>`;

  async function open(at: "VA03" | "SMEN" | "S000") {
    const { webguiView } = await import("../../../src/surfaces/webgui/index.js");
    const { assess } = await import("../../../src/surfaces/webgui/reader.js");
    const { act } = await import("../../../src/surfaces/webgui/act.js");
    const { WebGuiSession } = await import("../../../src/surfaces/webgui/session.js");
    const { fastWebGuiSession, sharedChrome } = await import("../../helpers/shared-chrome.js");
    const context = await (await sharedChrome()).newContext();
    const tab = await context.newPage();
    let place: string = at;
    const sent: string[] = [];
    await tab.route("**/*", async (r) => {
      if (r.request().method() === "POST") {
        // SAP as in the lab: /n from a transaction to Easy Access, from Easy Access to the start screen; /nSMEN from a transaction leaves it and says it cannot start SMEN.
        const code = (r.request().postData() ?? "").trim();
        sent.push(code);
        let popup = "";
        if (code === "/n") place = place === "SMEN" || place === "S000" ? "S000" : "SMEN";
        else if (/^\/nSMEN$/i.test(code)) {
          if (place !== "SMEN" && place !== "S000") popup = '<div ct="PW" id="P1" lsdata="{0:\'x\',5:{ModalNo:1,SID:\'wnd[1]\',Type:\'GuiModalWindow\'}}"><span class="urPWTitleText">Information</span>Cannot start transaction SMEN</div>';
          place = "SMEN";
        } else place = code.replace(/^\/n/i, "").toUpperCase();
        return r.fulfill({ contentType: "text/html", body: `${SCREENS[place] ?? SCREENS.VA03}${popup}` });
      }
      return r.fulfill({ contentType: "text/html", body: page(SCREENS[place] ?? "") });
    });
    await tab.goto("http://sap.test/sap/bc/gui/sap/its/webgui?sap-client=100");
    const session = fastWebGuiSession(new WebGuiSession(tab.mainFrame()));
    const base = { id: "chrome:W1", surface: "webgui" as const, system: "XYZ", client: "100", user: "TESTER", where: "browser tab 1" };
    const driver = {
      info: base,
      refresh: async () => ({ ...base, transaction: /^TRANSACTION (\S*)/.exec(await webguiView(session, { compact: true }))?.[1] ?? "" }),
      valid: async () => !tab.isClosed(),
      look: (o: LookOptions) => webguiView(session, o),
      assess: (a: never) => assess(session, a),
      act: (a: never) => act(session, a),
      screenshot: () => tab.screenshot(),
      close: async () => {},
    };
    const surface = { name: "webgui", discover: async () => [base], open: async () => driver, doctor: async () => [] } as unknown as Surface;
    return { surface, sent, close: () => context.close() };
  }

  test("in VA03: /n, and SAP Easy Access is shown without a popup; on Easy Access and on the start screen: /nSMEN", async () => {
    for (const [at, code, lands] of [["VA03", "/n", "SMEN"], ["SMEN", OK, "SMEN"], ["S000", OK, "SMEN"]] as const) {
      const w = await open(at);
      const { call, close } = await serve([w.surface]);
      try {
        const r = await call({ do: "okcode", value: OK });
        expect([at, w.sent]).toEqual([at, [code]]);
        expect([at, /^TRANSACTION (\S+)/m.exec(r.text)?.[1]]).toEqual([at, lands]);
        expect([at, r.text.includes("WINDOW wnd[1]")]).toEqual([at, false]);
      } finally {
        await close();
        await w.close();
      }
    }
  }, 30_000);
});
