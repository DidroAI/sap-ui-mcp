# Codex

```sh
codex mcp add sap-ui-automation -- npx -y sap-ui-automation

# read-only:
codex mcp add sap-ui-automation --env SAP_WRITE=off -- npx -y sap-ui-automation
```

Or in `~/.codex/config.toml`:

```toml
[mcp_servers.sap-ui-automation]
command = "npx"
args = ["-y", "sap-ui-automation"]

[mcp_servers.sap-ui-automation.env]
SAP_WRITE = "on"   # on (default) | off (read-only)
```

Under `on`, the default, `sap_act` is marked destructive, so Codex asks
before each call. `off` refuses writes.

The CLI, the IDE extension and the desktop app share this file. More:
[installation](../../docs/getting-started/installation.md#codex).

## Try

- "Look at my SAP screen and list the required fields, with their technical names."
- "In the open SE16N session, show the first 20 rows of table MARA for material type FERT and write them to mara.csv."
- "In a clean test session, record yourself displaying material 4711 in MM03, check its description, then replay the test." (with `SAP_RECORD_TOOLS=on` in `env`)
