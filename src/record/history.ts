import { createHash } from "node:crypto";
import type { NormalizedAction } from "../core/action.js";

/** The exact session actions a draft or a provenance attachment refers to. */
export function selectedHistory(session: string, recent: readonly NormalizedAction[], lastSteps: number) {
  if (recent.length < lastSteps) throw new Error(`Only ${recent.length} recent actions are available in this session. Choose a shorter draft.`);
  const actions = recent.slice(-lastSteps);
  const digest = createHash("sha256").update(JSON.stringify({ session, actions })).digest("hex");
  return { session, actions, digest };
}
