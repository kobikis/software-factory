import { existsSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { NOTE_ATTACHMENT_MAX_BYTES, NOTE_ATTACHMENT_TYPES, type AssistantNote, type FromAssistant } from "../protocol.ts";
import { createAssistant } from "./assistant.ts";
import { CannedResearchRuntime } from "./canned-runtime.ts";
import { InMemoryAssistantMemory } from "./memory.ts";
import { FileAssistantNotes, type AssistantNotes } from "./notes.ts";

/** The leading bytes of a real PNG, then some pixels. */
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("pixels")]);
/** An Ogg stream's first page marker. */
const OGG = Buffer.concat([Buffer.from("OggS"), Buffer.alloc(20)]);

/** A zone whose clock moves a minute on each reading, with notes kept by `notesWith` on that clock (in a fresh data folder by default). */
function zoneWith(notesWith: (now: () => Date) => AssistantNotes = (now) => new FileAssistantNotes(join(mkdtempSync(join(tmpdir(), "sf-notes-")), "notes"), now)) {
  const sent: FromAssistant[] = [];
  let clock = Date.parse("2026-12-01T09:00:00Z");
  const now = () => new Date((clock += 60_000));
  const memory = new InMemoryAssistantMemory();
  const zone = createAssistant({
    runtime: new CannedResearchRuntime(),
    memory,
    notes: notesWith(now),
    now,
    send: (message) => sent.push(message),
  });
  let requests = 0;
  /** Sends a note or memory request across the boundary and returns the Assistant's answer to it. */
  async function ask(request: Record<string, unknown>): Promise<FromAssistant> {
    const requestId = `r${++requests}`;
    await zone.handle({ ...request, requestId });
    const answer = sent.find((message) => "requestId" in message && message.requestId === requestId);
    if (!answer) throw new Error(`No answer to ${JSON.stringify(request)}`);
    return answer;
  }
  async function noteFrom(request: Record<string, unknown>): Promise<AssistantNote> {
    const answer = await ask(request);
    if (answer.type !== "NoteAnswered") throw new Error(`Expected a note, got ${JSON.stringify(answer)}`);
    return answer.note;
  }
  return { zone, sent, memory, ask, noteFrom };
}

const base64 = (bytes: Buffer) => bytes.toString("base64");

