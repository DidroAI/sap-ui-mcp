import { describe, expect, test } from "bun:test";
import { doctorReport } from "../src/cli/doctor.js";
import type { Surface } from "../src/core/types.js";
import { type SessionProbe, sessionFromTasklist, windowsSession } from "../src/sapgui-diag/remote-session.js";
import { diagNotStarted, surfacesFromEnv } from "../src/surfaces.js";

describe("SAP_SURFACES and SAP_GUI_METHOD (review, 2026-11-24)", () => {
  test("any case, spaces and empty entries are ignored, each surface once", () => {
    expect(surfacesFromEnv({ SAP_SURFACES: " WebGUI, fiori,,webgui " }).map((s) => s.name)).toEqual(["webgui", "fiori"]);
    expect(surfacesFromEnv({ SAP_SURFACES: " " }).map((s) => s.name)).toEqual(surfacesFromEnv({}).map((s) => s.name));
  });
  test("an unknown surface or method is an error", () => {
    expect(() => surfacesFromEnv({ SAP_SURFACES: "webgui,gui" })).toThrow('Unknown surface "gui"');
    expect(() => surfacesFromEnv({ SAP_SURFACES: "wda" })).toThrow("(sapgui, webgui, webdynpro, fiori)");
    expect(surfacesFromEnv({ SAP_SURFACES: "WebDynpro" }).map((s) => s.name)).toEqual(["webdynpro"]);
    expect(() => surfacesFromEnv({ SAP_SURFACES: "webgui", SAP_GUI_METHOD: "dial" })).toThrow("SAP_GUI_METHOD must be auto, scripting or diag");
    expect(surfacesFromEnv({ SAP_SURFACES: "webgui", SAP_GUI_METHOD: "DIAG" }).map((s) => s.name)).toEqual(["webgui"]);
  });
});

describe("SAP GUI for Windows: the agent works with the method that sees its session", () => {
  const port = String(40000 + Math.floor(Math.random() * 20000));
  const methods = (env: Record<string, string>) => {
    // The router in this process: a shared one would outlive the test.
    const all = surfacesFromEnv({ SAP_SURFACES: "sapgui", SAP_DIAG_PORT: port, SAP_DIAG_ROUTER: "process", ...env }, "win32");
    for (const s of all) void s.close?.();
    return all.map((s) => s.method ?? "scripting");
  };
  test("unset (auto): scripting and the DIAG reader both run", () => {
    expect(methods({})).toEqual(["scripting", "diag"]);
    expect(methods({ SAP_GUI_METHOD: " Auto " })).toEqual(["scripting", "diag"]);
  });
  test("SAP_GUI_METHOD pins one, for setups where nobody watches the agent", () => {
    expect(methods({ SAP_GUI_METHOD: "scripting" })).toEqual(["scripting"]);
    expect(methods({ SAP_GUI_METHOD: "diag" })).toEqual(["diag"]);
  });
  test("not on Windows: no SAP GUI surface unless named", () => {
    expect(surfacesFromEnv({}, "darwin").map((s) => s.name)).toEqual(["webgui", "webdynpro", "fiori"]);
  });
});

