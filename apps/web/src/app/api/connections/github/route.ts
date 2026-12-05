import { getGitHubAssistantConnection } from "@/server/github-assistant-connection";
import { jsonBody, reply } from "@/server/json-request";

export const dynamic = "force-dynamic";

/** Connects GitHub for the Assistant with a pasted token (`{token}`): checks it again, keeps it, and restarts the Assistant. */
export async function POST(request: Request): Promise<Response> {
  const body = await jsonBody(request);
  if (body instanceof Response) return body;
  return reply(await getGitHubAssistantConnection().connect(body.token));
}

/** Disconnects GitHub for the Assistant: deletes its token and restarts the Assistant without it. */
export async function DELETE(): Promise<Response> {
  return reply(await getGitHubAssistantConnection().disconnect());
}
