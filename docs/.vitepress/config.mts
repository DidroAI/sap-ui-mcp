import { readFileSync } from "node:fs";
import { defineConfig } from "vitepress";
import { faqJsonLd, softwareJsonLd, writeLlmsTxt } from "./seo.mts";

// A static site: no analytics, no hosted search, no external fonts or scripts.
// The same markdown files ship in the npm package (docs/**/*.md) for agents to read offline.
//
// For search engines and agents: each page has a title and description (frontmatter), Open Graph
// and Twitter tags, JSON-LD on the home page (SoftwareApplication) and the FAQ (FAQPage), and the
// build writes clean .md mirrors, llms.txt and llms-full.txt. Canonical links and sitemap.xml need
// the address the site is served at: set DOCS_SITE_URL (for example https://docs.didro.ai/sap-ui-automation).
const SITE = process.env.DOCS_SITE_URL?.replace(/\/+$/, "");
const BASE = process.env.DOCS_BASE ? `/${process.env.DOCS_BASE.replace(/^\/+|\/+$/g, "")}/` : "/";
const NAME = "SAP UI MCP";
const DESCRIPTION = "Let an AI agent see and interact with the SAP screens you have open: SAP GUI for Windows, Web GUI, Fiori and Web Dynpro. Runs on your machine, under your SAP authorisations.";
const VERSION: string = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version;

/** The page's address under SITE, as VitePress serves it with cleanUrls. */
const pageUrl = (relativePath: string) => `${SITE}/${relativePath.replace(/(^|\/)index\.md$/, "$1").replace(/\.md$/, "")}`;

