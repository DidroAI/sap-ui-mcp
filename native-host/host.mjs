// sap-ui-automation helper: the native messaging host of the sap-ui-automation Chrome extension.
//
// Chrome starts it, for this extension only (allowed_origins in its manifest), once per message:
// - "pair": the machine's pairing code, the one the server uses, so the user never copies it by hand;
// - "secret.*": SAP passwords the user saved in the extension, kept in the OS keychain
//   (macOS Keychain, the Secret Service through secret-tool on Linux, DPAPI on Windows).
//
// It never talks to the MCP server, and never writes a password to a log, a file in clear or the command line.
// Plain Node.js with no dependencies: `sap-ui-automation extension install` copies it next to the pairing file.
import { spawnSync } from "node:child_process";
import { randomInt } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";

const SERVICE = "sap-ui-automation";
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const CODE_LENGTH = 26;
const MAX_MESSAGE = 64 * 1024;

// The same as extension/code.js and src/surfaces/browser/extension/pairing.ts (test/surfaces/browser/extension/pairing.test.ts checks it).
export const normalizeCode = (s) =>
  String(s || "")
    .toUpperCase()
    .replace(/[IL]/g, "1")
    .replace(/O/g, "0")
    .replace(/[^0-9A-Z]/g, "");
export const formatCode = (c) => normalizeCode(c).replace(/(.{5})(?=.)/g, "$1-");

// The same file as src/surfaces/browser/extension/pairing.ts (pairingFile).
function configDir(platform = process.platform, env = process.env, home = homedir()) {
  if (platform === "win32") return win32.join(env.APPDATA || win32.join(home, "AppData", "Roaming"), SERVICE);
  if (platform === "darwin") return posix.join(home, "Library", "Application Support", SERVICE);
  return posix.join(env.XDG_CONFIG_HOME || posix.join(home, ".config"), SERVICE);
}

function ownerOnly(file) {
  if (process.platform === "win32") return;
  if ((statSync(file).mode & 0o077) !== 0) chmodSync(file, 0o600);
}

