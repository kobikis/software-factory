import { jsonBody } from "@/server/json-request";
import { telegramAnswer, telegramConnectorOrResponse } from "@/server/telegram-requests";

export const dynamic = "force-dynamic";

/**
 * A new one-time pairing code for the Telegram card: the owner sends
 * `/pair <code>` to the bot within 10 minutes, once. JSON only, like every
 * Connections route, so another site's plain form can't ask for one. The
 * code goes only into this answer, never an event, a log line or a URL.
 */
export async function POST(request: Request): Promise<Response> {
  const body = await jsonBody(request);
  if (body instanceof Response) return body;
  const found = telegramConnectorOrResponse();
  if ("response" in found) return found.response;
  return telegramAnswer(await found.connector.startPairing());
}
