import { LIST_ITEM_MAX_LENGTH, LIST_ITEMS_MAX, LIST_KEY_MAX_LENGTH, LIST_LINES_PER_ANSWER, LIST_NAME_MAX_LENGTH, LISTS_MAX } from "@software-factory/foreman";
import { describe, expect, it } from "vitest";
import * as zone from "./protocol.ts";
import { LIST_INSTRUCTIONS } from "./zone/list-instructions.ts";

// The Assistant's process imports no package, so the zone keeps its own copy
// of the list limits (spec #273); these hold the copies the same.
describe("the zone's list limits", () => {
  it("are the factory's", () => {
    expect([zone.LISTS_MAX, zone.LIST_ITEMS_MAX, zone.LIST_ITEM_MAX_LENGTH, zone.LIST_KEY_MAX_LENGTH, zone.LIST_NAME_MAX_LENGTH]).toEqual([
      LISTS_MAX,
      LIST_ITEMS_MAX,
      LIST_ITEM_MAX_LENGTH,
      LIST_KEY_MAX_LENGTH,
      LIST_NAME_MAX_LENGTH,
    ]);
  });

  it("are what the model is told", () => {
    expect(LIST_INSTRUCTIONS).toContain(`at most ${LIST_LINES_PER_ANSWER} per answer`);
    expect(LIST_INSTRUCTIONS).toContain(`a name or key at most ${LIST_KEY_MAX_LENGTH} characters, an item at most ${LIST_ITEM_MAX_LENGTH}`);
  });
});
