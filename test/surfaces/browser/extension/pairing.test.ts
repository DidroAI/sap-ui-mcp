/**
 * The pairing code (src/surfaces/browser/extension/pairing.ts): its form, its MAC, the file it is kept in.
 *
 * It is read in three places that cannot share code: the server, the extension (extension/code.js)
 * and its helper (native-host/host.mjs, copied alone next to the pairing file). They must agree on
 * every code, or pairing fails.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, posix, resolve } from "node:path";
import { extensionPairCommand } from "../../../../src/surfaces/browser/extension/index.js";
import * as server from "../../../../src/surfaces/browser/extension/pairing.js";
import { CODE_LENGTH, formatCode, generateCode, hmac, normalizeCode, pairingFile, readOrCreateCode, sameSecret } from "../../../../src/surfaces/browser/extension/pairing.js";
import { CODE } from "../../../helpers/extension-fake.js";

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanup.splice(0).reverse()) await c();
});

describe("pairing code", () => {
  test("26 Crockford characters, grouped by five", () => {
    const code = generateCode();
    expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(code.length).toBe(CODE_LENGTH);
    expect(generateCode()).not.toBe(code);
    expect(formatCode("ABCDEFGHJKMNPQRSTVWXYZ0123")).toBe("ABCDE-FGHJK-MNPQR-STVWX-YZ012-3");
  });
  test("normalized: uppercase, look-alikes mapped, the rest dropped", () => {
    expect(normalizeCode(" abcde-fghjk mnpqr_stvwx yz012 3\n")).toBe("ABCDEFGHJKMNPQRSTVWXYZ0123");
    expect(normalizeCode("iIlLoO")).toBe("111100");
  });
  test("HMAC-SHA256, keyed with the normalized code, over label|nS|nE", () => {
    const a = hmac(CODE, "sap-gui-ext", "bS", "bE");
    expect(Buffer.from(a, "base64").length).toBe(32);
    expect(hmac("abcde fghjk mnpqr stvwx yz012 3", "sap-gui-ext", "bS", "bE")).toBe(a);
    expect(hmac(CODE, "sap-gui-srv", "bS", "bE")).not.toBe(a);
    expect(hmac(CODE, "sap-gui-ext", "bE", "bS")).not.toBe(a);
    expect(sameSecret(a, a)).toBe(true);
    expect(sameSecret(a, hmac(CODE, "sap-gui-srv", "bS", "bE"))).toBe(false);
    expect(sameSecret(a, "short")).toBe(false);
  });
  test("file path per OS", () => {
    expect(pairingFile("linux", {}, "/home/u")).toBe("/home/u/.config/sap-ui-automation/extension-pairing");
    expect(pairingFile("linux", { XDG_CONFIG_HOME: "/x" }, "/home/u")).toBe("/x/sap-ui-automation/extension-pairing");
    expect(pairingFile("darwin", {}, "/Users/u")).toBe("/Users/u/Library/Application Support/sap-ui-automation/extension-pairing");
    expect(pairingFile("win32", { APPDATA: "C:\\Users\\u\\AppData\\Roaming" }, "C:\\Users\\u")).toBe("C:\\Users\\u\\AppData\\Roaming\\sap-ui-automation\\extension-pairing");
  });
  test("made once with mode 0600, then read back; SAP_EXTENSION_CODE wins", async () => {
    const home = await mkdtemp(join(tmpdir(), "sap-gui-pair-"));
    cleanup.push(() => rm(home, { recursive: true, force: true }));
    const env = { XDG_CONFIG_HOME: join(home, "cfg") };
    const first = readOrCreateCode(env, "linux", home);
    // "linux" paths are joined with "/", whatever this machine is.
    expect(first.file).toBe(posix.join(join(home, "cfg"), "sap-ui-automation", "extension-pairing"));
    expect(first.code.length).toBe(26);
    // Windows has no POSIX modes.
    if (process.platform !== "win32") expect((await stat(first.file as string)).mode & 0o777).toBe(0o600);
    expect((await readFile(first.file as string, "utf8")).trim()).toBe(formatCode(first.code));
    expect(readOrCreateCode(env, "linux", home)).toEqual(first);
    expect(readOrCreateCode({ ...env, SAP_EXTENSION_CODE: CODE.toLowerCase() }, "linux", home)).toEqual({ code: normalizeCode(CODE), file: undefined });
    // A short code could be brute-forced offline from the MACs a fake relay collects.
    expect(() => readOrCreateCode({ ...env, SAP_EXTENSION_CODE: "abcde-fghjk" }, "linux", home)).toThrow("26 letters and digits");
    const lines = extensionPairCommand({ SAP_EXTENSION_CODE: CODE });
    expect(lines.join("\n")).toContain("ABCDE-FGHJK-MNPQR-STVWX-YZ012-3");
  });
  test.skipIf(process.platform === "win32")("a pairing file open to others is set back to 0600 when it is read", async () => {
    const home = await mkdtemp(join(tmpdir(), "sap-gui-pair-"));
    cleanup.push(() => rm(home, { recursive: true, force: true }));
    const env = { XDG_CONFIG_HOME: join(home, "cfg") };
    const file = pairingFile("linux", env, home);
    await mkdir(dirname(file), { recursive: true });
    // Copied in, or made by hand: readable by everyone.
    await writeFile(file, `${CODE}\n`, { mode: 0o644 });
    await chmod(file, 0o644);
    expect(readOrCreateCode(env, "linux", home)).toEqual({ code: normalizeCode(CODE), file });
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    // A file whose content is no code is written anew, and also ends at 0600.
    await writeFile(file, "not a code\n");
    await chmod(file, 0o666);
    const made = readOrCreateCode(env, "linux", home);
    expect(made.code).not.toBe(normalizeCode(CODE));
    expect((await stat(file)).mode & 0o777).toBe(0o600);
  });
});

interface Pairing {
  normalizeCode(s: string): string;
  formatCode(s: string): string;
  CODE_LENGTH: number;
}
// A path in a variable: tsc does not look for the types of these plain .js files.
const load = (rel: string) => import(resolve(import.meta.dir, "../../..", rel)) /* rel: from test/ */ as Promise<Pairing>;

