---
name: sap-ui-automation-setup
description: Installs, connects and diagnoses SAP UI Automation for an agent. Use for first-time MCP setup, missing SAP tools after installation, or a running server that cannot discover an expected SAP session.
---

# Connect an agent to SAP

Work on the machine that hosts the SAP browser or Windows GUI. Identify the agent client and intended surface. For a packaged desktop connector, use the [client-specific installation guide](https://docs.didro.ai/sap-ui-automation/getting-started/installation). For a coding agent with a terminal, use the steps below.

1. **Install or register the server.** Check `node -v` (22 or later). Preview client configuration with `npx -y sap-ui-automation setup --dry-run` (in Windows PowerShell: `npx.cmd -y sap-ui-automation setup --dry-run`, since PowerShell blocks `npx` when scripts are disabled). Target the requested client, for example `setup codex`. Add `--extension` for the Chrome extension connection. Apply the intended setup and restart the client or open a new chat when prompted. For an existing installation, start at the failing stage.
2. **Diagnose discovery.** Run `npx -y sap-ui-automation doctor` (`doctor --extension` for the extension). It ends with the route at `1/4 installed`, `2/4 waiting for sign-in`, `3/4 attached` or `4/4 first screen read` and one next step: do that step, run doctor again, until `4/4`. Follow the findings for the intended surface. For launched Chrome, use `npx -y sap-ui-automation browser` and have the user open their SAP address there. For the extension, verify the intended tab is shared. For Windows GUI, check the running SAP GUI session and the scripting or DIAG connection identified by doctor. The user handles SAP credentials and sign-in.
3. **Verify through the client.** Check that the restarted MCP client lists the SAP tools. Use `sap_sessions` and `sap_look` on the intended session, then report its transaction or screen title. If only a terminal is available, `npx -y sap-ui-automation sessions` and `npx -y sap-ui-automation look --session "<id>" --print` verify local screen access. Report client-side verification as pending until an MCP read succeeds.

Keep the configured write mode throughout setup. A screen read is sufficient to verify the connection. For platform-specific fixes, consult the [setup guide](https://docs.didro.ai/sap-ui-automation/getting-started/setup-prompt).
