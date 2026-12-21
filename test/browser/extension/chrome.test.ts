/**
 * The real extension in a real Chromium, against a made-up SAP logon page:
 * it pairs through its helper (no code copied), a system is registered in its
 * side panel, and the server asks it to log on. The password must never cross the
 * relay: not in the extension's messages, not in the CDP traffic Playwright
 * gets, while Playwright is connected the whole time.
 *
 * Runs when SAP_TEST_CHROME names a Chromium binary (Chrome for Testing or
 * Chromium: branded Chrome no longer loads --load-extension).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type Browser, type BrowserContext, chromium, type Page } from "playwright-core";
import { EXTENSION_IDS, installNativeHost } from "../../../src/browser/extension/native.js";
import { readOrCreateCode } from "../../../src/browser/extension/pairing.js";
import { ExtensionRelay } from "../../../src/browser/extension/relay.js";

const exe = process.env.SAP_TEST_CHROME;
/** The extension pages' chrome.* API, as the tests call it from the panel page. */
declare const chrome: {
  storage: { local: { set(v: Record<string, unknown>): Promise<void>; get(k: null): Promise<Record<string, any>> } };
  tabs: { query(q: Record<string, unknown>): Promise<{ id: number }[]> };
  runtime: { sendMessage(m: unknown): Promise<any> };
};
const PASSWORD = "Made-up pw 1!";
const WEBGUI = "/sap/bc/gui/sap/its/webgui";
/** A system that no longer exists: its host name is not known. */
const GONE = "old-ecc.example.com";

// ---------------------------------------------------------------- a made-up SAP logon page

const posts: Record<string, string>[] = [];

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

function sap(req: IncomingMessage, res: ServerResponse): void {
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
}

// ---------------------------------------------------------------- setup

