import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  NOTE_ATTACHMENT_MAX_BYTES,
  NOTE_ATTACHMENT_TYPES,
  type AssistantNote,
  type AttachmentMimeType,
  type NoteAttachment,
} from "../protocol.ts";
import { scoreWords, wordsOf } from "./memory.ts";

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

/**
 * The owner's Assistant notes (GLOSSARY: Assistant note), in the Assistant's
 * trust zone beside its memory and apart from it: Forget and Pause memory
 * never touch them. Only the owner changes them (ADR-0017), through the
 * factory's note requests; a Task only recalls them (`recallNotes`).
 * Every change throws with a reason the owner can read when it can't be done:
 * no such note or attachment, or a refused file (`attachmentProblem`).
 */
export interface AssistantNotes {
  /** Every note, oldest first. */
  all(): Promise<readonly AssistantNote[]>;
  get(noteId: string): Promise<AssistantNote | undefined>;
  create(note: { readonly title: string; readonly body: string }): Promise<AssistantNote>;
  update(noteId: string, change: NoteChange): Promise<AssistantNote>;
  attach(noteId: string, file: NewAttachment): Promise<AssistantNote>;
  detach(noteId: string, attachmentId: string): Promise<AssistantNote>;
  /** Deletes the note and its files; resolves false when there was no such note. */
  delete(noteId: string): Promise<boolean>;
  readAttachment(noteId: string, attachmentId: string): Promise<{ readonly attachment: NoteAttachment; readonly bytes: Uint8Array }>;
}

/** Where a note store keeps its index and its files: a folder, or memory. */
interface NoteStorage {
  readIndex(): Promise<readonly AssistantNote[]>;
  writeIndex(notes: readonly AssistantNote[]): Promise<void>;
  writeFile(attachmentId: string, bytes: Uint8Array): Promise<void>;
  readFile(attachmentId: string): Promise<Uint8Array>;
  removeFile(attachmentId: string): Promise<void>;
}

const ACCEPTED = Object.keys(NOTE_ATTACHMENT_TYPES) as AttachmentMimeType[];

const startsWith = (bytes: Uint8Array, at: number, expected: readonly number[] | string) => {
  const want = typeof expected === "string" ? [...expected].map((char) => char.charCodeAt(0)) : expected;
  return bytes.length >= at + want.length && want.every((byte, index) => bytes[at + index] === byte);
};
/** An ISO base media file (MP4, M4A, QuickTime): a box whose type is `ftyp` four bytes in. */
const isoMedia = (bytes: Uint8Array, brands: readonly string[]) => startsWith(bytes, 4, "ftyp") && brands.some((brand) => startsWith(bytes, 8, brand));
const MP4_BRANDS = ["isom", "iso2", "iso4", "iso5", "iso6", "mp41", "mp42", "avc1", "dash", "M4V ", "MSNV", "3gp", "3g2", "mmp4"];
const M4A_BRANDS = ["M4A ", "M4B ", "mp41", "mp42", "isom", "iso2", "dash"];

