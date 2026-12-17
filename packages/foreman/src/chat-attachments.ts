/**
 * An Attachment on the owner's chat message to the Assistant (GLOSSARY:
 * Attachment), as every Surface sends it: the web chat, Telegram and Slack.
 * The bytes go to the Assistant for that one Task; the factory keeps only
 * their names. Twin: ChatAttachment in the assistant package's protocol.ts.
 */
export interface ChatAttachment {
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
export function audioOnlyReply(text: string, files: readonly Pick<ChatAttachment, "mimeType">[]): string | undefined {
  if (text.trim() !== "" || files.length === 0) return undefined;
  return files.every(({ mimeType }) => mimeType.startsWith("audio/")) ? CANT_LISTEN_REPLY : undefined;
}

/** The longest name an Attachment may have. Twin: ATTACHMENT_NAME_MAX_LENGTH in the assistant package's protocol.ts. */
export const ATTACHMENT_NAME_MAX_LENGTH = 255;

/**
 * Why the Assistant won't take an Attachment by this name, in words the owner
 * reads, or undefined. Twin: the name check in the assistant package's
 * `attachmentRefusal`, which the zone, the web server and the browser use: the
 * Foreman refuses what the zone would, before a Task starts.
 */
export function attachmentNameProblem(name: string): string | undefined {
  if (name.length <= ATTACHMENT_NAME_MAX_LENGTH) return undefined;
  return `${name.slice(0, 40)}… has too long a name: an attachment's name can be at most ${ATTACHMENT_NAME_MAX_LENGTH} characters.`;
}

/** The Attachments as sent, or undefined when any isn't one: a name, a type and base64 contents. Twin: `parseChatAttachments` in the assistant package's protocol.ts. */
export function checkChatAttachments(value: unknown): ChatAttachment[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return undefined;
  const files: ChatAttachment[] = [];
  for (const entry of value as unknown[]) {
    const { name, mimeType, data } = (entry ?? {}) as Record<string, unknown>;
    if (typeof name !== "string" || name.trim() === "" || typeof mimeType !== "string" || typeof data !== "string") return undefined;
    files.push({ name, mimeType, data });
  }
  return files;
}