describe.skipIf(!exe)("the extension in Chromium", () => {
  let dir: string;
  const sites: ReturnType<typeof createServer>[] = [];
  /** Six systems, one port each: a tab of one is not a tab of the others. */
  const origins: string[] = [];
  let relay: ExtensionRelay;
  let context: BrowserContext;
  let panel: Page;
  let pw: Browser;
  /** Everything the relay received from the extension, and everything it sent to Playwright, as text. */
  const wire: string[] = [];
  /** The first Fake ECC tab the server logged on in. */
  let eccTarget = "";

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "sap-ext-chrome-"));
    const home = join(dir, "home");
    const config = join(home, ".config");
    mkdirSync(config, { recursive: true });
    for (let i = 0; i < 6; i++) {
      const site = createServer(sap).listen(0, "127.0.0.1");
      await new Promise((r) => site.once("listening", r));
      sites.push(site);
      origins.push(`http://127.0.0.1:${(site.address() as { port: number }).port}`);
    }

    // The relay knows the machine's code; the extension gets it only through the helper.
    relay = new ExtensionRelay({ code: readOrCreateCode({ XDG_CONFIG_HOME: config }, "linux", home).code, port: 0 });
    await relay.start();
    const r = relay as unknown as { onExtensionMessage(m: unknown): void; toCdp(m: unknown): void };
    const onExt = r.onExtensionMessage.bind(relay);
    r.onExtensionMessage = (m) => {
      wire.push(JSON.stringify(m));
      onExt(m);
    };
    const toCdp = r.toCdp.bind(relay);
    r.toCdp = (m) => {
      wire.push(JSON.stringify(m));
      toCdp(m);
    };

    // The extension, with the test site allowed up front (headless Chrome cannot answer the permission prompt).
    const ext = join(dir, "ext");
    cpSync(resolve(import.meta.dir, "../../../extension"), ext, { recursive: true });
    const manifest = JSON.parse(readFileSync(join(ext, "manifest.json"), "utf8"));
    manifest.host_permissions = ["http://127.0.0.1/*", `http://${GONE}/*`];
    writeFileSync(join(ext, "manifest.json"), JSON.stringify(manifest));
    // How long another host's page may stay before the logon says "identity provider": 20 s in the product, 3 s
    // here. The proxy's 502 test only needs to reach that end; a sign-in form there ends it at once, as before.
    const background = readFileSync(join(ext, "background.js"), "utf8");
    const idpWait = "const IDP_WAIT_MS = 20000;";
    if (background.split(idpWait).length !== 2) throw new Error(`extension/background.js has no "${idpWait}" any more: change this test's copy to match`);
    writeFileSync(join(ext, "background.js"), background.replace(idpWait, "const IDP_WAIT_MS = 3000;"));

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

    context = await chromium.launchPersistentContext(profile, {
      executablePath: exe ?? "",
      headless: true,
      // GONE is a host DNS does not know, without asking any DNS server.
      args: ["--headless=new", `--load-extension=${ext}`, `--disable-extensions-except=${ext}`, `--host-resolver-rules=MAP ${GONE} ~NOTFOUND`],
      ignoreDefaultArgs: ["--disable-extensions"],
      env: { ...process.env, HOME: home, XDG_CONFIG_HOME: config, PATH: `${bin}:${process.env.PATH}` },
    });
    panel = await context.newPage();
    await panel.goto(`chrome-extension://${EXTENSION_IDS[0]}/panel.html`);
    await panel.evaluate((port) => chrome.storage.local.set({ port }), relay.port);
  }, 60_000);

  afterAll(async () => {
    await pw?.close().catch(() => {});
    await context?.close().catch(() => {});
    await relay?.close().catch(() => {});
    for (const site of sites) await new Promise((r) => site.close(r));
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  });

  test("pairs through its helper: no code copied", async () => {
    const stop = { done: false };
    const clicker = (async () => {
      while (!stop.done) {
        const btn = panel.locator("#pair");
        if (await btn.isVisible().catch(() => false)) {
          await btn.click({ timeout: 1000 }).catch(() => {});
          return;
        }
        await new Promise((r) => setTimeout(r, 100));
      }
    })();
    try {
      expect(await relay.waitForExtension(20_000)).toBe(true);
    } finally {
      stop.done = true;
      await clicker;
    }
    await panel.waitForFunction(async () => (await chrome.runtime.sendMessage({ cmd: "state" })).status === "connected", undefined, { timeout: 10_000 });
    // No system yet: the panel asks for the first one.
    expect(await panel.textContent("#status-title")).toBe("Add your first SAP system");
  }, 40_000);

  test("a system is registered in the panel; its password goes to the keychain", async () => {
    // No system yet: the empty state's one button.
    expect(await panel.isVisible("#add")).toBe(false);
    // No system yet: the form is open by itself.
    await panel.waitForSelector("#f-name");
    await panel.fill("#f-name", "Fake ECC");
    await panel.fill("#f-url", `${origins[0]}${WEBGUI}`);
    await panel.fill("#f-client", "800");
    await panel.fill("#f-language", "en");
    await panel.fill("#f-user", "jdoe");
    await panel.fill("#f-password", PASSWORD);
    await panel.click("#save");
    await panel.waitForSelector("#edit-view", { state: "hidden" });
    await panel.waitForSelector(".item");
    expect(await panel.locator(".item .item-line").allTextContents()).toEqual(["Client 800; User JDOE"]);
    expect(await panel.getAttribute(".item .item-title", "title")).toBe(`${origins[0]}${WEBGUI}`);
    expect(await panel.textContent(".item .go")).toBe("Log on");
    const stored = await panel.evaluate(() => chrome.storage.local.get(null));
    expect(JSON.stringify(stored)).not.toContain(PASSWORD);
    expect(stored.systems[0]).toMatchObject({ name: "Fake ECC", client: "800", language: "EN", user: "JDOE", passwordIn: "keychain" });
    expect(readFileSync(join(dir, "keychain", stored.systems[0].id), "utf8")).toBe(PASSWORD);
    // More: a user SAP asks about other logons for, a wrong password, a locked user, an expired password,
    // and a single sign-on system that sends the browser to an identity provider.
    for (const [name, user, site, sso] of [
      ["Multi", "MULTI", origins[1]],
      ["Bad", "BAD", origins[2]],
      ["Locked", "LOCKED", origins[3]],
      ["Change", "CHANGE", origins[4]],
      ["Sso", "", `${origins[5]}`, true],
    ] as [string, string, string, boolean?][]) {
      await panel.click("#add");
      await panel.fill("#f-name", name);
      await panel.fill("#f-url", `${site}${WEBGUI}${sso ? "?idp=1" : ""}`);
      if (sso) await panel.check("#f-sso");
      else {
        await panel.fill("#f-user", user);
        await panel.fill("#f-password", user === "BAD" ? "not it" : PASSWORD);
      }
      await panel.click("#save");
      await panel.waitForSelector("#edit-view", { state: "hidden" });
    }
  }, 30_000);

  test("the server lists the systems, never a password", async () => {
    const systems = await relay.systems();
    expect(systems.map((x) => [x.name, x.kind, x.client, x.user, x.logon])).toEqual([
      ["Fake ECC", "webgui", "800", "JDOE", "password"],
      ["Multi", "webgui", "", "MULTI", "password"],
      ["Bad", "webgui", "", "BAD", "password"],
      ["Locked", "webgui", "", "LOCKED", "password"],
      ["Change", "webgui", "", "CHANGE", "password"],
      ["Sso", "webgui", "", "", "sso"],
    ]);
    expect(JSON.stringify(systems)).not.toContain(PASSWORD);
  });

  test("logon: the extension fills SAP's page; the server gets the tab after, and never the password", async () => {
    pw = await chromium.connectOverCDP(relay.cdpUrl, { noDefaults: true, isLocal: true, timeout: 20_000 });
    const r = await relay.logon("fake ecc");
    expect(r).toMatchObject({ system: "Fake ECC", state: "logged_on", user: "JDOE", client: "800" });
    expect(typeof r.targetId).toBe("string");
    eccTarget = r.targetId!;
    expect(posts.at(-1)).toMatchObject({ "sap-user": "JDOE", "sap-password": PASSWORD, "sap-client": "800", "sap-language": "EN" });
    // The tab comes back to the server once the logon page is gone.
    const page = await waitForPage(pw, `${WEBGUI}/app`);
    expect(await page.title()).toBe("SAP Easy Access");
    // A second logon finds the open tab.
    const again = await relay.logon("Fake ECC");
    expect(again.state).toBe("already");
    expect(again.targetId).toBe(r.targetId);
    // Parallel work: newSession opens another session in a window of its own, even with one open; two at once.
    const [one, two] = await Promise.all([relay.logon("Fake ECC", { newSession: true }), relay.logon("Fake ECC", { newSession: true })]);
    expect([one.state, two.state]).toEqual(["logged_on", "logged_on"]);
    expect(new Set([r.targetId, one.targetId, two.targetId]).size).toBe(3);
    // The server gets all three once SAP shows the system: the first tab and the two new windows.
    const apps = await waitForPages(pw, (p) => p.url().endsWith(`${WEBGUI}/app`), 3);
    expect(apps.length).toBe(3);
    // The spy saw the traffic (the page's title went by), and no password in it.
    expect(wire.join("\n")).toContain("SAP Easy Access");
    expect(wire.join("\n")).not.toContain(PASSWORD);
  }, 90_000);

  test("a shared page that sends a password field (a logon form resent): the body stays in the browser", async () => {
    const page = await pageOf(eccTarget, `${WEBGUI}/app`);
    // The agent's own page script fills the field here: what matters is what comes back over the relay.
    const [request] = await Promise.all([page.waitForRequest((r) => r.url().endsWith("/echo")), resend(page, "Second-secret 2!")]);
    expect(request.postData()).toBeNull();
    expect(wire.filter((w) => w.includes("Network.requestWillBeSent") && w.includes("/echo")).length).toBeGreaterThan(0);
    // The page script above went to the extension, not back from it: the event carries no body.
    expect(wire.filter((w) => w.includes("requestWillBeSent")).join("\n")).not.toContain("Second-secret");
    await backToApp(page);
  }, 60_000);

  test("a client that asks Chrome to leave bodies out still cannot fetch a password form's body", async () => {
    const page = await pageOf(eccTarget, `${WEBGUI}/app`);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Network.enable", { maxPostDataSize: 0 });
    const mark = wire.length - 1;
    await Promise.all([page.waitForRequest((r) => r.url().endsWith("/echo")), resend(page, "Third-secret 3!")]);
    // The event as the relay got it: no body, and the body cannot be fetched by its id.
    const ev = wire.map((w) => JSON.parse(w) as { method?: string; params?: { requestId?: string; request?: { url?: string; postData?: string } } }).find((m) => m.method === "Network.requestWillBeSent" && m.params?.request?.url?.endsWith("/echo") && wire.indexOf(JSON.stringify(m)) > mark);
    expect(ev?.params?.request?.postData).toBeUndefined();
    const postErr = await cdp.send("Network.getRequestPostData", { requestId: ev!.params!.requestId! }).then(
      () => "",
      (e: unknown) => (e instanceof Error ? e.message : String(e)),
    );
    expect(postErr).toMatch(/password/);
    expect(wire.join("\n")).not.toContain("Third-secret");
    await cdp.detach();
    await backToApp(page);
  }, 60_000);

  test("SAP asks about the user's other logons: the agent asks the user; only then are they kept, never ended", async () => {
    const asked = await refusal(relay.logon("Multi"));
    expect(asked.reason).toBe("multiple_logon");
    expect(asked.message).toContain('Ask the user what they want');
    expect(asked.message).toContain('otherLogons: "keep"');
    expect(posts.at(-1)).not.toMatchObject({ stage: "multi" });
    // The user said to keep them, before the agent asked (a scripted run): the answer comes at once, while the relay
    // may still be attaching the question's tab, which has no password field and is the server's again. The logon
    // waits for that attach and answers in the same tab: no second password, no second tab, no question left open.
    const before = posts.length;
    const answer = relay.logon("Multi", { otherLogons: "keep" });
    const ofMulti = async () => (await chromeTabs()).filter((t) => t.url?.startsWith(`${origins[1]}${WEBGUI}`));
    const question = await ofMulti();
    expect(question.length).toBe(1);
    const r = await answer;
    expect(r.state).toBe("logged_on");
    expect(r.tabId).toBe(question[0]!.id);
    expect(posts.slice(before)).toEqual([expect.objectContaining({ stage: "multi", choice: "keep" })]);
    expect((await ofMulti()).map((t) => t.url)).toEqual([`${origins[1]}${WEBGUI}/app`]);
    expect(wire.join("\n")).not.toContain(PASSWORD);
  }, 90_000);

  test("a wrong password: one attempt, SAP's answer, and never a second try until the user saves a new one", async () => {
    const before = posts.length;
    const r = await refusal(relay.logon("Bad"));
    expect(r.reason).toBe("wrong_password");
    expect(r.message).toContain("SAP refused the user name or password for BAD on Bad. SAP says: \"Name or password is incorrect (repeat logon)\".");
    expect(r.message).toContain("Do not ask for the password.");
    expect(posts.length).toBe(before + 1);
    // Asked again: nothing typed, nothing sent.
    expect((await refusal(relay.logon("Bad"))).reason).toBe("wrong_password");
    expect(posts.length).toBe(before + 1);
    expect((await relay.systems()).find((x) => x.name === "Bad")?.issue?.reason).toBe("wrong_password");
    // The tab stays at SAP's logon page, where the user may type a password: the server never gets it.
    await new Promise((r) => setTimeout(r, 500));
    expect(pw.contexts().flatMap((c) => c.pages()).filter((p) => p.url().startsWith(origins[2]!))).toEqual([]);
    expect(wire.join("\n")).not.toContain("not it");
  }, 90_000);

  test("the panel says what SAP answered, and offers the one way out: a new password", async () => {
    await panelInFront();
    const row = panel.locator(".item", { hasText: "Bad" });
    await row.locator(".item-note.error").waitFor();
    expect(await row.locator(".item-note").textContent()).toBe("SAP rejected the saved password.");
    // The row's button does not try that password again: it opens the form at the password.
    expect(await row.locator(".go").textContent()).toBe("Update password");
    await row.locator(".go").click();
    expect(await panel.evaluate(() => document.activeElement?.id)).toBe("f-password");
    await panel.fill("#f-password", PASSWORD);
    await panel.click("#save");
    await panel.waitForSelector("#edit-view", { state: "hidden" });
    expect((await relay.systems()).find((x) => x.name === "Bad")?.issue).toBeUndefined();
    expect((await relay.logon("Bad")).state).toBe("logged_on");
  }, 90_000);

  test("a locked user and an expired password: SAP's answer, for the agent to tell the user", async () => {
    const locked = await refusal(relay.logon("Locked"));
    expect(locked.reason).toBe("user_locked");
    expect(locked.message).toContain('SAP says: "User is locked. Please notify the person responsible"');
    const before = posts.length;
    expect((await refusal(relay.logon("Locked"))).reason).toBe("user_locked");
    expect(posts.length).toBe(before);
    const change = await refusal(relay.logon("Change"));
    expect(change.reason).toBe("password_change");
    expect(change.message).toContain("Ask the user to change it in the tab");
  }, 90_000);

  test("single sign-on through an identity provider: the user signs in there; the extension types nothing", async () => {
    const before = posts.length;
    const r = await relay.logon("Sso");
    expect(r).toMatchObject({ state: "needs_user", reason: "identity_provider" });
    expect(r.message).toContain("sends the browser to localhost");
    expect(posts.length).toBe(before);
  }, 90_000);

  test("sharing stopped from Chrome's bar: the agent is told to ask the user to share again", async () => {
    await panel.evaluate(() => chrome.storage.local.set({ paused: true }));
    const r = await refusal(relay.logon("Fake ECC"));
    expect(r.reason).toBe("paused");
    expect(r.message).toContain("Share again");
    await panel.evaluate(() => chrome.storage.local.set({ paused: false }));
  }, 30_000);

  test("a SAP page that is not registered yet is proposed, with its client and language", async () => {
    const page = await context.newPage();
    await page.goto(`http://localhost:${origins[2]!.split(":")[2]}${WEBGUI}?sap-client=300&sap-language=de#x`);
    // The newest tab (the extension may not read the URL of a site it is not allowed on: neither may this test).
    const state = await panel.evaluate(async () => {
      const ids = (await chrome.tabs.query({})).map((t) => t.id);
      return chrome.runtime.sendMessage({ cmd: "state", tabId: Math.max(...ids) });
    });
    expect(state.currentTab.suggestion).toMatchObject({ sapLike: true, kind: "webgui", client: "300", language: "DE", name: "Web GUI 300", url: `http://localhost:${origins[2]!.split(":")[2]}${WEBGUI}?sap-client=300&sap-language=de` });
    await page.close();
  });

  /**
   * The panel's tab in front again. A logon puts its own tab or window in front; the panel behind them draws about a
   * frame a second, and each click on it waited seconds for Playwright's check that the element holds still.
   */
  async function panelInFront(): Promise<void> {
    await panel.bringToFront();
  }

  /** The tabs the server holds, as the relay has them. */
  function serverTabs(): { tabId: number; targetId: string; url: string }[] {
    const tabs = (relay as unknown as { tabs: Map<number, { tab: { tabId: number; targetId: string; url: string }; attached: boolean }> }).tabs;
    return [...tabs.values()].filter((s) => s.attached).map((s) => s.tab);
  }

  /** Chrome's tab ids, with each tab's URL (only in pendingUrl while a new tab still loads). */
  function chromeTabs(): Promise<{ id: number; url: string | undefined }[]> {
    return panel.evaluate(async () =>
      (await chrome.tabs.query({})).map((t) => {
        const u = t as { url?: string; pendingUrl?: string };
        return { id: t.id, url: u.url || u.pendingUrl };
      }),
    );
  }

  /** The server's page at `path` and its target id, found again if the server's attachment was renewed. */
  async function pageOf(targetId: string | null, path: string): Promise<Page> {
    const end = Date.now() + 20_000;
    for (;;) {
      for (const p of pw.contexts().flatMap((c) => c.pages())) {
        if (p.isClosed() || !p.url().includes(path)) continue;
        const id = await targetIdOf(p);
        if (id && (targetId === null || id === targetId)) return p;
      }
      if (Date.now() > end) throw new Error(`no server page ${targetId ?? ""} at ${path}: ${pw.contexts().flatMap((c) => c.pages()).map((x) => x.url())}`);
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  /**
   * The tabs at the site opened since `before`, and the server's tabs among them and `tab` (its pages at the logon
   * path too), once a new tab is there and none of them has been the server's for `settle` ms (an attach is a
   * round trip: one that comes late is seen), or after `ms`.
   */
  async function heldBack(site: string, before: number[], tab: { tabId: number; targetId: string }, ms = 30_000, settle = 2_000): Promise<{ fresh: number; serverPages: string[] }> {
    const end = Date.now() + ms;
    let calm = 0;
    for (;;) {
      const fresh = (await chromeTabs()).filter((t) => !before.includes(t.id) && t.url?.startsWith(site)).map((t) => t.id);
      const serverPages = [
        ...serverTabs()
          .filter((t) => t.targetId === tab.targetId || t.tabId === tab.tabId || fresh.includes(t.tabId))
          .map((t) => t.url),
        ...pw
          .contexts()
          .flatMap((c) => c.pages())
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
  async function sharedTab(site: string): Promise<{ page: Page; tabId: number; targetId: string }> {
    const page = await pageOf(null, `${site}${WEBGUI}/app`);
    const targetId = (await targetIdOf(page))!;
    const tab = serverTabs().find((t) => t.targetId === targetId);
    if (!tab) throw new Error(`the server does not hold ${targetId}`);
    return { page, tabId: tab.tabId, targetId };
  }

  /** A shared tab of the site goes to `path`: the tabs the extension opened since, and the server's tabs among them and the old one. */
  async function sharedTabTo(site: string, path: string): Promise<{ fresh: number; serverPages: string[] }> {
    const tab = await sharedTab(site);
    const before = (await chromeTabs()).map((t) => t.id);
    // The old tab goes (the goto may end with it); the logon page opens again in a new tab, held back from the server.
    await tab.page.goto(`${site}${path}`).catch(() => {});
    return heldBack(site, before, tab);
  }

  test("a shared tab that comes to SAP's logon page (a timeout): the user logs on in a new tab the server never had", async () => {
    expect(await sharedTabTo(origins[1]!, WEBGUI)).toEqual({ fresh: 1, serverPages: [] });
  }, 90_000);

  test("a logon form drawn well after the page loaded (SAP's UI5 logon, a busy tab) is held back the same way", async () => {
    expect(await sharedTabTo(origins[0]!, `${WEBGUI}?late=1`)).toEqual({ fresh: 1, serverPages: [] });
  }, 90_000);

  test("a tab the server takes again after its page loaded is watched as well: a logon form drawn late is held back", async () => {
    const tab = await sharedTab(origins[0]!);
    const before = (await chromeTabs()).map((t) => t.id);
    // The form is drawn 2.5 s after the load event; before that the server's attachment ends and starts again.
    await tab.page.goto(`${origins[0]}${WEBGUI}?late=1`, { waitUntil: "load" });
    await panel.evaluate(() => chrome.storage.local.set({ paused: true }));
    const end = Date.now() + 10_000;
    while (serverTabs().some((t) => t.tabId === tab.tabId) && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
    expect(serverTabs().some((t) => t.tabId === tab.tabId)).toBe(false);
    // Paused past the moment the load's own watch starts (0.8 s after load): it finds the tab gone and ends.
    await new Promise((r) => setTimeout(r, 1000));
    await panel.evaluate(() => chrome.storage.local.set({ paused: false }));
    expect(await heldBack(origins[0]!, before, tab)).toEqual({ fresh: 1, serverPages: [] });
  }, 90_000);

  test("an unknown system: the extension names the registered ones", async () => {
    const r = await refusal(relay.logon("nope"));
    expect(r.reason).toBe("not_registered");
    expect(r.message).toContain('No system named "nope" is registered in the extension. Registered: Fake ECC, Multi, Bad, Locked, Change, Sso.');
    expect(r.message).toContain("Never ask the user for a password.");
  });

  test("a system that is not reachable (no such host, nothing listening): said within seconds, with the way to edit it", async () => {
    // A port nothing listens on any more: Chrome's "This site can't be reached" (connection refused).
    const closed = createServer().listen(0, "127.0.0.1");
    await new Promise((r) => closed.once("listening", r));
    const port = (closed.address() as { port: number }).port;
    await new Promise((r) => closed.close(r));
    const before = posts.length;
    for (const [name, url, host] of [
      ["Gone", `http://${GONE}${WEBGUI}`, GONE],
      ["Closed", `http://127.0.0.1:${port}${WEBGUI}`, `127.0.0.1:${port}`],
    ] as const) {
      await panelInFront();
      await panel.click("#add");
      await panel.fill("#f-name", name);
      await panel.fill("#f-url", url);
      await panel.fill("#f-user", "jdoe");
      await panel.fill("#f-password", PASSWORD);
      await panel.click("#save");
      await panel.waitForSelector("#edit-view", { state: "hidden" });
      // The agent asks: a precise reason, at once, not after the minute a logon may take. The reason says which way
      // the logon ended (no timeout, no wait for an identity provider); the bound is a third of that minute, as it
      // takes under 1 s and a loaded machine (a helper process started, Chrome busy) may take a few times that.
      const start = Date.now();
      const r = await refusal(relay.logon(name));
      expect(Date.now() - start).toBeLessThan(20_000);
      expect(r.reason).toBe("unreachable");
      expect(r.message).toContain(`${name} is not reachable at ${host}`);
      expect(r.message).toMatch(name === "Gone" ? /ERR_NAME_NOT_RESOLVED/ : /ERR_CONNECTION_REFUSED/);
      expect((await relay.systems()).find((x) => x.name === name)?.issue?.reason).toBe("unreachable");
      // The tab it opened showed only Chrome's error page: closed, not left for the user to find.
      expect((await chromeTabs()).filter((t) => t.url?.includes(host))).toEqual([]);
      // The user clicks Log on in the panel: the row says it as soon (the same bound, for the same reason), and offers Edit.
      await panelInFront();
      const row = panel.locator(".item", { hasText: name });
      const clicked = Date.now();
      await row.locator(".go").click();
      await row.locator(".item-note.error", { hasText: "not reachable" }).waitFor({ timeout: 20_000 });
      expect(Date.now() - clicked).toBeLessThan(20_000);
      await panelInFront();
      const said = `${name} is not reachable at ${host} (${name === "Gone" ? "ERR_NAME_NOT_RESOLVED" : "ERR_CONNECTION_REFUSED"}). Check the address, or edit or remove the system.`;
      expect(await row.locator(".item-note").textContent()).toContain(said);
      // A screen reader hears it: the tab that opened is gone at once.
      await panel.waitForFunction((t) => document.getElementById("announcer")?.textContent === t, said, { timeout: 5_000 });
      await row.locator(".item-note button", { hasText: "Edit" }).click();
      expect(await panel.evaluate(() => document.activeElement?.id)).toBe("f-url");
      await panel.click("#cancel");
      await panel.waitForSelector("#edit-view", { state: "hidden" });
    }
    // Nothing was typed anywhere: no page took a password.
    expect(posts.length).toBe(before);
    expect(wire.join("\n")).not.toContain(PASSWORD);
  }, 90_000);

  test("an address that answers with an error status and no page (a proxy's 502): not 'unreachable', the tab stays for the user", async () => {
    // Chrome shows its own error page (net::ERR_HTTP_RESPONSE_CODE_FAILURE), as for a certificate warning: the host answered.
    const proxy = createServer((_req, res) => res.writeHead(502).end()).listen(0, "127.0.0.1");
    await new Promise((r) => proxy.once("listening", r));
    const host = `127.0.0.1:${(proxy.address() as { port: number }).port}`;
    try {
      const before = posts.length;
      await panelInFront();
      await panel.click("#add");
      await panel.fill("#f-name", "Proxy");
      await panel.fill("#f-url", `http://${host}${WEBGUI}`);
      await panel.fill("#f-user", "jdoe");
      await panel.fill("#f-password", PASSWORD);
      await panel.click("#save");
      await panel.waitForSelector("#edit-view", { state: "hidden" });
      const r = await refusal(relay.logon("Proxy"));
      expect(r.reason).not.toBe("unreachable");
      expect(["identity_provider", "timeout"]).toContain(r.reason ?? "");
      // The tab was left open, in front, for the user to see what the address answered.
      expect((await chromeTabs()).filter((t) => t.url?.includes(host)).length).toBe(1);
      expect(posts.length).toBe(before);
    } finally {
      await new Promise((r) => proxy.close(r));
    }
  }, 90_000);
});

/** A logon's refusal: its reason and message. */
async function refusal(p: Promise<unknown>): Promise<{ reason: string | undefined; message: string }> {
  try {
    await p;
  } catch (e) {
    return { reason: (e as { reason?: string }).reason, message: (e as Error).message };
  }
  throw new Error("the logon did not fail");
}

async function waitForPages(b: Browser, match: (p: Page) => boolean, n: number, ms = 20_000): Promise<Page[]> {
  const end = Date.now() + ms;
  for (;;) {
    const pages = b.contexts().flatMap((c) => c.pages()).filter(match);
    if (pages.length >= n || Date.now() > end) return pages;
    await new Promise((r) => setTimeout(r, 50));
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

/** The page's script fills the form's password and sends it. The form's navigation may end the evaluate's context first. */
function resend(page: Page, secret: string): Promise<void> {
  return page
    .evaluate((s) => {
      (document.getElementById("again-pw") as HTMLInputElement).value = s;
      (document.getElementById("again") as HTMLFormElement).submit();
    }, secret)
    .catch((e: unknown) => {
      if (!/Execution context was destroyed/.test(String(e))) throw e;
    });
}

/** From the form's answer back to the app page, as the next test expects it (the extension has no history commands). */
async function backToApp(page: Page): Promise<void> {
  await page.waitForURL((u) => u.pathname.endsWith("/echo"));
  await page.goto(new URL(`${WEBGUI}/app`, page.url()).href, { waitUntil: "load" });
  expect(page.url()).toEndWith("/app");
}

async function waitForPage(b: Browser, path: string): Promise<Page> {
  const [p] = await waitForPages(b, (x) => x.url().includes(path), 1);
  if (!p) throw new Error(`no page at ${path}: ${b.contexts().flatMap((c) => c.pages()).map((x) => x.url())}`);
  return p;
}
