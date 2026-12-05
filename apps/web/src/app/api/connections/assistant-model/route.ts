import { getAssistantModelConnection } from "@/server/assistant-model-connection";
import { jsonBody, reply } from "@/server/json-request";

export const dynamic = "force-dynamic";

/**
 * Saves what is given of the Assistant's runtime, its Claude token, its
 * Claude model and its Task budget (`{runtime?, token?, model?,
 * taskBudgetUsd?}`), and restarts the Assistant if anything changed. Only a
 * listed model and a budget from 0.05 to 20 are taken. The token comes in
 * this request's body only and never goes back out (README "Connections").
 */
export async function PUT(request: Request): Promise<Response> {
  const body = await jsonBody(request);
  if (body instanceof Response) return body;
  return reply(
    await getAssistantModelConnection().save({ runtime: body.runtime, token: body.token, model: body.model, taskBudgetUsd: body.taskBudgetUsd }),
  );
}

/** Forgets the Assistant's token and runtime, and restarts it canned. */
export async function DELETE(): Promise<Response> {
  return reply(await getAssistantModelConnection().remove());
}
