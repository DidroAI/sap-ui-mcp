// The helper (native messaging host): the machine's pairing code and the keychain.

import { getConfig, validCode } from "./config.js";

const NATIVE_HOST = "ai.didro.sap_ui_automation";

let helper = null; // { ok, keychain } once asked

export async function native(msg) {
  try {
    return await chrome.runtime.sendNativeMessage(NATIVE_HOST, msg);
  } catch {
    return null; // not installed, or it failed to start
  }
}

// Asked once per worker; when it was missing, again after a while (the user may have installed it since).
export async function helperInfo(force = false) {
  if (helper && !force && (helper.ok || Date.now() - helper.at < 15000)) return helper;
  const r = await native({ cmd: "hello" });
  helper = r && r.ok ? { ok: true, keychain: r.keychain || null, at: Date.now() } : { ok: false, keychain: null, at: Date.now() };
  return helper;
}

// Pairing in one click (or none): the helper reads the machine's pairing code.
export async function pairWithHelper() {
  const cfg = await getConfig();
  if (cfg.codeManaged) return { ok: false, error: "The pairing code is set by your organization." };
  const r = await native({ cmd: "pair" });
  if (!r || !r.ok) {
    await helperInfo(true);
    return { ok: false, error: r ? r.error || "the helper failed" : "helper_missing" };
  }
  const code = validCode(r.code);
  if (!code) return { ok: false, error: "the helper gave an invalid code" };
  if (code !== cfg.code) await chrome.storage.local.set({ pairingCode: code });
  // The helper answered: a "missing" kept from before setup ran must not hold the password field off.
  await helperInfo(true);
  return { ok: true };
}
