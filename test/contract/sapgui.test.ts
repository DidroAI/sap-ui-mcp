/**
 * Windows scripting: the shared contract, then what only this method has:
 * COM sessions that go stale under the driver, and popups SAP GUI holds the
 * host on.
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/guard/action.js";
import { decide, policyFromEnv } from "../../src/guard/guard.js";
import { Registry } from "../../src/session/registry.js";
import { ActionError } from "../../src/core/types.js";
import type { SessionsFacts, Transport } from "../../src/surfaces/sapgui/facts.js";
import { HostError, HostTimeout } from "../../src/surfaces/sapgui/host.js";
import { sapguiSurface } from "../../src/surfaces/sapgui/index.js";
import { contract } from "./contract.js";
import { openSapGui, SapGuiWorld, sapgui } from "./methods/sapgui.js";
import { ORDER_EN } from "./scenario.js";

contract(sapgui);

/** Two sessions of one logon, each its own world: the host answers for both, as SAP GUI's object tree does. */
function twoSessions() {
  const first = new SapGuiWorld(ORDER_EN, "popup");
  const second = new SapGuiWorld(ORDER_EN, "display");
  const ids = ["/app/con[0]/ses[0]", "/app/con[0]/ses[1]"];
  const worlds = [first, second];
  const live = [true, true];
  const transport: Transport = {
    async request<T>(op: string, params: Record<string, unknown> = {}): Promise<T> {
      if (op === "sessions") {
        const sessions = worlds.flatMap((w, i) => (live[i] ? [{ ...w.info(), id: ids[i] as string, sessionNumber: i + 1 }] : []));
        return { active: sessions[0]?.id ?? "", connections: [{ id: "/app/con[0]", description: "DEM synthetic", disabledByServer: false, sessions }] } satisfies SessionsFacts as T;
      }
      const i = ids.indexOf(String(params.session));
      const w = worlds[i];
      if (!w || !live[i]) throw new HostError(`NO_SESSION: session ${String(params.session)} is closed`);
      if (op === "info") return { ...w.info(), id: ids[i] as string, sessionNumber: i + 1 } as T;
      if (op === "screen") return structuredClone(w.screen()) as T;
      if (op === "describe") return { found: false } as T;
      if (op === "act") {
        w.act(params.action as Record<string, unknown>);
        return { done: true } as T;
      }
      throw new HostError(`UNKNOWN_OP: ${op}`);
    },
    close() {},
  };
  return { first, second, live, surface: sapguiSurface({}, { platform: "win32", transport }) };
}

describe("Windows scripting: a stale COM session", () => {
  test("an action on a session the user closed says so, and nothing reaches SAP GUI", async () => {
    const o = await openSapGui(ORDER_EN, "popup");
    expect(await o.driver.look({ compact: true })).toContain("Exit Document");
    o.world.closed = true;
    // On the popup in front: a control of the window behind it is refused before anything is sent (test/surfaces/sapgui/behind-popup.test.ts).
    const e = (await o.driver.act(normalizeAction({ do: "press", id: "wnd[1]/usr/btnSPOP-OPTION_CAN" })).catch((x: unknown) => x)) as Error;
    expect(e).toBeInstanceOf(ActionError);
    expect(e.message).toBe("This SAP GUI session is closed (by the user, or SAP ended it: a timeout, a dropped connection). Call sap_sessions to see what is open.");
    expect(o.world.sent).toEqual([]);
    await expect(o.driver.look({ compact: true })).rejects.toThrow("This SAP GUI session is closed");
  });

  test("a closed session is not replaced by the other open one: the call names what is open instead", async () => {
    const { first, second, live, surface } = twoSessions();
    const registry = new Registry([surface], policyFromEnv({}));
    await registry.discover();
    const target = "sapgui:/app/con[0]/ses[0]";
    expect((await registry.session(target)).info.title).toBe(ORDER_EN.popup.behind);
    live[0] = false;
    await expect(registry.session(target)).rejects.toThrow(`No open SAP session matches "${target}". Call sap_sessions to list them.`);
    // The cached driver of the closed session is dropped; the other session is read as it is, under its own id.
    expect((await registry.session("sapgui:/app/con[0]/ses[1]")).info.title).toBe(ORDER_EN.display.title);
    expect([...first.sent, ...second.sent]).toEqual([]);
  });

  test("after the user worked in SAP GUI itself, the driver reads the session as it is now, not the screen it read last", async () => {
    const { first, surface } = twoSessions();
    const [info] = await surface.discover();
    const d = await surface.open(info as NonNullable<typeof info>);
    expect(await d.look({ compact: true })).toContain(ORDER_EN.popup.title);
    // The user answered the popup in SAP GUI, by hand.
    first.place = "after";
    expect((await d.refresh()).title).toBe(ORDER_EN.popup.after);
    const view = await d.look({ compact: true });
    expect(view).not.toContain(ORDER_EN.popup.title);
    expect(view).toContain(ORDER_EN.popup.after);
  });
});

