import type { AssistantNoteAnswer, AssistantNoteAttachment, AssistantNoteRequest } from "@software-factory/foreman";
import { NoteRefusal } from "@software-factory/assistant/protocol";
import { describe, expect, it } from "vitest";
import { addAttachment, attachmentResponse } from "./assistant-notes";

const MP3 = Buffer.concat([Buffer.from("ID3"), Buffer.from(Array.from({ length: 97 }, (_, index) => index))]);
const voice: AssistantNoteAttachment = { id: "a1", name: "voice.mp3", kind: "audio", mimeType: "audio/mpeg", size: MP3.length, caption: "" };

/** The zone, as the Foreman hands its answers on: one note with one audio file. */
function zone() {
  const asked: AssistantNoteRequest[] = [];
  const ask = async <R extends AssistantNoteRequest>(request: R): Promise<AssistantNoteAnswer<R>> => {
    asked.push(request);
    if (request.type === "ReadNoteAttachment") return { attachment: voice, data: MP3.toString("base64") } as unknown as AssistantNoteAnswer<R>;
    return { note: { id: "n1", title: "t", body: "", createdAt: "", updatedAt: "", attachments: [voice] } } as unknown as AssistantNoteAnswer<R>;
  };
  return { ask, asked };
}

const get = (headers: Record<string, string> = {}) => new Request("http://factory/api/assistant/notes/n1/attachments/a1", { headers });

describe("an attachment's bytes", () => {
  it("come whole with the file's MIME type, saying ranges may be asked for", async () => {
    const response = await attachmentResponse(get(), zone().ask, "n1", "a1");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("audio/mpeg");
    expect(response.headers.get("accept-ranges")).toBe("bytes");
    expect(Buffer.from(await response.arrayBuffer())).toEqual(MP3);
  });
  it("answer a Range request with 206 and the bytes asked for, so a player can seek", async () => {
    const response = await attachmentResponse(get({ range: "bytes=10-19" }), zone().ask, "n1", "a1");
    expect(response.status).toBe(206);
    expect(response.headers.get("content-type")).toBe("audio/mpeg");
    expect(response.headers.get("content-range")).toBe("bytes 10-19/100");
    expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
    const tail = await attachmentResponse(get({ range: "bytes=95-" }), zone().ask, "n1", "a1");
    expect([...new Uint8Array(await tail.arrayBuffer())]).toEqual([92, 93, 94, 95, 96]);
  });
  it("answer a range past the end with 416", async () => {
    const response = await attachmentResponse(get({ range: "bytes=100-" }), zone().ask, "n1", "a1");
    expect(response.status).toBe(416);
    expect(response.headers.get("content-range")).toBe("bytes */100");
  });
  it("answer 404 when the zone has no such note or file", async () => {
    const response = await attachmentResponse(get(), async () => { throw new NoteRefusal("There's no note gone."); }, "gone", "a1");
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ ok: false, error: "There's no note gone." });
  });
  it("answer 503 when the Assistant isn't running, as the other note routes do", async () => {
    const response = await attachmentResponse(get(), async () => { throw new Error("The Assistant has been stopped."); }, "n1", "a1");
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ ok: false, error: "The Assistant has been stopped." });
  });
});

function upload(file: File): Request {
  const form = new FormData();
  form.set("file", file);
  form.set("caption", "my voice");
  return new Request("http://factory/api/assistant/notes/n1/attachments", { method: "POST", body: form });
}

describe("adding an attachment", () => {
  it("passes the file to the zone as base64 with its caption, and answers with the note", async () => {
    const { ask, asked } = zone();
    const response = await addAttachment(upload(new File([MP3], "voice.mp3", { type: "audio/mpeg" })), ask, "n1");
    expect(await response.json()).toMatchObject({ ok: true, note: { id: "n1" } });
    expect(asked).toEqual([
      { type: "AddNoteAttachment", noteId: "n1", name: "voice.mp3", mimeType: "audio/mpeg", data: MP3.toString("base64") },
      { type: "UpdateNote", noteId: "n1", captions: { a1: "my voice" } },
    ]);
  });
  it("refuses a file over 25 MB, saying so, and never passes it on", async () => {
    const { ask, asked } = zone();
    const response = await addAttachment(upload(new File([new Uint8Array(25 * 1024 * 1024 + 1)], "long.mp3", { type: "audio/mpeg" })), ask, "n1");
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ ok: false, error: "long.mp3 is too large: an attachment can be at most 25 MB." });
    expect(asked).toEqual([]);
  });
  it("refuses an unsupported type, listing the accepted ones", async () => {
    const { ask, asked } = zone();
    const response = await addAttachment(upload(new File(["%PDF"], "notes.pdf", { type: "application/pdf" })), ask, "n1");
    expect(response.status).toBe(415);
    expect((await response.json()).error).toBe(
      "notes.pdf is an unsupported type (application/pdf). Accepted types: image/png, image/jpeg, image/gif, image/webp, audio/mpeg, audio/mp4, audio/wav, audio/ogg, video/mp4, video/webm, video/quicktime.",
    );
    expect(asked).toEqual([]);
  });
  it("refuses a file whose contents aren't its type", async () => {
    const { ask, asked } = zone();
    const response = await addAttachment(upload(new File(["hello"], "fake.png", { type: "image/png" })), ask, "n1");
    expect(response.status).toBe(415);
    expect(await response.json()).toEqual({ ok: false, error: "fake.png isn't a image/png file: its contents don't match that type." });
    expect(asked).toEqual([]);
  });
});
