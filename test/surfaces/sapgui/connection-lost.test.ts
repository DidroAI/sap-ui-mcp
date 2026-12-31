/**
 * SAP dropped the connection (Linear SAP-69): SAP GUI says so only in a Windows
 * dialog box, while scripting still answers with the screen from before and
 * takes keys that reach nothing (live, 2026-12-08). Played here with made-up
 * screens and boxes, as ps/host-lib.ps1 Box-Facts reads them. No SAP data.
 */
import { describe, expect, test } from "bun:test";
import type { BoxFacts, Screen, SessionsFacts, Transport } from "../../../src/surfaces/sapgui/facts.js";
import { HostError } from "../../../src/surfaces/sapgui/host.js";
import { sapguiSurface } from "../../../src/surfaces/sapgui/index.js";
import { blockingBox, partnerHost, saysBroken } from "../../../src/surfaces/sapgui/dropped.js";

const BROKEN: BoxFacts = {
  title: "SAP GUI for Windows 800",
  text: "Connection to partner '10.0.0.5:3200' broken\nTime  Tue Dec 08 10:00:00 2026\nComponent  NI (network interface)\nReturn code  -6",
  owner: "session",
};
const BROKEN_DE: BoxFacts = { title: "SAP GUI für Windows 800", text: "Verbindung zum Partner '10.0.0.5:3200' unterbrochen", owner: "" };
const SECURITY: BoxFacts = { title: "SAP GUI Security", text: "SAP GUI wants to write the file C:\\temp\\export.txt.\nDo you want to allow this?", owner: "session" };
const LOGON_OPTIONS: BoxFacts = { title: "SAP GUI Options", text: "Visual Design", owner: "other" };

const easyAccess = (boxes?: BoxFacts[], connectionString = "/H/10.0.0.5/S/3200"): Screen => ({
  transaction: "SESSION_MANAGER",
  program: "SAPLSMTR_NAVIGATION",
  screen: "0100",
  language: "EN",
  activeWindow: "wnd[0]",
  windows: [
    {
      id: "wnd[0]",
      title: "SAP Easy Access",
      controls: [
        { id: "wnd[0]", type: "GuiMainWindow", name: "wnd[0]", text: "SAP Easy Access" },
        { id: "wnd[0]/tbar[0]/okcd", type: "GuiOkCodeField", name: "okcd", text: "", changeable: true },
        { id: "wnd[0]/tbar[0]/btn[3]", type: "GuiButton", name: "btn[3]", text: "Back", tip: "Back (F3)", changeable: true },
        { id: "wnd[0]/sbar", type: "GuiStatusbar", name: "sbar", text: "" },
      ],
    },
  ],
  ...(boxes ? { boxes, connectionString } : {}),
});

/** A driver over a host that shows `screen`; `after` are the boxes the host finds once an action was sent. */
async function on(screen: Screen, after?: BoxFacts[]) {
  const acts: unknown[] = [];
  const host: Transport = {
    async request<T>(op: string, params: Record<string, unknown> = {}): Promise<T> {
      // Once an action was sent, every read sees the boxes it left.
      const boxes = acts.length && after ? after : (screen.boxes ?? []);
      if (op === "screen") return structuredClone({ ...screen, ...(boxes.length ? { boxes, connectionString: screen.connectionString ?? "" } : {}) }) as T;
      if (op === "describe") return { found: false } as T;
      if (op === "info") return { id: "/app/con[0]/ses[0]", busy: false, sessionNumber: 1 } as T;
      if (op === "act") {
        acts.push(params.action);
        // As the host answers: the boxes it found right after the step, when there are any.
        return { done: true, ...(after?.length ? { boxes: after, connectionString: screen.connectionString ?? "" } : {}) } as T;
      }
      throw new HostError(`UNKNOWN_OP: ${op}`);
    },
    close() {},
  };
  const d = await sapguiSurface({}, { platform: "win32", transport: host }).open({ id: "sapgui:/app/con[0]/ses[0]", surface: "sapgui", where: "test" });
  return { d, acts };
}

