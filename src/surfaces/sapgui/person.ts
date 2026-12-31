/**
 * Recording a person in SAP GUI: SAP GUI's own recorder, turned on and off by the host (ps/host-lib.ps1
 * record-start, record-stop), and its script imported at stop (record/import-vbs.ts). SAP gets nothing from it.
 *
 * The script is a file in the user's profile that holds whatever was typed, a password too. The host deletes it at
 * stop on every path, when it ends, and at its next start when it was killed. Here its text goes to the import and
 * nowhere else: no error, answer or log repeats any of it.
 *
 * SAP GUI ends a recording when the host that started it is gone: the recording is lost then (RecordingLost). So
 * each recording has a host of its own (driver.ts watchPerson), which `ask` reaches and nothing else is sent to.
 *
 * SAP GUI records one window, the session it was started in: what is done in another (/o<transaction>, System >
 * Create Session) is in no script. Stop says so and names the window (SAP-67 S): nothing polls SAP GUI meanwhile.
 */
import { type ObservedStep, type PersonWatcher, RecordingLost, type Risk } from "../../core/types.js";
import type { Step } from "../../view/format.js";
import { masker } from "../../mask/mask.js";
import type { RecordStart, RecordStop, SessionFacts, SessionsFacts } from "./facts.js";
import { HostError } from "./host.js";

type Ask = <T>(op: string, params?: Record<string, unknown>) => Promise<T>;

/** A cell of a classic list has no name, only its place: the text next to it, which could say "password", is not in the script. */
const LIST_CELL = /\/[a-z]+\[\d+,\d+\]$/i;

/** A command that opens another window: /o and a transaction. */
const OTHER_WINDOW = /^\/o\S/i;

/** The sessions open now, by id; undefined when the host cannot say. */
async function sessionsNow(ask: Ask): Promise<Map<string, SessionFacts> | undefined> {
  const f = await ask<SessionsFacts>("sessions").catch(() => undefined);
  return f && new Map(f.connections.flatMap((c) => c.sessions.map((x) => [x.id, x] as const)));
}

/**
 * A window as the person knows it: its title, then its session and transaction. Not its title with SAP_MASK_FIELDS
 * set: the masker never read that window, so a listed value in its title could not be hidden.
 */
function windowName(x: SessionFacts): string {
  const where = x.id.replace(/^\/app\/(?:con\[0\]\/)?/, "");
  const title = masker().on ? "" : (x.windows?.find((w) => w.id === "wnd[0]")?.title ?? "").trim();
  return title ? `"${title}" (${[where, x.transaction].filter(Boolean).join(", ")})` : x.transaction ? `${where} (${x.transaction})` : where;
}

/** What stop says when work may have been done in another window, which SAP GUI's recorder does not see. */
function otherWindows(opened: SessionFacts[], by: { n: number; value: string }[]): string | undefined {
  if (!opened.length && !by.length) return undefined;
  const steps = by.map((x) => `${x.n} (${x.value})`).join(", ");
  const s = by.length > 1 ? "s" : "";
  const what = opened.length
    ? `${opened.length > 1 ? "other SAP GUI windows" : "another SAP GUI window"}, ${opened.map(windowName).join(", ")}, opened ${by.length ? `by step${s} ${steps}` : "during the recording"}`
    : `the window${s} opened by step${s} ${steps}`;
  return `Not recorded: what was done in ${what}. SAP GUI's recorder writes down only the window it was started in: do that part there, with /n<transaction> rather than /o<transaction>.`;
}

const leftText = (file: string) => `The raw script could not be deleted, and may hold what was typed, a password too: delete %APPDATA%\\SAP\\SAP GUI\\Scripts\\${file} yourself.`;

/** `over`: SAP GUI's recorder is off, after a stop (its host may be closed then). */
export async function watchSapGui(ask: Ask, explain: (e: unknown) => Error, look: () => Promise<string>, on: (step: ObservedStep) => void | Promise<void>, over: () => Promise<void> = async () => {}): Promise<PersonWatcher> {
  // Loaded here and not at the top: record/ imports this folder. Before the recorder is on, so that stop cannot fail on it.
  const { importVbs, scriptText } = await import("../../record/import-vbs.js");
  // The windows open before: one opened since is one the recorder does not see.
  const before = await sessionsNow(ask);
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
      try {
        return await read(r);
      } finally {
        await over();
      }
    },
  };

  async function read(r: RecordStop): Promise<string | undefined> {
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
    const now = before && (await sessionsNow(ask));
    const opened = now ? [...now.values()].filter((x) => !before?.has(x.id)) : [];
    const by = steps.flatMap((s, i) => (s.action?.do === "okcode" && OTHER_WINDOW.test(String(s.action.value)) ? [{ n: i + 1, value: String(s.action.value) }] : []));
    for (const [i, s] of steps.entries()) {
      const note = [s.note, by.some((x) => x.n === i + 1) ? "opened another window: what was done there is not in this recording" : ""].filter(Boolean).join(". ");
      await on({
        ...(s.action ? { action: s.action as ObservedStep["action"] & object } : { unmapped: s.unmapped ?? "a step" }),
        ...(note ? { note } : {}),
        ...(s.risk ? { risk: s.risk as Risk } : {}),
        unlabelled: true,
        ...(s.action?.do === "set" && LIST_CELL.test(String(s.action.id)) ? { password: true } : {}),
        ...(i === steps.length - 1 && after !== undefined ? { after } : {}),
      });
    }
    const said = [r.early ? "SAP GUI's recorder had already been stopped, or its session closed: the steps are those until then, and no check is proposed." : "", otherWindows(opened, by) ?? "", left.trim()].filter(Boolean).join(" ");
    return said || undefined;
  }
}
