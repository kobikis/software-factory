import { createForeman } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { isNoteRefusal } from "../protocol.ts";
import { FakeAssistantContainers } from "./fake-containers.ts";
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
  const foreman = Object.assign(createForeman({ ...createFakePorts(), assistant }, { reconcileEveryMs: 0 }), { assistant });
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
    const { assistant } = await factory();
    const missing = await assistant.notes({ type: "ReadNoteAttachment", noteId: "gone", attachmentId: "a1" }).catch((error: unknown) => error);
    expect(isNoteRefusal(missing)).toBe(true);
    await assistant.stop();
    const stopped = await assistant.notes({ type: "GetNote", noteId: "gone" }).catch((error: unknown) => error);
    expect(stopped).toEqual(new Error("The Assistant has been stopped."));
    expect(isNoteRefusal(stopped)).toBe(false);
  });
});

/**
 * An Assistant's image built from other code than the factory's, standing in for the image's entry point: it
 * says it is ready, then answers each message with `answer` (a JavaScript expression of the message `m`), or never.
 */
function imageCode(answer?: string): string {
  const file = join(mkdtempSync(join(tmpdir(), "sf-other-zone-")), "main.mjs");
  writeFileSync(
    file,
    [
      "let first = true, buffered = '';",
      "const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n');",
      "process.stdin.setEncoding('utf8');",
      "process.stdin.on('data', (chunk) => {",
      "  buffered += chunk;",
      "  for (let end; (end = buffered.indexOf('\\n')) !== -1; ) {",
      "    const line = buffered.slice(0, end);",
      "    buffered = buffered.slice(end + 1);",
      "    if (first) { first = false; send({ type: 'Ready', pid: process.pid, cwd: process.cwd(), runtime: 'canned' }); continue; }",
      "    const m = JSON.parse(line);",
      answer === undefined ? "" : `    const reply = ${answer}; if (reply) send(reply);`,
      "  }",
      "});",
    ].join("\n"),
  );
  return file;
}

function inContainerRunning(entry: string, options: { noteRequestTimeoutMs?: number } = {}) {
  const dataDir = join(realpathSync(mkdtempSync(join(tmpdir(), "sf-notes-image-"))), "assistant");
  const assistant = new ProcessAssistant({
    dataDir,
    forbiddenDirs: [],
    env: { PATH: process.env.PATH ?? "", ASSISTANT_ISOLATION: "docker" },
    containers: new FakeAssistantContainers({ entry }),
    ...options,
  });
  closers.push(() => assistant.stop());
  return assistant;
}

describe("a note request an Assistant's older image can't do", () => {
  it("fails at once when the Assistant says it didn't understand it, naming the likely cause", async () => {
    const assistant = inContainerRunning(imageCode("m.requestId && { type: 'RequestNotUnderstood', requestId: m.requestId, requestType: m.type }"));
    const failure = await assistant.notes({ type: "CreateNote", title: "Alcohol form", body: "" }).catch((error: unknown) => error);
    expect(failure).toEqual(new Error("The Assistant didn't understand this request (CreateNote): its image is probably older than the factory's code. Rebuild it with `make assistant-image`, then restart."));
    expect(isNoteRefusal(failure)).toBe(false);
    // Any request waiting on an answer is failed the same way.
    await expect(assistant.listMemory({ limit: 5 })).rejects.toThrow("The Assistant didn't understand this request (ListMemory)");
  });

  it("fails after a bounded wait when no answer comes, as an image from before that answer would", async () => {
    const assistant = inContainerRunning(imageCode(), { noteRequestTimeoutMs: 200 });
    const failure = await assistant.notes({ type: "ListNotes", limit: 20 }).catch((error: unknown) => error);
    expect(failure).toEqual(new Error("The Assistant didn't answer the note request in time."));
    expect(isNoteRefusal(failure)).toBe(false);
  });
});
