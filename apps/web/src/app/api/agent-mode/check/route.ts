import { getAgentModeChanges } from "@/server/agent-mode-connection";
import { jsonBody, reply } from "@/server/json-request";

export const dynamic = "force-dynamic";

/** Checks what real agents need (`{sandboxImage?}`): Docker running, the image built, a Claude credential. Changes nothing. */
export async function POST(request: Request): Promise<Response> {
  const body = await jsonBody(request);
  if (body instanceof Response) return body;
  return reply(await getAgentModeChanges().check({ sandboxImage: body.sandboxImage }));
}
