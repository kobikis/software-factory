import { describe, expect, it } from "vitest";
import { createAssistantLists, listCommandReply, parseListLines, LIST_LINES_PER_ANSWER } from "./assistant-lists.ts";
import { ScriptedAssistant } from "./fakes/index.ts";
import { parseListCommand } from "./lists.ts";

function setup() {
  const assistant = new ScriptedAssistant();
  const lists = createAssistantLists((request) => assistant.notes(request));
  /** The reply to the owner's chat message, as every Surface gets it. */
  const say = async (text: string) => listCommandReply(lists, parseListCommand(text)!);
  return { assistant, lists, say };
}

describe("list commands in a chat, answered", () => {
  it("creates a list, adds to it, and counts what is open", async () => {
    const { say } = setup();
    expect((await say("list groceries: milk, eggs, bread")).text).toBe("groceries: added 3 (3 open)");
    expect((await say("list Groceries: butter, milk, jam")).text).toBe("groceries: added 2, 1 already there (5 open)");
  });

  it("adds key–value entries, then changes one, saying from what to what", async () => {
    const { say } = setup();
    expect((await say("list phones: kobi: 0546566578, bub: 1234")).text).toBe("phones: added kobi, bub");
    expect((await say("list phones: bub: 0521112233")).text).toBe("phones: bub changed from 1234 to 0521112233");
    expect((await say("list phones: bub: 0521112233")).text).toBe("phones: bub is 0521112233 already");
  });

  it("shows a list, its entries as key: value lines and its plain items, open first", async () => {
    const { lists, say } = setup();
    await say("list mixed: milk, eggs, bub: 1234");
    const list = (await lists.all())[0]!;
    await lists.change(list.id, { type: "toggle", itemId: list.items[1]!.id });

    const shown = await say("list mixed");
    expect(shown.text).toBe("mixed (1 open, 1 entry)\nbub: 1234\n☐ milk\n☑ eggs");
    expect(shown.list?.id).toBe(list.id);
  });

  it("shows one entry, and says so when the word isn't a key", async () => {
    const { say } = setup();
    await say("list phones: kobi: 0546566578, bub: 0521112233");
    expect((await say("list phones bub")).text).toBe("bub: 0521112233");
    expect((await say("list PHONES Kobi")).text).toBe("kobi: 0546566578");
    expect((await say("list phones dana")).text).toBe('phones has no key "dana".');
    expect((await say("list nowhere")).text).toBe('There\'s no list named nowhere. Send "lists" to see yours.');
  });

  it("finds a list whose name has spaces", async () => {
    const { say } = setup();
    await say("list gift ideas: socks, a book");
    expect((await say("list gift ideas")).text).toBe("gift ideas (2 open)\n☐ socks\n☐ a book");
    expect((await say("list gift ideas remove socks")).text).toBe("gift ideas: removed socks (1 open)");
  });

  it("lists every list with its counts", async () => {
    const { say } = setup();
    expect((await say("lists")).text).toBe('No lists yet. Send "list groceries: milk, eggs" to start one.');
    await say("list groceries: milk, eggs");
    await say("list phones: kobi: 1, bub: 2");
    await say("list empty:  ,");
    expect((await say("lists")).text).toBe("groceries (2 open) · phones (2)");
  });

  it("removes an item or a key, and clears the ticked items", async () => {
    const { lists, say } = setup();
    await say("list groceries: milk, eggs, bread");
    await say("list phones: bub: 1");
    expect((await say("list groceries remove EGGS")).text).toBe("groceries: removed EGGS (2 open)");
    expect((await say("list phones remove bub")).text).toBe("phones: removed bub");
    expect((await say("list phones remove dana")).text).toBe('phones has no "dana".');

    expect((await say("list clear groceries")).text).toBe("groceries has no ticked items.");
    const list = (await lists.all())[0]!;
    await lists.change(list.id, { type: "toggle", itemId: list.items[0]!.id });
    expect((await say("list clear groceries")).text).toBe("groceries: cleared 1 ticked item (1 open)");
  });

  it("asks before deleting a list", async () => {
    const { lists, say } = setup();
    await say("list groceries: milk, eggs");
    const reply = await say("list delete groceries");
    expect(reply.text).toBe("Delete groceries and its 2 items?");
    expect(reply.confirmDelete).toEqual({ listId: (await lists.all())[0]!.id, title: "groceries" });
    expect(await lists.all()).toHaveLength(1);
  });

  it("says which limit an addition hits, and why the zone refused", async () => {
    const { assistant, say } = setup();
    expect((await say(`list notes: ${"x".repeat(201)}`)).text).toBe("Couldn't add to notes: An item can be at most 200 characters (one has 201).");
    assistant.notesFailure = "The Assistant's process stopped.";
    expect((await say("lists")).text).toBe("Couldn't read your lists: The Assistant's process stopped.");
  });

  it("escapes the owner's words for the Surface's markup", async () => {
    const { lists } = setup();
    const escape = (text: string) => text.replace(/</g, "&lt;");
    expect((await listCommandReply(lists, parseListCommand("list a<b: <x>")!, escape)).text).toBe("a&lt;b: added 1 (1 open)");
  });
});

