import type { AssistantListItem, AssistantNote } from "./ports/assistant.ts";
import { isTodoList } from "./todo-lines.ts";

// The owner's Assistant lists (spec #273): notes with a name and items, each
// plain text to tick or a `key: value` entry. Pure, so the web's client code
// can use it. The zone checks the same limits (protocol.ts, LISTS_MAX and the rest).

/** The most lists the owner can keep. Twin of the zone's LISTS_MAX. */
export const LISTS_MAX = 50;
/** The most items one list holds. */
export const LIST_ITEMS_MAX = 200;
/** The longest an item's text, or an entry's value, can be, in characters. */
export const LIST_ITEM_MAX_LENGTH = 200;
/** The longest an entry's key can be. */
export const LIST_KEY_MAX_LENGTH = 40;
/** The longest a list's name can be. */
export const LIST_NAME_MAX_LENGTH = 40;

/** An item as the owner (or the Assistant) gives it, before it has an id. */
export type ListItemInput = { readonly text: string } | { readonly key: string; readonly value: string };

/** A list's name and items, saved or not. */
export interface ListContents {
  readonly title: string;
  readonly items: readonly AssistantListItem[];
}

/** An entry whose value changes, or would. */
export interface ListValueChange {
  readonly key: string;
  readonly from: string;
  readonly to: string;
}

/** What adding to a list did. */
export interface ListAddition {
  readonly list: ListContents;
  /** No list had the name: this one is new. */
  readonly created: boolean;
  /** Plain items added, or ticked ones opened again, as given. */
  readonly added: readonly string[];
  /** Keys added. */
  readonly addedKeys: readonly string[];
  /** Plain items already open, left as they were. */
  readonly already: readonly string[];
  /** Keys whose value it changed (stored key case). */
  readonly changed: readonly ListValueChange[];
  /** Keys whose value it left, since it may only add: each is for the owner to decide. */
  readonly held: readonly ListValueChange[];
  /** Keys given with the value they have. */
  readonly same: readonly string[];
}

const characters = (text: string) => [...text].length;
/** The words a list's name, an item or a key is matched by: case and spacing aside. */
export const listWords = (text: string) => text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
export const isEntry = (item: AssistantListItem): item is Extract<AssistantListItem, { readonly key: string }> => "key" in item;
export const isPlainItem = (item: AssistantListItem): item is Extract<AssistantListItem, { readonly done: boolean }> => !("key" in item);
/** Whether a note is a list. */
export const isList = (note: AssistantNote): note is AssistantNote & { readonly items: readonly AssistantListItem[] } => Array.isArray(note.items);

/**
 * The items in what the owner typed after `list <name>:`: split on commas and
 * new lines, each trimmed; in each, the first colon splits a key from its
 * value (kept exactly as typed). With nothing before or after the colon it
 * is plain text. Empty ones are dropped.
 */
export function listItemsOf(text: string): ListItemInput[] {
  return text.split(/[,\n]/).flatMap((raw): ListItemInput[] => {
    const item = raw.trim();
    if (item === "") return [];
    const colon = item.indexOf(":");
    const key = colon === -1 ? "" : item.slice(0, colon).trim();
    const value = colon === -1 ? "" : item.slice(colon + 1).trim();
    return key === "" || value === "" ? [{ text: item }] : [{ key, value }];
  });
}

/** Why a list can't have this name, or undefined when it can. */
export function listNameProblem(name: string): string | undefined {
  if (name.trim() === "") return 'Give the list a name, as in "list groceries: milk, eggs".';
  if (characters(name.trim()) > LIST_NAME_MAX_LENGTH) return `A list's name can be at most ${LIST_NAME_MAX_LENGTH} characters.`;
  if (name.includes(":")) return 'A list\'s name can\'t hold a colon: put a space after the colon, as in "list phones: kobi: 054…".';
  return undefined;
}

/** Why an item can't go on a list, or undefined when it can. */
export function listItemProblem(item: ListItemInput): string | undefined {
  if ("text" in item) return characters(item.text) > LIST_ITEM_MAX_LENGTH ? `An item can be at most ${LIST_ITEM_MAX_LENGTH} characters (one has ${characters(item.text)}).` : undefined;
  if (characters(item.key) > LIST_KEY_MAX_LENGTH) return `A key can be at most ${LIST_KEY_MAX_LENGTH} characters (one has ${characters(item.key)}).`;
  if (characters(item.value) > LIST_ITEM_MAX_LENGTH) return `A value can be at most ${LIST_ITEM_MAX_LENGTH} characters (${item.key}'s has ${characters(item.value)}).`;
  return undefined;
}