describe("the owner's Assistant notes, across the zone's boundary", () => {
  it("creates a note, then gets it back with its times and no attachments", async () => {
    const { ask, noteFrom } = zoneWith();
    const created = await noteFrom({ type: "CreateNote", title: "Wi-Fi at the cabin", body: "Network **cabin-5g**, password on the fridge." });
    const at = "2026-12-01T09:01:00.000Z";
    expect(created).toEqual({ id: expect.any(String), title: "Wi-Fi at the cabin", body: "Network **cabin-5g**, password on the fridge.", createdAt: at, updatedAt: at, attachments: [] });
    expect(await ask({ type: "GetNote", noteId: created.id })).toEqual({ type: "NoteAnswered", requestId: expect.any(String), note: created });
  });

  it("lists notes newest first without search words, at most the limit, with the total", async () => {
    const { ask, noteFrom } = zoneWith();
    await noteFrom({ type: "CreateNote", title: "First", body: "" });
    await noteFrom({ type: "CreateNote", title: "Second", body: "" });
    await noteFrom({ type: "CreateNote", title: "Third", body: "" });
    const listed = await ask({ type: "ListNotes", limit: 2 });
    expect(listed).toMatchObject({ type: "NotesListed", total: 3 });
    expect(listed.type === "NotesListed" && listed.notes.map((note) => note.title)).toEqual(["Third", "Second"]);
  });

  it("lists notes matching search words in titles, bodies and captions, best match first, with the matching total", async () => {
    const { ask, noteFrom } = zoneWith();
    await noteFrom({ type: "CreateNote", title: "Boiler", body: "Service is due in March" });
    await noteFrom({ type: "CreateNote", title: "Boiler code", body: "The boiler reset code is 4411" });
    const photo = await noteFrom({ type: "CreateNote", title: "Garage", body: "" });
    const withPhoto = await noteFrom({ type: "AddNoteAttachment", noteId: photo.id, name: "panel.png", mimeType: "image/png", data: base64(PNG) });
    await noteFrom({ type: "UpdateNote", noteId: photo.id, captions: { [withPhoto.attachments[0]!.id]: "Boiler fuse panel" } });
    await noteFrom({ type: "CreateNote", title: "Groceries", body: "Milk" });
    const listed = await ask({ type: "ListNotes", search: "boiler code", limit: 2 });
    expect(listed.type === "NotesListed" && [listed.total, listed.notes.map((note) => note.title)]).toEqual([3, ["Boiler code", "Garage"]]);
  });

  it("finds a note by words in its attachments' file names, split at _ - and ., never by the extension", async () => {
    const { ask, noteFrom } = zoneWith();
    const form = await noteFrom({ type: "CreateNote", title: "", body: "" });
    await noteFrom({ type: "AddNoteAttachment", noteId: form.id, name: "שאלון אלכוהול.png", mimeType: "image/png", data: base64(PNG) });
    const scan = await noteFrom({ type: "CreateNote", title: "Scan", body: "" });
    await noteFrom({ type: "AddNoteAttachment", noteId: scan.id, name: "tax_return-2026.final.png", mimeType: "image/png", data: base64(PNG) });
    const found = async (search: string) => {
      const listed = await ask({ type: "ListNotes", search, limit: 10 });
      return listed.type === "NotesListed" && listed.notes.map((note) => note.id);
    };
    expect(await found("שאלון")).toEqual([form.id]);
    expect(await found("return final")).toEqual([scan.id]);
    expect(await found("png")).toEqual([]);
  });

  it("updates the title, body and an attachment's caption, leaving the rest and moving updatedAt", async () => {
    const { noteFrom } = zoneWith();
    const note = await noteFrom({ type: "CreateNote", title: "Garden", body: "Tomatoes" });
    const withPhoto = await noteFrom({ type: "AddNoteAttachment", noteId: note.id, name: "bed.png", mimeType: "image/png", data: base64(PNG) });
    const photo = withPhoto.attachments[0]!;
    const updated = await noteFrom({ type: "UpdateNote", noteId: note.id, body: "Tomatoes and basil", captions: { [photo.id]: "The raised bed in June" } });
    expect(updated).toEqual({ ...note, body: "Tomatoes and basil", updatedAt: "2026-12-01T09:03:00.000Z", attachments: [{ ...photo, caption: "The raised bed in June" }] });
  });

  it("adds attachments of each kind, with an empty caption, and reads their bytes back", async () => {
    const { ask, noteFrom } = zoneWith();
    const note = await noteFrom({ type: "CreateNote", title: "Trip", body: "" });
    await noteFrom({ type: "AddNoteAttachment", noteId: note.id, name: "map.png", mimeType: "image/png", data: base64(PNG) });
    const both = await noteFrom({ type: "AddNoteAttachment", noteId: note.id, name: "memo.ogg", mimeType: "audio/ogg", data: base64(OGG) });
    const id = expect.any(String);
    expect(both.attachments).toEqual([{ id, name: "map.png", kind: "image", mimeType: "image/png", size: PNG.length, caption: "" }, { id, name: "memo.ogg", kind: "audio", mimeType: "audio/ogg", size: OGG.length, caption: "" }]);
    const read = await ask({ type: "ReadNoteAttachment", noteId: note.id, attachmentId: both.attachments[1]!.id });
    expect(read).toEqual({ type: "NoteAttachmentRead", requestId: expect.any(String), attachment: both.attachments[1], data: base64(OGG) });
  });
});

describe("a request the zone doesn't understand (from a factory newer than its code)", () => {
  it("answers it, naming the request's type, instead of leaving the factory waiting", async () => {
    const { zone, sent } = zoneWith();
    await zone.handle({ type: "ArchiveNote", requestId: "r-new", noteId: "n1" });
    await zone.handle({ type: "CreateNote", requestId: "r-odd", title: 42 });
    expect(sent).toEqual([
      { type: "RequestNotUnderstood", requestId: "r-new", requestType: "ArchiveNote" },
      { type: "RequestNotUnderstood", requestId: "r-odd", requestType: "CreateNote" },
    ]);
  });

  it("answers nothing to a message with no request id to answer", async () => {
    const { zone, sent } = zoneWith();
    await zone.handle({ type: "ArchiveNote", noteId: "n1" });
    await zone.handle({ type: "ArchiveNote", requestId: "" });
    await zone.handle("not a message");
    expect(sent).toEqual([]);
  });
});