/** Whether a file's leading bytes are those of its declared type, so no file is taken on its claimed type alone. */
const LEADING_BYTES: Record<AttachmentMimeType, (bytes: Uint8Array) => boolean> = {
  "image/png": (bytes) => startsWith(bytes, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  "image/jpeg": (bytes) => startsWith(bytes, 0, [0xff, 0xd8, 0xff]),
  "image/gif": (bytes) => startsWith(bytes, 0, "GIF87a") || startsWith(bytes, 0, "GIF89a"),
  "image/webp": (bytes) => startsWith(bytes, 0, "RIFF") && startsWith(bytes, 8, "WEBP"),
  // An ID3 tag, or straight into an MPEG audio frame's sync bits.
  "audio/mpeg": (bytes) => startsWith(bytes, 0, "ID3") || (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0),
  "audio/mp4": (bytes) => isoMedia(bytes, M4A_BRANDS),
  "audio/wav": (bytes) => startsWith(bytes, 0, "RIFF") && startsWith(bytes, 8, "WAVE"),
  "audio/ogg": (bytes) => startsWith(bytes, 0, "OggS"),
  "video/mp4": (bytes) => isoMedia(bytes, MP4_BRANDS),
  "video/webm": (bytes) => startsWith(bytes, 0, [0x1a, 0x45, 0xdf, 0xa3]),
  // QuickTime files start with an ftyp `qt  ` box, or, older ones, straight with a movie atom.
  "video/quicktime": (bytes) => isoMedia(bytes, ["qt  "]) || ["moov", "mdat", "wide", "free", "skip", "pnot"].some((atom) => startsWith(bytes, 4, atom)),
};

const isAccepted = (mimeType: string): mimeType is AttachmentMimeType => (ACCEPTED as string[]).includes(mimeType);

/** Why a note won't take this file, or undefined when it will: too large, a type it doesn't take, or contents that aren't that type. */
export function attachmentProblem({ name, mimeType, bytes }: NewAttachment): string | undefined {
  if (bytes.length > NOTE_ATTACHMENT_MAX_BYTES) return `${name} is too large: an attachment can be at most 25 MB.`;
  if (!isAccepted(mimeType)) return `${name} is an unsupported type (${mimeType}). Accepted types: ${ACCEPTED.join(", ")}.`;
  if (!LEADING_BYTES[mimeType](bytes)) return `${name} isn't a ${mimeType} file: its contents don't match that type.`;
  return undefined;
}

const noSuchNote = (noteId: string) => new Error(`There is no note ${noteId}.`);
const noSuchAttachment = (attachmentId: string) => new Error(`The note has no attachment ${attachmentId}.`);

/** The text a note is matched by: its title, body and every caption. */
const searchable = (note: AssistantNote) => `${note.title} ${note.body} ${note.attachments.map((attachment) => attachment.caption).join(" ")}`;

/**
 * The notes that best match the query's words, in titles, bodies and
 * captions, best match first (newest first among equals), as `recall` does
 * for memory. Notes that share no word with it are left out.
 */
export function matchNotes(notes: readonly AssistantNote[], query: string): AssistantNote[] {
  const words = wordsOf(query);
  return notes
    .map((note, index) => ({ note, index, score: scoreWords(searchable(note), words) }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || b.note.createdAt.localeCompare(a.note.createdAt) || b.index - a.index)
    .map(({ note }) => note);
}

/** What `note_recall` returns at most. */
export const NOTE_RECALL_LIMIT = 5;

/** The notes a Task's `note_recall` finds: at most 5, best match first. */
export async function recallNotes(notes: AssistantNotes, query: string): Promise<readonly AssistantNote[]> {
  return matchNotes(await notes.all(), query).slice(0, NOTE_RECALL_LIMIT);
}

/** The page of notes the owner views: newest first, or with search words, best match first. */
export async function listNotes(
  notes: AssistantNotes,
  { search, limit }: { readonly search?: string | undefined; readonly limit: number },
): Promise<{ notes: readonly AssistantNote[]; total: number }> {
  const all = await notes.all();
  const matching =
    search === undefined || wordsOf(search).length === 0
      ? all.map((note, index) => ({ note, index })).sort((a, b) => b.note.createdAt.localeCompare(a.note.createdAt) || b.index - a.index).map(({ note }) => note)
      : matchNotes(all, search);
  return { notes: matching.slice(0, limit), total: matching.length };
}

/** The note store over a storage: one change at a time, so two never lose each other's work. */
class NoteStore implements AssistantNotes {
  readonly #storage: NoteStorage;
  readonly #now: () => Date;
  #queue: Promise<unknown> = Promise.resolve();
  constructor(storage: NoteStorage, now: () => Date) {
    this.#storage = storage;
    this.#now = now;
  }
  all(): Promise<readonly AssistantNote[]> {
    return this.#serially(() => this.#storage.readIndex());
  }
  get(noteId: string): Promise<AssistantNote | undefined> {
    return this.#serially(async () => (await this.#storage.readIndex()).find((note) => note.id === noteId));
  }
  create({ title, body }: { readonly title: string; readonly body: string }): Promise<AssistantNote> {
    return this.#serially(async () => {
      const at = this.#now().toISOString();
      const note: AssistantNote = { id: crypto.randomUUID(), title, body, createdAt: at, updatedAt: at, attachments: [] };
      await this.#storage.writeIndex([...(await this.#storage.readIndex()), note]);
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
      await this.#storage.writeFile(attachment.id, file.bytes);
      return { ...note, attachments: [...note.attachments, attachment] };
    });
  }
  detach(noteId: string, attachmentId: string): Promise<AssistantNote> {
    return this.#changing(noteId, async (note) => {
      if (!note.attachments.some((attachment) => attachment.id === attachmentId)) throw noSuchAttachment(attachmentId);
      await this.#storage.removeFile(attachmentId);
      return { ...note, attachments: note.attachments.filter((attachment) => attachment.id !== attachmentId) };
    });
  }
  delete(noteId: string): Promise<boolean> {
    return this.#serially(async () => {
      const notes = await this.#storage.readIndex();
      const note = notes.find((candidate) => candidate.id === noteId);
      if (note === undefined) return false;
      await this.#storage.writeIndex(notes.filter((candidate) => candidate.id !== noteId));
      for (const attachment of note.attachments) await this.#storage.removeFile(attachment.id);
      return true;
    });
  }
  readAttachment(noteId: string, attachmentId: string): Promise<{ readonly attachment: NoteAttachment; readonly bytes: Uint8Array }> {
    return this.#serially(async () => {
      const note = (await this.#storage.readIndex()).find((candidate) => candidate.id === noteId);
      if (note === undefined) throw noSuchNote(noteId);
      const attachment = note.attachments.find((candidate) => candidate.id === attachmentId);
      if (attachment === undefined) throw noSuchAttachment(attachmentId);
      return { attachment, bytes: await this.#storage.readFile(attachmentId) };
    });
  }
  #changing(noteId: string, change: (note: AssistantNote) => Promise<AssistantNote>): Promise<AssistantNote> {
    return this.#serially(async () => {
      const notes = await this.#storage.readIndex();
      const note = notes.find((candidate) => candidate.id === noteId);
      if (note === undefined) throw noSuchNote(noteId);
      const changed = { ...(await change(note)), updatedAt: this.#now().toISOString() };
      await this.#storage.writeIndex(notes.map((candidate) => (candidate.id === noteId ? changed : candidate)));
      return changed;
    });
  }
  #serially<T>(run: () => Promise<T>): Promise<T> {
    const next = this.#queue.then(run, run);
    this.#queue = next.catch(() => undefined);
    return next;
  }
}

