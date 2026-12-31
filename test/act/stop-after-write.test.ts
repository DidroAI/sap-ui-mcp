/**
 * A batch stops after a write, and the write's line keeps SAP's message (release check 0.7.1, FIN-01 Web GUI ECC):
 * FB50 posted on Ctrl+S and came back to the same empty screen with "Document … was posted"; the batch went on, its
 * Enter answered "E: Enter valid date" over that message, and the agent, seeing no posting, posted again.
 * One FB50-shaped screen per surface, in that surface's view format (synthetic: no SAP data, no SAP).
 */
import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { policyFromEnv } from "../../src/guard/guard.js";
import type { Action, SurfaceName } from "../../src/core/types.js";
import { timeoutText } from "../../src/surfaces/sapgui/host.js";
import { createServer } from "../../src/mcp/server.js";
import { FakeSurface } from "../helpers/fakes.js";

type Format = "sapgui" | "webgui" | "fiori" | "webdynpro";

/** The posting screen of each surface: a date, an amount, and SAP's message (status bar, toast, MESSAGES line). */
function view(format: Format, f: Record<string, string>, status: string): string {
  if (format === "fiori")
    return [
      "FIORI  JournalEntry-create  system ABA/800",
      'PAGE "Post General Journal Entries" (#JournalEntry-create)',
      `  Input "Document Date" = "${f.bldat ?? ""}"  #bldat`,
      `  Input "Amount" = "${f.wrbtr ?? ""}"  #wrbtr`,
      '  Button "Post"  #post',
      ...(status ? [`TOAST "${status.replace(/^[SIWEA]: /, "")}"`] : []),
    ].join("\n");
  if (format === "webdynpro")
    return [
      "WEBDYNPRO ZFB50_WDA  SYSTEM ABA (800)",
      'WINDOW main  "Enter G/L Account Document"',
      `bldat  field  Document Date = "${f.bldat ?? ""}"  (edit)`,
      `wrbtr  field  Amount = "${f.wrbtr ?? ""}"  (edit)`,
      "post  button  Post",
      ...(status ? [`MESSAGES  ${status}`] : []),
    ].join("\n");
  return [
    "TRANSACTION FB50  PROGRAM SAPMF05A  SCREEN 1001  SYSTEM ABA (800)",
    'WINDOW wnd[0]  "Enter G/L Account Document: Company Code 1000"',
    `wnd[0]/usr/ctxtBLDAT  field  Document Date = "${f.bldat ?? ""}"  (edit)`,
    `wnd[0]/usr/txtWRBTR  field  Amount = "${f.wrbtr ?? ""}"  (edit)`,
    "wnd[0]/tbar[0]/btn[11]  button  Post (Ctrl+S)",
    ...(status ? [`wnd[0]/sbar  status  ${status}`] : []),
  ].join("\n");
}

const isSave = (a: Action) => a.do === "key" && /^(11|control\+s|ctrl\+s)$/i.test(String(a.key));
const isEnter = (a: Action) => a.do === "key" && (a.key === 0 || a.key === "Enter");

/**
 * FB50 as the bench met it: Ctrl+S posts and comes back to the same screen, empty, with "Document … was posted";
 * Enter without a date answers "E: Enter valid date" on that screen. `enterPosts`: the guard judges Enter a write.
 */
