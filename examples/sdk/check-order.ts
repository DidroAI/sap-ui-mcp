// A read-only SDK script: attach to a Web GUI session you have open,
// display an order in VA03 and check what SAP shows.
//
//   node examples/sdk/check-order.ts 4711
//
// Needs Node 22.18 or later, which runs TypeScript as it is. write: "off"
// refuses every action it rates as a possible write (it throws Refused
// instead of running): a safety net, not a guarantee. On production, use an
// SAP user with display authorisations only.
import { connect, expect } from "sap-ui-automation";

const order = process.argv[2] ?? "4711";

await using sap = await connect({ surface: "webgui", write: "off" });

await sap.okcode("/nVA03");
await sap.set("VBAK-VBELN", order);
await sap.key("Enter");

await expect(sap.status()).not.toBeError();
await expect(sap).toHaveTransaction("VA03");
console.log(await sap.look());
