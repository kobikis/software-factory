import { getGitHubAssistantConnection } from "@/server/github-assistant-connection";
import { jsonBody, reply } from "@/server/json-request";

export const dynamic = "force-dynamic";

/** Adds GitHub for the Assistant's optional notifications token (`{token}`): checks it with GitHub, keeps it, and restarts the Assistant. */
export async function POST(request: Request): Promise<Response> {
  const body = await jsonBody(request);
  if (body instanceof Response) return body;
  return reply(await getGitHubAssistantConnection().connectNotifications(body.token));
}

/** Removes the notifications token alone, and restarts the Assistant without it. */
export async function DELETE(): Promise<Response> {
  return reply(await getGitHubAssistantConnection().disconnectNotifications());
}
