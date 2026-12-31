/**
 * The DIAG router with what it keeps of each SAP GUI connection, for the
 * readers that follow it.
 *
 * The router (router.ts) relays SAP GUI's connections and gives each one's
 * bytes to the hub. The hub keeps them per connection (the history), gives
 * them to every subscriber as they pass, and to a subscriber that comes
 * later from the start of the connection: each subscriber runs its own
 * decoder, so it must read a connection from its first byte. A reader in
 * another process is a subscriber over a local socket (shared.ts); the
 * reader in this process is one directly.
 *
 * The history of a connection is bounded (HISTORY_LIMIT). Past it the oldest
 * bytes go: a subscriber that was following still gets every byte, but one
 * that comes later cannot read that connection (`replayable` false) until
 * SAP GUI logs on again.
 *
 * With `decode`, the hub reads every connection itself too, for its status:
 * what SAP system and user, how many sessions, and whether the reading went
 * well (lost bytes, what was not read, SNC). That reading never delays the
 * relay: it runs after the bytes went on. It reads at most MAX_DECODED
 * connections at once; one that gave no screen nor SNC note yet gives its
 * place to a new one, so connections held idle do not keep SAP GUI's unread.
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import type { Server, Socket } from "node:net";
import { userInfo } from "node:os";
import { join } from "node:path";
import { DiagDecoder } from "./decoder/decoder.js";
import { type RouterOptions, startRouter, type Tap } from "./router.js";

/** The most bytes kept per connection for a reader that comes later. */
export const HISTORY_LIMIT = 64 << 20;
/** The most router messages kept. */
export const KEPT_EVENTS = 5;
/**
 * The most connections the hub reads for its status at once. Each decoder holds up to about 100 MB (decoder.ts
 * MAX_HELD, the RFC pieces and a frame) whatever its traffic; any local process may open connections through the
 * router. Those past it are relayed and given to subscribers as usual, only not read by the hub. When all are taken,
 * the oldest read connection that gave no screen and no SNC note yet (nothing SAP GUI's, so far) gives its place
 * to the new one.
 */
export const MAX_DECODED = 16;

/** Said whenever a capture is on: the files hold the logon. */
export const CAPTURE_WARNING = "SAP_DIAG_CAPTURE is on: its files hold the raw SAP traffic, including the logon (user and password). Keep them private, delete them when done, and unset SAP_DIAG_CAPTURE.";

/** Windows ignores the file mode: gives the file to the current user alone with icacls. */
function restrictOnWindows(file: string): void {
  if (process.platform !== "win32") return;
  execFileSync("icacls", [file, "/inheritance:r", "/grant:r", `${userInfo().username}:F`], { stdio: "ignore", timeout: 10_000, windowsHide: true });
}

/**
 * SAP_DIAG_CAPTURE=<folder>: a copy of the raw traffic, to debug the
 * decoder. Opt-in; it holds SAP data and the logon, so the file is made
 * readable by its owner only: mode 0600, and on Windows an icacls grant to
 * the current user alone. If that fails the capture goes on and `warning`
 * says so. A capture that fails is stopped and said (`failed`), never the
 * decoding nor the logon.
 */
export class Capture {
  failed: string | undefined;
  warning: string | undefined;
  private file: string | undefined;

  constructor(folder: string | undefined, name: string, restrict: (file: string) => void = restrictOnWindows) {
    if (!folder) return;
    try {
      mkdirSync(folder, { recursive: true });
      this.file = join(folder, name);
      writeFileSync(this.file, Buffer.alloc(0), { mode: 0o600, flag: "wx" });
    } catch (e) {
      this.stop(e);
      return;
    }
    try {
      restrict(this.file);
    } catch (e) {
      this.warning = `the capture file ${this.file} could not be made private to this user (${(e as Error).message}): other users of this machine may read the logon in it`;
    }
  }

  get on(): boolean {
    return this.file !== undefined;
  }

