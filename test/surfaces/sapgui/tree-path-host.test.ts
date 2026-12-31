/**
 * host-lib.ps1's walk down a tree's path (Tree-Path), run by PowerShell on a tree written in PowerShell: the four
 * functions that call SAP GUI (G, T, M, S) read that tree instead. A step that several nodes fit names their keys, and
 * each key, put back as that step, names its node (GitHub #273). Runs where a PowerShell is on the path (the CI
 * runners); the whole host against a fake SAP GUI is test/surfaces/sapgui/e2e.mjs. Made-up names.
 */
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";

const shell = process.platform === "win32" ? "powershell.exe" : Bun.which("pwsh");

const SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$ast = [System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path 'src/surfaces/sapgui/ps/host-lib.ps1'), [ref]$null, [ref]$null)
$want = 'New-List', 'Strings', 'Norm-Text', 'Node-Text', 'Tree-Path', 'Tree-Pick', 'Tree-Several'
foreach ($f in $ast.FindAll({ param($x) $x -is [System.Management.Automation.Language.FunctionDefinitionAst] }, $false)) { if ($want -contains $f.Name) { Invoke-Expression $f.Extent.Text } }
$script:textCol = @{}
$script:log = ''
# key, parent, text, folder
$nodes = @(
  @('         1', '', 'User Menu', $true),
  @('         2', '         1', 'Deep Tree', $true),
  @('         3', '         2', 'Level Two', $false),
  @('        12', '         1', 'Deep Tree', $true),
  @('        13', '        12', 'Second Level', $false),
  @('01  1    4', '         1', 'Deep Tree Reports', $false),
  @('        20', '', 'Folder 13', $false),
  @('        30', '', '12', $false),
  @('        40', '         1', 'Fourth', $false),
  @('        41', '         1', '40', $false)
)
for ($i = 1; $i -le 12; $i++) { $nodes += , @("M$i", '', 'Same Name', $false) }
$by = @{}
foreach ($n in $nodes) { $by[$n[0]] = $n }
function G($o, [string]$name, $a) {
  if ($name -eq 'FindById') { return 'tree' }
  if ($name -eq 'GetAllNodeKeys') { return 'keys' }
  if ($name -eq 'Count') { return $nodes.Count }
  if ($name -eq 'ElementAt') { return $nodes[$a[0]][0] }
  if ($name -eq 'GetParent') { return $by[$a[0]][1] }
  if ($name -eq 'IsFolder') { return $by[$a[0]][3] }
  if ($name -eq 'IsFolderExpanded') { return $false }
  throw "no $name"
}
function T($o, [string]$name, $a) { if ($name -eq 'GetNodeTextByKey') { return $by[$a[0]][2] } }
function M($o, [string]$name, $a) { $script:log += "$name[$($a[0].Trim())]" }
function Tree-Into-View { }
function Wait-Ready { }
foreach ($p in [Console]::In.ReadToEnd().Trim() -split '\r?\n') {
  $script:log = ''
  try { $r = 'took ' + (Tree-Path 'ses' 'shell' $p $false).Trim() } catch { $r = $_.Exception.Message }
  [Console]::Out.WriteLine("$r|$($script:log)")
}
`;

const walk = (paths: string[]): string[] => {
  const encoded = Buffer.from(SCRIPT, "utf16le").toString("base64");
  const r = spawnSync(shell as string, ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], { encoding: "utf8", input: `${paths.join("\n")}\n` });
  return r.stdout.trim().split(/\r?\n/).concat(r.status ? [r.stderr] : []);
};

describe("SAP GUI: a path step that several nodes fit (host-lib.ps1)", () => {
  test.skipIf(!shell)("names the nodes' keys, and each key works as the step", () => {
    const out = walk([
      "User Menu > Deep Tree",
      "User Menu > 2",
      "User Menu > 12",
      "User Menu > 12 > Second Level",
      "User Menu > Deep",
      "User Menu > Deep Tree Reports",
      "User Menu > 01 1 4",
      "13",
      "12",
      "Same Name",
      "M12",
      "40",
    ]);
    const open = "ExpandNode[1]";
    expect(out).toEqual([
      `NO_NODE: tree path: "Deep Tree" fits 2 nodes under "User Menu": key "2", key "12". Write the key of the one meant as this step of "path"|${open}`,
      `took 2|${open}`,
      `took 12|${open}`,
      `took 13|${open}ExpandNode[12]`,
      `NO_NODE: tree path: "Deep" fits 3 nodes under "User Menu": "Deep Tree" key "2", "Deep Tree" key "12", "Deep Tree Reports" key "01  1    4". Write the key of the one meant as this step of "path"|${open}`,
      `took 01  1    4|${open}`,
      `took 01  1    4|${open}`,
      // A key below the top goes before a top node whose text only holds it ("Folder 13").
      "took 13|",
      // One node's key and another one's text: only "node" tells them apart.
      'NO_NODE: tree path: "12" fits 2 nodes in the tree: "Deep Tree" key "12", "12" key "30". Give the key of the one meant as "node", without "path"|',
      `NO_NODE: tree path: "Same Name" fits 12 nodes at the top of the tree: ${Array.from({ length: 10 }, (_, i) => `key "M${i + 1}"`).join(", ")} and 2 more. Write the key of the one meant as this step of "path"|`,
      "took M12|",
      // Both below the top: still asked about.
      'NO_NODE: tree path: "40" fits 2 nodes in the tree: "Fourth" key "40", "40" key "41". Give the key of the one meant as "node", without "path"|',
    ]);
    // A cold PowerShell on a CI runner can take longer than bun's 5 s default.
  }, 60_000);
});
