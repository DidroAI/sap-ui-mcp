/**
 * SAP-177: a person who opens or closes a folder of a Web GUI tree by hand (the user menu) while a person recording
 * runs. Web GUI sends `action/8/<tree>` for an expand and `action/9/<tree>` for a collapse. Each was an unmapped step
 * that a replay stopped at, rated "may write", and so listed by `ledger --writes` of a writes-off run although the
 * server sent nothing (live, S/4 Web GUI, 2026-12-22). The tree, its node keys and the request bodies are synthetic.
 */
import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { policyFromEnv } from "../../src/guard/guard.js";
import type { Action, Assessment, Driver, ObservedStep, SessionInfo } from "../../src/core/types.js";
import { Ledger, ledgerCommand, type LedgerEntry } from "../../src/act/ledger.js";
import { parseTest } from "../../src/view/format.js";
import { Recorder } from "../../src/record/recorder.js";
import { replay } from "../../src/record/replay.js";
import { assessAction } from "../../src/surfaces/webgui/assess.js";
import { parseBatch, PersonWatch, type Post } from "../../src/surfaces/webgui/observe.js";
import { tempDirs } from "../helpers/tmp.js";

const tmp = tempDirs();
const TREE = "wnd[0]/usr/cntlIMAGE_CONTAINER/shellcont/shell/shellcont[0]/shell";
const screen: Post = { get: "state/ur" };
const actions = (posts: Post[]) => parseBatch(posts).actions.map((x) => ("action" in x ? x.action : x));

/** SAP Easy Access with a user menu: two folders and a transaction, each folder open or closed. */
class MenuSap {
  open = new Set<string>();
  acts: Action[] = [];
  info: SessionInfo = { id: "fake:menu", surface: "webgui", system: "ABA", client: "800", where: "fake session", transaction: "SMEN", title: "SAP Easy Access" };
  /** Folders: key -> text, and the nodes inside. */
  private folders: [string, string, [string, string][]][] = [
    ["0000000013", "Reports", [["0000000014", "List of Tables"]]],
    ["0000000021", "Tools", [["0000000022", "Tool One"]]],
  ];

  view(): string {
    const nodes = ["  [-] User Menu for TESTER  {node Root}"];
    for (const [key, text, kids] of this.folders) {
      const open = this.open.has(key);
      nodes.push(`    ${open ? "[-]" : "[+]"} ${text}  {node ${key}}`);
      if (open) for (const [k, t] of kids) nodes.push(`      ${t}  {node ${k}}`);
    }
    nodes.push("    Display Material  {node 0000000020}");
    return [
      "TRANSACTION SMEN  PROGRAM SAPLSMTR_NAVIGATION  SCREEN 100  SYSTEM ABA (800)",
      'WINDOW wnd[0]  "SAP Easy Access - User Menu"',
      "wnd[0]/tbar[0]/okcd  command-field",
      `${TREE}  tree  ${nodes.length} nodes shown`,
      ...nodes,
    ].join("\n");
  }

  /** What the person's click, or the replay's action, does in SAP. */
  run(a: Action): string {
    this.acts.push(a);
    const node = String(a.node ?? "");
    if (a.do === "tree" && a.how === "expand") this.open.add(node);
    else if (a.do === "tree" && a.how === "collapse") this.open.delete(node);
    else if (a.do !== "okcode") throw new Error(`cannot ${a.do}`);
    return `tree ${String(a.how)} ${node}`;
  }

  /** A driver whose person watch reads Web GUI's requests as the real one does, rated by the real Web GUI rules. */
  driver(): Driver & { send(posts: Post[]): Promise<void> } {
    const self = this;
    let on: ((body: string) => void) | undefined;
    let pending = Promise.resolve();
    const rate = (a: Action, view: string): Assessment => assessAction(a, view, []);
    return {
      get info() {
        return self.info;
      },
      refresh: async () => self.info,
      valid: async () => true,
      look: async () => self.view(),
      assess: async (a: Action) => rate(a, self.view()),
      act: async (a: Action) => self.run(a),
      screenshot: async () => Buffer.from(""),
      close: async () => {},
      async watchPerson(busy: () => boolean, emit: (s: ObservedStep) => void | Promise<void>) {
        const w = new PersonWatch(
          {
            look: async () => self.view(),
            settle: async () => {},
            requests: (cb) => ((on = cb), () => (on = undefined)),
            rate,
          },
          busy,
          async (s) => {
            pending = pending.then(() => emit(s));
            await pending;
          },
        );
        await w.start();
        return w;
      },
      /** The page sends `posts` (the person's click has already changed SAP); resolves once the step is recorded. */
      async send(posts: Post[]) {
        on?.(JSON.stringify(posts));
        await new Promise((r) => setTimeout(r, 30));
        await pending;
      },
    };
  }
}