  write(dir: 0 | 1, chunk: Buffer): void {
    if (!this.file) return;
    try {
      const head = Buffer.alloc(13);
      head[0] = dir;
      head.writeDoubleLE(Date.now() / 1000, 1);
      head.writeUInt32LE(chunk.length, 9);
      appendFileSync(this.file, Buffer.concat([head, chunk]), { mode: 0o600 });
    } catch (e) {
      this.stop(e);
    }
  }

  private stop(e: unknown): void {
    this.failed = `the capture (SAP_DIAG_CAPTURE) failed and was stopped; reading goes on: ${(e as Error).message}`;
    this.file = undefined;
  }
}

/** A connection as a subscriber first hears of it. */
export interface HubOpen {
  id: number;
  /** Where SAP GUI's connection goes on to (the last hop of its route); no router password. */
  target: { host: string; service: string };
  openedAt: number;
  /** Its history is whole: a subscriber can read it from its start. */
  replayable: boolean;
}

/** What follows the hub. Every call is in the order the bytes passed. */
export interface HubSubscriber {
  /** A connection: its bytes follow, from its start when it is replayable. */
  open(c: HubOpen): void;
  /** Bytes of a connection: 0 from SAP GUI to SAP, 1 back. */
  data(id: number, dir: 0 | 1, chunk: Buffer): void;
  close(id: number): void;
  /** Everything kept of the connections open when the subscription began has been given: these are open. */
  ready(open: number[]): void;
  /** A connection followed before can no longer be followed from where the subscriber was (its history went on without it). */
  lost(id: number): void;
  /** A router message (a route refused, a capture that failed...). */
  event(message: string): void;
  /** The hub stopped: every connection ended. */
  stopped(reason: string): void;
}

/** How well a connection was read. */
export interface DecodeHealth {
  lostBytes: number;
  losses: number;
  /** What was not read, with how often (the most frequent first, at most 5). */
  notes: [string, number][];
  /** How many different things were not read. */
  noteKinds: number;
  /** Messages encrypted with SNC were met: not readable. */
  snc: boolean;
}

export interface ConnectionStatus {
  id: number;
  target: string;
  openedAt: string;
  /** Bytes from SAP GUI and from SAP. */
  bytes: { gui: number; sap: number };
  /** Bytes kept for a reader that comes later, and whether that history is whole. */
  kept: number;
  replayable: boolean;
  /** The SAP sessions ("modes") of the logon, and what they show of the system. 0 when `unread`. */
  sessions: number;
  /** Not read by the hub (MAX_DECODED): its sessions, system and user are not known, not none. */
  unread?: true;
  system?: string;
  client?: string;
  user?: string;
  decoding?: DecodeHealth;
}

interface Kept {
  dir: 0 | 1;
  data: Buffer;
}

class HubConnection {
  open = true;
  readonly bytes: [number, number] = [0, 0];
  /** The history: chunks[head..] are kept, the first of them is chunk number `base` of the connection. */
  chunks: Kept[] = [];
  head = 0;
  base = 0;
  /** Number of the next chunk. */
  seq = 0;
  kept = 0;
  decoder: DiagDecoder | undefined;
  private queue: Kept[] = [];

  constructor(
    readonly id: number,
    readonly target: { host: string; service: string },
    readonly openedAt: number,
    decode: boolean,
  ) {
    this.decoder = decode ? new DiagDecoder() : undefined;
  }

  get replayable(): boolean {
    return this.base === 0;
  }

  push(dir: 0 | 1, data: Buffer, limit: number): void {
    this.bytes[dir] += data.length;
    this.chunks.push({ dir, data });
    this.seq++;
    this.kept += data.length;
    while (this.kept > limit && this.head < this.chunks.length) {
      this.kept -= (this.chunks[this.head] as Kept).data.length;
      this.chunks[this.head++] = { dir: 0, data: Buffer.alloc(0) };
      this.base++;
    }
    if (this.head > 1024 && this.head * 2 > this.chunks.length) {
      this.chunks = this.chunks.slice(this.head);
      this.head = 0;
    }
    if (this.decoder) this.queue.push({ dir, data });
  }

