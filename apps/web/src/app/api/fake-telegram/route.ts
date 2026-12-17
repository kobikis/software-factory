import { getConnectionSecrets } from "@/server/connection-secrets";
import { TELEGRAM_BOT_SECRET, TELEGRAM_OWNER_SECRET } from "@/server/connections";
import { getFakeTelegram } from "@/server/telegram";
import type { FakeTelegramFile } from "@software-factory/telegram/fakes";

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

const FILE_KINDS: readonly FakeTelegramFile["kind"][] = ["photo", "document", "audio", "video", "voice"];

/**
 * A file as the route takes it, `{kind, bytesBase64, caption?, name?,
 * mimeType?, size?}`, made a `FakeTelegramFile`, or why it can't be. `size`
 * is what Telegram reports and may exceed the bytes sent, so a file over
 * Telegram's 20 MB download limit is cheap to fake.
 */
function fileFrom(body: unknown): FakeTelegramFile | string {
  if (typeof body !== "object" || body === null) return "A file is an object.";
  const { kind, bytesBase64, caption, name, mimeType, size } = body as Record<string, unknown>;
  if (!FILE_KINDS.includes(kind as FakeTelegramFile["kind"])) return `A file's kind is one of ${FILE_KINDS.join(", ")}.`;
  if (typeof bytesBase64 !== "string") return "A file needs bytesBase64.";
  for (const [field, value] of Object.entries({ caption, name, mimeType })) {
    if (value !== undefined && typeof value !== "string") return `A file's ${field} is text.`;
  }
  if (size !== undefined && (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0)) return "A file's size is a whole number of bytes.";
  return {
    kind: kind as FakeTelegramFile["kind"],
    bytes: new Uint8Array(Buffer.from(bytesBase64, "base64")),
    ...(caption !== undefined && { caption: caption as string }),
    ...(name !== undefined && { name: name as string }),
    ...(mimeType !== undefined && { mimeType: mimeType as string }),
    ...(size !== undefined && { size: size as number }),
  };
}

function isSender(from: unknown): from is FakeSenderBody {
  return typeof from === "object" && from !== null && typeof (from as { id?: unknown }).id === "number";
}

function refused(error: string): Response {
  return Response.json({ ok: false, error }, { status: 400 });
}

/**
 * Delivers one update: `{message: {from, text, chat?}}` (a message, in the
 * sender's private chat unless `chat` names a group), `{press: {from,
 * messageId, data}}` (a button press), `{file: {from, kind, bytesBase64,
 * caption?, name?, mimeType?, size?}}` (a file, in the sender's private chat)
 * or `{album: {from, files: [...], caption?}}` (several files as one message,
 * the caption on the first).
 */
export async function POST(request: Request): Promise<Response> {
  const telegram = getFakeTelegram();
  if (!telegram) return new Response(null, { status: 404 });
  const body = (await request.json()) as {
    message?: { from: FakeSenderBody; text?: string; chat?: { id: number; type: string; title?: string } };
    press?: { from: FakeSenderBody; messageId: number; data: string };
    file?: { from: FakeSenderBody } & Record<string, unknown>;
    album?: { from: FakeSenderBody; files?: unknown; caption?: unknown };
  };
  if (body.message) return Response.json({ ok: true, updateId: telegram.message(body.message.from, body.message.text, body.message.chat) });
  if (body.press) return Response.json({ ok: true, pressId: telegram.press(body.press.from, body.press.messageId, body.press.data) });
  if (body.file) {
    if (!isSender(body.file.from)) return refused("A file needs from: {id, username?}.");
    const file = fileFrom(body.file);
    if (typeof file === "string") return refused(file);
    return Response.json({ ok: true, updateIds: [telegram.file(body.file.from, file)] });
  }
  if (body.album) {
    const { from, files, caption } = body.album;
    if (!isSender(from)) return refused("An album needs from: {id, username?}.");
    if (!Array.isArray(files) || files.length === 0) return refused("An album needs files.");
    if (caption !== undefined && typeof caption !== "string") return refused("An album's caption is text.");
    const parsed = files.map(fileFrom);
    const wrong = parsed.find((file) => typeof file === "string");
    if (wrong !== undefined) return refused(wrong);
    return Response.json({ ok: true, updateIds: telegram.album(from, parsed as FakeTelegramFile[], caption) });
  }
  return refused("Send a message, a press, a file or an album.");
}
