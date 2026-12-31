/**
 * SAP-38: screenshots box password fields always, and the fields SAP_MASK_FIELDS lists, from the controls'
 * rectangles (DOM for Web GUI, Fiori and Web Dynpro; SAP GUI scripting's control positions). Where boxing is not
 * possible (the DIAG method, a canvas, a frame that cannot be read, a screen that moves) there is no picture, and
 * the answer says why. Masking only changes the picture: the guard's verdicts are the same with a list.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Dialog, type Page } from "playwright-core";
import { type ChromeTab, disconnectChrome } from "../../src/surfaces/browser/chrome.js";
import { CANVAS_REFUSAL, FRAME_REFUSAL, maskBoxes, maskCandidates, maskedScreenshotTab, maskedShot, MOVING_REFUSAL, PINCH_REFUSAL, SCALED_REFUSAL } from "../../src/surfaces/browser/mask.js";
import { normalizeAction } from "../../src/guard/action.js";
import { decide, policyFromEnv } from "../../src/guard/guard.js";
import { Masker, parseMaskFields, resetMasker, setMasker, SHOT_LIMIT } from "../../src/mask/mask.js";
import { boxPng, decodePng, encodePng, type Pixels, PngError } from "../../src/core/png-box.js";
import type { Action, Driver } from "../../src/core/types.js";
import { FioriDriver } from "../../src/surfaces/fiori/driver.js";
import { PendingTab } from "../../src/surfaces/fiori/pending.js";
import { assess } from "../../src/surfaces/sapgui/assess.js";
import type { Control, Screen, Transport } from "../../src/surfaces/sapgui/facts.js";
import { sapguiSurface } from "../../src/surfaces/sapgui/index.js";
import { boxSapGui, maskedControls, pictureOrigin, type SapGuiMask, screenKey } from "../../src/surfaces/sapgui/mask.js";
import { resolve } from "../../src/surfaces/sapgui/resolve.js";
import { DIAG_MASK_REFUSAL, DiagDriver } from "../../src/surfaces/diag/index.js";
import { createServer } from "../../src/mcp/server.js";
import { WebDynproDriver } from "../../src/surfaces/webdynpro/driver.js";
import { webguiSurface } from "../../src/surfaces/webgui/index.js";
import { devToolsActivePort } from "../helpers/devtools-port.js";
import { FakeSurface } from "../helpers/fakes.js";
import { sessions as fixtureSessions } from "../surfaces/sapgui/fixtures.js";
import { openTestPage } from "../helpers/shared-chrome.js";

/** The masker of a list; `view`: a screen it has seen, as a driver's look writes it. */
function by(list = "", view = ""): Masker {
  const m = new Masker(parseMaskFields(list));
  m.learnView(view);
  return m;
}
afterEach(() => resetMasker());

/** A white RGB picture. */
function white(width: number, height: number, type = 2): Buffer {
  const bpp = type === 6 ? 4 : type === 0 ? 1 : 3;
  return encodePng({ width, height, type, bpp, px: Buffer.alloc(width * height * bpp, 255) });
}
const pixel = (p: Pixels, x: number, y: number) => [...p.px.subarray((y * p.width + x) * p.bpp, (y * p.width + x) * p.bpp + Math.min(3, p.bpp))];
const BLACK = [0, 0, 0];
const WHITE = [255, 255, 255];

describe("boxes in a PNG", () => {
  test("RGB, RGBA and grey: the box is black, the rest as it was", () => {
    for (const type of [2, 6, 0]) {
      const out = decodePng(boxPng(white(20, 10, type), [{ x: 2, y: 3, w: 4, h: 2 }]));
      expect(pixel(out, 3, 4).every((v) => v === 0)).toBe(true);
      expect(pixel(out, 1, 4).every((v) => v === 255)).toBe(true);
      expect(pixel(out, 6, 4).every((v) => v === 255)).toBe(true);
      if (type === 6) expect(out.px[(4 * 20 + 3) * 4 + 3]).toBe(255);
    }
  });
  test("a box past the edge is cut to the picture; no box returns the picture itself", () => {
    const png = white(8, 8);
    expect(boxPng(png, [])).toBe(png);
    const out = decodePng(boxPng(png, [{ x: -5, y: 6, w: 100, h: 100 }]));
    expect(pixel(out, 0, 7)).toEqual(BLACK);
    expect(pixel(out, 7, 5)).toEqual(WHITE);
  });
  test("filtered rows (as Chrome writes them) are read back right", async () => {
    // Rows filtered Sub, Up, Average, Paeth by hand: a gradient decodes to itself.
    const { deflateSync } = await import("node:zlib");
    const w = 4;
    const h = 4;
    const at = (x: number, y: number) => [x * 40, y * 50, (x + y) * 20];
    const raw: number[] = [];
    const get = (x: number, y: number, k: number) => (x < 0 || y < 0 ? 0 : (at(x, y)[k] as number));
    const paeth = (a: number, b: number, c: number) => {
      const p = a + b - c;
      const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
      return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
    };
    for (let y = 0; y < h; y++) {
      const f = y + 1;
      raw.push(f);
      for (let x = 0; x < w; x++)
        for (let k = 0; k < 3; k++) {
          const v = get(x, y, k);
          const a = get(x - 1, y, k);
          const b = get(x, y - 1, k);
          const c = get(x - 1, y - 1, k);
          raw.push((v - (f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1 : paeth(a, b, c)) + 256) & 0xff);
        }
    }
    const plain = encodePng({ width: w, height: h, type: 2, bpp: 3, px: Buffer.alloc(w * h * 3) });
    // The same header, the filtered data.
    const idat = plain.indexOf("IDAT", 0, "latin1");
    const head = plain.subarray(0, idat - 4);
    const data = deflateSync(Buffer.from(raw));
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const png = Buffer.concat([head, len, Buffer.from("IDAT"), data, Buffer.alloc(4) /* CRC: not checked */, plain.subarray(plain.length - 12)]);
    const p = decodePng(png);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) expect(pixel(p, x, y)).toEqual(at(x, y));
  });
  test("an interlaced picture (SAP GUI's HardCopy writes Adam7) is read and boxed", async () => {
    const { deflateSync } = await import("node:zlib");
    const w = 13;
    const h = 11;
    const at = (x: number, y: number) => [x * 19, y * 23, (x * y) % 256];
    const raw: number[] = [];
    for (const [x0, y0, dx, dy] of [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] as const)
      for (let y = y0; y < h; y += dy) {
        if (x0 >= w) break;
        raw.push(0);
        for (let x = x0; x < w; x += dx) raw.push(...at(x, y));
      }
    const plain = encodePng({ width: w, height: h, type: 2, bpp: 3, px: Buffer.alloc(w * h * 3) });
    const idat = plain.indexOf("IDAT", 0, "latin1");
    const head = Buffer.from(plain.subarray(0, idat - 4));
    head[28] = 1; // interlace method: Adam7 (the IHDR CRC is not checked)
    const data = deflateSync(Buffer.from(raw));
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const png = Buffer.concat([head, len, Buffer.from("IDAT"), data, Buffer.alloc(4), plain.subarray(plain.length - 12)]);
    const p = decodePng(png);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) expect(pixel(p, x, y)).toEqual(at(x, y));
    const boxed = decodePng(boxPng(png, [{ x: 5, y: 5, w: 2, h: 2 }]));
    expect(pixel(boxed, 6, 6)).toEqual(BLACK);
    expect(pixel(boxed, 4, 6)).toEqual(at(4, 6));
  });
  test("a picture of a kind it does not box is refused, never passed on", () => {
    const png = white(4, 4);
    const sixteen = Buffer.from(png);
    sixteen[24] = 16;
    expect(() => boxPng(sixteen, [{ x: 0, y: 0, w: 1, h: 1 }])).toThrow(PngError);
    expect(() => boxPng(Buffer.from("GIF89a"), [{ x: 0, y: 0, w: 1, h: 1 }])).toThrow(PngError);
  });
});