describe("notes kept in the Assistant's data folder", () => {
  const folder = () => join(mkdtempSync(join(tmpdir(), "sf-notes-")), "notes");

  it("delete a note's files with it, and a removed attachment's file", async () => {
    const dir = folder();
    const { ask, noteFrom } = zoneWith((now) => new FileAssistantNotes(dir, now));
    const kept = await noteFrom({ type: "CreateNote", title: "Kept", body: "" });
    const keptWith = await noteFrom({ type: "AddNoteAttachment", noteId: kept.id, name: "a.png", mimeType: "image/png", data: base64(PNG) });
    const gone = await noteFrom({ type: "CreateNote", title: "Gone", body: "" });
    await noteFrom({ type: "AddNoteAttachment", noteId: gone.id, name: "b.png", mimeType: "image/png", data: base64(PNG) });
    const goneWith = await noteFrom({ type: "AddNoteAttachment", noteId: gone.id, name: "c.ogg", mimeType: "audio/ogg", data: base64(OGG) });
    const files = () => readdirSync(join(dir, "files")).toSorted();
    expect(files()).toHaveLength(3);
    expect(await ask({ type: "DeleteNote", noteId: gone.id })).toMatchObject({ type: "NoteDeleted", deleted: true });
    expect(await ask({ type: "GetNote", noteId: gone.id })).toMatchObject({ type: "NoteRequestFailed", reason: `There is no note ${gone.id}.` });
    expect(files()).toEqual([keptWith.attachments[0]!.id]);
    for (const attachment of goneWith.attachments) expect(existsSync(join(dir, "files", attachment.id))).toBe(false);
    expect((await noteFrom({ type: "RemoveNoteAttachment", noteId: kept.id, attachmentId: keptWith.attachments[0]!.id })).attachments).toEqual([]);
    expect(files()).toEqual([]);
    expect(await ask({ type: "ReadNoteAttachment", noteId: kept.id, attachmentId: keptWith.attachments[0]!.id })).toMatchObject({ type: "NoteRequestFailed" });
  });

  it("a half-written file left by an interrupted save loses no note, and the next save leaves nothing beside the notes", async () => {
    const dir = folder();
    const { ask, noteFrom } = zoneWith((now) => new FileAssistantNotes(dir, now));
    const first = await noteFrom({ type: "CreateNote", title: "First", body: "" });
    const saved = readdirSync(dir);
    writeFileSync(join(dir, `${saved[0]}.new`), '{"id":"half-writ');
    expect(await noteFrom({ type: "GetNote", noteId: first.id })).toEqual(first);
    const second = await noteFrom({ type: "CreateNote", title: "Second", body: "" });
    expect([readdirSync(dir), await ask({ type: "ListNotes", limit: 10 })]).toEqual([saved, expect.objectContaining({ notes: [second, first] })]);
  });
});

describe("files a note refuses", () => {
  async function attaching(name: string, mimeType: string, bytes: Buffer) {
    const { ask, noteFrom } = zoneWith();
    const note = await noteFrom({ type: "CreateNote", title: "Files", body: "" });
    const answer = await ask({ type: "AddNoteAttachment", noteId: note.id, name, mimeType, data: base64(bytes) });
    const after = await noteFrom({ type: "GetNote", noteId: note.id });
    return { answer, attachments: after.attachments };
  }

  it("refuses a file over 25 MB, saying it is too large", async () => {
    const big = Buffer.concat([PNG, Buffer.alloc(NOTE_ATTACHMENT_MAX_BYTES + 1 - PNG.length)]);
    const { answer, attachments } = await attaching("huge.png", "image/png", big);
    expect(answer).toEqual({ type: "NoteRequestFailed", requestId: expect.any(String), reason: "huge.png is too large: an attachment can be at most 25 MB." });
    expect(attachments).toEqual([]);
  });

  it("refuses an unsupported type, listing the accepted ones", async () => {
    const { answer, attachments } = await attaching("notes.pdf", "application/pdf", Buffer.from("%PDF-1.7"));
    expect(answer).toMatchObject({ type: "NoteRequestFailed" });
    const reason = answer.type === "NoteRequestFailed" ? answer.reason : "";
    expect(reason).toMatch(/^notes\.pdf is an unsupported type \(application\/pdf\)\. Accepted types: /);
    for (const type of Object.keys(NOTE_ATTACHMENT_TYPES)) expect(reason).toContain(type);
    expect(attachments).toEqual([]);
  });

  it("refuses a file whose leading bytes don't match its declared type", async () => {
    const { answer, attachments } = await attaching("photo.png", "image/png", Buffer.from("#!/bin/sh\necho hi\n"));
    expect(answer).toEqual({ type: "NoteRequestFailed", requestId: expect.any(String), reason: "photo.png isn't a image/png file: its contents don't match that type." });
    expect(attachments).toEqual([]);
  });
});

describe("notes and the owner's memory controls", () => {
  it("Forget everything, Forget and Pause memory leave every note and file in place", async () => {
    const dir = join(mkdtempSync(join(tmpdir(), "sf-notes-")), "notes");
    const { zone, ask, noteFrom } = zoneWith((now) => new FileAssistantNotes(dir, now));
    await zone.handle({ type: "StartTask", taskId: "t1", text: "TOML parsers" });
    const note = await noteFrom({ type: "CreateNote", title: "Keep me", body: "Body" });
    const withFile = await noteFrom({ type: "AddNoteAttachment", noteId: note.id, name: "a.png", mimeType: "image/png", data: base64(PNG) });
    expect(await ask({ type: "ForgetMemory", entryId: "task:t1" })).toMatchObject({ type: "MemoryChanged", forgotten: 1 });
    expect(await ask({ type: "ForgetAllMemory" })).toMatchObject({ type: "MemoryChanged" });
    expect(await ask({ type: "PauseMemory", paused: true })).toMatchObject({ type: "MemoryChanged", paused: true });
    expect(await noteFrom({ type: "GetNote", noteId: note.id })).toEqual(withFile);
    expect(readdirSync(join(dir, "files"))).toEqual([withFile.attachments[0]!.id]);
    expect(await ask({ type: "ReadNoteAttachment", noteId: note.id, attachmentId: withFile.attachments[0]!.id })).toMatchObject({ data: base64(PNG) });
  });
});

