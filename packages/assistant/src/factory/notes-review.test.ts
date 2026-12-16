import { createForeman } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { isNoteRefusal } from "../protocol.ts";
import { ProcessAssistant } from "./process-assistant.ts";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

const closers: (() => void)[] = [];
afterEach(() => {
  for (const close of closers.splice(0)) close();
});

async function factory() {
  const dataDir = join(realpathSync(mkdtempSync(join(tmpdir(), "sf-notes-review-"))), "assistant");
  const assistant = new ProcessAssistant({ dataDir, forbiddenDirs: [], env: { PATH: process.env.PATH ?? "" } });
  closers.push(() => assistant.stop());
  const foreman = createForeman({ ...createFakePorts(), assistant }, { reconcileEveryMs: 0 });
  await foreman.ready();
  return foreman;
}

describe("the owner's notes, through the factory to the real Assistant", () => {
  it("creates, finds, edits, reads a file of, and deletes a note", async () => {
    const foreman = await factory();
    const { note } = await foreman.assistantNotes({ type: "CreateNote", title: "Passport", body: "Renew in [May](https://example.com)." });
    const added = await foreman.assistantNotes({ type: "AddNoteAttachment", noteId: note.id, name: "scan.png", mimeType: "image/png", data: PNG.toString("base64") });
    const attachment = added.note.attachments[0]!;
    expect(attachment).toMatchObject({ name: "scan.png", kind: "image", mimeType: "image/png", size: PNG.length, caption: "" });
    await foreman.assistantNotes({ type: "UpdateNote", noteId: note.id, captions: { [attachment.id]: "the photo page" } });
    expect(await foreman.assistantNotes({ type: "ListNotes", search: "photo page", limit: 20 })).toMatchObject({ total: 1, notes: [{ id: note.id, title: "Passport" }] });
    const read = await foreman.assistantNotes({ type: "ReadNoteAttachment", noteId: note.id, attachmentId: attachment.id });
    expect(Buffer.from(read.data, "base64")).toEqual(PNG);
    expect((await foreman.assistantNotes({ type: "RemoveNoteAttachment", noteId: note.id, attachmentId: attachment.id })).note.attachments).toEqual([]);
    expect(await foreman.assistantNotes({ type: "DeleteNote", noteId: note.id })).toEqual({ deleted: true });
    expect(await foreman.assistantNotes({ type: "ListNotes", limit: 20 })).toEqual({ notes: [], total: 0 });
  });
  it("rejects with the zone's reason for a file whose contents aren't its type", async () => {
    const foreman = await factory();
    const { note } = await foreman.assistantNotes({ type: "CreateNote", title: "t", body: "" });
    await expect(foreman.assistantNotes({ type: "AddNoteAttachment", noteId: note.id, name: "x.png", mimeType: "image/png", data: Buffer.from("not a png").toString("base64") })).rejects.toThrow(
      "x.png isn't a image/png file: its contents don't match that type.",
    );
  });
  it("tells a zone's refusal (no such note) apart from an Assistant that isn't running", async () => {
    const dataDir = join(realpathSync(mkdtempSync(join(tmpdir(), "sf-notes-review-"))), "assistant");
    const assistant = new ProcessAssistant({ dataDir, forbiddenDirs: [], env: { PATH: process.env.PATH ?? "" } });
    closers.push(() => assistant.stop());
    const missing = await assistant.notes({ type: "ReadNoteAttachment", noteId: "gone", attachmentId: "a1" }).catch((error: unknown) => error);
    expect(isNoteRefusal(missing)).toBe(true);
    await assistant.stop();
    const stopped = await assistant.notes({ type: "GetNote", noteId: "gone" }).catch((error: unknown) => error);
    expect(stopped).toEqual(new Error("The Assistant has been stopped."));
    expect(isNoteRefusal(stopped)).toBe(false);
  });
});