  /** The kept chunks from chunk number `from` on. */
  *since(from: number): Generator<Kept> {
    for (let i = this.head + Math.max(0, from - this.base); i < this.chunks.length; i++) yield this.chunks[i] as Kept;
  }

  /** Reads what is queued for the hub's own decoder. */
  drain(): void {
    const q = this.queue;
    this.queue = [];
    for (const k of q) {
      try {
        this.decoder?.push(k.dir, k.data);
      } catch {
        // the status reading never matters to the relay
      }
    }
  }

  /** Read no more for the status: what it holds goes. */
  unread(): void {
    this.decoder = undefined;
    this.queue = [];
  }

  /** Read and nothing SAP GUI's met yet: no screen, no SNC note. */
  get blank(): boolean {
    const d = this.decoder;
    if (!d) return false;
    this.drain();
    if (d.screens().size) return false;
    for (const k of d.notes.keys()) if (k.startsWith("encrypted message")) return false;
    return true;
  }

  forget(): void {
    this.chunks = [];
    this.head = 0;
    this.kept = 0;
    this.queue = [];
  }
}

/** The decoder's notes and losses, summed over decoders. */
export function healthOf(decoders: { lostBytes: number; losses: number; notes: Map<string, number> }[]): DecodeHealth {
  let lostBytes = 0;
  let losses = 0;
  const notes = new Map<string, number>();
  for (const d of decoders) {
    lostBytes += d.lostBytes;
    losses += d.losses;
    for (const [k, n] of d.notes) notes.set(k, (notes.get(k) ?? 0) + n);
  }
  const top = [...notes].sort((a, b) => b[1] - a[1]).slice(0, 5);
  return { lostBytes, losses, notes: top, noteKinds: notes.size, snc: [...notes.keys()].some((k) => k.startsWith("encrypted message")) };
}

/** Healths of several connections as one. */
export function mergeHealth(hs: DecodeHealth[]): DecodeHealth {
  const notes = new Map<string, number>();
  for (const h of hs) for (const [k, n] of h.notes) notes.set(k, (notes.get(k) ?? 0) + n);
  return {
    lostBytes: hs.reduce((a, h) => a + h.lostBytes, 0),
    losses: hs.reduce((a, h) => a + h.losses, 0),
    notes: [...notes].sort((a, b) => b[1] - a[1]).slice(0, 5),
    noteKinds: Math.max(notes.size, ...hs.map((h) => h.noteKinds)),
    snc: hs.some((h) => h.snc),
  };
}

export interface HubOptions {
  port: number;
  host?: string;
  /** SAP_DIAG_CAPTURE is read from it. */
  env: Record<string, string | undefined>;
  log?: (m: string) => void;
  /** Read every connection for the status (the shared router does; a reader in the same process has its own decoders). */
  decode?: boolean;
  historyLimit?: number;
  dial?: RouterOptions["dial"];
}

interface Follower {
  sub: HubSubscriber;
  /** The connections it follows. */
  following: Set<number>;
}

export class RouterHub {
  readonly instance = randomBytes(8).toString("hex");
  readonly startedAt = Date.now();
  /** The last router messages that said something went wrong. */
  readonly events: string[] = [];
  listenError: NodeJS.ErrnoException | undefined;
  /** Called when connections or subscribers come or go (the shared router's idle timer). */
  onChange?: () => void;
  private conns = new Map<number, HubConnection>();
  private followers = new Set<Follower>();
  private next = 0;
  private server: Server | undefined;
  private listening: Promise<Server> | undefined;
  private sockets = new Set<Socket>();
  private draining: ReturnType<typeof setImmediate> | undefined;
  private stopped = false;
  private readonly limit: number;
  /** Open connections the hub reads (MAX_DECODED). */
  private decoding = 0;