describe("sapgui: which boxes block a session", () => {
  test("a broken connection, in English and German, with SAP's technical names", () => {
    expect(saysBroken(BROKEN)).toBe(true);
    expect(saysBroken(BROKEN_DE)).toBe(true);
    expect(saysBroken({ title: "SAP GUI", text: "rc = NIECONN_BROKEN", owner: "" })).toBe(true);
    expect(saysBroken(SECURITY)).toBe(false);
    expect(partnerHost(BROKEN.text)).toBe("10.0.0.5");
    expect(partnerHost("no partner here")).toBe("");
  });

  test("a box that names another partner speaks of another connection", () => {
    expect(blockingBox([BROKEN_DE], "/H/10.0.0.5/S/3200")?.dropped).toBe(true);
    expect(blockingBox([BROKEN_DE], "/H/10.9.9.9/S/3200")).toBeUndefined();
    // A connection string that cannot be compared: the box counts.
    expect(blockingBox([BROKEN_DE], "")?.dropped).toBe(true);
    // Held by this session's own window: it counts, whatever the string.
    expect(blockingBox([BROKEN], "/H/10.9.9.9/S/3200")?.dropped).toBe(true);
  });

  test("a host is matched whole: 10.0.0.5 is not 10.0.0.50, sap is not sapecc", () => {
    const lost = (host: string): BoxFacts => ({ title: "SAP GUI for Windows", text: `Connection to partner '${host}:3200' broken`, owner: "" });
    expect(blockingBox([lost("10.0.0.5")], "/H/10.0.0.50/S/3200")).toBeUndefined();
    expect(blockingBox([lost("sap")], "/H/sapecc.corp/S/3200")).toBeUndefined();
    expect(blockingBox([lost("SAPECC.corp")], "/H/router/S/3299/H/sapecc.corp/S/3200")?.dropped).toBe(true);
    expect(blockingBox([lost("msg.corp")], "/M/msg.corp/S/3600/G/PUBLIC")?.dropped).toBe(true);
  });

  test("a box titled as one of the session's windows is that window (a SAP popup), not a box", () => {
    const popup: BoxFacts = { title: "Exit Editing", text: "", owner: "session" };
    expect(blockingBox([popup], "/H/10.0.0.5/S/3200", [{ title: "Change Sales Order" }, { title: "Exit Editing" }])).toBeUndefined();
    expect(blockingBox([popup, SECURITY], "", [{ title: "Exit Editing" }])?.said).toStartWith("SAP GUI Security");
  });

  test("another box held by this session blocks it; SAP Logon's own does not", () => {
    expect(blockingBox([SECURITY])).toEqual({ said: "SAP GUI Security: SAP GUI wants to write the file C:\\temp\\export.txt.", dropped: false });
    expect(blockingBox([LOGON_OPTIONS])).toBeUndefined();
    expect(blockingBox([])).toBeUndefined();
    expect(blockingBox(undefined)).toBeUndefined();
  });
});

