import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { NOTE_ATTACHMENT_MAX_BYTES, NOTE_ATTACHMENT_TYPES, type AssistantNote, type FromAssistant } from "../protocol.ts";
import { createAssistant } from "./assistant.ts";
import { CannedResearchRuntime } from "./canned-runtime.ts";
import { InMemoryAssistantMemory } from "./memory.ts";
import { FileAssistantNotes, InMemoryAssistantNotes, type AssistantNotes } from "./notes.ts";

/** The leading bytes of a real PNG, then some pixels. */
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("pixels")]);
/** An Ogg stream's first page marker. */
const OGG = Buffer.concat([Buffer.from("OggS"), Buffer.alloc(20)]);

/** A zone whose clock moves a minute on each reading, with notes kept by `notesWith` on that clock (in memory by default). */
function zoneWith(notesWith: (now: () => Date) => AssistantNotes = (now) => new InMemoryAssistantNotes(now)) {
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

    expect(created).toEqual({
      id: expect.any(String),
      title: "Wi-Fi at the cabin",
      body: "Network **cabin-5g**, password on the fridge.",
      createdAt: "2026-12-01T09:01:00.000Z",
      updatedAt: "2026-12-01T09:01:00.000Z",
      attachments: [],
    });
    expect(await ask({ type: "GetNote", noteId: created.id })).toEqual({ type: "NoteAnswered", requestId: expect.any(String), note: created });
  });

  it("says so when asked for a note that doesn't exist", async () => {
    const { ask } = zoneWith();
    expect(await ask({ type: "GetNote", noteId: "nope" })).toEqual({ type: "NoteRequestFailed", requestId: expect.any(String), reason: "There is no note nope." });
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

  it("updates the title, body and an attachment's caption, leaving the rest and moving updatedAt", async () => {
    const { noteFrom } = zoneWith();
    const note = await noteFrom({ type: "CreateNote", title: "Garden", body: "Tomatoes" });
    const withPhoto = await noteFrom({ type: "AddNoteAttachment", noteId: note.id, name: "bed.png", mimeType: "image/png", data: base64(PNG) });
    const photo = withPhoto.attachments[0]!;

    const updated = await noteFrom({ type: "UpdateNote", noteId: note.id, body: "Tomatoes and basil", captions: { [photo.id]: "The raised bed in June" } });

    expect(updated).toEqual({
      ...note,
      body: "Tomatoes and basil",
      updatedAt: "2026-12-01T09:03:00.000Z",
      attachments: [{ ...photo, caption: "The raised bed in June" }],
    });
  });

  it("adds attachments of each kind, with an empty caption, and reads their bytes back", async () => {
    const { ask, noteFrom } = zoneWith();
    const note = await noteFrom({ type: "CreateNote", title: "Trip", body: "" });
    await noteFrom({ type: "AddNoteAttachment", noteId: note.id, name: "map.png", mimeType: "image/png", data: base64(PNG) });
    const both = await noteFrom({ type: "AddNoteAttachment", noteId: note.id, name: "memo.ogg", mimeType: "audio/ogg", data: base64(OGG) });

    expect(both.attachments).toEqual([
      { id: expect.any(String), name: "map.png", kind: "image", mimeType: "image/png", size: PNG.length, caption: "" },
      { id: expect.any(String), name: "memo.ogg", kind: "audio", mimeType: "audio/ogg", size: OGG.length, caption: "" },
    ]);
    const read = await ask({ type: "ReadNoteAttachment", noteId: note.id, attachmentId: both.attachments[1]!.id });
    expect(read).toEqual({ type: "NoteAttachmentRead", requestId: expect.any(String), attachment: both.attachments[1], data: base64(OGG) });
  });

  it("removes one attachment and keeps the others", async () => {
    const { ask, noteFrom } = zoneWith();
    const note = await noteFrom({ type: "CreateNote", title: "Trip", body: "" });
    await noteFrom({ type: "AddNoteAttachment", noteId: note.id, name: "map.png", mimeType: "image/png", data: base64(PNG) });
    const both = await noteFrom({ type: "AddNoteAttachment", noteId: note.id, name: "memo.ogg", mimeType: "audio/ogg", data: base64(OGG) });
    const [map, memo] = both.attachments;

    const after = await noteFrom({ type: "RemoveNoteAttachment", noteId: note.id, attachmentId: map!.id });

    expect(after.attachments).toEqual([memo]);
    expect(await ask({ type: "ReadNoteAttachment", noteId: note.id, attachmentId: map!.id })).toMatchObject({ type: "NoteRequestFailed" });
  });

  it("deletes a note, which is gone afterwards", async () => {
    const { ask, noteFrom } = zoneWith();
    const note = await noteFrom({ type: "CreateNote", title: "Old", body: "" });

    expect(await ask({ type: "DeleteNote", noteId: note.id })).toEqual({ type: "NoteDeleted", requestId: expect.any(String), deleted: true });
    expect(await ask({ type: "GetNote", noteId: note.id })).toMatchObject({ type: "NoteRequestFailed" });
    expect(await ask({ type: "ListNotes", limit: 10 })).toMatchObject({ notes: [], total: 0 });
    expect(await ask({ type: "DeleteNote", noteId: note.id })).toMatchObject({ type: "NoteDeleted", deleted: false });
  });
});

