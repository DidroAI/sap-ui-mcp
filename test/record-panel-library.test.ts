/**
 * The side panel after SAP-177 (d): a field that names the recording before Start, and after Stop a link to
 * the library page that lists it. The server writes the page (cli/library.ts writeLibrary) and names it as a
 * file:// URL; the extension keeps only a local file named library.html and opens it in a tab.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { writeLibrary } from "../src/cli/library.js";
import { Masker, masker, resetMasker, setMasker } from "../src/core/mask.js";
import { FORMAT } from "../src/record/format.js";
import { libraryWriter, panelRecorder } from "../src/record/panel.js";
import { tempDirs } from "./tmp.js";

const tmp = tempDirs();
const ext = resolve(import.meta.dir, "../extension");
const record = (await import(resolve(ext, "record.js"))) as {
  recordView(s: unknown, said?: string, proposed?: { name: string; checks: { n: number; text: string }[] } | null, library?: boolean): { hidden: boolean; on: boolean; name: boolean; library: boolean; button: { action: string; disabled: boolean } | null; checks?: { n: number; text: string }[] };
};
const bg = readFileSync(resolve(ext, "background.js"), "utf8");
const from = bg.indexOf("function libraryUrl(");
const libraryUrl = new Function(`${bg.slice(from, bg.indexOf("\n}\n", from) + 3)}\nreturn libraryUrl;`)() as (u: unknown) => string;

describe("the panel's recording box", () => {
  const tab = { tabId: 5, shared: true, system: "s1", kind: "webgui" };
  const base = { status: "connected", currentTab: tab, recording: null, recordingDisabled: false, serverRecords: true };

  test("the name field shows with a Start that can be pressed, not while recording or when Start is off", () => {
    expect(record.recordView(base).name).toBe(true);
    expect(record.recordView({ ...base, status: "disconnected" }).name).toBe(false);
    expect(record.recordView({ ...base, currentTab: { ...tab, kind: "fiori" } }).name).toBe(false);
    expect(record.recordView({ ...base, recording: { state: "on", name: "x", steps: 1, actor: "person", tabId: 5 } }).name).toBe(false);
  });

  test("the library link shows after a Stop that named the page, until a recording runs again", () => {
    const said = "Saved 3 steps to /x/a.saptest.json.";
    expect(record.recordView(base, said, null, true).library).toBe(true);
    expect(record.recordView({ ...base, currentTab: null }, said, null, true)).toMatchObject({ hidden: false, library: true });
    expect(record.recordView(base, said, null, false).library).toBe(false);
    expect(record.recordView(base, "", null, true).library).toBe(false);
    expect(record.recordView({ ...base, recording: { state: "on", name: "x", steps: 0, actor: "person", tabId: 5 } }, said, null, true).library).toBe(false);
    // With checks proposed at the same Stop: the boxes and the link, both.
    expect(record.recordView(base, said, { name: "a", checks: [{ n: 1, text: "status bar says saved" }] }, true)).toMatchObject({ library: true, button: { action: "accept" }, checks: [{ n: 1 }] });
  });

  test("the panel sends the name with Start and opens the library through the extension", () => {
    const panel = readFileSync(resolve(ext, "panel.js"), "utf8");
    expect(panel).toContain("recordView(s, recordSaid, recordProposed, recordLibrary)");
    expect(panel).toContain('send({ cmd: "record", action, tabId: activeTabId, ...(name ? { name } : {}) })');
    expect(panel).toContain('send({ cmd: "openLibrary" })');
    const html = readFileSync(resolve(ext, "panel.html"), "utf8");
    expect(html).toContain('id="record-name"');
    expect(html).toContain('maxlength="80"');
    expect(html).toContain('id="record-library"');
  });
});

describe("the library page the extension opens", () => {
  test("only a local file named library.html", () => {
    expect(libraryUrl("file:///home/u/.local/state/sap-ui-automation/library.html")).toBe("file:///home/u/.local/state/sap-ui-automation/library.html");
    expect(libraryUrl("file:///C:/Users/u/AppData/Local/sap-ui-automation/library.html")).toBe("file:///C:/Users/u/AppData/Local/sap-ui-automation/library.html");
    for (const u of ["https://evil.example/library.html", "file:///etc/passwd", "file:///x/library.html?x=1", "file://host/share/library.html", "javascript:alert(1)//library.html", 7, undefined])
      expect(libraryUrl(u)).toBe("");
  });
});

describe("the server's answer to Stop", () => {
  const recorder = (file: string) => ({ current: { name: "by hand", recorded: { actor: "person" }, steps: [{}, {}] }, file });
  const controls = { stop: async () => ({ content: [{ type: "text", text: "Saved." }] }) };

  test("names the library page the writer made for the recording's folder", async () => {
    const folders: string[] = [];
    const stop = panelRecorder({ target: async () => ({}) as never }, recorder("/rec/sap-tests/by-hand.saptest.json") as never, controls as never, async (folder) => {
      folders.push(folder);
      return "file:///state/library.html";
    });
    expect(await stop({ action: "stop" })).toEqual({ state: "off", name: "by hand", steps: 2, message: "Saved 2 steps to /rec/sap-tests/by-hand.saptest.json.", library: "file:///state/library.html" });
    expect(folders).toEqual(["/rec/sap-tests"]);
  });

  test("SAP_MASK_FIELDS: a hidden value is not in what the panel shows, and the link stays", async () => {
    setMasker(new Masker(["customer"]));
    try {
      masker().learn("CUST-7781-X");
      const t = { current: { name: "for CUST-7781-X", recorded: { actor: "person" }, steps: [{}], proposed: [] }, file: "/rec/a.saptest.json" };
      const stop = panelRecorder({ target: async () => ({}) as never }, t as never, controls as never, async () => "file:///state/library.html");
      const r = await stop({ action: "stop" });
      expect(r).toMatchObject({ name: "for [masked]", library: "file:///state/library.html" });
    } finally {
      resetMasker();
    }
  });

  test("no writer, or one that fails: no link, the recording is still saved", async () => {
    const none = panelRecorder({ target: async () => ({}) as never }, recorder("/rec/a.saptest.json") as never, controls as never);
    expect((await none({ action: "stop" })).library).toBeUndefined();
    const failing = panelRecorder({ target: async () => ({}) as never }, recorder("/rec/a.saptest.json") as never, controls as never, async () => {
      throw new Error("disk full");
    });
    expect(await failing({ action: "stop" })).toMatchObject({ state: "off", message: "Saved 2 steps to /rec/a.saptest.json." });
  });

  test("the page lists the recording, in the state folder, not the recordings folder", async () => {
    const dir = await tmp("sap-lib-rec-");
    const state = await tmp("sap-lib-state-");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "va03-by-hand.saptest.json"), JSON.stringify({ format: FORMAT, name: "VA03 by hand", recorded: { at: "2026-12-21T10:00:00Z", surface: "webgui", actor: "person" }, start: {}, variables: {}, steps: [{ action: { do: "okcode", value: "/nVA03" } }] }));
    const url = await libraryWriter(state)(dir);
    expect(url).toBe(pathToFileURL(join(state, "library.html")).href);
    expect(libraryUrl(url)).toBe(url);
    expect(await readFile(join(state, "library.html"), "utf8")).toContain("VA03 by hand");
    expect((await writeLibrary(dir, state)).count).toBe(1);
  });
});
