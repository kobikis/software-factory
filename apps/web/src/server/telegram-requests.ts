import { jsonBody, reply } from "./json-request";
import { getTelegramConnector } from "./telegram";
import { TELEGRAM_SET_IN_ENV, type TelegramConnector } from "./telegram-connector";

/** The longest token the page sends; Telegram's are far shorter. */
const MAX_LENGTH = 256;

/** The Telegram connector, or a Response saying the server is still starting. */
export function telegramConnectorOrResponse(): { connector: TelegramConnector } | { response: Response } {
  const connector = getTelegramConnector();
  if (connector !== undefined) return { connector };
  return { response: Response.json({ ok: false, error: "The factory is still starting. Try again in a moment." }, { status: 503 }) };
}

/** The bot token from a Connections page request (JSON only), or a Response saying what's wrong. It is never repeated back. */
export async function telegramToken(request: Request): Promise<{ token: string } | { response: Response }> {
  const body = await jsonBody(request);
  if (body instanceof Response) return { response: body };
  const token = body.token;
  if (typeof token !== "string" || token.length > MAX_LENGTH) {
    return { response: Response.json({ ok: false, error: "token must be some text." }, { status: 400 }) };
  }
  return { token };
}

/** An answer as a Response: 409 when the env file sets Telegram, 422 for any other refusal; never cached. */
export function telegramAnswer(answer: { ok: boolean; error?: string; status?: number }): Response {
  const response = reply({ ...answer, ...(!answer.ok && answer.error === TELEGRAM_SET_IN_ENV && { status: 409 }) }, 422);
  response.headers.set("cache-control", "no-store");
  return response;
}
