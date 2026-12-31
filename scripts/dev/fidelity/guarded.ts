/**
 * Every action of the audit runners goes through the product guard, as
 * sap_act does it: normalise, assess on the surface, decide under
 * SAP_WRITE=off, then act on the control that was judged. `assertSafeAction`
 * (corpus.ts) stays as a second check before this.
 */
import { normalizeAction } from "../../../src/guard/action.js";
import { asJudged, decide, type Policy, policyFromEnv } from "../../../src/guard/guard.js";
import type { Driver } from "../../../src/core/types.js";
import type { AuditAction } from "./types.js";

/** Writes off whatever the environment says: the harness never writes. */
export const AUDIT_POLICY: Policy = policyFromEnv({ SAP_WRITE: "off" });

/** Runs one audit action under the guard; throws with the refusal when the guard says no. */
export async function guardedAct(driver: Driver, step: AuditAction, policy: Policy = AUDIT_POLICY): Promise<string> {
  const action = normalizeAction(step);
  const assessment = await driver.assess(action);
  const verdict = decide(policy, action, assessment);
  if (!verdict.run) throw new Error(`guard refused ${JSON.stringify(step)}: ${verdict.refused}`);
  return driver.act(asJudged(action, assessment));
}
