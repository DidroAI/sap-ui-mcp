/**
 * The Web Dynpro residue of SAP-139 (SAP-160), from the field tests of 2026-12-15 and 2026-12-16:
 * - {"do":"open","app":"/S_EPM_FPM_PO"}: a name with one slash and no namespace, taken as an address and refused;
 * - Web GUI's E status for a code that is no transaction, in the live wording ("E: Transaction XX does not exist",
 *   Web GUI on ECC and S/4, bench transcripts 2026-12-04..12-14).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { normalizeAction, oneSlashName, transactionOf, writtenWdaNameOf } from "../../src/core/action.js";
import { decide, policyFromEnv, tcodeOf } from "../../src/core/guard.js";
import type { Action, Assessment, SurfaceName } from "../../src/core/types.js";
import { createServer } from "../../src/server.js";
import { type FakeSession, FakeSurface } from "../helpers/fakes.js";

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

const navigate = (a: Action): Assessment => ({ risk: "navigate", reason: a.do });

async function setup(surfaceName: SurfaceName, transaction: string, session: Partial<FakeSession> = {}, env: Record<string, string> = {}) {
  const surface = new FakeSurface(surfaceName);
  surface.add({ id: "s1", system: "S4H", client: "300", transaction }, { assess: navigate, ...session });
  const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off", ...env }), surfaces: [surface], pollMs: 5 });
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  closers.push(() => client.close());
  const call = async (args: Record<string, unknown>) => {
    const r = (await client.callTool({ name: "sap_act", arguments: args })) as { isError?: boolean; content: { text?: string }[] };
    return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
  };
  const assessed = () => surface.log.filter((l) => l.op === "assess").map((l) => l.action);
  return { surface, call, assessed };
}

describe('an application\'s name with one slash: "/S_EPM_FPM_PO" (SAP-160)', () => {
  test("is the name, for open and for the lists", () => {
    expect(oneSlashName(" /S_EPM_FPM_PO ")).toBe("S_EPM_FPM_PO");
    expect(normalizeAction({ do: "open", app: "/S_EPM_FPM_PO" })).toMatchObject({ do: "open", app: "S_EPM_FPM_PO" });
    expect(writtenWdaNameOf(oneSlashName("/S_EPM_FPM_PO"))).toBe("S_EPM_FPM_PO");
    expect(tcodeOf(normalizeAction({ do: "open", app: "/S_EPM_FPM_PO" }))).toBe("S_EPM_FPM_PO");
    // A report transaction written so is its transaction code.
    expect(transactionOf(oneSlashName("/S_ALR_87012326"))).toBe("S_ALR_87012326");
  });
  test("anything else as written: commands, namespaces, addresses, intents, words without _", () => {
    for (const app of ["/nVA03", "/NS_EPM_FPM_PO", "/oS_ALR_87012326", "/i", "/n", "/SCMTMS/FRE_ORDER", "/sap/bc/webdynpro/sap/s_epm_fpm_po", "#Shell-startWDA?sap-ui2-wd-app-id=S_EPM_FPM_PO", "/MMBE", "/S EPM", "S_EPM_FPM_PO"])
      expect([app, oneSlashName(app)]).toEqual([app, app.trim()]);
  });
  test("the lists judge the name both ways: blocked when listed, allowed when allowed", () => {
    const open = normalizeAction({ do: "open", app: "/S_EPM_FPM_PO" });
    const ok: Assessment = { risk: "navigate", reason: "open" };
    expect(decide(policyFromEnv({ SAP_WRITE: "off", SAP_BLOCK_TCODES: "S_EPM_FPM_PO" }), open, ok, false, "fiori").run).toBe(false);
    expect(decide(policyFromEnv({ SAP_WRITE: "off", SAP_ALLOW_TCODES: "VA03" }), open, ok, false, "fiori").run).toBe(false);
    expect(decide(policyFromEnv({ SAP_WRITE: "off", SAP_ALLOW_TCODES: "S_EPM_FPM_PO" }), open, ok, false, "fiori").run).toBe(true);
  });
  test("a Fiori tab: the open is judged and run with the name, never the slash", async () => {
    for (const args of [{ do: "open", app: "/S_EPM_FPM_PO" }, { actions: [{ do: "open", app: "/S_EPM_FPM_PO" }] }]) {
      const { surface, assessed } = await setup("fiori", "Shell-home").then(async (s) => ({ ...s, r: await s.call(args) }));
      expect(surface.acts()).toEqual([{ do: "open", app: "S_EPM_FPM_PO" }] as Action[]);
      expect(assessed()).toEqual(surface.acts());
    }
  });
  test("a blocked name is refused with the slash too, and nothing runs", async () => {
    const { surface, call } = await setup("fiori", "Shell-home", {}, { SAP_BLOCK_TCODES: "S_EPM_FPM_PO" });
    const r = await call({ do: "open", app: "/S_EPM_FPM_PO" });
    expect(r.error).toBe(true);
    expect(r.text).toContain("S_EPM_FPM_PO");
    expect(surface.acts()).toEqual([]);
  });
  test("Web GUI: the okcode of the name, then the application when SAP says (live wording) it is no transaction", async () => {
    const { surface, call } = await setup("webgui", "SMEN", { onAct: (a, s) => void (a.do === "okcode" && (s.view = "SCREEN SMEN\nsbar  status  E: Transaction S_EPM_FPM_PO does not exist")) });
    const r = await call({ app: "/S_EPM_FPM_PO" });
    expect(r.error).toBe(false);
    expect(r.text).toStartWith('okcode /nS_EPM_FPM_PO: SAP answered "Transaction S_EPM_FPM_PO does not exist"; S_EPM_FPM_PO is opened as a Web Dynpro application.');
    expect(surface.acts()).toEqual([{ do: "okcode", value: "/nS_EPM_FPM_PO" }, { do: "open", app: "/sap/bc/webdynpro/sap/s_epm_fpm_po" }] as Action[]);
  });
});
