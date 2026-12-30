import { getCodexConnection } from "@/server/codex-connection";
import { jsonBody, reply } from "@/server/json-request";

export const dynamic = "force-dynamic";

/** Connects Codex with a pasted OpenAI API key (`{apiKey}`): checks it with OpenAI, then keeps it. */
export async function POST(request: Request): Promise<Response> {
  const body = await jsonBody(request);
  if (body instanceof Response) return body;
  return reply(await getCodexConnection().connect({ apiKey: body.apiKey }));
}

/** Disconnects Codex: deletes its API key, so the second vendor reviews nothing. */
export async function DELETE(): Promise<Response> {
  return reply(await getCodexConnection().disconnect());
}
