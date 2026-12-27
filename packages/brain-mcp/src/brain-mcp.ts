import {
  DEFAULT_SEARCH_LIMIT,
  isBrainPagePath,
  isHiddenFromAgents,
  type SearchHit,
  type SearchOptions,
} from "@software-factory/foreman";

/**
 * The Brain as an MCP server agents can call: full-text search over the Brain
 * and every Target Repo's glossary and ADRs, and reading one Brain page. It
 * only reads. Agents never write the Brain (ADR-0003); they propose changes
 * in their replies and the Foreman commits them.
 *
 * It speaks MCP's Streamable HTTP transport in its simplest, stateless form:
 * each POST carries one JSON-RPC message and gets one JSON reply. There are no
 * sessions and no server-sent stream.
 */
export interface BrainMcpTools {
  readonly search: (query: string, options?: SearchOptions) => Promise<readonly SearchHit[]>;
  /** A Brain page, or undefined if there is none. Throws for a path outside the Brain. */
  readonly readPage: (path: string) => Promise<string | undefined>;
}

const SUPPORTED_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const SERVER_INFO = { name: "software-factory-brain", title: "Software Factory Brain", version: "1.0.0" };

const INSTRUCTIONS =
  "The Software Factory's Brain: cross-repo decisions, Dossiers of past Orders, Target Repo pages, the owner's preferences and lessons, " +
  "plus every Target Repo's GLOSSARY.md and docs/adr. Search it before deciding something the factory may already have decided. It is read-only.";

const TOOLS = [
  {
    name: "search_brain",
    title: "Search the Brain",
    description:
      "Full-text search over the factory's Brain (decisions, Dossiers, Target Repo pages, preferences, lessons) and every Target Repo's " +
      'GLOSSARY.md and docs/adr. Every word must occur in a page; put a phrase in double quotes to keep it together, e.g. "billing owner". ' +
      "Returns the best pages first, each with its matching lines.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Words to find, case-insensitive." },
        limit: { type: "integer", minimum: 1, maximum: 50, description: `How many pages to return (default ${DEFAULT_SEARCH_LIMIT}).` },
      },
      required: ["query"],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "read_brain_page",
    title: "Read a Brain page",
    description: "The full markdown of one Brain page, by the path search_brain gave, e.g. decisions/0001-no-inline-styles.md.",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string", description: "The page's Brain path, ending in .md." } },
      required: ["path"],
    },
    annotations: { readOnlyHint: true },
  },
] as const;

type JsonRpcId = string | number | null;

class RpcError extends Error {
  readonly code: number;

  // Written out, not a parameter property: the Benchmark's command runs this file on plain Node (type stripping).
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

/** Handles one HTTP request to the MCP endpoint. */
export function createBrainMcp(tools: BrainMcpTools): (request: Request) => Promise<Response> {
  async function call(name: unknown, args: Record<string, unknown>) {
    switch (name) {
      case "search_brain": {
        const query = typeof args.query === "string" ? args.query : "";
        if (query.trim() === "") return toolError("Give search_brain some words to find.");
        const limit = typeof args.limit === "number" ? args.limit : undefined;
        return toolText(renderHits(query, await tools.search(query, limit === undefined ? {} : { limit })));
      }
      case "read_brain_page": {
        const path = args.path;
        if (!isBrainPagePath(path)) return toolError(`${JSON.stringify(path)} is not a Brain page path.`);
        // Holdout Scenarios and the Benchmark's pages don't exist as far as agents can tell (ADR-0006).
        const page = isHiddenFromAgents(path as string) ? undefined : await tools.readPage(path as string);
        return page === undefined ? toolError(`There is no Brain page at ${path as string}.`) : toolText(page);
      }
      default:
        throw new RpcError(-32602, `There is no tool called ${JSON.stringify(name)}.`);
    }
  }

  async function dispatch(method: string, params: Record<string, unknown>): Promise<unknown> {
    switch (method) {
      case "initialize": {
        const requested = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
        return {
          protocolVersion: SUPPORTED_VERSIONS.includes(requested) ? requested : SUPPORTED_VERSIONS[0],
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
          instructions: INSTRUCTIONS,
        };
      }
      case "ping":
        return {};
      case "tools/list":
        return { tools: TOOLS };
      case "tools/call": {
        const args = typeof params.arguments === "object" && params.arguments !== null ? (params.arguments as Record<string, unknown>) : {};
        return call(params.name, args);
      }
      default:
        throw new RpcError(-32601, `Method not found: ${method}`);
    }
  }

  return async (request) => {
    if (request.method !== "POST") {
      return new Response("This MCP server takes JSON-RPC over POST only.", { status: 405, headers: { allow: "POST" } });
    }
    let message: unknown;
    try {
      message = await request.json();
    } catch {
      return Response.json(failure(null, -32700, "Parse error: the body must be JSON."), { status: 400 });
    }
    if (typeof message !== "object" || message === null || Array.isArray(message)) {
      return Response.json(failure(null, -32600, "Send one JSON-RPC message per request."), { status: 400 });
    }
    const { id, method, params } = message as { id?: JsonRpcId; method?: unknown; params?: unknown };
    // A notification (or a response from the client) needs no reply.
    if (id === undefined || typeof method !== "string") return new Response(null, { status: 202 });
    try {
      const result = await dispatch(method, typeof params === "object" && params !== null ? (params as Record<string, unknown>) : {});
      return Response.json({ jsonrpc: "2.0", id, result });
    } catch (error) {
      if (error instanceof RpcError) return Response.json(failure(id, error.code, error.message));
      console.error("The Brain MCP server failed", error);
      return Response.json(failure(id, -32603, error instanceof Error ? error.message : String(error)));
    }
  };
}

function failure(id: JsonRpcId, code: number, message: string) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

function toolText(text: string) {
  return { content: [{ type: "text", text }] };
}

function toolError(text: string) {
  return { content: [{ type: "text", text }], isError: true };
}

/** The hits as the agent reads them: one block per page, with its matching lines. */
function renderHits(query: string, hits: readonly SearchHit[]): string {
  if (hits.length === 0) return `Nothing in the Brain or the Target Repos' glossaries and ADRs matches "${query}".`;
  const blocks = hits.map((hit) => {
    const where = hit.source === "brain" ? `Brain ${hit.path}` : `${hit.repo} ${hit.path}`;
    return [
      `## ${where}: ${hit.title}`,
      ...(hit.url ? [hit.url] : []),
      ...hit.lines.map((line) => `${line.number}: ${line.text}`),
    ].join("\n");
  });
  const read = hits.some((hit) => hit.source === "brain") ? " Read a whole Brain page with read_brain_page." : "";
  return [`${hits.length} ${hits.length === 1 ? "page matches" : "pages match"} "${query}", best first.${read}`, ...blocks].join("\n\n");
}
