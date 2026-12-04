import { describe, expect, it } from "vitest";
import { INBOX_KEYS, inboxKeyAction, type KeyPress } from "./inbox-keys";

const press = (key: string, fields: Partial<KeyPress> = {}): KeyPress => ({ key, target: { tagName: "BODY", isContentEditable: false }, ...fields });

describe("the Inbox's keys", () => {
  it("maps J and K to moving through the list, Enter to the detail, and A, R and E to acting", () => {
    expect(inboxKeyAction(press("j"))).toBe("next");
    expect(inboxKeyAction(press("k"))).toBe("previous");
    expect(inboxKeyAction(press("Enter"))).toBe("openDetail");
    expect(inboxKeyAction(press("a"))).toBe("approve");
    expect(inboxKeyAction(press("r"))).toBe("reject");
    expect(inboxKeyAction(press("e"))).toBe("answer");
  });

  it("takes capitals too, as with Caps Lock on", () => {
    expect(inboxKeyAction(press("J"))).toBe("next");
    expect(inboxKeyAction(press("A"))).toBe("approve");
  });

  it("ignores every key while typing in a field", () => {
    for (const tagName of ["INPUT", "TEXTAREA", "SELECT"]) {
      expect(inboxKeyAction(press("a", { target: { tagName, isContentEditable: false } }))).toBeUndefined();
    }
    expect(inboxKeyAction(press("r", { target: { tagName: "DIV", isContentEditable: true } }))).toBeUndefined();
  });

  it("leaves Enter to the button or link that has focus, so it still presses it", () => {
    expect(inboxKeyAction(press("Enter", { target: { tagName: "BUTTON", isContentEditable: false } }))).toBeUndefined();
    expect(inboxKeyAction(press("Enter", { target: { tagName: "A", isContentEditable: false } }))).toBeUndefined();
    expect(inboxKeyAction(press("a", { target: { tagName: "BUTTON", isContentEditable: false } }))).toBe("approve");
  });

  it("ignores a key held with Ctrl, Cmd or Alt, and a repeat from holding it down", () => {
    expect(inboxKeyAction(press("a", { metaKey: true }))).toBeUndefined();
    expect(inboxKeyAction(press("a", { ctrlKey: true }))).toBeUndefined();
    expect(inboxKeyAction(press("a", { altKey: true }))).toBeUndefined();
    expect(inboxKeyAction(press("a", { repeat: true }))).toBeUndefined();
  });

  it("ignores every key while a dialog is open, such as New Order or the command menu", () => {
    expect(inboxKeyAction(press("a", { dialogOpen: true }))).toBeUndefined();
    expect(inboxKeyAction(press("j", { dialogOpen: true }))).toBeUndefined();
  });

  it("ignores other keys", () => {
    expect(inboxKeyAction(press("x"))).toBeUndefined();
  });

  it("lists each key with what it does, for hints", () => {
    expect(INBOX_KEYS.map(({ key, label }) => `${key}: ${label}`)).toEqual([
      "J: Next item",
      "K: Previous item",
      "Enter: Go to the item's detail",
      "A: Approve (the item's approve-type decision)",
      "R: Reject, with a comment",
      "E: Answer",
    ]);
  });
});
