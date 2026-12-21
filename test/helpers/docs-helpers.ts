/** Reading the docs' markdown in tests: sections by heading, tables by rows, names in backticks. */
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const DOCS = resolve(import.meta.dir, "../../docs");

export function page(path: string): string {
  return readFileSync(join(DOCS, path), "utf8");
}

/** Every markdown page of the site, as paths relative to docs/ (not node_modules, not the VitePress folder). */
export function pages(dir = DOCS, base = ""): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name === "node_modules" || e.name.startsWith(".")) return [];
    const rel = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()) return pages(join(dir, e.name), rel);
    return e.name.endsWith(".md") ? [rel] : [];
  });
}

/** The text without fenced code blocks, so that a heading or a table inside an example is not read. */
export function prose(markdown: string): string {
  return markdown.replace(/^```[\s\S]*?^```\s*$/gm, "");
}

/** The sections of a page at one heading level: title (without the hashes) to body, up to the next heading of that level or higher. */
export function sections(markdown: string, level = 2): Map<string, string> {
  const out = new Map<string, string>();
  const lines = prose(markdown).split("\n");
  let title: string | undefined;
  let body: string[] = [];
  const heading = (l: string) => /^(#+)\s+(.*)$/.exec(l);
  for (const l of lines) {
    const h = heading(l);
    if (h && (h[1]?.length ?? 0) <= level) {
      if (title !== undefined) out.set(title, body.join("\n"));
      title = (h[1]?.length ?? 0) === level ? (h[2] ?? "").trim() : undefined;
      body = [];
    } else if (title !== undefined) body.push(l);
  }
  if (title !== undefined) out.set(title, body.join("\n"));
  return out;
}

/** The cells of a table row: `| a | b |` -> ["a", "b"]; a `\|` inside a cell stays in it. */
export function cells(row: string): string[] {
  const inner = row.trim().replace(/^\|/, "").replace(/\|$/, "");
  return inner.split(/(?<!\\)\|/).map((c) => c.trim());
}

/** The tables of a text: each a header row and its body rows, as cells. */
export function tables(text: string): { header: string[]; rows: string[][] }[] {
  const out: { header: string[]; rows: string[][] }[] = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length - 1; i++) {
    if (!/^\s*\|/.test(lines[i] ?? "") || !/^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1] ?? "")) continue;
    const header = cells(lines[i] ?? "");
    const rows: string[][] = [];
    let j = i + 2;
    for (; j < lines.length && /^\s*\|/.test(lines[j] ?? ""); j++) rows.push(cells(lines[j] ?? ""));
    out.push({ header, rows });
    i = j - 1;
  }
  return out;
}

/** The names in backticks in a cell, each cut to its leading name: "`okcode(value)`, `key`" -> ["okcode", "key"]. */
export function names(cell: string): string[] {
  return [...cell.matchAll(/`([^`]+)`/g)].map((m) => {
    const t = (m[1] ?? "").trim();
    return /^(--?[\w-]+|[\w$.-]+)/.exec(t)?.[1] ?? t;
  });
}

/** The names in the first column of the tables whose first header cell is one of `headers`. */
export function firstColumn(text: string, headers: string[]): string[] {
  return tables(text)
    .filter((t) => headers.includes(t.header[0] ?? ""))
    .flatMap((t) => t.rows.flatMap((r) => names(r[0] ?? "")));
}

export const sorted = <T>(xs: Iterable<T>): T[] => [...new Set(xs)].sort();

/** A heading's anchor, as VitePress makes it (@mdit-vue/shared's slugify, on the heading's text). */
export function slug(heading: string): string {
  const text = heading
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[`*]/g, "")
    .trim();
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036F]/g, "")
    .replace(/[\u0000-\u001f]/g, "")
    .replace(/[\s~`!@#$%^&*()\-_+=[\]{}|\\;:"'\u201C\u201D\u2018\u2019<>,.?/]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/^(\d)/, "_$1")
    .toLowerCase();
}

/** Every anchor a page has: its headings (a repeated one gets -1, -2, ...) and the ids of its HTML elements. */
export function anchors(markdown: string): Set<string> {
  const out = new Set<string>();
  const seen = new Map<string, number>();
  for (const m of prose(markdown).matchAll(/^#{1,6}\s+(.+?)\s*$/gm)) {
    const custom = /\{#([\w-]+)\}\s*$/.exec(m[1] ?? "")?.[1];
    const base = custom ?? slug(m[1] ?? "");
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    out.add(n ? `${base}-${n}` : base);
  }
  for (const m of markdown.matchAll(/\bid="([\w-]+)"/g)) out.add(m[1] ?? "");
  return out;
}

/** The markdown links of a text, outside code: text, target, and the title in quotes after the target. */
export function links(markdown: string): { text: string; href: string; title?: string }[] {
  const plain = prose(markdown).replace(/`[^`\n]*`/g, (c) => (c.includes("](") ? "" : c));
  return [...plain.matchAll(/\[([^\]\n]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)/g)].map((m) => ({ text: m[1] ?? "", href: m[2] ?? "", ...(m[3] !== undefined ? { title: m[3] } : {}) }));
}
