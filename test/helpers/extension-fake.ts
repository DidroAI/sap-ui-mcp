/**
 * A fake SAP UI MCP extension for the relay tests: a WebSocket client that does the extension's
 * handshake (pairing code, sealed frames), then answers the relay's requests; and a bridge that
 * stands it on a real Chromium tab as chrome.debugger would (one flat CDP session on the page,
 * child sessions passed through).
 */
import { FrameCipher, hmac, sessionKey } from "../../src/surfaces/browser/extension/pairing.js";
import type { ExtensionRelay, ExtensionTab } from "../../src/surfaces/browser/extension/relay.js";
import { WebSocket } from "../../src/surfaces/browser/extension/ws.js";
import { devToolsActivePort } from "./devtools-port.js";

export const CODE = "ABCDE-FGHJK-MNPQR-STVWX-YZ012-3";
export const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.7444.59 Safari/537.36";
export const EXT_ORIGIN = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";

export type Msg = Record<string, any>;

/** A WebSocket client that queues what it receives. */
export class Client {
  private queue: Msg[] = [];
  private wake: (() => void)[] = [];
  readonly closed: Promise<{ code: number; reason: string }>;
  /** Set once paired: frames are then sealed and opened, as the extension does after `welcome`. */
  private inbound: FrameCipher | undefined;
  private outbound: FrameCipher | undefined;
  /** Encrypted frames that came before the keys were set (the relay may send right after `welcome`). */
  private backlog: Buffer[] = [];
  /** Called with every message, after the queue has it. */
  readonly listeners: ((m: Msg) => void)[] = [];
  private constructor(readonly ws: WebSocket) {
    ws.on("message", (data, isBinary) => {
      if (isBinary && !this.inbound) this.backlog.push(data);
      else this.deliver(JSON.parse(isBinary && this.inbound ? this.inbound.open(data) : data.toString()));
    });
    this.closed = new Promise((resolve) => ws.once("close", (code, reason) => resolve({ code, reason: reason.toString() })));
  }
  static connect(url: string, origin?: string): Promise<Client> {
    const ws = new WebSocket(url, origin ? { origin } : {});
    return new Promise((resolve, reject) => {
      const client = new Client(ws);
      ws.once("open", () => resolve(client));
      ws.once("error", reject);
    });
  }
  private deliver(m: Msg): void {
    this.queue.push(m);
    for (const w of this.wake.splice(0)) w();
    for (const l of this.listeners) l(m);
  }
  paired(inbound: FrameCipher, outbound: FrameCipher): void {
    this.inbound = inbound;
    this.outbound = outbound;
    for (const frame of this.backlog.splice(0)) this.deliver(JSON.parse(inbound.open(frame)));
  }
  send(msg: Msg): void {
    if (this.outbound) this.ws.send(this.outbound.seal(JSON.stringify(msg)), { binary: true });
    else this.ws.send(JSON.stringify(msg));
  }
  /** Sends the messages in one TCP write, so the peer reads them in one chunk (as under load, when frames queue up). */
  sendTogether(msgs: Msg[]): void {
    const socket = (this.ws as unknown as { _socket: { cork(): void; uncork(): void } })._socket;
    socket.cork();
    for (const m of msgs) this.send(m);
    socket.uncork();
  }
  /** The first queued message that matches, removed from the queue. */
  async next(pred: (m: Msg) => boolean = () => true, ms = 3000): Promise<Msg> {
    const deadline = Date.now() + ms;
    for (;;) {
      const i = this.queue.findIndex(pred);
      if (i >= 0) return this.queue.splice(i, 1)[0] as Msg;
      const left = deadline - Date.now();
      if (left <= 0) throw new Error(`no matching message; queued: ${JSON.stringify(this.queue)}`);
      await new Promise<void>((r) => {
        const t = setTimeout(r, left);
        this.wake.push(() => {
          clearTimeout(t);
          r();
        });
      });
    }
  }
  /** Drops queued messages that match. */
  drop(pred: (m: Msg) => boolean): void {
    this.queue = this.queue.filter((m) => !pred(m));
  }
  close(): void {
    this.ws.close();
  }
}

export type CdpHandler = (req: Msg) => Msg | Promise<Msg>;

