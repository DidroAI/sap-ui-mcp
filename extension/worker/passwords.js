// Saved passwords: kept, read and forgotten through the helper.

import { getSystems, putSystems } from "./systems.js";
import { helperInfo, native } from "./helper.js";

// Passwords live only in the computer's keychain, through the helper: never in the Chrome profile, where
// they would sit unencrypted on disk. Without a keychain no password is saved (the user logs on in the tab).
export async function savePassword(sys, password) {
  const h = await helperInfo(true);
  if (!h.ok) throw new Error("To save a password, install the helper first: in a terminal, run npx -y sap-ui-automation setup --extension, then restart Chrome. Or leave the password empty and log on in the tab.");
  if (!h.keychain) throw new Error("This computer has no keychain the helper can use, so the password is not saved. Leave it empty and log on in the tab.");
  const r = await native({ cmd: "secret.set", id: sys.id, value: password, label: sys.name });
  if (!r || !r.ok) throw new Error(`The keychain did not take the password${r && r.error ? `: ${r.error}` : ""}.`);
  await forgetProfilePassword(sys.id);
  return "keychain";
}

// Version 0.2 kept passwords in the profile when there was no helper: they move to the keychain once there is.
export async function migrateProfilePasswords() {
  const { secrets } = await chrome.storage.local.get("secrets");
  if (!secrets || !Object.keys(secrets).length) return;
  const h = await helperInfo(true);
  if (!h.ok || !h.keychain) return;
  const list = await getSystems();
  for (const sys of list) {
    if (sys.passwordIn !== "profile" || typeof secrets[sys.id] !== "string") continue;
    const r = await native({ cmd: "secret.set", id: sys.id, value: secrets[sys.id], label: sys.name });
    if (r && r.ok) sys.passwordIn = "keychain";
  }
  await putSystems(list);
  for (const sys of list) if (sys.passwordIn === "keychain") await forgetProfilePassword(sys.id);
}

export async function readPassword(sys) {
  if (sys.passwordIn === "keychain") {
    const r = await native({ cmd: "secret.get", id: sys.id });
    return r && r.ok && typeof r.value === "string" ? r.value : null;
  }
  if (sys.passwordIn === "profile") {
    const { secrets = {} } = await chrome.storage.local.get("secrets");
    return typeof secrets[sys.id] === "string" ? secrets[sys.id] : null;
  }
  return null;
}

async function forgetProfilePassword(id) {
  const { secrets } = await chrome.storage.local.get("secrets");
  if (secrets && id in secrets) {
    delete secrets[id];
    await chrome.storage.local.set({ secrets });
  }
}

export async function forgetPassword(sys) {
  await forgetProfilePassword(sys.id);
  if (sys.passwordIn === "keychain") await native({ cmd: "secret.delete", id: sys.id });
}
