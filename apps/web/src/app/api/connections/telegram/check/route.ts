import { telegramAnswer, telegramConnectorOrResponse, telegramToken } from "@/server/telegram-requests";

export const dynamic = "force-dynamic";

/** Checks a bot token with Telegram's getMe and says whose bot it is. Stores nothing. */
export async function POST(request: Request): Promise<Response> {
  const found = telegramConnectorOrResponse();
  if ("response" in found) return found.response;
  const field = await telegramToken(request);
  if ("response" in field) return field.response;
  return telegramAnswer(await found.connector.check(field.token));
}
