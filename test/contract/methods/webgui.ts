/**
 * Web GUI: the real Web GUI reader and actions (src/webgui) in a headless
 * Chrome, on synthetic pages with Web GUI's markup (lsdata, ct=..., SAP GUI
 * scripting ids) for the scenario's screens. A key or a button posts to the
 * fake SAP behind the page (`page.route`), with the values of the page's
 * fields; the page stays locked (`oLS.bLocked()`) until the answer, the next
 * screen, is drawn, as Web GUI does.
 *
 * Needs SAP_TEST_CHROME=<path to Chrome or Chromium>; without it the fixture says so and its tests are skipped.
 */
import { chromium, type Browser, type Page } from "playwright-core";
import type { Action, Driver, SessionInfo } from "../../../src/core/types.js";
import { webguiView } from "../../../src/webgui/index.js";
import { act, assess } from "../../../src/webgui/reader.js";
import { WebGuiSession } from "../../../src/webgui/session.js";
import type { MethodFixture, Opened } from "../contract.js";
import type { Field, Items, Place, Scenario } from "../scenario.js";

export const CHROME = process.env.SAP_TEST_CHROME;

/** A string for lsdata: quotes and spaces escaped as Web GUI writes them. */
const ls = (s: string) => `'${s.replace(/\\/g, "\\\\").replace(/'/g, "\\x27").replace(/ /g, "\\x20")}'`;
const html = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
const sid = (id: string, type: string, modal = 0) => `{ModalNo:${modal},SID:'${id}',Type:'${type}'}`;

let n = 0;
function field(f: Field, prefix: string, value = f.value): string {
  const k = `F${++n}`;
  const id = `wnd[0]/usr/${prefix}${f.name}`;
  return `<label id="L${k}" lsdata="{1:'${k}',3:${ls(f.label)},19:${sid(`wnd[0]/usr/lbl${f.name}`, "GuiLabel")}}">${html(f.label)}</label>
<input id="${k}" value="${html(value)}"${f.editable ? "" : " readonly"} lsdata="{0:'x',20:${sid(id, prefix === "ctxt" ? "GuiCTextField" : "GuiTextField")}}"><br>`;
}

/** A table control (ct STCS) with every row drawn. */
function tableControl(t: Items, name: string): string {
  const T = `wnd[0]/usr/tbl${name}`;
  const head = t.names.map((c, i) => `<th lsmatrixrowindex="0" lsmatrixcolindex="${i + 1}" lsdata="{17:${sid(`${T}/col${c}`, "GuiTableColumn")}}">${html(t.columns[i] ?? c)}</th>`).join("");
  const rows = t.rows
    .map(
      (row, r) =>
        `<tr><td subct="SC" lsmatrixrowindex="${r + 1}" lsmatrixcolindex="0" class="urSTSC"><div class="urBorderBox urSTSCOuterDiv urSTRowUnSelIcon urST4LbUnselIcon">&nbsp;</div></td>${row
          .map((v, c) => `<td><span class="lsField lsField--table lsField--readonly"><input readonly value="${html(v)}" lsdata="{0:'FREETEXT',20:${sid(`${T}/txt${t.names[c]}[${c},${r}]`, "GuiTextField")}}"></span></td>`)
          .join("")}</tr>`,
    )
    .join("");
  return `<table id="tbl${name}" ct="STCS" lsdata="{10:'MULTI',29:{ColumnIds:[${t.names.map((x) => `'${x}'`).join(",")}],${sid(T, "GuiTableControl").slice(1)}}" style="width:600px">
<thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table>
<div id="tbl${name}-vscroll" ct="SCB" style="width:16px;height:60px" lsdata="{0:1,1:0,3:${t.rows.length},6:'tbl${name}',10:${t.rows.length}}">&nbsp;</div>`;
}

const sys = (tcode: string, dynpro: string) =>
  [`TRANSACTION:${tcode}`, `DYNPRO:${dynpro}`, "SYSTEM:DEM", "CLIENT:100", "USER:TESTER"]
    .map((e) => {
      const [k, v] = e.split(":");
      return `<div id="sysInfoAreaMenuItemSAPITS_MBAR_${k}" lsdata="{13:'${v}'}"></div>`;
    })
    .join("");

