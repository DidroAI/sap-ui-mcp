/**
 * SAP-36: doctor says when an installed copy of this package's skills is not the one it ships (an older
 * version, or edited), and setup puts the shipped one back. A folder setup did not install is never
 * replaced: doctor says so, with the step that works. A link is checked once, at its target.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { doctorReport, setupSkillDirs } from "../../src/cli/doctor.js";
import { setup } from "../../src/cli/setup.js";
import { packageRoot, setupSharedSkills, skillDrift } from "../../src/cli/skills.js";
import type { Surface } from "../../src/core/types.js";

let root: string;
let home: string;
/** A copy of the shipped skills that a test can change: a newer package. */
let pkg: string;
const shared = () => join(home, ".agents", "skills");
const claude = () => join(home, ".claude", "skills");

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sap-skill-drift-"));
  home = join(root, "home");
  pkg = join(root, "pkg");
  mkdirSync(home, { recursive: true });
  cpSync(join(packageRoot(), "skills"), join(pkg, "skills"), { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** The next version of the package: its main skill says something new. */
const release = () => writeFileSync(join(pkg, "skills", "sap-ui-automation", "SKILL.md"), `${readFileSync(join(pkg, "skills", "sap-ui-automation", "SKILL.md"), "utf8")}\nNew in this version.\n`);
const install = (dirs: string[] = []) => setupSharedSkills(dirs, { canonical: shared(), dryRun: false, platform: "linux", root: pkg });

describe("skillDrift", () => {
  test("nothing installed, or the shipped copies: nothing to say", () => {
    expect(skillDrift([shared(), claude()], pkg)).toEqual([]);
    install([claude()]);
    expect(skillDrift([shared(), claude()], pkg)).toEqual([]);
  });

  test("a copy setup installed from an older version is named, once, at the folder that holds it (links followed)", () => {
    install([claude()]);
    release();
    // ~/.claude/skills/<name> links to ~/.agents/skills/<name>: one copy, said once.
    expect(skillDrift([shared(), claude()], pkg)).toEqual([{ dir: shared(), names: ["sap-ui-automation"], ours: true }]);
  });

  test("an edited copy is named too", () => {
    install();
    writeFileSync(join(shared(), "sap-ui-automation-cli", "SKILL.md"), "edited by hand\n");
    expect(skillDrift([shared()], pkg)).toEqual([{ dir: shared(), names: ["sap-ui-automation-cli"], ours: true }]);
  });

  test("a folder of the same name setup did not install (no marker) is named as not setup's", () => {
    mkdirSync(join(claude(), "sap-ui-automation"), { recursive: true });
    writeFileSync(join(claude(), "sap-ui-automation", "SKILL.md"), "---\nname: sap-ui-automation\n---\nan old copy from elsewhere\n");
    expect(skillDrift([shared(), claude()], pkg)).toEqual([{ dir: claude(), names: ["sap-ui-automation"], ours: false }]);
  });

  test("a link that leads nowhere, or a file where a folder should be, is not a copy", () => {
    mkdirSync(claude(), { recursive: true });
    symlinkSync(join(root, "gone"), join(claude(), "sap-ui-automation"), "dir");
    writeFileSync(join(claude(), "sap-ui-automation-cli"), "a file");
    expect(skillDrift([claude()], pkg)).toEqual([]);
  });

  test("the folders it looks in are setup's: the shared one first, then each agent's", () => {
    const dirs = setupSkillDirs({}, "linux", home);
    expect(dirs[0]).toBe(shared());
    expect(dirs).toContain(claude());
    expect(setupSkillDirs({ CLAUDE_CONFIG_DIR: join(root, "cc") }, "linux", home)).toContain(join(root, "cc", "skills"));
  });
});

describe("doctor and setup", () => {
  const ok: Surface = { name: "webgui", discover: async () => [], open: async () => Promise.reject(new Error("no")), doctor: async () => [{ ok: true, check: "Chrome", detail: "found" }] };

  test("doctor shows a Skills block with the step, only when a copy differs; its verdict does not change", async () => {
    install([claude()]);
    const clean = await doctorReport([ok], "0.9.0", "linux", { env: {}, home, skills: skillDrift(setupSkillDirs({}, "linux", home), pkg) });
    expect(clean.text).not.toContain("Skills");

    release();
    const drift = await doctorReport([ok], "0.9.0", "linux", { env: {}, home, skills: skillDrift(setupSkillDirs({}, "linux", home), pkg) });
    const lines = drift.text.split("\n");
    const at = lines.indexOf("Skills");
    expect(at).toBeGreaterThan(0);
    expect(lines.slice(at, at + 3)).toEqual(["Skills", "  • ~/.agents/skills: sap-ui-automation differs from this version's", "    → Run npx -y sap-ui-automation setup to update it, then restart your agent."]);
    // A note, not a failure: no ✗, the same verdict and last line as without it.
    expect(drift.text).not.toContain("✗");
    expect(drift.ok).toBe(clean.ok);
    expect(lines.at(-1)).toBe(clean.text.split("\n").at(-1));
  });

  test("a copy setup did not install: doctor says setup leaves it, and how to replace it", async () => {
    mkdirSync(join(claude(), "sap-ui-automation"), { recursive: true });
    writeFileSync(join(claude(), "sap-ui-automation", "SKILL.md"), "an old copy from elsewhere\n");
    const r = await doctorReport([ok], "0.9.0", "linux", { env: {}, home, skills: skillDrift(setupSkillDirs({}, "linux", home), pkg) });
    expect(r.text).toContain("  • ~/.claude/skills: sap-ui-automation differs from this version's; setup did not install it and leaves it\n    → Delete that folder, then run npx -y sap-ui-automation setup.");
  });

  test("setup replaces the copies it installed, so doctor has nothing to say after it; one it did not install stays", () => {
    const run = () => setup({ dryRun: false, only: ["claude-code"], skillsRoot: pkg, mcp: false, cwd: root, onPath: () => false }, {}, "linux", home);
    run();
    release();
    // Someone else's copy in place of setup's link: setup leaves it.
    rmSync(join(claude(), "sap-ui-automation-cli"), { recursive: true, force: true });
    mkdirSync(join(claude(), "sap-ui-automation-cli"));
    writeFileSync(join(claude(), "sap-ui-automation-cli", "SKILL.md"), "someone else's copy\n");
    expect(skillDrift(setupSkillDirs({}, "linux", home), pkg)).toEqual([
      { dir: shared(), names: ["sap-ui-automation"], ours: true },
      { dir: claude(), names: ["sap-ui-automation-cli"], ours: false },
    ]);
    const again = run();
    expect(again.lines.join("\n")).toContain("updated");
    expect(skillDrift(setupSkillDirs({}, "linux", home), pkg)).toEqual([{ dir: claude(), names: ["sap-ui-automation-cli"], ours: false }]);
    expect(readFileSync(join(claude(), "sap-ui-automation", "SKILL.md"), "utf8")).toContain("New in this version.");
    expect(readFileSync(join(claude(), "sap-ui-automation-cli", "SKILL.md"), "utf8")).toBe("someone else's copy\n");
  });
});
