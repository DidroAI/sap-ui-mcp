import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { disconnectChrome, extensionMode, headlessLogon, sapWindowHeadless, wantInspect } from "../surfaces/browser/chrome.js";
import { CONFIRM_REMOVED, policyFromEnv } from "../guard/guard.js";
import { messageOf } from "../core/types.js";
import { viewModeFromEnv } from "../view/views.js";
import { createServer } from "./server.js";
import { ledgerFromEnv, stateHome } from "../act/ledger.js";
import { surfacesFromEnv } from "../surfaces/index.js";
import { SERVER_NAME } from "../core/version.js";

/**
 * The line for the client's server log when SAP_WRITE is still "confirm", a removed mode now read as off:
 * every write will be refused, and the line says how to allow writes or drop it.
 */
export function confirmRemovedLogNote(env: Record<string, string | undefined>): string | undefined {
  return policyFromEnv(env).confirmRemoved ? `${SERVER_NAME}: ${CONFIRM_REMOVED}` : undefined;
}

/**
 * The MCP server as an entry point runs it (stdio here, HTTP in http.ts): built from the environment, with
 * the extension's relay started, and a close that ends the process. The caller connects the transport.
 */
export async function startServer(env: Record<string, string | undefined>): Promise<{ server: McpServer; close: () => Promise<void> }> {
  // SAP_BROWSER=extension: the systems registered in the extension, for sap_systems and sap_logon.
  const systems = extensionMode(env) ? (await import("../surfaces/browser/extension/index.js")).systemsAccess : undefined;
  const surfaces = surfacesFromEnv(env);
  // SAP_CHROME_INSPECT: while the server runs, the user can log on in a headless SAP window through chrome://inspect.
  wantInspect();
  const { server, registry, recorder, panelRecord } = createServer({
    policy: policyFromEnv(env),
    surfaces,
    view: viewModeFromEnv(env),
    ...(systems ? { systems: systems(env) } : {}),
    logon: headlessLogon(env),
    headless: sapWindowHeadless(env),
    ledger: ledgerFromEnv("mcp", env),
    state: stateHome(env),
    sayWrites: true,
  });
  // Runs once, and gives up after 3 s: a host that hangs never keeps the server alive.
  let closing: Promise<void> | undefined;
  const close = () =>
    (closing ??= (async () => {
      const work = (async () => {
        // A recording still on is saved as it is, marked incomplete.
        await recorder.close().catch(() => {});
        await registry.closeAll().catch(() => {});
        await disconnectChrome().catch(() => {});
        await Promise.allSettled(surfaces.map((s) => s.close?.()));
      })();
      await Promise.race([work, new Promise((r) => setTimeout(r, 3000).unref())]);
      process.exit(0);
    })());
  process.on("SIGINT", close);
  process.on("SIGTERM", close);
  // SAP_WRITE=confirm, removed and read as off: every write will be refused. Said in the client's server log.
  const note = confirmRemovedLogNote(env);
  if (note) process.stderr.write(`${note}\n`);
  // SAP_BROWSER=extension: the relay listens from the start, so the extension has paired before the first tool call.
  // The side panel's Start/Stop recording button records a person in this process.
  if (extensionMode(env))
    void import("../surfaces/browser/extension/index.js")
      .then((m) => {
        m.panelRecording(panelRecord, recorder);
        return m.extensionRelay(env);
      })
      .catch((e) => process.stderr.write(`${SERVER_NAME}: ${messageOf(e)}\n`));
  return { server, close };
}

/** Runs the server on stdio until the client closes it. */
export async function serveStdio(env: Record<string, string | undefined> = process.env): Promise<void> {
  const { server, close } = await startServer(env);
  process.stdin.on("close", close);
  await server.connect(new StdioServerTransport());
}
