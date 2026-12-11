import { getAgentModeChanges } from "@/server/agent-mode-connection";
import { jsonBody, reply } from "@/server/json-request";

export const dynamic = "force-dynamic";

/**
 * Saves the agent mode (`{agentMode, override?}`), from the next start. Switching to real agents checks Docker,
 * the sandbox image and a Claude credential first, and is refused (409, with what's missing) unless they pass or
 * `override` is true. A mode the env file sets is refused (409). The sandbox image is no Setting (ADR-0018).
 */
export async function PUT(request: Request): Promise<Response> {
  const body = await jsonBody(request);
  if (body instanceof Response) return body;
  return reply(await getAgentModeChanges().save({ agentMode: body.agentMode, override: body.override }));
}
