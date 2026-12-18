import { describe, expect, it } from "vitest";
import { factCommandReply, parseFactCommand } from "./chat-facts.ts";
import { ScriptedAssistant } from "./fakes/index.ts";

const PRIVACY = "Facts go with every question and can end up in web searches and MCP calls, so don't put secrets or sensitive details there; keep those in Notes.";

describe("fact commands in a chat", () => {
  it.each([
    ["remember My manager is Dana", { type: "add", text: "My manager is Dana" }],
    ["  Remember  the cabin is in Metula\nnear the river ", { type: "add", text: "the cabin is in Metula\nnear the river" }],
    ["/remember@factory_bot prices in ILS too", { type: "add", text: "prices in ILS too" }],
    ["remember", { type: "add", text: "" }],
    ["facts", { type: "list" }],
    ["/facts", { type: "list" }],
    ["Facts?", { type: "list" }],
    ["forget fact 3", { type: "forget", number: 3 }],
    ["Forget fact #12", { type: "forget", number: 12 }],
  ])("reads %j", (text, command) => {
    expect(parseFactCommand(text)).toEqual(command);
  });

  it.each(["remembering the old days", "what facts do you know?", "forget fact", "forget facts 2", "forget everything", "rememberx", "fact 3"])("leaves %j for the Assistant", (text) => {
    expect(parseFactCommand(text)).toBeUndefined();
  });

  it("adds a fact and says its number, and where secrets go", async () => {
    const assistant = new ScriptedAssistant();
    await assistant.facts({ type: "AddFact", text: "Answer in Hebrew" });

    const reply = await factCommandReply((request) => assistant.facts(request), { type: "add", text: "The cabin is in Metula" });

    expect(reply).toBe(`Remembered: The cabin is in Metula (fact 2)\n${PRIVACY}`);
    expect(assistant.factList.map((fact) => fact.text)).toEqual(["Answer in Hebrew", "The cabin is in Metula"]);
  });

  it("says what to type when there is nothing to remember, and saves nothing", async () => {
    const assistant = new ScriptedAssistant();
    expect(await factCommandReply((request) => assistant.facts(request), { type: "add", text: "  " })).toBe('Say what to remember: "remember <fact>".');
    expect(assistant.factRequests).toEqual([]);
  });

  it("lists the facts numbered, or says there are none", async () => {
    const assistant = new ScriptedAssistant();
    const ask = (request: Parameters<ScriptedAssistant["facts"]>[0]) => assistant.facts(request);
    expect(await factCommandReply(ask, { type: "list" })).toBe(`No facts yet. Send "remember <fact>" to add one: it goes with every question you ask.\n${PRIVACY}`);

    await assistant.facts({ type: "AddFact", text: "My manager is Dana" });
    await assistant.facts({ type: "AddFact", text: "Answer in <Hebrew>" });

    expect(await factCommandReply(ask, { type: "list" }, (text) => text.replace(/</g, "&lt;"))).toBe(
      'Facts (2 of 50), sent with every question:\n1. My manager is Dana\n2. Answer in &lt;Hebrew>\nSend "forget fact 2" to remove one; edit them on the Memory section of Assistant settings.',
    );
  });

  it("forgets a fact by its number, or says there is no such one", async () => {
    const assistant = new ScriptedAssistant();
    const ask = (request: Parameters<ScriptedAssistant["facts"]>[0]) => assistant.facts(request);
    await assistant.facts({ type: "AddFact", text: "one" });
    await assistant.facts({ type: "AddFact", text: "two" });

    expect(await factCommandReply(ask, { type: "forget", number: 1 })).toBe("Forgot fact 1: one");
    expect(assistant.factList.map((fact) => fact.text)).toEqual(["two"]);
    expect(await factCommandReply(ask, { type: "forget", number: 4 })).toBe('There\'s no fact 4: there is 1. Send "facts" to list them.');
  });

  it("says why when the Assistant couldn't do it", async () => {
    const assistant = new ScriptedAssistant();
    assistant.factsFailure = "The Assistant's process stopped.";
    const ask = (request: Parameters<ScriptedAssistant["facts"]>[0]) => assistant.facts(request);

    expect(await factCommandReply(ask, { type: "add", text: "x" })).toBe("Couldn't remember that: The Assistant's process stopped.");
    expect(await factCommandReply(ask, { type: "list" })).toBe("Couldn't read your facts: The Assistant's process stopped.");
    expect(await factCommandReply(ask, { type: "forget", number: 1 })).toBe("Couldn't forget fact 1: The Assistant's process stopped.");
  });
});
