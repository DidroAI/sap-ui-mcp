/**
 * The Claude Code subagents shipped in `agents/<name>.md` (SAP-45): the test planner, generator and healer. Each
 * is the skill of the same name (`skills/<name>/SKILL.md`, which every agent reads) with a tool list: the planner's
 * has no tool that sends SAP an action. The Claude Code plugin reads `agents/` itself; `install --agents` copies
 * them into the project's `.claude/agents/` (`--global`: the user's), and setup into the user's for Claude Code.
 */
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative, sep } from "node:path";
import { type FileState, packageRoot, put, readIfThere } from "./skills.js";

/** A line in the frontmatter of each shipped file: setup replaces a file that has it, and leaves one that has not. */
export const AGENT_MARKER = "# Shipped by sap-ui-automation: setup and install --agents replace this file. To change it, copy it under another name.";

export interface ShippedAgent {
  name: string;
  path: string;
}

/** Every `agents/<name>.md` of the package, by name. */
export function shippedAgents(root: string = packageRoot()): ShippedAgent[] {
  let files: string[];
  try {
    files = readdirSync(join(root, "agents"));
  } catch {
    return [];
  }
  return files
    .filter((f) => f.endsWith(".md"))
    .sort()
    .map((f) => ({ name: f.slice(0, -3), path: join(root, "agents", f) }));
}

/** Where Claude Code reads subagents: the project's `.claude/agents`, or the user's (`$CLAUDE_CONFIG_DIR`, else `~/.claude`). */
export function agentsDir(global: boolean, cwd: string, home: string, env: Record<string, string | undefined>): string {
  return global ? join(env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "agents") : join(cwd, ".claude", "agents");
}

/** What was done with one subagent: as for a skill's file, or left (setup): a file there that is not this package's. */
export type AgentState = FileState | "left";

export interface AgentsOptions {
  global?: boolean | undefined;
  dryRun?: boolean | undefined;
  cwd?: string | undefined;
  home?: string | undefined;
  env?: Record<string, string | undefined> | undefined;
  /** Where the files come from (tests): the folder that holds `agents/`. Default: this package. */
  root?: string | undefined;
  /**
   * A file there that differs: true replaces it (install, as `install --skills`), false keeps it, "ours" replaces it
   * only when it is a file (not a link) with the marker, and leaves any other (setup). Default: true.
   */
  overwrite?: boolean | "ours" | undefined;
}

export interface AgentsResult {
  dir: string;
  states: Record<string, AgentState>;
  lines: string[];
}

const lstat = (p: string) => {
  try {
    return lstatSync(p);
  } catch {
    return undefined;
  }
};

/** Copies the shipped subagents to Claude Code's folder. A file with the same content is left alone and said unchanged. */
export function installAgents(opts: AgentsOptions = {}): AgentsResult {
  const cwd = opts.cwd ?? process.cwd();
  const home = opts.home ?? homedir();
  const dryRun = !!opts.dryRun;
  const mode = opts.overwrite ?? true;
  const dir = agentsDir(!!opts.global, cwd, home, opts.env ?? process.env);
  const show = (p: string) => (p.startsWith(cwd + sep) ? relative(cwd, p) : p.startsWith(home + sep) ? join("~", relative(home, p)) : p);
  const states: Record<string, AgentState> = {};
  const lines: string[] = [];
  for (const a of shippedAgents(opts.root)) {
    const path = join(dir, `${a.name}.md`);
    const content = readFileSync(a.path);
    let state: AgentState;
    if (mode !== "ours") state = put(path, content, dryRun, mode);
    else {
      const l = lstat(path);
      const text = l?.isFile() ? readIfThere(path) : undefined;
      if (!l) state = put(path, content, dryRun, true);
      else if (text?.equals(content)) state = "unchanged";
      else if (text?.toString("utf8").split(/\r?\n/).includes(AGENT_MARKER)) state = put(path, content, dryRun, true);
      else state = "left";
    }
    states[a.name] = state;
    const verb = state === "kept" ? "differs, kept (--force replaces it)" : state === "left" ? "not from this package, left as it is" : dryRun && state !== "unchanged" ? `would be ${state}` : state;
    lines.push(`${state === "unchanged" ? "✓" : state === "kept" || state === "left" ? "–" : "•"} Claude Code subagent ${a.name}: ${verb} (${show(path)})`);
  }
  return { dir, states, lines };
}
