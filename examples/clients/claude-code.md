# Claude Code

```sh
claude mcp add sap-ui-automation --scope user -- npx -y sap-ui-automation
```

Or the plugin, which adds the bundled skills (`sap-ui-automation`,
`sap-ui-automation-cli`, `sap-ui-automation-setup`,
`sap-ui-workflow-authoring`) and the three test agents
([planner, generator, healer](../../docs/guides/test-agents.md)) as subagents:

```text
/plugin marketplace add DidroAI/sap-ui-mcp
/plugin install sap-ui-automation@sap-ui-automation
```

By default (`SAP_WRITE=on`) actions that may write run; Claude Code asks
before each `sap_act` call unless your permission settings allow it. For a
read-only server:

```sh
claude mcp add --scope user --env SAP_WRITE=off --transport stdio sap-ui-automation -- npx -y sap-ui-automation
```

Check with `/mcp` in a session. More: [installation](../../docs/getting-started/installation.md#claude-code).

## Try

- "Look at my SAP screen and list the required fields that are still empty."
- "Open VA03 for sales order 4711 and summarise the items, quantities and net values in a table. Read only."
- On a test system, with writes on: "In the open VA02 order, set the requested delivery date of item 10 to next Monday. Ask me before you save."
