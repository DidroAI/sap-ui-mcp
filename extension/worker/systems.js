// The user's SAP systems: how they are stored, their addresses, which one a page belongs to.

export function originOf(u) {
  try {
    return new URL(u).origin;
  } catch {
    return "";
  }
}

// A system: { id, name, url, kind, client, language, user, sso, passwordIn }
// url: the address to open (Web GUI or launchpad). sso: SAP logs the user on by
// itself (single sign-on, certificates), so no password is kept. passwordIn:
// "keychain" (the helper's OS keychain), "profile" (chrome.storage.local) or
// null. The password itself is never part of a system object.

export function validSystems(list) {
  if (!Array.isArray(list)) return [];
  return list.filter((x) => x && typeof x.id === "string" && typeof x.name === "string" && typeof x.url === "string" && systemPattern(x.url));
}

// The shared-site pattern of a system: its host, any port (SAP systems often answer on several).
export function systemPattern(u) {
  try {
    const url = new URL(u);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return `${url.protocol}//${url.hostname}/*`;
  } catch {
    return null;
  }
}

export function kindOf(u) {
  try {
    const p = new URL(u).pathname.toLowerCase();
    if (p.includes("/sap/bc/gui/sap/its/webgui")) return "webgui";
    if (p.includes("/sap/bc/ui2/flp") || p.includes("/ui2/ushell") || p.includes("fiorilaunchpad")) return "fiori";
  } catch {}
  return "other";
}

// The address a SAP page was opened at, cleaned up to register: no hash, only SAP's own start parameters.
function cleanSapUrl(u) {
  const url = new URL(u);
  const keep = new URLSearchParams();
  for (const k of ["sap-client", "sap-language", "~transaction", "sap-theme"]) if (url.searchParams.has(k)) keep.set(k, url.searchParams.get(k));
  url.search = keep.toString();
  url.hash = "";
  // Web GUI adds a session part after the service ("/webgui/~4E…" or ";~sysid=…"): drop it.
  url.pathname = url.pathname.replace(/(\/sap\/bc\/gui\/sap\/its\/webgui).*$/i, "$1");
  return url.toString();
}

// What the side panel proposes for the tab the user is on.
export function suggestionFor(tab) {
  let url;
  try {
    url = new URL(tab.url);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const kind = kindOf(tab.url);
  const sapLike = kind !== "other" || /\/sap\//i.test(url.pathname);
  const client = url.searchParams.get("sap-client") || "";
  const language = (url.searchParams.get("sap-language") || "").toUpperCase();
  const label = kind === "webgui" ? "Web GUI" : kind === "fiori" ? "Fiori" : "SAP";
  return {
    sapLike,
    url: cleanSapUrl(tab.url),
    kind,
    client,
    language,
    // A host name says which system it is (s4d.example.com -> S4D); on this computer, what kind of page it is.
    name: `${/^(localhost|127\.|\[::1\])/.test(url.hostname) ? label : url.hostname.split(".")[0].toUpperCase()}${client ? ` ${client}` : ""}`,
  };
}

// The address to open: the system's, with its client and language as SAP's URL parameters.
export function startUrl(sys) {
  const url = new URL(sys.url);
  if (sys.client && !url.searchParams.has("sap-client")) url.searchParams.set("sap-client", sys.client);
  if (sys.language && !url.searchParams.has("sap-language")) url.searchParams.set("sap-language", sys.language);
  return url.toString();
}

export async function getSystems() {
  return validSystems((await chrome.storage.local.get("systems")).systems);
}

export async function putSystems(list) {
  await chrome.storage.local.set({ systems: list });
}

export function findSystem(list, ref) {
  if (typeof ref !== "string" || !ref.trim()) return null;
  const r = ref.trim().toLowerCase();
  return list.find((x) => x.id === ref) || list.find((x) => x.name.toLowerCase() === r) || (list.filter((x) => x.name.toLowerCase().startsWith(r)).length === 1 ? list.find((x) => x.name.toLowerCase().startsWith(r)) : null);
}

// Does a tab show this system (same origin, under the system's path)?
export function tabOfSystem(sys, tabUrl) {
  try {
    const a = new URL(sys.url);
    const b = new URL(tabUrl);
    if (a.origin !== b.origin) return false;
    const base = a.pathname.replace(/\/[^/]*\.[a-z]+$/i, "/").replace(/\/+$/, "").toLowerCase();
    return b.pathname.toLowerCase().startsWith(base);
  } catch {
    return false;
  }
}

// Sites added with "Allow this site" before systems existed become systems.
export async function migrateSites() {
  const { sites } = await chrome.storage.local.get("sites");
  if (!Array.isArray(sites) || !sites.length) return;
  const list = await getSystems();
  for (const p of sites) {
    const m = /^(https?):\/\/([^/*]+)\/\*$/.exec(p);
    if (!m || list.some((x) => systemPattern(x.url) === p)) continue;
    list.push({ id: newId(), name: m[2], url: `${m[1]}://${m[2]}/`, kind: "other", client: "", language: "", user: "", sso: true, passwordIn: null });
  }
  await putSystems(list);
  await chrome.storage.local.remove("sites");
}

export function newId() {
  return "s" + [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function hostOfUrl(u) {
  try {
    return new URL(u).host;
  } catch {
    return String(u || "");
  }
}
