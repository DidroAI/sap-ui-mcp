/**
 * "(set by SAP)" in a batch whose select names a section by its title (bench 2026-12-09, MD-05 r2 on c63c9c9): the
 * agent set the purchasing group with Enter, then sent [select "Purchasing", look {id}]; SAP had ticked "Automatic
 * Purchase Order Allowed", and the answer showed it unmarked, so the agent asked. The judge resolves the title to the
 * section's whole id; the select must still count as a move within the page (setbysap.ts withinPage), as the agent
 * wrote it, and the read step in between changes nothing. Synthetic views, fake surface.
 */
import { expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { SET_BY_SAP } from "../../src/core/diff.js";
import { policyFromEnv } from "../../src/core/guard.js";
import { createServer } from "../../src/server.js";
import { FakeSurface } from "../helpers/fakes.js";

const page = (section: "Purchasing" | "MRP Data", group: string, auto: boolean) =>
  [
    "FIORI  Material-manage  system XYZ/100  user U",
    "PAGE Plant 1 US (1710) - RM15 - Plant (#Material-manage&/C_Product(Product='RM15')/to)",
    `SECTIONS General Information | ${section === "Purchasing" ? "Purchasing (selected) | MRP Data" : "Purchasing | MRP Data (selected)"}  (select one by its title: {"do":"select","id":"General Information"})`,
    ...(section === "Purchasing"
      ? [
          'ObjectPageSection #PurchaseProcurement::Section "Purchasing" (selected)',
          `    Input #PurchasingGroup::Field-input "Purchasing Group": "Group ${group}" (f4)`,
          `    CheckBox #IsAutoPurOrdCreationAllowed::Field-cBoxBool "Automatic Purchase Order Allowed": ${auto ? "[x] checked" : "[ ] unchecked"}`,
        ]
      : []),
    'ObjectPageSection #MrpGenData::Section "MRP Data"' + (section === "MRP Data" ? " (selected)" : ""),
    ...Array.from({ length: 14 }, (_, i) => `    Input #Lot${i}::Field-input "Lot field ${i}": "${i}"`),
    'Button #footerObjectPageBackTo "Apply"',
  ].join("\n");

for (const withLook of [false, true])
  test(`MD-05: select "Purchasing" (resolved to the section's whole id)${withLook ? ", then a look by id," : ""} marks the box SAP ticked`, async () => {
    const fiori = new FakeSurface("fiori");
    const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [fiori], pollMs: 5 });
    const client = new Client({ name: "test", version: "0" }, { capabilities: {} });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = async (args: Record<string, unknown>) => {
      const r = (await client.callTool({ name: "sap_act", arguments: args })) as { isError?: boolean; content: { text?: string }[] };
      return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
    };
    fiori.add(
      { id: "chrome:1", system: "XYZ", transaction: "Material-manage" },
      {
        view: page("Purchasing", "003", false),
        // As the Fiori driver judges a handle: the control's whole id, the handle as the agent wrote it kept (named).
        assess: (x) => ({
          risk: "navigate",
          reason: x.do,
          ...(typeof x.id === "string" ? { resolved: x.do === "select" ? "app::ObjectPage--fe::anchBar-PurchaseProcurement::Section-anchor" : `app::ObjectPage--fe::${x.id}`, named: true } : {}),
        }),
        lookId: () => 'Input #PurchasingGroup::Field-input "Purchasing Group": "Group 002" (f4)',
        onAct: (x, s) => {
          if (x.do === "key") s.view = page("MRP Data", "002", true);
          if (x.do === "select") s.view = page("Purchasing", "002", true);
        },
      },
    );
    expect((await client.callTool({ name: "sap_look", arguments: {} })).isError).not.toBe(true);
    const set = await call({ actions: [{ do: "set", id: "PurchasingGroup::Field-input", value: "002" }, { do: "key", key: "Enter" }] });
    expect(set.text).not.toContain(SET_BY_SAP);
    const r = await call({ actions: [{ do: "select", id: "Purchasing" }, ...(withLook ? [{ do: "look", id: "PurchasingGroup::Field-input" }] : [])] });
    expect(r.error).toBe(false);
    expect(r.text).toContain(`"Automatic Purchase Order Allowed": [x] checked  ${SET_BY_SAP}`);
    // The field the agent set is its own.
    expect(r.text).not.toContain(`"Group 002" (f4)  ${SET_BY_SAP}`);
  });
