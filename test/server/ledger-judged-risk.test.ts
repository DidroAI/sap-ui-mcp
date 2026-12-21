import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asJudged } from "../../src/core/guard.js";
import type { Action, Assessment, Driver } from "../../src/core/types.js";
import { Ledger, type LedgerEntry } from "../../src/ledger.js";

const DAY = "2026-12-09";

/** A driver whose assess resolves a near id ("btn[1l]" -> "btn[11]") as the guard does, and rates it "commit". */
function nearDriver(assessment: Partial<Assessment>): Driver {
  return {
    info: { id: "s1", surface: "webgui", where: "fake s1", system: "ABA", client: "800" },
    refresh: async function () {
      return this.info;
    },
    look: async () => "",
    assess: async () => ({ risk: "commit", reason: 'button "Save"', ...assessment }),
    act: async (a: Action) => `pressed ${a.id ?? a.app}`,
    screenshot: async () => Buffer.from(""),
    close: async () => {},
  } as Driver;
}

async function run(action: Action, assessment: Partial<Assessment>): Promise<LedgerEntry> {
  const dir = await mkdtemp(join(tmpdir(), "sap-ledger-judged-"));
  try {
    const ledger = new Ledger(dir, "mcp", () => new Date(`${DAY}T10:00:00Z`), {});
    const d = ledger.watch(nearDriver(assessment));
    const a = await d.assess(action);
    // What the server does: the act goes to the control the guard judged.
    await d.act(asJudged(action, a));
    await d.close();
    const lines = (await readFile(join(dir, `${DAY}.jsonl`), "utf8")).split("\n").filter(Boolean);
    expect(lines).toHaveLength(1);
    return JSON.parse(lines[0]!) as LedgerEntry;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("an id written nearly right: the ledger keeps the guard's 'commit' for the act on the judged id", async () => {
  const e = await run({ do: "press", id: "btn[1l]" } as Action, { resolved: "btn[11]" });
  expect(e.action).toEqual({ do: "press", id: "btn[11]" });
  expect(e.risk).toBe("commit");
});

test("an open by app title: the ledger keeps the rating for the intent opened", async () => {
  const e = await run({ do: "open", app: "Manage Orders" } as Action, { app: "#SalesOrder-manage" });
  expect(e.action).toEqual({ do: "open", app: "#SalesOrder-manage" });
  expect(e.risk).toBe("commit");
});
