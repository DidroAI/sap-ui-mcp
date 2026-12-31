/**
 * sap_systems and sap_logon: the systems registered in the Chrome extension.
 */
import { z } from "zod";
import { fail, text, answer } from "./answers.js";
import { type SessionInfo } from "../core/types.js";
import { sessionLine, systemLine } from "./texts.js";
import type { ServerState } from "./server-state.js";

export function logonTools(shared: ServerState): void {
  const { systems, server, registry, pollMs, policy } = shared;
  if (systems) {
    server.registerTool(
      "sap_systems",
      {
        title: "List the registered SAP systems",
        description:
          "Use to find a registered SAP system to open with sap_logon. Shows the client, saved user and sign-in availability.",
        inputSchema: {},
        annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
      },
      () =>
        answer(async () => {
          const list = await systems.list();
          if (!list.length) return text("No SAP system is registered in the Chrome extension. Ask the user to open their SAP system in Chrome and click Add this SAP page in the extension's side panel (the SAP UI MCP icon in Chrome's toolbar). Never ask the user for a password.");
          const lines = list.map((x, i) => systemLine(x, i) + (systems.looksAt && !systems.looksAt(x.url) ? " Outside SAP_ALLOW_ORIGINS: this server does not look at its tabs." : ""));
          return text([...lines, "", "sap_logon opens one and logs on. Passwords stay in the extension: this server never sees them, and never asks the user for one."].join("\n"));
        }),
    );

    server.registerTool(
      "sap_logon",
      {
        title: "Open a registered SAP system and log on",
        description:
          "Use to open a registered SAP system or start a separate logon. The extension handles credentials. If sign-in is rejected, leave it to the user.",
        inputSchema: {
          system: z.string().describe("the system's name, as sap_systems lists it"),
          otherLogons: z
            .enum(["keep"])
            .optional()
            .describe('only after the user said so: SAP asks whether to end the user\'s other logons, and "keep" continues without ending them'),
          newSession: z.boolean().optional().describe("true: another session in a new window, even when one is open"),
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      },
      ({ system, otherLogons, newSession }) =>
        answer(async () => {
          const r = await systems.logon(system, { ...(otherLogons ? { otherLogons } : {}), ...(newSession ? { newSession: true } : {}) });
          const who = `${r.user ? ` as ${r.user}` : ""}${r.client ? `, client ${r.client}` : ""}`;
          const head =
            r.state === "logged_on"
              ? `Logged on to ${r.system}${who}.`
              : r.state === "already"
                ? `${r.system} is open and logged on in a tab already${who}.`
                : r.state === "sso"
                  ? `Opened ${r.system}; SAP logged on by itself (single sign-on).`
                  : `Opened ${r.system}. ${r.message || "SAP shows its logon page and no password is saved: ask the user to log on in the tab that is now in front, then call sap_sessions."}`;
          if (r.state === "needs_user") return text(head);
          // An extension older than newSession reuses the open tab: said as a failure, never as a new session.
          if (newSession && r.state === "already")
            return fail(`${head} No new session was opened: the Chrome extension reused the open tab, so it does not know newSession yet. Ask the user to update the extension (npx -y sap-ui-automation extension install, then reload it in chrome://extensions).`);
          // SAP_ALLOW_ORIGINS narrows what the server looks at, below what the extension shares: check before waiting.
          const sys = systems.looksAt ? (await systems.list().catch(() => [])).find((x) => x.name === r.system) : undefined;
          if (sys && !systems.looksAt!(sys.url))
            return text(`${head} This server does not look at ${new URL(sys.url).origin}: SAP_ALLOW_ORIGINS leaves it out. Ask whoever set up the server to add it there, or to remove SAP_ALLOW_ORIGINS (the extension already limits the server to the registered systems).`);
          // The tab is shared again once SAP's logon page is gone: find its session, and wait until SAP shows who is logged on.
          const id = r.targetId ? `chrome:${r.targetId}` : undefined;
          let info: SessionInfo | undefined;
          for (let i = 0; i < 20; i++) {
            const { sessions } = await registry.discover();
            info = sessions.find((s) => s.id === id);
            if (info && (info.system || (info.surface !== "webgui" && info.surface !== "webdynpro"))) break;
            await new Promise((res) => setTimeout(res, pollMs ?? 500));
          }
          if (!info) {
            return text(`${head} Its tab is not listed as a SAP session yet: call sap_sessions in a moment.`);
          }
          registry.active = info.id;
          // New or reused, its id, and whether SAP shows the system, client and user the logon was for.
          const how = r.state === "already" ? "reused (it was open already)" : "new";
          const shows = [info.system && `${info.system}${info.client ? ` (${info.client})` : ""}`, info.user].filter(Boolean).join(" ");
          const differs = (r.client && info.client && info.client !== r.client) || (r.user && info.user && info.user.toUpperCase() !== r.user.toUpperCase());
          const verified = !info.system
            ? info.surface === "webgui" || info.surface === "webdynpro"
              ? "not verified yet: SAP shows no system, client or user in the tab (still loading, or a popup): call sap_sessions before using it"
              : "the launchpad names no system (some do not): sap_look shows where it is"
            : differs
              ? `SAP shows ${shows}, not the logon's client ${r.client || "?"} and user ${r.user || "?"}: look at the tab before using it`
              : `verified: SAP shows ${shows}`;
          const { sessions } = await registry.discover();
          const next = newSession ? `Pass session "${info.id}" on every call in this session.` : "The session marked * is the active one: go on with sap_look or sap_act.";
          return text([head, `Session ${info.id}: ${how}; ${verified}.`, "", ...sessions.map((s, i) => sessionLine(s, i, s.id === registry.active, policy)), "", next].join("\n"));
        }),
    );
  }
}
