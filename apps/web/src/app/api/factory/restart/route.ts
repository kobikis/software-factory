import { getAgentModeChanges } from "@/server/agent-mode-connection";
import { jsonBody, reply } from "@/server/json-request";

export const dynamic = "force-dynamic";

/** Restarts the factory under the always-on service: the server exits and launchd starts it again. Refused (409) otherwise. */
export async function POST(request: Request): Promise<Response> {
  // JSON only, so another site's plain form can't restart the factory.
  const body = await jsonBody(request);
  if (body instanceof Response) return body;
  return reply(getAgentModeChanges().restart());
}
