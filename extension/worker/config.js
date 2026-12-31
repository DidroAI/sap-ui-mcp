// The settings: the user's (chrome.storage.local) and the organization's (managed policy).

import { normalizeCode, CODE_LENGTH } from "../code.js";
import { validSystems, systemPattern } from "./systems.js";

async function getManaged() {
  try {
    return (await chrome.storage.managed.get(null)) || {};
  } catch {
    return {};
  }
}

// A pairing code counts only with exactly CODE_LENGTH characters after
// normalizing: a short code could be brute-forced from the MACs a fake relay
// collects (PROTOCOL.md, Pairing).
export function validCode(raw) {
  const n = normalizeCode(raw);
  return n.length === CODE_LENGTH ? n : null;
}

export async function getConfig() {
  const [local, managed] = await Promise.all([chrome.storage.local.get(null), getManaged()]);
  const managedSet = typeof managed.pairingCode === "string" && managed.pairingCode.trim() !== "";
  const managedCode = validCode(managed.pairingCode);
  const managedPort = Number.isInteger(managed.port) ? managed.port : null;
  const localPort = Number.isInteger(local.port) ? local.port : null;
  return {
    // An invalid managed code does not fall back to the user's: the policy means to replace it.
    code: managedSet ? managedCode : validCode(local.pairingCode),
    codeManaged: managedSet,
    codeManagedInvalid: managedSet && !managedCode,
    port: managedPort ?? localPort,
    portManaged: managedPort !== null,
    paused: !!local.paused,
    sites: [...(Array.isArray(local.sites) ? local.sites.filter((x) => typeof x === "string") : []), ...validSystems(local.systems).map((x) => systemPattern(x.url)).filter(Boolean)],
    systems: validSystems(local.systems),
    managedOrigins: Array.isArray(managed.allowedOrigins) ? managed.allowedOrigins.filter((x) => typeof x === "string") : [],
    // IT's switch: no recording of what the user does, from the side panel or by the agent.
    recordingDisabled: managed.recordingDisabled === true,
  };
}
