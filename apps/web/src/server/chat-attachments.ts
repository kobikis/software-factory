import { attachmentProblem } from "@software-factory/assistant";
import { attachmentCheck, chatAttachmentsRefusal } from "@software-factory/assistant/protocol";

/** The status for each check `attachmentCheck` can fail. */
const STATUS = { name: 422, size: 413, type: 415 } as const;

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
    const check = attachmentCheck(name, mimeType, bytes.length);
    if (check !== undefined) return { error: check.refusal, status: STATUS[check.failed] };
    // Only the contents are left to check.
    const problem = attachmentProblem({ name, mimeType, bytes });
    if (problem !== undefined) return { error: problem, status: 415 };
    sizes.push(bytes.length);
  }
  const together = chatAttachmentsRefusal(sizes);
  return together === undefined ? undefined : { error: together, status: 413 };
}
