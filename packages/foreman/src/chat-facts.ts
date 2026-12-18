import { FACTS_MAX, FACTS_PRIVACY_NOTE } from "./assistant-facts.ts";
import type { AssistantFactRequest, AssistantFactsAnswer } from "./ports/assistant.ts";
import { errorText } from "./text.ts";

/** A fact command typed in a chat: `remember <text>`, `facts`, or `forget fact <n>`. */
export type FactCommand = { readonly type: "add"; readonly text: string } | { readonly type: "list" } | { readonly type: "forget"; readonly number: number };

/** `remember …` (or Telegram's `/remember@bot …`): everything after the word is the fact. */
const REMEMBER = /^\s*\/?remember(?:@\w+)?(?:\s+([\s\S]*))?$/i;
const FACTS = /^\s*\/?facts(?:@\w+)?\s*\??\s*$/i;
const FORGET_FACT = /^\s*forget\s+fact\s+#?(\d{1,4})\s*$/i;

/**
 * The fact command a chat message is (spec #266, #260), or undefined when it
 * is none and goes on as before. Slack, Telegram and the web chat share it;
 * none of them starts a Task or reaches a model.
 */
export function parseFactCommand(text: string): FactCommand | undefined {
  const remember = REMEMBER.exec(text);
  if (remember) return { type: "add", text: (remember[1] ?? "").trim() };
  if (FACTS.test(text)) return { type: "list" };
  const forget = FORGET_FACT.exec(text);
  if (forget) return { type: "forget", number: Number(forget[1]) };
  return undefined;
}

/** Asks the Assistant's zone for a fact action: `foreman.assistantFacts`. */
export type AskFacts = (request: AssistantFactRequest) => Promise<AssistantFactsAnswer>;

/**
 * Does a fact command and says what came of it, in plain words; `escape`
 * makes a fact's text safe for the Surface's markup (Slack's mrkdwn). Never
 * throws: a failure is said in the reply.
 */
export async function factCommandReply(ask: AskFacts, command: FactCommand, escape: (text: string) => string = (text) => text): Promise<string> {
  if (command.type === "add") {
    if (command.text.trim() === "") return 'Say what to remember: "remember <fact>".';
    try {
      const { facts, factId } = await ask({ type: "AddFact", text: command.text });
      const at = facts.findIndex((fact) => fact.id === factId);
      return `Remembered: ${escape(facts[at]?.text ?? command.text)}${at === -1 ? "" : ` (fact ${at + 1})`}\n${FACTS_PRIVACY_NOTE}`;
    } catch (error) {
      return `Couldn't remember that: ${errorText(error)}`;
    }
  }
  if (command.type === "list") {
    let facts;
    try {
      ({ facts } = await ask({ type: "ListFacts" }));
    } catch (error) {
      return `Couldn't read your facts: ${errorText(error)}`;
    }
    if (facts.length === 0) return `No facts yet. Send "remember <fact>" to add one: it goes with every question you ask.\n${FACTS_PRIVACY_NOTE}`;
    return [
      `Facts (${facts.length} of ${FACTS_MAX}), sent with every question:`,
      ...facts.map((fact, index) => `${index + 1}. ${escape(fact.text)}`),
      `Send "forget fact ${facts.length}" to remove one; edit them on the Memory section of Assistant settings.`,
    ].join("\n");
  }
  try {
    const { facts } = await ask({ type: "ListFacts" });
    const fact = facts[command.number - 1];
    if (fact === undefined) return `There's no fact ${command.number}: there ${facts.length === 1 ? "is 1" : `are ${facts.length}`}. Send "facts" to list them.`;
    await ask({ type: "DeleteFact", factId: fact.id });
    return `Forgot fact ${command.number}: ${escape(fact.text)}`;
  } catch (error) {
    return `Couldn't forget fact ${command.number}: ${errorText(error)}`;
  }
}
