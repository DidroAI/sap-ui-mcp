/**
 * The SAP GUI surface over a host that always shows one made-up screen: what a test of the driver needs when the
 * screen does not change. No SAP GUI and no SAP data.
 */
import type { Control, Screen, Transport } from "../../src/surfaces/sapgui/facts.js";
import { HostError } from "../../src/surfaces/sapgui/host.js";
import { sapguiSurface } from "../../src/surfaces/sapgui/index.js";

/** A driver over a host that always shows `screen`, and the actions it was sent. */
export async function on(screen: Screen) {
  const acts: unknown[] = [];
  const host: Transport = {
    async request<T>(op: string, params: Record<string, unknown> = {}): Promise<T> {
      if (op === "screen") return structuredClone(screen) as T;
      if (op === "describe") return { found: false } as T;
      if (op === "act") {
        acts.push(params.action);
        return { done: true } as T;
      }
      throw new HostError(`UNKNOWN_OP: ${op}`);
    },
    close() {},
  };
  const d = await sapguiSurface({}, { platform: "win32", transport: host }).open({ id: "sapgui:/app/con[0]/ses[0]", surface: "sapgui", where: "test" });
  return { d, acts };
}

/** A screen of one window, titled "Synthetic", with these controls under its main window. */
export const one = (controls: Control[], program = "ZSEL", dynpro = "1000"): Screen => ({
  transaction: "ZT01",
  program,
  screen: dynpro,
  language: "EN",
  activeWindow: "wnd[0]",
  windows: [{ id: "wnd[0]", title: "Synthetic", controls: [{ id: "wnd[0]", type: "GuiMainWindow", name: "wnd[0]", text: "Synthetic" }, ...controls] }],
});
