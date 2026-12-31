// Requests from the relay: each is checked before anything reaches Chrome.

import { methodDenied, BODY_READS, siteUrls } from "../policy.js";
import { rpcError, sleep, cdpError } from "./util.js";
import { getSystems, kindOf, tabOfSystem } from "./systems.js";
import { isAllowedUrl, scope, currentTargets, invalidateTargets, privateTabs } from "./scope.js";
import { owners, conns, holderOf, heldByOther, reserved } from "./copies.js";
import {
  children,
  attachedTargets,
  requests,
  attached,
  rootClientPage,
  resetSession,
  detachTab,
  attachTab,
} from "./attachment.js";
import { sessionTarget } from "./children.js";
import { allowedCache, BLANK_HOLD_MS, leaveOrigin, computeAllowed, reoffer, scheduleRecompute } from "./sharing.js";
import { probe } from "./page.js";
import { PASSWORD_KINDS, replaceForUser, checkPasswordPage } from "./password-pages.js";
import { logonSystem } from "./logon.js";
import { noteAgentTab } from "./agent-view.js";

function requireTabId(m) {
  if (!Number.isInteger(m.tabId)) throw rpcError("tabId missing");
  return m.tabId;
}

async function checkCdp(m, tabId) {
  const method = m.method;
  const params = m.params || {};
  const sid = typeof m.sessionId === "string" ? m.sessionId : undefined;
  if (m.sessionId !== undefined && typeof m.sessionId !== "string") throw rpcError("bad sessionId");
  const denied = methodDenied(method);
  if (denied) throw rpcError(denied);
  if (sid !== undefined && !children.get(tabId)?.has(sid)) throw rpcError(`session ${sid} is not a shared child of tab ${tabId}`);
  switch (method) {
    case "Network.enable":
      // Bodies come inline, so that the extension can see a password in them (a client asking for none
      // would get "hasPostData" without the body, and could then fetch it with getRequestPostData).
      m.params = { ...params, maxPostDataSize: 65536 };
      break;
    case "Page.disable":
    case "Network.disable":
      // The extension relies on these events to see a tab leave the shared sites.
      throw rpcError(`${method} is not available through the extension`);
    case "Target.setAutoAttach":
      if (params.flatten !== true) throw rpcError("Target.setAutoAttach needs flatten: true through the extension");
      break;
    case "Target.detachFromTarget":
      if (typeof params.sessionId !== "string" || !children.get(tabId)?.has(params.sessionId)) throw rpcError("Target.detachFromTarget: not a shared child session");
      break;
    case "Target.getTargetInfo": {
      const own = attachedTargets.get(tabId);
      const kids = [...(children.get(tabId)?.values() || [])].map((c) => c.targetId);
      if (params.targetId !== undefined && params.targetId !== own && !kids.includes(params.targetId)) throw rpcError("Target.getTargetInfo: not a shared target");
      break;
    }
    case "Page.navigateToHistoryEntry": {
      let entry;
      try {
        const h = await chrome.debugger.sendCommand(sessionTarget(tabId, sid), "Page.getNavigationHistory");
        entry = (h.entries || []).find((e) => e.id === params.entryId);
      } catch {}
      if (!entry || !isAllowedUrl(entry.url)) throw rpcError(`Page.navigateToHistoryEntry: ${entry ? entry.url : "that entry"} is not a shared site`);
      break;
    }
    default:
      if (BODY_READS.has(method)) {
        const r = typeof params.requestId === "string" ? requests.get(tabId)?.get((sid || "") + "|" + params.requestId) : null;
        if (!r || !r.ok) throw rpcError(`${method}: request ${params.requestId} is not a request to a shared site`);
        if (r.secret && method === "Network.getRequestPostData") throw rpcError(`${method}: request ${params.requestId} sends a password; its body stays in the browser`);
      }
  }
  for (const u of siteUrls(method, params)) {
    if (u === null || !isAllowedUrl(u)) throw rpcError(`${method}: ${u === null ? "a site must be named and" : u} is not a shared site`);
  }
}

