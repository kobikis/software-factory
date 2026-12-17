import { attachmentProblem } from "@software-factory/assistant";

/**
 * Why the web chat's message can't go to the Assistant because of a file on
 * it (too large, an unsupported type, or contents that aren't that type), or
 * undefined. Checked here as well as in the browser and in the Assistant's zone.
 */
export function chatFileProblem(command: unknown): { error: string; status: number } | undefined {
  const { type, attachments } = (command ?? {}) as { type?: unknown; attachments?: unknown };
  if (type !== "StartAssistantTask" || !Array.isArray(attachments)) return undefined;
  for (const file of attachments as unknown[]) {
    const { name, mimeType, data } = (file ?? {}) as Record<string, unknown>;
    // A malformed entry is the Foreman's to refuse.
    if (typeof name !== "string" || typeof mimeType !== "string" || typeof data !== "string") continue;
    const bytes = new Uint8Array(Buffer.from(data, "base64"));
    const problem = attachmentProblem({ name, mimeType, bytes });
    if (problem !== undefined) return { error: problem, status: problem.includes("too large") ? 413 : 415 };
  }
  return undefined;
}
