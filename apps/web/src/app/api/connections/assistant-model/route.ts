import { getAssistantModelConnection } from "@/server/assistant-model-connection";
import { jsonBody, reply } from "@/server/json-request";

export const dynamic = "force-dynamic";

/**
 * Saves what is given of the Assistant's runtime, its Claude credential (a
 * Console API key, recommended, or a subscription token: one of them), its
 * Claude model and its Task budget, and its local model's address and name
 * and where it runs, its Docker container or a process on this Mac
 * (`{runtime?, apiKey?, token?, model?, taskBudgetUsd?, ollamaUrl?, ollamaModel?, isolation?}`),
 * and restarts the Assistant if anything changed. Only a listed model, a
 * budget from 0.05 to 20, an Ollama address on this machine's loopback and a
 * model that runs here (never one of Ollama's cloud models) are taken. The
 * credential comes in this request's body only and never goes back out
 * (README "Connections").
 */
export async function PUT(request: Request): Promise<Response> {
  const body = await jsonBody(request);
  if (body instanceof Response) return body;
  return reply(
    await getAssistantModelConnection().save({
      runtime: body.runtime,
      apiKey: body.apiKey,
      token: body.token,
      model: body.model,
      taskBudgetUsd: body.taskBudgetUsd,
      ollamaUrl: body.ollamaUrl,
      ollamaModel: body.ollamaModel,
      isolation: body.isolation,
    }),
  );
}

/** Forgets the Assistant's credential and runtime, and restarts it canned. */
export async function DELETE(): Promise<Response> {
  return reply(await getAssistantModelConnection().remove());
}
