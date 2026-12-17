/**
 * Two cells of the coverage matrix (docs/reference/coverage.md) that had no test of what the driver sends on SAP GUI
 * scripting: choosing a radio button, and F4 on a field. A synthetic screen and a host that records what it is
 * asked; the host itself needs SAP GUI and is checked live.
 */
import { describe, expect, test } from "bun:test";
import { decide, policyFromEnv } from "../../src/core/guard.js";
import type { Screen, Transport } from "../../src/sapgui/facts.js";
import { sapguiSurface } from "../../src/sapgui/index.js";

const off = policyFromEnv({ SAP_WRITE: "off" });

/** An initial screen with a field that has a value help and two radio buttons, Gross chosen. */
const SCREEN: Screen = {
  transaction: "ZRADIO",
  program: "SAPMZRADIO",
  screen: "0100",
  language: "EN",
  activeWindow: "wnd[0]",
  windows: [
    {
      id: "wnd[0]",
      title: "Test Report: Initial Screen",
      controls: [
        { id: "wnd[0]/usr/ctxtZHDR-PLANT", type: "GuiCTextField", name: "ZHDR-PLANT", text: "", label: "Plant", changeable: true },
        { id: "wnd[0]/usr/radZHDR-GROSS", type: "GuiRadioButton", name: "ZHDR-GROSS", text: "Gross", selected: true, changeable: true },
        { id: "wnd[0]/usr/radZHDR-NET", type: "GuiRadioButton", name: "ZHDR-NET", text: "Net", selected: false, changeable: true },
      ],
    },
  ],
};

function host() {
  const asked: { op: string; params: Record<string, unknown> }[] = [];
  const transport: Transport = {
    async request<T>(op: string, params: Record<string, unknown> = {}): Promise<T> {
      asked.push({ op, params });
      if (op === "screen") return SCREEN as T;
      if (op === "describe") return { found: false } as T;
      return { done: true } as T;
    },
    close() {},
  };
  const surface = sapguiSurface({}, { platform: "win32", transport });
  const acts = () => asked.filter((x) => x.op === "act").map((x) => x.params.action);
  return { acts, open: () => surface.open({ id: "sapgui:/app/con[0]/ses[0]", surface: "sapgui", where: "test" }) };
}

describe("SAP GUI scripting: a radio button", () => {
  test("the view says which radio button is chosen", async () => {
    const d = await host().open();
    const view = await d.look({ compact: false });
    expect(view).toContain("wnd[0]/usr/radZHDR-GROSS  radio  [x] Gross");
    expect(view).toContain("wnd[0]/usr/radZHDR-NET  radio  [ ] Net");
  });

  test("select on a radio button goes to the host for its full id; check with true too", async () => {
    const { acts, open } = host();
    const d = await open();
    await d.act({ do: "select", id: "radZHDR-NET" });
    expect(acts().at(-1)).toEqual({ do: "select", id: "wnd[0]/usr/radZHDR-NET" });
    await d.act({ do: "check", id: "radZHDR-NET", value: true });
    expect(acts().at(-1)).toMatchObject({ do: "check", id: "wnd[0]/usr/radZHDR-NET" });
  });

  test("the guard: choosing a radio button runs with writes off; Save on the same screen does not", async () => {
    const d = await host().open();
    const pick = { do: "select", id: "radZHDR-NET" } as const;
    expect(decide(off, pick, await d.assess(pick)).run).toBe(true);
    const save = { do: "key", key: 11 } as const;
    expect(decide(off, save, await d.assess(save)).run).toBe(false);
  });
});

describe("SAP GUI scripting: F4 on a field", () => {
  test("f4 goes to the host for the field's full id, and is judged a read", async () => {
    const { acts, open } = host();
    const d = await open();
    const f4 = { do: "f4", id: "ZHDR-PLANT" } as const;
    const a = await d.assess(f4);
    expect(a.risk).toBe("read");
    expect(decide(off, f4, a).run).toBe(true);
    await d.act(f4);
    expect(acts().at(-1)).toEqual({ do: "f4", id: "wnd[0]/usr/ctxtZHDR-PLANT" });
  });
});
