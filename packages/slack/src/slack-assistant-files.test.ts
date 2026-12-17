import { CANT_LISTEN_REPLY, createForeman, type AssistantNoteRequest } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { describe, expect, it, vi } from "vitest";
import { createFakeSlack } from "./fakes.ts";
import { SLACK_FILES_SCOPE_MISSING } from "./render.ts";

// `note` messages save an Assistant note; files on a message reach the Assistant; files:read (#237).

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 4, 5]);
const M4A = Uint8Array.from([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70]);
const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");

async function setup({ filesReadable = true } = {}) {
  const ports = createFakePorts({ now: new Date("2026-12-17T12:05:00Z") });
  const saved: AssistantNoteRequest[] = [];
  // The note port as the zone answers it (packages/assistant/src/zone/notes.ts): a created note, then that note with its file.
  Object.assign(ports.assistant, {
    async notes(request: AssistantNoteRequest) {
      saved.push(request);
      const title = request.type === "CreateNote" ? request.title : "";
      return { note: { id: "note-1", title, body: "", createdAt: "2026-12-17T12:05:00Z", updatedAt: "2026-12-17T12:05:00Z", attachments: [] } };
    },
  });
  const foreman = createForeman(ports, { reconcileEveryMs: 0 });
  await foreman.ready();
  const slack = createFakeSlack({ foreman, factoryChannel: "CFACTORY", ownerUserId: "UOWNER", filesReadable, now: () => new Date(2026, 11, 17, 14, 5) });
  const replies = () => slack.messages().map((message) => message.text);
  return { ports, slack, saved, replies };
}

let nextTs = 1_700_400_000;
/** A DM from the owner, as Slack sends it: with files, a `file_share` message carrying each file's id, name, type and size. */
function dm(text: string, files: readonly { id: string; name: string; mimetype: string; size: number }[] = []) {
  nextTs += 1;
  const at = `${nextTs}.000100`;
  const event = { type: "message", channel_type: "im", user: "UOWNER", text, channel: "DOWNER", ts: at, event_ts: at, ...(files.length > 0 && { subtype: "file_share", files }) };
  return { type: "event_callback", team_id: "T1", api_app_id: "A1", event_id: `Ev${at}`, event_time: 1_700_000_000, event };
}

describe("a Slack message to the Assistant that starts with note", () => {
  it("saves a note with its file, replies Saved note, and starts no Task", async () => {
    const { ports, slack, saved, replies } = await setup();
    const file = slack.shareFile({ name: "ticket.png", mimeType: "image/png", bytes: PNG });

    await slack.receive(dm("note Parking ticket\nDue on the 20th", [file]));

    await vi.waitFor(() => expect(replies()).toEqual(["Saved note: Parking ticket"]));
    expect(saved).toEqual([
      { type: "CreateNote", title: "Parking ticket", body: "Parking ticket\nDue on the 20th" },
      { type: "AddNoteAttachment", noteId: "note-1", name: "ticket.png", mimeType: "image/png", data: base64(PNG) },
    ]);
    expect(ports.assistant.tasks).toEqual([]);
  });

  it("cuts the title at 80 characters and keeps the whole text in the body", async () => {
    const { saved, slack, replies } = await setup();
    const words = `Kitchen renovation: ${"tiles, ".repeat(20)}`.trim();

    await slack.receive(dm(`note ${words}\nAsk Dana about grout`));

    await vi.waitFor(() => expect(replies()).toEqual([`Saved note: ${words.slice(0, 80)}`]));
    expect(saved).toEqual([{ type: "CreateNote", title: words.slice(0, 80), body: `${words}\nAsk Dana about grout` }]);
  });

  it("titles a note with a file and no text by where and when it came", async () => {
    const { ports, saved, slack, replies } = await setup();
    const file = slack.shareFile({ name: "memo.m4a", mimeType: "audio/mp4", bytes: M4A });

    await slack.receive(dm("note", [file]));

    await vi.waitFor(() => expect(replies()).toEqual(["Saved note: Note from Slack, 17 Dec 2026 14:05"]));
    expect(saved).toEqual([
      { type: "CreateNote", title: "Note from Slack, 17 Dec 2026 14:05", body: "" },
      { type: "AddNoteAttachment", noteId: "note-1", name: "memo.m4a", mimeType: "audio/mp4", data: base64(M4A) },
    ]);
    expect(ports.assistant.tasks).toEqual([]);
  });

  it("saves a note from a mention too, and only the owner can", async () => {
    const { ports, saved, slack, replies } = await setup();
    nextTs += 1;
    const at = `${nextTs}.000100`;
    const mention = (user: string) => ({
      type: "event_callback",
      team_id: "T1",
      api_app_id: "A1",
      event_id: `Ev${at}${user}`,
      event_time: 1_700_000_000,
      event: { type: "app_mention", user, text: `<@${slack.botUserId}> note Wi-Fi password`, ts: at, event_ts: at, channel: "CWORK" },
    });

    await slack.receive(mention("UCOLLEAGUE"));
    await slack.receive(mention("UOWNER"));

    await vi.waitFor(() => expect(replies().at(-1)).toBe("Saved note: Wi-Fi password"));
    expect(saved).toEqual([{ type: "CreateNote", title: "Wi-Fi password", body: "Wi-Fi password" }]);
    expect(ports.assistant.tasks).toEqual([]);
  });
});