describe("a tree folder opened or closed by hand (Web GUI)", () => {
  test("action/8 is the node's expand and action/9 its collapse, by the node key sent with them", () => {
    expect(actions([{ post: `action/8/${TREE}`, content: "type=node&node_key=0000000013" }, screen])).toEqual([{ do: "tree", id: TREE, node: "0000000013", how: "expand" }]);
    expect(actions([{ post: `action/9/${TREE}`, content: "node_key=0000000013" }, screen])).toEqual([{ do: "tree", id: TREE, node: "0000000013", how: "collapse" }]);
  });

  test("on a control the screen before shows as no tree, the same codes stay a step done by hand", () => {
    const grid = "wnd[0]/usr/cntlGRID/shellcont/shell";
    expect(parseBatch([{ post: `action/8/${grid}`, content: "node_key=1" }, screen], undefined, undefined, (id) => id === TREE).actions).toEqual([{ unmapped: `action/8/${grid}` }]);
  });

  test("without a node key: the node whose [+] or [-] turned is the one, read from the screens before and after", async () => {
    const sap = new MenuSap();
    const d = sap.driver();
    const steps: ObservedStep[] = [];
    const w = await d.watchPerson?.(() => false, (s) => void steps.push(s));
    sap.open.add("0000000021");
    await d.send([{ post: `action/8/${TREE}` }, screen]);
    sap.open.delete("0000000021");
    await d.send([{ post: `action/9/${TREE}` }, screen]);
    await w?.stop();
    expect(steps.map((s) => [s.action, s.unmapped, s.risk])).toEqual([
      [{ do: "tree", id: TREE, node: "0000000021", how: "expand" }, undefined, "read"],
      [{ do: "tree", id: TREE, node: "0000000021", how: "collapse" }, undefined, "read"],
    ]);
  });

  test("no node key and no node that turned: still a step done by hand, which a replay stops at", async () => {
    const sap = new MenuSap();
    const d = sap.driver();
    const steps: ObservedStep[] = [];
    const w = await d.watchPerson?.(() => false, (s) => void steps.push(s));
    await d.send([{ post: `action/8/${TREE}` }, screen]);
    await w?.stop();
    expect(steps.map((s) => s.unmapped)).toEqual([`action/8/${TREE}`]);
  });

  test("ledger --writes of a writes-off person recording: no folder opened or closed by hand, the person's Save is listed", async () => {
    const dir = await tmp("saprec-tree-");
    const ledger = new Ledger(join(dir, "ledger"), "mcp", () => new Date("2026-12-22T10:00:00Z"), {});
    ledger.writes = "off";
    const recorder = new Recorder({ dir, auto: false, by: "test", pollMs: 5 });
    const sap = new MenuSap();
    const d = sap.driver();
    ledger.watch(d);
    await recorder.watch(d, sap.info, "menu then save", { busy: () => false });
    sap.open.add("0000000013");
    await d.send([{ post: `action/8/${TREE}`, content: "type=node&node_key=0000000013" }, screen]);
    sap.open.delete("0000000013");
    await d.send([{ post: `action/9/${TREE}` }, screen]);
    // The person saves by hand: writes off binds the agent and the replay, not the person.
    await d.send([{ post: "vkey/11/wnd[0]" }, screen]);
    await recorder.stop();
    const out: string[] = [];
    await ledgerCommand(["--day", "2026-12-22", "--writes"], { SAP_LEDGER_DIR: join(dir, "ledger") }, (l) => out.push(l));
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/ran {6}ABA\/800 SMEN {2}key 11 \(may write\) .*· person, writes off$/);
    // The plain listing keeps all three, each the person's, rated as the guard rates them.
    const all: string[] = [];
    await ledgerCommand(["--day", "2026-12-22", "--json"], { SAP_LEDGER_DIR: join(dir, "ledger") }, (l) => all.push(l));
    expect(all.map((l) => JSON.parse(l) as LedgerEntry).map((e) => [e.via, e.action.do, e.action.how ?? e.action.key, e.risk])).toEqual([
      ["person", "tree", "expand", "read"],
      ["person", "tree", "collapse", "read"],
      ["person", "key", 11, "commit"],
    ]);
  });

  test("recorded as tree steps that read: no [writes], and a replay with writes off opens and closes the folder", async () => {
    const dir = await tmp("saprec-tree-");
    const recorder = new Recorder({ dir, auto: false, by: "test", pollMs: 5 });
    const sap = new MenuSap();
    const d = sap.driver();
    await recorder.watch(d, sap.info, "menu by hand", { busy: () => false });
    sap.open.add("0000000013");
    await d.send([{ post: `action/8/${TREE}`, content: "type=node&node_key=0000000013" }, screen]);
    sap.open.delete("0000000013");
    await d.send([{ post: `action/9/${TREE}`, content: "type=node&node_key=0000000013" }, screen]);
    const { test: t, text, path } = await recorder.stop();
    expect(t.steps.map((s) => [s.action, s.risk, s.unmapped])).toEqual([
      [{ do: "tree", id: TREE, node: "0000000013", how: "expand" }, "read", undefined],
      [{ do: "tree", id: TREE, node: "0000000013", how: "collapse" }, "read", undefined],
    ]);
    expect(text).not.toContain("[writes]");
    expect(text).not.toContain("not replayable");
    // A fresh session, writes off: the guard judges each step again and lets both run.
    const fresh = new MenuSap();
    const r = await replay(fresh.driver(), policyFromEnv({ SAP_WRITE: "off" }), parseTest(await readFile(path, "utf8")), { pollMs: 5 });
    expect([r.passed, r.steps.flatMap((s) => s.failures)]).toEqual([true, []]);
    expect(fresh.acts.map((a) => [a.do, a.node, a.how])).toEqual([
      ["tree", "0000000013", "expand"],
      ["tree", "0000000013", "collapse"],
    ]);
  });
});
