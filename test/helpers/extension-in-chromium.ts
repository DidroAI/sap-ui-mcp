/**
 * The real extension in a real Chromium of its own, against made-up SAP systems: what the *-chrome.test.ts files of
 * test/surfaces/browser/extension/ start from. Each ExtensionInChromium has its own relay and SAP sites on ports the system
 * gives, and in one temp folder its own browser profile, home folder (pairing code) and keychain: the files run at the
 * same time in different processes and share nothing.
 *
 * `wire` is the relay's traffic both ways as text, for the check that no password is ever in it.
 *
 *   const sap = new ExtensionInChromium();
 *   beforeAll(async () => { await sap.start(); await sap.ready("Fake ECC"); }, 60_000);
 *   afterAll(() => sap.close());
 *
 * Needs SAP_TEST_CHROME: a Chromium binary (Chrome for Testing or Chromium: branded Chrome no longer loads
 * --load-extension).
 *
 * `new ExtensionInChromium({ copies: 2 })`: two relays, as two copies of the server an agent app runs, on two
 * ports next to each other that this extension scans in place of 47823-47830 (`relays`; `relay` is the first).
 */
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer as createTcpServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type Browser, type BrowserContext, chromium, type Page } from "playwright-core";
import { EXTENSION_IDS, installNativeHost } from "../../src/surfaces/browser/extension/native.js";
import { readOrCreateCode } from "../../src/surfaces/browser/extension/pairing.js";
import { ExtensionRelay } from "../../src/surfaces/browser/extension/relay.js";

/** The extension pages' chrome.* API, as the tests call it from the panel page. */
declare const chrome: {
  storage: { local: { set(v: Record<string, unknown>): Promise<void> } };
  tabs: { query(q: Record<string, unknown>): Promise<{ id: number }[]> };
  runtime: { sendMessage(m: unknown): Promise<any> };
};

/** The one password the made-up SAP takes. */
export const PASSWORD = "Made-up pw 1!";
export const WEBGUI = "/sap/bc/gui/sap/its/webgui";
/** A system that no longer exists: its host name is not known. */
export const GONE = "old-ecc.example.com";

// ---------------------------------------------------------------- the made-up SAP

function logonPage(error = "", drawAfterMs = 50): string {
  // Like Web GUI: the real fields replace read-only stand-ins once the page's scripts ran (SAP's UI5 logon draws
  // its form later still: drawAfterMs).
  return `<!doctype html><html><head><title>Logon</title></head><body>
<form id="SL__FORM" name="loginForm" method="POST" action="${WEBGUI}">
<input id="sap-client" name="sap-client" value="800" readonly><input type="hidden" name="sap-language" value="">
<div class="lsMessageBar--typeWarning" role="note"><span id="m1-txt">No switch to HTTPS occurred, so it is not secure to send a password</span></div>
<span id="slot"><input name="dummy_sap_user" readonly><input name="dummy_sap_password" readonly></span>
${error ? `<div class="lsMessageBar--typeError" role="note"><span id="m2-txt">${error}</span></div>` : ""}
<div id="LOGON_BUTTON" role="button" style="display:inline-block;padding:4px" onclick="document.loginForm.submit()">Log On</div>
</form>
<script>addEventListener("load", () => setTimeout(() => { document.getElementById("slot").innerHTML = '<input id="sap-user" name="sap-user"><input id="sap-password" name="sap-password" type="password">'; }, ${drawAfterMs}));</script>
</body></html>`;
}

const MULTI = `<!doctype html><html><head><title>Logon</title></head><body>
<form method="POST" action="${WEBGUI}"><input type="hidden" name="stage" value="multi">
<p>User MULTI is already logged on in client 800</p>
<label><input type="radio" name="choice" value="end"> Continue with this logon and end any other logons in system</label><br>
<label><input type="radio" name="choice" value="keep"> Continue with this logon, without ending any other logons in system</label><br>
<button id="SESSION_QUERY_CONTINUE_BUTTON" type="submit">Continue</button>
</form></body></html>`;

// SAP asks for a new password: the old one was right.
const CHANGE = `<!doctype html><html><head><title>Change Password</title></head><body><form method="POST"><p>Your password has expired. Choose a new password.</p>
<input name="sap-user" value="CHANGE"><input type="password" name="sap-password"><input type="password" name="sap-system-login-passwordnew"><input type="password" name="sap-system-login-passwordrepeat"></form></body></html>`;

// An identity provider on another host: the browser signs in there, not on SAP's page.
const IDP = `<!doctype html><html><head><title>Sign in</title></head><body><form><input name="username"><input type="password" name="pw"><button>Sign in</button></form></body></html>`;