  constructor(private readonly o: HubOptions) {
    this.limit = o.historyLimit ?? HISTORY_LIMIT;
    if (o.env.SAP_DIAG_CAPTURE) this.log(CAPTURE_WARNING);
  }

  /** The port it listens on (the one asked for, or the one given for port 0). */
  get port(): number {
    const a = this.server?.address();
    return a && typeof a === "object" ? a.port : this.o.port;
  }

  get isListening(): boolean {
    return !!this.server?.listening;
  }

  /** The router's messages: what went wrong is kept for the status, everything goes to the log and the subscribers. */
  log(m: string): void {
    if (!m.startsWith("routed to ")) {
      this.events.push(m);
      if (this.events.length > KEPT_EVENTS) this.events.shift();
    }
    try {
      this.o.log?.(m);
    } catch {
      // a log that fails never stops the traffic
    }
    for (const f of this.followers) this.call(f, (s) => s.event(m));
  }

  /** Starts listening, or tries again after a failure. Rejects with the reason it cannot. */
  listen(): Promise<Server> {
    if (this.stopped) return Promise.reject(new Error("The DIAG router was stopped."));
    if (this.listening) return this.listening;
    const p = startRouter({
      port: this.o.port,
      ...(this.o.host ? { host: this.o.host } : {}),
      ...(this.o.dial ? { dial: this.o.dial } : {}),
      log: (m) => this.log(m),
      onConnection: (target) => this.connection(target),
    });
    this.listening = p.then(
      (server) => {
        this.server = server;
        this.listenError = undefined;
        server.on("connection", (s: Socket) => {
          this.sockets.add(s);
          s.once("close", () => this.sockets.delete(s));
        });
        return server;
      },
      (e: NodeJS.ErrnoException) => {
        this.listenError = e;
        this.listening = undefined;
        throw e;
      },
    );
    this.listening.catch(() => {});
    return this.listening;
  }

  private connection(target: { host: string; service: string }): Tap {
    const id = this.next++;
    let decode = !!this.o.decode && this.decoding < MAX_DECODED;
    if (this.o.decode && !decode) {
      // The oldest one read that gave nothing SAP GUI's yet makes room (conns are in the order they came).
      for (const old of this.conns.values()) {
        if (!old.blank) continue;
        old.unread();
        this.decoding--;
        this.log(`connection ${old.id} not read for the status any more: no screen from it yet, connection ${id} is read instead`);
        decode = true;
        break;
      }
      if (!decode) this.log(`connection ${id} not read for the status: ${MAX_DECODED} connections are read already`);
    }
    const c = new HubConnection(id, { host: target.host, service: target.service }, Date.now(), decode);
    // The place is taken once the connection is held, and given back by close (also when what follows throws).
    if (c.decoder) this.decoding++;
    this.conns.set(c.id, c);
    try {
      return this.tap(c);
    } catch (e) {
      if (c.decoder) this.decoding--;
      c.open = false;
      c.forget();
      this.conns.delete(c.id);
      for (const f of this.followers) if (f.following.delete(c.id)) this.call(f, (x) => x.close(c.id));
      throw e;
    }
  }

  private tap(c: HubConnection): Tap {
    const capture = new Capture(this.o.env.SAP_DIAG_CAPTURE, `diag-${Date.now()}-${c.id}.bin`);
    let said = false;
    if (capture.warning) this.log(capture.warning);
    const sayCapture = () => {
      if (capture.failed && !said) {
        said = true;
        this.log(capture.failed);
      }
    };
    sayCapture();
    const opened: HubOpen = { id: c.id, target: c.target, openedAt: c.openedAt, replayable: true };
    for (const f of this.followers) {
      f.following.add(c.id);
      this.call(f, (s) => s.open(opened));
    }
    this.onChange?.();
    return {
      data: (dir, chunk) => {
        if (capture.on) {
          capture.write(dir, chunk);
          sayCapture();
        }
        c.push(dir, chunk, this.limit);
        for (const f of this.followers) if (f.following.has(c.id)) this.call(f, (s) => s.data(c.id, dir, chunk));
        if (c.decoder) this.draining ??= setImmediate(() => this.drain());
      },
      close: () => {
        if (!c.open) return;
        c.open = false;
        if (c.decoder) this.decoding--;
        c.forget();
        this.conns.delete(c.id);
        for (const f of this.followers) {
          if (!f.following.delete(c.id)) continue;
          this.call(f, (s) => s.close(c.id));
        }
        this.onChange?.();
      },
    };
  }

