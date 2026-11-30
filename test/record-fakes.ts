/**
 * A small SAP in memory for the record and replay tests: the demo SAP
 * (src/demo, the one SAP_SURFACES=demo serves) with the views, ids and
 * guard these tests were written against. Synthetic: no SAP data.
 *
 *   ZA01  create: screen 100 (customer, quantity, a checkbox) -> Enter -> screen 200 -> key 11 saves:
 *         back on 100 with "S: Order <n> has been saved"
 *   ZA03  display: screen 100 (order) -> Enter -> screen 300 with the order's fields, two tabs and a table;
 *         an unknown order stays on 100 with "E: Order <n> does not exist"
 *
 * What differs from the demo: the views keep their full ids (no compact
 * view), there is no hint line on SAP Easy Access, a screenshot answers some
 * bytes, and the guard counts only Save (key 11) as a write, so that these
 * tests reach the replay's and the repair's own rules. The demo's guard,
 * which fails closed, has its tests in test/guard-demo.test.ts.
 */
import type { Action, Assessment, SurfaceName } from "../src/core/types.js";
import { DemoSap } from "../src/demo/index.js";
import { vkeyNumber } from "../src/sapgui/keys.js";

export type { Popup } from "../src/demo/index.js";

export class FakeSap extends DemoSap {
  constructor(name: SurfaceName = "webgui", system = "ABA") {
    super({ name, system, client: "800", id: "fake:1", where: "fake session", method: undefined, demo: false });
  }

  override assess(a: Action): Assessment {
    const key = a.do === "key" ? (vkeyNumber(a.key ?? a.value) ?? a.key) : undefined;
    return key === 11 ? { risk: "commit", reason: "key 11: Save" } : { risk: "navigate", reason: a.do };
  }

  override async screenshot(): Promise<Buffer> {
    return Buffer.from("png");
  }
}
