import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { attachmentRefusal, LISTS_MAX, listProblem, listWords, NOTE_ATTACHMENT_TYPES, type AssistantNote, type AttachmentMimeType, type ListItem, type NoteAttachment } from "../protocol.ts";
import { jsonlStore } from "./jsonl-store.ts";
import { scoreWords, wordsOf } from "./memory.ts";
import type { RecalledNote } from "./runtime.ts";

/** A note's new title, body and captions (by attachment id); what is left out stays. */
export interface NoteChange {
  readonly title?: string;
  readonly body?: string;
  readonly captions?: { readonly [attachmentId: string]: string };
}

/** A file the owner adds to a note, as they gave it. */
export interface NewAttachment {
  readonly name: string;
  /** The type the file says it is; checked against its leading bytes. */
  readonly mimeType: string;
  readonly bytes: Uint8Array;
}

const ACCEPTED = Object.keys(NOTE_ATTACHMENT_TYPES) as AttachmentMimeType[];
const startsWith = (bytes: Uint8Array, at: number, expected: readonly number[] | string) => {
  const want = typeof expected === "string" ? [...expected].map((char) => char.charCodeAt(0)) : expected;
  return bytes.length >= at + want.length && want.every((byte, index) => bytes[at + index] === byte);
};
/** An ISO base media file (MP4, M4A, QuickTime): a box whose type is `ftyp` four bytes in. */
const isoMedia = (bytes: Uint8Array) => startsWith(bytes, 4, "ftyp");

