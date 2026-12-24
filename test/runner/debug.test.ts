/**
 * `sap-ui-automation test --debug` (SAP-48) on the fake SAP: a person in a terminal steps through a test, an agent
 * does it one call at a time (`test --step <id>`), each action still goes through the guard (two ways: writes off and
 * on), skip and retry are refused once the test may have written, and the pauses mask listed fields.
 */
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { testCommand, type TestCommandOptions } from "../../src/runner/cli.js";
import { agentCommand, type AgentContext } from "../../src/cli/agent.js";
import { type Daemon, startDaemon } from "../../src/cli/daemon.js";
import { resetMasker } from "../../src/core/mask.js";
import { FakeSap } from "../helpers/record-fakes.js";
import { tempDirs } from "../helpers/tmp.js";

// Each test loads a test file and runs it through the runner; under a loaded parallel run the first one takes seconds.
setDefaultTimeout(20_000);
const tmp = tempDirs();
const RUNNER = JSON.stringify(resolve(import.meta.dir, "../../src/runner/index.ts"));
const head = `import { expect, test } from ${RUNNER};\n`;

async function project(files: Record<string, string>): Promise<string> {
  const dir = await tmp("sap-debug-");
  for (const [p, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, p)), { recursive: true });
    await writeFile(join(dir, p), text);
  }
  return dir;
}

/** `test --debug` in a terminal: `answers` are what the person types at each pause, in order (then "q"). */
async function terminal(dir: string, answers: (string | ((fake: FakeSap) => string))[], fake = new FakeSap(), argv: string[] = []) {
  const lines: string[] = [];
  const prompts: string[] = [];
  const code = await testCommand(["--debug", ...argv], {
    cwd: dir,
    surfaces: [fake],
    print: (l) => lines.push(l),
    tty: true,
    prompt: async (q) => {
      prompts.push(q);
      const a = answers.shift() ?? "q";
      return typeof a === "function" ? a(fake) : a;
    },
  });
  return { code, out: lines.join("\n"), prompts, fake };
}

