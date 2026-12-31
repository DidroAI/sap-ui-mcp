// A stand-in for ps/host.ps1 in recording-host.test.ts and timing.test.ts: same line protocol, two sessions, and SAP
// GUI's recorder.
// As in SAP GUI, a recording belongs to the process that started it: killed, its successor knows none (its file stays
// on disk until a record-stop of that name, which says lost and deletes it, as Rec-Sweep would).
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const dir = process.env.REC_HOST_DIR ?? ".";
/** The recordings this process started: file name -> session. */
const recs = new Map();
/** Every "act" this process was sent, refused or not. */
const acts = [];
let n = 0;

const SESSIONS = ["/app/con[0]/ses[0]", "/app/con[0]/ses[1]"];
const screen = (id) => ({
  transaction: "SESSION_MANAGER", program: "SAPLSMTR_NAVIGATION", screen: "100", system: "ABA", client: "800", language: "EN", activeWindow: "wnd[0]",
  windows: [{ id: "wnd[0]", title: `SAP Easy Access ${id.slice(-6)}`, controls: [{ id: "wnd[0]/tbar[0]/okcd", type: "GuiOkCodeField", name: "okcd", text: "", changeable: true }] }],
});
const say = (id, result) => console.log(JSON.stringify({ id, ok: true, result }));
const fail = (id, error) => console.log(JSON.stringify({ id, ok: false, error }));

for await (const line of createInterface({ input: process.stdin })) {
  const req = JSON.parse(line);
  const sid = String(req.session ?? "");
  switch (req.op) {
    case "ping":
      say(req.id, { pid: process.pid });
      break;
    case "acts":
      say(req.id, { pid: process.pid, acts });
      break;
    case "sessions":
      say(req.id, { active: SESSIONS[0], connections: [{ id: "/app/con[0]", description: "DEM", disabledByServer: false, sessions: SESSIONS.map((id, i) => ({ id, busy: false, system: "ABA", client: "800", transaction: "SESSION_MANAGER", sessionNumber: i + 1 })) }] });
      break;
    case "info":
      say(req.id, { id: sid, busy: false, system: "ABA", client: "800", transaction: "SESSION_MANAGER", sessionNumber: SESSIONS.indexOf(sid) + 1, windows: [{ id: "wnd[0]", title: "t" }] });
      break;
    case "screen":
      say(req.id, screen(sid));
      break;
    case "describe":
      say(req.id, { found: false });
      break;
    case "act":
      acts.push({ session: sid, action: req.action });
      // F8 in ses[1]: a report that runs longer than its time limit.
      if (req.action?.do === "key" && req.action.key === 8) break;
      if ([...recs.values()].includes(sid)) fail(req.id, "RECORDING: Not sent: SAP GUI is recording a person in this session");
      else say(req.id, { done: true });
      break;
    case "record-start": {
      const file = `SAPUI${process.pid}X${(++n).toString(16).toUpperCase().padStart(8, "0")}.VBS`;
      writeFileSync(join(dir, file), "If Not IsObject(application) Then\r\nEnd If\r\n");
      recs.set(file, sid);
      say(req.id, { file });
      break;
    }
    case "record-stop": {
      const file = String(req.file);
      const path = join(dir, file);
      const mine = recs.delete(file);
      const vbs = mine && existsSync(path) ? readFileSync(path).toString("base64") : undefined;
      rmSync(path, { force: true });
      say(req.id, vbs !== undefined ? { lost: false, vbs } : { lost: true });
      break;
    }
    default:
      fail(req.id, `UNKNOWN_OP: ${req.op}`);
  }
}