describe("notes kept in the Assistant's data folder", () => {
  const folder = () => join(mkdtempSync(join(tmpdir(), "sf-notes-")), "notes");

  it("keep the files on disk and survive a restart of the zone", async () => {
    const dir = folder();
    const { noteFrom } = zoneWith((now) => new FileAssistantNotes(dir, now));
    const note = await noteFrom({ type: "CreateNote", title: "Trip", body: "" });
    const withMap = await noteFrom({ type: "AddNoteAttachment", noteId: note.id, name: "map.png", mimeType: "image/png", data: base64(PNG) });

    const again = zoneWith((now) => new FileAssistantNotes(dir, now));
    expect(await again.noteFrom({ type: "GetNote", noteId: note.id })).toEqual(withMap);
    expect(await again.ask({ type: "ReadNoteAttachment", noteId: note.id, attachmentId: withMap.attachments[0]!.id })).toMatchObject({ data: base64(PNG) });
  });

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

    await ask({ type: "DeleteNote", noteId: gone.id });

    expect(files()).toEqual([keptWith.attachments[0]!.id]);
    for (const attachment of goneWith.attachments) expect(existsSync(join(dir, "files", attachment.id))).toBe(false);

    await noteFrom({ type: "RemoveNoteAttachment", noteId: kept.id, attachmentId: keptWith.attachments[0]!.id });
    expect(files()).toEqual([]);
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

  it("takes a file of exactly 25 MB", async () => {
    const exact = Buffer.concat([PNG, Buffer.alloc(NOTE_ATTACHMENT_MAX_BYTES - PNG.length)]);
    const { answer } = await attaching("big.png", "image/png", exact);
    expect(answer.type).toBe("NoteAnswered");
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

  it("refuses a real file of another accepted type declared as this one", async () => {
    const { answer } = await attaching("memo.png", "image/png", OGG);
    expect(answer).toMatchObject({ type: "NoteRequestFailed" });
  });

  it.each([
    ["image/jpeg", Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10])],
    ["image/gif", Buffer.from("GIF89a....")],
    ["image/webp", Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBPVP8 ")])],
    ["audio/mpeg", Buffer.concat([Buffer.from("ID3"), Buffer.alloc(10)])],
    ["audio/mpeg", Buffer.from([0xff, 0xfb, 0x90, 0x64, 0, 0])],
    ["audio/mp4", Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from("ftypM4A "), Buffer.alloc(8)])],
    ["audio/wav", Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WAVEfmt ")])],
    ["video/mp4", Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from("ftypisom"), Buffer.alloc(8)])],
    ["video/webm", Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0])],
    ["video/quicktime", Buffer.concat([Buffer.from([0, 0, 0, 0x14]), Buffer.from("ftypqt  "), Buffer.alloc(8)])],
  ])("takes a real %s file", async (mimeType, bytes) => {
    const { answer } = await attaching("file", mimeType, bytes);
    expect(answer.type).toBe("NoteAnswered");
  });

  it("puts no limit on how many attachments a note holds", async () => {
    const { noteFrom } = zoneWith();
    const note = await noteFrom({ type: "CreateNote", title: "Album", body: "" });
    let latest = note;
    for (let index = 0; index < 30; index++) {
      latest = await noteFrom({ type: "AddNoteAttachment", noteId: note.id, name: `${index}.png`, mimeType: "image/png", data: base64(PNG) });
    }
    expect(latest.attachments).toHaveLength(30);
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
