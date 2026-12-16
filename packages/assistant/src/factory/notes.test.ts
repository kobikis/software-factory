import { ASSISTANT_NOTE_KINDS, ScriptedAssistant } from "@software-factory/foreman/fakes";
import { existsSync, mkdtempSync, readdirSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { NOTE_ATTACHMENT_TYPES } from "../protocol.ts";
import { ProcessAssistant } from "./process-assistant.ts";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7, 7, 7]);

const closers: (() => void)[] = [];
afterEach(() => {
  for (const close of closers.splice(0)) close();
});

function processAssistant() {
  const dataDir = join(realpathSync(mkdtempSync(join(tmpdir(), "sf-notes-port-"))), "assistant");
  const assistant = new ProcessAssistant({ dataDir, forbiddenDirs: [], env: { PATH: process.env.PATH ?? "" } });
  closers.push(() => assistant.stop());
  return { assistant, dataDir };
}

describe("the owner's notes through the Assistant port, in the Assistant's own process", () => {
  it("creates, attaches, captions, reads back and deletes a note, its files in the Assistant's data folder", async () => {
    const { assistant, dataDir } = processAssistant();
    const note = await assistant.createNote({ title: "Cabin", body: "Wi-Fi: cabin-5g" });
    const withMap = await assistant.addNoteAttachment(note.id, { name: "map.png", mimeType: "image/png", bytes: PNG });
    const map = withMap.attachments[0]!;
    const captioned = await assistant.updateNote(note.id, { captions: { [map.id]: "The trail map" } });

    expect(captioned.attachments).toEqual([{ id: map.id, name: "map.png", kind: "image", mimeType: "image/png", size: PNG.length, caption: "The trail map" }]);
    expect(await assistant.getNote(note.id)).toEqual(captioned);
    expect(await assistant.listNotes({ search: "trail", limit: 10 })).toEqual({ notes: [captioned], total: 1 });
    const read = await assistant.readNoteAttachment(note.id, map.id);
    expect([...read.bytes]).toEqual([...PNG]);
    expect(existsSync(join(dataDir, "notes", "files", map.id))).toBe(true);

    expect(await assistant.deleteNote(note.id)).toBe(true);
    expect(readdirSync(join(dataDir, "notes", "files"))).toEqual([]);
    await expect(assistant.getNote(note.id)).rejects.toThrow(`There is no note ${note.id}.`);
  });

  it("passes on the Assistant's refusal of a file", async () => {
    const { assistant } = processAssistant();
    const note = await assistant.createNote({ title: "Files", body: "" });
    await expect(assistant.addNoteAttachment(note.id, { name: "fake.png", mimeType: "image/png", bytes: new TextEncoder().encode("not a png") })).rejects.toThrow(
      "fake.png isn't a image/png file: its contents don't match that type.",
    );
    await expect(assistant.removeNoteAttachment(note.id, "missing")).rejects.toThrow("The note has no attachment missing.");
  });
});

describe("the in-memory fake of the notes", () => {
  it("takes the same file types as the Assistant", () => {
    expect(ASSISTANT_NOTE_KINDS).toEqual(NOTE_ATTACHMENT_TYPES);
  });

  it("keeps, lists newest first, captions and deletes notes as the Assistant does, and refuses what it refuses", async () => {
    const fake = new ScriptedAssistant();
    const first = await fake.createNote({ title: "First", body: "" });
    const second = await fake.createNote({ title: "Second", body: "gate" });
    expect((await fake.listNotes({ limit: 10 })).notes.map((note) => note.title)).toEqual(["Second", "First"]);
    expect((await fake.listNotes({ search: "gate", limit: 10 })).notes).toEqual([second]);

    const withFile = await fake.addNoteAttachment(first.id, { name: "a.png", mimeType: "image/png", bytes: PNG });
    await expect(fake.addNoteAttachment(first.id, { name: "a.pdf", mimeType: "application/pdf", bytes: PNG })).rejects.toThrow(/unsupported type/);
    expect((await fake.readNoteAttachment(first.id, withFile.attachments[0]!.id)).bytes).toEqual(PNG);
    expect(await fake.deleteNote(first.id)).toBe(true);
    expect(fake.noteFiles.size).toBe(0);
  });
});
