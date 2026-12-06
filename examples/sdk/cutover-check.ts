// A read-only cutover check on a Web Dynpro app: after a migration, compare
// the freight orders SAP TM shows with the extract of the old system.
//
//   node examples/sdk/cutover-check.ts expected.csv
//
// expected.csv, one order per line, separated by ";":
//
//   order;Document Type;Transportation Mode;Purchasing Organization;items
//   4711;ZRO1;01;PO_TEST;2
//
// The first line names the fields: the labels the app shows (sap.look()
// prints them), and "items", the product items of the item tree. For each
// order the script opens the display app at its first screen, displays the
// order, reads the fields and the items, and reports what differs. It exits
// with 1 when something differs.
//
// Needs Node 22.18 or later and a Chrome tab logged on to the system (any
// page of it). write: "off" refuses every action that may write; the script
// only displays. On production, use a user with display authorisations only.
import { readFileSync } from "node:fs";
import { connect, expect } from "sap-ui-automation";

const APP = "/SCMTMS/FRE_ORDER"; // Display Road Freight Order
const ORDER_FIELD = "Freight Order"; // the field of the app's first screen

const [head = "", ...lines] = readFileSync(process.argv[2] ?? "expected.csv", "utf8").split(/\r?\n/).filter(Boolean);
const columns = head.split(";").slice(1);

await using sap = await connect({ surface: "webdynpro", write: "off", timeout: 15_000 });

/** The id of the first field with this label on the screen. */
async function field(label: string): Promise<string> {
  const screen = await sap.screen();
  const c = screen.controls.find((x) => (x.type === "field" || x.type === "dropdown") && x.label === label);
  if (!c) throw new Error(`no field "${label}" on "${screen.title}"`);
  return c.id;
}

/** Shows a tab of the object page by its name. */
async function tab(name: string): Promise<void> {
  const tabs = (await sap.screen()).controls.find((x) => x.type === "tabs");
  if (tabs && tabs.value !== name) await sap.select(tabs.id, { value: name });
}

let differences = 0;
for (const line of lines) {
  const [order = "", ...want] = line.split(";");
  await sap.step(`order ${order}`, async () => {
    await sap.open(APP);
    await sap.set(await field(ORDER_FIELD), order);
    await sap.button("Continue").press();
    await expect(sap.status()).not.toBeError();
    await expect(sap).toHaveTitle(new RegExp(order));

    const got: string[] = [];
    for (const name of columns) {
      if (name === "items") {
        await tab("Items");
        const tree = (await sap.screen()).controls.find((x) => x.type === "tree");
        const g = tree ? await sap.grid(tree.id).state() : undefined;
        const product = g?.titles.indexOf("Product") ?? -1;
        got.push(String(g?.rows.filter((r) => product >= 0 && r.cells[product]).length ?? 0));
      } else {
        await tab("General Data");
        got.push(await sap.field(await field(name)).value());
      }
    }
    columns.forEach((name, i) => {
      if ((want[i] ?? "") === got[i]) return;
      differences++;
      console.log(`${order}  ${name}: expected "${want[i] ?? ""}", SAP shows "${got[i]}"`);
    });
  });
}

console.log(differences ? `${differences} difference(s) in ${lines.length} order(s).` : `All ${lines.length} order(s) as expected.`);
process.exitCode = differences ? 1 : 0;
