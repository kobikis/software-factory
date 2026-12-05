import { getAssistantModelConnection } from "@/server/assistant-model-connection";
import { jsonBody, reply } from "@/server/json-request";

export const dynamic = "force-dynamic";

/**
 * Checks a Claude credential with one minimal request to Claude: the pasted
 * Console API key (`{apiKey}`) or subscription token (`{token}`), or the one
 * in use (`{}`). Only the owner's Check button sends it; it costs a fraction
 * of a cent.
 */
export async function POST(request: Request): Promise<Response> {
  const body = await jsonBody(request);
  if (body instanceof Response) return body;
  return reply(await getAssistantModelConnection().check({ apiKey: body.apiKey, token: body.token }));
}
