import { afterEach, describe, expect, test } from "bun:test";
import type { ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { HostError, HostTimeout, MAX_TIMEOUT_MS, parsePolicy, PsHost, type PsHostOptions, READ_TIMEOUT_MS, type SapGuiBoxes, timeoutText } from "../../src/sapgui/host.js";

const launch = { command: process.execPath, args: [fileURLToPath(new URL("./echo-host.mjs", import.meta.url))] };
type Pong = { pid: number; echo: string | null };
/** Starting a bun child takes up to 3 s when every core is busy, and some tests start several: bun's limit for the tests that start one. */
const START = 30_000;

// Every host a test makes is closed after it, even when the test failed, so no child outlives its test.
// A test bun stopped no longer awaits its requests: once it is over they never settle, so neither closing
// the host nor its child's exit rejects them unhandled into the next test.
const made: PsHost[] = [];
let testsOver = 0;
// SAP GUI's dialog boxes are read after a timeout (ps/boxes.ps1): here none can be, unless a test gives them.
const newHost = (options: PsHostOptions = { boxes: async () => undefined }) => {
  const host = new PsHost(process.env, launch, options);
  const request = host.request.bind(host);
  const during = testsOver;
  host.request = <T>(...args: Parameters<PsHost["request"]>) =>
    new Promise<T>((resolve, reject) =>
      request<T>(...args).then(
        (answer) => during === testsOver && resolve(answer),
        (error: unknown) => during === testsOver && reject(error),
      ),
    );
  made.push(host);
  return host;
};
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
afterEach(async () => {
  testsOver++;
  await Promise.all(made.splice(0).map((host) => host.close(0)));
});

describe("sapgui host process", () => {
  test("one process answers many requests, texts in UTF-8", async () => {
    const host = newHost();
    const [a, b] = await Promise.all([host.request<Pong>("ping", { text: "Löschen 削除" }), host.request<Pong>("noise")]);
    expect(a.echo).toBe("Löschen 削除");
    expect(b.pid).toBe(a.pid);
    host.close();
  }, START);

  test("a host error keeps its code", async () => {
    const host = newHost();
    const e = await host.request("fail").catch((x: unknown) => x);
    expect(e).toBeInstanceOf(HostError);
    expect((e as HostError).code).toBe("NOT_FOUND");
    expect((e as HostError).message).toBe("no control x");
    host.close();
  }, START);

  test("it is started again after it dies", async () => {
    const host = newHost();
    const first = await host.request<Pong>("ping");
    await expect(host.request("die")).rejects.toThrow("stopped");
    const second = await host.request<Pong>("ping");
    expect(second.pid).not.toBe(first.pid);
    host.close();
  }, START);

  test("abort gives up the call in flight with its error, and the next one gets a new host", async () => {
    const host = newHost();
    const first = await host.request<Pong>("ping");
    const stuck = host.request("stuck");
    const queued = host.request<Pong>("ping");
    await new Promise((r) => setTimeout(r, 50));
    host.abort(new Error("stopped at a breakpoint"));
    await expect(stuck).rejects.toThrow("stopped at a breakpoint");
    expect((await queued).pid).not.toBe(first.pid);
    host.abort(new Error("nothing in flight"));
    expect((await host.request<Pong>("ping")).echo).toBeNull();
    host.close();
  }, START);

  test("a call that never answers times out, and the next one works", async () => {
    const host = newHost();
    await expect(host.request("hang", {}, 300)).rejects.toThrow("did not answer");
    expect((await host.request<Pong>("ping")).echo).toBeNull();
    host.close();
  }, START);

  test("the timeout says what may be going on, and blames no dialog it did not see", async () => {
    const host = newHost();
    const e = (await host.request("hang", {}, 600).catch((x: unknown) => x)) as Error;
    expect(e).toBeInstanceOf(HostTimeout);
    expect(e.message).toBe("SAP GUI did not answer within 1 s (a step still running, or a dialog box waiting for a person). Ask the user what the SAP GUI window shows, then try again.");
    expect(e.message).not.toContain("script is trying");
    expect(e.message).not.toContain("security dialog");
    host.close();
  }, START);

  test("after a timeout SAP GUI's dialog boxes are read, from the stuck host's process, before anything else is sent", async () => {
    let asked: number | undefined;
    let release: (v: SapGuiBoxes) => void = () => {};
    const host = newHost({
      boxes: (pid) => {
        asked = pid;
        return new Promise((r) => (release = r));
      },
    });
    const first = await host.request<Pong>("ping");
    const stuck = host.request("hang", {}, 600).catch((x: unknown) => x);
    const next = host.request<Pong>("ping", { text: "after" });
    let sent = false;
    void next.then(() => (sent = true));
    await new Promise((r) => setTimeout(r, 1000));
    // The boxes are being read: the stuck host is its pid, still alive, and the next request waits.
    expect(asked).toBe(first.pid);
    expect(sent).toBe(false);
    release({ boxes: [{ title: "SAP GUI Security", text: "Allow scripting access to this connection?" }], warnOnAttach: { value: 0, where: "HKCU" } });
    const e = (await stuck) as HostTimeout;
    expect(e).toBeInstanceOf(HostTimeout);
    expect(e.boxes).toEqual([{ title: "SAP GUI Security", text: "Allow scripting access to this connection?" }]);
    expect(e.message).toStartWith('SAP GUI did not answer within 1 s. It shows a dialog box "SAP GUI Security" (Allow scripting access to this connection?). Ask the user to answer it in SAP GUI, then try again.');
    const answer = await next;
    expect(answer.echo).toBe("after");
    expect(answer.pid).not.toBe(first.pid);
    host.close();
  }, START);

  test("closing while the boxes are read stops the stuck host too", async () => {
    let release: (v: undefined) => void = () => {};
    const host = newHost({ boxes: () => new Promise((r) => (release = r)) });
    const { pid } = await host.request<Pong>("ping");
    const stuck = host.request("stuck", {}, 100).catch((x: unknown) => (x as Error).message);
    await new Promise((r) => setTimeout(r, 300));
    await host.close(0);
    expect(await stuck).toBe("The SAP GUI host was closed.");
    for (let i = 0; i < 50 && alive(pid); i++) await new Promise((r) => setTimeout(r, 20));
    expect(alive(pid)).toBe(false);
    release(undefined);
  }, START);

  test("requests are sent one at a time, and a request's clock starts when it is sent", async () => {
    const host = newHost();
    await host.request("ping"); // the host is up
    // Three requests of 100 ms each, each with a limit of 400 ms: queued behind each other, the third waits 200 ms before it is sent.
    const t0 = Date.now();
    const all = await Promise.all([1, 2, 3].map(() => host.request<{ at: number }>("slow", { ms: 100 }, 400)));
    expect(Date.now() - t0).toBeGreaterThanOrEqual(280);
    // The host received each one only after it had answered the one before.
    expect(all[1]!.at - all[0]!.at).toBeGreaterThanOrEqual(90);
    expect(all[2]!.at - all[1]!.at).toBeGreaterThanOrEqual(90);
    host.close();
  }, START);

  test("a timeout fails its own request only: the ones that wait go to a new host", async () => {
    const host = newHost();
    const first = await host.request<Pong>("ping");
    const stuck = host.request("hang", {}, 300).catch((x: unknown) => x);
    const next = host.request<Pong>("ping", { text: "after" });
    expect(await stuck).toBeInstanceOf(HostTimeout);
    const answer = await next;
    expect(answer.echo).toBe("after");
    expect(answer.pid).not.toBe(first.pid);
    host.close();
  }, START);

  test("what a killed host still writes is ignored", async () => {
    const host = newHost();
    // The first host ignores the kill and answers late, also under the id of the next request.
    const stuck = host.request("linger", { ms: 300 }, 100).catch((x: unknown) => x);
    const next = host.request<{ pid: number; late?: boolean; at?: number }>("slow", { ms: 400 }, 5000);
    expect(await stuck).toBeInstanceOf(HostTimeout);
    const answer = await next;
    expect(answer.late).toBeUndefined();
    expect(answer.at).toBeGreaterThan(0);
    host.close();
  }, START);

  test("no request may take longer than ten minutes, whatever the caller asks", () => {
    expect(READ_TIMEOUT_MS).toBe(60_000);
    expect(MAX_TIMEOUT_MS).toBe(600_000);
  });

  test("closing fails what is waiting", async () => {
    const host = newHost();
    const a = host.request("hang").catch((x: unknown) => (x as Error).message);
    const b = host.request("ping").catch((x: unknown) => (x as Error).message);
    host.close();
    expect(await a).toBe("The SAP GUI host was closed.");
    expect(await b).toBe("The SAP GUI host was closed.");
  }, START);
});

describe("closing the host", () => {
  test("a host stuck in a call is killed after the grace", async () => {
    const host = newHost();
    const { pid } = await host.request<Pong>("ping");
    const stuck = host.request("stuck").catch((x: unknown) => (x as Error).message);
    const t0 = Date.now();
    await host.close(100);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(75);
    expect(await stuck).toBe("The SAP GUI host was closed.");
    for (let i = 0; i < 50 && alive(pid); i++) await new Promise((r) => setTimeout(r, 20));
    expect(alive(pid)).toBe(false);
  }, START);
  test("a free host exits by itself, without waiting for the grace", async () => {
    const host = newHost();
    const { pid } = await host.request<Pong>("ping");
    const child = (host as unknown as { child: ChildProcess }).child;
    const t0 = Date.now();
    await host.close(20_000);
    // It ended on its own once its stdin closed (exit code 0), not by the kill at the end of the grace.
    expect(child.signalCode).toBeNull();
    expect(child.exitCode).toBe(0);
    // Well before the grace: a generous bound, as ending a bun child can take seconds when every core is busy.
    expect(Date.now() - t0).toBeLessThan(10_000);
    expect(alive(pid)).toBe(false);
  }, START);
  test("closing a host never started is done at once", async () => {
    await newHost().close();
  });
});

describe("the answer to a timeout", () => {
  const notice = { title: "SAP GUI Security", text: "Allow scripting access to this connection?" };
  test("names no dialog box when they could not be read, and offers no screenshot (it would wait too)", () => {
    const t = timeoutText(60, undefined);
    expect(t).toBe("SAP GUI did not answer within 60 s (a step still running, or a dialog box waiting for a person). Ask the user what the SAP GUI window shows, then try again.");
    expect(t).not.toContain("sap_screenshot");
  });
  test("says when SAP GUI shows no dialog box", () => {
    expect(timeoutText(60, { boxes: [] })).toBe("SAP GUI did not answer within 60 s and shows no dialog box: a step may still be running. Try again in a while, or ask the user what SAP GUI shows.");
    expect(timeoutText(60, { boxes: [{ title: " ", text: "" }] })).toContain("shows no dialog box");
  });
  test("names a dialog box it found, as open, not as the cause", () => {
    const t = timeoutText(60, { boxes: [{ title: "Save As", text: "" }] });
    expect(t).toBe('SAP GUI did not answer within 60 s. It shows a dialog box "Save As". Ask the user to answer it in SAP GUI, then try again.');
    expect(t).not.toContain("user_scripting");
  });
  test("names up to three boxes, their text on one line", () => {
    const t = timeoutText(60, { boxes: [{ title: "A", text: "one\r\ntwo" }, { title: "B", text: "" }, { title: "C", text: "" }, { title: "D", text: "" }] });
    expect(t).toContain('It shows 4 dialog boxes: "A" (one two); "B"; "C".');
  });
  test("the scripting notice with SAP GUI's option off: the system forces it, an administrator turns it off", () => {
    const t = timeoutText(60, { boxes: [notice], warnOnAttach: { value: 0, where: "HKCU" } });
    expect(t).toBe(
      'SAP GUI did not answer within 60 s. It shows a dialog box "SAP GUI Security" (Allow scripting access to this connection?). Ask the user to answer it in SAP GUI, then try again. It is SAP GUI\'s scripting notice; the next call attaches again, and SAP GUI asks once more. SAP GUI\'s options have it off, so the SAP system forces it (profile parameter sapgui/user_scripting_force_notification): an administrator can turn that off.',
    );
  });
  test("the scripting notice with SAP GUI's option on, or not known: the option first, then the system", () => {
    for (const warnOnAttach of [{ value: 1, where: "HKCU" }, null, undefined]) {
      const t = timeoutText(60, { boxes: [{ title: "SAP GUI", text: "A script is trying to attach to the GUI." }], ...(warnOnAttach !== undefined ? { warnOnAttach } : {}) });
      expect(t).toContain('To stop it, untick "Notify when a script attaches to SAP GUI" in SAP GUI\'s options; if the SAP system forces it (profile parameter sapgui/user_scripting_force_notification), only an administrator can turn it off.');
    }
    expect(timeoutText(60, { boxes: [{ title: "Skript", text: "Ein Skript versucht, sich mit dem GUI zu verbinden" }] })).toContain("scripting notice");
  });
});

describe("PowerShell policy probe", () => {
  test("reads the language mode and the AppLocker service", () => {
    expect(parsePolicy("sap-ui-automation|FullLanguage|\r\n")).toEqual({ languageMode: "FullLanguage", appLocker: false });
    expect(parsePolicy("noise\nsap-ui-automation|ConstrainedLanguage|Running\n")).toEqual({ languageMode: "ConstrainedLanguage", appLocker: true });
    expect(parsePolicy("sap-ui-automation|FullLanguage|Stopped")).toEqual({ languageMode: "FullLanguage", appLocker: false });
  });
  test("no answer keeps the reason", () => {
    expect(parsePolicy("", "spawn powershell.exe ENOENT")).toEqual({ languageMode: "", appLocker: false, error: "spawn powershell.exe ENOENT" });
    expect(parsePolicy("This program is blocked by group policy.").error).toContain("blocked by group policy");
  });
});