describe("files on an ordinary Slack message to the Assistant", () => {
  it("start a Task carrying them, so the image reaches the Assistant", async () => {
    const { ports, slack } = await setup();
    const file = slack.shareFile({ name: "ticket.png", mimeType: "image/png", bytes: PNG });

    await slack.receive(dm("When is this due?", [file]));

    await vi.waitFor(() =>
      expect(ports.assistant.tasks).toEqual([
        { taskId: expect.any(String), text: "When is this due?", attachments: [{ name: "ticket.png", mimeType: "image/png", data: base64(PNG) }] },
      ]),
    );
  });

  it("answers an audio clip with no text with the can't-listen reply, and starts no Task", async () => {
    const { ports, slack, replies } = await setup();
    const file = slack.shareFile({ name: "memo.m4a", mimeType: "audio/mp4", bytes: M4A });

    await slack.receive(dm("", [file]));

    await vi.waitFor(() => expect(replies()).toEqual([CANT_LISTEN_REPLY]));
    expect(replies()).toEqual(["I can't listen to audio yet, so send it as text, or save it with `note`."]);
    expect(ports.assistant.tasks).toEqual([]);
  });

  it("refuses a file over 25 MB without reading it, and starts no Task", async () => {
    const { ports, slack, replies } = await setup();
    const file = slack.shareFile({ name: "video.mp4", mimeType: "video/mp4", bytes: PNG, size: 26 * 1024 * 1024 });

    await slack.receive(dm("What's in this video?", [file]));

    await vi.waitFor(() => expect(replies()).toEqual(["video.mp4 is too large: an attachment can be at most 25 MB."]));
    expect(ports.assistant.tasks).toEqual([]);
    expect(slack.fileReads()).toEqual([]);
  });
});

describe("files while the Slack app lacks files:read", () => {
  it("get the reinstall reply: no Task starts and no note is saved", async () => {
    const { ports, saved, slack, replies } = await setup({ filesReadable: false });
    const image = slack.shareFile({ name: "ticket.png", mimeType: "image/png", bytes: PNG });

    await slack.receive(dm("When is this due?", [image]));
    await slack.receive(dm("note Parking ticket", [image]));

    await vi.waitFor(() => expect(replies()).toHaveLength(2));
    expect(replies()).toEqual([SLACK_FILES_SCOPE_MISSING, SLACK_FILES_SCOPE_MISSING]);
    expect(SLACK_FILES_SCOPE_MISSING).toContain("reinstalled with the files:read scope");
    expect(ports.assistant.tasks).toEqual([]);
    expect(saved).toEqual([]);
  });

  it("leave a message without files as it was", async () => {
    const { ports, slack } = await setup({ filesReadable: false });

    await slack.receive(dm("What's new in Node 26?"));

    await vi.waitFor(() => expect(ports.assistant.tasks).toEqual([{ taskId: expect.any(String), text: "What's new in Node 26?" }]));
    expect(slack.fileReads()).toEqual([]);
  });
});
