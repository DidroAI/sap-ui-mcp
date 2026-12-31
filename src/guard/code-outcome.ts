/**
 * What a function code sent in the command field did, as the screen shows it (GitHub #236). The server does not
 * know what a code means on a system (UER1 is a tab on one screen, a menu entry on another), so after a code alone
 * ran inside a transaction the answer says what changed: another screen, a popup, another tab, a message, or
 * nothing. Pure: it compares two views (the Web GUI and SAP GUI scripting views share this format).
 */

/** What of a view tells one screen from another. */
interface Mark {
  /** PROGRAM and SCREEN of the header. */
  dynpro: string;
  title: string;
  /** The topmost popup's title, when one is open. */
  popup?: string;
  /** The open tab of each tab strip, by its text. */
  tabs: string[];
  status: string;
}

const unquote = (s: string) => s.replace(/^"|"$/g, "");

function markOf(view: string): Mark {
  const lines = view.split("\n");
  const head = lines.find((l) => l.startsWith("TRANSACTION ")) ?? "";
  const dynpro = `${/\bPROGRAM (\S*)/.exec(head)?.[1] ?? ""} ${/\bSCREEN (\S*)/.exec(head)?.[1] ?? ""}`;
  let title = "";
  let popup: string | undefined;
  const tabs: string[] = [];
  let status = "";
  for (const line of lines) {
    const w = /^WINDOW wnd\[(\d+)\] {2}(".*")/.exec(line);
    if (w) {
      if (w[1] === "0") title = unquote(w[2] ?? "");
      else popup = unquote(w[2] ?? "");
      continue;
    }
    // One tab a line (SAP GUI's full view), or a strip's tabs on one line: "Sales {tabpT\01} (selected), Item overview {…}".
    const one = /^\S+ {2}tab {2}(.*) \(selected\)$/.exec(line);
    if (one?.[1]) tabs.push(one[1].trim());
    // Split at ", " and each part matched alone, anchored: one regex over the whole line backtracks on long lines (CodeQL).
    const strip = /^\S+ {2}tabs {2}(.*)$/.exec(line)?.[1];
    for (const part of strip ? strip.split(", ") : []) {
      const name = /^([^,{}]+) \{[^{}]*\} \(selected\)$/.exec(part)?.[1]?.trim();
      if (name) tabs.push(name);
    }
    const s = /^\S+ {2}status {2}(.*)$/.exec(line);
    if (s?.[1]) status = s[1].trim();
  }
  return { dynpro, title, ...(popup !== undefined ? { popup } : {}), tabs, status };
}

/**
 * `how` ("okcode UER1") and the views before and after it: one sentence on what SAP did, from the screen alone.
 * Empty when a view is missing.
 */
export function codeOutcome(how: string, before: string, after: string): string {
  if (!before || !after) return "";
  const b = markOf(before);
  const a = markOf(after);
  const said: string[] = [];
  if (a.popup !== undefined && a.popup !== b.popup) said.push(`SAP opened the popup "${a.popup}"`);
  else if (a.dynpro !== b.dynpro || a.title !== b.title) said.push(`SAP went to another screen, "${a.title}"`);
  else {
    const opened = a.tabs.filter((t) => !b.tabs.includes(t));
    if (opened.length) said.push(`SAP switched to the tab ${opened.map((t) => `"${t}"`).join(", ")}`);
  }
  if (a.status && a.status !== b.status) said.push(`the status bar says "${a.status}"`);
  const what = said.length ? said.join("; ") : "the screen is as it was";
  return `(${how} is a function code of this screen. What it did here: ${what}.)`;
}