describe("SAP GUI by scripting: boxes from the controls' positions", () => {
  const WIN = { left: 100, top: 50, width: 200, height: 120 };
  const ctl = (id: string, type: string, left: number, top: number, more: Partial<SapGuiMask["controls"][number]> = {}) => ({ id, type, name: id.replace(/^.*\/[a-z]+/, ""), left: WIN.left + left, top: WIN.top + top, width: 30, height: 10, ...more });
  const MASK: SapGuiMask = {
    window: WIN,
    controls: [
      ctl("wnd[0]/usr/pwdRSYST-BCODE", "GuiPasswordField", 10, 10),
      ctl("wnd[0]/usr/txtPA0008-BETRG", "GuiTextField", 10, 30),
      ctl("wnd[0]/usr/txtPA0008-WAERS", "GuiTextField", 60, 30),
      ctl("wnd[0]/usr/ctxtBKPF-XBLNR", "GuiCTextField", 10, 50, { label: "Reference" }),
      ctl("wnd[0]/usr/cntlGRID/shellcont/shell", "GuiShell", 100, 70, { subType: "GridView", columns: ["NETWR", "WAERK"], titles: ["Net Value", "Currency"], width: 80, height: 40 }),
    ],
  };
  test("password always; listed by DDIC name, label and grid column; nothing else", () => {
    expect(maskedControls(MASK, by()).map((c) => c.type)).toEqual(["GuiPasswordField"]);
    expect(maskedControls(MASK, by("PA0008-BETRG, reference, Net Value")).map((c) => c.id)).toEqual([
      "wnd[0]/usr/pwdRSYST-BCODE",
      "wnd[0]/usr/txtPA0008-BETRG",
      "wnd[0]/usr/ctxtBKPF-XBLNR",
      "wnd[0]/usr/cntlGRID/shellcont/shell",
    ]);
  });
  test("a table control's column listed by its title, as the view names it", () => {
    const cell = (n: string, col: number, left: number) => ctl(`wnd[0]/usr/tblSAPMZITEMS/txtZITEM-${n}[${col},0]`, "GuiTextField", left, 30);
    const mask = { window: WIN, controls: [cell("POSNR", 0, 10), cell("TEXT1", 1, 60)] };
    const m = by("Description", ["wnd[0]/usr/tblSAPMZITEMS  table  1 rows  columns: Item | Description", '  wnd[0]/usr/tblSAPMZITEMS/txtZITEM-TEXT1[1,0]  field  Description = "ab"'].join("\n"));
    expect(maskedControls(mask, m).map((c) => c.name)).toEqual(["ZITEM-TEXT1[1,0]"]);
  });
  test("a listed value drawn elsewhere: an unlisted field, SAP's title line, the status bar, a grid's cell, the window title", () => {
    const m = by("KNA1-NAME1", 'wnd[0]/usr/txtKNA1-NAME1  field  Name = "Example Supplies 7"  (read-only)');
    const controls = [
      ctl("wnd[0]/usr/txtKUWEV-NAME1", "GuiTextField", 10, 30, { text: "Example Supplies 7" }),
      ctl("wnd[0]/usr/txtKUWEV-ORT01", "GuiTextField", 10, 50, { text: "Exampletown" }),
      ctl("wnd[0]/titl", "GuiTitlebar", 0, 22, { text: "Display Example Supplies 7" }),
      ctl("wnd[0]/sbar", "GuiStatusbar", 0, 110, { text: "Example Supplies 7 is displayed" }),
      ctl("wnd[0]/usr/cntlA/shellcont/shell", "GuiShell", 100, 70, { subType: "GridView", columns: ["X"], titles: ["X"] }),
      ctl("wnd[0]/usr/cntlB/shellcont/shell", "GuiShell", 100, 90, { subType: "GridView", columns: ["X"], titles: ["X"] }),
      // Drawn by a program of its own: what it shows is not known, so all of it goes.
      ctl("wnd[0]/usr/cntlC/shellcont/shell", "GuiShell", 150, 90, { subType: "HTMLViewer" }),
    ];
    const screen = { windows: [{ id: "wnd[0]", title: "", controls: [{ id: "wnd[0]/usr/cntlA/shellcont/shell", type: "GuiShell", name: "shell", grid: { cols: ["X"], titles: ["X"], rowCount: 1, rows: [["Example Supplies 7"]] } }, { id: "wnd[0]/usr/cntlB/shellcont/shell", type: "GuiShell", name: "shell", grid: { cols: ["X"], titles: ["X"], rowCount: 1, rows: [["Exampletown"]] } }] }] } as unknown as Screen;
    expect(maskedControls({ window: WIN, controls }, m, screen).map((c) => c.id.replace("wnd[0]/", ""))).toEqual(["usr/txtKUWEV-NAME1", "titl", "sbar", "usr/cntlA/shellcont/shell", "usr/cntlC/shellcont/shell"]);
    const titled = decodePng(boxSapGui(white(200, 120), { window: { ...WIN, title: "Display Example Supplies 7", inner: WIN.top + 22 }, controls: [] }, m));
    expect(pixel(titled, 100, 10)).toEqual(BLACK);
    expect(pixel(titled, 100, 40)).toEqual(WHITE);
    // Without a list nothing but passwords.
    expect(maskedControls({ window: WIN, controls }, by())).toEqual([]);
  });
  test("shells: a toolbar's button, what no read gives, and the part of a long tree that was not read", () => {
    const m = by("KNA1-NAME1", 'wnd[0]/usr/txtKNA1-NAME1  field  Name = "Contoso 77"  (read-only)');
    const id = "wnd[0]/usr/cntlA/shellcont/shell";
    const boxed = (subType: string, read?: Partial<Control>, more: SapGuiMask["controls"] = []) =>
      maskedControls({ window: WIN, controls: [ctl(id, "GuiShell", 0, 0, { subType }), ...more] }, m, read && ({ windows: [{ id: "wnd[0]", title: "", controls: [{ id, type: "GuiShell", name: "shell", sub: subType, ...read }] }] } as unknown as Screen)).length > 0;
    const button = (text: string) => [{ id: "A", text, tip: "" }];
    const grid = { cols: ["X"], titles: ["X"], rowCount: 1, rows: [["a"]] };
    const nodes = (n: number) => Array.from({ length: n }, (_, i) => ({ key: String(i), depth: 0, text: "node", items: null }));
    const tree = (shown: number, n: number, more: object = {}) => ({ tree: { shown, headers: [], nodes: nodes(n), first: 0, ...more } });
    expect({
      toolbar: boxed("Toolbar", { buttons: button("Contoso 77") }),
      otherToolbar: boxed("Toolbar", { buttons: button("Refresh") }),
      gridToolbar: boxed("GridView", { grid, buttons: button("Contoso 77") }),
      grid: boxed("GridView", { grid, buttons: button("Refresh") }),
      failed: boxed("GridView", { error: "no answer" }),
      halfRead: boxed("GridView", { grid, error: "no answer" }),
      notInTheRead: boxed("GridView"),
      calendar: boxed("Calendar", { text: "" }),
      inputField: boxed("InputField", {}),
      splitter: boxed("Splitter", {}),
      wholeTree: boxed("Tree", tree(40, 40)),
      treeOnRead: boxed("Tree", tree(900, 300, { top: 10, visible: 20 })),
      treePastRead: boxed("Tree", tree(900, 300, { top: 500, visible: 20 })),
      treeAcrossTheEnd: boxed("Tree", tree(900, 300, { top: 290, visible: 20 })),
      treeUnknownPlace: boxed("Tree", tree(900, 300)),
    }).toEqual({ toolbar: true, otherToolbar: false, gridToolbar: true, grid: false, failed: true, halfRead: true, notInTheRead: true, calendar: true, inputField: true, splitter: false, wholeTree: false, treeOnRead: false, treePastRead: true, treeAcrossTheEnd: true, treeUnknownPlace: true });
    // A shell that holds others is judged by them.
    expect(maskedControls({ window: WIN, controls: [ctl("wnd[0]/shellcont/shell", "GuiShell", 0, 0, { subType: "" }), ctl("wnd[0]/shellcont/shell/shellcont[0]/shell", "GuiShell", 0, 0, { subType: "Picture" })] }, m).map((c) => c.subType)).toEqual(["Picture"]);
  });
  test("a group box: its title is boxed, not the fields in it", () => {
    const m = by("KNA1-NAME1", 'wnd[0]/usr/txtKNA1-NAME1  field  Name = "Contoso 77"  (read-only)');
    const controls = [ctl("wnd[0]/usr/boxG", "GuiBox", 10, 10, { text: "Contoso 77", width: 150, height: 90 }), ctl("wnd[0]/usr/txtA-B", "GuiTextField", 20, 50, { text: "x" })];
    const out = decodePng(boxSapGui(white(200, 120), { window: WIN, controls }, m));
    expect([pixel(out, 40, 15), pixel(out, 25, 55)]).toEqual([BLACK, WHITE]);
  });
  test("where the picture starts: the whole window, or its inside without the frame", () => {
    expect(pictureOrigin(WIN, { width: 200, height: 120 })).toEqual({ x: 100, y: 50 });
    // 4 px frame on each side and at the bottom, a 22 px title bar.
    expect(pictureOrigin(WIN, { width: 192, height: 94 })).toEqual({ x: 104, y: 72 });
  });
  test("the picture: listed and password fields black, the field beside them untouched", () => {
    const screen = { windows: [{ id: "wnd[0]", title: "", controls: [{ id: "wnd[0]/usr/cntlGRID/shellcont/shell", type: "GuiShell", name: "shell", grid: { cols: ["NETWR"], titles: ["Net Value"], rowCount: 1, rows: [["7"]] } }] }] } as unknown as Screen;
    const out = decodePng(boxSapGui(white(200, 120), MASK, by("PA0008-BETRG"), screen));
    expect(pixel(out, 20, 15)).toEqual(BLACK);
    expect(pixel(out, 20, 35)).toEqual(BLACK);
    expect(pixel(out, 70, 35)).toEqual(WHITE);
    expect(pixel(out, 120, 80)).toEqual(WHITE);
  });
  // SAP-38 N: VA03's header fields, scrolled out of a small window, were boxed at its top edge, over the menu bar.
  describe("fields scrolled out of the user area", () => {
    // The user area from 30 px to 110 px of the window, scrolled down: menu bar and toolbars above it from 4 px (the
    // title bar above them), the status bar below.
    const USER = { id: "wnd[0]/usr", left: WIN.left, top: WIN.top + 30, width: WIN.width, height: 80, vertical: true };
    const bar = (top: number, height: number) => ({ left: WIN.left, top: WIN.top + top, width: WIN.width, height });
    const SCROLLED: SapGuiMask["window"] = { ...WIN, inner: WIN.top + 4, user: USER, bars: [bar(4, 10), bar(14, 8), bar(22, 8), bar(110, 10)] };
    const field = (name: string, top: number, more: Partial<SapGuiMask["controls"][number]> = {}) => ctl(`wnd[0]/usr/txtVBAK-${name}`, "GuiTextField", 10, top, more);
    const controls = [field("NETWR", -40), field("BSTNK", 5), field("KUNNR", 25), field("VKORG", 60), field("SPART", 105), ctl("wnd[0]/usr/pwdRSYST-BCODE", "GuiPasswordField", 100, 10)];
    const listed = by("VBAK-NETWR, VBAK-BSTNK, VBAK-KUNNR, VBAK-VKORG, VBAK-SPART");
    test("not drawn: no box; in part: boxed where it shows; the menu bar, toolbar and status bar untouched", () => {
      const out = decodePng(boxSapGui(white(200, 120), { window: SCROLLED, controls }, listed));
      expect({ top: pixel(out, 20, 0), menu: pixel(out, 20, 10), toolbar: pixel(out, 20, 27), status: pixel(out, 20, 114), password: pixel(out, 110, 15) }).toEqual({ top: WHITE, menu: WHITE, toolbar: WHITE, status: WHITE, password: WHITE });
      expect({ inPart: pixel(out, 20, 33), whole: pixel(out, 20, 65), atTheBottom: pixel(out, 20, 108) }).toEqual({ inPart: BLACK, whole: BLACK, atTheBottom: BLACK });
    });
    // Where SAP GUI puts the user area is not checked live on every SAP GUI: one in the wrong place would drop the box
    // of a field on screen. So a box is dropped only when the area checks out; otherwise it stays, over the bars too.
    test("a user area that does not check out: every field boxed where SAP GUI says", () => {
      // VKORG on screen at the bottom of the area; BSTNK scrolled out, over the menu bar.
      const shot = (window: SapGuiMask["window"]) => {
        const out = decodePng(boxSapGui(white(200, 120), { window, controls: [field("BSTNK", 5), field("VKORG", 98)] }, listed));
        return { onScreen: pixel(out, 20, 103), scrolledOut: pixel(out, 20, 10) };
      };
      const boxed = { onScreen: BLACK, scrolledOut: BLACK };
      expect({
        checksOut: shot(SCROLLED),
        scrollsSideways: shot({ ...SCROLLED, user: { ...USER, vertical: false, horizontal: true } }),
        noScrollbar: shot({ ...SCROLLED, user: { ...USER, vertical: false } }),
        // A place SAP GUI did not give, read as 0.
        atZero: shot({ ...SCROLLED, user: { ...USER, left: 0, top: 0 } }),
        // The place of the scrolled content, not of the area on screen.
        aboveTheWindow: shot({ ...SCROLLED, user: { ...USER, top: WIN.top - 10 } }),
        overTheToolbars: shot({ ...SCROLLED, user: { ...USER, top: WIN.top + 20 } }),
        overTheTitleBar: shot({ ...SCROLLED, bars: [], user: { ...USER, top: WIN.top + 2 } }),
        overTheStatusBar: shot({ ...SCROLLED, user: { ...USER, height: 90 } }),
        widerThanTheWindow: shot({ ...SCROLLED, user: { ...USER, width: WIN.width + 10 } }),
        // A part of the window without a place: the area cannot be checked against it.
        noBars: shot({ ...WIN, inner: WIN.top + 4, user: USER }),
        noSize: shot({ ...SCROLLED, user: { ...USER, width: 0, height: 0 } }),
      }).toEqual({
        checksOut: { onScreen: BLACK, scrolledOut: WHITE },
        scrollsSideways: boxed,
        noScrollbar: boxed,
        atZero: boxed,
        aboveTheWindow: boxed,
        overTheToolbars: boxed,
        overTheTitleBar: boxed,
        overTheStatusBar: boxed,
        widerThanTheWindow: boxed,
        noBars: boxed,
        noSize: boxed,
      });
    });
    test("an area that scrolls one way: a field is cut that way only", () => {
      const sideways = { ...SCROLLED, user: { ...USER, vertical: false, horizontal: true, width: 100 } };
      const out = decodePng(boxSapGui(white(200, 120), { window: sideways, controls: [field("VKORG", 60, { width: 120 }), field("BSTNK", 5)] }, listed));
      // VKORG from 10 to 130 px, the area to 100 px: boxed to 100; BSTNK, over the menu bar, boxed.
      expect({ cut: pixel(out, 99, 65), past: pixel(out, 110, 65), over: pixel(out, 20, 10) }).toEqual({ cut: BLACK, past: WHITE, over: BLACK });
    });
    test("drawn but where the picture is not: no picture, and why", () => {
      // A picture smaller than the window and no frame can explain it: the fields are not where SAP GUI said.
      expect(() => boxSapGui(white(120, 60), { window: SCROLLED, controls: [field("VKORG", 60)] }, listed)).toThrow("outside the picture SAP GUI took");
      expect(() => boxSapGui(white(120, 60), { window: SCROLLED, controls: [field("NETWR", -40)] }, listed)).not.toThrow();
      // A user area SAP GUI did not give, or one that does not check out: what lies outside the window cannot be told
      // from a field scrolled out.
      expect(() => boxSapGui(white(200, 120), { window: WIN, controls: [field("NETWR", -40)] }, listed)).toThrow("outside the picture SAP GUI took");
      expect(() => boxSapGui(white(200, 120), { window: { ...SCROLLED, user: { ...USER, vertical: false } }, controls: [field("NETWR", -40)] }, listed)).toThrow("outside the picture SAP GUI took");
      expect(() => boxSapGui(white(200, 120), { window: { ...SCROLLED, user: { ...USER, width: 0, height: 0 } }, controls: [ctl("wnd[0]/usr/pwdRSYST-BCODE", "GuiPasswordField", 10, -40)] }, by())).toThrow("outside the picture SAP GUI took");
      // A field SAP GUI gave no size: left where SAP GUI says, outside the picture.
      expect(() => boxSapGui(white(200, 120), { window: SCROLLED, controls: [field("NETWR", -40, { width: 0, height: 0 })] }, listed)).toThrow("outside the picture SAP GUI took");
      // Without a list, a password field only.
      expect(() => boxSapGui(white(200, 120), { window: WIN, controls: [field("NETWR", -40)] }, by())).not.toThrow();
    });
  });
  test("a host that says nothing of where the fields are: no picture, and why", () => {
    expect(() => boxSapGui(white(10, 10), undefined, by())).toThrow("SAP GUI did not say where its fields are");
  });
  test("through the surface: the host is asked for every field when a list is set", async () => {
    setMasker(by("PA0008-BETRG"));
    const asked: Record<string, unknown>[] = [];
    const sessions = fixtureSessions();
    const host: Transport = {
      async request<T>(op: string, params: Record<string, unknown> = {}): Promise<T> {
        if (op === "sessions") return sessions as T;
        if (op === "screen") return { transaction: "PA30", program: "MP000800", screen: "2010", language: "EN", activeWindow: "wnd[0]", windows: [] } as T;
        if (op === "screenshot") {
          asked.push(params);
          return { png: white(200, 120).toString("base64"), mask: MASK } as T;
        }
        throw new Error(`UNKNOWN_OP: ${op}`);
      },
      close() {},
    };
    const s = sapguiSurface({}, { platform: "win32", transport: host });
    const d = await s.open((await s.discover())[0]!);
    const out = decodePng(await d.screenshot());
    // Two pictures, each with every field (the second says where they were right after the first).
    const one = { session: d.info.id.replace(/^sapgui:/, ""), mask: "all" };
    expect(asked).toEqual([one, one]);
    expect(pixel(out, 20, 35)).toEqual(BLACK);
    expect(pixel(out, 70, 35)).toEqual(WHITE);
  });

  // 0.9.0 hunt (review-surfaces F5): the grid's rows were read one request before the picture, with no check after it.
  // A person who scrolled the grid in between could show a listed value in a grid judged safe from the rows before.
  describe("the screen is read before and after the picture", () => {
    const GRID = "wnd[0]/usr/cntlGRID/shellcont/shell";
    const NAME = "wnd[0]/usr/txtKNA1-NAME1";
    const SHOT: SapGuiMask = {
      window: WIN,
      controls: [ctl(NAME, "GuiTextField", 10, 30, { text: "Example Supplies 7" }), ctl(GRID, "GuiShell", 100, 70, { subType: "GridView", columns: ["X"], titles: ["X"], width: 80, height: 40 })],
    };
    /** A screen with the listed field and a grid of one unlisted column, whose only cell is `cell`. */
    const screenOf = (cell: string) => ({
      transaction: "XD03",
      program: "SAPMF02D",
      screen: "0110",
      language: "EN",
      activeWindow: "wnd[0]",
      windows: [
        {
          id: "wnd[0]",
          title: "Display Customer",
          controls: [
            { id: NAME, type: "GuiTextField", name: "KNA1-NAME1", text: "Example Supplies 7", label: "Name", changeable: false },
            { id: GRID, type: "GuiShell", name: "shell", sub: "GridView", grid: { cols: ["X"], titles: ["X"], rowCount: 1, rows: [[cell]] } },
          ],
        },
      ],
    });
    /**
     * A host whose n-th read of the screen shows `cells[n]` in the grid, and whose n-th picture comes with `masks[n]`, where
     * SAP GUI says its fields are right before it (each the last one from then on).
     */
    async function driverOn(cells: string[], masks: SapGuiMask[] = [SHOT]) {
      const asked: string[] = [];
      let reads = 0;
      let shots = 0;
      const sessions = fixtureSessions();
      const host: Transport = {
        async request<T>(op: string): Promise<T> {
          if (op === "sessions") return sessions as T;
          asked.push(op);
          if (op === "screen") return screenOf(cells[Math.min(reads++, cells.length - 1)]!) as T;
          if (op === "screenshot") return { png: white(200, 120).toString("base64"), mask: masks[Math.min(shots++, masks.length - 1)] } as T;
          throw new Error(`UNKNOWN_OP: ${op}`);
        },
        close() {},
      };
      const s = sapguiSurface({}, { platform: "win32", transport: host });
      const d = await s.open((await s.discover())[0]!);
      asked.length = 0;
      return { d, asked };
    }
    const gridPixel = (png: Buffer) => pixel(decodePng(png), 120, 80);

    test("a still screen: one picture; the grid without a listed value stays readable", async () => {
      setMasker(by("KNA1-NAME1"));
      const { d, asked } = await driverOn(["Exampletown"]);
      const out = await d.screenshot();
      // Read, two pictures (the second says where the fields were right after the first), read.
      expect(asked).toEqual(["screen", "screenshot", "screenshot", "screen"]);
      expect(gridPixel(out)).toEqual(WHITE);
      // The listed field itself is boxed.
      expect(pixel(decodePng(out), 20, 35)).toEqual(BLACK);
    });

    test("the grid scrolled to a listed value between the read and the picture: taken again, and boxed", async () => {
      setMasker(by("KNA1-NAME1"));
      const { d, asked } = await driverOn(["Exampletown", "Example Supplies 7"]);
      const out = await d.screenshot();
      // Read, pictures, read (the grid changed), pictures, read (the same): boxed from the rows the last pictures show.
      expect(asked).toEqual(["screen", "screenshot", "screenshot", "screen", "screenshot", "screenshot", "screen"]);
      expect(gridPixel(out)).toEqual(BLACK);
    });

    test("the grid scrolled away from a listed value meanwhile: taken again, and readable", async () => {
      setMasker(by("KNA1-NAME1"));
      const { d, asked } = await driverOn(["Example Supplies 7", "Exampletown"]);
      const out = await d.screenshot();
      expect(asked).toEqual(["screen", "screenshot", "screenshot", "screen", "screenshot", "screenshot", "screen"]);
      expect(gridPixel(out)).toEqual(WHITE);
    });

    test("a screen that changes around both pictures: no picture, and why", async () => {
      setMasker(by("KNA1-NAME1"));
      const { d, asked } = await driverOn(["a", "b", "Example Supplies 7", "d"]);
      await expect(d.screenshot()).rejects.toThrow("No screenshot: the screen changed while the picture was taken, twice");
      expect(asked).toEqual(["screen", "screenshot", "screenshot", "screen", "screenshot", "screenshot", "screen"]);
    });

    // 0.9.1 (SAP-246): SAP GUI says where its fields are right before it takes the picture (host-lib.ps1 Op-Screenshot:
    // Shot-Mask, then HardCopy). A person who scrolls the screen, drags a splitter or resizes the window in between moves
    // a listed field away from its box, and no read of the screen says so (a form's scroll position is not even kept).
    describe("a field that moves between where SAP GUI says it is and the picture", () => {
      const at = (top: number): SapGuiMask => ({ ...SHOT, controls: [ctl(NAME, "GuiTextField", 10, top, { text: "Example Supplies 7" }), ...SHOT.controls.slice(1)] });
      const field = (png: Buffer, top: number) => pixel(decodePng(png), 20, top + 5);

      test("moved once: taken again, and boxed where the picture shows it", async () => {
        setMasker(by("KNA1-NAME1"));
        // Where SAP GUI said the field was before the first picture, and where it was right after it.
        const { d, asked } = await driverOn(["Exampletown"], [at(30), at(60), at(60)]);
        const out = await d.screenshot();
        expect(field(out, 60)).toEqual(BLACK);
        expect(asked).toEqual(["screen", "screenshot", "screenshot", "screen", "screenshot", "screenshot", "screen"]);
        expect(field(out, 30)).toEqual(WHITE);
      });

      test("nothing on the screen to box: one picture, as a move shows nothing listed", async () => {
        setMasker(by("KNA1-ORT01"));
        const { d, asked } = await driverOn(["Exampletown"], [at(30), at(60)]);
        const out = await d.screenshot();
        expect(asked).toEqual(["screen", "screenshot", "screen"]);
        expect(field(out, 30)).toEqual(WHITE);
      });

      test("moving on: no picture, and why", async () => {
        setMasker(by("KNA1-NAME1"));
        const { d, asked } = await driverOn(["Exampletown"], [at(30), at(60), at(30), at(60)]);
        await expect(d.screenshot()).rejects.toThrow("No screenshot: the screen changed while the picture was taken, twice");
        expect(asked).toEqual(["screen", "screenshot", "screenshot", "screen", "screenshot", "screenshot", "screen"]);
      });
    });

    test("two reads of one screen are the same whatever order the host wrote their keys in", () => {
      const a = { transaction: "XD03", windows: [{ id: "wnd[0]", controls: [{ id: "a", text: "x", grid: { rows: [["1", "2"]], first: 0 } }] }] };
      const b = { windows: [{ controls: [{ grid: { first: 0, rows: [["1", "2"]] }, text: "x", id: "a" }], id: "wnd[0]" }], transaction: "XD03" };
      expect(screenKey(a)).toBe(screenKey(b));
      // A row more, a cell moved, another first row: not the same.
      expect(screenKey({ ...a, windows: [{ id: "wnd[0]", controls: [{ id: "a", text: "x", grid: { rows: [["2", "1"]], first: 0 } }] }] })).not.toBe(screenKey(a));
      expect(screenKey({ ...a, windows: [{ id: "wnd[0]", controls: [{ id: "a", text: "x", grid: { rows: [["1", "2"]], first: 20 } }] }] })).not.toBe(screenKey(a));
      expect(screenKey([undefined, null, 1, "a"])).toBe('[null,null,1,"a"]');
    });

    test("without a list nothing is read around the picture: one request, as before", async () => {
      setMasker(by());
      const { d, asked } = await driverOn(["a", "b"]);
      await d.screenshot();
      expect(asked).toEqual(["screenshot"]);
    });
  });
});

