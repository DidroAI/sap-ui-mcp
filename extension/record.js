// The Start/Stop recording button: what the server's "recording" note means, and what the side
// panel shows of it. Plain functions, so that tests run them without Chrome (PROTOCOL.md, "Recording").

export const RECORDING_OFF = "Your organization turned recording off.";
export const SERVER_TOO_OLD = "Update sap-ui-automation to record from here: the version your agent app runs is too old. Then restart your agent app.";

// The server's {type:"recording", state, name, steps, actor, tabId?} note, checked: null when no
// recording is on, or when the note is not one.
export function recordingOf(m) {
  if (!m || m.type !== "recording" || m.state !== "on") return null;
  return {
    state: "on",
    name: typeof m.name === "string" ? m.name.slice(0, 120) : "",
    steps: Number.isInteger(m.steps) && m.steps >= 0 ? m.steps : 0,
    actor: m.actor === "agent" ? "agent" : "person",
    tabId: Number.isInteger(m.tabId) ? m.tabId : null,
  };
}

const steps = (n) => `${n} step${n === 1 ? "" : "s"}`;

// The checks the server proposed at Stop ({name, proposed: [{n, text}]}, a Stop or accept reply), checked:
// null when there are none.
export function proposedOf(r) {
  if (!r || typeof r.name !== "string" || !r.name || !Array.isArray(r.proposed)) return null;
  const checks = r.proposed
    .filter((c) => c && Number.isInteger(c.n) && c.n > 0 && typeof c.text === "string")
    .slice(0, 20)
    .map((c) => ({ n: c.n, text: c.text.slice(0, 300) }));
  return checks.length ? { name: r.name.slice(0, 120), checks } : null;
}

// What the panel's recording box shows for the panel state `s` (background.js panelState).
// `said`: the last answer to Start or Stop, shown until the next one, but never over a recording that
// runs (the agent may have started it since).
// `proposed`: the checks proposed at the last Stop (proposedOf), shown with a box each until added or skipped.
// `library`: Stop gave the library page that lists the recording.
// Returns { hidden, on, title, detail, button: { label, action, disabled } | null, checks?, skip?, name, library }:
// `name` shows the field that names the recording, `library` the link to the library page.
export function recordView(s, said = "", proposed = null, library = false) {
  const v = recordBox(s, said, proposed);
  return { ...v, name: !!v.button && v.button.action === "start" && !v.button.disabled, library: !!library && !!said && !v.on && !v.hidden };
}

function recordBox(s, said, proposed) {
  const r = s && s.recording;
  const tab = s && s.currentTab;
  const connected = !!s && s.status === "connected";
  if (r && r.state === "on") {
    if (r.actor === "agent") return { hidden: false, on: true, title: "The agent is recording", detail: `${r.name}: ${steps(r.steps)}. The agent stops it.`, button: null };
    const here = !tab || r.tabId === null || r.tabId === tab.tabId;
    return {
      hidden: false,
      on: true,
      title: `Recording: ${steps(r.steps)}`,
      detail: `${r.name}. ${here ? "Work in this tab as usual. Each step is saved as you go." : "In another tab."}`,
      button: { label: "Stop recording", action: "stop", disabled: false },
    };
  }
  // After Stop: the proposed checks, on any tab, as the answer they came with.
  if (proposed && proposed.checks.length)
    return { hidden: false, on: false, title: "Recording saved", detail: said, button: { label: "Add checks", action: "accept", disabled: false }, checks: proposed.checks, skip: true };
  // Nothing to record here: a tab that is not a shared SAP system.
  if (!tab || !tab.shared || !tab.system) return said ? { hidden: false, on: false, title: "Recording saved", detail: said, button: null } : { hidden: true, on: false, title: "", detail: "", button: null };
  const title = "Record what you do";
  if (s.recordingDisabled) return { hidden: false, on: false, title, detail: RECORDING_OFF, button: null };
  const start = (disabled) => ({ label: "Start recording", action: "start", disabled });
  if (tab.kind === "fiori") return { hidden: false, on: false, title, detail: "Not yet: recording works in Web GUI only.", button: start(true) };
  if (!connected) return { hidden: false, on: false, title, detail: "Start your agent app first: it saves the recording.", button: start(true) };
  if (s.serverRecords !== true) return { hidden: false, on: false, title, detail: SERVER_TOO_OLD, button: start(true) };
  return { hidden: false, on: false, title, detail: said || "Do a transaction by hand. It becomes a test you can replay. Passwords are never recorded.", button: start(false) };
}
