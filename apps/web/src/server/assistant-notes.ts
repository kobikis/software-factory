import { attachmentProblem } from "@software-factory/assistant";
import { attachmentRefusal, isNoteRefusal, NOTE_ATTACHMENT_MAX_BYTES } from "@software-factory/assistant/protocol";
import type { AssistantNoteAnswer, AssistantNoteRequest } from "@software-factory/foreman";

/** The Foreman's `assistantNotes`: one note action, done in the Assistant's zone. */
export type AskNotes = <R extends AssistantNoteRequest>(request: R) => Promise<AssistantNoteAnswer<R>>;

/** Never cached anywhere: each answer is read from the Assistant and handed straight on. */
const NO_STORE = { "Cache-Control": "no-store" };

const failed = (error: string, status: number) => Response.json({ ok: false, error }, { status, headers: NO_STORE });

/**
 * A note route's answer, like the memory route's: `{ok: true, …}` with what
 * the zone answered, or `{ok: false, error}` (503) with its reason, such as
 * the Assistant not running or no such note.
 */
export async function noteReply(work: () => Promise<object>): Promise<Response> {
  try {
    return Response.json({ ok: true, ...(await work()) }, { headers: NO_STORE });
  } catch (error) {
    return failed(error instanceof Error ? error.message : String(error), 503);
  }
}

/**
 * Adds the `file` of a multipart upload to a note, with its `caption` if
 * given. The file is checked here first (at most 25 MB, an accepted type
 * whose contents match it) and refused in the zone's words; the factory
 * keeps no copy, only passing it on.
 */
export async function addAttachment(request: Request, ask: AskNotes, noteId: string): Promise<Response> {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return failed("Send the file as a multipart form.", 400);
  }
  const file = form.get("file");
  if (!(file instanceof File)) return failed("Send a file.", 400);
  const refusal = attachmentRefusal(file.name, file.type, file.size);
  if (refusal !== undefined) return failed(refusal, file.size > NOTE_ATTACHMENT_MAX_BYTES ? 413 : 415);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const problem = attachmentProblem({ name: file.name, mimeType: file.type, bytes });
  if (problem !== undefined) return failed(problem, 415);
  const caption = form.get("caption");
  return noteReply(async () => {
    const { note } = await ask({ type: "AddNoteAttachment", noteId, name: file.name, mimeType: file.type, data: Buffer.from(bytes).toString("base64") });
    const added = note.attachments.at(-1);
    if (typeof caption !== "string" || caption.trim() === "" || added === undefined) return { note };
    return ask({ type: "UpdateNote", noteId, captions: { [added.id]: caption.trim() } });
  });
}

/** The bytes a `Range: bytes=…` header asks for, as [start, end] inclusive; undefined for the whole file, null if it can't be met. */
function byteRange(header: string | null, size: number): readonly [number, number] | undefined | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header?.trim() ?? "");
  if (!match || (match[1] === "" && match[2] === "")) return undefined;
  const [start, end] = match[1] === "" ? [size - Number(match[2]), size - 1] : [Number(match[1]), match[2] === "" ? size - 1 : Math.min(Number(match[2]), size - 1)];
  return start < 0 || start > end || start >= size ? null : [start, end];
}

/**
 * An attachment's bytes, with its MIME type, read from the zone: whole, or
 * with 206 the range a `Range` header asks for, so audio and video can seek.
 * No such note or file is 404; an Assistant that isn't running, 503.
 */
export async function attachmentResponse(request: Request, ask: AskNotes, noteId: string, attachmentId: string): Promise<Response> {
  let read: AssistantNoteAnswer<{ type: "ReadNoteAttachment"; noteId: string; attachmentId: string }>;
  try {
    read = await ask({ type: "ReadNoteAttachment", noteId, attachmentId });
  } catch (error) {
    // 404 for the zone's "no such note or file"; 503, as the other note routes answer, when the Assistant can't be asked.
    return failed(error instanceof Error ? error.message : String(error), isNoteRefusal(error) ? 404 : 503);
  }
  const bytes = Buffer.from(read.data, "base64");
  const headers = { ...NO_STORE, "Content-Type": read.attachment.mimeType, "Accept-Ranges": "bytes", "Content-Disposition": "inline" };
  const range = byteRange(request.headers.get("range"), bytes.length);
  if (range === null) return new Response(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${bytes.length}` } });
  if (range === undefined) return new Response(bytes, { headers: { ...headers, "Content-Length": String(bytes.length) } });
  const [start, end] = range;
  return new Response(bytes.subarray(start, end + 1), { status: 206, headers: { ...headers, "Content-Range": `bytes ${start}-${end}/${bytes.length}`, "Content-Length": String(end - start + 1) } });
}