const VECTORS: [input: string, normalized: string, formatted: string][] = [
  ["", "", ""],
  ["abcde", "ABCDE", "ABCDE"],
  ["abcdef", "ABCDEF", "ABCDE-F"],
  // look-alikes: I and L are 1, O is 0
  ["iLoO", "1100", "1100"],
  ["ABCDE-FGHJK-MNPQR-STVWX-YZ012-3", "ABCDEFGHJKMNPQRSTVWXYZ0123", "ABCDE-FGHJK-MNPQR-STVWX-YZ012-3"],
  // spaces, dashes, line breaks and anything else outside [0-9A-Z] go
  [" abcde fghjk\nmnpqr_stvwx.yz012!3 \r\n", "ABCDEFGHJKMNPQRSTVWXYZ0123", "ABCDE-FGHJK-MNPQR-STVWX-YZ012-3"],
  // toUpperCase turns ß into SS: all three do it
  ["äbc-ß-é", "BCSS", "BCSS"],
  ["0123456789", "0123456789", "01234-56789"],
];

describe("pairing code: server, extension and helper agree", () => {
  test.each(["../extension/code.js", "../native-host/host.mjs"])("%s", async (rel) => {
    const other = await load(rel);
    expect(other.CODE_LENGTH).toBe(server.CODE_LENGTH);
    for (const [input, normalized, formatted] of VECTORS) {
      expect([server.normalizeCode(input), server.formatCode(input)]).toEqual([normalized, formatted]);
      expect([other.normalizeCode(input), other.formatCode(input)]).toEqual([normalized, formatted]);
    }
  });
});
