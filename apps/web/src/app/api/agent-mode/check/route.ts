import { getAgentModeChanges } from "@/server/agent-mode-connection";
import { jsonBody, reply } from "@/server/json-request";

export const dynamic = "force-dynamic";

/** Checks what real agents need: Docker running, the sandbox base image (or FACTORY_SANDBOX_IMAGE), a Claude credential. Changes nothing. */
export async function POST(request: Request): Promise<Response> {
  const body = await jsonBody(request);
  if (body instanceof Response) return body;
  return reply(await getAgentModeChanges().check());
}
