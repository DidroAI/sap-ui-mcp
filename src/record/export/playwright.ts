/**
 * A Playwright test (`@playwright/test`) for SAP GUI for HTML (Web GUI).
 *
 * The spec stands alone: it logs on from SAP_WEBGUI_URL, SAP_USER and
 * SAP_PASSWORD, finds controls by their SAP scripting id (which Web GUI
 * writes into each control's `lsdata` attribute), and waits for Web GUI's
 * round trip after each action. Variables are read from SAP_VAR_<NAME>.
 *
 * `flavor: "playwright-sap"` writes the same test for the playwright-sap
 * fork, with its `locateSID` locator in place of the helper.
 *
 * Covered: command field, typing, keys, buttons, tabs, radio buttons,
 * checkboxes, double-click and value help on a control with an id. Tree
 * nodes, ALV grid cells, toolbars inside controls and dropdowns have no id
 * of their own in the page; those steps are written as `test.fixme` notes.
 * For them, replay the recording with `sap-ui-automation replay`.
 *
 * A Fiori recording is written with UI5 id suffixes (`[id$="..."]`); that
 * output is a starting point and has not been run against a launchpad.
 */
import { literal as q, templateSafe } from "../../view/code.js";
import { tickOf } from "../../core/tick.js";
import type { Capture, Check, SapTest, Step } from "../../view/format.js";
import { doing, envName, human, oneLine, refuseUnmapped } from "./words.js";

export interface PlaywrightOptions {
  flavor?: "playwright" | "playwright-sap";
}

/**
 * A TypeScript string that reads the test's variables: `Order ${vars.order} saved`. Only the names in `known`
 * (the test's variables and the values captured so far) are read; any other `${...}` stays text.
 */