const APP = `<!doctype html><html><head><title>SAP Easy Access</title></head><body><input id="ToolbarOkCode"><div id="M0:46:::0:0">Menu</div>
<form id="again" method="POST" action="${WEBGUI}/echo"><input type="hidden" name="sap-user" value="JDOE"><input type="hidden" name="sap-password" id="again-pw"></form></body></html>`;

/** The made-up SAP: every logon form it gets goes into `posts`. */
function sapSite(posts: Record<string, string>[]): (req: IncomingMessage, res: ServerResponse) => void {
  return (req, res) => {
    const html = (body: string): void => {
      res.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" }).end(body);
    };
    const url = new URL(req.url ?? "/", "http://x");
    if (req.method === "GET" && url.pathname === WEBGUI && url.searchParams.has("idp")) {
      res.writeHead(302, { location: `http://localhost:${req.socket.localPort}/idp` }).end();
      return;
    }
    if (req.method === "GET" && url.pathname === "/idp") return html(IDP);
    if (req.method === "GET" && url.pathname === WEBGUI) return html(logonPage("", url.searchParams.has("late") ? 2500 : 50));
    if (req.method === "GET" && url.pathname === `${WEBGUI}/app`) return html(APP);
    if (req.method === "POST" && url.pathname === `${WEBGUI}/echo`) return html(APP);
    if (req.method === "POST" && url.pathname === WEBGUI) {
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", () => {
        const form = Object.fromEntries(new URLSearchParams(body));
        posts.push(form);
        if (process.env.DEBUG_POSTS) console.log("POST", JSON.stringify({ ...form, "sap-password": form["sap-password"] === PASSWORD ? "<right>" : `<wrong:${(form["sap-password"] ?? "").length}:${JSON.stringify((form["sap-password"] ?? "").replace(/[A-Za-z0-9]/g, "x"))}>` }));
        const go = (): void => {
          res.writeHead(303, { location: `${WEBGUI}/app` }).end();
        };
        if (form.stage === "multi") return form.choice === "keep" ? go() : html(logonPage("You ended the other logons"));
        if (form["sap-password"] !== PASSWORD) return html(logonPage("Name or password is incorrect (repeat logon)"));
        if (form["sap-user"] === "MULTI") return html(MULTI);
        if (form["sap-user"] === "LOCKED") return html(logonPage("User is locked. Please notify the person responsible"));
        if (form["sap-user"] === "CHANGE") return html(CHANGE);
        return go();
      });
      return;
    }
    res.writeHead(404).end();
  };
}

// ---------------------------------------------------------------- the browser, the relay and the panel

/**
 * The systems ready() can save, as pairing-and-logon-chrome.test.ts registers them in the side panel: a plain one, a user
 * SAP asks about other logons for, a wrong password, a locked user, an expired password, and a single sign-on system
 * that sends the browser to an identity provider. `site` is the system's place in `origins`.
 */
const SYSTEMS = {
  "Fake ECC": { site: 0, client: "800", language: "en", user: "jdoe", password: PASSWORD },
  Multi: { site: 1, user: "MULTI", password: PASSWORD },
  Bad: { site: 2, user: "BAD", password: "not it" },
  Locked: { site: 3, user: "LOCKED", password: PASSWORD },
  Change: { site: 4, user: "CHANGE", password: PASSWORD },
  Sso: { site: 5, query: "?idp=1", sso: true },
} satisfies Record<string, { site: number; query?: string; client?: string; language?: string; user?: string; password?: string; sso?: boolean }>;

/** A tab the server holds, as the relay has it. */
export interface ServerTab {
  tabId: number;
  targetId: string;
  url: string;
}

/** `n` free ports next to each other on 127.0.0.1: the range the extension scans, in a test. */
export async function freeRange(n: number): Promise<number> {
  for (let attempt = 0; attempt < 50; attempt++) {
    const base = 20000 + Math.floor(Math.random() * 40000);
    const held: ReturnType<typeof createTcpServer>[] = [];
    let ok = true;
    for (let i = 0; i < n && ok; i++) {
      const srv = createTcpServer();
      ok = await new Promise<boolean>((resolve) => {
        srv.once("error", () => resolve(false));
        srv.listen(base + i, "127.0.0.1", () => resolve(true));
      });
      if (ok) held.push(srv);
    }
    await Promise.all(held.map((srv) => new Promise((r) => srv.close(r))));
    if (ok) return base;
  }
  throw new Error(`no ${n} free ports next to each other`);
}

