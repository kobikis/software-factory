import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { createBrainMcp, type BrainMcpTools } from "@software-factory/brain-mcp";

/**
 * The Brain MCP server a Benchmark's agents reach, one address for the whole
 * command. It answers from the Brain of the run at work and from no other:
 * between runs, and while the Baseline works, there is none.
 */
export interface BrainServer {
  /** As this machine reaches it; sandboxes go through the Benchmark's gateway. */
  readonly mcpUrl: string;
  /** What agents must present. Made afresh for each command. */
  readonly token: string;
  /** The Brain it answers from now, or undefined for none. */
  serve(brain: BrainMcpTools | undefined): void;
  close(): Promise<void>;
}

const PATH = "/api/mcp";
/** The most one request may hold: a search or a page's path is far smaller. */
const MAX_BODY = 1_000_000;

/** Starts the server on a free port of this machine's own address. It keeps the process alive until closed. */
export async function startBrainServer(): Promise<BrainServer> {
  const token = randomBytes(32).toString("hex");
  let handle: ((request: Request) => Promise<Response>) | undefined;
  const server = createServer((req, res) => {
    respond(req, handle, token)
      .catch(() => Response.json({ error: "The Brain couldn't answer." }, { status: 500 }))
      .then((response) => send(res, response))
      .catch(() => res.destroy());
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    mcpUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}${PATH}`,
    token,
    serve: (brain) => void (handle = brain === undefined ? undefined : createBrainMcp(brain)),
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

async function respond(req: IncomingMessage, handle: ((request: Request) => Promise<Response>) | undefined, token: string): Promise<Response> {
  if (req.url?.split("?")[0] !== PATH) return Response.json({ error: "Not found." }, { status: 404 });
  if (!hasToken(req.headers.authorization, token)) return Response.json({ error: "The Brain's MCP server needs its bearer token." }, { status: 401 });
  if (handle === undefined) return Response.json({ error: "No Order is at work, so there is no Brain." }, { status: 503 });
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) return Response.json({ error: "Too large." }, { status: 413 });
    chunks.push(chunk);
  }
  const method = req.method ?? "GET";
  return handle(new Request(`http://127.0.0.1${PATH}`, { method, ...(method !== "GET" && method !== "HEAD" && { body: Buffer.concat(chunks), headers: { "content-type": "application/json" } }) }));
}

async function send(res: ServerResponse, response: Response): Promise<void> {
  const body = Buffer.from(await response.arrayBuffer());
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(body);
}

function hasToken(authorization: string | undefined, token: string): boolean {
  const given = Buffer.from(/^Bearer (.+)$/.exec(authorization ?? "")?.[1] ?? "");
  const expected = Buffer.from(token);
  return given.length === expected.length && timingSafeEqual(given, expected);
}
