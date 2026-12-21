---
title: "SAP UI MCP over HTTP: Joule Work Desktop and other clients that take a URL"
description: "Run the sap-ui-automation MCP server over Streamable HTTP on your own machine, for MCP clients that add a server by URL and token only, such as SAP Joule Work Desktop."
---

# MCP clients that take a URL

Most MCP clients start the server themselves, over stdio. Some take a
server by URL only: SAP Joule Work Desktop adds an MCP server under
Extensions > Connectors as an address and a token. For those, run the
server over HTTP on your own machine:

```sh
npx -y sap-ui-automation serve --http
```

It prints the address and the token:

```text
sap-ui-automation: MCP server on http://127.0.0.1:39017/mcp
  Add it to your MCP client as a remote server (Streamable HTTP), with bearer token authentication:
    URL:   http://127.0.0.1:39017/mcp
    Token: 3q2-…
```

Keep it running while you work: the client does not start it. It is the
same server as on stdio, with the same tools, screen view and guard, and
it works in the SAP sessions open on this machine, as you.

## Joule Work Desktop

1. Run `npx -y sap-ui-automation serve --http` (in PowerShell: `npx.cmd`)
   and leave the window open.
2. In Joule Work Desktop, open Extensions > Connectors > + New > Add Connector.
3. Name: `SAP UI MCP`. URL: the address printed. Authentication: Bearer
   Token, with the token printed.
4. Open an SAP screen (SAP GUI with scripting on, or Web GUI or Fiori in the
   SAP window: [Choose a surface](../getting-started/choose.md)) and ask
   Joule what is on it.

Not tested with Joule yet: we have not checked that Joule accepts a
connector on `127.0.0.1`, or that your company's Joule policy allows it.
Tell us what you find on [GitHub](https://github.com/DidroAI/sap-ui-mcp/issues).

The client's model reads the screens the server answers with (see
[Security and data handling](../security.md)). With Joule, that is the
model SAP runs behind it.

## Security

- It listens on 127.0.0.1 only: nothing on the network reaches it.
- Every request needs `Authorization: Bearer <token>`. The token is made
  once and kept in `http-token` in your state folder, readable by you only,
  so the connector keeps working after a restart. Set `SAP_HTTP_TOKEN` to
  choose it; delete the file to get a new one.
- A request whose Host header is not `127.0.0.1` or `localhost` is refused,
  so a web page cannot reach it by pointing its own name at your machine.
- Writes follow `SAP_WRITE` as on stdio. For a client whose approval of each
  tool call you do not know, start with writes off:
  `SAP_WRITE=off npx -y sap-ui-automation serve --http`
  ([Safety model](../concepts/safety.md)).

## Options

| | |
| --- | --- |
| `--port <n>` or `SAP_HTTP_PORT` | another port (default 39017) |
| `SAP_HTTP_TOKEN` | the token, at least 16 characters |

Every other setting is read as on stdio: [Configuration](../reference/configuration.md).
One client session at a time: a client that connects again replaces the
session before it.
