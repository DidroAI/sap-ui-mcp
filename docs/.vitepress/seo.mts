// Structured data, Markdown mirrors, and llms.txt for the documentation site. Everything here is
// derived from the markdown pages and package.json at build time, so it stays in step with the docs.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DefaultTheme, SiteConfig } from "vitepress";

const REPO = "https://github.com/DidroAI/sap-ui-mcp";
const RAW = "https://raw.githubusercontent.com/DidroAI/sap-ui-mcp/main/docs";
const NPM = "https://www.npmjs.com/package/sap-ui-automation";
const STORE = "https://chromewebstore.google.com/detail/ui-automation-for-sap/geglpbkaklfpmnbidfcpflegmdkjodkn";
const PRODUCT_PAGE = "https://docs.didro.ai/sap-ui-automation/";
const DIDRO = {
  "@type": "Organization",
  "@id": "https://www.didro.ai/#organization",
  name: "Didro",
  url: "https://www.didro.ai/",
  logo: "https://www.didro.ai/logo-didro.png",
};

/** JSON-LD for the home page: the package as a SoftwareApplication. */
export function softwareJsonLd(version: string, description: string, url = PRODUCT_PAGE) {
  return {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    "@id": `${url.replace(/\/+$/, "")}/#software`,
    name: "SAP UI MCP",
    alternateName: ["SAP GUI MCP server", "SAP Fiori MCP server", "sap-ui-automation"],
    description,
    url: `${url.replace(/\/+$/, "")}/`,
    applicationCategory: "DeveloperApplication",
    operatingSystem: "Windows, macOS, Linux",
    softwareVersion: version,
    softwareRequirements: "Node.js 22 or later, or Docker; SAP GUI for Windows with scripting (or network reader), or Google Chrome for Web GUI, Fiori and Web Dynpro",
    license: "https://opensource.org/licenses/MIT",
    downloadUrl: NPM,
    codeRepository: REPO,
    sameAs: [REPO, NPM, STORE],
    offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
    author: DIDRO,
    publisher: DIDRO,
  };
}

/** Markdown to the plain text a reader sees: no links, emphasis, code marks or list bullets. */
export function plainText(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, (block) => block.replace(/```[^\n]*\n?/g, ""))
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/(^|[^\w*])\*([^*\n]+)\*/g, "$1$2")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^\s*[-*]\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * JSON-LD for the FAQ: every question under "## Common questions" (a ### heading that ends with
 * "?"), with its answer as the page shows it. Undefined when the page has none.
 */
export function faqJsonLd(md: string) {
  const section = md.split(/^## Common questions\s*$/m)[1]?.split(/^## /m)[0];
  if (!section) return undefined;
  const entries = section
    .split(/^### /m)
    .slice(1)
    .map((part) => {
      const [heading = "", ...rest] = part.split("\n");
      return { q: plainText(heading), a: plainText(rest.join("\n")) };
    })
    .filter((e) => e.q.endsWith("?") && e.a);
  if (!entries.length) return undefined;
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: entries.map((e) => ({ "@type": "Question", name: e.q, acceptedAnswer: { "@type": "Answer", text: e.a } })),
  };
}

interface Page {
  path: string;
  title: string;
  description: string;
  body: string;
}

/** Parse a scalar YAML string value (double-quoted, single-quoted, or bare). */
function unquoteYaml(raw: string): string {
  const v = raw.trim();
  if (v.startsWith('"') && v.endsWith('"')) {
    try {
      return JSON.parse(v) as string;
    } catch {
      return v.slice(1, -1);
    }
  }
  if (v.startsWith("'") && v.endsWith("'")) return v.slice(1, -1).replace(/''/g, "'");
  return v;
}

/** Convert VitePress custom containers (::: tip Title ... :::) and embeds to plain Markdown. */
export function normalizeMarkdown(md: string): string {
  return md
    .replace(/<style[\s\S]*?<\/style>/g, "")
    .replace(/<iframe[^>]*src="https:\/\/www\.youtube-nocookie\.com\/embed\/([A-Za-z0-9_-]+)"[^>]*><\/iframe>/g, "[Watch the launch video on YouTube](https://www.youtube.com/watch?v=$1)")
    .replace(/^:::\s*(tip|info|note|warning|danger|details)(?:[ \t]+([^\n]*))?\n([\s\S]*?)^:::\s*$/gm, (_, kind: string, label: string | undefined, inner: string) => {
      const heading = (label ?? "").trim() || kind[0]!.toUpperCase() + kind.slice(1);
      const lines = inner.trim().split("\n").map((line) => (line ? `> ${line}` : ">"));
      return `> **${heading}**\n>\n${lines.join("\n")}`;
    })
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** A page's frontmatter title and description (or its first heading), and its normalized body. */
function readPage(srcDir: string, path: string): Page {
  const text = readFileSync(join(srcDir, path), "utf8");
  const fm = /^---\n([\s\S]*?)\n---\n/.exec(text);
  const field = (name: string) => {
    const m = fm && new RegExp(`^${name}:\\s*(.*)$`, "m").exec(fm[1] ?? "");
    return m ? unquoteYaml(m[1] ?? "") : "";
  };
  const body = fm ? text.slice(fm[0].length) : text;
  const title = field("title") || /^# (.+)$/m.exec(body)?.[1] || path;
  const description = field("description");
  if (field("layout") === "home") {
    const clean = normalizeMarkdown(body).replace(/<div[^>]*>|<\/div>/g, "").replace(/<h2>([\s\S]*?)<\/h2>/g, "## $1").replace(/<p>([\s\S]*?)<\/p>/g, "$1").trim();
    const synthesized = [
      `# ${title}`,
      "",
      description,
      "",
      clean,
    ].filter(Boolean).join("\n");
    return { path, title, description, body: synthesized };
  }
  return { path, title, description, body: normalizeMarkdown(body) };
}

