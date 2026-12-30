/**
 * The options of one command, read before it does anything: `--flag value` or `--flag=value`, and an option the
 * command does not have is refused, never ignored (a mistyped `--verify` would run the replay it was to check).
 */
import { distance } from "../core/ids.js";

export interface Args {
  files: string[];
  /** Each option given, with its values (none for a switch). */
  flags: Map<string, string[]>;
}

/** What a command takes: `values` with a value, `switches` without; `usage` ends the refusal. */
export interface Flags {
  values?: readonly string[];
  switches?: readonly string[];
  usage: string;
}

export function parseFlags(argv: readonly string[], { values = [], switches = [], usage }: Flags): Args {
  const files: string[] = [];
  const flags = new Map<string, string[]>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (!a.startsWith("-") || a === "-") {
      files.push(a);
      continue;
    }
    const eq = a.indexOf("=");
    const name = eq > 0 ? a.slice(0, eq) : a;
    let value = eq > 0 ? a.slice(eq + 1) : undefined;
    if (switches.includes(name)) {
      if (value !== undefined) throw new Error(`${name} takes no value (got "${a}").\n${usage}`);
      flags.set(name, []);
      continue;
    }
    if (!values.includes(name)) throw new Error(`Unknown option ${name}${closest(name, [...values, ...switches])}.\n${usage}`);
    // Another option is no value: `--junit --json` left the file out. One that starts with "--" is given with "=".
    if (value === undefined && argv[i + 1]?.startsWith("--") !== true) value = argv[++i];
    if (!value) throw new Error(`${name} needs a value: ${name} <value> or ${name}=<value>.\n${usage}`);
    flags.set(name, [...(flags.get(name) ?? []), value]);
  }
  return { files, flags };
}

/** `: did you mean --verify?` for a slip of up to two letters. */
function closest(name: string, known: string[]): string {
  const near = known.map((k) => ({ k, d: distance(k, name) })).sort((a, b) => a.d - b.d)[0];
  return near && near.d <= 2 && near.d < near.k.length - 2 ? `: did you mean ${near.k}?` : "";
}
