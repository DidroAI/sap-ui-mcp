/**
 * host-lib.ps1's screenshot boxes (Shot-Mask, Mask-Walk), run by PowerShell on a window written in PowerShell: the
 * functions that call SAP GUI (G, T) read that window instead. The host says where the user area and the window's
 * other parts are, and whether the area scrolls; a field scrolled out of it, which keeps a place over the toolbar,
 * gets no box there (SAP-38 N). Without a scrollbar, or with a part SAP GUI gives no place, the box stays. Runs where
 * a PowerShell is on the path (the CI runners); the whole host against a fake SAP GUI is test/surfaces/sapgui/e2e.mjs.
 * Made-up names.
 */
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { Masker, parseMaskFields } from "../../../src/mask/mask.js";
import { decodePng, encodePng, type Pixels } from "../../../src/core/png-box.js";
import { boxSapGui, type SapGuiMask } from "../../../src/surfaces/sapgui/mask.js";

const shell = process.platform === "win32" ? "powershell.exe" : Bun.which("pwsh");

const SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$ast = [System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path 'src/surfaces/sapgui/ps/host-lib.ps1'), [ref]$null, [ref]$null)
$want = 'New-List', 'Rel', 'Screen-Rect', 'Mask-Walk', 'Shot-Mask'
foreach ($f in $ast.FindAll({ param($x) $x -is [System.Management.Automation.Language.FunctionDefinitionAst] }, $false)) { if ($want -contains $f.Name) { Invoke-Expression $f.Extent.Text } }
foreach ($s in $ast.FindAll({ param($x) $x -is [System.Management.Automation.Language.AssignmentStatementAst] -and $x.Left.Extent.Text -eq '$MASK_TYPES' }, $false)) { Invoke-Expression $s.Extent.Text }
# A window at (100, 50), 200 x 120: title bar, menu bar and toolbars down to 50, the user area from 50 to 106, the
# status bar below. The user area is scrolled down: VBAK-NETWR keeps its place at 30, over the system toolbar.
function Ctl($id, $type, $top, $height, $kids) {
  @{ Id = "/app/con[0]/ses[0]/wnd[0]$id"; Type = $type; Name = ($id -replace '^.*/[a-z]+', ''); Text = 'x'; ScreenLeft = 100; ScreenTop = 50 + $top; Width = 200; Height = $height; Kids = $kids }
}
$field = { param($name, $top) @{ Id = "/app/con[0]/ses[0]/wnd[0]/usr/txt$name"; Type = 'GuiTextField'; Name = $name; Text = '1'; ScreenLeft = 110; ScreenTop = 50 + $top; Width = 60; Height = 8 } }
$script:win = Ctl '' 'GuiMainWindow' 0 120 @(
  (Ctl '/mbar' 'GuiMenubar' 22 8 @()),
  (Ctl '/tbar[0]' 'GuiToolbar' 30 8 @()),
  (Ctl '/titl' 'GuiTitlebar' 38 6 $null),
  (Ctl '/tbar[1]' 'GuiToolbar' 44 6 @()),
  (Ctl '/usr' 'GuiUserArea' 50 56 @((& $field 'VBAK-NETWR' 30), (& $field 'VBAK-BSTNK' 46), (& $field 'VBAK-VKORG' 70))),
  (Ctl '/sbar' 'GuiStatusbar' 106 12 $null)
)
$script:win.Text = 'Display Order'
$script:prefix = '/app/con[0]/ses[0]/'
function T($o, [string]$name, $a) {
  if ($name -eq 'Children') { if ($null -eq $o.Kids) { return $null }; return @{ List = $o.Kids } }
  if ($name -eq 'Count') { return $o.List.Count }
  $o[$name]
}
function G($o, [string]$name, $a) {
  if ($name -eq 'ElementAt') { return $o.List[$a[0]] }
  throw "no $name"
}
# Scrolled; then the same area with no scrollbar range; then a menu bar SAP GUI gives no place.
$out = @{}
$script:win.Kids[4].VerticalScrollbar = @{ Maximum = 3 }
$out.scrolled = Shot-Mask $script:win $true
$script:win.Kids[4].VerticalScrollbar.Maximum = 0
$out.still = Shot-Mask $script:win $true
$script:win.Kids[0].Remove('ScreenTop')
$out.unplaced = Shot-Mask $script:win $true
[Console]::Out.WriteLine(($out | ConvertTo-Json -Depth 8 -Compress))
`;

/** What the host says of that window for a screenshot with a list: scrolled, with no scrollbar range, with a part without a place. */
function shotMasks(): Record<"scrolled" | "still" | "unplaced", SapGuiMask> {
  const encoded = Buffer.from(SCRIPT, "utf16le").toString("base64");
  const r = spawnSync(shell as string, ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], { encoding: "utf8" });
  if (r.status) throw new Error(r.stderr || r.stdout);
  return JSON.parse(r.stdout);
}

const pixel = (p: Pixels, x: number, y: number) => [...p.px.subarray((y * p.width + x) * p.bpp, (y * p.width + x) * p.bpp + 3)];

describe("SAP GUI screenshot: the host says where the user area is (host-lib.ps1)", () => {
  test.skipIf(!shell)("a field scrolled out of it gets no box over the toolbar; one in part, a box where it shows; no scrollbar or no place: boxed", () => {
    const { scrolled, still, unplaced } = shotMasks();
    const bar = (top: number, height: number) => ({ left: 100, top, width: 200, height });
    const window = { left: 100, top: 50, width: 200, height: 120, title: "Display Order", inner: 72 };
    const user = { id: "wnd[0]/usr", left: 100, top: 100, width: 200, height: 56 };
    const bars = [bar(72, 8), bar(80, 8), bar(88, 6), bar(94, 6), bar(156, 12)];
    expect(scrolled.window).toEqual({ ...window, user: { ...user, vertical: true }, bars });
    expect(still.window).toEqual({ ...window, user, bars });
    // The menu bar without a place: the window's content starts at the toolbar, and no user area is sent.
    expect(unplaced.window).toEqual({ ...window, inner: 80 });
    expect(scrolled.controls.filter((c) => c.type === "GuiTextField").map((c) => [c.id, c.top])).toEqual([
      ["wnd[0]/usr/txtVBAK-NETWR", 80],
      ["wnd[0]/usr/txtVBAK-BSTNK", 96],
      ["wnd[0]/usr/txtVBAK-VKORG", 120],
    ]);
    const white = encodePng({ width: 200, height: 120, type: 2, bpp: 3, px: Buffer.alloc(200 * 120 * 3, 255) });
    const listed = new Masker(parseMaskFields("VBAK-NETWR, VBAK-BSTNK, VBAK-VKORG"));
    const shot = (mask: SapGuiMask) => {
      const out = decodePng(boxSapGui(white, mask, listed));
      return { toolbar: pixel(out, 20, 34), aboveTheArea: pixel(out, 20, 47), inPart: pixel(out, 20, 52), whole: pixel(out, 20, 73) };
    };
    const [WHITE, BLACK] = [[255, 255, 255], [0, 0, 0]];
    const boxed = { toolbar: BLACK, aboveTheArea: BLACK, inPart: BLACK, whole: BLACK };
    expect({ scrolled: shot(scrolled), still: shot(still), unplaced: shot(unplaced) }).toEqual({
      scrolled: { toolbar: WHITE, aboveTheArea: WHITE, inPart: BLACK, whole: BLACK },
      still: boxed,
      unplaced: boxed,
    });
    // PowerShell takes seconds to start on a CI runner.
  }, 60_000);
});