/** Whether a file's leading bytes are those of its declared type, so no file is taken on its claimed type alone. */
const LEADING_BYTES: Record<AttachmentMimeType, (bytes: Uint8Array) => boolean> = {
  "image/png": (bytes) => startsWith(bytes, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  "image/jpeg": (bytes) => startsWith(bytes, 0, [0xff, 0xd8, 0xff]),
  "image/gif": (bytes) => startsWith(bytes, 0, "GIF87a") || startsWith(bytes, 0, "GIF89a"),
  "image/webp": (bytes) => startsWith(bytes, 0, "RIFF") && startsWith(bytes, 8, "WEBP"),
  // An ID3 tag, or straight into an MPEG audio frame's sync bits.
  "audio/mpeg": (bytes) => startsWith(bytes, 0, "ID3") || (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0),
  "audio/mp4": (bytes) => isoMedia(bytes),
  "audio/wav": (bytes) => startsWith(bytes, 0, "RIFF") && startsWith(bytes, 8, "WAVE"),
  "audio/ogg": (bytes) => startsWith(bytes, 0, "OggS"),
  "video/mp4": (bytes) => isoMedia(bytes),
  "video/webm": (bytes) => startsWith(bytes, 0, [0x1a, 0x45, 0xdf, 0xa3]),
  // Older QuickTime files start straight with a movie atom.
  "video/quicktime": (bytes) => isoMedia(bytes) || ["moov", "mdat", "wide"].some((atom) => startsWith(bytes, 4, atom)),
};
const isAccepted = (mimeType: string): mimeType is AttachmentMimeType => (ACCEPTED as string[]).includes(mimeType);

/** Why a note won't take this file, or undefined when it will: too large, a type it doesn't take, or contents that aren't that type. */
export function attachmentProblem({ name, mimeType, bytes }: NewAttachment): string | undefined {
  const refusal = attachmentRefusal(name, mimeType, bytes.length);
  if (refusal !== undefined || !isAccepted(mimeType)) return refusal;
  if (!LEADING_BYTES[mimeType](bytes)) return `${name} isn't a ${mimeType} file: its contents don't match that type.`;
  return undefined;
}

const noSuchNote = (noteId: string): never => { throw new Error(`There is no note ${noteId}.`); };
const noSuchAttachment = (attachmentId: string) => new Error(`The note has no attachment ${attachmentId}.`);
/** An attachment's file name as words: without its extension, `_`, `-` and `.` between words. */
const nameWords = (name: string) => name.replace(/\.[^.]*$/, "").replace(/[_.-]+/g, " ");
/** The text a note is matched by: its title, body, every attachment's caption and file name, and a list's items, keys and values. */
const searchable = (note: AssistantNote) =>
  [note.title, note.body, ...note.attachments.flatMap((attachment) => [attachment.caption, nameWords(attachment.name)]), ...(note.items ?? []).map((item) => ("text" in item ? item.text : `${item.key} ${item.value}`))].join(" ");

/** A list as a recalled note's text: its entries as `key: value` lines, then its items, a ticked one marked done. */
export function listText(items: readonly ListItem[]): string {
  const entries = items.flatMap((item) => ("key" in item ? [`${item.key}: ${item.value}`] : []));
  const plain = items.flatMap((item) => ("text" in item ? [`- [${item.done ? "x" : " "}] ${item.text}`] : []));
  if (entries.length === 0 && plain.length === 0) return "(an empty list)";
  return [...entries, ...plain].join("\n");
}

/** The notes matching the query's words in titles, bodies, captions and attachment names, best first, as `recall` does for memory. */
export function matchNotes(notes: readonly AssistantNote[], query: string): AssistantNote[] {
  const words = wordsOf(query);
  return notes
    .map((note, index) => ({ note, index, score: scoreWords(searchable(note), words) }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || b.note.createdAt.localeCompare(a.note.createdAt) || b.index - a.index)
    .map(({ note }) => note);
}

/** The notes a Task's `note_recall` finds: at most 5, best match first, each image with its bytes (never audio or video's). */
export async function recallNotes(notes: AssistantNotes, query: string): Promise<readonly RecalledNote[]> {
  return Promise.all(
    matchNotes(await notes.all(), query)
      .slice(0, 5)
      .map(async ({ id, title, body, attachments, items }) => ({
        title: items === undefined ? title : `${title} (a list)`,
        body: items === undefined ? body : listText(items),
        ...(items?.some((item) => item.by === "assistant") && { external: true as const }),
        attachments: await Promise.all(
          attachments.map(async ({ id: attachmentId, name, kind, mimeType, caption }) => ({
            name,
            kind,
            mimeType,
            caption,
            ...(kind === "image" && { bytes: (await notes.readAttachment(id, attachmentId)).bytes }),
          })),
        ),
      })),
  );
}

/** The page of notes the owner views: newest first, or with search words, best match first. */
export async function listNotes(notes: AssistantNotes, { search, limit }: { readonly search?: string | undefined; readonly limit: number }): Promise<{ notes: readonly AssistantNote[]; total: number }> {
  const all = await notes.all();
  const matching = wordsOf(search ?? "").length === 0 ? all.toReversed().sort((a, b) => b.createdAt.localeCompare(a.createdAt)) : matchNotes(all, search!);
  return { notes: matching.slice(0, limit), total: matching.length };
}

/**
 * The owner's Assistant notes, in the Assistant's trust zone apart from its
 * memory: Forget and Pause memory never touch them. Only the owner changes
 * them (ADR-0021), through the factory's note requests; a Task only recalls
 * them. A change that can't be done throws with a reason the owner can read.
 * One change at a time, so two never lose each other's work.
 */
export type AssistantNotes = FileAssistantNotes;

/**
 * Notes in the Assistant's data folder (its `notes` folder, beside `memory`),
 * which factory agents can't read (ADR-0004): `notes.jsonl` holds every note, saved whole beside it and renamed over,
 * and `files/<attachment id>` each attachment's bytes, for the owner's user only. A file is written before the note
 * naming it and removed after, so an interrupted save may leave a file nothing names, never a note naming no file.
 */
export class FileAssistantNotes {
  readonly #dir: string;
  readonly #now: () => Date;
  readonly #store = jsonlStore();
  constructor(dir: string, now: () => Date = () => new Date()) {
    this.#dir = dir;
    this.#now = now;
  }
  all(): Promise<readonly AssistantNote[]> {
    return this.#store.serially(() => this.#readIndex());
  }
  get(noteId: string): Promise<AssistantNote> {
    return this.#store.serially(async () => this.#find(await this.#readIndex(), noteId));
  }
  create({ title, body }: { readonly title: string; readonly body: string }): Promise<AssistantNote> {
    return this.#store.serially(async () => {
      const at = this.#now().toISOString();
      const note: AssistantNote = { id: crypto.randomUUID(), title, body, createdAt: at, updatedAt: at, attachments: [] };
      await this.#writeIndex([...(await this.#readIndex()), note]);
      return note;
    });
  }
  update(noteId: string, { title, body, captions = {} }: NoteChange): Promise<AssistantNote> {
    return this.#changing(noteId, async (note) => {
      for (const id of Object.keys(captions)) if (!note.attachments.some((attachment) => attachment.id === id)) throw noSuchAttachment(id);
      return {
        ...note,
        ...(title !== undefined && { title }),
        ...(body !== undefined && { body }),
        attachments: note.attachments.map((attachment) => (Object.hasOwn(captions, attachment.id) ? { ...attachment, caption: captions[attachment.id]! } : attachment)),
      };
    });
  }
  attach(noteId: string, file: NewAttachment): Promise<AssistantNote> {
    const problem = attachmentProblem(file);
    if (problem !== undefined) return Promise.reject(new Error(problem));
    const mimeType = file.mimeType as AttachmentMimeType;
    return this.#changing(noteId, async (note) => {
      const attachment: NoteAttachment = { id: crypto.randomUUID(), name: file.name, kind: NOTE_ATTACHMENT_TYPES[mimeType], mimeType, size: file.bytes.length, caption: "" };
      await this.#writeFile(attachment.id, file.bytes);
      return { ...note, attachments: [...note.attachments, attachment] };
    });
  }
  detach(noteId: string, attachmentId: string): Promise<AssistantNote> {
    return this.#changing(noteId, async (note) => {
      if (!note.attachments.some((attachment) => attachment.id === attachmentId)) throw noSuchAttachment(attachmentId);
      await this.#removeFile(attachmentId);
      return { ...note, attachments: note.attachments.filter((attachment) => attachment.id !== attachmentId) };
    });
  }
  /** Every list, oldest first. */
  lists(): Promise<readonly AssistantNote[]> {
    return this.#store.serially(async () => (await this.#readIndex()).filter((note) => note.items !== undefined));
  }
  /**
   * Saves a list whole (spec #273): a new one with no `noteId` (at most 50, each
   * name once whatever its case), else that list's name and items. Throws
   * with the limit it hits.
   */
  saveList({ noteId, title, items }: { readonly noteId?: string | undefined; readonly title: string; readonly items: readonly ListItem[] }): Promise<AssistantNote> {
    return this.#store.serially(async () => {
      const name = title.trim();
      const problem = listProblem(name, items);
      if (problem !== undefined) throw new Error(problem);
      const notes = await this.#readIndex();
      const lists = notes.filter((note) => note.items !== undefined && note.id !== noteId);
      const named = lists.find((note) => listWords(note.title) === listWords(name));
      if (named !== undefined) throw new Error(`There's a list named ${named.title} already.`);
      const at = this.#now().toISOString();
      if (noteId === undefined) {
        if (lists.length >= LISTS_MAX) throw new Error(`There are ${LISTS_MAX} lists already, the most there can be: delete one first.`);
        const list: AssistantNote = { id: crypto.randomUUID(), title: name, body: "", createdAt: at, updatedAt: at, attachments: [], items };
        await this.#writeIndex([...notes, list]);
        return list;
      }
      const before = this.#find(notes, noteId);
      if (before.items === undefined) throw new Error(`${before.title || "That note"} isn't a list.`);
      const list = { ...before, title: name, items, updatedAt: at };
      await this.#writeIndex(notes.map((note) => (note.id === noteId ? list : note)));
      return list;
    });
  }
  delete(noteId: string): Promise<boolean> {
    return this.#store.serially(async () => {
      const notes = await this.#readIndex();
      const note = notes.find((candidate) => candidate.id === noteId);
      if (note === undefined) return false;
      await this.#writeIndex(notes.filter((candidate) => candidate.id !== noteId));
      for (const attachment of note.attachments) await this.#removeFile(attachment.id);
      return true;
    });
  }
  readAttachment(noteId: string, attachmentId: string): Promise<{ readonly attachment: NoteAttachment; readonly bytes: Uint8Array }> {
    return this.#store.serially(async () => {
      const note = this.#find(await this.#readIndex(), noteId);
      const attachment = note.attachments.find((candidate) => candidate.id === attachmentId);
      if (attachment === undefined) throw noSuchAttachment(attachmentId);
      return { attachment, bytes: new Uint8Array(await readFile(this.#file(attachmentId))) };
    });
  }
  #changing(noteId: string, change: (note: AssistantNote) => Promise<AssistantNote>): Promise<AssistantNote> {
    return this.#store.serially(async () => {
      const notes = await this.#readIndex();
      const note = this.#find(notes, noteId);
      const changed = { ...(await change(note)), updatedAt: this.#now().toISOString() };
      await this.#writeIndex(notes.map((candidate) => (candidate.id === noteId ? changed : candidate)));
      return changed;
    });
  }
  #find = (notes: readonly AssistantNote[], noteId: string): AssistantNote => notes.find((note) => note.id === noteId) ?? noSuchNote(noteId);
  #readIndex = (): Promise<readonly AssistantNote[]> => this.#store.read<AssistantNote>(join(this.#dir, "notes.jsonl"));
  #writeIndex = (notes: readonly AssistantNote[]): Promise<void> => this.#store.rewrite(join(this.#dir, "notes.jsonl"), notes);
  /** Attachment ids are the store's own UUIDs; anything else names no file. */
  #file(id: string): string {
    if (!/^[0-9a-f-]{36}$/.test(id)) throw noSuchAttachment(id);
    return join(this.#dir, "files", id);
  }
  async #writeFile(id: string, bytes: Uint8Array): Promise<void> {
    await mkdir(join(this.#dir, "files"), { recursive: true, mode: 0o700 });
    await writeFile(this.#file(id), bytes, { mode: 0o600 });
  }
  #removeFile = (id: string): Promise<void> => rm(this.#file(id), { force: true });
}
