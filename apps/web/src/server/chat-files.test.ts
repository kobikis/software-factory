import { describe, expect, it } from "vitest";
import { chatFileProblem } from "./chat-files";

const base64 = (bytes: Uint8Array | string) => Buffer.from(bytes).toString("base64");
const ask = (file: { name: string; mimeType: string; data: string }) => ({ type: "StartAssistantTask", text: "Look", from: "ui", attachments: [file] });

describe("the web chat's files, checked on the server before the Assistant sees them", () => {
  it("takes an image whose contents are an image", () => {
    expect(chatFileProblem(ask({ name: "boiler.png", mimeType: "image/png", data: base64(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) }))).toBeUndefined();
  });

  it("refuses a file over 25 MB", () => {
    expect(chatFileProblem(ask({ name: "long.mp3", mimeType: "audio/mpeg", data: base64(new Uint8Array(25 * 1024 * 1024 + 1)) }))).toEqual({
      error: "long.mp3 is too large: an attachment can be at most 25 MB.",
      status: 413,
    });
  });

  it("refuses a type it doesn't take", () => {
    expect(chatFileProblem(ask({ name: "notes.pdf", mimeType: "application/pdf", data: base64("%PDF") }))).toEqual({
      error: expect.stringMatching(/^notes\.pdf is an unsupported type \(application\/pdf\)\. Accepted types: image\/png/),
      status: 415,
    });
  });

  it("refuses a file whose leading bytes aren't its type's", () => {
    expect(chatFileProblem(ask({ name: "fake.png", mimeType: "image/png", data: base64("OggS") }))).toEqual({
      error: "fake.png isn't a image/png file: its contents don't match that type.",
      status: 415,
    });
  });
});
