/**
 * SAP GUI scripting, as a VBScript file in the style of SAP GUI's own
 * recorder ("Script Recording and Playback"): `session.findById(...)` calls
 * on the same ids. Run it from SAP GUI's playback, or with
 * `cscript //nologo test.vbs /order:19097` (variables are named arguments).
 *
 * A Web GUI recording exports too: Web GUI carries the same scripting ids.
 * A Fiori recording does not (no scripting ids).
 *
 * Beyond the recorder's style, the script checks what the replay checks:
 * no error in the status bar, the recorded screen, and the marked checks.
 * It stops at the first failure with exit code 1.
 */
import { vkeyNumber as sapguiVkey } from "../../core/sapgui-keys.js";
import { tickOf } from "../../core/tick.js";
import type { Capture, Check, SapTest, Step } from "../../view/format.js";
import { hiddenCells, hiddenCellsError } from "../rows.js";
import { doing, human, oneLine, refuseUnmapped } from "./words.js";

const VAR = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

/**
 * Text as one VBScript string literal, variables not read: `"say ""hi"""`. A VBScript string ends at a line
 * break, so control characters and line separators are written as `ChrW(n)`: the value stays, on one line.
 */
export function vbsText(text: string): string {
  return `"${text.replace(/"/g, '""').replace(/[\x00-\x1f\x7f\x85\u2028\u2029]/g, (c) => `" & ChrW(${c.charCodeAt(0)}) & "`)}"`;
}

/**
 * A VBScript string expression: `"Order " & v_order & " saved"`. Only the names in `known` (the test's
 * variables and the values captured so far) are read; any other `${...}` stays text.
 */
export function vbsString(text: string, known: ReadonlySet<string>): string {
  const parts: string[] = [];
  let at = 0;
  for (const m of text.matchAll(VAR)) {
    if (!known.has(m[1] as string)) continue;
    if (m.index > at) parts.push(vbsText(text.slice(at, m.index)));
    parts.push(`v_${m[1]}`);
    at = m.index + m[0].length;
  }
  if (at < text.length || !parts.length) parts.push(vbsText(text.slice(at)));
  return parts.join(" & ");
}

const NONE: ReadonlySet<string> = new Set();
const find = (id: string, known: ReadonlySet<string> = NONE) => `session.findById(${vbsString(id, known)})`;

/**
 * A key as an SAP virtual key number: the number SAP GUI sends for it (core/sapgui-keys.ts, the key that was recorded),
 * so every key a SAP GUI recording holds is sent again ("PageDown", "Control+f", "escape", "8").
 */
export const vkeyNumber = sapguiVkey;

function fullId(s: Step): string | undefined {
  const id = s.target?.id ?? (typeof s.action?.id === "string" ? s.action.id : undefined);
  return id?.startsWith("wnd[") ? id : undefined;
}

/** `Array("VBELN", "POSNR"), Array("4711", "10")`: a row's key cells as RowOf takes them. */
const keyArrays = (key: Record<string, string>, known: ReadonlySet<string>) =>
  `Array(${Object.keys(key).map((k) => vbsText(k)).join(", ")}), Array(${Object.values(key).map((v) => vbsString(v, known)).join(", ")})`;

/** A grid of SAP GUI (an ALV shell), whose rows RowOf reads by GetCellValue; a table control's cell is not one. */
const isShell = (id: string) => /\/shell$/.test(id);

