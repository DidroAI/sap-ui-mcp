/**
 * The extension's Start/Stop recording button (extension/PROTOCOL.md, "Requests from the extension"): a person
 * recording on the tab's session, through the same code as sap_record watch and stop (tools.ts). A recording
 * only reads: it never acts on SAP, so it changes nothing the guard decides.
 */
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { PanelRecordRequest, PanelRecordResult } from "../surfaces/browser/extension/relay.js";
import { masker } from "../mask/mask.js";
import type { Registry } from "../session/registry.js";
import { proposalText } from "../record/propose.js";
import type { Recorder } from "../record/recorder.js";
import type { RecordControls } from "./record-tools.js";

const said = (r: CallToolResult): string =>
  r.content
    .map((c) => (c.type === "text" ? c.text : ""))
    .join("\n")
    .trim();

const SURFACE_NAME: Record<string, string> = { fiori: "Fiori", sapgui: "SAP GUI for Windows", webdynpro: "Web Dynpro" };

/** Writes the library page of a recordings folder; its file:// URL. */
export type LibraryWriter = (folder: string) => Promise<string>;

/** The library page in the state folder `state` (`<state>/library.html`), as `sap-ui-automation library` writes it. */
export const libraryWriter =
  (state: string): LibraryWriter =>
  async (folder) => {
    const { writeLibrary } = await import("../cli/library.js");
    return pathToFileURL((await writeLibrary(folder, state)).page).href;
  };

/** Answers the side panel's Start, Stop and Add checks. Errors say what to do instead. `library`: none, no link after Stop. */
export function panelRecorder(registry: Pick<Registry, "target">, recorder: Recorder, controls: RecordControls, library?: LibraryWriter): (req: PanelRecordRequest) => Promise<PanelRecordResult> {
  const answer = async (req: PanelRecordRequest): Promise<PanelRecordResult> => {
    if (req.action === "stop") {
      const t = recorder.current;
      if (!t) throw new Error("No recording is on.");
      if (t.recorded.actor !== "person") throw new Error(`The agent is recording "${t.name}". The agent stops its own recording.`);
      const path = recorder.file;
      const r = await controls.stop();
      if (r.isError) throw new Error(said(r));
      const saved = `Saved ${t.steps.length} step${t.steps.length === 1 ? "" : "s"} to ${path ?? t.name}.`;
      // The library page, written again so that it lists this recording: the panel links it. None when it fails.
      const page = path && library ? await library(dirname(path)).catch(() => undefined) : undefined;
      const lib = page ? { library: page } : {};
      // The checks proposed at Stop (propose.ts), as the file holds them.
      const proposed = (t.proposed ?? []).map((p, i) => ({ n: i + 1, text: proposalText(p) }));
      if (!proposed.length) return { state: "off", name: t.name, steps: t.steps.length, message: saved, ...lib };
      return { state: "off", name: t.name, steps: t.steps.length, message: `${saved} Tick the checks the test should verify, then Add checks.`, proposed, ...lib };
    }
    if (req.action === "accept") {
      const message = await recorder.accept(req.name, req.accept);
      const t = await recorder.load(req.name);
      return { state: recorder.recording ? "on" : "off", name: t.name, steps: t.steps.length, message: message.split("\n")[0] ?? message };
    }
    const info = await registry.target(req.session);
    if (info.surface !== "webgui" && info.surface !== "fiori") throw new Error(`Not yet: recording works in Web GUI and Fiori tabs only. This tab is ${SURFACE_NAME[info.surface] ?? info.surface}.`);
    const r = await controls.watch(req.session, req.name);
    if (r.isError) throw new Error(said(r));
    const t = recorder.current;
    const how = info.surface === "fiori" ? "Work in this tab as usual: open the app from the launchpad, or start in it." : "Do the transaction in this tab, starting with /n and the transaction code.";
    return { state: "on", name: t?.name ?? req.name ?? "", steps: t?.steps.length ?? 0, message: `Recording. ${how} Press Stop when you are done.` };
  };
  // SAP_MASK_FIELDS: the panel shows what the answers show (mask/mask.ts); the library's link stays.
  return async (req) => {
    const r = await answer(req);
    return masker().on ? { ...masker().json(r), ...(r.library ? { library: r.library } : {}) } : r;
  };
}