describe("<list> lines in the Assistant's answer", () => {
  it("takes each line out, with its list and key, and leaves the rest of the answer", () => {
    const parsed = parseListLines(['For the trip:', '<list name="packing">passport</list>', '<list name="phones" key="dana">054-999 88 77</list>', "Have fun."].join("\n"));
    expect(parsed.items).toEqual([
      { name: "packing", item: { text: "passport" } },
      { name: "phones", item: { key: "dana", value: "054-999 88 77" } },
    ]);
    expect(parsed.answer).toBe("For the trip:\nHave fun.");
  });

  it("reads strictly: another attribute, no name, a name over 40 or a colon in it, or no text drops the line, but takes it out", () => {
    const parsed = parseListLines(
      ['<list name="a" done="true">x</list>', "<list>x</list>", `<list name="${"n".repeat(41)}">x</list>`, '<list name="a:b">x</list>', '<list name="a"> </list>', `<list name="a">${"x".repeat(201)}</list>`, "Kept."].join("\n"),
    );
    expect(parsed).toEqual({ answer: "Kept.", items: [] });
  });

  it(`takes at most ${LIST_LINES_PER_ANSWER} from one answer`, () => {
    const parsed = parseListLines(Array.from({ length: 25 }, (_, index) => `<list name="big">item ${index}</list>`).join("\n"));
    expect(parsed.items).toHaveLength(LIST_LINES_PER_ANSWER);
    expect(parsed.answer).toBe("");
  });

  it("adds them, never changing a value: a changed one comes back for the owner to decide", async () => {
    const { lists, say } = setup();
    await say("list phones: bub: 1234");
    await say("list groceries: milk");

    const taken = await lists.fromAnswer(
      ['Done.', '<list name="Groceries">eggs</list>', '<list name="groceries">milk</list>', '<list name="groceries">bread</list>', '<list name="phones" key="BUB">0521112233</list>', '<list name="phones" key="dana">0549998877</list>', '<list name="packing">passport</list>'].join("\n"),
    );
    expect(taken.answer).toBe("Done.");
    expect(taken.lines).toEqual(["Added 2 items to groceries.", "Added 1 item to phones.", "Added 1 item to packing."]);
    expect(taken.changes).toEqual([{ list: "phones", key: "bub", from: "1234", to: "0521112233" }]);
    expect((await say("list phones bub")).text).toBe("bub: 1234");
    // What the Assistant added is marked so: its words may come from mail.
    const packing = (await lists.all()).find((list) => list.title === "packing")!;
    expect(packing.items).toEqual([{ id: expect.any(String), text: "passport", done: false, by: "assistant" }]);
    await lists.change(packing.id, { type: "edit", itemId: packing.items[0]!.id, text: "passports" });
    expect((await lists.all()).find((list) => list.title === "packing")!.items).toEqual([{ id: expect.any(String), text: "passports", done: false }]);

    await lists.setValue("phones", "bub", "0521112233");
    expect((await say("list phones bub")).text).toBe("bub: 0521112233");
  });

  it("says when a list can't take them", async () => {
    const { lists } = setup();
    const taken = await lists.fromAnswer(`<list name="big">${"x".repeat(200)}</list>\n${Array.from({ length: 19 }, (_, index) => `<list name="ok">${index}</list>`).join("\n")}`);
    expect(taken.lines).toEqual(["Added 1 item to big.", "Added 19 items to ok."]);
    const { lists: other, assistant } = setup();
    assistant.notesFailure = "The Assistant's process stopped.";
    expect((await other.fromAnswer('<list name="a">x</list>')).lines).toEqual(["Couldn't add to a: The Assistant's process stopped."]);
  });
});