function actionLines(s: Step, known: ReadonlySet<string>, n = 0): string[] {
  const a = s.action;
  if (!a) return [];
  // A row of an ALV grid named by its cells: found by them (RowOf), not by its recorded number.
  const id0 = fullId(s);
  if (s.row && id0 && isShell(id0) && s.row.table === id0 && (a.do === "grid" || a.do === "select" || a.do === "set")) {
    // A cell the recording does not keep names no row: the replay's error, not a search for "[masked]".
    const hidden = hiddenCells(s.row.key);
    if (hidden.length) return [`Fail ${n}, ${vbsText(hiddenCellsError(hidden))}`];
    const o = find(id0, known);
    const row = `RowOf(${n}, ${o}, ${keyArrays(s.row.key, known)})`;
    const col = vbsString(String(a.col ?? ""), known);
    if (a.do === "select") return [`${o}.selectedRows = CStr(${row})`];
    if (a.do === "set") return [`${o}.modifyCell ${row}, ${col}, ${vbsString(String(a.value ?? ""), known)}`];
    const cell = `${o}.setCurrentCell ${row}, ${col}`;
    if (a.how === "cell") return [cell];
    if (a.how === "context") return [cell, `${o}.contextMenu`];
    return [cell, a.how === "select" ? `${o}.selectedRows = CStr(${o}.currentCellRow)` : `${o}.doubleClickCurrentCell`];
  }
  // "row" counts in the whole table and goes before the row in the id: that cell may not be on the screen.
  if (typeof a.row === "number" && /\[\d+,\d+\]$/.test(id0 ?? String(a.id ?? ""))) return [oneLine(`' TODO: ${human(doing(s))}: it is on row ${a.row} of the whole table, which this script does not scroll to. Replay the recording with sap-ui-automation, or write the step by hand`)];
  // A classic list's line by "row": the server finds its cell, scrolling to it (surfaces/sapgui/list.ts); a script has only cell ids.
  if (typeof a.row === "number" && /\/usr$/.test(id0 ?? String(a.id ?? ""))) return [oneLine(`' TODO: ${human(doing(s))}: it is on row ${a.row} of the list, whose cell this script cannot name. Replay the recording with sap-ui-automation, or write the step by hand with the cell's id (lbl[col,row] on the screen)`)];
  if (s.row) return [oneLine(`' The recording names this row by its cells (${Object.entries(s.row.key).map(([k, v]) => `${k}=${v}`).join(", ")}); this script acts on the row where it was when recorded.`), ...actionLines({ ...s, row: undefined }, known, n)];
  if (a.do === "okcode") return [`${find("wnd[0]/tbar[0]/okcd")}.text = ${vbsString(String(a.value ?? ""), known)}`, `${find("wnd[0]")}.sendVKey 0`];
  if (a.do === "key") {
    const n = vkeyNumber(a.key);
    return n === undefined ? [oneLine(`' TODO: the key ${String(a.key)} has no SAP virtual key number`)] : [`session.ActiveWindow.sendVKey ${n}`];
  }
  const id = fullId(s);
  if (!id) return [oneLine(`' TODO: step recorded with the short id "${String(a.id ?? "")}" and no full id: replace it with the control's full id (wnd[0]/usr/...)`)];
  const o = find(id, known);
  switch (a.do) {
    case "set":
      return [`${o}.text = ${vbsString(String(a.value ?? ""), known)}`];
    case "press":
      return [`${o}.press`];
    case "focus":
      return [`${o}.setFocus`];
    case "select": {
      // An entry of a grid's context menu: chosen on the grid, by its function code.
      const menu = /^(.*\/shell)\/mnu\/menu([^/]+)$/.exec(id);
      if (menu) return [`${find(menu[1] ?? "", known)}.selectContextMenuItem ${vbsString(menu[2] ?? "", known)}`];
      return [`${o}.select`];
    }
    case "check":
      return [`${o}.selected = ${tickOf(a.value) === false ? "False" : "True"}`];
    case "combo":
      return [`${o}.key = ${vbsString(String(a.key ?? a.value ?? ""), known)}`];
    case "f4":
      return [`${o}.setFocus`, "session.ActiveWindow.sendVKey 4"];
    case "dblclick":
      return [`${o}.setFocus`, "session.ActiveWindow.sendVKey 2"];
    case "tree": {
      // A node named by the texts from the top down to it: NodeAtPath walks down, expanding each node on the way.
      if (typeof a.path === "string" && a.path) {
        const path = vbsString(a.path, known);
        // Expanded on the way, the last node too when it is a folder (a leaf has nothing to expand), as the server does.
        if (a.how === "expand") return [`NodeAtPath ${o}, ${path}, True`];
        const at = `NodeAtPath(${o}, ${path}, False)`;
        if (a.how === "collapse") return [`${o}.collapseNode ${at}`];
        if (a.col) return [`${o}.${a.how === "select" ? "selectItem" : "doubleClickItem"} ${at}, ${vbsString(String(a.col), known)}`];
        return [`${o}.${a.how === "select" ? "selectNode" : "doubleClickNode"} ${at}`];
      }
      const node = vbsString(String(a.node ?? ""), known);
      const call = a.how === "expand" ? "expandNode" : a.how === "collapse" ? "collapseNode" : a.how === "select" ? "selectNode" : "doubleClickNode";
      return [`' Node keys are padded with spaces in some trees: NodeKey finds the real one.`, `${o}.${call} NodeKey(${o}, ${node})`];
    }
    case "grid": {
      // A column with no row: the column is selected (for the grid's Total, Sort and Filter), as SAP GUI records it.
      if (a.row === undefined && a.col !== undefined && String(a.col).trim() && (a.how === undefined || a.how === "select")) return [`${o}.selectColumn ${vbsString(String(a.col), known)}`];
      const cell = `${o}.setCurrentCell ${Number(a.row ?? 0)}, ${vbsString(String(a.col ?? ""), known)}`;
      // "cell" only puts the cursor on the cell.
      if (a.how === "cell") return [cell];
      if (a.how === "context") return [cell, `${o}.contextMenu`];
      return [cell, a.how === "select" ? `${o}.selectedRows = "${Number(a.row ?? 0)}"` : `${o}.doubleClickCurrentCell`];
    }
    case "toolbar": {
      const button = vbsString(String(a.button ?? ""), known);
      if (a.value === undefined || a.value === null || String(a.value).trim() === "") return [`${o}.pressToolbarButton ${button}`];
      // An entry of the button's menu: by its function code, or by its text (as the server's driver chooses it).
      const entry = String(a.value).trim();
      const byCode = /^[A-Z0-9&%_+\-=./*]+$/.test(entry);
      return [`${o}.pressToolbarContextButton ${button}`, `${o}.${byCode ? "selectContextMenuItem" : "selectContextMenuItemByText"} ${vbsString(entry, known)}`];
    }
    default:
      return [oneLine(`' TODO: "${a.do}" has no SAP GUI scripting equivalent`)];
  }
}

function actual(c: Check | Capture, known: ReadonlySet<string>, n = 0): string | undefined {
  const what = "check" in c ? c.check : c.from;
  if (what === "status") return `${find("wnd[0]/sbar")}.Text`;
  if (what === "statusType") return `${find("wnd[0]/sbar")}.MessageType`;
  const full = c.id?.startsWith("wnd[") ? c.id : undefined;
  if (what === "visible" && full) return `LCase(CStr(Not (session.findById(${vbsString(full, known)}, False) Is Nothing)))`;
  if (what === "editable" && full) return `LCase(CStr(${find(full, known)}.Changeable))`;
  if (what === "checked" && full) return `LCase(CStr(${find(full, known)}.Selected))`;
  if (what === "cell") return full && isShell(full) && "row" in c && c.row ? `${find(full, known)}.GetCellValue(RowOf(${n}, ${find(full, known)}, ${keyArrays(c.row, known)}), ${vbsString(c.col ?? "", known)})` : undefined;
  if (what === "title") return "session.ActiveWindow.Text";
  if (what === "transaction") return "session.Info.Transaction";
  if (what === "field" && c.id?.startsWith("wnd[")) return "type" in c && (c.type === "checkbox" || c.type === "radio") ? `LCase(CStr(${find(c.id, known)}.Selected))` : `${find(c.id, known)}.Text`;
  return undefined;
}

// SAP GUI's recorder starts its scripts with the window maximized; this one leaves the window as it is: SAP GUI keeps a
// window state a script set for the logons after it on that machine (SAP-67, U).
const HEADER = `If Not IsObject(application) Then
   Set SapGuiAuto  = GetObject("SAPGUI")
   Set application = SapGuiAuto.GetScriptingEngine
End If
If Not IsObject(connection) Then
   Set connection = application.Children(0)
End If
If Not IsObject(session) Then
   Set session    = connection.Children(0)
End If
If IsObject(WScript) Then
   WScript.ConnectObject session,     "on"
   WScript.ConnectObject application, "on"
End If

Function Var(name, default)
   Var = default
   If IsObject(WScript) Then
      If WScript.Arguments.Named.Exists(name) Then Var = WScript.Arguments.Named(name)
   End If
End Function

Sub Fail(n, why)
   message = "FAIL step " & n & ": " & why & " [" & session.Info.Transaction & " " & session.Info.Program & "/" & session.Info.ScreenNumber & "] status: " & session.findById("wnd[0]/sbar").Text
   If IsObject(WScript) Then
      WScript.Echo message
      WScript.Quit 1
   End If
   MsgBox message
   Err.Raise vbObjectError + 1, "sap test", message
End Sub

' After each step: no error in the status bar, and the recorded screen.
Sub Landed(n, program, screenNumber)
   t = session.findById("wnd[0]/sbar").MessageType
   If t = "E" Or t = "A" Then Fail n, "SAP reported an error"
   If program <> "" And (session.Info.Program <> program Or CStr(session.Info.ScreenNumber) <> screenNumber) Then Fail n, "landed on another screen, recorded " & program & "/" & screenNumber
End Sub

Sub Expect(n, what, actual, op, expected)
   ok = False
   If op = "equals" Then ok = (Trim(actual) = Trim(expected))
   If op = "contains" Then ok = (InStr(actual, expected) > 0)
   If op = "matches" Then
      Set re = New RegExp
      re.Pattern = expected
      ok = re.Test(actual)
   End If
   If Not ok Then Fail n, what & " is """ & actual & """, expected " & op & " """ & expected & """"
End Sub

Function Capture(n, actual, pattern)
   Capture = Trim(actual)
   If pattern <> "" Then
      Set re = New RegExp
      re.Pattern = pattern
      Set found = re.Execute(actual)
      If found.Count = 0 Then Fail n, "nothing to capture: """ & actual & """ does not match " & pattern
      If found(0).SubMatches.Count > 0 Then Capture = found(0).SubMatches(0) Else Capture = found(0).Value
   End If
   If Capture = "" Then Fail n, "nothing to capture"
End Function

Function NodeAtPath(tree, path, expandLast)
   ' Each text names a node under the one before (the first may name one lower down): its whole text, else the one
   ' node whose text starts with it, else the one whose text holds it, as the server matches. A node's text is its
   ' own, else its first item with a text (SPRO keeps it there). A node's key names it too.
   parent = ""
   steps = Split(path, " > ")
   For i = 0 To UBound(steps)
      found = PathStep(tree, parent, LCase(Trim(steps(i))), True)
      If found = "" And i = 0 Then found = PathStep(tree, parent, LCase(Trim(steps(i))), False)
      If found = "" Then Err.Raise vbObjectError + 1, , "no single tree node """ & steps(i) & """ on the path " & path
      If (i < UBound(steps) Or expandLast) And tree.IsFolder(found) Then
         If Not tree.IsFolderExpanded(found) Then tree.expandNode found
      End If
      parent = found
   Next
   NodeAtPath = parent
End Function

Function PathStep(tree, parent, want, under)
   PathStep = ""
   For m = 0 To 2
      hits = 0
      For Each k In tree.GetAllNodeKeys
         inside = (Not under)
         If under Then inside = (Trim(tree.GetParent(k)) = Trim(parent))
         If m = 0 And (inside Or parent = "") And KeyText(k) = KeyText(want) Then
            hits = hits + 1
            hit = k
         ElseIf inside Then
            t = LCase(NodeText(tree, k))
            If (m = 0 And t = want) Or (m = 1 And Left(t, Len(want)) = want) Or (m = 2 And InStr(t, want) > 0) Then
               hits = hits + 1
               hit = k
            End If
         End If
      Next
      ' The first step's key found below the top: a node there with that very text fits as well.
      If m = 0 And hits = 1 And under And parent = "" Then
         If Trim(tree.GetParent(hit)) <> "" Then
            For Each k In tree.GetAllNodeKeys
               If k <> hit And LCase(NodeText(tree, k)) = want Then hits = hits + 1
            Next
         End If
      End If
      If hits = 1 Then PathStep = hit
      If hits > 0 Then Exit Function
   Next
End Function

Function KeyText(k)
   KeyText = LCase(Trim(k))
   Do While InStr(KeyText, "  ") > 0
      KeyText = Replace(KeyText, "  ", " ")
   Loop
End Function

Function NodeText(tree, k)
   NodeText = Trim(tree.GetNodeTextByKey(k))
   If NodeText <> "" Then Exit Function
   On Error Resume Next
   For Each c In tree.GetColumnNames
      If NodeText = "" Then NodeText = Trim(tree.GetItemText(k, c))
   Next
   On Error GoTo 0
End Function

__ROWOF__Function NodeKey(tree, wanted)
   NodeKey = wanted
   For Each k In tree.GetAllNodeKeys
      If Trim(k) = Trim(wanted) Then NodeKey = k
   Next
End Function
`;

/** Finds the one row of an ALV grid whose cells are these: every row read (shown a page at a time, so it loads), none or several fails the step. */
const ROW_OF = `Function RowOf(n, grid, cols, vals)
   RowOf = -1
   hits = 0
   For i = 0 To grid.RowCount - 1
      If grid.VisibleRowCount > 0 Then
         If i Mod grid.VisibleRowCount = 0 Then grid.firstVisibleRow = i
      End If
      ok = True
      For k = 0 To UBound(cols)
         If Trim(grid.GetCellValue(i, cols(k))) <> Trim(vals(k)) Then ok = False
      Next
      If ok Then
         hits = hits + 1
         RowOf = i
      End If
   Next
   If hits <> 1 Then Fail n, hits & " rows of the grid have " & Join(cols, ", ") & " = " & Join(vals, ", ") & ", one expected"
End Function

`;

/** Does the script find a grid row by its cells? */
const usesRowOf = (test: SapTest) => test.steps.some((s) => (s.row && isShell(s.row.table)) || (s.expect ?? []).some((c) => c.check === "cell" && isShell(c.id ?? "")));

export function exportVbs(test: SapTest): string {
  refuseUnmapped(test);
  if (test.recorded.surface === "fiori") throw new Error("a Fiori recording has no SAP GUI scripting ids: it cannot become a SAP GUI script");
  if (test.recorded.surface === "webdynpro") throw new Error("a Web Dynpro recording has no SAP GUI scripting ids: it cannot become a SAP GUI script. Export it as sap-ts");
  if (test.recorded.method === "diag") throw new Error("a recording made through the DIAG method names controls by SAP field name, not by SAP GUI scripting id: it cannot become a SAP GUI script");
  const out: string[] = [
    `' ${oneLine(test.name)}`,
    ...(test.description ? [`' ${oneLine(test.description)}`] : []),
    oneLine(`' Generated by sap-ui-automation from a recording on ${test.recorded.surface}${test.recorded.system ? `, ${test.recorded.system}` : ""}${test.recorded.client ? `/${test.recorded.client}` : ""}, ${test.recorded.at}.`),
    `' Run in SAP GUI (Customize Local Layout > Script Recording and Playback), or:`,
    `'   cscript //nologo this.vbs${Object.keys(test.variables).map((k) => ` /${k}:<value>`).join("")}`,
    "",
    HEADER.replace("__ROWOF__", usesRowOf(test) ? ROW_OF : ""),
  ];
  const vars = Object.entries(test.variables);
  // The names a text may read: the variables, then each value once a step has captured it.
  const known = new Set(Object.keys(test.variables));
  if (vars.length)
    out.push(
      "' Test data: the defaults are the recorded values.",
      ...vars.map(([k, v]) => `v_${k} = Var(${vbsText(k)}, ${vbsText(v.value)})${v.description ? `  ' ${oneLine(v.description)}` : ""}`),
      // A secret is never in the recording: without it, the script would type "".
      ...vars.filter(([, v]) => v.secret).map(([k]) => `If v_${k} = "" Then Err.Raise vbObjectError + 1, , ${vbsText(`Give /${k}:<value>: the recording never keeps a secret.`)}`),
      "",
    );
  const first = test.steps[0]?.action;
  const t = test.start.transaction;
  if (!(first?.do === "okcode" && /^\/n\S/i.test(String(first.value ?? ""))) && t && !["SESSION_MANAGER", "SMEN", "S000"].includes(t.toUpperCase()))
    out.push(`' A clean start: the recording began in ${oneLine(t)}.`, `${find("wnd[0]/tbar[0]/okcd")}.text = ${vbsText(`/n${t}`)}`, `${find("wnd[0]")}.sendVKey 0`, "");
  test.steps.forEach((s, i) => {
    const n = i + 1;
    out.push(oneLine(`' ${n}. ${human(doing(s))}${s.note ? ` (${s.note})` : ""}`));
    out.push(...actionLines(s, known, n));
    if (s.action) out.push(`Landed ${n}, ${vbsText(s.after?.program ?? "")}, ${vbsText(s.after?.screen ?? "")}`);
    for (const c of s.capture ?? []) {
      const a = actual(c, known);
      out.push(a ? `v_${c.var} = Capture(${n}, ${a}, ${vbsString(c.pattern ?? "", known)})` : `' TODO: capture of \${${c.var}} needs the control's full id`);
      if (a) known.add(c.var);
    }
    for (const c of s.expect ?? []) {
      const hidden = c.check === "cell" && isShell(c.id ?? "") ? hiddenCells(c.row ?? {}) : [];
      if (hidden.length) {
        out.push(`Fail ${n}, ${vbsText(hiddenCellsError(hidden))}`);
        continue;
      }
      const a = actual(c, known, n);
      const name = c.check === "field" || c.check === "visible" || c.check === "editable" || c.check === "checked" ? `${c.label ?? c.id ?? "field"}${c.check === "field" ? "" : ` ${c.check}`}` : c.check === "cell" ? `column ${c.col ?? ""}` : c.check;
      out.push(a ? `Expect ${n}, ${vbsString(name, known)}, ${a}, ${vbsText(c.op)}, ${vbsString(c.value, known)}` : oneLine(`' TODO: check not exported (${c.check} ${c.op} "${c.value}"): SAP GUI scripting has no equivalent, or the id is not a full id`));
    }
    out.push("");
  });
  out.push(`If IsObject(WScript) Then WScript.Echo ${vbsText(`PASS ${test.name.replace(/"/g, "'")} (${test.steps.length} steps)`)}`);
  // A line that ends in " _" goes on on the next one, a comment too: recorded text never ends one.
  return `${out.join("\r\n").replace(/(?<!\r)\n/g, "\r\n").replace(/(\s_)(?=\r\n|$)/g, "$1.")}\r\n`;
}