describe("Windows scripting: popup recovery", () => {
  test("an action SAP GUI holds the host on (a modal dialog) times out with what to do; the next look shows the popup", async () => {
    const world = new SapGuiWorld(ORDER_EN, "display");
    const base = world.transport();
    const transport: Transport = {
      async request<T>(op: string, params: Record<string, unknown> = {}, timeoutMs?: number): Promise<T> {
        if (op === "act") {
          // SAP GUI opened a popup and does not return from the call: the host gives up.
          world.place = "popup";
          throw new HostTimeout(`SAP GUI did not answer within ${Math.round((timeoutMs ?? 0) / 1000)} s (a long-running report or a modal dialog). Look at the screen or call sap_screenshot.`);
        }
        return base.request<T>(op, params, timeoutMs);
      },
      close() {},
    };
    const surface = sapguiSurface({}, { platform: "win32", transport });
    const [info] = await surface.discover();
    const d = await surface.open(info as NonNullable<typeof info>);
    await d.look({ compact: true });
    await expect(d.act(normalizeAction({ do: "key", key: 3 }))).rejects.toThrow("Look at the screen or call sap_screenshot.");
    const view = await d.look({ compact: true });
    expect(view).toContain(`WINDOW wnd[1]  "${ORDER_EN.popup.title}"`);
    for (const l of ORDER_EN.popup.lines) expect(view).toContain(l);
  });

  test("Enter on a question popup answers it: rated by what it asks, so a save question is a write", async () => {
    const o = await openSapGui(ORDER_EN, "popup");
    const enter = normalizeAction({ do: "key", key: 0 });
    const a = await o.driver.assess(enter);
    expect(a).toEqual({ risk: "commit", reason: `Enter on the popup "${ORDER_EN.popup.title} ${ORDER_EN.popup.lines.join(" ")}"`, popup: ORDER_EN.popup.title, editing: true });
    const v = decide(policyFromEnv({ SAP_WRITE: "off" }), enter, a);
    expect(v.run).toBe(false);
    // SAP takes no /n with the popup open: the refusal says to close it first.
    expect(JSON.stringify(v)).toContain("close the popup");
    expect(JSON.stringify(v)).not.toContain("/n");
  });

  test("F12 (Cancel) leaves the popup without an answer: not a write, and it runs with writes off", async () => {
    const o = await openSapGui(ORDER_EN, "popup");
    const cancel = normalizeAction({ do: "key", key: 12 });
    const a = await o.driver.assess(cancel);
    expect(a.risk).toBe("navigate");
    expect(decide(policyFromEnv({ SAP_WRITE: "off" }), cancel, a).run).toBe(true);
    expect(await o.driver.act(cancel)).toBe("key 12");
    expect(o.world.sent).toEqual([{ do: "key", key: 12 }]);
  });

  test("the popup's own Cancel button is the same: not a write", async () => {
    const o = await openSapGui(ORDER_EN, "popup");
    expect((await o.driver.assess(normalizeAction({ do: "press", id: "wnd[1]/usr/btnSPOP-OPTION_CAN" }))).risk).not.toBe("commit");
  });
});