async function fb50(format: Format, env: Record<string, string>, enterPosts = false, afterSave: "busy" | "popup" | "" = "") {
  const surface = new FakeSurface(format satisfies SurfaceName);
  const fields: Record<string, string> = {};
  const posted: string[] = [];
  let status = "";
  const s = surface.add({ id: `${format}:1`, system: "ABA", client: "800", transaction: format === "fiori" ? "JournalEntry-create" : format === "webdynpro" ? "ZFB50_WDA" : "FB50" });
  let busy = false;
  let popup = false;
  const draw = () => {
    s.view = view(format, fields, status);
    if (popup) s.view += '\nWINDOW wnd[1]  "Document posted"\nwnd[1]/tbar[0]/btn[0]  button  Continue (Enter)';
    if (busy) s.view += "\nNOTE SAP is still working on a step (Web GUI has locked the page until its answer is drawn): this screen is from before that step and will change.";
    s.fullView = s.view;
  };
  draw();
  s.assess = (a) => (isSave(a) ? { risk: "commit", reason: "Post (Ctrl+S)" } : enterPosts && isEnter(a) ? { risk: "commit", reason: "Enter posts" } : { risk: "navigate", reason: a.do });
  s.onAct = (a) => {
    if (a.do === "set") fields[String(a.id).replace(/^.*\/(ctxt|txt)/, "").replace(/^#/, "").toLowerCase()] = String(a.value);
    else if (isSave(a)) {
      const n = String(100000010 + posted.length);
      posted.push(n);
      for (const k of Object.keys(fields)) delete fields[k];
      if (afterSave === "busy") busy = true;
      else if (afterSave === "popup") popup = true;
      else status = `S: Document ${n} was posted in company code 1000`;
    } else if (isEnter(a)) status = fields.bldat ? "" : "E: Enter valid date";
    draw();
  };
  // busyWaitMs: SAP still working is waited for 200 ms, not 15 s; its end, still busy, is what the busy case reaches.
  const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off", ...env }), surfaces: [surface], pollMs: 5, busyWaitMs: 200 });
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const batch = async (actions: unknown[]) => {
    const r = (await client.callTool({ name: "sap_act", arguments: { actions } })) as { isError?: boolean; content: { text?: string }[] };
    return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
  };
  const sent = () => surface.acts().map((x) => (x.do === "key" ? `key ${String(x.key)}` : `${x.do} ${String(x.id)}`));
  return { batch, posted, sent };
}

const ids = (format: Format) => (format === "fiori" ? { date: "#bldat", amount: "#wrbtr" } : format === "webdynpro" ? { date: "bldat", amount: "wrbtr" } : { date: "ctxtBLDAT", amount: "txtWRBTR" });
const POSTED = "Document 100000010 was posted in company code 1000";

for (const format of ["sapgui", "webgui", "fiori", "webdynpro"] as const) {
  const { date, amount } = ids(format);
  const DATE = { do: "set", id: date, value: "12.12.2026" };
  const AMOUNT = { do: "set", id: amount, value: "100" };
  const SAVE = { do: "key", key: "Ctrl+S" };
  const ENTER = { do: "key", key: "Enter" };
  /** How SAP's message reads on this surface: a toast has no type. */
  const said = format === "fiori" ? `SAP said "${POSTED}"` : `SAP said "S: ${POSTED}"`;

  describe(`${format}: a batch stops after a write`, () => {
    test("[set, set, Ctrl+S, Enter]: stops after Ctrl+S, its line keeps the posted message, Enter is not sent", async () => {
      const { batch, posted, sent } = await fb50(format, { SAP_WRITE: "on" });
      const r = await batch([DATE, AMOUNT, SAVE, { ...ENTER, expect: { popup: true } }]);
      expect(r.error).toBe(false);
      expect(r.text.split("\n")[0]).toBe(
        `Ran 3 of 4 actions. Stopped: after action 3: it may write (${said}), and a batch stops after a write. Read SAP's message and the screen first; send the write again only if SAP says nothing was saved. Action 4 did not run.`,
      );
      expect(r.text).toMatch(new RegExp(`\\n3\\. [^\\n]*\\(${said.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\)\\n`));
      expect(r.text).not.toContain("Enter valid date");
      expect(posted).toEqual(["100000010"]);
      expect(sent()).toEqual([`set ${date}`, `set ${amount}`, "key Control+s"]);
    });

    test("a write as the last action: its line keeps SAP's message too", async () => {
      const { batch, posted } = await fb50(format, { SAP_WRITE: "on" });
      const r = await batch([DATE, AMOUNT, SAVE]);
      expect(r.text.split("\n")[0]).toBe("Ran 3 actions.");
      expect(r.text).toContain(`(${said})`);
      expect(posted).toHaveLength(1);
    });

    test("a batch without a write still runs to its end", async () => {
      const { batch, sent } = await fb50(format, { SAP_WRITE: "on" });
      const r = await batch([DATE, AMOUNT, ENTER]);
      expect(r.error).toBe(false);
      expect(r.text.split("\n")[0]).toBe("Ran 3 actions.");
      expect(sent()).toEqual([`set ${date}`, `set ${amount}`, "key Enter"]);
    });

    test("writes off: the write is refused and the batch ends there, as before", async () => {
      const { batch, posted, sent } = await fb50(format, {});
      const r = await batch([DATE, AMOUNT, SAVE, ENTER]);
      expect(r.error).toBe(true);
      expect(r.text.split("\n")[0]).toStartWith('Ran 2 of 4 actions. Stopped: action 3 ({"do":"key","key":"Control+s"}) was refused: this action may write');
      expect(posted).toEqual([]);
      expect(sent()).toEqual([`set ${date}`, `set ${amount}`]);
    });

    // A toast has no message type: Fiori's errors are not carried on into input (#143), so nothing to check there.
    if (format !== "fiori") {
      test("#143 still holds without a write: an error after Enter, and the next actions type into the screen, so the batch goes on", async () => {
        const { batch, sent } = await fb50(format, { SAP_WRITE: "on" });
        const r = await batch([AMOUNT, ENTER, DATE, ENTER]);
        expect(r.text.split("\n")[0]).toBe("Ran 4 actions.");
        expect(r.text).toContain('(SAP said "E: Enter valid date"; the actions after it type into this screen, so the batch went on)');
        expect(sent()).toEqual([`set ${amount}`, "key Enter", `set ${date}`, "key Enter"]);
      });

      test("#143 does not carry past a write: an Enter judged a write that answers an error stops the batch", async () => {
        const { batch, sent } = await fb50(format, { SAP_WRITE: "on" }, true);
        const r = await batch([AMOUNT, ENTER, DATE, ENTER]);
        expect(r.text.split("\n")[0]).toStartWith('Ran 2 of 4 actions. Stopped: after action 2: it may write (SAP said "E: Enter valid date"), and a batch stops after a write.');
        expect(r.text).not.toContain("so the batch went on");
        expect(sent()).toEqual([`set ${amount}`, "key Enter"]);
      });
    }
  });
}

describe("the screen after an action of a batch could not be read", () => {
  const LOST = new Error("The tab closed while it was read");
  /** FB50 whose reads fail once the action `after` ran. */
  async function lost(after: (a: Action) => boolean, status = "", error = LOST, failEnter?: (n: number) => Error | undefined) {
    const surface = new FakeSurface("webgui");
    let gone = false;
    let enters = 0;
    surface.add(
      { id: "webgui:1", system: "ABA", client: "800", transaction: "FB50" },
      {
        view: view("webgui", {}, ""),
        assess: (a) => (isSave(a) ? { risk: "commit", reason: "Post (Ctrl+S)" } : { risk: "navigate", reason: a.do }),
        onAct: (a, s) => {
          if (after(a)) gone = true;
          if (isEnter(a) && status) s.view = view("webgui", {}, status);
          const failed = isEnter(a) ? failEnter?.(++enters) : undefined;
          if (failed) {
            s.view = view("webgui", {}, "S: Document 1 was posted");
            throw failed;
          }
        },
        failLook: () => (gone ? error : undefined),
      },
    );
    const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "on" }), surfaces: [surface], pollMs: 5, busyWaitMs: 200, structured: true, code: false });
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const batch = async (actions: unknown[]) => {
      const r = (await client.callTool({ name: "sap_act", arguments: { actions } })) as { isError?: boolean; content: { text?: string }[]; structuredContent?: { ran?: number; total?: number; stopped?: { why: string }; screen?: unknown } };
      return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n"), data: r.structuredContent };
    };
    return { batch, surface };
  }
  const AMOUNT = { do: "set", id: "txtWRBTR", value: "100" };
  const SAVE = { do: "key", key: "Ctrl+S" };
  const ENTER = { do: "key", key: "Enter" };

  for (const [name, actions, rest] of [
    ["with a step after it", [AMOUNT, SAVE, ENTER], " Action 3 did not run."],
    ["as the last action", [AMOUNT, SAVE], ""],
  ] as const)
    test(`a write ${name}: the steps that ran, which one it was, and that it may have written`, async () => {
      const { batch, surface } = await lost(isSave);
      const r = await batch([...actions]);
      expect(r.error).toBe(false);
      expect(r.text).toBe(
        `Ran 2 of ${actions.length} actions. Stopped: after action 2: it ran and may have written, but the screen after it could not be read (The tab closed while it was read), so whether it saved is not known. Look at the screen (sap_look) before you send anything: sent again, it may write twice.${rest}\n1. did set\n2. did key`,
      );
      expect(r.data).toMatchObject({ ran: 2, total: actions.length, stopped: { why: "unread" }, screen: {} });
      expect(surface.acts()).toHaveLength(2);
    });
  test("a step that is no write: it ran, and the batch ends there", async () => {
    const { batch, surface } = await lost((a) => a.do === "set");
    const r = await batch([AMOUNT, SAVE]);
    expect(r.error).toBe(false);
    expect(r.text.split("\n")[0]).toBe("Ran 1 of 2 actions. Stopped: after action 1: it ran, but the screen after it could not be read (The tab closed while it was read). Look at the screen (sap_look) before you send anything. Action 2 did not run.");
    expect(surface.acts().map((a) => a.do)).toEqual(["set"]);
  });
  test("after the Enter that accepted a warning: said with the warning, and nothing after it runs", async () => {
    let enters = 0;
    const { batch, surface } = await lost((a) => isEnter(a) && ++enters === 2, "W: Check the date");
    const r = await batch([AMOUNT, ENTER, SAVE]);
    expect(r.error).toBe(false);
    expect(r.text.split("\n")[0]).toStartWith('Ran 2 of 3 actions. Stopped: after action 2, whose warning "W: Check the date" Enter accepted: it ran, but the screen after it could not be read');
    expect(r.data).toMatchObject({ ran: 2, total: 3, stopped: { why: "unread" } });
    expect(surface.acts().map((a) => a.do)).toEqual(["set", "key", "key"]);
  });
  test("SAP did not answer in time: the screen is read once, not twice", async () => {
    const { batch, surface } = await lost(isSave, "", new Error(timeoutText(60, undefined)));
    const r = await batch([AMOUNT, SAVE]);
    expect(r.text).toContain("could not be read (SAP GUI did not answer within 60 s (a step still running, or a dialog box waiting for a person)), so whether it saved is not known");
    expect(surface.log.slice(surface.log.findLastIndex((l) => l.op === "act")).filter((l) => l.op === "look")).toHaveLength(1);
  });
  test("the Enter that accepts a warning fails: it may have reached SAP, the screen from before it is not shown, nothing after it runs", async () => {
    const { batch, surface } = await lost(() => false, "W: Check the date", LOST, (n) => (n === 2 ? new Error(timeoutText(60, undefined, true)) : undefined));
    const r = await batch([AMOUNT, ENTER, AMOUNT]);
    expect(r.error).toBe(true);
    expect(r.text).toBe(
      `Ran 2 of 3 actions. Stopped: after action 2: Enter to accept SAP's warning "W: Check the date" failed (SAP GUI did not answer within 60 s (a step still running, or a dialog box waiting for a person)); it may have reached SAP. Look at the screen (sap_look) before you send anything. Action 3 did not run.\n1. did set\n2. did key`,
    );
    expect(r.data).toMatchObject({ ran: 2, total: 3, stopped: { why: "failed" }, screen: {} });
    expect(surface.acts().map((a) => a.do)).toEqual(["set", "key", "key"]);
  });
});

