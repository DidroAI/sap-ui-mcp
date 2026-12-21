/**
 * The per-session state of the server (src/session-state.ts): what is forgotten together when a session id
 * is seen with another logon. A refused write is part of it: the next refusal on the new session is said whole.
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/core/action.js";
import { SessionState } from "../../src/session-state.js";

describe("SessionState", () => {
  test("forget drops every fact kept for the id, but its logon, and leaves other ids alone", () => {
    const s = new SessionState();
    for (const id of ["ses[0]", "ses[1]"]) {
      s.logons.set(id, "ECC/800/USER");
      s.history.set(id, [{ action: normalizeAction({ do: "key", key: 0 }), outcome: { note: "ok" } }]);
      s.actShown.set(id, "fingerprint");
      s.notations.set(id, { sign: ",", from: "screen" });
      s.settingsAsked.add(id);
      s.numbersSaid.set(id, "NUMBERS");
      s.writeRefused.add(id);
    }
    s.forget("ses[0]");
    expect(s.logons.get("ses[0]")).toBe("ECC/800/USER");
    for (const m of [s.history, s.actShown, s.notations, s.numbersSaid]) expect(m.has("ses[0]")).toBe(false);
    expect(s.settingsAsked.has("ses[0]")).toBe(false);
    expect(s.writeRefused.has("ses[0]")).toBe(false);
    for (const m of [s.logons, s.history, s.actShown, s.notations, s.numbersSaid]) expect(m.has("ses[1]")).toBe(true);
    expect(s.settingsAsked.has("ses[1]")).toBe(true);
    expect(s.writeRefused.has("ses[1]")).toBe(true);
  });
});
