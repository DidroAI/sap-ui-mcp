/**
 * A person's recording in SAP GUI has a PowerShell host of its own (surfaces/sapgui/driver.ts watchPerson): SAP GUI ends a
 * recording when the client that started it goes away, and the shared host is killed by any request that runs out
 * of time and by the debugger watch. Here a small host process (rec-host.mjs) plays both, through the real PsHost.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { appendFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Recorder } from "../../../src/record/recorder.js";
import type { Transport } from "../../../src/surfaces/sapgui/facts.js";
import { PsHost } from "../../../src/surfaces/sapgui/host.js";
import { sapguiSurface } from "../../../src/surfaces/sapgui/index.js";
import { tempDirs } from "../../helpers/tmp.js";

const tmp = tempDirs();
const launch = { command: process.execPath, args: [fileURLToPath(new URL("./rec-host.mjs", import.meta.url))] };
/** Starting a bun child takes up to 3 s when every core is busy, and these tests start three. */
const START = 30_000;
const SCRIPT = /^SAPUI(\d+)X[0-9A-F]{8}\.VBS$/;

const made: PsHost[] = [];
afterEach(async () => {
  await Promise.all(made.splice(0).map((h) => h.close(0)));
});
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const gone = async (pid: number) => {
  for (let i = 0; i < 100 && alive(pid); i++) await new Promise((r) => setTimeout(r, 20));
  return !alive(pid);
};

/** The watch of a breakpoint: never asked within these tests' time limits. */
const idle: Transport = {
  request: () => Promise.reject(new Error("the watch was asked")),
  close() {},
};

async function setup() {
  const dir = await tmp("sapgui-rec-host-");
  const env = { ...process.env, REC_HOST_DIR: dir };
  const host = () => {
    const h = new PsHost(env, launch, { boxes: async () => undefined });
    made.push(h);
    return h;
  };
  const main = host();
  const recs: PsHost[] = [];
  const surface = sapguiSurface(
    { SAP_WRITE: "off" },
    {
      platform: "win32",
      transport: main,
      watchTransport: idle,
      watchMs: { first: 60_000, every: 60_000 },
      recordTransport: () => {
        const h = host();
        recs.push(h);
        return h;
      },
    },
  );
  const info = (n: number) => ({ id: `sapgui:/app/con[0]/ses[${n}]`, surface: "sapgui" as const, where: "test", system: "ABA", client: "800", transaction: "SESSION_MANAGER" });
  const recorder = new Recorder({ dir: await tmp("sapgui-rec-tests-"), auto: false, by: "test", pollMs: 5 });
  const script = () => readdirSync(dir).find((f) => SCRIPT.test(f)) ?? "";
  return { dir, main, recs, surface, info, recorder, script, d0: await surface.open(info(0)), d1: await surface.open(info(1)) };
}

describe("a person's recording has a SAP GUI host of its own", () => {
  test("a step in another session that runs out of time kills the shared host, not the recording's: stop has the steps", async () => {
    const { dir, main, recs, info, recorder, script, d0, d1 } = await setup();
    await recorder.watch(d0, info(0), "kept", { busy: () => false });
    const file = script();
    const recPid = Number(SCRIPT.exec(file)?.[1]);
    const { pid: mainPid } = await main.request<{ pid: number }>("ping");
    expect(recs).toHaveLength(1);
    expect(recPid).not.toBe(mainPid);
    // The person works in ses[0]; the agent's report in ses[1] runs past its time limit.
    appendFileSync(join(dir, file), 'session.findById("wnd[0]/tbar[0]/okcd").text = "/nza03"\r\nsession.findById("wnd[0]").sendVKey 0\r\nsession.findById("wnd[0]").sendVKey 0\r\n');
    // Not left to the test's time limit: what the shared host answered is said when the timeout does not come.
    const acted = d1.act({ do: "key", key: 8, timeout: 0.3 }).then(
      () => "answered",
      (e: Error) => e.message,
    );
    const late = new Promise<string>((r) => setTimeout(() => r(`no answer after 10 s; the shared host answered: ${main.ops().map((o) => `${o.op} ${o.session ?? ""} ${o.ms} ms`).join(", ")}`), 10_000).unref?.());
    expect(await Promise.race([acted, late])).toContain("did not answer");
    expect(await gone(mainPid)).toBe(true);
    expect(alive(recPid)).toBe(true);
    const { test: t } = await recorder.stop();
    expect(t.steps.map((s) => s.action)).toEqual([
      { do: "okcode", value: "/nza03" },
      { do: "key", key: 0 },
    ]);
    // Its host is closed with the recording, and the script is gone.
    expect(await gone(recPid)).toBe(true);
    expect(readdirSync(dir)).toEqual([]);
  }, START);

  test("no step of the agent reaches a host while its session is recorded; other sessions act; after stop it acts again", async () => {
    const { main, info, recorder, d0, d1 } = await setup();
    await recorder.watch(d0, info(0), "refused", { busy: () => false });
    await expect(d0.act({ do: "key", key: 0 })).rejects.toThrow('Not sent: SAP GUI is recording a person in this session, and would record this step as theirs. Stop the recording first (sap_record {"op":"stop"}');
    expect(await d1.act({ do: "key", key: 0 })).toBe("key 0");
    const sent = (await main.request<{ acts: { session: string }[] }>("acts")).acts.map((a) => a.session);
    expect(sent).toEqual(["/app/con[0]/ses[1]"]);
    await recorder.stop();
    expect(await d0.act({ do: "key", key: 0 })).toBe("key 0");
  }, START);

  test("a recording still on when the server ends: its host is closed with the surface", async () => {
    const { surface, info, recorder, script, d0 } = await setup();
    await recorder.watch(d0, info(0), "left on", { busy: () => false });
    const recPid = Number(SCRIPT.exec(script())?.[1]);
    expect(alive(recPid)).toBe(true);
    await surface.close?.();
    expect(await gone(recPid)).toBe(true);
  }, START);
});
