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

/** Why the Assistant won't take an Attachment by this name, or undefined, so no Task starts that the zone would fail. Twin: the name check in the assistant protocol's `attachmentRefusal`. */
export function attachmentNameProblem(name: string): string | undefined {
  if (name.length <= ATTACHMENT_NAME_MAX_LENGTH) return undefined;
  return `${name.slice(0, 40)}… has too long a name: an attachment's name can be at most ${ATTACHMENT_NAME_MAX_LENGTH} characters.`;
}

/** The most Attachments one chat message may carry. Twin: CHAT_ATTACHMENTS_MAX_COUNT in the assistant package's protocol.ts. */
export const CHAT_ATTACHMENTS_MAX_COUNT = 10;

/** Why the Assistant won't take these Attachments on one message, or undefined: too many, or a name too long. */
export function chatAttachmentsProblem(files: readonly ChatAttachment[]): string | undefined {
  if (files.length > CHAT_ATTACHMENTS_MAX_COUNT) return `A message can carry at most ${CHAT_ATTACHMENTS_MAX_COUNT} files.`;
  return files.map(({ name }) => attachmentNameProblem(name)).find((problem) => problem !== undefined);
}

/** A name with each line break or control character made a space, so a name can't pose as lines of the prompt. Twin: `chatAttachmentName` in the assistant package's protocol.ts. */
export function chatAttachmentName(name: string): string {
  return name.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, " ");
}

/** The Attachments as sent, names made plain, or undefined when any isn't one: a name, a type and base64 contents. Twin: `parseChatAttachments` in the assistant package's protocol.ts. */
export function checkChatAttachments(value: unknown): ChatAttachment[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return undefined;
  const files: ChatAttachment[] = [];
  for (const entry of value as unknown[]) {
    const { name, mimeType, data } = (entry ?? {}) as Record<string, unknown>;
    if (typeof name !== "string" || chatAttachmentName(name).trim() === "" || typeof mimeType !== "string" || typeof data !== "string") return undefined;
    files.push({ name: chatAttachmentName(name), mimeType, data });
  }
  return files;
}