export default defineConfig({
  base: BASE,
  title: NAME,
  description: DESCRIPTION,
  lang: "en",
  cleanUrls: true,
  lastUpdated: false,
  srcExclude: ["README.md", "node_modules/**"],
  // Links to repository files (src/, CONTRIBUTING.md, ...) use full GitHub URLs, so every relative link must resolve.
  ignoreDeadLinks: false,
  ...(SITE ? { sitemap: { hostname: `${SITE}/` } } : {}),
  head: [
    ["meta", { name: "robots", content: "index,follow" }],
    ["link", { rel: "icon", type: "image/png", href: `${BASE}icon.png` }],
    ["meta", { property: "og:site_name", content: NAME }],
    ["meta", { name: "twitter:card", content: "summary_large_image" }],
  ],
  transformHead({ pageData, title, description }) {
    const home = pageData.relativePath === "index.md";
    const head: [string, Record<string, string>, string?][] = [
      ["meta", { property: "og:type", content: home ? "website" : "article" }],
      ["meta", { property: "og:title", content: title }],
      ["meta", { property: "og:description", content: description }],
      ["meta", { name: "twitter:title", content: title }],
      ["meta", { name: "twitter:description", content: description }],
    ];
    if (SITE) {
      const url = pageUrl(pageData.relativePath);
      const mdUrl = `${SITE}/${pageData.relativePath}`;
      const ogImage = `${SITE}/og-image.png`;
      head.push(
        ["link", { rel: "canonical", href: url }],
        ["link", { rel: "alternate", type: "text/markdown", title: "Markdown", href: mdUrl }],
        ["link", { rel: "alternate", type: "text/plain", title: "llms.txt", href: `${SITE}/llms.txt` }],
        ["meta", { property: "og:url", content: url }],
        ["meta", { property: "og:image", content: ogImage }],
        ["meta", { property: "og:image:width", content: "1200" }],
        ["meta", { property: "og:image:height", content: "630" }],
        ["meta", { name: "twitter:image", content: ogImage }],
      );
    }
    if (home) head.push(["script", { type: "application/ld+json" }, JSON.stringify(softwareJsonLd(VERSION, DESCRIPTION, SITE || undefined))]);
    if (pageData.relativePath === "faq.md") {
      const faq = faqJsonLd(readFileSync(new URL("../faq.md", import.meta.url), "utf8"));
      if (faq) head.push(["script", { type: "application/ld+json" }, JSON.stringify(faq)]);
    }
    return head;
  },
  async buildEnd(siteConfig) {
    writeLlmsTxt(siteConfig, { name: NAME, version: VERSION, site: SITE });
  },
  themeConfig: {
    search: { provider: "local" },
    nav: [
      { text: "Get started", link: "/getting-started/choose" },
      { text: "Tutorial", link: "/getting-started/tutorial" },
      { text: "Concepts", link: "/concepts/surfaces" },
      { text: "Guides", link: "/guides/chrome" },
      { text: "Reference", link: "/reference/tools" },
      { text: "Security", link: "/security" },
    ],
    sidebar: [
      {
        text: "Getting started",
        items: [
          { text: "Introduction", link: "/getting-started/" },
          { text: "Choose your setup", link: "/getting-started/choose" },
          { text: "Install in your client", link: "/getting-started/installation" },
          { text: "Set up with your agent", link: "/getting-started/setup-prompt" },
          { text: "Setup steps for agents", link: "/agent-setup" },
          { text: "Tutorial: your first test", link: "/getting-started/tutorial" },
          { text: "Your first session", link: "/getting-started/first-session" },
        ],
      },
      {
        text: "Concepts",
        items: [
          { text: "Surfaces", link: "/concepts/surfaces" },
          { text: "The screen view", link: "/concepts/screen-view" },
          { text: "Ids and handles", link: "/concepts/ids" },
          { text: "Actions", link: "/concepts/actions" },
          { text: "Safety model", link: "/concepts/safety" },
          { text: "How recording and replay work", link: "/concepts/recording" },
        ],
      },
      {
        text: "Guides",
        items: [
          { text: "Chrome and Edge: Web GUI and Fiori", link: "/guides/chrome" },
          { text: "Web Dynpro (SAP TM, MDG, FPM apps)", link: "/guides/web-dynpro" },
          { text: "Docker: Web GUI and Fiori", link: "/guides/docker" },
          { text: "MCP clients that take a URL (Joule)", link: "/guides/http" },
          { text: "SAP GUI for Windows (scripting)", link: "/guides/sap-gui-windows" },
          { text: "SAP GUI for Windows: network reader (experimental)", link: "/guides/network-reader" },
          { text: "CLI for coding agents", link: "/guides/cli-for-agents" },
          { text: "Several sessions at once", link: "/guides/sessions" },
          { text: "Recording and replay", link: "/guides/record-replay" },
          { text: "Record a person", link: "/guides/record-a-person" },
          { text: "Writing tests with the SDK", link: "/guides/sdk-tests" },
          { text: "Coming from Playwright", link: "/guides/from-playwright" },
          { text: "Test agents: plan, generate, heal", link: "/guides/test-agents" },
          { text: "Reusable workflows", link: "/guides/workflows" },
          { text: "Trace viewer", link: "/guides/trace-viewer" },
          { text: "Running in CI", link: "/guides/ci" },
        ],
      },
      {
        text: "Reference",
        items: [
          { text: "MCP tools", link: "/reference/tools" },
          { text: "Actions", link: "/reference/actions" },
          { text: "Capabilities by method", link: "/reference/capabilities" },
          { text: "Coverage by control", link: "/reference/coverage" },
          { text: "SDK API", link: "/reference/sdk" },
          { text: "Test runner", link: "/reference/test-runner" },
          { text: "File formats", link: "/reference/file-formats" },
          { text: "Configuration", link: "/reference/configuration" },
          { text: "CLI commands", link: "/reference/cli" },
        ],
      },
      {
        text: "More",
        items: [
          { text: "Security and data handling", link: "/security" },
          { text: "Benchmarks", link: "/benchmarks" },
          { text: "Comparison", link: "/comparison" },
          { text: "FAQ and troubleshooting", link: "/faq" },
        ],
      },
    ],
    socialLinks: [{ icon: "github", link: "https://github.com/DidroAI/sap-ui-mcp" }],
    editLink: { pattern: "https://github.com/DidroAI/sap-ui-mcp/edit/main/docs/:path" },
    footer: {
      message: "MIT licence. Independent open-source project, not affiliated with, endorsed by or sponsored by SAP SE. SAP and other SAP products are trademarks of SAP SE.",
    },
  },
});
