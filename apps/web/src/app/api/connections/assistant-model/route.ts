import { getAssistantModelConnection } from "@/server/assistant-model-connection";
import { jsonBody, reply } from "@/server/json-request";

export const dynamic = "force-dynamic";

/**
 * Saves the Assistant's runtime and, if given, its Claude token
 * (`{runtime, token?}`), and restarts the Assistant with them. The token
 * comes in this request's body only and never goes back out (README
 * "Connections").
 */
export async function PUT(request: Request): Promise<Response> {
  const body = await jsonBody(request);
  if (body instanceof Response) return body;
  return reply(await getAssistantModelConnection().save({ runtime: body.runtime, token: body.token }));
}

/** Forgets the Assistant's token and runtime, and restarts it canned. */
export async function DELETE(): Promise<Response> {
  return reply(await getAssistantModelConnection().remove());
}