describe("the owner's lists, notes with items (spec #273)", () => {
  const groceries = [
    { id: "a1", text: "milk", done: false },
    { id: "a2", text: "eggs", done: true },
  ];
  const phones = [{ id: "b1", key: "bub", value: "0521112233" }];

  it("saves a new list, lists only the lists oldest first, and saves one whole again", async () => {
    const { ask, noteFrom } = zoneWith();
    await noteFrom({ type: "CreateNote", title: "Plain", body: "Not a list" });
    const list = await noteFrom({ type: "SaveList", title: "groceries", items: groceries });
    expect(list).toEqual({ id: expect.any(String), title: "groceries", body: "", createdAt: expect.any(String), updatedAt: expect.any(String), attachments: [], items: groceries });
    const other = await noteFrom({ type: "SaveList", title: "phones", items: phones });

    expect(await ask({ type: "ListLists" })).toMatchObject({ type: "NotesListed", notes: [list, other], total: 2 });
    const saved = await noteFrom({ type: "SaveList", noteId: list.id, title: "Groceries", items: [groceries[0]!] });
    expect(saved).toMatchObject({ id: list.id, title: "Groceries", items: [groceries[0]], createdAt: list.createdAt });
    expect(saved.updatedAt > list.updatedAt).toBe(true);
  });

  it("finds a list by its items, keys and values in the notes search", async () => {
    const { ask, noteFrom } = zoneWith();
    const list = await noteFrom({ type: "SaveList", title: "phones", items: phones });
    await noteFrom({ type: "CreateNote", title: "Other", body: "nothing" });
    expect(await ask({ type: "ListNotes", search: "bub", limit: 10 })).toMatchObject({ notes: [list], total: 1 });
    expect(await ask({ type: "ListNotes", search: "0521112233", limit: 10 })).toMatchObject({ notes: [list], total: 1 });
  });

  it("refuses a second list of the same name whatever its case, a list that isn't one, and says which limit a list hits", async () => {
    const { ask, noteFrom } = zoneWith();
    const plain = await noteFrom({ type: "CreateNote", title: "Plain", body: "" });
    await noteFrom({ type: "SaveList", title: "Groceries", items: [] });
    const refused = (request: Record<string, unknown>) => ask(request).then((answer) => (answer.type === "NoteRequestFailed" ? answer.reason : answer.type));

    expect(await refused({ type: "SaveList", title: "groceries", items: [] })).toBe("There's a list named Groceries already.");
    expect(await refused({ type: "SaveList", noteId: plain.id, title: "Plain", items: [] })).toBe("Plain isn't a list.");
    expect(await refused({ type: "SaveList", title: "x".repeat(41), items: [] })).toBe("A list's name can be at most 40 characters.");
    const many = Array.from({ length: 201 }, (_, index) => ({ id: `i${index}`, text: `item ${index}`, done: false }));
    expect(await refused({ type: "SaveList", title: "big", items: many })).toBe("A list holds at most 200 items (this one has 201).");
    expect(await refused({ type: "SaveList", title: "long", items: [{ id: "i", text: "x".repeat(201), done: false }] })).toBe("An item can be at most 200 characters (one has 201).");
    expect(await refused({ type: "SaveList", title: "keys", items: [{ id: "i", key: "k".repeat(41), value: "1" }] })).toBe("A key can be at most 40 characters (one has 41).");
    expect(await refused({ type: "SaveList", title: "keys", items: [{ id: "i", key: "bub", value: "1" }, { id: "j", key: "BUB", value: "2" }] })).toBe("A key appears once in a list: BUB is there twice.");
    expect(await refused({ type: "SaveList", title: "odd", items: [{ id: "i", text: "x" }] })).toBe("RequestNotUnderstood");
  });

  it(`keeps at most 50 lists`, async () => {
    const { ask, noteFrom } = zoneWith();
    for (let index = 0; index < 50; index += 1) await noteFrom({ type: "SaveList", title: `list ${index}`, items: [] });
    expect(await ask({ type: "SaveList", title: "one more", items: [] })).toMatchObject({ type: "NoteRequestFailed", reason: "There are 50 lists already, the most there can be: delete one first." });
  });
});