describe("sap_screenshot's answer", () => {
  test("with a list a line says what can still show; without one, the picture alone", async () => {
    for (const list of ["IBAN", ""]) {
      const surface = new FakeSurface("webgui");
      surface.add({ id: "chrome:1", transaction: "FK03" });
      const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [surface], mask: by(list) });
      const client = new Client({ name: "t", version: "0" });
      const [a, b] = InMemoryTransport.createLinkedPair();
      await Promise.all([server.connect(a), client.connect(b)]);
      const r = (await client.callTool({ name: "sap_screenshot", arguments: {} })) as { content: { type: string; text?: string }[] };
      expect(r.content.map((c) => c.text ?? c.type)).toEqual(list ? ["image", SHOT_LIMIT] : ["image"]);
      await client.close();
    }
  });
});

describe("the DIAG method", () => {
  test("with a list: no picture, and the answer says why", async () => {
    setMasker(by("PA0008-BETRG"));
    const d = Object.create(DiagDriver.prototype) as DiagDriver;
    await expect(d.screenshot()).rejects.toThrow(DIAG_MASK_REFUSAL);
  });
});

describe("the guard: the same verdicts with a list", () => {
  const name = (id: string) => id.slice(id.lastIndexOf("/") + 1);
  const field = (id: string, text: string): Control => ({ id, type: "GuiTextField", name: name(id).replace(/^[a-z]+/, ""), text, tip: "", changeable: true });
  const S: Screen = {
    transaction: "PA30",
    program: "MP000800",
    screen: "2010",
    language: "EN",
    activeWindow: "wnd[0]",
    windows: [
      {
        id: "wnd[0]",
        title: "Change Basic Pay",
        controls: [
          { id: "wnd[0]", type: "GuiMainWindow", name: "wnd[0]", text: "Change Basic Pay", tip: "", changeable: false },
          { id: "wnd[0]/tbar[0]/btn[11]", type: "GuiButton", name: "btn[11]", text: "", tip: "Save   (Ctrl+S)", changeable: true },
          { id: "wnd[0]/tbar[0]/btn[3]", type: "GuiButton", name: "btn[3]", text: "", tip: "Back   (F3)", changeable: true },
          field("wnd[0]/usr/txtPA0008-BETRG", "5000"),
        ],
      },
    ],
  };
  const ACTIONS: Action[] = [
    { do: "set", id: "wnd[0]/usr/txtPA0008-BETRG", value: "6000" },
    { do: "press", id: "wnd[0]/tbar[0]/btn[11]" },
    { do: "key", key: 11 },
    { do: "press", id: "wnd[0]/tbar[0]/btn[3]" },
    { do: "okcode", value: "/nPA20" },
  ];
  const verdicts = (env: Record<string, string>) => {
    const policy = policyFromEnv({ SAP_WRITE: "off", ...env });
    return ACTIONS.map((raw) => {
      const a = normalizeAction(raw);
      const r = assess(S, a, a.id ? resolve(S, a.id) : undefined);
      return [r.risk, decide(policy, a, r).run];
    });
  };
  test("SAP_WRITE=off: Save refused, reads run, with and without SAP_MASK_FIELDS", () => {
    const without = verdicts({});
    setMasker(by("PA0008-BETRG, Save, 5000", 'wnd[0]/usr/txtPA0008-BETRG  field  Amount = "5000"  (edit)'));
    const withList = verdicts({ SAP_MASK_FIELDS: "PA0008-BETRG, Save, 5000" });
    expect(withList).toEqual(without);
    expect(without.map((v) => v[1])).toEqual([true, false, false, true, true]);
    expect(policyFromEnv({ SAP_WRITE: "off", SAP_MASK_FIELDS: "X" })).toEqual(policyFromEnv({ SAP_WRITE: "off" }));
  });
});

