import { getAgentModeChanges } from "@/server/agent-mode-connection";
import { jsonBody, reply } from "@/server/json-request";

export const dynamic = "force-dynamic";

/**
 * Saves the agent mode and/or the sandbox image (`{agentMode?, sandboxImage?, override?}`), from the next
 * start. Switching to real agents checks Docker, the image and a Claude credential first, and is refused (409,
 * with what's missing) unless they pass or `override` is true. Values the env file sets are refused (409).
 */
export async function PUT(request: Request): Promise<Response> {
  const body = await jsonBody(request);
  if (body instanceof Response) return body;
  return reply(await getAgentModeChanges().save({ agentMode: body.agentMode, sandboxImage: body.sandboxImage, override: body.override }));
}