// Checks a client's command for a tab and sends it to Chrome; { pending } is its answer. Only the copy
// that holds the tab may send it anything.
const cdpQueue = new Map(); // "tabId/sessionId" -> the previous command's turn
async function sendCdp(m, tabId, conn) {
  if (!allowedCache.has(tabId) || scope.paused) throw rpcError(`tab ${tabId} is not shared with sap-ui-automation`);
  if (!attached.has(tabId) || owners.get(tabId) !== conn) throw rpcError(`tab ${tabId} is not attached`);
  if (typeof m.method !== "string") throw rpcError("method missing");
  await checkCdp(m, tabId);
  // The tab may have left the shared sites without an event the
  // extension saw (page JS, history): check its URL now.
  const pageOf = (targets) => targets.find((x) => x.tabId === tabId && x.type === "page");
  let t = pageOf(await currentTargets());
  // Between two documents (URL blank): the command waits for the URL.
  for (const end = Date.now() + BLANK_HOLD_MS; t && t.url === "" && Date.now() < end; ) {
    await sleep(50);
    invalidateTargets();
    t = pageOf(await currentTargets());
  }
  if (!t || !isAllowedUrl(t.url)) {
    if (attached.has(tabId)) leaveOrigin(tabId);
    throw rpcError(`tab ${tabId} is not shared with sap-ui-automation (it left the shared sites)`);
  }
  if (!attached.has(tabId) || owners.get(tabId) !== conn || conns.get(conn.port) !== conn || privateTabs.has(tabId) || scope.paused) throw rpcError(`tab ${tabId} is not attached`);
  const target = sessionTarget(tabId, m.sessionId);
  noteAgentTab(tabId);
  const enablePage = m.method === "Page.enable";
  const childEntry = enablePage && m.sessionId ? children.get(tabId)?.get(m.sessionId) : undefined;
  const hadPage = enablePage ? (childEntry ? childEntry.clientPage : rootClientPage.has(tabId)) : false;
  if (enablePage) {
    if (childEntry) childEntry.clientPage = true;
    else if (!m.sessionId) rootClientPage.add(tabId);
  }
  // Sent now; its answer is awaited after the next command of the tab went out.
  const pending = chrome.debugger.sendCommand(target, m.method, m.params || {}).catch((e) => {
    if (enablePage && !hadPage) {
      if (childEntry) childEntry.clientPage = false;
      else if (!m.sessionId) rootClientPage.delete(tabId);
    }
    throw cdpError(e);
  });
  return { pending };
}

// A request of one copy's relay: its answer goes back to that copy only.
export async function handleRequest(m, conn) {
  if (conns.get(conn.port) !== conn) throw rpcError("the server disconnected");
  switch (m.type) {
    case "tabs": {
      const { allowed } = await computeAllowed();
      return { tabs: [...allowed.values()] };
    }
    case "attach": {
      const tabId = requireTabId(m);
      // One copy drives a tab at a time: a tab another copy holds, or logged on in, is refused. Claimed before
      // anything is awaited, so that a second copy's attach on its way is refused too.
      const other = holderOf(tabId);
      if (other && other !== conn) throw heldByOther(tabId, other);
      const was = owners.get(tabId);
      owners.set(tabId, conn);
      try {
        // Still attached for a copy that left (its tabs are being let go): this copy gets a debugger session of its
        // own, not the one the other copy's Playwright set up (its scripts, bindings, auto-attach).
        if (was && was !== conn && attached.has(tabId)) await resetSession(tabId);
        const tab = await attachFor(tabId, conn);
        reserved.delete(tabId);
        return { tab };
      } catch (e) {
        if (owners.get(tabId) === conn && !attached.has(tabId)) {
          owners.delete(tabId);
          // The copies refused while this one claimed it may take it now.
          reoffer(tabId, conn);
        }
        throw e;
      }
    }
    case "detach": {
      // Only the copy that holds a tab lets it go; then the other copies may take it.
      const tabId = requireTabId(m);
      if (owners.get(tabId) === conn) {
        await detachTab(tabId, true);
        reoffer(tabId, conn);
      }
      return {};
    }
    case "systems":
      return { systems: await systemsForServer() };
    case "logon":
      // The answer says who is logged on where, or why not: never the password.
      return await logonSystem(m.system, { by: "server", conn, otherLogons: m.otherLogons === "keep" ? "keep" : null, newSession: m.newSession === true });
    case "cdp": {
      const tabId = requireTabId(m);
      // A client relies on the order of a session's commands (Playwright reads Page.getFrameTree's answer before
      // Runtime.enable's events): they reach Chrome in the order they came, whatever each waits for here. Each
      // session has its own turn: one waiting for a blank URL holds back only its own session's commands.
      const key = `${tabId}/${m.sessionId || ""}`;
      const step = (cdpQueue.get(key) || Promise.resolve()).then(() => sendCdp(m, tabId, conn));
      const turn = step.then(
        () => {},
        () => {},
      );
      cdpQueue.set(key, turn);
      turn.then(() => cdpQueue.get(key) === turn && cdpQueue.delete(key));
      const { pending } = await step;
      return { result: (await pending) || {} };
    }
    default:
      throw rpcError(`unknown request type ${m.type}`, -32601);
  }
}

