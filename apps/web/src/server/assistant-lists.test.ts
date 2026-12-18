import { describe, expect, it } from "vitest";
import { listChangeOf } from "./assistant-lists";

describe("a list change from the Notes tab", () => {
  it.each([
    [{ type: "toggle", itemId: "a1" }, { type: "toggle", itemId: "a1" }],
    [{ type: "add", items: "milk, bub: 0521" }, { type: "add", items: [{ text: "milk" }, { key: "bub", value: "0521" }] }],
    [{ type: "edit", itemId: "a1", key: "Bub", value: "054" }, { type: "edit", itemId: "a1", key: "Bub", value: "054" }],
    [{ type: "move", itemId: "a1", to: 0 }, { type: "move", itemId: "a1", to: 0 }],
    [{ type: "clear" }, { type: "clear" }],
  ])("reads %j", (sent, change) => {
    expect(listChangeOf(sent)).toEqual(change);
  });

  it.each([null, "toggle", { type: "toggle" }, { type: "add", items: " , " }, { type: "move", itemId: "a", to: -1 }, { type: "edit", itemId: "a", text: 3 }, { type: "rename" }])("refuses %j", (sent) => {
    expect(listChangeOf(sent)).toBeUndefined();
  });
});
