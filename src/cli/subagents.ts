/**
 * The Claude Code subagents shipped in `plugin/agents/<name>.md` (SAP-45): the test planner, generator and healer. Claude
 * Code gets them as subagents only, so each is listed once; every other agent gets each as a skill made from the same
 * file (`agentSkills` in skills.ts). The planner's file has a tool list with no tool that sends SAP an action; the
 * generator and the healer have none: they get every tool. The Claude Code plugin reads them from its folder itself;
 * `install --skills` (target claude) copies them into the project's `.claude/agents/` (`--global`: the user's), and
 * setup into the user's for Claude Code.
 */
import { lstatSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative, sep } from "node:path";
import { type FileState, put, readIfThere, shippedAgents, shippedAgentsDir } from "./skills.js";

export { type ShippedAgent, shippedAgents } from "./skills.js";

/** A line in the frontmatter of each shipped file: setup replaces a file that has it, and leaves one that has not. */
export const AGENT_MARKER = "# Shipped by sap-ui-automation: setup and install --skills replace this file. To change it, copy it under another name.";
/** What makes a line the marker, in this version's wording or another's. */
const MARKER_START = "# Shipped by sap-ui-automation";

/** Where Claude Code reads subagents: the project's `.claude/agents`, or the user's (`$CLAUDE_CONFIG_DIR`, else `~/.claude`). */
export function agentsDir(global: boolean, cwd: string, home: string, env: Record<string, string | undefined>): string {
  return global ? join(env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "agents") : join(cwd, ".claude", "agents");
}

/** What was done with one subagent: as for a skill's file; left (setup): a file there that is not this package's; failed: it could not be read or written. */
export type AgentState = FileState | "left" | "failed";

export interface AgentsOptions {
  global?: boolean | undefined;
  dryRun?: boolean | undefined;
  cwd?: string | undefined;
  home?: string | undefined;
  env?: Record<string, string | undefined> | undefined;
  /** Where the files come from (tests): the package folder that holds `plugin/agents/`. Default: this package. */
  root?: string | undefined;
  /**
   * A file there that differs: true replaces it (init --force), false keeps it (init), "ours" replaces it only when
   * it has the marker, and leaves any other (setup, install). A link is left in every mode. Default: true.
   */
  overwrite?: boolean | "ours" | undefined;
}

export interface AgentsResult {
  dir: string;
  states: Record<string, AgentState>;
  /** Why each failed one failed. */
  errors: Record<string, string>;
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
  const errors: Record<string, string> = {};
  const lines: string[] = [];
  const shipped = shippedAgents(opts.root);
  if (!shipped.length) return { dir, states, errors, lines: [`✗ Claude Code subagents: none found in ${shippedAgentsDir(opts.root)}.`] };
  for (const a of shipped) {
    const path = join(dir, `${a.name}.md`);
    let state: AgentState;
    try {
      const content = readFileSync(a.path);
      const l = lstat(path);
      // A link is never followed: what it points to is not ours to replace.
      if (l?.isSymbolicLink()) state = "left";
      else if (mode !== "ours") state = put(path, content, dryRun, mode);
      else {
        const text = l?.isFile() ? readIfThere(path) : undefined;
        if (!l) state = put(path, content, dryRun, true);
        else if (text?.equals(content)) state = "unchanged";
        else if (text?.toString("utf8").split(/\r?\n/).some((line) => line.startsWith(MARKER_START))) state = put(path, content, dryRun, true);
        else state = "left";
      }
    } catch (e) {
      // A folder that is a file, a read-only one: said, and the others still go in.
      state = "failed";
      errors[a.name] = (e as Error).message;
    }
    states[a.name] = state;
    const verb = state === "failed" ? `could not be written (${errors[a.name]}); check that ${show(dir)} is a folder you can write to` : state === "kept" ? "differs, kept (--force replaces it)" : state === "left" ? "not from this package, left as it is" : dryRun && state !== "unchanged" ? `would be ${state}` : state;
    lines.push(`${state === "failed" ? "✗" : state === "unchanged" ? "✓" : state === "kept" || state === "left" ? "–" : "•"} Claude Code subagent ${a.name}: ${verb} (${show(path)})`);
  }
  return { dir, states, errors, lines };
}