// The attach of a tab the copy has claimed: the tab, once the debugger is on it.
async function attachFor(tabId, conn) {
  let { allowed, all } = await computeAllowed();
  let tab = allowed.get(tabId);
  // During a cross-process navigation Chromium's getTargets() can transiently report url: ""
  // right after tabAdded was sent; wait briefly for the URL to commit before deciding.
  for (let i = 0; i < 10 && all.get(tabId)?.url === "" && !privateTabs.has(tabId); i++) {
    await new Promise((r) => setTimeout(r, 50));
    ({ allowed, all } = await computeAllowed());
    tab = allowed.get(tabId);
  }
  if (!tab || all.get(tabId)?.url === "") {
    scheduleRecompute();
    throw rpcError(`tab ${tabId} is not shared with sap-ui-automation`);
  }
  attachedTargets.set(tabId, tab.targetId);
  try {
    await attachTab(tabId);
  } catch (e) {
    if (!attached.has(tabId)) attachedTargets.delete(tabId);
    throw rpcError(`cannot attach to tab ${tabId}: ${e.message || e}`);
  }
  // The copy left while the debugger attached: the tab is not left attached for nobody.
  if (conns.get(conn.port) !== conn || owners.get(tabId) !== conn) {
    if (owners.get(tabId) === conn || !owners.has(tabId)) {
      await detachTab(tabId, true);
      reoffer(tabId, conn);
    }
    throw rpcError("the server disconnected");
  }
  // A tab that already shows a password field when the server first takes it (the user opened SAP's
  // logon page themselves): held back like one that loads such a page later.
  const st = await probe(tabId);
  if (PASSWORD_KINDS.includes(st.kind)) {
    replaceForUser(tabId);
    throw rpcError(`tab ${tabId} shows a logon page: the user logs on in a new tab first (it is shared once SAP shows the system)`);
  }
  // Taken in the middle of a load, or after its load event, its form may be drawn later: watched as after a load.
  if (st.kind !== "app" && st.kind !== "sap_error") checkPasswordPage(tabId);
  return tab;
}

// What the server sees of the systems: never a password, only whether one is saved.
async function systemsForServer() {
  const list = await getSystems();
  const targets = await currentTargets().catch(() => []);
  return list.map((x) => ({
    id: x.id,
    name: x.name,
    url: x.url,
    kind: x.kind || kindOf(x.url),
    client: x.client || "",
    language: x.language || "",
    user: x.user || "",
    logon: x.sso ? "sso" : x.passwordIn ? "password" : "manual",
    // What SAP answered to the last logon, while it stands (a refused password, a lock): never its password.
    ...(x.logonIssue ? { issue: { reason: x.logonIssue.reason, at: new Date(x.logonIssue.at).toISOString() } } : {}),
    open: targets.some((t) => t.type === "page" && tabOfSystem(x, t.url) && !privateTabs.has(t.tabId)),
  }));
}
