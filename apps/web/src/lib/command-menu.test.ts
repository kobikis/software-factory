import type { InboxItem } from "@software-factory/foreman";
import { describe, expect, it } from "vitest";
import { decideRowLabel, menuInboxItems } from "./command-menu";

function item(id: string, openedAt: string, kind: InboxItem["kind"] = "CreateRepo"): InboxItem {
  return {
    id,
    kind,
    openedAt,
    title: `Item ${id}`,
    orderId: "order-1",
  } as InboxItem;
}

// Newest first: c, b, a.
const INBOX = [item("a", "2026-12-04T10:00:00Z"), item("c", "2026-12-04T12:00:00Z"), item("b", "2026-12-04T11:00:00Z")];

describe("the Inbox items the command menu acts on", () => {
  it("away from the Inbox: the most recent item, which is also the next one to see", () => {
    const { current, next } = menuInboxItems(INBOX, {
      pathname: "/",
      item: null,
    });
    expect(current?.id).toBe("c");
    expect(next?.id).toBe("c");
  });

  it("on the Inbox: the selected item, and the one after it", () => {
    const { current, next } = menuInboxItems(INBOX, {
      pathname: "/inbox",
      item: "b",
    });
    expect(current?.id).toBe("b");
    expect(next?.id).toBe("a");
  });

  it("on the Inbox with nothing named: the first item is selected, as the Inbox shows", () => {
    const { current, next } = menuInboxItems(INBOX, {
      pathname: "/inbox",
      item: null,
    });
    expect(current?.id).toBe("c");
    expect(next?.id).toBe("b");
  });

  it("no next item after the last, and the most recent one when the selected item has left the Inbox", () => {
    expect(menuInboxItems(INBOX, { pathname: "/inbox", item: "a" }).next).toBeUndefined();
    expect(menuInboxItems(INBOX, { pathname: "/inbox", item: "gone" }).current?.id).toBe("c");
  });

  it("nothing when the Inbox is empty", () => {
    expect(menuInboxItems([], { pathname: "/", item: null })).toEqual({
      current: undefined,
      next: undefined,
    });
  });
});

describe("the menu's decision row", () => {
  it("names the item's own approve-type decision, or Answer, and its kind", () => {
    expect(decideRowLabel(item("a", "2026-12-04T10:00:00Z", "CreateRepo"))).toBe("Create: New repo");
    expect(decideRowLabel(item("a", "2026-12-04T10:00:00Z", "SpecGate"))).toBe("Approve: Spec Gate");
    expect(decideRowLabel(item("a", "2026-12-04T10:00:00Z", "Question"))).toBe("Answer: Question");
  });
});
