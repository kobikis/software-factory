import { describe, expect, it } from "vitest";
import { chatAttachmentProblem } from "./chat-attachments";

const base64 = (bytes: Uint8Array | string) => Buffer.from(bytes).toString("base64");
const ask = (file: { name: string; mimeType: string; data: string }) => ({ type: "StartAssistantTask", text: "Look", from: "ui", attachments: [file] });

describe("the web chat's files, checked on the server before the Assistant sees them", () => {
  it("takes an image whose contents are an image", () => {
    expect(chatAttachmentProblem(ask({ name: "boiler.png", mimeType: "image/png", data: base64(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) }))).toBeUndefined();
  });

  it("refuses a file over 25 MB", () => {
    expect(chatAttachmentProblem(ask({ name: "long.mp3", mimeType: "audio/mpeg", data: base64(new Uint8Array(25 * 1024 * 1024 + 1)) }))).toEqual({
      error: "long.mp3 is too large: an attachment can be at most 25 MB.",
      status: 413,
    });
  });

  it("refuses a type it doesn't take", () => {
    expect(chatAttachmentProblem(ask({ name: "notes.pdf", mimeType: "application/pdf", data: base64("%PDF") }))).toEqual({
      error: expect.stringMatching(/^notes\.pdf is an unsupported type \(application\/pdf\)\. Accepted types: image\/png/),
      status: 415,
    });
  });

  it("refuses a file whose leading bytes aren't its type's", () => {
    expect(chatAttachmentProblem(ask({ name: "fake.png", mimeType: "image/png", data: base64("OggS") }))).toEqual({
      error: "fake.png isn't a image/png file: its contents don't match that type.",
      status: 415,
    });
  });
});

describe("the status a refused file gets, from the check itself and not its wording", () => {
  it("gives an unsupported type 415 even when its name says it's too large", () => {
    expect(chatAttachmentProblem(ask({ name: "too large.pdf", mimeType: "application/pdf", data: base64("%PDF") }))?.status).toBe(415);
  });

  it("refuses a name longer than the Assistant takes, as the Foreman and the zone do", () => {
    expect(chatAttachmentProblem(ask({ name: `${"a".repeat(252)}.png`, mimeType: "image/png", data: base64("x") }))).toEqual({
      error: `${"a".repeat(40)}… has too long a name: an attachment's name can be at most 255 characters.`,
      status: 422,
    });
  });

  it("refuses files that are each under 25 MB but over it together, since one message's body can't carry more", () => {
    const png = (name: string) => ({ name, mimeType: "image/png", data: base64(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Uint8Array(13 * 1024 * 1024)])) });
    expect(chatAttachmentProblem({ type: "StartAssistantTask", text: "Look", from: "ui", attachments: [png("a.png"), png("b.png")] })).toEqual({
      error: "The files on one message can be at most 25 MB together.",
      status: 413,
    });
  });

  it("refuses more than 10 files on one message", () => {
    const png = (name: string) => ({ name, mimeType: "image/png", data: base64(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) });
    expect(chatAttachmentProblem({ type: "StartAssistantTask", text: "Look", from: "ui", attachments: Array.from({ length: 11 }, (_, index) => png(`${index}.png`)) })).toEqual({
      error: "A message can carry at most 10 files.",
      status: 413,
    });
  });
});
