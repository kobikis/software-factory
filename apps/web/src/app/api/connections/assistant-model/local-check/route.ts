import { getAssistantModelConnection } from "@/server/assistant-model-connection";
import { jsonBody, reply } from "@/server/json-request";

export const dynamic = "force-dynamic";

/**
 * Checks the Assistant's local model on Ollama (`{ollamaUrl?, ollamaModel?}`):
 * the models Ollama has on this machine, and with a model, one tiny prompt
 * to it. Only at an address on this machine's loopback (anything else is
 * refused with 400), and free. It saves and restarts nothing.
 */
export async function POST(request: Request): Promise<Response> {
  const body = await jsonBody(request);
  if (body instanceof Response) return body;
  return reply(await getAssistantModelConnection().checkLocal({ ollamaUrl: body.ollamaUrl, ollamaModel: body.ollamaModel }));
}
