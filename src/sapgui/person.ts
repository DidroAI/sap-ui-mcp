/**
 * Recording a person in SAP GUI: SAP GUI's own recorder, turned on and off by the host (ps/host-lib.ps1
 * record-start, record-stop), and its script imported at stop (record/import-vbs.ts). SAP gets nothing from it.
 *
 * The script is a file in the user's profile that holds whatever was typed, a password too. The host deletes it at
 * stop on every path, when it ends, and at its next start when it was killed. Here its text goes to the import and
 * nowhere else: no error, answer or log repeats any of it.
 *
 * SAP GUI ends a recording when the host that started it is gone: the recording is lost then (RecordingLost).
 */
import { type ObservedStep, type PersonWatcher, RecordingLost, type Risk } from "../core/types.js";
import type { Step } from "../record/format.js";
import type { RecordStart, RecordStop } from "./facts.js";
import { HostError } from "./host.js";

type Ask = <T>(op: string, params?: Record<string, unknown>) => Promise<T>;

/** A cell of a classic list has no name, only its place: the text next to it, which could say "password", is not in the script. */
const LIST_CELL = /\/[a-z]+\[\d+,\d+\]$/i;

const leftText = (file: string) => `The raw script could not be deleted, and may hold what was typed, a password too: delete %APPDATA%\\SAP\\SAP GUI\\Scripts\\${file} yourself.`;

export async function watchSapGui(ask: Ask, explain: (e: unknown) => Error, look: () => Promise<string>, on: (step: ObservedStep) => void | Promise<void>): Promise<PersonWatcher> {
  // Loaded here and not at the top: record/ imports this folder. Before the recorder is on, so that stop cannot fail on it.
  const { importVbs, scriptText } = await import("../record/import-vbs.js");
  let file: string;
  try {
    file = (await ask<RecordStart>("record-start")).file;
  } catch (e) {
    // No answer: the host was stopped with its script perhaps on disk. Its successor deletes that when it starts.
    if (!(e instanceof HostError)) await ask("ping").catch(() => {});
    throw explain(e);
  }

  const end = async (): Promise<RecordStop> => {
    try {
      return await ask<RecordStop>("record-stop", { file });
    } catch (e) {
      // The session is busy, or stopped at a breakpoint: SAP GUI still records.
      if (e instanceof HostError && (e.code === "BUSY" || e.code === "STOPPED")) throw explain(e);
      // The host is gone, and the recording with it: the next one deletes the script.
      return ask<RecordStop>("record-stop", { file }).catch(() => ({ lost: true, left: true }));
    }
  };

  return {
    atStop: true,
    stop: async () => {
      const r = await end();
      const left = r.left ? ` ${leftText(file)}` : "";
      if (r.lost) throw new RecordingLost(`the server's SAP GUI host (PowerShell) restarted while it was on, and SAP GUI ends a recording with the host that started it. Nothing was saved.${left}`);
      let steps: Step[] | undefined;
      try {
        if (r.vbs !== undefined) steps = importVbs(scriptText(Buffer.from(r.vbs, "base64")), { name: "recorded", at: "", recorded: true }).test.steps;
      } catch {
        // Not said why: the reason could repeat a line of the script.
      }
      if (!steps) throw new RecordingLost(`SAP GUI's script could not be read. Nothing was saved.${left}`);
      // The screen the last step led to: what checks are proposed from. None when the session was closed, or when SAP
      // GUI's recorder was stopped before: what was done since is not in the script, and the screen may come from that.
      const after = r.early ? undefined : await look().catch(() => undefined);
      for (const [i, s] of steps.entries())
        await on({
          ...(s.action ? { action: s.action as ObservedStep["action"] & object } : { unmapped: s.unmapped ?? "a step" }),
          ...(s.note ? { note: s.note } : {}),
          ...(s.risk ? { risk: s.risk as Risk } : {}),
          unlabelled: true,
          ...(s.action?.do === "set" && LIST_CELL.test(String(s.action.id)) ? { password: true } : {}),
          ...(i === steps.length - 1 && after !== undefined ? { after } : {}),
        });
      const said = [r.early ? "SAP GUI's recorder had already been stopped, or its session closed: the steps are those until then, and no check is proposed." : "", left.trim()].filter(Boolean).join(" ");
      return said || undefined;
    },
  };
}
