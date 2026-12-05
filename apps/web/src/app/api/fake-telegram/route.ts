import { getConnectionSecrets } from "@/server/connection-secrets";
import { TELEGRAM_BOT_SECRET, TELEGRAM_OWNER_SECRET } from "@/server/connections";
import { getFakeTelegram } from "@/server/telegram";

export const dynamic = "force-dynamic";

// Test-only: exists when the server runs with FACTORY_FAKE_TELEGRAM=1, so
// end-to-end tests can write to the bot and press its buttons as Telegram
// users would, and see what it sent. With connection secrets in memory it
// also says whether Telegram's values are stored, never a value.

const TELEGRAM_SECRETS = [TELEGRAM_BOT_SECRET, TELEGRAM_OWNER_SECRET];

/** What the bot sent and the presses it answered, whether it is long polling, and which of its values are stored. */
export async function GET(): Promise<Response> {
  const telegram = getFakeTelegram();
  if (!telegram) return new Response(null, { status: 404 });
  const secrets = getConnectionSecrets();
  const stored =
    process.env.FACTORY_CONNECTION_SECRETS === "memory"
      ? Object.fromEntries(await Promise.all(TELEGRAM_SECRETS.map(async (name) => [name, (await secrets.read(name)) !== undefined] as const)))
      : undefined;
  return Response.json({
    messages: telegram.messages(),
    callbackAnswers: telegram.callbackAnswers(),
    polling: telegram.polling(),
    pendingUpdates: telegram.pendingUpdates(),
    ...(stored !== undefined && { stored }),
  });
}

interface FakeSenderBody {
  readonly id: number;
  readonly username?: string;
}

/**
 * Delivers one update: `{message: {from, text, chat?}}` (a message, in the
 * sender's private chat unless `chat` names a group) or `{press: {from,
 * messageId, data}}` (a button press).
 */
export async function POST(request: Request): Promise<Response> {
  const telegram = getFakeTelegram();
  if (!telegram) return new Response(null, { status: 404 });
  const body = (await request.json()) as {
    message?: { from: FakeSenderBody; text?: string; chat?: { id: number; type: string; title?: string } };
    press?: { from: FakeSenderBody; messageId: number; data: string };
  };
  if (body.message) return Response.json({ ok: true, updateId: telegram.message(body.message.from, body.message.text, body.message.chat) });
  if (body.press) return Response.json({ ok: true, pressId: telegram.press(body.press.from, body.press.messageId, body.press.data) });
  return Response.json({ ok: false, error: "Send a message or a press." }, { status: 400 });
}