describe("after a write the screen is not SAP's answer, or a popup holds it", () => {
  test("SAP still working after the write: the batch stops as busy, and does not say that nothing was saved", async () => {
    const { batch, sent } = await fb50("webgui", { SAP_WRITE: "on" }, false, "busy");
    const r = await batch([{ do: "set", id: "txtWRBTR", value: "100" }, { do: "key", key: "Ctrl+S" }, { do: "key", key: "Enter" }]);
    expect(r.text.split("\n")[0]).toBe(
      "Ran 2 of 3 actions. Stopped: after action 2: it may write, and SAP is still working on it, so whether it saved is not known. Look at the screen again (sap_look) before you send anything. Action 3 did not run.",
    );
    expect(r.text).toContain("\n2. did key (SAP is still working on it)\n");
    expect(r.text).not.toContain("SAP showed no message");
    expect(sent()).toEqual(["set txtWRBTR", "key Control+s"]);
  });

  test("a popup after the write: its line names it", async () => {
    const { batch, sent } = await fb50("sapgui", { SAP_WRITE: "on" }, false, "popup");
    const r = await batch([{ do: "set", id: "txtWRBTR", value: "100" }, { do: "key", key: "Ctrl+S" }, { do: "key", key: "Enter" }]);
    expect(r.text.split("\n")[0]).toStartWith('Ran 2 of 3 actions. Stopped: after action 2: it may write (a popup opened ("Document posted")), and a batch stops after a write.');
    expect(sent()).toEqual(["set txtWRBTR", "key Control+s"]);
  });

  test("a read step after the write does not run either", async () => {
    const { batch, sent } = await fb50("sapgui", { SAP_WRITE: "on" });
    const r = await batch([{ do: "set", id: "txtWRBTR", value: "100" }, { do: "key", key: "Ctrl+S" }, { do: "look", id: "txtWRBTR" }, { do: "key", key: "Enter" }]);
    expect(r.text.split("\n")[0]).toEndWith("Actions 3 to 4 did not run.");
    expect(r.text).not.toContain("sap_look");
    expect(sent()).toEqual(["set txtWRBTR", "key Control+s"]);
  });
});
