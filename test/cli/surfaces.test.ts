import { describe, expect, test } from "bun:test";
import { doctorReport } from "../../src/cli/doctor.js";
import type { Surface } from "../../src/core/types.js";
import { routesOf } from "../../src/cli/route.js";
import { sessionFromTasklist, sharedSession, windowsSession } from "../../src/surfaces/diag/remote-session.js";
import { diagNotStarted, surfacesFromEnv } from "../../src/surfaces/index.js";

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

describe("SAP GUI for Windows: SAP GUI scripting unless the network reader is asked for (SAP-168)", () => {
  const port = String(40000 + Math.floor(Math.random() * 20000));
  const methods = async (env: Record<string, string>) => {
    // The router in this process: a shared one would outlive the test.
    const all = surfacesFromEnv({ SAP_SURFACES: "sapgui", SAP_DIAG_ROUTER: "process", ...env }, "win32");
    await Promise.all(all.map((s) => s.close?.()));
    return all.map((s) => s.method ?? "scripting");
  };
  test("unset or auto: SAP GUI scripting alone, also with SAP_DIAG_PORT set", async () => {
    expect(await methods({})).toEqual(["scripting"]);
    expect(await methods({ SAP_GUI_METHOD: " Auto " })).toEqual(["scripting"]);
    expect(await methods({ SAP_DIAG_PORT: port })).toEqual(["scripting"]);
    expect(await methods({ SESSIONNAME: "Console", SAP_DIAG_PORT: port })).toEqual(["scripting"]);
  });
  test("scripting: scripting; diag: the network reader alone", async () => {
    expect(await methods({ SAP_GUI_METHOD: "scripting" })).toEqual(["scripting"]);
    expect(await methods({ SAP_GUI_METHOD: "diag", SAP_DIAG_PORT: port })).toEqual(["diag"]);
    expect(await methods({ SAP_GUI_METHOD: " DIAG ", SAP_DIAG_PORT: port })).toEqual(["diag"]);
  });
  test("diag on a session other users share still starts it: asked for on purpose", async () => {
    expect(await methods({ SESSIONNAME: "RDP-Tcp#3", SAP_GUI_METHOD: "diag", SAP_DIAG_PORT: port })).toEqual(["diag"]);
  });
  test("not on Windows: no SAP GUI surface unless named", () => {
    expect(surfacesFromEnv({}, "darwin").map((s) => s.name)).toEqual(["webgui", "webdynpro", "fiori"]);
  });
  test("the default surfaces on Windows: scripting, Web GUI, Web Dynpro and Fiori; setup and doctor see the scripting route", async () => {
    const all = surfacesFromEnv({}, "win32");
    await Promise.all(all.map((s) => s.close?.()));
    expect(all.map((s) => (s.method ? `${s.name} (${s.method})` : s.name))).toEqual(["sapgui", "webgui", "webdynpro", "fiori"]);
    expect(routesOf(all, {})).toContain("scripting");
  });
});

describe("doctor on the SAP GUI method (SAP-168)", () => {
  const scripting = { name: "sapgui", doctor: async () => [{ ok: true, check: "SAP GUI scripting", detail: "on" }], discover: async () => [] } as unknown as Surface;
  const diag = { name: "sapgui", method: "diag", doctor: async () => [{ ok: true, check: "DIAG router", detail: "listening" }], discover: async () => [] } as unknown as Surface;
  test("unset: scripting is checked, and the network reader is said to be opt-in", async () => {
    const r = await doctorReport([scripting], "0.0.0", "win32", { env: {} });
    expect(r.text).toContain("SAP GUI for Windows: network reader (DIAG)\n  – not started: it is opt-in and experimental: set SAP_GUI_METHOD=diag to use it instead of SAP GUI scripting.");
    expect(r.text).not.toContain("one is enough");
  });
  test("diag: only the network reader's checks, and no opt-in line", async () => {
    const r = await doctorReport([diag], "0.0.0", "win32", { env: { SAP_GUI_METHOD: "diag" } });
    expect(r.text).toContain("SAP GUI for Windows: network reader (DIAG)\n  ✓ DIAG router: listening");
    expect(r.text).not.toContain("not started");
  });
  test("diagNotStarted: a reason unless SAP_GUI_METHOD=diag, whatever the session or port", () => {
    expect(diagNotStarted({})).toContain("SAP_GUI_METHOD=diag");
    expect(diagNotStarted({ SAP_GUI_METHOD: "scripting" })).toContain("opt-in");
    expect(diagNotStarted({ SAP_DIAG_PORT: "3299", SESSIONNAME: "Console" })).toContain("opt-in");
    expect(diagNotStarted({ SAP_GUI_METHOD: "diag", SESSIONNAME: "RDP-Tcp#3" })).toBeUndefined();
  });
});

describe("this Windows session", () => {
  test("a session other users share is told, for diag-router start's warning (G3)", () => {
    const win = (session: string | undefined, env: Record<string, string> = {}) => sharedSession(env, { platform: "win32", session: () => session });
    expect(win("RDP-Tcp#3")).toBe("a Remote Desktop or Citrix session (RDP-Tcp#3)");
    expect(win("Console", { SESSIONNAME: "ICA-CGP#2" })).toBe("a Remote Desktop or Citrix session (ICA-CGP#2)");
    expect(win("Services")).toContain("session 0 (Services: SSH, a remote shell or a service)");
    expect(win("")).toContain("a disconnected session (tasklist gives it no name)");
    expect(win(undefined)).toContain("a session Windows did not name (tasklist did not answer)");
    expect(win(undefined, { SESSIONNAME: "Console" })).toBeUndefined();
    expect(win("Console")).toBeUndefined();
    expect(sharedSession({}, { platform: "linux" })).toBeUndefined();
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
