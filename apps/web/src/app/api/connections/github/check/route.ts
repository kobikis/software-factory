import { getGitHubAssistantConnection } from "@/server/github-assistant-connection";
import { jsonBody, reply } from "@/server/json-request";

export const dynamic = "force-dynamic";

/** Checks a pasted GitHub token (`{token}`) with GitHub and says whose it is, which repos it reaches and what it can read. Keeps nothing. */
export async function POST(request: Request): Promise<Response> {
  const body = await jsonBody(request);
  if (body instanceof Response) return body;
  return reply(await getGitHubAssistantConnection().check(body.token));
}