async function withEnv<T>(vars: Record<string, string>, f: () => Promise<T>): Promise<T> {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  Object.assign(process.env, vars);
  try {
    return await f();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

afterEach(() => resetMasker());

const DISPLAY = `test("displays order 5000", async ({ sap }) => {
  await sap.okcode("/nZA03");
  await sap.set("ctxtZORD-VBELN", "5000");
  await sap.key(0);
  await expect(sap.field("ZORD-KUNNR")).toHaveValue("2200");
});
`;

describe("test --debug in a terminal", () => {
  test("pauses before each action with the step, what the guard decides and the screen; Enter runs it", async () => {
    const dir = await project({ "sap.config.json": JSON.stringify({ expectTimeout: 200 }), "orders.sap.ts": head + DISPLAY });
    const { code, out, prompts, fake } = await terminal(dir, ["", "n", ""]);
    expect(code).toBe(0);
    expect(prompts.length).toBe(3);
    expect(out).toContain('PAUSED before step 1 of orders.sap.ts › displays order 5000:\n  await sap.okcode("/nZA03");');
    expect(out).toContain("guard: runs (navigate)");
    // The screen as an agent reads it, before the step.
    expect(out).toContain("TRANSACTION SMEN");
    expect(out).toContain('PAUSED before step 2 of orders.sap.ts › displays order 5000:\n  await sap.set("ctxtZORD-VBELN", "5000");');
    expect(out).toContain("PAUSED before step 3");
    expect(prompts[0]).toContain("[Enter] next");
    expect(prompts[0]).toContain("[s] skip");
    expect(prompts[0]).toContain("[g] go");
    expect(prompts[0]).toContain("[q] stop");
    expect(fake.acts.map((a) => a.do)).toEqual(["okcode", "set", "key"]);
    expect(out).toMatch(/1 passed/);
  });

  test("skip leaves the action out; the check after it fails, pauses, and stop ends the test failed", async () => {
    const dir = await project({ "sap.config.json": JSON.stringify({ expectTimeout: 200 }), "orders.sap.ts": head + DISPLAY });
    const { code, out, prompts, fake } = await terminal(dir, ["n", "s", "n", "q"]);
    expect(code).toBe(1);
    expect(fake.acts.map((a) => a.do)).toEqual(["okcode", "key"]);
    expect(out).toContain('FAILED check after step 3 of orders.sap.ts › displays order 5000:\n  expect(control ZORD-KUNNR).toHaveValue("2200")');
    expect(prompts[3]).toContain("[r] retry");
    expect(prompts[3]).toContain("[s] skip");
    expect(prompts[3]).toContain("[q] stop");
    expect(out).toMatch(/1 failed/);
    expect(out).toContain("1 step skipped in debug");
  });

  test("go runs the rest without pausing", async () => {
    const dir = await project({ "sap.config.json": JSON.stringify({ expectTimeout: 200 }), "orders.sap.ts": head + DISPLAY });
    const { code, prompts, fake } = await terminal(dir, ["g"]);
    expect(code).toBe(0);
    expect(prompts.length).toBe(1);
    expect(fake.acts.length).toBe(3);
  });

  test("stop sends nothing more and ends the run: the tests after are not run", async () => {
    const dir = await project({ "orders.sap.ts": head + DISPLAY + DISPLAY.replace("displays order 5000", "again") });
    const { code, out, fake } = await terminal(dir, ["q"]);
    expect(code).toBe(1);
    expect(fake.acts).toEqual([]);
    expect(out).toContain("stopped in debug before step 1");
    expect(out).toContain("not run: the debug run was stopped");
  });

  test("a check that fails pauses on its screen; fixed by hand, retry passes", async () => {
    const dir = await project({
      "sap.config.json": JSON.stringify({ expectTimeout: 200 }),
      "orders.sap.ts": `${head}test("shows the order", async ({ sap }) => {
  await sap.okcode("/nZA03");
  await sap.set("ctxtZORD-VBELN", "9999");
  await sap.key(0);
  await expect(sap.status()).not.toBeError();
});
`,
    });
    const { code, out } = await terminal(dir, ["g", (fake) => ((fake.status = ""), "r")]);
    expect(out).toContain("FAILED check after step 3");
    expect(out).toContain('E: Order 9999 does not exist');
    expect(code).toBe(0);
  });

  test("an action that fails pauses with its error; skip goes on as if it ran", async () => {
    const dir = await project({
      "orders.sap.ts": `${head}test("presses", async ({ sap }) => {
  await sap.okcode("/nZA03");
  await sap.press("btnNOPE");
  await sap.set("ctxtZORD-VBELN", "5000");
});
`,
    });
    const { code, out, fake } = await terminal(dir, ["g", "s"]);
    expect(out).toContain('FAILED at step 2 of orders.sap.ts › presses:\n  await sap.press("btnNOPE");');
    expect(out).toContain("no control named btnNOPE");
    expect(fake.acts.map((a) => a.do)).toEqual(["okcode", "press", "set"]);
    expect(code).toBe(0);
  });
});

const CREATE = `test("creates an order", async ({ sap }) => {
  await sap.okcode("/nZA01");
  await sap.set("ctxtZORD-KUNNR", "2200");
  await sap.key(0);
  await sap.key(11);
  await sap.okcode("/nZA03");
  await expect(sap.status()).toContainText("saved");
});
`;

describe("the guard decides each step, as without --debug (two ways)", () => {
  test("writes off: the save is refused before and when it runs, retry is refused by the guard again, nothing is sent; skip goes on", async () => {
    const dir = await project({ "sap.config.json": JSON.stringify({ expectTimeout: 200, use: { write: "off" } }), "orders.sap.ts": head + CREATE });
    const { out, fake } = await terminal(dir, ["n", "n", "n", "n", "r", "s", "n", "q"]);
    expect(fake.orders.size).toBe(1);
    expect(fake.acts.some((a) => a.do === "key" && (a.key === 11 || a.key === "11"))).toBe(false);
    expect(out).toContain("PAUSED before step 4");
    expect(out).toMatch(/guard: refused: .*SAP_WRITE=off|guard: refused: .*writes are off/);
    expect(out).toContain("PREPARED: the person does it");
    expect(out).toContain("FAILED at step 4");
    // Skip was allowed: nothing was written. The okcode after it ran.
    expect(fake.acts.at(-1)).toEqual({ do: "okcode", value: "/nZA03" });
  });

  test("writes on: the save runs; after it skip and retry are refused, and the step runs when asked", async () => {
    const dir = await project({
      "sap.config.json": JSON.stringify({ expectTimeout: 200, use: { write: "on" } }),
      "orders.sap.ts": `${head}test("creates an order", async ({ sap }) => {
  await sap.okcode("/nZA01");
  await sap.set("ctxtZORD-KUNNR", "2200");
  await sap.key(0);
  await sap.key(11);
  await sap.press("btnNOPE");
});
`,
    });
    const { code, out, prompts, fake } = await terminal(dir, ["n", "n", "n", "n", "s", "n", "r", "s", "q"]);
    expect(code).toBe(1);
    expect(out).toContain("guard: runs, and may write: key 11: Save");
    expect(fake.orders.size).toBe(2);
    expect(out).toContain("skip: not after a step that may have written (sap.key(11))");
    expect(out).toContain("retry: not after a step that may have written (sap.key(11))");
    // The press ran once: retry did not send it again.
    expect(fake.acts.filter((a) => a.do === "press").length).toBe(1);
    // After the write, the prompts offer neither skip nor retry.
    expect(prompts.at(-1)).not.toContain("[s] skip");
    expect(prompts.at(-1)).not.toContain("[r] retry");
  });

  test("SAP_WRITE=off in the environment holds over a test's write: on in debug too", async () => {
    const dir = await project({ "orders.sap.ts": `${head}test.use({ write: "on" });\n${CREATE}` });
    const { fake } = await withEnv({ SAP_WRITE: "off" }, () => terminal(dir, ["g", "q"]));
    expect(fake.orders.size).toBe(1);
    expect(fake.acts.some((a) => a.do === "key" && a.key === 11)).toBe(false);
  });

  test("after a write a failed check takes retry and skip: a check sends nothing", async () => {
    const dir = await project({
      "sap.config.json": JSON.stringify({ expectTimeout: 200, use: { write: "on" } }),
      "orders.sap.ts": `${head}test("creates", async ({ sap }) => {
  await sap.okcode("/nZA01");
  await sap.set("ctxtZORD-KUNNR", "2200");
  await sap.key(0);
  await sap.key(11);
  await expect(sap.status()).toContainText("posted");
});
`,
    });
    const { code, prompts, fake } = await terminal(dir, ["g", (f) => ((f.status = "S: Order posted"), "r")]);
    expect(prompts[1]).toContain("[r] retry");
    expect(prompts[1]).toContain("[s] skip");
    expect(code).toBe(0);
    // The save went once.
    expect(fake.orders.size).toBe(2);
  });
});

describe("masking (SAP_MASK_FIELDS)", () => {
  test("a listed field's value is in no pause: not on the screen, not in the step's line", async () => {
    const dir = await project({ "sap.config.json": JSON.stringify({ use: { write: "off" } }), "orders.sap.ts": head + CREATE });
    const { out } = await withEnv({ SAP_MASK_FIELDS: "ZORD-KUNNR" }, () => terminal(dir, ["n", "n", "n", "q"]));
    expect(out).toContain("PAUSED before step 3");
    expect(out).toContain('await sap.set("ctxtZORD-KUNNR", "[masked]")');
    expect(out).not.toContain("2200");
  });

  test("a field listed by its label, trace off: the step's line is masked too (the screen is read first)", async () => {
    const dir = await project({ "sap.config.json": JSON.stringify({ use: { write: "off", trace: "off" } }), "orders.sap.ts": head + CREATE.replace('"2200"', '"778899"') });
    const { out } = await withEnv({ SAP_MASK_FIELDS: "Customer" }, () => terminal(dir, ["n", "n", "q"]));
    expect(out).toContain('await sap.set("ctxtZORD-KUNNR", "[masked]")');
    expect(out).not.toContain("778899");
  });

  test("a set the guard refuses as a write: its PREPARED step names the field, not the value", async () => {
    /** The customer field written at once, as some screens do: a set the guard rates a write. */
    class WritingField extends FakeSap {
      override driver() {
        const d = super.driver();
        const assess = d.assess.bind(d);
        d.assess = async (a, o) => (a.do === "set" && String(a.id).endsWith("ZORD-KUNNR") ? { risk: "commit", reason: "set writes" } : assess(a, o));
        return d;
      }
    }
    const dir = await project({ "sap.config.json": JSON.stringify({ use: { write: "off", trace: "off" } }), "orders.sap.ts": head + CREATE.replace('"2200"', '"778899"') });
    const { out } = await withEnv({ SAP_MASK_FIELDS: "Customer" }, () => terminal(dir, ["n", "q"], new WritingField()));
    expect(out).toContain("PREPARED: the person does it: fill in");
    expect(out).not.toContain("778899");
  });
});

describe("secrets in a pause", () => {
  test("a value typed into a password or secret-named field, a secret --var and SAP_PASSWORD are in no pause", async () => {
    const dir = await project({
      "sap.config.json": JSON.stringify({ use: { write: "off" } }),
      "logon.sap.ts": `${head}test("logs on", async ({ sap, input }) => {
  await sap.okcode("/nZA01");
  await sap.set("ctxtZORD-KUNNR", input("api_token"));
  await sap.set("txtZORD-MENGE", "Pa55wordEnv");
  await sap.set("wnd[0]/usr/pwdRSYST-BCODE", "Secr3t!");
});
`,
    });
    const lines: string[] = [];
    const prompts: string[] = [];
    const answers = ["n", "n", "n", "n", "q"];
    await withEnv({ SAP_PASSWORD: "Pa55wordEnv" }, () =>
      testCommand(["--debug", "--var", "api_token=Tok3nValue1"], {
        cwd: dir,
        surfaces: [new FakeSap()],
        print: (l) => lines.push(l),
        tty: true,
        prompt: async (q) => (prompts.push(q), answers.shift() ?? "q"),
      }),
    );
    // What the pauses printed (the reporter's lines after them are not a pause's).
    const pauses = lines.filter((l) => /^(PAUSED|FAILED)/.test(l)).join("\n");
    expect(pauses).toContain("PAUSED before step 4");
    expect(pauses).toContain("FAILED at step 4");
    expect(pauses).toContain('await sap.set("wnd[0]/usr/pwdRSYST-BCODE", "***")');
    for (const secret of ["Tok3nValue1", "Secr3t!", "Pa55wordEnv"]) expect(pauses).not.toContain(secret);
  });
});

describe("test --debug for an agent: one step per call", () => {
  /** The agent's calls; the background run starts in this process, on the same fake. */
  function agent(dir: string, fake: FakeSap) {
    const env = { SAP_CLI_STATE_DIR: join(dir, ".state") };
    const hosts: Promise<number>[] = [];
    const o = (lines: string[]): TestCommandOptions => ({
      cwd: dir,
      surfaces: [fake],
      env,
      tty: false,
      print: (l) => lines.push(l),
      debugStart: (id, argv) => {
        hosts.push(testCommand(["--debug-host", id, ...argv], { cwd: dir, surfaces: [fake], env, print: () => {} }));
      },
    });
    /** `extra`: the call's own settings (SAP_WRITE ...), beside the run's. */
    const call = async (argv: string[], extra: Record<string, string> = {}) => {
      const lines: string[] = [];
      const code = await testCommand(argv, { ...o(lines), env: { ...env, ...extra } });
      return { code, out: lines.join("\n") };
    };
    return { call, hosts, env };
  }

  test("the first call starts the run and prints its first pause and the next call; each --step call one more", async () => {
    const dir = await project({ "sap.config.json": JSON.stringify({ expectTimeout: 200 }), "orders.sap.ts": head + DISPLAY });
    const fake = new FakeSap();
    const { call, hosts } = agent(dir, fake);
    const first = await call(["--debug", "orders"]);
    expect(first.code).toBe(0);
    expect(first.out).toContain("PAUSED before step 1 of orders.sap.ts › displays order 5000");
    const id = /test --step (\w+)/.exec(first.out)?.[1] as string;
    expect(id).toMatch(/^\w{6,}$/);
    expect(first.out).toContain(`Go on: sap-ui-automation test --step ${id} next|skip|go|stop`);
    expect(fake.acts).toEqual([]);

    const second = await call(["--step", id]);
    expect(second.code).toBe(0);
    expect(second.out).toContain("PAUSED before step 2");
    expect(fake.acts.length).toBe(1);

    const end = await call(["--step", id, "go"]);
    expect(end.code).toBe(0);
    expect(end.out).toContain("passed");
    expect(await hosts[0]).toBe(0);
    // The run is over: its id names nothing any more.
    const after = await call(["--step", id]);
    expect(after.code).toBe(1);
    expect(after.out).toContain(`No debug run ${id}`);
  });

  test("a choice refused (skip after a write) answers at once with why, and the same pause", async () => {
    const dir = await project({
      "sap.config.json": JSON.stringify({ use: { write: "on" } }),
      "orders.sap.ts": `${head}test("creates", async ({ sap }) => {\n  await sap.okcode("/nZA01");\n  await sap.set("ctxtZORD-KUNNR", "2200");\n  await sap.key(0);\n  await sap.key(11);\n  await sap.okcode("/nZA03");\n});\n`,
    });
    const fake = new FakeSap();
    const { call, hosts } = agent(dir, fake);
    const id = /test --step (\w+)/.exec((await call(["--debug"])).out)?.[1] as string;
    for (let i = 0; i < 4; i++) expect((await call(["--step", id, "next"])).code).toBe(0);
    const refused = await call(["--step", id, "skip"]);
    expect(refused.code).toBe(1);
    expect(refused.out).toContain("skip: not after a step that may have written (sap.key(11))");
    expect(refused.out).toContain("PAUSED before step 5");
    expect(refused.out).toContain("Go on: sap-ui-automation test --step");
    expect(refused.out).not.toContain("|skip|");
    const stop = await call(["--step", id, "stop"]);
    expect(stop.code).toBe(1);
    expect(stop.out).toContain("stopped in debug before step 5");
    expect(await hosts[0]).toBe(1);
    expect(fake.acts.at(-1)?.key).toBe(11);
  });

  test("done when: an agent reaches a test paused on a failure, looks, fixes the screen with act, and steps on", async () => {
    const dir = await project({
      "sap.config.json": JSON.stringify({ expectTimeout: 200 }),
      "orders.sap.ts": `${head}test("displays the order", async ({ sap }) => {
  await sap.okcode("/nZA03");
  await sap.set("ctxtZORD-VBELN", "9999");
  await sap.key(0);
  await expect(sap.field("ZORD-KUNNR")).toHaveValue("2200");
});
`,
    });
    const fake = new FakeSap();
    const { call, hosts, env } = agent(dir, fake);
    const id = /test --step (\w+)/.exec((await call(["--debug"])).out)?.[1] as string;
    const failed = await call(["--step", id, "go"]);
    expect(failed.code).toBe(0);
    expect(failed.out).toContain("FAILED check after step 3");
    expect(failed.out).toContain("E: Order 9999 does not exist");
    expect(failed.out).toContain(`Go on: sap-ui-automation test --step ${id} retry|skip|stop`);

    // The agent CLI reaches the same session while the test waits.
    const daemons: Daemon[] = [];
    const out: string[] = [];
    const ctx: AgentContext = {
      env: { ...env, SAP_RECORD_DIR: join(dir, "rec") },
      cwd: dir,
      out: (l) => out.push(l),
      err: (l) => out.push(l),
      start: async (address, c) => void daemons.push(await startDaemon({ address, env: c.env, cwd: c.cwd, surfaces: [fake], idleMs: 60_000 })),
      startTimeoutMs: 2000,
    };
    try {
      expect(await agentCommand(["look"], ctx)).toBe(0);
      expect(await agentCommand(["act", "set", "ctxtZORD-VBELN", "5000"], ctx)).toBe(0);
      expect(await agentCommand(["act", "key", "0"], ctx)).toBe(0);
    } finally {
      for (const d of daemons) await d.close();
    }
    const retried = await call(["--step", id, "retry"]);
    expect(retried.out).toContain("passed");
    expect(retried.code).toBe(0);
    expect(await hosts[0]).toBe(0);
  });

  test("a step under other settings than the run's is refused and sends nothing; under the run's it runs (two ways)", async () => {
    const dir = await project({ "sap.config.json": JSON.stringify({ expectTimeout: 200 }), "orders.sap.ts": head + CREATE });
    const fake = new FakeSap();
    const { call, hosts } = agent(dir, fake);
    // Started with SAP_WRITE unset: writes on.
    const id = /test --step (\w+)/.exec((await call(["--debug"])).out)?.[1] as string;
    const refused = await call(["--step", id, "go"], { SAP_WRITE: "off", SAP_WRITE_SYSTEMS: "NOPE" });
    expect(refused.code).toBe(1);
    expect(refused.out).toContain(`Not run: the debug run ${id} runs with other settings than this call`);
    expect(refused.out).toContain('SAP_WRITE: the run unset, this call "off"');
    expect(fake.acts).toEqual([]);
    // Masked by another list: not shown either.
    expect((await call(["--step", id], { SAP_MASK_FIELDS: "Customer" })).code).toBe(1);
    expect(fake.acts).toEqual([]);
    // The run's settings: it runs.
    const ran = await call(["--step", id]);
    expect(ran.code).toBe(0);
    expect(ran.out).toContain("PAUSED before step 2");
    expect(fake.acts.length).toBe(1);
    // Stop is taken under any settings: it sends nothing, and says nothing of the run.
    const stop = await call(["--step", id, "stop"], { SAP_WRITE: "off" });
    expect(stop.out).toBe(`The debug run ${id} was stopped.`);
    expect(await hosts[0]).toBe(1);
    expect(fake.acts.length).toBe(1);
    expect(fake.orders.size).toBe(1);
  });

  test("a bare --step at a failure stops nothing: it shows the pause and its choices again", async () => {
    const dir = await project({
      "sap.config.json": JSON.stringify({ expectTimeout: 200 }),
      "orders.sap.ts": `${head}test("displays the order", async ({ sap }) => {
  await sap.okcode("/nZA03");
  await sap.set("ctxtZORD-VBELN", "9999");
  await sap.key(0);
  await expect(sap.field("ZORD-KUNNR")).toHaveValue("2200");
});
`,
    });
    const fake = new FakeSap();
    const { call, hosts } = agent(dir, fake);
    const id = /test --step (\w+)/.exec((await call(["--debug"])).out)?.[1] as string;
    expect((await call(["--step", id, "go"])).out).toContain("FAILED check after step 3");
    const bare = await call(["--step", id]);
    expect(bare.code).toBe(1);
    expect(bare.out).toContain("A failure takes a choice: retry, skip or stop.");
    expect(bare.out).toContain("FAILED check after step 3");
    expect(bare.out).toContain(`Go on: sap-ui-automation test --step ${id} retry|skip|stop`);
    // The run still waits.
    await call(["--step", id, "stop"]);
    expect(await hosts[0]).toBe(1);
  });

  test("a run with no call for SAP_CLI_IDLE minutes stops, sending nothing more", async () => {
    const dir = await project({ "orders.sap.ts": head + DISPLAY });
    const fake = new FakeSap();
    const env = { SAP_CLI_STATE_DIR: join(dir, ".state"), SAP_CLI_IDLE: "0.003" };
    const hosts: Promise<number>[] = [];
    const lines: string[] = [];
    await testCommand(["--debug"], { cwd: dir, surfaces: [fake], env, tty: false, print: (l) => lines.push(l), debugStart: (id, argv) => void hosts.push(testCommand(["--debug-host", id, ...argv], { cwd: dir, surfaces: [fake], env, print: () => {} })) });
    expect(lines.join("\n")).toContain("PAUSED before step 1");
    expect(await hosts[0]).toBe(1);
    expect(fake.acts).toEqual([]);
  });

  test("--step with an id no run has", async () => {
    const dir = await project({ "orders.sap.ts": head + DISPLAY });
    const { call } = agent(dir, new FakeSap());
    const r = await call(["--step", "abc123", "next"]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("No debug run abc123");
    expect(r.out).toContain("sap-ui-automation test --debug");
  });

  test("a choice the pause does not take is refused with the ones it takes", async () => {
    const dir = await project({ "orders.sap.ts": head + DISPLAY });
    const fake = new FakeSap();
    const { call, hosts } = agent(dir, fake);
    const id = /test --step (\w+)/.exec((await call(["--debug"])).out)?.[1] as string;
    const r = await call(["--step", id, "retry"]);
    expect(r.code).toBe(1);
    expect(r.out).toContain('"retry" is not a choice here: next, skip, go or stop');
    expect(fake.acts).toEqual([]);
    await call(["--step", id, "stop"]);
    await hosts[0];
  });
});

describe("parsing", () => {
  test("--step takes an id and at most one choice; --debug goes with no --list", async () => {
    const dir = await project({ "orders.sap.ts": head + DISPLAY });
    await expect(testCommand(["--step"], { cwd: dir, surfaces: [new FakeSap()], print: () => {} })).rejects.toThrow("--step needs");
    await expect(testCommand(["--debug", "--list"], { cwd: dir, surfaces: [new FakeSap()], print: () => {} })).rejects.toThrow("--debug");
  });
});
