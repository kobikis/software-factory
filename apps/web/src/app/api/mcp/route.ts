import { createBrainMcp } from "@software-factory/brain-mcp";
import { getBrainStore, getForeman } from "@/server/foreman";

export const dynamic = "force-dynamic";

/**
 * The Brain's MCP server, which agents in their sandboxes call to search the
 * Brain and every Target Repo's glossary and ADRs. Read-only.
 */
const handle = (request: Request) =>
  createBrainMcp({
    search: (query, options) => getForeman().search(query, options),
    readPage: (path) => getBrainStore().read(path),
  })(request);

export const POST = handle;
export const GET = handle;
