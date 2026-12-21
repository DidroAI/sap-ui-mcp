# Examples

## Clients

To set up every coding agent found on this machine at once (the server and
the skills): `npx -y sap-ui-automation setup`.

How to add the server to each client by hand, with a few prompts to try:

- [Claude Code](clients/claude-code.md)
- [Claude Desktop](clients/claude-desktop.md)
- [Codex](clients/codex.md)
- [Cursor](clients/cursor.md)
- [VS Code (GitHub Copilot)](clients/vscode.md)

Every client, in more detail: [Install in your client](../docs/getting-started/installation.md).
Clients that take a server by URL only (SAP Joule Work Desktop):
`npx -y sap-ui-automation serve --http`, see [MCP clients that take a URL](../docs/guides/http.md).

## Prompts

Longer prompts for common tasks: [prompts/](prompts/).

## Recorded tests

A test recorded with `sap_record` (listed with `SAP_RECORD_TOOLS=on`) and replayed without a model: [recorded-test/](recorded-test/).

## SDK

- [sdk/check-order.ts](sdk/check-order.ts): a script that attaches to an open Web GUI session and checks an order in VA03.
- [sdk/va03.sap.ts](sdk/va03.sap.ts): the same check as a test for `sap-ui-automation test`.
- [sdk/cutover-check.ts](sdk/cutover-check.ts): a read-only cutover check on a Web Dynpro app (SAP TM freight orders): each order displayed, compared with a CSV.

See [Writing tests with the SDK](../docs/guides/sdk-tests.md). To have the
agent save a task it finished as a TypeScript workflow it can run again
(`SAP_CODE_TOOLS=on`): [Reusable workflows](../docs/guides/workflows.md).
