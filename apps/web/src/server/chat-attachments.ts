import { attachmentProblem } from "@software-factory/assistant";
import { ATTACHMENT_NAME_MAX_LENGTH, chatAttachmentsRefusal, NOTE_ATTACHMENT_MAX_BYTES } from "@software-factory/assistant/protocol";

/** Why the web chat's message can't go to the Assistant because of its Attachments, or undefined. The browser and the zone check them too. */
export function chatAttachmentProblem(command: unknown): { error: string; status: number } | undefined {
  const { type, attachments } = (command ?? {}) as { type?: unknown; attachments?: unknown };
  if (type !== "StartAssistantTask" || !Array.isArray(attachments)) return undefined;
  const sizes: number[] = [];
  for (const attachment of attachments as unknown[]) {
    const { name, mimeType, data } = (attachment ?? {}) as Record<string, unknown>;
    // A malformed entry is the Foreman's to refuse.
    if (typeof name !== "string" || typeof mimeType !== "string" || typeof data !== "string") continue;
    const bytes = new Uint8Array(Buffer.from(data, "base64"));
    const problem = attachmentProblem({ name, mimeType, bytes });
    if (problem !== undefined) return { error: problem, status: refusalStatus(name, bytes.length) };
    sizes.push(bytes.length);
  }
  const together = chatAttachmentsRefusal(sizes);
  return together === undefined ? undefined : { error: together, status: 413 };
}

/** The status of a refused Attachment, from the checks `attachmentProblem` makes in order: its name, its size, then its type and contents. */
function refusalStatus(name: string, size: number): number {
  if (name.length > ATTACHMENT_NAME_MAX_LENGTH) return 422;
  return size > NOTE_ATTACHMENT_MAX_BYTES ? 413 : 415;
}