/** A page for maskedShot that answers `items` in turn, one set per read. */
function fakePage(reads: (() => unknown)[], detached = false) {
  let n = 0;
  const frame = {
    parentFrame: () => null,
    isDetached: () => detached,
    evaluate: async () => {
      const r = reads[Math.min(n++, reads.length - 1)]!;
      return r();
    },
  };
  return { frames: () => [frame], mainFrame: () => frame } as unknown as Page;
}
const item = (x: number, secret = true) => ({ ids: [], labels: [], secret, column: false, x, y: 1, w: 3, h: 2 });

describe("browser tabs: when boxing is not possible", () => {
  test("a screen that moves under the picture, twice: no picture", async () => {
    let x = 0;
    let shots = 0;
    const page = fakePage([() => ({ items: [item(x++)], texts: [], groups: [], canvas: 0, vw: 20, vh: 10, dpr: 1, pinched: false })]);
    await expect(maskedShot(page, async () => (shots++, white(20, 10)), by())).rejects.toThrow(MOVING_REFUSAL);
    expect(shots).toBe(2);
  });
  test("a screen still after one move: taken again and boxed", async () => {
    let n = 0;
    const page = fakePage([() => ({ items: [item(n++ < 1 ? 0 : 5)], texts: [], groups: [], canvas: 0, vw: 20, vh: 10, dpr: 1, pinched: false })]);
    const out = decodePng(await maskedShot(page, async () => white(20, 10), by()));
    expect(pixel(out, 6, 2)).toEqual(BLACK);
    expect(pixel(out, 1, 2)).toEqual(WHITE);
  });
  test("the driver's view teaches the values first, and again after the picture; no list, no read", async () => {
    const text = (t: string, x: number) => ({ t, p: -1, caption: false, x, y: 1, w: 3, h: 2 });
    const page = fakePage([() => ({ items: [], texts: [text("4500001234", 0), text("4500001235", 10)], groups: [], canvas: 0, vw: 20, vh: 10, dpr: 1, pinched: false })]);
    let looks = 0;
    const look = async () => (looks++, 'wnd[0]/usr/txtA-A  field  Order No = "4500001234"');
    const out = decodePng(await maskedShot(page, async () => white(20, 10), by("Order No"), look));
    expect([pixel(out, 1, 2), pixel(out, 11, 2), looks]).toEqual([BLACK, WHITE, 2]);
    await maskedShot(page, async () => white(20, 10), by(), look);
    expect(looks).toBe(2);
  });
  test("a frame that cannot be read: no picture; one that went away is left out", async () => {
    const boom = () => {
      throw new Error("Execution context was destroyed");
    };
    await expect(maskedShot(fakePage([boom]), async () => white(4, 4), by())).rejects.toThrow(FRAME_REFUSAL);
    expect(decodePng(await maskedShot(fakePage([boom], true), async () => white(4, 4), by())).width).toBe(4);
  });
  test("a label entry of several words boxes a Fiori chart, field and column by the property written without blanks", async () => {
    const m = by('"Purchase Order","Net Value"', 'VizFrame #chart1 "Spend": data: Supplier=ACME NetValue=71000');
    const at = (x: number) => ({ labels: [], secret: false, x, y: 1, w: 2, h: 2 });
    const page = fakePage([
      () => ({
        items: [
          { ...at(1), ids: ["chart1"], column: false, chart: "ui5" },
          { ...at(5), ids: ["fe::ObjectPage::FieldGroup::PurchaseOrder::Field"], column: false },
          { ...at(9), ids: [], column: true, labels: ["NetValue"] },
          { ...at(13), ids: ["Supplier"], column: false },
        ],
        texts: [],
        groups: [],
        canvas: 0,
        vw: 20,
        vh: 10,
        dpr: 1,
        pinched: false,
      }),
    ]);
    expect((await maskBoxes(page, m)).boxes.map((b) => b.x + 1)).toEqual([1, 5, 9]);
  });

  test("a canvas with a list: no picture; without a list the picture comes", async () => {
    const canvas = () => fakePage([() => ({ items: [], texts: [], groups: [], canvas: 1, vw: 4, vh: 4, dpr: 1, pinched: false })]);
    await expect(maskedShot(canvas(), async () => white(4, 4), by("IBAN"))).rejects.toThrow(CANVAS_REFUSAL);
    expect(decodePng(await maskedShot(canvas(), async () => white(4, 4), by())).width).toBe(4);
  });
});

