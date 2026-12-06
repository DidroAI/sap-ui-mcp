// Smoke test of the Docker image, with no SAP system: CI runs it after `docker build`.
//
//   node scripts/docker-smoke.mjs [image]          (default sap-ui-mcp:ci)
//
// 1. The container runs as a non-root user, and doctor runs in it.
// 2. MCP over stdio, as a client starts it (docker run -i --rm --init): initialize, tools/list, and
//    sap_sessions with no SAP open answers how to log on. Writes are on unless SAP_WRITE=off.
// 3. SAP_CHROME_INSPECT, published on the host's 127.0.0.1 only: the SAP window's DevTools answer
//    there, and another container on the same network cannot connect to the container's port.
// 4. SAP_WRITE=off (Linux, --network host): on a made-up Web GUI page served here, Save is refused
//    and never reaches the page.
// 5. --network host (Linux): SAP_CHROME_INSPECT=0.0.0.0:<port> is refused, and doctor and the agent
//    say why; SAP_CHROME_INSPECT=<port> relays on the machine's own 127.0.0.1.
// 6. The hardening the guide recommends (--cap-drop=ALL --security-opt=no-new-privileges): the
//    window starts and the server answers.
// Uses only Node and the docker command.
import { spawn, execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";

const image = process.argv[2] || "sap-ui-mcp:ci";
const docker = (...args) => execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
let failures = 0;
function check(what, ok, detail = "") {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${!ok && detail ? `\n     ${String(detail).slice(0, 1500).replace(/\n/g, "\n     ")}` : ""}`);
  if (!ok) failures++;
}

/** An MCP client over the container's stdio: one JSON-RPC message per line. */
function mcp(args) {
  const child = spawn("docker", ["run", "-i", "--rm", "--init", ...args, image], { stdio: ["pipe", "pipe", "pipe"] });
  let buf = "";
  let stderr = "";
  const waiting = new Map();
  child.stdout.on("data", (d) => {
    buf += d;
    for (let i; (i = buf.indexOf("\n")) >= 0; ) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      waiting.get(msg.id)?.(msg);
      waiting.delete(msg.id);
    }
  });
  child.stderr.on("data", (d) => (stderr += d));
  const exited = new Promise((resolve) => child.on("exit", (code) => resolve(code)));
  let next = 1;
  const request = (method, params = {}, timeoutMs = 90_000) => {
    const id = next++;
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    return Promise.race([
      new Promise((resolve) => waiting.set(id, resolve)),
      sleep(timeoutMs).then(() => ({ error: { message: `${method}: no answer in ${timeoutMs / 1000} s. stderr: ${stderr}` } })),
    ]);
  };
  const notify = (method, params = {}) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
  const call = async (name, args = {}) => {
    const r = await request("tools/call", { name, arguments: args });
    return { error: r.error?.message, isError: r.result?.isError === true, text: (r.result?.content ?? []).map((c) => c.text ?? "").join("\n") };
  };
  async function start() {
    const init = await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "docker-smoke", version: "1" } });
    notify("notifications/initialized");
    return init;
  }
  /** Closes stdin, as a client does; the server ends and --rm removes the container. */
  async function close() {
    child.stdin.end();
    const code = await Promise.race([exited, sleep(20_000).then(() => "timeout")]);
    if (code === "timeout") child.kill("SIGKILL");
    return code;
  }
  return { start, request, call, close, stderr: () => stderr };
}

// 1. User and doctor.
const uid = docker("run", "--rm", "--entrypoint", "id", image, "-u");
check(`runs as a non-root user (uid ${uid})`, uid !== "0");
let doctor = "";
let doctorOk = true;
try {
  doctor = docker("run", "--rm", "-e", "SAP_CHROME_INSPECT=0.0.0.0:9222", image, "doctor");
} catch (e) {
  doctorOk = false;
  doctor = `${e.stdout ?? ""}${e.stderr ?? ""}`;
}
check("doctor runs inside and finds Chromium", doctorOk && doctor.includes("found Chromium at /usr/local/bin/chromium") && doctor.includes("SAP window logon"), doctor);
let noInspect = "";
try {
  docker("run", "--rm", image, "doctor");
} catch (e) {
  noInspect = `${e.stdout ?? ""}`;
}
check("doctor without SAP_CHROME_INSPECT says how to log on", noInspect.includes("SAP_CHROME_INSPECT is not set"), noInspect);

// 2 and 3. MCP over stdio, with the logon port published on 127.0.0.1.
const name = `sap-ui-smoke-${process.pid}`;
const a = mcp(["--name", name, "-p", "127.0.0.1::9222", "-e", "SAP_CHROME_INSPECT=0.0.0.0:9222"]);
try {
  const init = await a.start();
  check("initialize", init.result?.serverInfo?.name === "sap-ui-automation", JSON.stringify(init));
  check("writes are on by default, as on the host", (init.result?.instructions ?? "").includes("writing is on"), init.result?.instructions);
  check("the instructions say where the user logs on (chrome://inspect)", (init.result?.instructions ?? "").includes("add localhost:9222"), init.result?.instructions);
  const list = await a.request("tools/list");
  const tools = new Map((list.result?.tools ?? []).map((t) => [t.name, t]));
  check("tools/list has sap_sessions, sap_look and sap_act", ["sap_sessions", "sap_look", "sap_act"].every((t) => tools.has(t)), [...tools.keys()].join(", "));
  check("sap_act is marked destructive (writes on)", tools.get("sap_act")?.annotations?.destructiveHint === true);
  const sessions = await a.call("sap_sessions");
  check("sap_sessions with no SAP says how to log on in the headless window", !sessions.error && sessions.text.includes("No SAP session found") && sessions.text.includes("chrome://inspect"), sessions.error ?? sessions.text);

  const published = docker("port", name, "9222/tcp");
  check(`the logon port is published on 127.0.0.1 only (${published.replace(/\n/g, ", ")})`, published.split("\n").every((l) => l.startsWith("127.0.0.1:")), published);
  const hostPort = published.split("\n")[0].split(":").pop();
  const version = await fetch(`http://127.0.0.1:${hostPort}/json/version`).then((r) => r.json(), (e) => ({ error: e.message }));
  check("the SAP window's DevTools answer there, headless", /HeadlessChrome/.test(version["User-Agent"] ?? ""), JSON.stringify(version));
  const ip = docker("inspect", "-f", "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}", name);
  const sibling = docker(
    "run", "--rm", "--entrypoint", "node", image, "-e",
    `fetch("http://${ip}:9222/json/version", { signal: AbortSignal.timeout(5000) }).then((r) => console.log("answered " + r.status), () => console.log("refused"))`,
  );
  check("another container on the same network cannot connect to the container's port", sibling === "refused", sibling);
} finally {
  const code = await a.close();
  check("the server ends when the client closes stdin", code === 0, `exit ${code}; stderr: ${a.stderr()}`);
}

// 4. SAP_WRITE=off on a made-up Web GUI page. --network host lets the container reach this page on 127.0.0.1.
if (process.platform === "linux") {
  let clicks = 0;
  const sid = (id, type) => `{ModalNo:0,SID:'${id}',Type:'${type}'}`;
  const page = `<!doctype html><html lang="en"><head><title>Display Order</title></head><body>
<div id="cuaheader" lsdata="{1:'Display\\x20Order'}">Display Order</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:${sid("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">
<div title="Save (Ctrl+S)" tabindex="0" onclick="fetch('/clicked')" lsdata="{0:'Save',19:'CTRL_S',28:${sid("wnd[0]/tbar[0]/btn[11]", "GuiButton")}}">Save</div>
<label id="L1" lsdata="{1:'F1',3:'Order',19:${sid("wnd[0]/usr/lblVBAK-VBELN", "GuiLabel")}}">Order</label>
<input id="F1" value="4711" readonly lsdata="{0:'x',20:${sid("wnd[0]/usr/txtVBAK-VBELN", "GuiTextField")}}">
<div id="sysInfoAreaMenuItemSAPITS_MBAR_SYSTEM" lsdata="{0:'abc',1:'System',13:'XYZ\\x20(100)'}"></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_CLIENT" lsdata="{0:'abc',1:'Client',13:'100'}"></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_TRANSACTION" lsdata="{0:'abc',1:'Transaction',13:'VA03'}"></div>
</body></html>`;
  const server = createServer((req, res) => {
    if (req.url === "/clicked") clicks++;
    res.writeHead(200, { "content-type": "text/html" }).end(req.url?.startsWith("/sap/bc/gui/sap/its/webgui") ? page : "");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}/sap/bc/gui/sap/its/webgui?sap-client=100`;
  const b = mcp(["--network", "host", "-e", "SAP_WRITE=off", "-e", `SAP_START_URL=${url}`]);
  try {
    const init = await b.start();
    check("SAP_WRITE=off reaches the server", (init.result?.instructions ?? "").includes("is refused"), init.result?.instructions);
    let sessions;
    for (let i = 0; i < 10; i++) {
      sessions = await b.call("sap_sessions");
      if (sessions.text.includes("webgui")) break;
      await sleep(1000);
    }
    check("the made-up Web GUI page is a session", sessions.text.includes("webgui") && sessions.text.includes("VA03"), sessions.text);
    const look = await b.call("sap_look");
    check("sap_look reads it", look.text.includes("btn[11]  button  Save") && look.text.includes("4711"), look.text);
    const save = await b.call("sap_act", { actions: [{ do: "press", id: "wnd[0]/tbar[0]/btn[11]" }] });
    await sleep(1000);
    check("Save is refused under SAP_WRITE=off, and never reaches the page", /refused/i.test(save.text) && clicks === 0, `${save.text}\nclicks: ${clicks}`);
  } finally {
    await b.close();
    server.close();
  }
}

/** A port nothing listens on now, on this machine's 127.0.0.1. */
async function freePort() {
  const s = createNetServer();
  await new Promise((resolve) => s.listen(0, "127.0.0.1", resolve));
  const port = s.address().port;
  await new Promise((resolve) => s.close(resolve));
  return port;
}

// 5. --network host shares the machine's network: a port on 0.0.0.0 there would be open on every interface.
if (process.platform === "linux") {
  const port = await freePort();
  let hostDoctor = "";
  try {
    hostDoctor = docker("run", "--rm", "--network", "host", "-e", `SAP_CHROME_INSPECT=0.0.0.0:${port}`, image, "doctor");
  } catch (e) {
    hostDoctor = `${e.stdout ?? ""}`;
  }
  check("--network host, 0.0.0.0: doctor says the container has no network of its own and what to set", hostDoctor.includes("no network of its own") && hostDoctor.includes(`Set SAP_CHROME_INSPECT=${port}`), hostDoctor);
  const c = mcp(["--network", "host", "-e", `SAP_CHROME_INSPECT=0.0.0.0:${port}`]);
  try {
    const init = await c.start();
    check("--network host, 0.0.0.0: the instructions say nobody can log on, and why", (init.result?.instructions ?? "").includes("nobody can log on in it: SAP_CHROME_INSPECT=0.0.0.0"), init.result?.instructions);
    const sessions = await c.call("sap_sessions");
    check("--network host, 0.0.0.0: sap_sessions says why, and nothing listens", sessions.text.includes("no network of its own") && !(await fetch(`http://127.0.0.1:${port}/json/version`).then(() => true, () => false)), sessions.text);
  } finally {
    await c.close();
  }
  const d = mcp(["--network", "host", "-e", `SAP_CHROME_INSPECT=${port}`]);
  try {
    await d.start();
    const sessions = await d.call("sap_sessions");
    const version = await fetch(`http://127.0.0.1:${port}/json/version`).then((r) => r.json(), (e) => ({ error: e.message }));
    check(`--network host, SAP_CHROME_INSPECT=${port}: the relay answers on the machine's 127.0.0.1`, sessions.text.includes("chrome://inspect") && /HeadlessChrome/.test(version["User-Agent"] ?? ""), `${sessions.text}\n${JSON.stringify(version)}`);
  } finally {
    await d.close();
  }
}

// 6. Hardened as the guide recommends.
const h = mcp(["--cap-drop=ALL", "--security-opt=no-new-privileges", "-e", "SAP_CHROME_INSPECT=0.0.0.0:9222"]);
try {
  await h.start();
  const sessions = await h.call("sap_sessions");
  check("--cap-drop=ALL --security-opt=no-new-privileges: the window starts and sap_sessions answers", sessions.text.includes("No SAP session found") && sessions.text.includes("chrome://inspect"), `${sessions.text}\n${h.stderr()}`);
} finally {
  const code = await h.close();
  check("the hardened server ends when the client closes stdin", code === 0, `exit ${code}`);
}

console.log(failures ? `\n${failures} check(s) failed.` : "\nAll checks passed.");
process.exit(failures ? 1 : 0);