const button = (id: string, label: string, post: string, tip = "", modal = 0) =>
  `<div tabindex="0" title="${html(tip || label)}" onclick="post('${post}')" lsdata="{0:${ls(label)},${tip ? `19:${ls(tip.replace(/^.*\((.*)\)$/, "$1"))},` : ""}28:${sid(id, "GuiButton", modal)}}">${html(label)}</div>`;

/** The screen's markup: what the page's #screen holds, and what an answer of the fake SAP replaces it with. */
export function screenHtml(s: Scenario, at: Place | "after", message: [string, string] = ["", ""]): string {
  const title = (t: string) => `<div id="cuaheader" lsdata="{1:${ls(t)}}">${html(t)}</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:${sid("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">
${button("wnd[0]/tbar[0]/btn[11]", s.language === "DE" ? "Sichern" : "Save", "vkey/11", s.language === "DE" ? "Sichern (Strg+S)" : "Save (Ctrl+S)")}
${button("wnd[0]/tbar[0]/btn[3]", s.language === "DE" ? "Zurück" : "Back", "vkey/3", s.language === "DE" ? "Zurück (F3)" : "Back (F3)")}`;
  const bar = ([type, text]: [string, string]) =>
    text ? `<div id="msgarea"><span id="wnd[0]/sbar_msg" lsdata="{0:${ls(text)},1:'${({ S: "SUCCESS", E: "ERROR", W: "WARNING", I: "INFO" } as Record<string, string>)[type] ?? ""}'}">${html(text)}</span></div>` : "";
  if (at === "entry" || at === "after")
    return `${title(at === "after" ? s.popup.after : s.entry.title)}${sys(at === "after" ? "VA02" : s.transaction, "SAPMV45A/0102")}${field(s.entry.field, "ctxt", at === "after" ? s.entry.value : "")}${bar(message)}`;
  if (at === "display")
    return `${title(s.display.title)}${sys(s.transaction, "SAPMV45A/4001")}${s.display.header.map((f) => field(f, "txt")).join("")}${tableControl(s.display.items, "SAPMV45ATCTRL_U_ERF_AUFTRAG")}${bar([s.display.status.type, s.display.status.text])}`;
  if (at === "filtered") return `${title(s.filtered.title)}${sys("VA05", "SAPMV45A/4001")}${tableControl(s.filtered, "FILTERED")}`;
  const ref = s.display.header[2] as Field;
  const line = (i: number, l: string) => `<input readonly value="${html(l)}" lsdata="{0:'x',20:${sid(`wnd[1]/usr/txtSPOP-TEXTLINE${i}`, "GuiTextField", 1)}}"><br>`;
  return `${title(s.popup.behind)}${sys("VA02", "SAPLSPO1/0100")}${field({ ...ref, editable: true }, "txt", "PO-1")}
<div id="urPopupWindowBlockLayer" style="position:fixed;left:0;top:0;width:100%;height:100%;z-index:5"></div>
<div ct="PW" id="P1" style="position:fixed;left:100px;top:100px;z-index:6;background:#fff" lsdata="{0:'x',5:${sid("wnd[1]", "GuiModalWindow", 1)}}"><span class="urPWTitleText">${html(s.popup.title)}</span>
${s.popup.lines.map((l, i) => line(i + 1, l)).join("")}
${button("wnd[1]/usr/btnSPOP-OPTION1", s.popup.yes, "btn/SPOP-OPTION1", "", 1)}${button("wnd[1]/usr/btnSPOP-OPTION2", s.popup.no, "btn/SPOP-OPTION2", "", 1)}${button("wnd[1]/usr/btnSPOP-OPTION_CAN", s.popup.cancel, "btn/SPOP-OPTION_CAN", "Cancel (F12)", 1)}</div>`;
}

/** The page around a screen: Web GUI's lock, and the POST that sends a step with the fields' values and draws the answer. */
export function pageHtml(s: Scenario, inner: string): string {
  return `<!doctype html><html lang="${s.language.toLowerCase()}"><head><title>SAP</title></head><body><div id="screen">${inner}</div>
<script>
  window.posted = [];
  window.oLS = { n: 0, bLocked: function () { return this.n > 0 || window.stuck === true; } };
  function values() {
    var out = {};
    document.querySelectorAll('#screen input').forEach(function (i) { var m = /SID:'([^']+)'/.exec(i.getAttribute('lsdata') || ''); if (m) out[m[1]] = i.value; });
    return out;
  }
  function post(what) {
    window.oLS.n++;
    window.posted.push(what);
    fetch('/sap/bc/gui/sap/its/webgui/post', { method: 'POST', body: JSON.stringify({ post: what, values: values() }) })
      .then(function (r) { return r.text(); })
      .then(function (next) { if (next) document.getElementById('screen').innerHTML = next; window.oLS.n--; });
  }
  document.addEventListener('keydown', function (e) {
    // Enter's request leaves a moment after the key, as in Web GUI.
    if (e.key === 'Enter') setTimeout(function () { post('vkey/0'); }, 40);
  });
</script></body></html>`;
}