/** A fake extension: does the handshake, then answers the relay's requests. */
export class FakeExtension {
  readonly requests: Msg[] = [];
  tabs: ExtensionTab[];
  /** The SAP systems registered in it, as its "systems" answer lists them. */
  systems: { name: string; logon?: string }[] = [];
  onCdp: CdpHandler = () => ({});
  /** Answers a "cdp" request itself, with `reply` (the bridge to a real tab: in the handler that gets Chrome's answer). */
  bridgeCdp?: (req: Msg, reply: (m: Msg) => void) => void;
  onAttach?: (req: Msg) => Msg | Promise<Msg>;
  /** The relay's hello. */
  hello: Msg = {};
  private constructor(
    readonly client: Client,
    tabs: ExtensionTab[],
  ) {
    this.tabs = tabs;
    client.listeners.push((m) => void this.answer(m));
  }
  static async connect(relay: ExtensionRelay, tabs: ExtensionTab[] = [], code = CODE): Promise<FakeExtension> {
    const client = await Client.connect(`ws://127.0.0.1:${relay.port}/extension`, EXT_ORIGIN);
    const hello = await client.next((m) => m.type === "hello");
    const nE = Buffer.from("extension-nonce!").toString("base64");
    client.send({ type: "auth", nonce: nE, mac: hmac(code, "sap-gui-ext", hello.nonce, nE), extensionVersion: "0.1.0", userAgent: UA });
    const answer = await client.next((m) => m.type === "welcome" || m.type === "refused");
    if (answer.type !== "welcome") throw Object.assign(new Error(`refused: ${answer.reason}`), { answer, client });
    if (answer.mac !== hmac(code, "sap-gui-srv", hello.nonce, nE)) throw new Error("server mac is wrong");
    const ext = new FakeExtension(client, tabs);
    ext.hello = hello;
    client.paired(new FrameCipher(sessionKey(code, "sap-gui-key-s2e", hello.nonce, nE)), new FrameCipher(sessionKey(code, "sap-gui-key-e2s", hello.nonce, nE)));
    return ext;
  }
  private async answer(req: Msg): Promise<void> {
    if (typeof req.id !== "number") return;
    this.requests.push(req);
    if (req.type === "cdp" && this.bridgeCdp) return this.bridgeCdp(req, (m) => this.client.send({ id: req.id, ...m }));
    try {
      let result: Msg;
      if (req.type === "tabs") result = { tabs: this.tabs };
      else if (req.type === "systems") result = { systems: this.systems };
      else if (req.type === "attach") {
        if (this.onAttach) result = await this.onAttach(req);
        else {
          const tab = this.tabs.find((t) => t.tabId === req.tabId);
          if (!tab) throw new Error("tab not allowed");
          result = { tab };
        }
      } else if (req.type === "detach") result = {};
      else if (req.type === "cdp") result = { result: await this.onCdp(req) };
      else throw new Error(`unknown ${req.type}`);
      this.client.send({ id: req.id, result });
    } catch (e) {
      // As the extension answers (extension/worker/util.js errorOf): a reason (other_copy) and the copy that holds the tab, when it says.
      const { reason, copy } = e as { reason?: string; copy?: number };
      this.client.send({ id: req.id, error: { message: (e as Error).message, code: (e as { code?: number }).code ?? -32000, ...(reason ? { reason } : {}), ...(copy ? { copy } : {}) } });
    }
  }
  send(msg: Msg): void {
    this.client.send(msg);
  }
  of(type: string): Msg[] {
    return this.requests.filter((r) => r.type === type);
  }
}

/**
 * A tab of a real Chromium (started with --remote-debugging-port=0 on `dataDir`) at `url`, as the
 * extension's chrome.debugger has it: a raw flat CDP session on the page. `serve` makes the fake
 * extension answer the relay's CDP requests on it and pass its events (and its child sessions') on.
 */
export async function realTab(dataDir: string, url: string, title: string, cleanup: (() => unknown)[]): Promise<{ tab: ExtensionTab; serve: (ext: FakeExtension) => void }> {
  const { port, path } = await devToolsActivePort(dataDir);
  const raw = await Client.connect(`ws://127.0.0.1:${port}${path}`);
  cleanup.push(() => raw.close());
  let rawId = 0;
  const rawCall = async (method: string, params: Msg = {}, sessionId?: string): Promise<Msg> => {
    const id = ++rawId;
    raw.send({ id, method, params, ...(sessionId ? { sessionId } : {}) });
    return raw.next((m) => m.id === id, 10_000);
  };
  const { targetInfos } = (await rawCall("Target.getTargets")).result;
  const target = targetInfos.find((t: Msg) => t.type === "page" && t.url === url);
  const tabSession: string = (await rawCall("Target.attachToTarget", { targetId: target.targetId, flatten: true })).result.sessionId;
  const tab: ExtensionTab = { tabId: 1, targetId: target.targetId, url, title };
  const serve = (ext: FakeExtension) => {
    const children = new Set<string>();
    // As chrome.debugger does: an answer goes out in the handler that gets it, before the events Chrome sent after it.
    const bridged = new Map<number, (m: Msg) => void>();
    ext.bridgeCdp = (req, reply) => {
      const id = ++rawId;
      bridged.set(id, reply);
      raw.send({ id, method: req.method, params: req.params ?? {}, sessionId: req.sessionId ?? tabSession });
    };
    raw.ws.on("message", (data) => {
      const m = JSON.parse(data.toString());
      const reply = typeof m.id === "number" ? bridged.get(m.id) : undefined;
      if (reply) {
        bridged.delete(m.id);
        raw.drop((q) => q.id === m.id);
        reply(m.error ? { error: { message: m.error.message, code: m.error.code } } : { result: { result: m.result } });
        return;
      }
      if (m.id !== undefined || !m.method) return;
      if (m.sessionId !== tabSession && !children.has(m.sessionId)) return;
      if (m.method === "Target.attachedToTarget") children.add(m.params.sessionId);
      if (m.method === "Target.detachedFromTarget") children.delete(m.params.sessionId);
      ext.send({ type: "event", tabId: 1, method: m.method, params: m.params, ...(m.sessionId !== tabSession ? { sessionId: m.sessionId } : {}) });
    });
    // Keep the raw queue from growing: events are relayed by the listener above.
    const drain = setInterval(() => raw.drop((m) => m.id === undefined), 50);
    cleanup.push(() => clearInterval(drain));
  };
  return { tab, serve };
}
