---
layout: home
title: "SAP UI MCP: an MCP server for SAP GUI, Web GUI, Fiori and Web Dynpro"
titleTemplate: false
description: "Let Claude, Codex, Cursor and other AI agents see and interact with the SAP screens you have open: SAP GUI for Windows, Web GUI, Fiori and Web Dynpro."
hero:
  name: SAP UI MCP
  text: Let AI agents see and interact with SAP screens
  tagline: SAP GUI for Windows, Web GUI, Fiori and Web Dynpro, in a compact text view. Runs locally or in Docker, under your SAP authorisations.
  actions:
    - theme: brand
      text: Choose your setup
      link: /getting-started/choose
    - theme: alt
      text: "Tutorial: your first test"
      link: /getting-started/tutorial
features:
  - title: The screens you already have open
    details: Finds your SAP GUI, Web GUI, Fiori and Web Dynpro sessions and works in them as you, under your SAP authorisations. It never sees a password. You log on, or the Chrome extension types the password from your OS keychain.
  - title: A compact, complete view
    details: One line per control with SAP's own ids, labels, values and whether they can be edited. After an action on the same screen, only what changed.
  - title: Guarded by default, read-only on demand
    details: Acts under your SAP authorisations in the system you point it at. SAP_WRITE=off makes it read-only; system, transaction and origin allow lists keep agents in bounds.
  - title: Runs locally or in Docker, no telemetry
    details: Nothing leaves your machine except what your MCP client sends to the model provider you chose. Run Web GUI, Fiori and Web Dynpro locally in Chrome or in a headless Chromium container.
  - title: Record, replay, SDK tests and workflows
    details: Record an agent's run, replay it with no model, write parameterised TypeScript tests and reusable workflows, inspect HTML traces, or export to Cloud ALM, Playwright, VBS and Gherkin.
  - title: Every MCP client, plus an agent CLI
    details: Claude Code, Claude Desktop, Codex, Cursor, Windsurf, VS Code, any stdio MCP client, or Streamable HTTP on 127.0.0.1 (`serve --http`) for URL-only clients — plus a fast daemonised CLI for coding agents without MCP.
---

<div class="launch-video">
  <h2>See it in 8 minutes</h2>
  <p>The Chrome extension, one setup command, then Codex working in two SAP sessions at once.</p>
  <div class="frame">
    <iframe src="https://www.youtube-nocookie.com/embed/YwM0q31qy2k" title="SAP UI MCP launch video" loading="lazy" allow="accelerometer; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen></iframe>
  </div>
</div>

<style>
.launch-video { max-width: 1152px; margin: 56px auto 0; padding: 0 24px; }
.launch-video h2 { font-family: var(--didro-font-display, inherit); font-size: clamp(1.5rem, 2.6vw, 2rem); font-weight: 400; letter-spacing: -0.035em; margin: 0 0 8px; border: 0; padding: 0; }
.launch-video p { margin: 0 0 18px; color: var(--vp-c-text-2); }
.launch-video .frame { position: relative; aspect-ratio: 16 / 9; border: 1px solid var(--vp-c-divider); overflow: hidden; background: var(--vp-c-bg-soft); }
.launch-video iframe { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; }
@media (min-width: 640px) { .launch-video { padding: 0 48px; } }
@media (min-width: 960px) { .launch-video { padding: 0 64px; } }
</style>