/** The fake SAP behind one Web GUI tab. */
export class WebGuiWorld {
  place: Place | "after";
  message: [string, string] = ["", ""];
  /** The steps the page posted, with the values of its fields. */
  posts: { post: string; values: Record<string, string> }[] = [];
  /** How long SAP takes to answer a step, in ms. */
  answerMs = 150;
  constructor(
    readonly s: Scenario,
    at: Place,
  ) {
    this.place = at;
  }

  /** SAP's answer to a step: the next screen's markup. */
  answer(step: { post: string; values: Record<string, string> }): string {
    this.posts.push(step);
    const s = this.s;
    if (this.place === "entry" && step.post === "vkey/0") {
      if ((step.values[`wnd[0]/usr/ctxt${s.entry.field.name}`] ?? "").trim() === s.entry.value) this.place = "display";
      else this.message = ["E", "Fill in all required entry fields"];
    } else if (this.place === "popup" && step.post === "btn/SPOP-OPTION2") this.place = "after";
    return screenHtml(s, this.place, this.message);
  }
}

let browser: Browser | undefined;
async function chrome(): Promise<Browser> {
  browser ??= await chromium.launch({ executablePath: CHROME as string, headless: true, args: ["--no-sandbox"] });
  return browser;
}
export async function closeChrome(): Promise<void> {
  await browser?.close();
  browser = undefined;
}

/** A Web GUI driver as src/webgui/index.ts builds one, on a page of this test's browser. */
function driverOn(page: Page, info: SessionInfo): Driver {
  const session = new WebGuiSession(page.mainFrame());
  return {
    info,
    refresh: async () => info,
    valid: async () => !page.isClosed(),
    look: (o) => webguiView(session, o),
    assess: (a: Action) => assess(session, a),
    act: (a: Action) => act(session, a),
    screenshot: () => page.screenshot(),
    close: async () => {},
  };
}

export async function openWebGui(s: Scenario, at: Place, world = new WebGuiWorld(s, at)): Promise<Opened & { world: WebGuiWorld; page: Page }> {
  const context = await (await chrome()).newContext({ viewport: { width: 1200, height: 1000 } });
  const page = await context.newPage();
  await page.route("**/*", async (r) => {
    if (r.request().method() === "POST") {
      const step = JSON.parse(r.request().postData() ?? "{}") as { post: string; values: Record<string, string> };
      const next = world.answer(step);
      await new Promise((x) => setTimeout(x, world.answerMs));
      return r.fulfill({ contentType: "text/html; charset=utf-8", body: next });
    }
    return r.fulfill({ contentType: "text/html; charset=utf-8", body: pageHtml(s, screenHtml(s, world.place, world.message)) });
  });
  await page.goto(`http://sap.test/sap/bc/gui/sap/its/webgui?sap-client=100&sap-language=${s.language}`);
  const info: SessionInfo = { id: "chrome:W1", surface: "webgui", system: "DEM", client: "100", user: "TESTER", where: "Chrome tab 1" };
  return { driver: driverOn(page, info), world, page, sent: () => world.posts, close: () => context.close() };
}

export const webgui: MethodFixture = {
  method: "webgui",
  title: "Web GUI (SAP GUI for HTML in Chrome)",
  skip: CHROME ? undefined : "SAP_TEST_CHROME is not set",
  open: openWebGui,
  ids: (s) => ({
    field: (key) => `wnd[0]/usr/txt${s.display.header.find((f) => f.key === key)?.name ?? key}`,
    entry: `wnd[0]/usr/ctxt${s.entry.field.name}`,
    table: "wnd[0]/usr/tblSAPMV45ATCTRL_U_ERF_AUFTRAG",
    filtered: "wnd[0]/usr/tblFILTERED",
  }),
  differences: {},
};
