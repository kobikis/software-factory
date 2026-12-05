import { telegramAnswer, telegramConnectorOrResponse, telegramToken } from "@/server/telegram-requests";

export const dynamic = "force-dynamic";

// The Connections page's Telegram card (README "Telegram"). The bot token
// comes here only: never into a command, an event, a URL or a log line.

/** Connects Telegram: checks the token with getMe, starts long polling, and stores it. */
export async function POST(request: Request): Promise<Response> {
  const found = telegramConnectorOrResponse();
  if ("response" in found) return found.response;
  const field = await telegramToken(request);
  if ("response" in field) return field.response;
  return telegramAnswer(await found.connector.connect(field.token));
}

/** Disconnects Telegram: stops long polling, deletes the token and forgets the owner. */
export async function DELETE(): Promise<Response> {
  const found = telegramConnectorOrResponse();
  if ("response" in found) return found.response;
  return telegramAnswer(await found.connector.disconnect());
}