/** Made at the top of a describe, so that close() also ends what a start() that failed or ran out of time left. */
export class ExtensionInChromium {
  /** copies: how many relays (copies of the server) on ports the extension scans; 1: one relay on a port the extension is set to. */
  constructor(private readonly options: { copies?: number } = {}) {}
  /** Every relay, with copies > 1; relay is relays[0]. */
  readonly relays: ExtensionRelay[] = [];
  /** The machine's pairing code, for a relay started again. */
  code = "";
  /** The temp folder with everything of this browser; keychain/ in it has one file per saved password. */
  dir = "";
  /** Six made-up SAP systems, one port each: a tab of one is not a tab of the others. */
  readonly origins: string[] = [];
  /** Every logon form the made-up SAP systems got, in order. */
  readonly posts: Record<string, string>[] = [];
  /** Everything the relay received from the extension, and everything it sent to Playwright, as text. */
  readonly wire: string[] = [];
  relay!: ExtensionRelay;
  context!: BrowserContext;
  /** The extension's side panel, open in a tab. */
  panel!: Page;
  /** The server's Playwright, once ready() or connectServer() ran. */
  pw!: Browser;
  private readonly sites: ReturnType<typeof createServer>[] = [];

  /** The sites, the relay, the helper, Chromium with the extension, and the side panel: not paired yet, no system saved. */
  async start(): Promise<void> {
    const exe = process.env.SAP_TEST_CHROME;
    if (!exe) throw new Error("SAP_TEST_CHROME is not set");
    this.dir = mkdtempSync(join(tmpdir(), "sap-ext-chrome-"));
    const dir = this.dir;
    const home = join(dir, "home");
    const config = join(home, ".config");
    mkdirSync(config, { recursive: true });
    for (let i = 0; i < 6; i++) {
      const site = createServer(sapSite(this.posts)).listen(0, "127.0.0.1");
      await new Promise((r) => site.once("listening", r));
      this.sites.push(site);
      this.origins.push(`http://127.0.0.1:${(site.address() as { port: number }).port}`);
    }

    // The relay knows the machine's code; the extension gets it only through the helper.
    this.code = readOrCreateCode({ XDG_CONFIG_HOME: config }, "linux", home).code;
    const copies = this.options.copies ?? 1;
    const base = copies > 1 ? await freeRange(copies) : 0;
    for (let i = 0; i < copies; i++) this.relays.push(await this.startRelay(copies > 1 ? base + i : 0));
    this.relay = this.relays[0]!;

    // The extension, with the test site allowed up front (headless Chrome cannot answer the permission prompt).
    const ext = join(dir, "ext");
    cpSync(resolve(import.meta.dir, "../../extension"), ext, { recursive: true });
    const manifest = JSON.parse(readFileSync(join(ext, "manifest.json"), "utf8"));
    manifest.host_permissions = ["http://127.0.0.1/*", `http://${GONE}/*`];
    writeFileSync(join(ext, "manifest.json"), JSON.stringify(manifest));
    // How long another host's page may stay before the logon says "identity provider": 20 s in the product, 3 s
    // here. The proxy's 502 test only needs to reach that end; a sign-in form there ends it at once, as before.
    let background = readFileSync(join(ext, "background.js"), "utf8");
    const swap = (from: string, to: string): void => {
      if (background.split(from).length !== 2) throw new Error(`extension/background.js has no "${from}" any more: change this test's copy to match`);
      background = background.replace(from, to);
    };
    swap("const IDP_WAIT_MS = 20000;", "const IDP_WAIT_MS = 3000;");
    // Several copies: the extension scans their ports in place of 47823-47830, where a real server may run.
    if (copies > 1) {
      swap("const PORT_FIRST = 47823;", `const PORT_FIRST = ${base};`);
      swap("const PORT_LAST = 47830;", `const PORT_LAST = ${base + copies - 1};`);
    }
    writeFileSync(join(ext, "background.js"), background);

    // The helper, registered in the profile's own NativeMessagingHosts, with a stand-in keychain.
    const profile = join(dir, "profile");
    const bin = join(dir, "bin");
    mkdirSync(bin);
    writeFileSync(
      join(bin, "secret-tool"),
      // One file per account (the last argument), as the Secret Service keeps one item per attribute set.
      `#!/bin/sh\neval last=\\\${$#}\nmkdir -p ${JSON.stringify(join(dir, "keychain"))}\nf=${JSON.stringify(join(dir, "keychain"))}/"$last"\ncase "$1" in store) cat > "$f";; lookup) [ -f "$f" ] && cat "$f" || exit 1;; clear) rm -f "$f";; esac\n`,
    );
    chmodSync(join(bin, "secret-tool"), 0o755);
    installNativeHost({ platform: "linux", home, env: { XDG_CONFIG_HOME: config }, execPath: process.execPath, extraDirs: [join(profile, "NativeMessagingHosts")], exists: (p) => !/^\/(?:usr|opt|snap)\//.test(p) && existsSync(p) });

    this.context = await chromium.launchPersistentContext(profile, {
      executablePath: exe,
      headless: true,
      // GONE is a host DNS does not know, without asking any DNS server.
      args: ["--headless=new", `--load-extension=${ext}`, `--disable-extensions-except=${ext}`, `--host-resolver-rules=MAP ${GONE} ~NOTFOUND`],
      ignoreDefaultArgs: ["--disable-extensions"],
      env: { ...process.env, HOME: home, XDG_CONFIG_HOME: config, PATH: `${bin}:${process.env.PATH}` },
    });
    this.panel = await this.context.newPage();
    await this.panel.goto(`chrome-extension://${EXTENSION_IDS[0]}/panel.html`);
    if (copies === 1) await this.panel.evaluate((port) => chrome.storage.local.set({ port }), this.relay.port);
  }

  /** A relay with the machine's code on `port` (0: any), its traffic in `wire`: a copy of the server, started (again). */
  async startRelay(port: number): Promise<ExtensionRelay> {
    const relay = new ExtensionRelay({ code: this.code, port });
    await relay.start();
    const r = relay as unknown as { onExtensionMessage(m: unknown): void; toCdp(m: unknown): void };
    const onExt = r.onExtensionMessage.bind(relay);
    r.onExtensionMessage = (m) => {
      this.wire.push(JSON.stringify(m));
      onExt(m);
    };
    const toCdp = r.toCdp.bind(relay);
    r.toCdp = (m) => {
      this.wire.push(JSON.stringify(m));
      toCdp(m);
    };
    return relay;
  }

  /**
   * The state the tests of pairing-and-logon-chrome.test.ts reach step by step, for a file about something else: the
   * systems saved (their passwords in the keychain), the extension paired and connected, the panel showing them, and
   * the server's Playwright connected.
   */
  async ready(...names: (keyof typeof SYSTEMS)[]): Promise<void> {
    await this.prepare(...names);
    await this.connectServer();
  }

  /** ready() without the server's Playwright: the systems saved, the extension paired and connected to every relay. */
  async prepare(...names: (keyof typeof SYSTEMS)[]): Promise<void> {
    for (const name of names) {
      const { site, query = "", password = "", ...fields }: { site: number; query?: string; password?: string } = SYSTEMS[name];
      // What the panel's Save sends.
      const saved = await this.panel.evaluate((m) => chrome.runtime.sendMessage(m), { cmd: "saveSystem", system: { name, url: `${this.origins[site]}${WEBGUI}${query}`, ...fields }, password });
      if (!saved?.ok) throw new Error(`the extension did not save ${name}: ${JSON.stringify(saved)}`);
      if (password && saved.passwordIn !== "keychain") throw new Error(`the password of ${name} is not in the keychain: ${JSON.stringify(saved)}`);
    }
    // The extension pairs through its helper when it starts, with no click.
    for (const relay of this.relays) if (!(await relay.waitForExtension(20_000))) throw new Error(`the extension did not pair with the relay on port ${relay.port} within 20 s`);
    await this.panel.waitForFunction(async () => (await chrome.runtime.sendMessage({ cmd: "state" })).status === "connected", undefined, { timeout: 10_000 });
    // Opened again: a panel that opened before the first system was saved has that system's empty form open.
    await this.panel.reload();
    await this.panel.locator(".item").nth(names.length - 1).waitFor();
  }

  /** Connects the server's Playwright to the relay. */
  async connectServer(): Promise<Browser> {
    this.pw = await chromium.connectOverCDP(this.relay.cdpUrl, { noDefaults: true, isLocal: true, timeout: 20_000 });
    return this.pw;
  }

  async close(): Promise<void> {
    await this.pw?.close().catch(() => {});
    await this.context?.close().catch(() => {});
    for (const relay of new Set([...this.relays, this.relay].filter(Boolean))) await relay.close().catch(() => {});
    for (const site of this.sites) await new Promise((r) => site.close(r));
    if (this.dir) rmSync(this.dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  }

  /**
   * The panel's tab in front again. A logon puts its own tab or window in front; the panel behind them draws about a
   * frame a second, and each click on it waited seconds for Playwright's check that the element holds still.
   */
  async panelInFront(): Promise<void> {
    await this.panel.bringToFront();
  }

  /** The tabs the server holds, as the relay has them. */
  serverTabs(): ServerTab[] {
    const tabs = (this.relay as unknown as { tabs: Map<number, { tab: ServerTab; attached: boolean }> }).tabs;
    return [...tabs.values()].filter((s) => s.attached).map((s) => s.tab);
  }

  /** The server's pages, as its Playwright has them. */
  serverPages(): Page[] {
    return this.pw.contexts().flatMap((c) => c.pages());
  }

  /** Chrome's tab ids, with each tab's URL (only in pendingUrl while a new tab still loads). */
  chromeTabs(): Promise<{ id: number; url: string | undefined }[]> {
    return this.panel.evaluate(async () =>
      (await chrome.tabs.query({})).map((t) => {
        const u = t as { url?: string; pendingUrl?: string };
        return { id: t.id, url: u.url || u.pendingUrl };
      }),
    );
  }

  /** The server's page at `path` and its target id, found again if the server's attachment was renewed. */
  async pageOf(targetId: string | null, path: string): Promise<Page> {
    const end = Date.now() + 20_000;
    for (;;) {
      for (const p of this.serverPages()) {
        if (p.isClosed() || !p.url().includes(path)) continue;
        const id = await targetIdOf(p);
        if (id && (targetId === null || id === targetId)) return p;
      }
      if (Date.now() > end) throw new Error(`no server page ${targetId ?? ""} at ${path}: ${this.serverPages().map((x) => x.url())}`);
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  /**
   * The tabs at the site opened since `before`, and the server's tabs among them and `tab` (its pages at the logon
   * path too), once a new tab is there and none of them has been the server's for `settle` ms (an attach is a
   * round trip: one that comes late is seen), or after `ms`.
   */
  async heldBack(site: string, before: number[], tab: { tabId: number; targetId: string }, ms = 30_000, settle = 2_000): Promise<{ fresh: number; serverPages: string[] }> {
    const end = Date.now() + ms;
    let calm = 0;
    for (;;) {
      const fresh = (await this.chromeTabs()).filter((t) => !before.includes(t.id) && t.url?.startsWith(site)).map((t) => t.id);
      const serverPages = [
        ...this.serverTabs()
          .filter((t) => t.targetId === tab.targetId || t.tabId === tab.tabId || fresh.includes(t.tabId))
          .map((t) => t.url),
        ...this.serverPages()
          .filter((p) => !p.isClosed() && p.url().startsWith(site) && new URL(p.url()).pathname === WEBGUI)
          .map((p) => p.url()),
      ];
      // Held back, then the server's after all: that is the answer.
      if (calm && serverPages.length) return { fresh: fresh.length, serverPages };
      if (fresh.length && !serverPages.length) calm ||= Date.now();
      if ((calm && Date.now() - calm >= settle) || Date.now() > end) return { fresh: fresh.length, serverPages };
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  /** A shared tab of the site, followed by its target id. */
  async sharedTab(site: string): Promise<{ page: Page; tabId: number; targetId: string }> {
    const page = await this.pageOf(null, `${site}${WEBGUI}/app`);
    const targetId = (await targetIdOf(page))!;
    const tab = this.serverTabs().find((t) => t.targetId === targetId);
    if (!tab) throw new Error(`the server does not hold ${targetId}`);
    return { page, tabId: tab.tabId, targetId };
  }

  /** A shared tab of the site goes to `path`: the tabs the extension opened since, and the server's tabs among them and the old one. */
  async sharedTabTo(site: string, path: string): Promise<{ fresh: number; serverPages: string[] }> {
    const tab = await this.sharedTab(site);
    const before = (await this.chromeTabs()).map((t) => t.id);
    // The old tab goes (the goto may end with it); the logon page opens again in a new tab, held back from the server.
    await tab.page.goto(`${site}${path}`).catch(() => {});
    return this.heldBack(site, before, tab);
  }
}

const targetIds = new WeakMap<Page, string>();

/** A page's CDP target id, asked through the relay; undefined while the page cannot answer. */
async function targetIdOf(p: Page): Promise<string | undefined> {
  const known = targetIds.get(p);
  if (known) return known;
  try {
    const s = await p.context().newCDPSession(p);
    const { targetInfo } = (await s.send("Target.getTargetInfo")) as { targetInfo: { targetId: string } };
    await s.detach().catch(() => {});
    targetIds.set(p, targetInfo.targetId);
    return targetInfo.targetId;
  } catch {
    return undefined;
  }
}

/** A logon's refusal: its reason and message. */
export async function refusal(p: Promise<unknown>): Promise<{ reason: string | undefined; message: string }> {
  try {
    await p;
  } catch (e) {
    return { reason: (e as { reason?: string }).reason, message: (e as Error).message };
  }
  throw new Error("the logon did not fail");
}