/** Why a list this long can't be, or undefined. */
export function listLengthProblem(title: string, before: number, after: number): string | undefined {
  return after > LIST_ITEMS_MAX ? `A list holds at most ${LIST_ITEMS_MAX} items: ${title} has ${before}, and that would make ${after}.` : undefined;
}

/**
 * Adds items to a list, or to a new one with the name when there is none
 * (`list`). A plain item already open is skipped, a ticked one opened again;
 * a key is matched whatever its case and keeps the case first typed. A
 * different value replaces the old one only with `changeValues` (the
 * owner's); else it is held for the owner to decide. Throws with the limit
 * hit, changing nothing.
 */
export function addToList(
  list: ListContents | undefined,
  name: string,
  inputs: readonly ListItemInput[],
  { changeValues, newId, by }: { readonly changeValues: boolean; readonly newId: () => string; readonly by?: "assistant" },
): ListAddition {
  const title = list?.title ?? name.trim();
  const named = listNameProblem(title);
  if (named !== undefined) throw new Error(named);
  for (const input of inputs) {
    const problem = listItemProblem(input);
    if (problem !== undefined) throw new Error(problem);
  }
  const items = [...(list?.items ?? [])];
  const result = { added: [] as string[], addedKeys: [] as string[], already: [] as string[], changed: [] as ListValueChange[], held: [] as ListValueChange[], same: [] as string[] };
  for (const input of inputs) {
    if ("text" in input) {
      const at = items.findIndex((item) => isPlainItem(item) && listWords(item.text) === listWords(input.text));
      const found = items[at];
      if (found === undefined) {
        items.push({ id: newId(), text: input.text, done: false, ...(by && { by }) });
        result.added.push(input.text);
      } else if (isPlainItem(found) && found.done) {
        items[at] = { ...found, done: false };
        result.added.push(input.text);
      } else result.already.push(input.text);
      continue;
    }
    const at = items.findIndex((item) => isEntry(item) && listWords(item.key) === listWords(input.key));
    const found = items[at];
    if (found === undefined || !isEntry(found)) {
      items.push({ id: newId(), key: input.key, value: input.value, ...(by && { by }) });
      result.addedKeys.push(input.key);
    } else if (found.value === input.value) result.same.push(found.key);
    else if (changeValues) {
      items[at] = { ...found, value: input.value };
      result.changed.push({ key: found.key, from: found.value, to: input.value });
    } else result.held.push({ key: found.key, from: found.value, to: input.value });
  }
  const tooLong = listLengthProblem(title, list?.items.length ?? 0, items.length);
  if (tooLong !== undefined) throw new Error(tooLong);
  return { list: { title, items }, created: list === undefined, ...result };
}

/** A list command typed in a chat (spec #273). `show` is `list <words>` with no colon: the list, an entry, or `remove`, once the names are known. */
export type ListCommand =
  | { readonly type: "lists" }
  | { readonly type: "add"; readonly name: string; readonly items: readonly ListItemInput[] }
  | { readonly type: "show"; readonly words: string }
  | { readonly type: "clear"; readonly name: string }
  | { readonly type: "delete"; readonly name: string };

/** `list` or `lists`, with Telegram's `/` and `@bot`, and what follows. */
const LIST = /^\s*\/?(lists?)(?:@\w+)?(?:\s+([\s\S]*?))?\s*$/i;

/**
 * The list command a chat message is, or undefined when it is none
 * (`list todos` is the to-do list's). The name is the text before the first
 * colon and space, its items after it; with no colon, the words after `list`.
 */
export function parseListCommand(text: string): ListCommand | undefined {
  const match = LIST.exec(text);
  if (match === null || isTodoList(text)) return undefined;
  const rest = (match[2] ?? "").trim();
  if (match[1]!.toLowerCase() === "lists") return rest === "" ? { type: "lists" } : undefined;
  if (rest === "") return { type: "lists" };
  const colon = /:(?:\s|$)/.exec(rest);
  if (colon !== null) {
    const name = rest.slice(0, colon.index).trim();
    const items = listItemsOf(rest.slice(colon.index + 1));
    return items.length === 0 ? { type: "show", words: name } : { type: "add", name, items };
  }
  const verb = /^(clear|delete)\s+(\S[\s\S]*)$/i.exec(rest);
  if (verb !== null) return { type: verb[1]!.toLowerCase() as "clear" | "delete", name: verb[2]!.trim() };
  return { type: "show", words: rest };
}
