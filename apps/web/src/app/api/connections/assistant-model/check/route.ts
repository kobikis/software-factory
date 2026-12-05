import { getAssistantModelConnection } from "@/server/assistant-model-connection";
import { jsonBody, reply } from "@/server/json-request";

export const dynamic = "force-dynamic";

/**
 * Checks a Claude token with one minimal request to Claude: the pasted one
 * (`{token}`), or the one in use (`{}`). Only the owner's Check button sends
 * it; it costs a fraction of a cent.
 */
export async function POST(request: Request): Promise<Response> {
  const body = await jsonBody(request);
  if (body instanceof Response) return body;
  return reply(await getAssistantModelConnection().check({ token: body.token }));
}
