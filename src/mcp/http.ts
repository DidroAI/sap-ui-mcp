/**
 * The MCP server over Streamable HTTP, for clients that take a server by URL only (Joule Work Desktop and
 * others): `sap-ui-automation serve --http`. Same server, tools and guard as on stdio.
 *
 * It listens on 127.0.0.1 only, and every request must carry the bearer token (kept in the user's state
 * folder, or SAP_HTTP_TOKEN). The Host header must name this machine: a web page that rebinds its own
 * name to 127.0.0.1 is refused before the token is read.
 *
 * One MCP session at a time, as a stdio server has one client: a new initialize replaces the session
 * before it (a client that restarted). What the server keeps (sessions, Chrome, views, recorder) stays.
 */
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from "node:http";
import { dirname, join } from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { policyFromEnv } from "../guard/guard.js";
import { stateHome } from "../act/ledger.js";

type Env = Record<string, string | undefined>;

/** The port when neither --port nor SAP_HTTP_PORT names one. */
export const DEFAULT_HTTP_PORT = 39017;
export const HTTP_PATH = "/mcp";
/** A request body larger than this is refused: tool calls are small. */
const MAX_BODY = 4 * 1024 * 1024;

/** The port: --port, else SAP_HTTP_PORT, else the default. */
export function httpPort(env: Env, flag?: string): number {
  const raw = (flag ?? env.SAP_HTTP_PORT)?.trim();
  if (!raw) return DEFAULT_HTTP_PORT;
  const port = Number(raw);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error(`The HTTP port must be a number from 1 to 65535 (got "${raw}").`);
  return port;
}

/** Where the token is kept between runs, so the client's connector keeps working. */
export const tokenPath = (env: Env) => join(stateHome(env), "http-token");

/** SAP_HTTP_TOKEN, else the token file, made on first use (readable by the user only). */
export function httpToken(env: Env): string {
  const set = env.SAP_HTTP_TOKEN?.trim();
  if (set) {
    if (set.length < 16) throw new Error("SAP_HTTP_TOKEN must be at least 16 characters long. Unset it to use a generated token.");
    return set;
  }
  const file = tokenPath(env);
  try {
    const kept = readFileSync(file, "utf8").trim();
    if (kept) return kept;
  } catch {}
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const token = randomBytes(24).toString("base64url");
  writeFileSync(file, `${token}\n`, { mode: 0o600 });
  if (process.platform !== "win32") chmodSync(file, 0o600);
  return token;
}

/** Does the Host header name this machine on our port? (DNS rebinding: a page's own name pointed at 127.0.0.1.) */
export function localHost(host: string | undefined, port: number): boolean {
  if (!host) return false;
  return [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`].includes(host.toLowerCase());
}

/** Is the Authorization header "Bearer <token>"? Compared in constant time. */
export function bearerOk(header: string | undefined, token: string): boolean {
  const m = /^Bearer\s+(\S+)\s*$/i.exec(header ?? "");
  if (!m) return false;
  const a = Buffer.from(m[1]!);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

function refuse(res: ServerResponse, status: number, message: string, headers: Record<string, string> = {}): void {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message }, id: null }));
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error("too large"));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

/**
 * The request handler: checks the host and the token, then hands the request to the session's transport.
 * Exported for the tests, which listen on a port of their own.
 */
export function mcpHttpHandler(server: McpServer, token: string, port: number) {
  let current: StreamableHTTPServerTransport | undefined;
  // Initializes run one after the other: a session is replaced only when the one before is closed.
  let turn: Promise<unknown> = Promise.resolve();
  const replace = () =>
    (turn = turn.then(async () => {
      if (current) {
        current = undefined;
        await server.close().catch(() => {});
      }
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: () => randomUUID() });
      await server.connect(transport);
      current = transport;
      return transport;
    })) as Promise<StreamableHTTPServerTransport>;

  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      const path = (req.url ?? "").split("?")[0];
      if (!localHost(req.headers.host, port)) return refuse(res, 403, `Refused: the Host header must be 127.0.0.1:${port} or localhost:${port}. Connect to http://127.0.0.1:${port}${HTTP_PATH}.`);
      if (path !== HTTP_PATH) return refuse(res, 404, `Not found. The MCP endpoint is http://127.0.0.1:${port}${HTTP_PATH}.`);
      if (!bearerOk(req.headers.authorization, token))
        return refuse(res, 401, "Unauthorized: send the header 'Authorization: Bearer <token>'. The token is printed by 'sap-ui-automation serve --http'.", { "www-authenticate": 'Bearer realm="sap-ui-automation"' });
      let body: unknown;
      if (req.method === "POST") {
        try {
          body = JSON.parse(await readBody(req));
        } catch {
          return refuse(res, 400, "The request body must be JSON-RPC (JSON, at most 4 MB).");
        }
        const initialize = Array.isArray(body) ? body.some(isInitializeRequest) : isInitializeRequest(body);
        if (initialize) return void (await (await replace()).handleRequest(req, res, body));
      }
      await turn;
      if (!current) return refuse(res, 400, "No MCP session: send initialize first.");
      // A session id that is not the current one: the SDK answers 404, and the client starts a new session.
      await current.handleRequest(req, res, body);
    } catch (e) {
      if (!res.headersSent) refuse(res, 500, `Internal error: ${(e as Error).message}`);
    }
  };
}

/** Listens on 127.0.0.1:port. Rejects when the port is taken, with what to do instead. */
export function listen(handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>, port: number): Promise<HttpServer> {
  const http = createHttpServer((req, res) => void handler(req, res));
  return new Promise((resolve, reject) => {
    http.once("error", (e: NodeJS.ErrnoException) =>
      reject(e.code === "EADDRINUSE" ? new Error(`Port ${port} on 127.0.0.1 is in use (another 'serve --http' runs?). Stop it, or pass --port <another port>.`) : e),
    );
    http.listen(port, "127.0.0.1", () => resolve(http));
  });
}

/** Runs the server over HTTP until stopped (Ctrl+C). The lines on stderr say what to give the client. */
export async function serveHttp(env: Env = process.env, portFlag?: string): Promise<void> {
  const port = httpPort(env, portFlag);
  const token = httpToken(env);
  const { startServer } = await import("./stdio.js");
  const { server } = await startServer(env);
  const http = await listen(mcpHttpHandler(server, token, port), port);
  process.on("SIGINT", () => http.close());
  process.on("SIGTERM", () => http.close());
  const policy = policyFromEnv(env);
  const writes = policy.write === "off" ? "off (read-only)" : policy.writeSystems?.length ? `on only on ${policy.writeSystems.join(", ")}` : "on";
  process.stderr.write(
    [
      `sap-ui-automation: MCP server on http://127.0.0.1:${port}${HTTP_PATH}`,
      "  Add it to your MCP client as a remote server (Streamable HTTP), with bearer token authentication:",
      `    URL:   http://127.0.0.1:${port}${HTTP_PATH}`,
      `    Token: ${token}`,
      `  Joule Work Desktop: Extensions > Connectors > + New. Writes: ${writes}. Stop with Ctrl+C.`,
      "",
    ].join("\n"),
  );
}