/** A 60x20 red field at (300,200) on white. */
const RED = "position:absolute;left:300px;top:200px;width:60px;height:20px;background:#f00;color:#f00;border:0;margin:0;padding:0";
/** How much of a picture is still red. */
function reds(png: Buffer): number {
  const p = decodePng(png);
  let n = 0;
  for (let i = 0; i < p.px.length; i += p.bpp) if ((p.px[i] as number) > 200 && (p.px[i + 1] as number) < 60 && (p.px[i + 2] as number) < 60) n++;
  return n;
}
const PASSWORD_PAGE = `<!doctype html><body style="margin:0;background:#fff"><input type="password" value="x" style="${RED}">`;

describe.skipIf(!process.env.SAP_TEST_CHROME)("Chromium: every browser driver's screenshot is masked", () => {
  const tab = (page: Page) => ({ id: "T1", title: "", url: page.url(), page }) as unknown as ChromeTab;
  const DRIVERS: [string, (page: Page) => Driver][] = [
    ["Fiori", (page) => new FioriDriver(tab(page), { id: "chrome:T1", surface: "fiori", where: "t" }, 1, { recordReplay: false, idleTimeoutMs: 1000 })],
    ["Web Dynpro", (page) => new WebDynproDriver({ id: "chrome:T1", surface: "webdynpro", where: "t" }, page, {})],
    ["a tab with no launchpad", (page) => new PendingTab(tab(page), { id: "chrome:T1", surface: "fiori", where: "t" })],
  ];
  for (const [name, open] of DRIVERS)
    test(name, async () => {
      const { context, page } = await openTestPage({ viewport: { width: 400, height: 300 } });
      try {
        await page.setContent(PASSWORD_PAGE);
        expect(reds(await page.screenshot())).toBe(1200);
        expect(reds(await open(page).screenshot())).toBe(0);
      } finally {
        await context.close();
      }
    }, 20_000);

  test("Web GUI, attached to a browser zoomed to 125 % and to 80 %: password and listed field are boxed where the picture shows them", async () => {
    const lsdata = `lsdata="{0:'x',20:{SID:'wnd[0]/usr/txtVBAK-NETWR',Type:'GuiTextField'}}"`;
    const html = `${PASSWORD_PAGE}${["SYSTEM:ABC", "CLIENT:100", "USER:TEST"].map((e) => `<span id="sysInfoAreaMenuItemSAPITS_MBAR_${e.split(":")[0]}" lsdata="{13:'${e.split(":")[1]}'}"></span>`).join("")}<input ${lsdata} value="1250.50" style="${RED.replace("top:200px", "top:100px")}">`;
    const site = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(html, { headers: { "content-type": "text/html" } }) });
    try {
      for (const zoom of [1.25, 0.8]) {
        const dir = await mkdtemp(join(tmpdir(), "mask-zoom-"));
        await mkdir(join(dir, "Default"));
        await writeFile(join(dir, "Default", "Preferences"), JSON.stringify({ partition: { default_zoom_level: { x: Math.log(zoom) / Math.log(1.2) } } }));
        const context = await chromium.launchPersistentContext(dir, { executablePath: process.env.SAP_TEST_CHROME!, viewport: null, args: ["--remote-debugging-port=0", "--window-size=800,700"] });
        try {
          const page = context.pages()[0]!;
          await page.goto(new URL("/sap(x)/bc/gui/sap/its/webgui?sap-client=100", site.url).href);
          expect(await page.evaluate(() => window.devicePixelRatio)).toBeCloseTo(zoom, 3);
          const surface = webguiSurface({ SAP_CHROME_CDP: `http://127.0.0.1:${(await devToolsActivePort(dir)).port}` });
          const driver = await surface.open((await surface.discover())[0]!);
          const [plain, field] = [reds(await page.screenshot()), Math.round(60 * zoom) * Math.round(20 * zoom)];
          expect(plain).toBe(2 * field);
          // Without a list the password alone, with one the listed field too.
          expect(reds(await driver.screenshot())).toBe(field);
          expect(reds(await maskedScreenshotTab(page, undefined, by("VBAK-NETWR")))).toBe(0);
        } finally {
          await disconnectChrome();
          await context.close();
          await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
        }
      }
    } finally {
      site.stop(true);
    }
  }, 60_000);
});

