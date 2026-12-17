/**
 * Files on the owner's chat message to the Assistant (GLOSSARY: Chat
 * attachment), as every Surface sends them: the web chat, Telegram and Slack.
 * The bytes go to the Assistant for that one Task; the factory keeps only
 * their names.
 */
export interface ChatFile {
  /** The file's original name. */
  readonly name: string;
  /** The type it says it is; the Assistant checks it against its contents. */
  readonly mimeType: string;
  /** Its bytes, as base64. */
  readonly data: string;
}

/** The reply to a message the Assistant can't take: no words, and only audio (a voice message or an audio clip). */
export const CANT_LISTEN_REPLY = "I can't listen to audio yet, so send it as text, or save it with `note`.";

/**
 * What to tell the owner instead of starting a Task, when their message has
 * no words and its only file is audio, or undefined when a Task may start.
 * Every Surface asks this before starting one.
 */
export function audioOnlyReply(text: string, files: readonly Pick<ChatFile, "mimeType">[]): string | undefined {
  if (text.trim() !== "" || files.length === 0) return undefined;
  return files.every(({ mimeType }) => mimeType.startsWith("audio/")) ? CANT_LISTEN_REPLY : undefined;
}

/** The files as sent, or undefined when any isn't a file: a name, a type and base64 contents. */
export function checkChatFiles(value: unknown): ChatFile[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return undefined;
  const files: ChatFile[] = [];
  for (const entry of value as unknown[]) {
    const { name, mimeType, data } = (entry ?? {}) as Record<string, unknown>;
    if (typeof name !== "string" || name.trim() === "" || typeof mimeType !== "string" || typeof data !== "string") return undefined;
    files.push({ name, mimeType, data });
  }
  return files;
}
