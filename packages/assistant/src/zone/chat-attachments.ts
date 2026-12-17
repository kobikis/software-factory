import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chatAttachmentName, chatAttachmentsRefusal, NOTE_ATTACHMENT_TYPES, type AttachmentMimeType, type ChatAttachment } from "../protocol.ts";
import { attachmentProblem } from "./notes.ts";
import type { TaskAttachment } from "./runtime.ts";

/** A Task id that can name a folder: letters, digits, `-` and `_` (the factory sends UUIDs). */
const PLAIN_ID = /^[A-Za-z0-9_-]{1,200}$/;

/** A Task's chat attachments while it runs: checked, kept, handed to the runtime, then deleted. */
export interface HeldChatAttachments {
  /** As the runtime takes them: images with their bytes, audio and video by name only. */
  readonly attachments: readonly TaskAttachment[];
  /** Their names, which is all that is remembered of them. */
  readonly names: readonly string[];
  /** Deletes them. Called when the Task ends, however it ends. */
  discard(): Promise<void>;
}

/**
 * Takes a Task's chat attachments, names made plain. Each is checked as a
 * note's is (25 MB, an accepted type, leading bytes that match it), and all
 * together (how many, how large); one refused file refuses them all, with why. With `dir`, each Task's files are written to their own
 * folder in it until `discard`; without it they are held in memory only.
 */
export async function holdChatAttachments(dir: string | undefined, taskId: string, files: readonly ChatAttachment[]): Promise<HeldChatAttachments | { refused: string }> {
  const decoded = files.map(({ name, mimeType, data }) => ({ name: chatAttachmentName(name), mimeType, bytes: new Uint8Array(Buffer.from(data, "base64")) }));
  const problems = [chatAttachmentsRefusal(decoded.map(({ bytes }) => bytes.length)), ...decoded.map(attachmentProblem)].filter((problem) => problem !== undefined);
  if (problems.length > 0) return { refused: problems.join(" ") };
  // The id names the Task's folder, which `discard` deletes: only a plain id may, never `..` or a path.
  if (dir !== undefined && files.length > 0 && !PLAIN_ID.test(taskId)) throw new Error(`${JSON.stringify(taskId.slice(0, 80))} isn't a plain Task id.`);
  const folder = dir === undefined || files.length === 0 ? undefined : join(dir, taskId);
  const discard = async () => {
    if (folder !== undefined) await rm(folder, { recursive: true, force: true });
  };
  try {
    const attachments: TaskAttachment[] = [];
    for (const [index, { name, mimeType, bytes }] of decoded.entries()) {
      const type = mimeType as AttachmentMimeType;
      const kind = NOTE_ATTACHMENT_TYPES[type];
      let held = bytes;
      if (folder !== undefined) {
        // Numbered, not named by the owner's file name: a name never becomes a path.
        const path = join(folder, `${index}.bin`);
        await mkdir(folder, { recursive: true, mode: 0o700 });
        await writeFile(path, bytes, { mode: 0o600 });
        held = new Uint8Array(await readFile(path));
      }
      // No model hears audio or sees video: those reach it by name only.
      attachments.push({ name, mimeType: type, kind, caption: "", ...(kind === "image" && { bytes: held }) });
    }
    return { attachments, names: decoded.map(({ name }) => name), discard };
  } catch (error) {
    await discard();
    throw error;
  }
}
