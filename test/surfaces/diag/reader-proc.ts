/**
 * A reader in a process of its own, for router-process.test.ts: a DIAG
 * surface on the shared router (started by it when none runs), or with its
 * own router under SAP_DIAG_ROUTER=process, printing a line whenever what
 * it sees changes.
 */
import { sapguiDiagSurface } from "../../../src/surfaces/diag/index.js";

const s = sapguiDiagSurface(process.env, { transport: { request: async () => ({}) as never, close() {} }, client: "reader process", log: () => {} });
let last = "";
const tick = async () => {
  const titles = (await s.discover()).map((x) => x.title);
  const line = JSON.stringify({ state: s.link?.state, titles });
  if (line !== last) process.stdout.write(`${(last = line)}\n`);
  setTimeout(() => void tick(), 50);
};
void tick();
