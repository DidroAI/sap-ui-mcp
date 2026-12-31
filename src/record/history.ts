import { createHash } from "node:crypto";
import type { NormalizedAction } from "../guard/action.js";
import type { screenOf } from "../mcp/structured.js";

export interface HistoryEntry {
  action: NormalizedAction;
  outcome: ReturnType<typeof screenOf> | { error: string } | { note: string };
}

export type History = (session: string) => Promise<readonly HistoryEntry[]>;

/** The exact session actions a draft or a provenance attachment refers to. */
export function selectedHistory(session: string, recent: readonly HistoryEntry[], lastSteps: number) {
  if (recent.length < lastSteps) throw new Error(`Only ${recent.length} recent actions are available in this session. Choose a shorter draft.`);
  const entries = recent.slice(-lastSteps);
  const actions = entries.filter(e => !("error" in e.outcome)).map(e => e.action);
  const digest = createHash("sha256").update(JSON.stringify({ session, entries })).digest("hex");
  return { session, actions, entries, digest };
}
