import { createBrainMcp } from "@software-factory/brain-mcp";
import { brainMcpToken } from "@/server/brain-mcp-token";
import { getBrainStore, getForeman } from "@/server/foreman";
import { hasBearerToken } from "@/server/owner-auth";

export const dynamic = "force-dynamic";

/**
 * The Brain's MCP server, which agents in their sandboxes call to search the
 * Brain and every Target Repo's glossary and ADRs. Read-only, and open only to
 * the bearer token each Run is given, never to the owner's login.
 */
const handle = (request: Request) => {
  if (!hasBearerToken(request.headers.get("authorization"), brainMcpToken())) {
    return Response.json({ error: "The Brain's MCP server needs its bearer token." }, { status: 401 });
  }
  return createBrainMcp({
    search: (query, options) => getForeman().search(query, options),
    readPage: (path) => getBrainStore().read(path),
  })(request);
};

export const POST = handle;
export const GET = handle;
