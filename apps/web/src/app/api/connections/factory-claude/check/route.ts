import { getFactoryClaudeConnection } from "@/server/factory-claude-connection";
import { jsonBody, reply } from "@/server/json-request";

export const dynamic = "force-dynamic";

/** Checks a pasted API key (`{apiKey}`), or the saved one when none is sent, with one tiny request to Claude, and says whether Claude took it. */
export async function POST(request: Request): Promise<Response> {
  const body = await jsonBody(request);
  if (body instanceof Response) return body;
  return reply(await getFactoryClaudeConnection().check({ apiKey: body.apiKey }));
}