describe.skipIf(!process.env.SAP_TEST_CHROME)("Chromium: a page whose positions are not the picture's, or that does not answer", () => {
  /** The masked picture's red pixels, or why there is none. */
  async function red(html: string, list = "", view = "", ready?: (page: Page) => Promise<unknown>): Promise<number | string> {
    const { context, page } = await openTestPage({ viewport: { width: 600, height: 400 } });
    try {
      await page.setContent(`<!doctype html><body style="margin:0;background:#fff">${html}`);
      await ready?.(page);
      return await maskedScreenshotTab(page, async () => view, by(list)).then(reds, (e: Error) => e.message);
    } finally {
      await context.close();
    }
  }

  test("pinch zoom: no picture; without a field to box the picture comes", async () => {
    const pinch = async (page: Page) => (await page.context().newCDPSession(page)).send("Emulation.setPageScaleFactor", { pageScaleFactor: 1.8 });
    expect(await red(PASSWORD_PAGE, "", "", pinch)).toBe(PINCH_REFUSAL);
    expect(await red("<p>text</p>", "", "", pinch)).toBe(0);
  }, 20_000);

  test("a frame with a border and padding is boxed right; one scaled or turned by CSS is refused, moved is not", async () => {
    const frame = (style: string, around = "") => `<div style="${around}"><iframe style="width:500px;height:300px;border:0;${style}" srcdoc="<body style='margin:0'><input type='password' style='position:absolute;left:100px;top:50px;width:60px;height:20px;background:#f00;border:0'>"></iframe></div>`;
    const loaded = (page: Page) => page.frames()[1]!.waitForSelector("input");
    expect(await red(frame("border:10px solid #ccc;padding:15px 0 0 25px"), "", "", loaded)).toBe(0);
    expect(await red(frame("transform:translate(20px,10px)"), "", "", loaded)).toBe(0);
    for (const [style, around] of [["transform:scale(.6)"], ["zoom:.6"], ["scale:.6"], ["rotate:5deg"], ["", "zoom:1.5"], ["", "transform:scale(1.2)"]] as [string, string?][]) expect([style, around, await red(frame(style, around), "", "", loaded)]).toEqual([style, around, SCALED_REFUSAL]);
  }, 40_000);

  test("a password shown as text is boxed by its autocomplete, its name or its id; a user name is not", async () => {
    const input = (more: string) => `<input value="x" style="${RED}" ${more}>`;
    for (const secret of ['autocomplete="current-password"', 'autocomplete="section-a new-password"', 'name="sap-password"', 'id="__xmlview0--password-inner"', 'id="PASSWORD_FIELD"']) expect([secret, await red(input(secret))]).toEqual([secret, 0]);
    for (const plain of ['autocomplete="username"', 'name="sap-user"', 'id="passwordPolicyText"']) expect([plain, await red(input(plain))]).toEqual([plain, 1200]);
  }, 40_000);

  test("a chart drawn as SVG: boxed when a listed property is in its data, left when none is, refused when its data is not known", async () => {
    // UI5's part the page asks: a registry with one chart.
    const chart = `<div id="c1" style="position:absolute;left:50px;top:50px;width:200px;height:100px"><svg width="200" height="100"><rect x="20" y="20" width="60" height="20" fill="#f00"></rect></svg></div>`;
    const ui5 = `<script>window.sap={ui:{require:()=>({registry:{all:()=>({c1:{isA:(t)=>[].concat(t).includes("sap.viz.ui5.controls.VizFrame"),getDomRef:()=>document.getElementById("c1")}})}})}}</script>`;
    const view = "sap.viz.ui5.controls.VizFrame id=c1 data: 1 points: Region=EMEA, NetAmount=4711.25 | labels: 4711.25";
    expect(await red(chart + ui5, "NetAmount", view)).toBe(0);
    expect(await red(chart + ui5, "Supplier", view)).toBe(1200);
    expect(await red(chart + ui5, "NetAmount")).toBe(CANVAS_REFUSAL);
    expect(await red(chart + ui5, "NetAmount", "sap.viz.ui5.controls.VizFrame id=c1 data:  | labels: 4711.25")).toBe(CANVAS_REFUSAL);
    expect(await red(chart + ui5)).toBe(1200);
    // Found by the view's id where UI5 does not answer.
    expect(await red(chart, "NetAmount", view)).toBe(0);
  }, 40_000);

  test("a frame that never answers: refused in time when it is in view, left out when it is not", async () => {
    const site = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Promise<Response>(() => {}) });
    const { context, page } = await openTestPage({ viewport: { width: 400, height: 300 } });
    try {
      const shot = async (style: string) => {
        await page.setContent(`${PASSWORD_PAGE}<iframe src="${site.url.href}" style="position:absolute;${style}"></iframe>`, { waitUntil: "commit" });
        await page.locator("input").waitFor();
        return maskBoxes(page, by(), 500).then((r) => r.boxes.length, (e: Error) => e.message);
      };
      expect(await shot("left:0;top:0")).toBe(FRAME_REFUSAL);
      expect(await shot("left:0;top:5000px")).toBe(1);
      expect(await shot("display:none")).toBe(1);
    } finally {
      await context.close();
      site.stop(true);
    }
  }, 30_000);

  test("a tab with a browser dialog open: an answer in time, not a call that never ends", async () => {
    const { context, page } = await openTestPage({ viewport: { width: 400, height: 300 } });
    try {
      await page.setContent(PASSWORD_PAGE);
      const opened = new Promise<Dialog>((done) => page.once("dialog", done));
      page.evaluate(() => alert("x")).catch(() => {});
      const dialog = await opened;
      expect(await maskBoxes(page, by(), 500).then(() => "", (e: Error) => e.message)).toBe(FRAME_REFUSAL);
      await dialog.dismiss();
    } finally {
      await context.close();
    }
  }, 20_000);
});