/** Notes in memory, for tests and the demo. */
export class InMemoryAssistantNotes extends NoteStore {
  constructor(now: () => Date = () => new Date()) {
    let index: readonly AssistantNote[] = [];
    const files = new Map<string, Uint8Array>();
    super(
      {
        readIndex: async () => index,
        writeIndex: async (notes) => void (index = notes),
        writeFile: async (id, bytes) => void files.set(id, Uint8Array.from(bytes)),
        readFile: async (id) => files.get(id) ?? Promise.reject(noSuchAttachment(id)),
        removeFile: async (id) => void files.delete(id),
      },
      now,
    );
  }
}

const INDEX = "notes.json";
const FILES = "files";

/**
 * Notes in the Assistant's data folder (its `notes` folder, beside `memory`),
 * which factory agents can't read (ADR-0004): `notes.json` holds every note,
 * `files/<attachment id>` each attachment's bytes, readable by the owner's
 * user only.
 */
export class FileAssistantNotes extends NoteStore {
  constructor(dir: string, now: () => Date = () => new Date()) {
    const file = (id: string) => {
      // Attachment ids are the store's own UUIDs; anything else names no file.
      if (!/^[0-9a-f-]{36}$/.test(id)) throw noSuchAttachment(id);
      return join(dir, FILES, id);
    };
    super(
      {
        async readIndex() {
          try {
            return JSON.parse(await readFile(join(dir, INDEX), "utf8")) as AssistantNote[];
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
            throw error;
          }
        },
        async writeIndex(notes) {
          await mkdir(dir, { recursive: true, mode: 0o700 });
          const temporary = join(dir, `${INDEX}.${crypto.randomUUID()}`);
          await writeFile(temporary, JSON.stringify(notes), { mode: 0o600 });
          await rename(temporary, join(dir, INDEX));
        },
        async writeFile(id, bytes) {
          await mkdir(join(dir, FILES), { recursive: true, mode: 0o700 });
          await writeFile(file(id), bytes, { mode: 0o600 });
        },
        readFile: async (id) => new Uint8Array(await readFile(file(id))),
        removeFile: (id) => rm(file(id), { force: true }),
      },
      now,
    );
  }
}