/** Sidebar links as page paths ("/guides/chrome" → "guides/chrome.md"), in sidebar order, by group. */
function sidebarGroups(sidebar: DefaultTheme.Sidebar | undefined): { text: string; paths: string[] }[] {
  const list = Array.isArray(sidebar)
    ? sidebar
    : sidebar && typeof sidebar === "object"
      ? Object.values(sidebar).flatMap((v) => (Array.isArray(v) ? v : v.items))
      : [];
  return list.map((g) => ({
    text: g.text ?? "",
    paths: (g.items ?? []).flatMap((i) => (i.link ? [`${i.link.replace(/^\//, "").replace(/\/$/, "/index")}.md`] : [])),
  }));
}

/**
 * Writes clean .md mirrors, llms.txt (https://llmstxt.org), and llms-full.txt into the built site.
 * When `site` is set, links go to same-origin .md mirrors under `site`; otherwise GitHub raw URLs.
 */
export function writeLlmsTxt(config: SiteConfig<DefaultTheme.Config>, o: { name: string; version: string; site?: string }) {
  const known = new Set(config.pages);
  const groups = sidebarGroups(config.site.themeConfig.sidebar).map((g) => ({ ...g, paths: g.paths.filter((p) => known.has(p)) }));
  const listed = new Set(groups.flatMap((g) => g.paths));
  const rest = config.pages.filter((p) => p !== "index.md" && !listed.has(p)).sort();
  if (rest.length) groups.push({ text: "Other pages", paths: rest });
  const page = (p: string) => readPage(config.srcDir, p);
  const siteBase = o.site?.replace(/\/+$/, "");
  const link = (p: Page) => (siteBase ? `${siteBase}/${p.path}` : `${RAW}/${p.path}`);

  // Emit clean .md mirror for every page alongside the built HTML.
  for (const rel of config.pages) {
    const p = page(rel);
    const outPath = join(config.outDir, rel);
    mkdirSync(dirname(outPath), { recursive: true });
    const header = siteBase
      ? `<!-- Canonical HTML: ${siteBase}/${rel.replace(/(^|\/)index\.md$/, "$1").replace(/\.md$/, "")} -->\n\n`
      : "";
    writeFileSync(outPath, `${header}${p.body}\n`);
  }

  const intro = [
    `# ${o.name}`,
    "",
    `> sap-ui-automation (npm, MIT, version ${o.version}) is an MCP server, a CLI and an SDK that let an AI agent see and interact with the SAP screens open on the user's machine: SAP GUI for Windows (through SAP GUI scripting, or the experimental network reader), SAP GUI for HTML (Web GUI), SAP Fiori and Web Dynpro in Chrome or Docker. It acts under the user's SAP authorisations; actions that may write run by default (SAP_WRITE=on), and SAP_WRITE=off makes it read-only. The server never logs on and never sees a password. Not affiliated with SAP SE.`,
    "",
    "Ways to connect:",
    "",
    "- `npx -y sap-ui-automation setup` adds the server and its skills to the coding agents it finds (Claude Code, Codex, Cursor and more); `npx -y sap-ui-automation setup --extension` configures the Chrome extension route; `npx -y sap-ui-automation doctor` checks what it can reach.",
    "- Local Streamable HTTP (for URL-only clients such as Joule Work Desktop): `npx -y sap-ui-automation serve --http` (`http://127.0.0.1:39017/mcp`, bearer token).",
    "- Claude Code plugin: `/plugin marketplace add DidroAI/sap-ui-mcp`, then `/plugin install sap-ui-automation@sap-ui-automation`.",
    `- Claude Desktop: open ${REPO}/releases/latest/download/sap-ui-automation.mcpb`,
    `- Chrome extension "SAP UI MCP", to work in your everyday Chrome: ${STORE}`,
    "- Docker image for Web GUI, Fiori and Web Dynpro (headless Chromium): `ghcr.io/didroai/sap-ui-mcp`",
    "- MCP Registry: io.github.DidroAI/sap-ui-automation",
    `- Set up with an agent: ${siteBase ? `${siteBase}/getting-started/setup-prompt.md` : `${RAW}/getting-started/setup-prompt.md`} (instructions for the agent: ${siteBase ? `${siteBase}/agent-setup.md` : `${RAW}/agent-setup.md`})`,
    "",
  ];
  const index = [...intro];
  const full = [...intro];
  if (known.has("index.md")) {
    const home = page("index.md");
    index.push("## Overview", "", `- [${home.title}](${link(home)})${home.description ? `: ${home.description}` : ""}`, "");
    full.push("---", "", `Source: ${link(home)}`, "", home.body, "");
  }
  for (const g of groups) {
    if (!g.paths.length) continue;
    index.push(`## ${g.text}`, "");
    for (const p of g.paths.map(page)) {
      index.push(`- [${p.title}](${link(p)})${p.description ? `: ${p.description}` : ""}`);
      full.push("---", "", `Source: ${link(p)}`, "", p.body, "");
    }
    index.push("");
  }
  index.push("## Source", "", `- [GitHub](${REPO}): code, issues, releases`, `- [npm](${NPM})`, `- [Product page](${PRODUCT_PAGE})`, "");
  if (siteBase) index.push(`Site: ${siteBase}/`, "");
  writeFileSync(join(config.outDir, "llms.txt"), index.join("\n"));
  writeFileSync(join(config.outDir, "llms-full.txt"), full.join("\n"));
}