describe.skipIf(!process.env.SAP_TEST_CHROME)("Chromium: boxes from the DOM, in every frame", () => {
  const at = (x: number, y: number, w: number, h: number, bg: string) => `position:absolute;left:${x}px;top:${y}px;width:${w}px;height:${h}px;background:${bg};border:0;margin:0;padding:0;color:${bg}`;
  const PAGE = `<!doctype html><html><body style="margin:0;background:#fff">
<input lsdata="{0:'x',20:{ModalNo:0,SID:'wnd[0]/usr/pwdRSYST-BCODE',Type:'GuiPasswordField'}}" style="${at(10, 10, 80, 20, "#f00")}">
<input lsdata='{"SID":"wnd[0]/usr/txtPA0008-BETRG","Type":"GuiTextField"}' value="5000" style="${at(10, 40, 80, 20, "#0f0")}">
<input data-ls="{SID:'wnd[0]/usr/txtPA0008-WAERS',Type:'GuiTextField'}" value="EUR" style="${at(100, 40, 80, 20, "#00f")}">
<label for="__xmlview0--salary" style="${at(10, 70, 80, 20, "#fff")};color:#000">Annual Salary:</label>
<div id="__xmlview0--salary" style="${at(100, 70, 80, 20, "#ff0")}">50000</div>
<input id="__xmlview0--iban-inner" value="DE00" style="${at(190, 70, 80, 20, "#0ff")}">
<input type="password" value="secret" style="${at(190, 10, 80, 20, "#f0f")}">
<div id="__xmlview0--po" data-sap-ui="__xmlview0--po" style="${at(190, 100, 100, 20, "#c00")}"><span style="color:#000">=4500</span><input id="__xmlview0--po-inner" style="position:absolute;left:60px;top:0;width:40px;height:20px;border:0;background:#c00"></div>
<label for="__xmlview0--po-inner" style="${at(190, 125, 100, 10, "#fff")}">PO</label>
<table style="position:absolute;left:10px;top:100px;border-collapse:collapse;font-size:10px;white-space:nowrap"><tr><th style="width:60px;height:20px;background:#888">Net Value</th><th style="width:60px;background:#888">Item</th></tr>
<tr><td style="height:20px;background:#0a0">100</td><td style="background:#00a">10</td></tr></table>
<iframe srcdoc="<body style='margin:0'><label for='w'>Bank Account</label><input id='w' style='position:absolute;left:50px;top:5px;width:60px;height:20px;background:#a0a;border:0'></body>" style="${at(10, 160, 200, 40, "#fff")}"></iframe>
</body></html>`;
  const LIST = by("PA0008-BETRG, Annual Salary, iban, Net Value, Bank Account, PO");

  test("Web GUI lsdata (both forms), labels, UI5 ids, column titles, a frame; unlisted fields untouched", async () => {
    const { context, page } = await openTestPage({ viewport: { width: 300, height: 220 } });
    try {
      await page.setContent(PAGE);
      await page.frames()[1]?.waitForLoadState();
      const out = decodePng(await maskedScreenshotTab(page, undefined, LIST));
      const at = (x: number, y: number) => pixel(out, x, y);
      expect(at(50, 20)).toEqual(BLACK); // Web GUI password field
      expect(at(230, 20)).toEqual(BLACK); // HTML password
      expect(at(50, 50)).toEqual(BLACK); // PA0008-BETRG (S/4 JSON lsdata)
      expect(at(140, 50)).toEqual([0, 0, 255]); // PA0008-WAERS, not listed
      expect(at(140, 80)).toEqual(BLACK); // by its label
      expect(at(230, 80)).toEqual(BLACK); // by its UI5 id
      expect(at(40, 110)).toEqual(BLACK); // column title
      expect(at(40, 130)).toEqual(BLACK); // its cell
      expect(at(100, 130)).toEqual([0, 0, 170]); // the next column
      expect(at(200, 110)).toEqual(BLACK); // a UI5 multi-input: its tokens too, not only the inner input
      expect(at(90, 175)).toEqual(BLACK); // in the frame
      expect(at(150, 195)).toEqual(WHITE); // the frame, outside the field
      // Without a list, only the password fields.
      const plain = decodePng(await maskedScreenshotTab(page, undefined, by()));
      expect(pixel(plain, 50, 20)).toEqual(BLACK);
      expect(pixel(plain, 50, 50)).toEqual([0, 255, 0]);
    } finally {
      await context.close();
    }
  }, 20_000);

  test("a high-DPI tab: the boxes are scaled to the picture", async () => {
    const { context, page } = await openTestPage({ viewport: { width: 300, height: 220 }, deviceScaleFactor: 2 });
    try {
      await page.setContent(PAGE);
      const out = decodePng(await maskedScreenshotTab(page, undefined, LIST));
      expect(out.width).toBe(600);
      expect(pixel(out, 100, 100)).toEqual(BLACK);
      expect(pixel(out, 280, 100)).toEqual([0, 0, 255]);
    } finally {
      await context.close();
    }
  }, 20_000);

  test("a canvas with a list: refused, with the reason", async () => {
    const { context, page } = await openTestPage({ viewport: { width: 200, height: 100 } });
    try {
      await page.setContent(`<canvas width="100" height="60"></canvas>`);
      await expect(maskedScreenshotTab(page, undefined, by("IBAN"))).rejects.toThrow(CANVAS_REFUSAL);
      expect(decodePng(await maskedScreenshotTab(page, undefined, by())).width).toBe(200);
      expect((await page.frames()[0]!.evaluate(maskCandidates, true)).canvas).toBe(1);
    } finally {
      await context.close();
    }
  }, 20_000);

  /** The picture of `html` with a list, after the driver's look gave `view`. */
  async function shot(html: string, list: string, view = ""): Promise<{ box: (id: string) => Promise<number[]>; done: () => Promise<void> }> {
    const { context, page } = await openTestPage({ viewport: { width: 600, height: 400 } });
    await page.setContent(`<!doctype html><style>body{margin:0;font:12px sans-serif;color:#080}td,th{padding:4px 8px;text-align:left}</style>${html}`);
    const png = decodePng(await maskedScreenshotTab(page, async () => view, by(list)));
    return {
      done: () => context.close(),
      // The middle of the element's text: green letters or white when it shows. A black row through it when boxed.
      box: async (id) => {
        const r = await page.locator(`[id="${id}"]`).evaluate((e) => {
          const n = document.createRange();
          n.selectNodeContents(e);
          const b = e instanceof HTMLInputElement || e.shadowRoot ? e.getBoundingClientRect() : n.getBoundingClientRect();
          return { x: b.x, y: b.y, w: b.width, h: b.height };
        });
        const seen = new Set<string>();
        for (let x = Math.ceil(r.x); x < r.x + r.w - 1; x++) for (let y = Math.ceil(r.y); y < r.y + r.h - 1; y++) seen.add(pixel(png, x, y).join());
        return seen.size === 1 && seen.has("0,0,0") ? BLACK : WHITE;
      },
    };
  }

  test("E: a Web GUI table column listed by its title: every cell, the heading in a table of its own", async () => {
    for (const ls of [(t: string, sid: string) => `lsdata="{20:{SID:'${sid}',Type:'${t}'}}"`, (t: string, sid: string) => `lsdata='{"SID":"${sid}","Type":"${t}"}'`]) {
      const cell = (r: number, c: number, name: string, v: string) => `<td lsmatrixrowindex="${r}" lsmatrixcolindex="${c}"><span id="c${r}${c}" ${ls("GuiTextField", `wnd[0]/usr/tblSAPMZITEMS/txtZITEM-${name}[${c - 1},${r - 1}]`)}>${v}</span></td>`;
      const s = await shot(
        `<div ${ls("GuiTableControl", "wnd[0]/usr/tblSAPMZITEMS")}>
<table><tr><th lsmatrixrowindex="0" lsmatrixcolindex="1" style="width:80px"><span id="h1">Item</span></th><th lsmatrixrowindex="0" lsmatrixcolindex="2" style="width:120px"><span id="h2">Description</span></th></tr></table>
<table><tr>${cell(1, 1, "POSNR", "10")}${cell(1, 2, "TEXT1", "Pump")}</tr><tr>${cell(2, 1, "POSNR", "20")}${cell(2, 2, "TEXT1", "ab")}</tr></table></div>`,
        "Description",
      );
      try {
        expect([await s.box("c12"), await s.box("c22"), await s.box("c11"), await s.box("c21"), await s.box("h1")]).toEqual([BLACK, BLACK, WHITE, WHITE, WHITE]);
      } finally {
        await s.done();
      }
    }
  }, 20_000);

  test("F: Fiori object page fields and values under a list row, by their labels", async () => {
    const s = await shot(
      `<div class="sapUiFormCLElement"><div><span class="sapMLabel" id="l1">Supplier:</span></div><div><span id="v1">Ex</span></div></div>
<div class="sapUiFormCLElement"><div><span class="sapMLabel" id="l2">Plant:</span></div><div><span id="v2">1010</span></div></div>
<div><span id="fe::PurchaseOrderNetAmount::Label" class="sapMTitle">Net Order Value</span></div><div id="fe::PurchaseOrderNetAmount::Value"><span id="v3">7</span> <span id="v3u">EUR</span></div>
<table><tr class="sapMListTblSubRow"><td><div class="sapMListTblSubCnt">
<div class="sapMListTblSubCntRow"><div class="sapMListTblSubCntHdr" id="h4">Net Order Value</div><div class="sapMListTblSubCntSpr">:</div><div class="sapMListTblSubCntVal"><span id="v4">8</span></div></div>
<div class="sapMListTblSubCntRow"><div class="sapMListTblSubCntHdr">Company</div><div class="sapMListTblSubCntVal"><span id="v5">1010</span></div></div></div></td></tr></table>`,
      "Supplier, Net Order Value",
    );
    try {
      expect(Object.fromEntries(await Promise.all(["v1", "v2", "v3", "v4", "v5", "l1", "l2", "h4"].map(async (id) => [id, (await s.box(id)) === BLACK])))).toEqual({ v1: true, v2: false, v3: true, v4: true, v5: false, l1: false, l2: false, h4: false });
    } finally {
      await s.done();
    }
  }, 20_000);

  test("G: a listed value in a title, in an unlisted field, split over elements, in a shadow root; other text stays", async () => {
    const s = await shot(
      `<h1><span id="t">Order 4500001234</span></h1><h2><span id="n">Order 4500001235</span></h2><input id="i" value="Example Supplies Ltd" style="width:150px">
<div><span id="p0">Total</span> <span id="p1">1.250,00</span><span id="p2">EUR</span></div><div><span id="p3">Example</span> <span id="p4">Supplies Ltd</span></div><div id="host" style="display:inline-block"></div><button><span id="b">Complete</span></button>
<div style="height:20px;overflow:hidden"><div style="height:60px">x</div><div>4500001234</div></div><div><span id="under">Other text</span></div>
<script>host.attachShadow({ mode: "open" }).innerHTML = "<span>4500001234</span>"</script>`,
      "Order No, Name, Amount, Status",
      ['wnd[0]/usr/txtA-A  field  Order No = "4500001234"', 'wnd[0]/usr/txtA-B  field  Name = "Example Supplies Ltd"', 'wnd[0]/usr/txtA-C  field  Amount = "1.250,00 EUR"', 'wnd[0]/usr/txtA-D  field  Status = "Complete"'].join("\n"),
    );
    try {
      expect(Object.fromEntries(await Promise.all(["t", "n", "i", "p0", "p1", "p2", "p3", "p4", "host", "b", "under"].map(async (id) => [id, (await s.box(id)) === BLACK])))).toEqual({ t: true, n: false, i: true, p0: false, p1: true, p2: false, p3: true, p4: true, host: true, b: false, under: false });
    } finally {
      await s.done();
    }
  }, 20_000);

  test("a UI5 grid table's cell is boxed alone, not its table", async () => {
    const cell = (n: number, t: string) => `<td id="__table0-rows-row0-col${n}" role="gridcell" aria-labelledby="c${n}"><span id="x${n}">${t}</span></td>`;
    const s = await shot(`<div data-sap-ui="__table0" id="__table0"><table><tr><td id="c0">Region</td><td id="c1">City</td></tr></table><table><tr>${cell(0, "BE")}${cell(1, "Aa")}</tr></table></div>`, "Region");
    try {
      expect([await s.box("x0"), await s.box("x1")]).toEqual([BLACK, WHITE]);
    } finally {
      await s.done();
    }
  }, 20_000);

  test("a PDF in an iframe, an <embed> or an <object> (an output preview) with a list: refused; the page without it is boxed", async () => {
    // A PDF of one line that prints the listed value: its viewer draws it where no element of the page holds it.
    const pdf = (text: string): Buffer => {
      const stream = `BT /F1 36 Tf 20 60 Td (${text}) Tj ET`;
      const objs = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 150] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
        `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
      ];
      let out = "%PDF-1.4\n";
      const offsets = objs.map((o, i) => {
        const at = out.length;
        out += `${i + 1} 0 obj\n${o}\nendobj\n`;
        return at;
      });
      const xref = out.length;
      out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
      return Buffer.from(out, "latin1");
    };
    const field = `<p style="margin:0;padding:10px">Net Value: <input id="NetValue" aria-label="Net Value" value="4711.00" style="width:100px;height:20px;border:0;background:#0f0"></p>`;
    const style = `style="width:400px;height:200px;border:0"`;
    const pages: Record<string, string> = {
      "/iframe": `${field}<iframe src="/doc.pdf" ${style}></iframe>`,
      "/embed": `${field}<embed src="/doc.pdf" type="application/pdf" ${style}>`,
      "/object": `${field}<object data="/doc.pdf" type="application/pdf" ${style}></object>`,
      "/plain": `${field}<div ${style}></div>`,
    };
    const { createServer: http } = await import("node:http");
    const server = http((req, res) => {
      if (req.url === "/doc.pdf") return void res.writeHead(200, { "content-type": "application/pdf" }).end(pdf("4711.00"));
      const html = pages[req.url ?? ""];
      if (!html) return void res.writeHead(404).end();
      res.writeHead(200, { "content-type": "text/html" }).end(`<!doctype html><body style="margin:0">${html}</body>`);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const { context, page } = await openTestPage({ viewport: { width: 500, height: 300 } });
    try {
      const list = by("Net Value", 'Input #NetValue "Net Value": "4711.00"');
      for (const path of ["/iframe", "/embed", "/object"]) {
        await page.goto(`${base}${path}`);
        // The viewer's frames come after the page's load.
        await page.waitForTimeout(800);
        expect(await maskedScreenshotTab(page, undefined, list).then(() => `${path}: a picture`, (e: Error) => e.message)).toBe(CANVAS_REFUSAL);
        // Without a list: the picture.
        expect(decodePng(await maskedScreenshotTab(page, undefined, by())).width).toBe(500);
      }
      await page.goto(`${base}/plain`);
      const out = decodePng(await maskedScreenshotTab(page, undefined, list));
      const box = await page.locator("#NetValue").boundingBox();
      expect(pixel(out, Math.round(box!.x + box!.width / 2), Math.round(box!.y + box!.height / 2))).toEqual(BLACK);
    } finally {
      await context.close();
      server.close();
    }
  }, 30_000);

  test("a dialog that a listed word names is not boxed whole", async () => {
    const s = await shot(`<div role="dialog" aria-label="Supplier" style="width:300px;height:100px"><span id="x">Pick one</span></div>`, "Supplier");
    try {
      expect(await s.box("x")).toEqual(WHITE);
    } finally {
      await s.done();
    }
  }, 20_000);
});