export function tsString(text: string, known: ReadonlySet<string>): string {
  let used = false;
  const body = text
    .replace(/[`\\]/g, "\\$&")
    .replace(/\$\{/g, "\\${")
    .replace(/\\\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (m, name: string) => {
      if (!known.has(name)) return m;
      used = true;
      return `\${vars.${name}}`;
    });
  return used ? `\`${templateSafe(body)}\`` : q(text);
}

/** SAP virtual keys as browser keys, as the Web GUI driver sends them. */
export function browserKey(k: unknown): string | undefined {
  if (typeof k === "string") return k === "Back" ? "F3" : k;
  const n = Number(k);
  if (n === 0) return "Enter";
  if (n === 11) return "Control+s";
  if (n === 12) return "Escape";
  if (n >= 1 && n <= 10) return `F${n}`;
  if (n >= 13 && n <= 24) return `Shift+F${n - 12}`;
  if (n >= 25 && n <= 36) return `Control+F${n - 24}`;
  if (n >= 37 && n <= 48) return `Control+Shift+F${n - 36}`;
  return undefined;
}

const HELPERS_WEBGUI = `
/** Web GUI answers every action with one POST and shows a loading bar meanwhile: wait for both to end. */
async function settle(page: Page, startMs = 1500) {
  const busy = page.locator("#progressText,.lsMessageBar__icon--L,[class*='lsBusyIndicator'],[class*='urBusy'],#ur-loading").filter({ visible: true });
  await page
    .waitForResponse((r) => r.request().method() === "POST" && r.url().includes("/sap/bc/gui/sap/its/webgui"), { timeout: startMs })
    .catch(() => {});
  await expect(busy).toHaveCount(0, { timeout: 180_000 });
  await page.waitForLoadState("domcontentloaded");
  await page.waitForTimeout(300);
  await expect(busy).toHaveCount(0, { timeout: 180_000 });
}

/** Types a command into the command field and sends it. */
async function okcode(page: Page, command: string) {
  const field = page.locator("#ToolbarOkCode");
  await field.click();
  await field.fill("");
  await field.pressSequentially(command, { delay: 20 });
  await field.press("Enter");
  await settle(page);
}

/** Web GUI needs key events, not a value set from outside: select all, delete, type. */
async function type(page: Page, field: Locator, value: string) {
  await field.focus();
  await field.press("ControlOrMeta+A");
  await field.press("Delete");
  if (value) await field.pressSequentially(value, { delay: 15 });
}

const statusBar = (page: Page) => page.locator('[id="wnd[0]/sbar_msg"]');

/** After each step: SAP reports errors in the status bar, not as a failed request. */
async function noError(page: Page) {
  // No message, no element.
  if (!(await statusBar(page).count())) return;
  const ls = (await statusBar(page).getAttribute("lsdata").catch(() => null)) ?? "";
  expect(/['"]?1['"]?:['"](ERROR|ABORT|STOP)['"]/i.test(ls), \`SAP reported an error: \${await statusBar(page).innerText().catch(() => "")}\`).toBe(false);
}

async function logon(page: Page) {
  const url = process.env.SAP_WEBGUI_URL;
  if (!url) throw new Error("set SAP_WEBGUI_URL, e.g. https://host:44300/sap/bc/gui/sap/its/webgui?sap-client=100");
  await page.goto(url, { waitUntil: "domcontentloaded" });
  const user = page.locator("input[name='sap-user']");
  const ready = page.locator("#ToolbarOkCode");
  await expect(user.or(ready).first()).toBeVisible({ timeout: 60_000 });
  if (await user.isVisible()) {
    // The logon page clears its fields while its scripts start: fill once it is at rest.
    await page.waitForLoadState("load");
    await page.waitForTimeout(1500);
    await user.fill(process.env.SAP_USER ?? "");
    await page.locator("input[name='sap-password']").fill(process.env.SAP_PASSWORD ?? "");
    await expect(user).toHaveValue(process.env.SAP_USER ?? "");
    const button = page.locator("#LOGON_BUTTON");
    if (await button.count()) await button.click();
    else await page.locator("input[name='sap-password']").press("Enter");
  }
  // "The user is already logged on": go on without ending the other sessions.
  const keep = page.getByText(/without ending/i).first();
  await expect(keep.or(ready).first()).toBeVisible({ timeout: 90_000 });
  if (await keep.isVisible()) {
    await keep.click();
    await page.locator("#SESSION_QUERY_CONTINUE_BUTTON, [role='button']:has-text('Continue')").first().click();
  }
  await expect(ready).toBeVisible({ timeout: 90_000 });
  await settle(page, 300);
}
`;

const SID_PLAIN = `
/**
 * A control by its SAP scripting id. Web GUI writes the id into \`lsdata\`:
 * as a JavaScript literal on NetWeaver 7.5 (SID:'wnd[0]/...'), as JSON on
 * S/4HANA 2025 ("SID":"wnd[0]/..."); a backslash in the id is written twice.
 */
function sid(page: Page, id: string): Locator {
  const inLs = id.replace(/\\\\/g, "\\\\\\\\");
  const css = (s: string) => s.replace(/\\\\/g, "\\\\\\\\").replace(/"/g, '\\\\"');
  // A table cell carries the id twice: on the cell and on the field inside it. The field is the control.
  const control = ':not([lsdata*="SAPTABLECSCELL"])';
  return page.locator(\`[lsdata*="\${css(\`SID:'\${inLs}'\`)}"]\${control}, [lsdata*="\${css(\`"SID":"\${inLs}"\`)}"]\${control}\`).filter({ visible: true }).first();
}
`;

const SID_PSAP = `
/** playwright-sap's locator by SAP scripting id. As shipped (1.1.6) it expects JSON in lsdata, which NetWeaver 7.5 does not write. */
const sid = (page: Page, id: string): Locator => page.locateSID(id).filter({ visible: true }).first();
`;

const HELPERS_FIORI = `
/** A UI5 control by the end of its id (the id sap_look shows). */
const ui5 = (page: Page, id: string): Locator => page.locator(\`[id$="\${id.replace(/"/g, '\\\\"')}"]\`).filter({ visible: true }).first();

async function settle(page: Page) {
  await page.waitForLoadState("networkidle").catch(() => {});
  await expect(page.locator(".sapUiLocalBusyIndicator, .sapMBusyIndicator").filter({ visible: true })).toHaveCount(0, { timeout: 60_000 });
}

async function logon(page: Page) {
  const url = process.env.SAP_FIORI_URL;
  if (!url) throw new Error("set SAP_FIORI_URL to the launchpad address");
  await page.goto(url, { waitUntil: "domcontentloaded" });
  const user = page.locator("input[name='sap-user']");
  if (await user.isVisible({ timeout: 10_000 }).catch(() => false)) {
    await user.fill(process.env.SAP_USER ?? "");
    await page.locator("input[name='sap-password']").fill(process.env.SAP_PASSWORD ?? "");
    await page.locator("input[name='sap-password']").press("Enter");
  }
  await settle(page);
}
`;

/** A step on a row of a grid, table or list named by its number: its rows have no id of their own in the page. */
const onRow = (s: Step) => typeof s.action?.row === "number" && !/\[\d+,\d+\]$/.test(s.target?.id ?? String(s.action.id ?? ""));
const NO_ROW_ID = "a row of a list has no id of its own in the page: replay the recording with sap-ui-automation";

const fixme = (s: Step, why: string) => [oneLine(`// FIXME not exported: ${human(doing(s))} — ${why}`), `test.fixme(true, ${q(`step not exported: ${why}`)});`];

function webguiAction(s: Step, known: ReadonlySet<string>): string[] {
  const a = s.action;
  if (!a) return [];
  if (a.do === "okcode") return [`await okcode(page, ${tsString(String(a.value ?? ""), known)});`];
  if (a.do === "key") {
    const k = browserKey(a.key);
    return k ? [`await page.keyboard.press(${q(k)});`, "await settle(page);"] : fixme(s, `no browser key for SAP key ${String(a.key)}`);
  }
  const id = s.target?.id ?? (typeof a.id === "string" ? a.id : "");
  if (!id.startsWith("wnd[")) return fixme(s, `recorded with the short id "${id}" and no full id`);
  // "row" counts in the whole table and goes before the row in the id: that cell may not be on the screen.
  if (typeof a.row === "number" && /\[\d+,\d+\]$/.test(id)) return fixme(s, `it is on row ${a.row} of the whole table, which this spec cannot scroll to: replay the recording with sap-ui-automation`);
  // A row named by its cells: this spec acts on the row by its place on the screen, as recorded.
  if (s.row && /\[\d+,\d+\]$/.test(id)) return [oneLine(`// The recording names this row by its cells (${Object.entries(s.row.key).map(([k, v]) => `${k}=${v}`).join(", ")}); this spec acts on the row where it was when recorded. sap-ui-automation replay finds it by its cells.`), ...webguiAction({ ...s, row: undefined }, known)];
  if (onRow(s) && a.do !== "grid") return fixme(s, NO_ROW_ID);
  const loc = `sid(page, ${tsString(id, known)})`;
  switch (a.do) {
    case "set":
      return [`await type(page, ${loc}, ${tsString(String(a.value ?? ""), known)});`];
    case "press":
    case "select":
      if (/\/mbar\/menu\[/.test(id)) return fixme(s, "menu entries are opened through the Menu button");
      return [`await ${loc}.click();`, "await settle(page, 1200);"];
    case "focus":
      return [`await ${loc}.focus();`];
    case "dblclick":
      return [`await ${loc}.dblclick();`, "await settle(page, 1200);"];
    case "f4":
      return [`await ${loc}.focus();`, `await page.keyboard.press("F4");`, "await settle(page);"];
    case "check": {
      const on = tickOf(a.value) ?? true;
      return [`if ((await ${loc}.getAttribute("aria-checked")) !== "${on}") {`, `  await ${loc}.click();`, "  await settle(page, 800);", "}"];
    }
    default:
      return fixme(s, `"${a.do}" acts inside a control that has no id of its own in the page`);
  }
}

function fioriAction(s: Step, known: ReadonlySet<string>): string[] {
  const a = s.action;
  if (!a) return [];
  if (onRow(s)) return fixme(s, NO_ROW_ID);
  // select with "col" and no row shows columns through the table's settings (surfaces/fiori/driver.ts showColumns): several presses, not one.
  if (a.do === "select" && typeof a.col === "string" && a.col.trim()) return fixme(s, "columns are shown in the table's settings: press its Settings button, tick the columns, then OK");
  const loc = `ui5(page, ${tsString(String(a.id ?? ""), known)})`;
  switch (a.do) {
    case "set":
      return [`await ${loc}.locator("input, textarea").first().fill(${tsString(String(a.value ?? ""), known)});`, "await settle(page);"];
    case "press":
    case "click":
    case "select":
      return [`await ${loc}.click();`, "await settle(page);"];
    case "key":
      return typeof a.key === "string" ? [`await page.keyboard.press(${q(a.key)});`, "await settle(page);"] : fixme(s, "SAP virtual keys belong to Web GUI");
    default:
      return fixme(s, `"${a.do}" is not exported for Fiori`);
  }
}

function subject(c: Check | Capture, fiori: boolean, known: ReadonlySet<string>): { read: string; locator?: string } | undefined {
  const what = "check" in c ? c.check : c.from;
  if (what === "title") return { read: "await page.title()" };
  if (fiori) return what === "text" ? { read: `await page.locator("body").innerText()` } : undefined;
  if (what === "status") return { read: "(await statusBar(page).innerText()).trim()", locator: "statusBar(page)" };
  if (what === "text") return { read: `await page.locator("body").innerText()` };
  if (what === "field" && c.id?.startsWith("wnd[")) {
    const loc = `sid(page, ${tsString(c.id, known)})`;
    if ("type" in c && (c.type === "checkbox" || c.type === "radio")) return { read: `String((await ${loc}.getAttribute("aria-checked")) === "true")` };
    return { read: `await value(${loc})` };
  }
  return undefined;
}

/** The helpers a check of these kinds reads with, added to a Web GUI spec only when one uses them. */
const HELPER_EDITABLE = `
/** Whether a field or dropdown takes input. Web GUI draws a dropdown as a read-only input also when it is open: its classes tell. */
async function editable(field: Locator): Promise<boolean> {
  return field.evaluate((e) => {
    const frame = e.closest(".lsField")?.className ?? "";
    if (/lsField--(readonly|disabled)\\b/.test(frame) || /--readonly|--disabled/.test(e.parentElement?.className ?? "")) return false;
    if (e.getAttribute("aria-readonly") === "true" || e.getAttribute("aria-disabled") === "true" || (e as HTMLInputElement).disabled) return false;
    const list = e.getAttribute("ct") === "CB" || /lsField--list\\b/.test(frame) || /Type:'GuiComboBox'/.test(e.getAttribute("lsdata") ?? "");
    return list || (e as HTMLInputElement).readOnly !== true;
  });
}
`;
const HELPER_STATUS_TYPE = `
/** The status bar's message type (S, I, W, E, A), from what Web GUI writes into its lsdata; "" without a message. */
async function statusType(page: Page): Promise<string> {
  if (!(await statusBar(page).count())) return "";
  const ls = (await statusBar(page).getAttribute("lsdata").catch(() => null)) ?? "";
  const kind = (/['"]?1['"]?:['"]([A-Za-z]+)['"]/.exec(ls)?.[1] ?? "").toUpperCase();
  return ({ ERROR: "E", WARNING: "W", SUCCESS: "S", OK: "S", INFO: "I", INFORMATION: "I", ABORT: "A", STOP: "A" } as Record<string, string>)[kind] ?? "";
}
`;

/** A check of a kind the value reading does not cover (visible, editable, checked, statusType): its lines, or undefined. */
function kindLines(c: Check, fiori: boolean, known: ReadonlySet<string>): string[] | undefined {
  const yes = c.value === "true";
  const what = q(c.label ?? c.id ?? c.check);
  const loc = c.id && (fiori ? `ui5(page, ${tsString(c.id, known)})` : c.id.startsWith("wnd[") ? `sid(page, ${tsString(c.id, known)})` : undefined);
  if (c.check === "visible" && loc) return [`await expect(${loc}, ${what}).${yes ? "toBeVisible" : "toBeHidden"}();`];
  if (fiori) return undefined;
  if (c.check === "editable" && loc && c.type !== "checkbox" && c.type !== "radio") return [`expect(await editable(${loc}), ${what}).toBe(${yes});`];
  if (c.check === "checked" && loc) return [`expect((await ${loc}.getAttribute("aria-checked")) === "true", ${what}).toBe(${yes});`];
  if (c.check === "statusType") return [`expect(await statusType(page), "status bar message type").toBe(${q(c.value)});`];
  return undefined;
}

function checkLines(c: Check, fiori: boolean, known: ReadonlySet<string>): string[] {
  if (c.check === "cell") return [oneLine(`// FIXME check not exported: cell ${c.col ?? ""} of the row with ${Object.entries(c.row ?? {}).map(([k, v]) => `${k}=${v}`).join(", ")} in ${c.id ?? ""} ${c.op} ${JSON.stringify(c.value)} — grid cells have no id of their own in the page; replay the recording with sap-ui-automation`)];
  const kind = kindLines(c, fiori, known);
  if (kind) return kind;
  if (c.check === "visible" || c.check === "editable" || c.check === "checked" || c.check === "statusType") return [oneLine(`// FIXME check not exported: ${c.check} ${c.id ?? ""} ${c.op} ${JSON.stringify(c.value)}`)];
  const s = subject(c, fiori, known);
  if (!s) return [oneLine(`// FIXME check not exported: ${c.check} ${c.id ?? ""} ${c.op} ${JSON.stringify(c.value)}`)];
  const what = q(c.check === "field" ? (c.label ?? c.id ?? "field") : c.check);
  if (c.op === "equals") return [`expect((${s.read}).trim(), ${what}).toBe(${tsString(c.value.trim(), known)});`];
  if (c.op === "contains") return [`expect(${s.read}, ${what}).toContain(${tsString(c.value, known)});`];
  return [`expect(${s.read}, ${what}).toMatch(new RegExp(${tsString(c.value, known)}));`];
}

function captureLines(c: Capture, fiori: boolean, known: ReadonlySet<string>): string[] {
  const s = subject(c, fiori, known);
  if (!s) return [`// FIXME capture of \${${c.var}} not exported`];
  if (!c.pattern) return [`vars.${c.var} = (${s.read}).trim();`, `expect(vars.${c.var}, "captured ${c.var}").not.toBe("");`];
  return ["{", `  const m = new RegExp(${q(c.pattern)}).exec(${s.read});`, `  expect(m, "captured ${c.var}").not.toBeNull();`, `  vars.${c.var} = m![1] ?? m![0];`, "}"];
}

/** Does a check of this kind come in the test? */
const uses = (test: SapTest, kind: string) => test.steps.some((s) => (s.expect ?? []).some((c) => c.check === kind && !(kind === "editable" && (c.type === "checkbox" || c.type === "radio"))));

export function exportPlaywright(test: SapTest, options: PlaywrightOptions = {}): string {
  if (test.recorded.surface === "webdynpro") throw new Error("a Web Dynpro recording cannot be exported for Playwright yet: export it as sap-ts, which runs on the same guard");
  if (test.recorded.method === "diag") throw new Error("a recording made through the DIAG method names controls by SAP field name, not by scripting id: it cannot become a Playwright test. Export it as sap-ts");
  refuseUnmapped(test);
  const fiori = test.recorded.surface === "fiori";
  const psap = options.flavor === "playwright-sap";
  const vars = Object.entries(test.variables);
  const out: string[] = [
    `// ${oneLine(test.name)}`,
    oneLine(`// Generated by sap-ui-automation from a recording on ${test.recorded.surface}${test.recorded.system ? `, ${test.recorded.system}` : ""}${test.recorded.client ? `/${test.recorded.client}` : ""}, ${test.recorded.at}.`),
    `// Run: ${fiori ? "SAP_FIORI_URL" : "SAP_WEBGUI_URL"}=... SAP_USER=... SAP_PASSWORD=... npx playwright test`,
    ...(fiori ? ["// Fiori output is a starting point: it has not been run against a launchpad."] : []),
    `import { expect, type Locator, type Page, test } from "${psap ? "playwright-sap" : "@playwright/test"}";`,
    "",
    "// Test data: the defaults are the recorded values.",
    `const vars: Record<string, string> = {${vars.map(([k, v]) => `\n  ${k}: process.env.${envName(k)} ?? ${q(v.value)},${v.description ? ` // ${oneLine(v.description)}` : ""}`).join("")}${vars.length ? "\n" : ""}};`,
    fiori ? HELPERS_FIORI : `${psap ? SID_PSAP : SID_PLAIN}${HELPERS_WEBGUI}${uses(test, "editable") ? HELPER_EDITABLE : ""}${uses(test, "statusType") ? HELPER_STATUS_TYPE : ""}
/** The value of a field: an input's value, or the text of a read-only one. */
async function value(field: Locator): Promise<string> {
  return field.evaluate((e) => ("value" in e ? String((e as HTMLInputElement).value) : (e as HTMLElement).innerText));
}
`,
    ...(fiori ? [] : ["// Log off, so the run leaves no session open on the SAP system.", "test.afterEach(async ({ page }) => {", '  if (await page.locator("#ToolbarOkCode").isVisible().catch(() => false)) await okcode(page, "/nex").catch(() => {});', "});", ""]),
    `test(${q(test.name)}, async ({ page }) => {`,
    // A secret is never in the recording: without it, the test would type "".
    ...vars.filter(([, v]) => v.secret).map(([k]) => `  if (!vars.${k}) throw new Error(${q(`Set ${envName(k)}: the recording never keeps a secret.`)});`),
    "  await logon(page);",
  ];
  const first = test.steps[0]?.action;
  const t = test.start.transaction;
  if (!fiori && !(first?.do === "okcode" && /^\/n\S/i.test(String(first.value ?? ""))) && t && !["SESSION_MANAGER", "SMEN", "S000"].includes(t.toUpperCase()))
    out.push("", `  // A clean start: the recording began in ${oneLine(t)}.`, `  await okcode(page, ${q(`/n${t}`)});`);
  // The names a text may read: the variables, then each value once a step has captured it.
  const known = new Set(Object.keys(test.variables));
  test.steps.forEach((s, i) => {
    const lines = [...(fiori ? fioriAction(s, known) : webguiAction(s, known)), ...(s.action && !fiori ? ["await noError(page);"] : [])];
    // Captures first, as a replay does: a check on the same step may use what was captured.
    for (const c of s.capture ?? []) {
      lines.push(...captureLines(c, fiori, known));
      if (subject(c, fiori, known)) known.add(c.var);
    }
    lines.push(...(s.expect ?? []).flatMap((c) => checkLines(c, fiori, known)));
    out.push("", `  await test.step(${q(`${i + 1}. ${human(doing(s))}`)}, async () => {`, ...(s.note ? [`    // ${oneLine(s.note)}`] : []), ...lines.map((l) => `    ${l}`), "  });");
  });
  out.push("});", "");
  return out.join("\n");
}
