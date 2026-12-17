import { describe, expect, it } from "vitest";
import { parseChatNote } from "./chat-notes.ts";

// 16 December 2026, 14:05 on the Mac's own clock, whatever its time zone.
const NOW = new Date(2026, 11, 16, 14, 5);

describe("a chat message that saves an Assistant note", () => {
  it("is one when its trimmed text starts with the word note, in any case", () => {
    expect(parseChatNote("  note Passport number\nAB123", "Telegram", NOW)).toEqual({ title: "Passport number", body: "Passport number\nAB123" });
    expect(parseChatNote("NOTE kitchen", "Telegram", NOW)?.title).toBe("kitchen");
    expect(parseChatNote("Note\tkitchen", "Slack", NOW)?.title).toBe("kitchen");
  });

  it("isn't one when note is only the start of a word, or not the first word", () => {
    expect(parseChatNote("notebook prices?", "Telegram", NOW)).toBeUndefined();
    expect(parseChatNote("notes", "Telegram", NOW)).toBeUndefined();
    expect(parseChatNote("a note about Friday", "Telegram", NOW)).toBeUndefined();
    expect(parseChatNote("", "Telegram", NOW)).toBeUndefined();
  });

  it("is titled by the first non-empty line, cut at 80 characters, and keeps every word in its body", () => {
    const long = "x".repeat(100);
    expect(parseChatNote(`note\n\n  ${long}\nsecond line`, "Telegram", NOW)).toEqual({ title: "x".repeat(80), body: `${long}\nsecond line` });
  });

  it("is titled by where and when it came, with no text after note", () => {
    expect(parseChatNote("note", "Telegram", NOW)).toEqual({ title: "Note from Telegram, 16 Dec 2026 14:05", body: "" });
    expect(parseChatNote(" Note \n ", "Slack", new Date(2026, 0, 3, 9, 7))).toEqual({ title: "Note from Slack, 3 Jan 2026 09:07", body: "" });
  });
});
