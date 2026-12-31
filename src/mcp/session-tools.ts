/**
 * sap_sessions, sap_use and sap_screenshot. Each registers one tool: clients list the tools in the order they come.
 */
import { z } from "zod";
import { text, answer } from "./answers.js";
import { hiddenLines } from "../session/registry.js";
import { messageOf } from "../core/types.js";
import { SHOT_LIMIT } from "../mask/mask.js";
import { sessionsData, sessionsOutput, withData } from "./structured.js";
import { sessionLine, onLogonPage } from "./texts.js";
import type { ServerState } from "./server-state.js";

export function sessionsTool(shared: ServerState): void {
  const { server, structured, registry, agentOf, policy, systems, logon, data, settingNotice } = shared;
  server.registerTool(
    "sap_sessions",
    {
      title: "List open SAP sessions",
      description: "Use to find an open SAP session or recover a lost target. Lists session IDs and marks the active session.",
      inputSchema: {},
      ...(structured ? { outputSchema: sessionsOutput } : {}),
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    (_args, extra) =>
      answer(async () => {
        const found = await registry.discover();
        const { sessions, errors, hint } = found;
        // A CLI agent's list: its own active session marked, and its numbers kept until its next list.
        const agent = agentOf(extra);
        registry.listed(sessions, agent);
        const active = registry.activeOf(agent);
        const lines = sessions.map((s, i) => sessionLine(s, i, s.id === active, policy));
        // Extension mode: tabs another copy of this server holds (another chat or agent panel) are not listed.
        const elsewhere = systems?.elsewhere?.(sessions.length > 0);
        if (!sessions.length) lines.push(systems ? `No SAP session found. ${elsewhere ? `${elsewhere} ` : ""}${await systemsHint()}` : hint ? `No SAP session found. ${hint}` : "No SAP session found.");
        // A tab on SAP's logon page in a window nobody sees: where the user logs on.
        else if (logon && sessions.some(onLogonPage)) lines.push(logon);
        if (sessions.length && elsewhere) lines.push(elsewhere);
        lines.push(...hiddenLines(found));
        for (const e of errors) lines.push(`(${e})`);
        return withData(text(lines.join("\n")), data(() => sessionsData(sessions, active)));
      }).then(settingNotice),
  );

  /** With no session open: the registered systems, so that the agent can log on without asking for an address. */
  async function systemsHint(): Promise<string> {
    try {
      const list = await systems!.list();
      if (!list.length) return "No system is registered in the Chrome extension either: ask the user to open SAP in Chrome and click Add this SAP page in the extension's side panel (the SAP UI MCP icon in Chrome's toolbar).";
      return `Systems registered in the Chrome extension: ${list.map((x) => x.name).join(", ")}. sap_logon opens one and logs on.`;
    } catch (e) {
      return `(The Chrome extension did not answer: ${messageOf(e)})`;
    }
  }
}

export function useTool(shared: ServerState): void {
  const { server, watched, serial, attach, registry, agentOf, actShown, said, views, READS } = shared;
  server.registerTool(
    "sap_use",
    {
      title: "Switch the active SAP session",
      description: 'Use to switch the default SAP session for subsequent calls. Returns the newly selected screen.',
      inputSchema: { session: z.string().describe("number, id, system, transaction or sapgui|webgui|webdynpro|fiori") },
      // Read-only for SAP: it changes only which session this server's other tools use by default, then reads that session's screen.
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    ({ session: raw }, extra) =>
      watched(() =>
        answer(() =>
          serial(raw, "sap_use", async (at) => {
            const { driver, info } = await attach(at);
            registry.use(info.id, agentOf(extra));
            actShown.delete(info.id);
            const v = await driver.look({ compact: true });
            return text(await said(driver, info.id, v, views.present(info.id, v, true)));
          }, READS),
        ),
      ),
  );
}

export function screenshotTool(shared: ServerState): void {
  const { server, session, serial, registry, masked, READS } = shared;
  server.registerTool(
    "sap_screenshot",
    {
      title: "Screenshot of the SAP session",
      description: "Use when the user wants a picture or sap_look marks an area opaque, such as a chart. Returns a PNG of the SAP window or tab.",
      inputSchema: { session },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    ({ session: raw }) =>
      answer(() =>
        // In the session's turn, as every other tool: never mid-action, never beside another call on the driver.
        serial(raw, "screenshot", async (at) => {
          const png = await (await registry.driver(at)).screenshot();
          return { content: [{ type: "image", data: png.toString("base64"), mimeType: "image/png" }, ...(masked.on ? [{ type: "text" as const, text: SHOT_LIMIT }] : [])] };
        }, READS),
      ),
  );
}
