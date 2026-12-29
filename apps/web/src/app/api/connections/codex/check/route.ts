import { getCodexConnection } from "@/server/codex-connection";
import { reply } from "@/server/json-request";

export const dynamic = "force-dynamic";

/** Checks the saved OpenAI API key with OpenAI, which costs nothing, and says whether OpenAI took it. */
export async function POST(): Promise<Response> {
  return reply(await getCodexConnection().check({}));
}
