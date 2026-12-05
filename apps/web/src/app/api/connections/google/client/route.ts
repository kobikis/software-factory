import { getGoogleAssistantConnection } from "@/server/google-assistant-connection";
import { jsonBody, reply } from "../../assistant-model/body";

export const dynamic = "force-dynamic";

/**
 * Saves the owner's own Google client (`{clientId?, clientSecret?, testing}`).
 * The secret comes in this request's body only and never goes back out.
 */
export async function PUT(request: Request): Promise<Response> {
  const body = await jsonBody(request);
  if (body instanceof Response) return body;
  return reply(await getGoogleAssistantConnection().saveClient({ clientId: body.clientId, clientSecret: body.clientSecret, testing: body.testing }));
}

/** Forgets the client, when Google isn't connected. */
export async function DELETE(): Promise<Response> {
  return reply(await getGoogleAssistantConnection().forgetClient());
}