// The same rules as readOrCreateCode: read the file, else make a code with mode 0600.
function pairingCode() {
  const dir = configDir();
  const file = (process.platform === "win32" ? win32 : posix).join(dir, "extension-pairing");
  try {
    const code = normalizeCode(readFileSync(file, "utf8"));
    if (code.length === CODE_LENGTH) {
      ownerOnly(file);
      return code;
    }
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  let code = "";
  for (let i = 0; i < CODE_LENGTH; i++) code += CROCKFORD[randomInt(32)];
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(file, `${formatCode(code)}\n`, { mode: 0o600 });
  ownerOnly(file);
  return code;
}

// ---------------------------------------------------------------- keychains

const validId = (id) => typeof id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(id);

function onPath(cmd) {
  const r = spawnSync(process.platform === "win32" ? "where" : "which", [cmd], { stdio: "ignore" });
  return r.status === 0;
}

const run = (cmd, args, input) => spawnSync(cmd, args, { input: input ?? "", encoding: "utf8", windowsHide: true, timeout: 20_000 });

// `/usr/bin/security find-generic-password -w` prints lowercase hex instead of UTF-8 whenever a
// stored password holds non-ASCII or control bytes (ambiguous with a password that looks like hex).
// Printable ASCII stays raw (readable in Keychain Access and compatible with earlier installs);
// anything else is stored as printable ASCII with a prefix so `-w` always returns it verbatim.
const MACOS_B64 = "sap-ui-b64:";
export const encodeMacosSecret = (value) =>
  /^[\x20-\x7e]+$/.test(value) && !value.startsWith(MACOS_B64) ? value : `${MACOS_B64}${Buffer.from(value, "utf8").toString("base64")}`;
export const decodeMacosSecret = (stored) =>
  stored.startsWith(MACOS_B64) ? Buffer.from(stored.slice(MACOS_B64.length), "base64").toString("utf8") : stored;

const macos = {
  name: "macOS Keychain",
  available: () => process.platform === "darwin" && existsSync("/usr/bin/security"),
  // `security -i` reads its command from stdin, and -X takes the password in hex: it never shows in the process list.
  set(id, value, label) {
    const hex = Buffer.from(encodeMacosSecret(value), "utf8").toString("hex");
    // One line of `security -i` input: no quote, backslash or line break may get into it.
    const quote = (s) => `"${String(s).replace(/["\\\r\n]/g, " ")}"`;
    const r = run("/usr/bin/security", ["-i"], `add-generic-password -U -a ${quote(id)} -s ${quote(SERVICE)} -l ${quote(label)} -X ${hex}\n`);
    if (r.status !== 0) throw new Error(`the keychain refused the password (${(r.stderr || "").trim().split("\n")[0] || r.status})`);
  },
  get(id) {
    const r = run("/usr/bin/security", ["find-generic-password", "-a", id, "-s", SERVICE, "-w"]);
    if (r.status !== 0) return null;
    return decodeMacosSecret(r.stdout.replace(/\n$/, ""));
  },
  delete(id) {
    run("/usr/bin/security", ["delete-generic-password", "-a", id, "-s", SERVICE]);
  },
};

const secretTool = {
  name: "Secret Service (secret-tool)",
  available: () => process.platform === "linux" && onPath("secret-tool"),
  set(id, value, label) {
    const r = run("secret-tool", ["store", `--label=${label}`, "service", SERVICE, "account", id], value);
    if (r.status !== 0) throw new Error(`secret-tool refused the password (${(r.stderr || "").trim().split("\n")[0] || r.status})`);
  },
  get(id) {
    const r = run("secret-tool", ["lookup", "service", SERVICE, "account", id]);
    return r.status === 0 && r.stdout !== "" ? r.stdout.replace(/\n$/, "") : null;
  },
  delete(id) {
    run("secret-tool", ["clear", "service", SERVICE, "account", id]);
  },
};

// DPAPI: the file can be decrypted only by this Windows user on this machine. Calls .NET's
// ProtectedData directly (no PowerShell modules, so a PowerShell 7 PSModulePath cannot break it)
// with UTF-16LE bytes in base64 over stdin/stdout (immune to PowerShell 5.1's OEM console code page)
// and writes the same hex DPAPI blob format as ConvertFrom-SecureString.
const dpapiFile = (id) => win32.join(configDir(), "secrets", `${id}.dpapi`);
const PS = ["-NoProfile", "-NonInteractive", "-Command"];
export const DPAPI_SET_PS =
  "$ErrorActionPreference='Stop';" +
  "[void][System.Reflection.Assembly]::LoadWithPartialName('System.Security');" +
  "$p=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim());" +
  "$c=[System.Security.Cryptography.ProtectedData]::Protect($p,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser);" +
  "[Console]::Out.Write([Convert]::ToBase64String($c))";
export const DPAPI_GET_PS =
  "$ErrorActionPreference='Stop';" +
  "[void][System.Reflection.Assembly]::LoadWithPartialName('System.Security');" +
  "$c=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim());" +
  "$p=[System.Security.Cryptography.ProtectedData]::Unprotect($c,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser);" +
  "[Console]::Out.Write([Convert]::ToBase64String($p))";
// Windows PowerShell 5.1 by its full path, as src/surfaces/sapgui/host.ts (powershellExe): not whatever is first on PATH.
export function powershellExe(env = process.env) {
  const root = env.SystemRoot ?? env.windir;
  return root ? win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe") : "powershell.exe";
}
const dpapi = {
  name: "Windows (DPAPI)",
  available: () => process.platform === "win32",
  set(id, value) {
    const r = run(powershellExe(), [...PS, DPAPI_SET_PS], Buffer.from(value, "utf16le").toString("base64"));
    const out = (r.stdout || "").trim();
    if (r.status !== 0 || !out) throw new Error(`Windows could not protect the password (${(r.stderr || "").trim().split("\n")[0] || r.status})`);
    mkdirSync(win32.dirname(dpapiFile(id)), { recursive: true });
    writeFileSync(dpapiFile(id), Buffer.from(out, "base64").toString("hex"));
  },
  get(id) {
    if (!existsSync(dpapiFile(id))) return null;
    const blob = readFileSync(dpapiFile(id), "utf8").trim();
    if (!blob || blob.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(blob)) return null;
    const r = run(powershellExe(), [...PS, DPAPI_GET_PS], Buffer.from(blob, "hex").toString("base64"));
    const out = (r.stdout || "").trim();
    return r.status === 0 && out ? Buffer.from(out, "base64").toString("utf16le") : null;
  },
  delete(id) {
    rmSync(dpapiFile(id), { force: true });
  },
};

const keychain = () => [macos, secretTool, dpapi].find((k) => k.available()) ?? null;

// ---------------------------------------------------------------- messages

function handle(msg) {
  switch (msg && msg.cmd) {
    case "hello":
      return { ok: true, version: 1, keychain: keychain()?.name ?? null };
    case "pair":
      return { ok: true, code: pairingCode() };
    case "secret.set": {
      const k = keychain();
      if (!k) return { ok: false, error: "no keychain on this machine" };
      if (!validId(msg.id) || typeof msg.value !== "string" || !msg.value) return { ok: false, error: "bad request" };
      const label = `sap-ui-automation: ${String(msg.label || msg.id).slice(0, 80)}`;
      k.set(msg.id, msg.value, label);
      // Read it back: a keychain that stores but cannot give back would lose the password silently.
      if (k.get(msg.id) !== msg.value) {
        k.delete(msg.id);
        return { ok: false, error: `${k.name} did not give the password back` };
      }
      return { ok: true, keychain: k.name };
    }
    case "secret.get": {
      const k = keychain();
      if (!k || !validId(msg.id)) return { ok: false, error: k ? "bad request" : "no keychain on this machine" };
      const value = k.get(msg.id);
      return value === null ? { ok: false, error: "no password saved" } : { ok: true, value };
    }
    case "secret.delete": {
      const k = keychain();
      if (k && validId(msg.id)) k.delete(msg.id);
      return { ok: true };
    }
    default:
      return { ok: false, error: "unknown command" };
  }
}

// Native messaging framing: 32-bit length in native byte order (little-endian on every platform Chrome runs on), then UTF-8 JSON.
function reply(obj) {
  const body = Buffer.from(JSON.stringify(obj), "utf8");
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length, 0);
  process.stdout.write(Buffer.concat([head, body]));
}

// Chrome starts this file and talks to it on stdin; a test only imports it for the functions above.
function listen() {
  let buf = Buffer.alloc(0);
  process.stdin.on("data", (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 4) {
      const n = buf.readUInt32LE(0);
      if (n > MAX_MESSAGE) process.exit(1);
      if (buf.length < 4 + n) return;
      const text = buf.subarray(4, 4 + n).toString("utf8");
      buf = buf.subarray(4 + n);
      let out;
      try {
        out = handle(JSON.parse(text));
      } catch (e) {
        // The message only: a password is never part of an error here.
        out = { ok: false, error: String((e && e.message) || e).slice(0, 300) };
      }
      reply(out);
    }
  });
  process.stdin.on("end", () => process.exit(0));
}
if (/host\.mjs$/i.test(process.argv[1] || "")) listen();
