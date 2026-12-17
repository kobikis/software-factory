import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { FromAssistant } from "../protocol.ts";
import { createAssistant } from "./assistant.ts";
import { CannedResearchRuntime } from "./canned-runtime.ts";
import { InMemoryAssistantMemory, listMemory, recall } from "./memory.ts";
import type { AssistantRuntime, TaskAttachment } from "./runtime.ts";

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const OGG = Uint8Array.from([...Buffer.from("OggS"), 0, 2, 0, 0]);
const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
const photo = { name: "boiler.png", mimeType: "image/png", data: base64(PNG) };
const memo = { name: "memo.ogg", mimeType: "audio/ogg", data: base64(OGG) };

function zoneWith(runtime: AssistantRuntime = new CannedResearchRuntime()) {
  const dir = join(mkdtempSync(join(tmpdir(), "sf-chat-files-")), "chat-attachments");
  const memory = new InMemoryAssistantMemory();
  const sent: FromAssistant[] = [];
  const zone = createAssistant({ runtime, memory, chatAttachmentsDir: dir, now: () => new Date("2026-12-17T10:00:00Z"), send: (message) => sent.push(message) });
  const filesLeft = () => (existsSync(dir) ? readdirSync(dir, { recursive: true }) : []);
  return { zone, memory, sent, dir, filesLeft };
}

/** A runtime that notes what reached it, and which files were on disk while it worked. */
function watchingRuntime(dir: string, fail = false) {
  const seen: { attachments: readonly TaskAttachment[]; onDisk: string[] } = { attachments: [], onDisk: [] };
  const runtime: AssistantRuntime = {
    async research(_text, _reportCost, _lookups, attachments = []) {
      seen.attachments = attachments;
      seen.onDisk = existsSync(dir) ? (readdirSync(dir, { recursive: true }) as string[]) : [];
      if (fail) throw new Error("The model is down.");
      return "Done.";
    },
  };
  return { runtime, seen };
}

describe("a chat message's files on a Task", () => {
  it("hands a chat image to the runtime as an image and an audio file by name", async () => {
    const { zone, sent } = zoneWith();

    await zone.handle({ type: "StartTask", taskId: "t1", text: "What is this?", attachments: [photo, memo] });

    expect(sent.at(-1)).toEqual({
      type: "Answered",
      taskId: "t1",
      result: expect.stringMatching(/Attachments received: boiler\.png \(image, 12 bytes\), memo\.ogg \(audio, no bytes\)\.$/),
    });
  });

  it.each([
    ["succeeds", false],
    ["fails", true],
  ])("keeps the files only while the Task runs, and deletes them when it %s", async (_ending, fail) => {
    const dir = join(mkdtempSync(join(tmpdir(), "sf-chat-files-")), "chat-attachments");
    const { runtime, seen } = watchingRuntime(dir, fail);
    const sent: FromAssistant[] = [];
    const zone = createAssistant({ runtime, memory: new InMemoryAssistantMemory(), chatAttachmentsDir: dir, now: () => new Date(), send: (message) => sent.push(message) });

    await zone.handle({ type: "StartTask", taskId: "t1", text: "Look", attachments: [photo, memo] });

    expect(seen.onDisk.filter((path) => path.includes("."))).toHaveLength(2);
    expect(seen.attachments.map(({ name, kind }) => [name, kind])).toEqual([["boiler.png", "image"], ["memo.ogg", "audio"]]);
    expect(sent.at(-1)?.type).toBe(fail ? "Failed" : "Answered");
    expect(existsSync(dir) ? readdirSync(dir, { recursive: true }) : []).toEqual([]);
  });

  it("remembers the files' names only, and the memory review and memory_recall show them", async () => {
    const { zone, memory, filesLeft } = zoneWith();

    await zone.handle({ type: "StartTask", taskId: "t1", text: "What is this?", attachments: [photo, memo] });

    const [remembered] = await memory.tasks();
    expect(remembered?.attachments).toEqual(["boiler.png", "memo.ogg"]);
    expect(JSON.stringify(remembered)).not.toContain(photo.data);
    const { entries } = await listMemory(memory, { search: "boiler", limit: 10 });
    expect(entries.map((entry) => entry.attachments)).toEqual([["boiler.png", "memo.ogg"]]);
    expect((await recall(memory, "boiler")).map((task) => task.attachments)).toEqual([["boiler.png", "memo.ogg"]]);
    expect(filesLeft()).toEqual([]);
  });

  it.each([
    [{ name: "huge.png", mimeType: "image/png", data: base64(new Uint8Array(25 * 1024 * 1024 + 1)) }, "huge.png is too large: an attachment can be at most 25 MB."],
    [{ name: "notes.pdf", mimeType: "application/pdf", data: base64(Buffer.from("%PDF-1.7")) }, "notes.pdf is an unsupported type (application/pdf)."],
    [{ name: "fake.png", mimeType: "image/png", data: base64(OGG) }, "fake.png isn't a image/png file: its contents don't match that type."],
  ])("refuses %o and starts no research", async (file, reason) => {
    const { runtime, seen } = watchingRuntime("/nonexistent");
    const sent: FromAssistant[] = [];
    const zone = createAssistant({ runtime, memory: new InMemoryAssistantMemory(), now: () => new Date(), send: (message) => sent.push(message) });

    await zone.handle({ type: "StartTask", taskId: "t1", text: "Look", attachments: [file] });

    expect(sent).toEqual([{ type: "Failed", taskId: "t1", reason: expect.stringContaining(reason) }]);
    expect(seen.attachments).toEqual([]);
  });
});
