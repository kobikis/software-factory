import type { InboxItem } from "@software-factory/foreman";
import { describe, expect, it } from "vitest";
import { commandToast, inboxToast, resolvedElsewhereToast } from "./toasts";

describe("the toast for a command sent from the UI", () => {
  it("says what was done when the Foreman accepts it", () => {
    expect(commandToast({ type: "StartOrder", request: "Add dark mode", targetRepo: "kobikis/app" }, { ok: true, orderId: "o1" })).toEqual({
      kind: "success",
      title: "Order started",
    });
    expect(commandToast({ type: "UpdateSettings", settings: {}, from: "ui" }, { ok: true })).toEqual({ kind: "success", title: "Settings saved" });
  });

  it("says what failed and why when the Foreman refuses it", () => {
    expect(commandToast({ type: "AbandonOrder", orderId: "o1", from: "ui" }, { ok: false, error: "No such Order." })).toEqual({
      kind: "error",
      title: "Couldn't abandon the Order",
      description: "No such Order.",
    });
  });
});

describe("the toast for the selected item resolved on another Surface", () => {
  const item = { id: "i1", kind: "OrderCap", orderId: "o1", title: "Continue Dark mode?" } as InboxItem;

  it("says where and how it ended, in the kind's own words", () => {
    expect(resolvedElsewhereToast({ ...item, resolution: { outcome: "Rejected", at: "", from: "slack" } })).toEqual({
      kind: "info",
      title: "Resolved in Slack: Stopped",
    });
  });

  it("says when the factory withdrew it", () => {
    expect(resolvedElsewhereToast({ ...item, resolution: { outcome: "Withdrawn", at: "" } })).toEqual({ kind: "info", title: "Withdrawn" });
  });
});

describe("the toast for a new Inbox item", () => {
  it("names the kind of item, not its title, which the Inbox shows", () => {
    const item = { id: "i1", kind: "SpecGate", orderId: "o1", title: "Approve the spec: Dark mode" } as InboxItem;
    expect(inboxToast(item)).toEqual({ kind: "info", title: "New in the Inbox: Spec Gate" });
  });
});
