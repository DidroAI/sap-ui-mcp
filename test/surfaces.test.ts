import { describe, expect, test } from "bun:test";
import { diagNotStarted, surfacesFromEnv } from "../src/surfaces.js";

describe("SAP_SURFACES and SAP_GUI_METHOD (review, 2026-11-24)", () => {
  test("any case, spaces and empty entries are ignored, each surface once", () => {
    expect(surfacesFromEnv({ SAP_SURFACES: " WebGUI, fiori,,webgui " }).map((s) => s.name)).toEqual(["webgui", "fiori"]);
    expect(surfacesFromEnv({ SAP_SURFACES: " " }).map((s) => s.name)).toEqual(surfacesFromEnv({}).map((s) => s.name));
  });
  test("an unknown surface or method is an error", () => {
    expect(() => surfacesFromEnv({ SAP_SURFACES: "webgui,gui" })).toThrow('Unknown surface "gui"');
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
  test("auto on a Remote Desktop or Citrix session: no network reader, unless SAP_DIAG_PORT is set or diag is asked for (G3)", () => {
    const names = (env: Record<string, string>) => {
      const all = surfacesFromEnv(env, "win32");
      for (const s of all) void s.close?.();
      return all.map((s) => (s.method ? `${s.name} (${s.method})` : s.name));
    };
    expect(names({ SESSIONNAME: "RDP-Tcp#3" })).toEqual(["sapgui", "webgui", "fiori"]);
    expect(names({ SAP_SURFACES: "sapgui", SESSIONNAME: "ica-tcp#0" })).toEqual(["sapgui"]);
    expect(diagNotStarted({ SESSIONNAME: "RDP-Tcp#3" })).toContain("set SAP_DIAG_PORT to a port of your own");
    // A port of the user's own (methods() sets one), diag asked for, or a session at the console: the reader runs.
    expect(methods({ SESSIONNAME: "RDP-Tcp#3" })).toEqual(["scripting", "diag"]);
    expect(methods({ SESSIONNAME: "RDP-Tcp#3", SAP_GUI_METHOD: "diag" })).toEqual(["diag"]);
    expect(diagNotStarted({ SESSIONNAME: "RDP-Tcp#3", SAP_GUI_METHOD: "diag" })).toBeUndefined();
    expect(diagNotStarted({ SESSIONNAME: "Console" })).toBeUndefined();
    expect(diagNotStarted({})).toBeUndefined();
  });
  test("not on Windows: no SAP GUI surface unless named", () => {
    expect(surfacesFromEnv({}, "darwin").map((s) => s.name)).toEqual(["webgui", "fiori"]);
  });
});
