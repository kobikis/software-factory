import { CANT_LISTEN_REPLY, createForeman, type AssistantNoteRequest } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FAKE_TELEGRAM_TOKENS, FakeTelegram } from "./fakes.ts";
import { startTelegramBot, type TelegramBotHandle } from "./telegram-bot.ts";

// `note` messages save an Assistant note; photos and files reach the Assistant (#236).

const OWNER = { id: 4242, username: "kobi_owner", first_name: "Kobi" };
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 4, 5]);
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const OGG = Uint8Array.from([0x4f, 0x67, 0x67, 0x53, 9, 9]);
const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
const MB = 1024 * 1024;

const bots: TelegramBotHandle[] = [];
afterEach(async () => {
  for (const bot of bots.splice(0)) await bot.stop();
});

async function factory() {
  const ports = createFakePorts({ now: new Date("2026-12-16T12:05:00Z") });
  const saved: AssistantNoteRequest[] = [];
  // The note port as the zone answers it (packages/assistant/src/zone/notes.ts): a created note, then that note with its file.
  Object.assign(ports.assistant, {
    async notes(request: AssistantNoteRequest) {
      saved.push(request);
      const title = request.type === "CreateNote" ? request.title : "";
      return { note: { id: "note-1", title, body: "", createdAt: "2026-12-16T12:05:00Z", updatedAt: "2026-12-16T12:05:00Z", attachments: [] } };
    },
  });
  const foreman = createForeman(ports, { reconcileEveryMs: 0 });
  await foreman.ready();
  const telegram = new FakeTelegram();
  bots.push(
    startTelegramBot({
      foreman,
      api: telegram,
      token: FAKE_TELEGRAM_TOKENS.bot,
      retryDelayMs: 0,
      log: () => {},
      owner: () => String(OWNER.id),
      pair: async () => false,
      uiUrl: "https://factory.tail1234.ts.net",
      now: () => new Date(2026, 11, 16, 14, 5),
      albumWaitMs: 20,
    }),
  );
  const toOwner = () => telegram.messages(OWNER.id).map((message) => message.text);
  return { ports, telegram, saved, toOwner };
}

describe("a Telegram message that starts with note", () => {
  it("saves a note with its photo, the largest size, and starts no Task", async () => {
    const { ports, telegram, saved, toOwner } = await factory();

    telegram.file(OWNER, { kind: "photo", bytes: JPEG, caption: "note Parking ticket\nDue on the 20th" });

    await vi.waitFor(() => expect(toOwner()).toEqual(["Saved note: Parking ticket"]));
    expect(saved).toEqual([
      { type: "CreateNote", title: "Parking ticket", body: "Parking ticket\nDue on the 20th" },
      { type: "AddNoteAttachment", noteId: "note-1", name: "photo.jpg", mimeType: "image/jpeg", data: base64(JPEG) },
    ]);
    expect(ports.assistant.tasks).toEqual([]);
  });

  it("cuts the title at 80 characters and keeps the whole text in the body", async () => {
    const { telegram, saved, toOwner } = await factory();
    const words = `Kitchen renovation: ${"tiles, ".repeat(20)}`.trim();

    telegram.message(OWNER, `note ${words}\nAsk Dana about grout`);

    await vi.waitFor(() => expect(toOwner()).toEqual([`Saved note: ${words.slice(0, 80)}`]));
    expect(saved).toEqual([{ type: "CreateNote", title: words.slice(0, 80), body: `${words}\nAsk Dana about grout` }]);
  });

  it("titles a note with files and no text by where and when it came", async () => {
    const { ports, telegram, saved, toOwner } = await factory();

    telegram.file(OWNER, { kind: "voice", bytes: OGG, caption: "note" });

    await vi.waitFor(() => expect(toOwner()).toEqual(["Saved note: Note from Telegram, 16 Dec 2026 14:05"]));
    expect(saved).toEqual([
      { type: "CreateNote", title: "Note from Telegram, 16 Dec 2026 14:05", body: "" },
      { type: "AddNoteAttachment", noteId: "note-1", name: "voice.ogg", mimeType: "audio/ogg", data: base64(OGG) },
    ]);
    expect(ports.assistant.tasks).toEqual([]);
  });

  it("matches NOTE and Note, but notebook is an ordinary request", async () => {
    const { ports, telegram, saved, toOwner } = await factory();

    telegram.message(OWNER, "NOTE Passport AB123");
    telegram.message(OWNER, "Note Wi-Fi password");
    telegram.message(OWNER, "notebook prices this week?");

    await vi.waitFor(() => expect(ports.assistant.tasks).toEqual([{ taskId: expect.any(String), text: "notebook prices this week?" }]));
    await vi.waitFor(() => expect(toOwner()).toEqual(["Saved note: Passport AB123", "Saved note: Wi-Fi password", "Asked the Assistant. It's working on it."]));
    expect(saved.map((request) => request.type)).toEqual(["CreateNote", "CreateNote"]);
  });
});