describe("the network reader on a machine several people log on to (G3)", () => {
  // What a client built on the MCP SDK gives a stdio server on Windows (getDefaultEnvironment), plus its config's env: no SESSIONNAME.
  const sdkEnv = {
    APPDATA: "C:\\Users\\u\\AppData\\Roaming",
    HOMEDRIVE: "C:",
    HOMEPATH: "\\Users\\u",
    LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local",
    PATH: "C:\\Windows\\system32",
    PROCESSOR_ARCHITECTURE: "AMD64",
    SYSTEMDRIVE: "C:",
    SYSTEMROOT: "C:\\Windows",
    TEMP: "C:\\Users\\u\\AppData\\Local\\Temp",
    USERNAME: "u",
    USERPROFILE: "C:\\Users\\u",
    PROGRAMFILES: "C:\\Program Files",
    SAP_WRITE: "off",
  };
  const port = String(40000 + Math.floor(Math.random() * 20000));
  const rdp: SessionProbe = () => "RDP-Tcp#3";
  const atConsole: SessionProbe = () => "Console";
  const untold: SessionProbe = () => undefined;
  // SSH, a remote shell or a service: session 0, whose router would serve only other sessions' SAP GUI.
  const services: SessionProbe = () => "Services";
  // A disconnected session: tasklist gives it no name.
  const disconnected: SessionProbe = () => "";
  /** The SAP GUI methods surfacesFromEnv builds on Windows for this session; a router in this process, closed after. */
  const methods = async (env: Record<string, string>, session: SessionProbe) => {
    const all = surfacesFromEnv({ SAP_SURFACES: "sapgui", SAP_DIAG_ROUTER: "process", ...env }, "win32", { session });
    await Promise.all(all.map((s) => s.close?.()));
    return all.map((s) => s.method ?? "scripting");
  };
  const scripting = { name: "sapgui", doctor: async () => [{ ok: true, check: "SAP GUI scripting", detail: "on" }], discover: async () => [] } as unknown as Surface;

  test("started without SESSIONNAME, as MCP clients do: Windows is asked, and a remote session gets no reader", async () => {
    let asked = 0;
    expect(await methods(sdkEnv, () => (asked++, "RDP-Tcp#3"))).toEqual(["scripting"]);
    expect(asked).toBe(1);
    expect(await methods(sdkEnv, () => "ICA-CGP#2")).toEqual(["scripting"]);
    expect(await methods(sdkEnv, atConsole)).toEqual(["scripting", "diag"]);
    // Neither Windows nor SESSIONNAME says which session: not started either, and said so.
    expect(await methods(sdkEnv, untold)).toEqual(["scripting"]);
    expect(diagNotStarted(sdkEnv, { platform: "win32", session: untold })).toContain("a session Windows did not name (tasklist did not answer)");
    expect(diagNotStarted(sdkEnv, { platform: "win32", session: rdp })).toContain("this is a Remote Desktop or Citrix session (RDP-Tcp#3)");
  });

  test("started over SSH, in a service or in a disconnected session: no reader on its own either, and said why", async () => {
    // Session 0 has no SAP GUI of its own: a router there would read the SAP GUI of the desktop sessions, maybe other users'.
    expect(await methods(sdkEnv, services)).toEqual(["scripting"]);
    expect(diagNotStarted(sdkEnv, { platform: "win32", session: services })).toContain("this is session 0 (Services: SSH, a remote shell or a service)");
    expect(await methods(sdkEnv, disconnected)).toEqual(["scripting"]);
    expect(diagNotStarted(sdkEnv, { platform: "win32", session: disconnected })).toContain("this is a disconnected session (tasklist gives it no name)");
    // A SESSIONNAME of Console left from before does not hide what Windows says now.
    expect(await methods({ SESSIONNAME: "Console" }, services)).toEqual(["scripting"]);
    expect(await methods({ SESSIONNAME: "Console" }, disconnected)).toEqual(["scripting"]);
    // SAP_DIAG_PORT or SAP_GUI_METHOD=diag still start it there.
    expect(await methods({ ...sdkEnv, SAP_DIAG_PORT: port }, services)).toEqual(["scripting", "diag"]);
    expect(await methods({ ...sdkEnv, SAP_GUI_METHOD: "diag" }, disconnected)).toEqual(["diag"]);
  });

  test("SESSIONNAME counts too: RDP-… or ICA-… is remote without asking, and Console does not hide what Windows says", async () => {
    let asked = 0;
    expect(await methods({ SESSIONNAME: "RDP-Tcp#3" }, () => (asked++, "Console"))).toEqual(["scripting"]);
    expect(asked).toBe(0);
    expect(await methods({ SESSIONNAME: "Console" }, rdp)).toEqual(["scripting"]);
    expect(await methods({ SESSIONNAME: "Console" }, untold)).toEqual(["scripting", "diag"]);
  });

  test("on a remote session, SAP_DIAG_PORT or SAP_GUI_METHOD=diag starts it, each on its own", async () => {
    expect(await methods({ ...sdkEnv, SAP_DIAG_PORT: port }, rdp)).toEqual(["scripting", "diag"]);
    // diag and no SAP_DIAG_PORT: started on purpose (the router in this process takes the default port, or notes it taken).
    expect(await methods({ ...sdkEnv, SAP_GUI_METHOD: "diag" }, rdp)).toEqual(["diag"]);
    expect(await methods({ SESSIONNAME: "RDP-Tcp#3", SAP_GUI_METHOD: "diag" }, rdp)).toEqual(["diag"]);
  });

  test("the default surfaces there: scripting, Web GUI, Web Dynpro and Fiori", async () => {
    const all = surfacesFromEnv({ SESSIONNAME: "RDP-Tcp#3" }, "win32");
    await Promise.all(all.map((s) => s.close?.()));
    expect(all.map((s) => (s.method ? `${s.name} (${s.method})` : s.name))).toEqual(["sapgui", "webgui", "webdynpro", "fiori"]);
  });

  test("doctor decides as the server does, for the same session", async () => {
    const notStarted = async (env: Record<string, string>, session: SessionProbe) => (await doctorReport([scripting], "0.0.0", "win32", { env, session })).text.includes("network reader (DIAG)\n  – not started");
    for (const session of [rdp, atConsole, untold, services, disconnected]) {
      const reads = (await methods(sdkEnv, session)).includes("diag");
      expect(await notStarted(sdkEnv, session)).toBe(!reads);
    }
    // doctor in a terminal, whose SESSIONNAME says Console, and the server its MCP client started without it: both ask Windows.
    expect(await methods(sdkEnv, rdp)).toEqual(["scripting"]);
    expect(await notStarted({ SESSIONNAME: "Console" }, rdp)).toBe(true);
  });

  test("tasklist's line for this process names its session", () => {
    expect(sessionFromTasklist('"node.exe","1234","RDP-Tcp#3","2","41,234 K"\r\n', 1234)).toBe("RDP-Tcp#3");
    expect(sessionFromTasklist('"bun.exe","1234","Console","1","41.234 K"', 1234)).toBe("Console");
    expect(sessionFromTasklist('"node.exe","999","RDP-Tcp#3","2","1 K"', 1234)).toBeUndefined();
    expect(sessionFromTasklist("INFO: No tasks are running which match the specified criteria.", 1234)).toBeUndefined();
    // A disconnected session has no name: "", which is not "no answer".
    expect(sessionFromTasklist('"node.exe","1234","","3","1 K"', 1234)).toBe("");
    expect(sessionFromTasklist('"sshd.exe","1234","Services","0","9 K"', 1234)).toBe("Services");
  });

  test.skipIf(process.platform !== "win32")("on Windows, tasklist names this process's session", () => {
    // A runner's service session or the console; never nothing, or every server here would leave the reader off.
    expect(windowsSession()).toBeTruthy();
  });
});
