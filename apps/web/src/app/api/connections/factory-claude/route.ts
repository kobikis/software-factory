import { getFactoryClaudeConnection } from "@/server/factory-claude-connection";
import { jsonBody, reply } from "@/server/json-request";

export const dynamic = "force-dynamic";

/** Connects Claude for the factory with a pasted API key (`{apiKey}`): checks it with Claude, then keeps it. New Runs and the Supervisor use it from then on. */
export async function POST(request: Request): Promise<Response> {
  const body = await jsonBody(request);
  if (body instanceof Response) return body;
  return reply(await getFactoryClaudeConnection().connect({ apiKey: body.apiKey }));
}

/** Disconnects Claude for the factory: deletes its API key. New real Runs are refused until there is one again. */
export async function DELETE(): Promise<Response> {
  return reply(await getFactoryClaudeConnection().disconnect());
}