describe("files sent to the bot", () => {
  it("refuses a file Telegram reports as over 20 MB, pointing to the Notes tab, and saves or starts nothing", async () => {
    const { ports, telegram, saved, toOwner } = await factory();

    telegram.file(OWNER, { kind: "document", bytes: JPEG, name: "scan.jpg", mimeType: "image/jpeg", size: 21 * MB, caption: "note Passport scan" });
    telegram.file(OWNER, { kind: "video", bytes: JPEG, size: 30 * MB, caption: "What's in this video?" });

    const refusal =
      "That file is over 20 MB, more than Telegram lets the factory download. Add it on the Notes tab in the factory UI: https://factory.tail1234.ts.net/assistant?tab=notes";
    await vi.waitFor(() => expect(toOwner()).toEqual([refusal, refusal]));
    expect(saved).toEqual([]);
    expect(ports.assistant.tasks).toEqual([]);
    expect(telegram.calls).not.toContain("getFile");
  });

  it("answers a voice message with no text with the can't-listen reply, and starts no Task", async () => {
    const { ports, telegram, toOwner } = await factory();

    telegram.file(OWNER, { kind: "voice", bytes: OGG });
    telegram.file(OWNER, { kind: "audio", bytes: OGG, mimeType: "audio/ogg", name: "memo.ogg" });

    await vi.waitFor(() => expect(toOwner()).toEqual([CANT_LISTEN_REPLY, CANT_LISTEN_REPLY]));
    expect(ports.assistant.tasks).toEqual([]);
  });

  it("starts a Task with a photo and an ordinary question, and the photo reaches the Assistant", async () => {
    const { ports, telegram, saved, toOwner } = await factory();

    telegram.file(OWNER, { kind: "photo", bytes: JPEG, caption: "When is this due?" });

    await vi.waitFor(() =>
      expect(ports.assistant.tasks).toEqual([
        { taskId: expect.any(String), text: "When is this due?", attachments: [{ name: "photo.jpg", mimeType: "image/jpeg", data: base64(JPEG) }] },
      ]),
    );
    await vi.waitFor(() => expect(toOwner()).toEqual(["Asked the Assistant. It's working on it."]));
    expect(saved).toEqual([]);
  });

  it("refuses a file whose size only getFile tells, when Telegram says it is too big", async () => {
    const { ports, telegram, saved, toOwner } = await factory();

    telegram.file(OWNER, { kind: "document", bytes: JPEG, name: "scan.pdf", size: 25 * MB, sizeUnreported: true, caption: "note Passport scan" });

    await vi.waitFor(() => expect(toOwner()).toEqual([expect.stringContaining("over 20 MB")]));
    expect(toOwner()[0]).toContain("https://factory.tail1234.ts.net/assistant?tab=notes");
    expect(telegram.calls).toContain("getFile");
    expect(saved).toEqual([]);
    expect(ports.assistant.tasks).toEqual([]);
  });
});

describe("several files sent as one message (a Telegram album)", () => {
  it("saves one note holding every file of a note album, and starts no Task", async () => {
    const { ports, telegram, saved, toOwner } = await factory();

    telegram.album(OWNER, [{ kind: "photo", bytes: JPEG }, { kind: "photo", bytes: PNG }, { kind: "document", bytes: OGG, name: "receipt.pdf", mimeType: "application/pdf" }], "note Receipts");

    await vi.waitFor(() => expect(toOwner()).toEqual(["Saved note: Receipts"]));
    expect(saved).toEqual([
      { type: "CreateNote", title: "Receipts", body: "Receipts" },
      { type: "AddNoteAttachment", noteId: "note-1", name: "photo.jpg", mimeType: "image/jpeg", data: base64(JPEG) },
      { type: "AddNoteAttachment", noteId: "note-1", name: "photo.jpg", mimeType: "image/jpeg", data: base64(PNG) },
      { type: "AddNoteAttachment", noteId: "note-1", name: "receipt.pdf", mimeType: "application/pdf", data: base64(OGG) },
    ]);
    expect(ports.assistant.tasks).toEqual([]);
  });

  it("starts one Task carrying every file of an album asked a question", async () => {
    const { ports, telegram, saved, toOwner } = await factory();

    telegram.album(OWNER, [{ kind: "photo", bytes: JPEG }, { kind: "photo", bytes: PNG }], "Which of these is cheaper?");

    await vi.waitFor(() =>
      expect(ports.assistant.tasks).toEqual([
        {
          taskId: expect.any(String),
          text: "Which of these is cheaper?",
          attachments: [
            { name: "photo.jpg", mimeType: "image/jpeg", data: base64(JPEG) },
            { name: "photo.jpg", mimeType: "image/jpeg", data: base64(PNG) },
          ],
        },
      ]),
    );
    await vi.waitFor(() => expect(toOwner()).toEqual(["Asked the Assistant. It's working on it."]));
    expect(saved).toEqual([]);
  });
});