describe("sapgui: SAP dropped the connection", () => {
  test("the view says it right below the header, the screen still shown", async () => {
    const { d } = await on(easyAccess([BROKEN]));
    for (const compact of [true, false]) {
      const view = await d.look({ compact });
      expect(view).toContain(`NOTE SAP GUI shows "SAP GUI for Windows 800: Connection to partner '10.0.0.5:3200' broken". SAP dropped the connection`);
      expect(view).toContain("log on again");
      expect(view).toContain("Easy Access");
    }
  });

  test("every action is refused at once, nothing sent, and the guard's assess refuses too", async () => {
    const { d, acts } = await on(easyAccess([BROKEN]));
    for (const action of [{ do: "okcode", value: "/nVA03" }, { do: "key", key: "Enter" }, { do: "press", id: "wnd[0]/tbar[0]/btn[3]" }, { do: "set", id: "wnd[0]/tbar[0]/okcd", value: "VA03" }] as const) {
      await expect(d.assess(action)).rejects.toThrow("SAP dropped the connection");
      await expect(d.act(action)).rejects.toThrow("Nothing was sent");
    }
    expect(acts).toEqual([]);
  });

  test("a box of another connection changes nothing here", async () => {
    const { d, acts } = await on(easyAccess([{ ...BROKEN, owner: "other" }], "/H/10.9.9.9/S/3200"));
    expect(await d.look({ compact: true })).not.toContain("NOTE SAP GUI");
    expect(await d.act({ do: "okcode", value: "/nVA03" })).toBe("okcode /nVA03");
    expect(acts).toHaveLength(1);
  });

  test("a drop during the step: the answer never says it ran", async () => {
    const { d, acts } = await on(easyAccess(), [BROKEN]);
    await expect(d.act({ do: "okcode", value: "/nVA03" })).rejects.toThrow("the step may not have reached SAP: do not repeat it");
    expect(acts).toHaveLength(1);
    // And the next action is refused before it is sent.
    await expect(d.act({ do: "key", key: "Enter" })).rejects.toThrow("Nothing was sent");
    expect(acts).toHaveLength(1);
  });

  test("a message box over the session holds actions until the user closes it", async () => {
    const { d, acts } = await on(easyAccess([SECURITY]));
    expect(await d.look({ compact: true })).toContain('NOTE SAP GUI shows a message over this session: "SAP GUI Security');
    await expect(d.act({ do: "key", key: "Enter" })).rejects.toThrow("Ask the user to read and close it");
    expect(acts).toEqual([]);
  });

  test("a SAP popup (wnd[1]) is answered, never taken for a box over the session", async () => {
    const screen = easyAccess([{ title: "Exit Editing", text: "", owner: "session" }]);
    screen.windows.push({ id: "wnd[1]", title: "Exit Editing", controls: [{ id: "wnd[1]/usr/btnSPOP-OPTION1", type: "GuiButton", name: "SPOP-OPTION1", text: "Yes", changeable: true }] });
    const { d, acts } = await on(screen);
    expect(await d.look({ compact: true })).not.toContain("NOTE SAP GUI");
    await d.act({ do: "press", id: "wnd[1]/usr/btnSPOP-OPTION1" });
    expect(acts).toHaveLength(1);
  });

  test("the block lifts once the box is closed: the next read sees none", async () => {
    let boxes: BoxFacts[] = [SECURITY];
    const acts: unknown[] = [];
    const host: Transport = {
      async request<T>(op: string, params: Record<string, unknown> = {}): Promise<T> {
        const extra = boxes.length ? { boxes, connectionString: "/H/10.0.0.5/S/3200" } : {};
        if (op === "screen") return structuredClone({ ...easyAccess(), ...extra }) as T;
        if (op === "info") return { id: "/app/con[0]/ses[0]", busy: false, sessionNumber: 1, windows: [{ id: "wnd[0]", title: "SAP Easy Access" }], ...extra } as T;
        if (op === "describe") return { found: false } as T;
        if (op === "act") return (acts.push(params.action), { done: true }) as T;
        throw new HostError(`UNKNOWN_OP: ${op}`);
      },
      close() {},
    };
    const d = await sapguiSurface({}, { platform: "win32", transport: host }).open({ id: "sapgui:/app/con[0]/ses[0]", surface: "sapgui", where: "test" });
    await expect(d.act({ do: "key", key: "Enter" })).rejects.toThrow("Nothing was sent");
    // The user closed it: a look reads again, and the session takes input.
    boxes = [];
    expect(await d.look({ compact: true })).not.toContain("NOTE SAP GUI");
    expect(await d.act({ do: "key", key: "Enter" })).toBe("key 0");
    expect(acts).toHaveLength(1);
    // refresh() reads the session too: it sets the block, and lifts it.
    boxes = [BROKEN];
    expect((await d.refresh()).title).toContain("SAP dropped the connection");
    await expect(d.act({ do: "key", key: "Enter" })).rejects.toThrow("Nothing was sent");
    boxes = [];
    expect((await d.refresh()).title).toBe("SAP Easy Access");
    expect(await d.act({ do: "key", key: "Enter" })).toBe("key 0");
    expect(acts).toHaveLength(2);
  });

  test("sap_sessions marks the dropped session", async () => {
    const facts: SessionsFacts = {
      active: "/app/con[0]/ses[0]",
      connections: [
        {
          id: "/app/con[0]",
          description: "ECC",
          disabledByServer: false,
          sessions: [
            { id: "/app/con[0]/ses[0]", busy: false, sessionNumber: 1, windows: [{ id: "wnd[0]", title: "SAP Easy Access" }], boxes: [BROKEN], connectionString: "/H/10.0.0.5/S/3200" },
            { id: "/app/con[0]/ses[1]", busy: false, sessionNumber: 2, windows: [{ id: "wnd[0]", title: "Display Sales Order" }] },
          ],
        },
      ],
    };
    const host: Transport = {
      async request<T>(op: string): Promise<T> {
        if (op === "sessions") return structuredClone(facts) as T;
        throw new HostError(`UNKNOWN_OP: ${op}`);
      },
      close() {},
    };
    const list = await sapguiSurface({}, { platform: "win32", transport: host }).discover();
    expect(list[0]?.title).toBe("SAP Easy Access (SAP dropped the connection: the user logs on again)");
    // The other session of the same connection lost the same link: marked too.
    expect(list[1]?.title).toBe("Display Sales Order (SAP dropped the connection: the user logs on again)");
  });

  test("a closed session says SAP may have ended it", async () => {
    const host: Transport = {
      async request<T>(): Promise<T> {
        throw new HostError("NO_SESSION: session /app/con[0]/ses[0] is closed");
      },
      close() {},
    };
    const d = await sapguiSurface({}, { platform: "win32", transport: host }).open({ id: "sapgui:/app/con[0]/ses[0]", surface: "sapgui", where: "test" });
    await expect(d.look({ compact: true })).rejects.toThrow("dropped connection");
  });
});