  /** A subscriber that throws is dropped, never the traffic. */
  private call(f: Follower, fn: (s: HubSubscriber) => void): void {
    try {
      fn(f.sub);
    } catch {
      this.followers.delete(f);
    }
  }

  private drain(): void {
    this.draining = undefined;
    for (const c of this.conns.values()) c.drain();
  }

  /**
   * Follows the hub. Every open connection is given at once: whole when its
   * history is, else not at all. `have` resumes a subscription of this hub
   * (same `instance`): connection id to the number of chunks already read.
   * Returns the unsubscribe.
   */
  subscribe(sub: HubSubscriber, have?: Map<number, number>): () => void {
    const f: Follower = { sub, following: new Set() };
    this.followers.add(f);
    const open: number[] = [];
    for (const c of this.conns.values()) {
      const from = have?.get(c.id);
      if (from !== undefined) {
        if (from < c.base) {
          this.call(f, (s) => s.lost(c.id));
          continue;
        }
      } else {
        this.call(f, (s) => s.open({ id: c.id, target: c.target, openedAt: c.openedAt, replayable: c.replayable }));
        if (!c.replayable) continue;
      }
      f.following.add(c.id);
      open.push(c.id);
      for (const k of c.since(from ?? 0)) this.call(f, (s) => s.data(c.id, k.dir, k.data));
    }
    this.call(f, (s) => s.ready(open));
    this.onChange?.();
    return () => {
      if (this.followers.delete(f)) this.onChange?.();
    };
  }

  get subscribers(): number {
    return this.followers.size;
  }

  get openConnections(): number {
    return this.conns.size;
  }

  status(): ConnectionStatus[] {
    this.drain();
    return [...this.conns.values()].map((c) => {
      const screens = c.decoder ? [...c.decoder.screens().values()] : [];
      const session = screens.find((s) => s.session.system)?.session;
      const out: ConnectionStatus = {
        id: c.id,
        target: `${c.target.host}:${c.target.service}`,
        openedAt: new Date(c.openedAt).toISOString(),
        bytes: { gui: c.bytes[0], sap: c.bytes[1] },
        kept: c.kept,
        replayable: c.replayable,
        sessions: screens.length,
      };
      if (!c.decoder) out.unread = true;
      if (session?.system) out.system = session.system;
      if (session?.client) out.client = session.client;
      if (session?.user) out.user = session.user;
      if (c.decoder) out.decoding = healthOf([c.decoder]);
      return out;
    });
  }

  /**
   * Stops listening and tells the subscribers. With `end`, the routed
   * connections end too (SAP GUI's logons through it drop); without, they
   * go on until this process ends.
   */
  async close(o: { end?: boolean; reason?: string } = {}): Promise<void> {
    this.stopped = true;
    if (this.draining) clearImmediate(this.draining);
    const server = await this.listening?.catch(() => undefined);
    // Closed at once; the callback comes when the connections are gone, which only `end` waits for.
    const gone = new Promise<void>((r) => (server?.listening ? server.close(() => r()) : r()));
    if (o.end) {
      for (const s of this.sockets) s.destroy();
      await gone;
    }
    const reason = o.reason ?? "the DIAG router stopped";
    for (const f of [...this.followers]) this.call(f, (s) => s.stopped(reason));
    this.followers.clear();
  }

  /** The routed server, once it listens (the reader in this process: tests take its port). */
  get router(): Server | undefined {
    return this.server;
  }
}
