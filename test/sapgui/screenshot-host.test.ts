/**
 * host-lib.ps1's screenshot boxes (Shot-Mask, Mask-Walk), run by PowerShell on a window written in PowerShell: the
 * functions that call SAP GUI (G, T) read that window instead. The host says where the user area is, and a field
 * scrolled out of it, which keeps a place over the toolbar, gets no box there (SAP-38 N). Runs where a PowerShell is
 * on the path (the CI runners); the whole host against a fake SAP GUI is test/sapgui/e2e.mjs. Made-up names.
 */
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { Masker, parseMaskFields } from "../../src/core/mask.js";
import { decodePng, encodePng, type Pixels } from "../../src/core/png-box.js";
import { boxSapGui, type SapGuiMask } from "../../src/sapgui/mask.js";

const shell = process.platform === "win32" ? "powershell.exe" : Bun.which("pwsh");

const SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$ast = [System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path 'src/sapgui/ps/host-lib.ps1'), [ref]$null, [ref]$null)
$want = 'New-List', 'Rel', 'Mask-Walk', 'Shot-Mask'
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
[Console]::Out.WriteLine(((Shot-Mask $script:win $true) | ConvertTo-Json -Depth 8 -Compress))
`;

/** What the host says of that window for a screenshot with a list. */
function shotMask(): SapGuiMask {
  const encoded = Buffer.from(SCRIPT, "utf16le").toString("base64");
  const r = spawnSync(shell as string, ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], { encoding: "utf8" });
  if (r.status) throw new Error(r.stderr || r.stdout);
  return JSON.parse(r.stdout);
}

const pixel = (p: Pixels, x: number, y: number) => [...p.px.subarray((y * p.width + x) * p.bpp, (y * p.width + x) * p.bpp + 3)];

describe("SAP GUI screenshot: the host says where the user area is (host-lib.ps1)", () => {
  test.skipIf(!shell)("a field scrolled out of it gets no box over the toolbar; one in part, a box where it shows", () => {
    const mask = shotMask();
    expect(mask.window).toEqual({ left: 100, top: 50, width: 200, height: 120, title: "Display Order", inner: 72, user: { id: "wnd[0]/usr", left: 100, top: 100, width: 200, height: 56 } });
    expect(mask.controls.filter((c) => c.type === "GuiTextField").map((c) => [c.id, c.top])).toEqual([
      ["wnd[0]/usr/txtVBAK-NETWR", 80],
      ["wnd[0]/usr/txtVBAK-BSTNK", 96],
      ["wnd[0]/usr/txtVBAK-VKORG", 120],
    ]);
    const white = encodePng({ width: 200, height: 120, type: 2, bpp: 3, px: Buffer.alloc(200 * 120 * 3, 255) });
    const out = decodePng(boxSapGui(white, mask, new Masker(parseMaskFields("VBAK-NETWR, VBAK-BSTNK, VBAK-VKORG"))));
    const [WHITE, BLACK] = [[255, 255, 255], [0, 0, 0]];
    expect({ toolbar: pixel(out, 20, 34), aboveTheArea: pixel(out, 20, 47), inPart: pixel(out, 20, 52), whole: pixel(out, 20, 73) }).toEqual({ toolbar: WHITE, aboveTheArea: WHITE, inPart: BLACK, whole: BLACK });
    // PowerShell takes seconds to start on a CI runner.
  }, 60_000);
});
