import { describe, expect, it } from "vitest";
import { addToList, LIST_ITEMS_MAX, listItemsOf, listNameProblem, parseListCommand, type ListAddition } from "./lists.ts";
import type { AssistantListItem } from "./ports/assistant.ts";

let ids = 0;
const newId = () => `i${++ids}`;
const add = (list: { title: string; items: readonly AssistantListItem[] } | undefined, name: string, text: string, changeValues = true): ListAddition =>
  addToList(list, name, listItemsOf(text), { changeValues, newId });

describe("list items as the owner types them", () => {
  it("splits on commas and new lines, and the first colon in an item splits its key from its value", () => {
    expect(listItemsOf("milk, eggs,bread\n  butter  ")).toEqual([{ text: "milk" }, { text: "eggs" }, { text: "bread" }, { text: "butter" }]);
    expect(listItemsOf("kobi: 0546566578, bub: 1234")).toEqual([
      { key: "kobi", value: "0546566578" },
      { key: "bub", value: "1234" },
    ]);
    expect(listItemsOf("site: https://example.com")).toEqual([{ key: "site", value: "https://example.com" }]);
  });

  it("keeps a value exactly as typed, its leading 0 and all, and an item with nothing before or after its colon as plain text", () => {
    expect(listItemsOf("Dana: 054-111 22 33")).toEqual([{ key: "Dana", value: "054-111 22 33" }]);
    expect(listItemsOf(":), bub:, , ")).toEqual([{ text: ":)" }, { text: "bub:" }]);
  });
});

describe("list names", () => {
  it("are 1 to 40 characters with no colon", () => {
    expect(listNameProblem("groceries")).toBeUndefined();
    expect(listNameProblem("x".repeat(40))).toBeUndefined();
    expect(listNameProblem("x".repeat(41))).toBe("A list's name can be at most 40 characters.");
    expect(listNameProblem("  ")).toBe('Give the list a name, as in "list groceries: milk, eggs".');
    expect(listNameProblem("phones:kobi")).toBe('A list\'s name can\'t hold a colon: put a space after the colon, as in "list phones: kobi: 054…".');
  });
});

describe("adding to a list", () => {
  it("makes a new list, its plain items open", () => {
    const added = add(undefined, "groceries", "milk, eggs, bread");

    expect(added.created).toBe(true);
    expect(added.list.title).toBe("groceries");
    expect(added.list.items.map((item) => ("text" in item ? [item.text, item.done] : []))).toEqual([["milk", false], ["eggs", false], ["bread", false]]);
    expect(added.added).toEqual(["milk", "eggs", "bread"]);
  });

  it("adds to an existing list, skipping an item already open and reopening one ticked", () => {
    const list = { title: "Groceries", items: [{ id: "a", text: "milk", done: false }, { id: "b", text: "Eggs", done: true }] };
    const added = add(list, "groceries", "MILK, eggs, bread");

    expect(added.created).toBe(false);
    expect(added.list.title).toBe("Groceries");
    expect(added.already).toEqual(["MILK"]);
    expect(added.added).toEqual(["eggs", "bread"]);
    expect(added.list.items).toEqual([{ id: "a", text: "milk", done: false }, { id: "b", text: "Eggs", done: false }, { id: expect.any(String), text: "bread", done: false }]);
  });

  it("adds key–value entries, a key once whatever its case, and changes a value when asked to", () => {
    const first = add(undefined, "phones", "kobi: 0546566578, bub: 1234");
    expect(first.addedKeys).toEqual(["kobi", "bub"]);

    const changed = add(first.list, "phones", "BUB: 0521112233");
    expect(changed.changed).toEqual([{ key: "bub", from: "1234", to: "0521112233" }]);
    expect(changed.list.items.filter((item) => "key" in item)).toEqual([
      { id: expect.any(String), key: "kobi", value: "0546566578" },
      { id: expect.any(String), key: "bub", value: "0521112233" },
    ]);
  });

  it("holds a value change back, unchanged, when it may only add (the Assistant's)", () => {
    const list = { title: "phones", items: [{ id: "a", key: "bub", value: "1234" }] };
    const held = add(list, "phones", "bub: 0521112233, dana: 0549998877", false);

    expect(held.held).toEqual([{ key: "bub", from: "1234", to: "0521112233" }]);
    expect(held.changed).toEqual([]);
    expect(held.addedKeys).toEqual(["dana"]);
    expect(held.list.items[0]).toEqual({ id: "a", key: "bub", value: "1234" });
  });

  it("says a key whose value is the same is unchanged", () => {
    const list = { title: "phones", items: [{ id: "a", key: "bub", value: "1234" }] };
    expect(add(list, "phones", "bub: 1234").same).toEqual(["bub"]);
  });

  it("says which limit an addition hits", () => {
    const full = { title: "big", items: Array.from({ length: LIST_ITEMS_MAX - 1 }, (_, index) => ({ id: `x${index}`, text: `item ${index}`, done: false })) };
    expect(() => add(full, "big", "one, two")).toThrow("A list holds at most 200 items: big has 199, and that would make 201.");
    expect(() => add(undefined, "notes", "x".repeat(201))).toThrow("An item can be at most 200 characters (one has 201).");
    expect(() => add(undefined, "phones", `${"k".repeat(41)}: 1`)).toThrow("A key can be at most 40 characters (one has 41).");
    expect(() => add(undefined, "phones", `bub: ${"1".repeat(201)}`)).toThrow("A value can be at most 200 characters (bub's has 201).");
    expect(() => add(undefined, "x".repeat(41), "milk")).toThrow("A list's name can be at most 40 characters.");
  });
});

describe("list commands in a chat", () => {
  it.each([
    ["list groceries: milk, eggs, bread", { type: "add", name: "groceries", items: [{ text: "milk" }, { text: "eggs" }, { text: "bread" }] }],
    ["list phones: kobi: 0546566578, bub: 1234", { type: "add", name: "phones", items: [{ key: "kobi", value: "0546566578" }, { key: "bub", value: "1234" }] }],
    ["List Gift ideas:\nsocks\nbook", { type: "add", name: "Gift ideas", items: [{ text: "socks" }, { text: "book" }] }],
    ["/list@factory_bot groceries: milk", { type: "add", name: "groceries", items: [{ text: "milk" }] }],
    ["list groceries", { type: "show", words: "groceries" }],
    ["list groceries:", { type: "show", words: "groceries" }],
    ["list phones bub", { type: "show", words: "phones bub" }],
    ["list groceries remove eggs", { type: "show", words: "groceries remove eggs" }],
    ["lists", { type: "lists" }],
    ["/lists", { type: "lists" }],
    ["list", { type: "lists" }],
    ["list clear groceries", { type: "clear", name: "groceries" }],
    ["list delete gift ideas", { type: "delete", name: "gift ideas" }],
  ])("reads %j", (text, command) => {
    expect(parseListCommand(text)).toEqual(command);
  });

  it.each(["list todos", "todos", "listen to this", "what's on my list?", "note list groceries", "playlist: a, b"])("leaves %j alone", (text) => {
    expect(parseListCommand(text)).toBeUndefined();
  });
});
