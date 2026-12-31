/**
 * A screen that changed between the guard's judgement and the act (batch.ts `sinceJudged`), for callers with no agent
 * to look again: the SDK (sdk/session.ts) and a replay (record/replay/send.ts).
 */
import { asJudged, decide, type Policy, policyOn } from "../guard/guard.js";
import type { NormalizedAction } from "../guard/action.js";
import type { Assessment, Driver, SessionInfo } from "../core/types.js";
import { stillWorking } from "../view/screen.js";

/** A launchpad view with a Web GUI or Web Dynpro app in its frame (surfaces/fiori/frames.ts WEBGUI_MARK, WEBDYNPRO_MARK). */
const IN_FRAME = /^WEB(?:GUI|DYNPRO) FRAME\b/m;

/**
 * Where a Fiori view is: its app and page (the header's app, the PAGE line) and its popups (each POPUP line, with its
 * id and title). A field redrawn or a value come in leaves it; another page, a popup opened or closed does not.
 */
export function fioriPlace(view: string): string {
  const lines = view.split("\n");
  return [lines[0]?.split(/ {2}/)[1] ?? "", ...lines.filter((l) => l.startsWith("PAGE ") || l.startsWith("POPUP "))].join("\n");
}

/** What was judged, and on which view. */
export interface Judgement {
  driver: Driver;
  /** The policy as given, not yet on the session (guard.ts policyOn). */
  policy: Policy;
  info: SessionInfo;
  action: NormalizedAction;
  assessment: Assessment;
  /** The view judged, as `look` reads it. */
  judged: string;
  look: () => Promise<string>;
  /** Pause between the reads that wait for the page to hold still, in ms. Default: 250 ms. */
  pollMs?: number | undefined;
}

/** Judges the action again on the screen as it is. The new assessment when the guard lets it run there too, on the same control, with no more risk; undefined: refused. */
export async function runsToo({ driver, policy, info, action, assessment }: Judgement): Promise<Assessment | undefined> {
  // The session as it is now: its system says the write setting (SAP_WRITE_SYSTEMS).
  const now = policyOn(policy, await driver.refresh());
  if (now.write !== policyOn(policy, info).write) return undefined;
  const again = await driver.assess(action, { writes: now.write });
  const rank = { read: 0, navigate: 1, commit: 2 } as const;
  if (rank[again.risk] > rank[assessment.risk] || !decide(now, action, again).run) return undefined;
  return JSON.stringify(asJudged(action, again)) === JSON.stringify(asJudged(action, assessment)) ? again : undefined;
}

/**
 * A Fiori page that changed after the judgement on the same page (the same app page, the same popups): the late
 * answer to the step before (SAP-207: MD-01's Create Organization dialog redrew a field from an OData request the
 * app sent after the wait had ended). The action is judged again, once, on a read that holds still, and runs only
 * if the guard lets it run there too, on the same control, with no more risk. The new view, or undefined: refused.
 * Not on the other surfaces, nor on a Web GUI or Web Dynpro app in the launchpad (its WEBGUI FRAME or
 * WEBDYNPRO FRAME line; the PAGE line stays while its dynpro or popup changes): there the same dynpro can come back
 * with F8 as Post.
 */
export async function judgedAgain(j: Judgement, now: string): Promise<string | undefined> {
  if (j.info.surface !== "fiori" || IN_FRAME.test(j.judged) || IN_FRAME.test(now) || fioriPlace(j.judged) !== fioriPlace(now)) return undefined;
  let view = now;
  for (let i = 0; i < 8; i++) {
    await new Promise((r) => setTimeout(r, j.pollMs ?? 250));
    const next = await j.look();
    if (next === view) break;
    view = next;
    if (i === 7) return undefined;
  }
  if (stillWorking(view) || IN_FRAME.test(view) || fioriPlace(j.judged) !== fioriPlace(view)) return undefined;
  return (await runsToo(j)) ? view : undefined;
}
