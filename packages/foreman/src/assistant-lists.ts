import {
  addToList,
  isEntry,
  isList,
  isPlainItem,
  LIST_ITEM_MAX_LENGTH,
  LISTS_MAX,
  listItemProblem,
  listNameProblem,
  listWords,
  type ListAddition,
  type ListCommand,
  type ListContents,
  type ListItemInput,
  type ListValueChange,
} from "./lists.ts";
import type { AssistantListItem, AssistantNote, AssistantNoteAnswer, AssistantNoteRequest } from "./ports/assistant.ts";
import { errorText } from "./text.ts";

// The owner's Assistant lists (spec #273), kept as notes in the Assistant's
// zone. Every change is read, worked out here and saved whole, one at a
// time, so two changes never lose each other's work.

/** A list as the zone keeps it: a note with items. */
export type AssistantList = AssistantNote & { readonly items: readonly AssistantListItem[] };

/** Asks the Assistant's zone for a note action: `foreman.assistantNotes`. */
export type AskNotes = <R extends AssistantNoteRequest>(request: R) => Promise<AssistantNoteAnswer<R>>;

/** A change to one list, by its id; an item by its id. */
export type ListChange =
  /** Ticks a plain item, or unticks a ticked one. */
  | { readonly type: "toggle"; readonly itemId: string }
  | { readonly type: "remove"; readonly itemId: string }
  /** Removes every ticked item. */
  | { readonly type: "clear" }
  /** Moves an item to place `to` (0 is the first; past the end is the last). */
  | { readonly type: "move"; readonly itemId: string; readonly to: number }
  /** A plain item's text, or an entry's key or value. */
  | { readonly type: "edit"; readonly itemId: string; readonly text?: string; readonly key?: string; readonly value?: string }
  /** Items typed as in chat (`milk, bub: 1234`), added as `list` adds them. */
  | { readonly type: "add"; readonly items: readonly ListItemInput[] };

/** An entry's value the Assistant would change: the owner decides (spec #273). */
export interface ListValueProposal extends ListValueChange {
  /** The list's name. */
  readonly list: string;
}

/** The most `<list>` lines one answer adds; the rest are dropped. */
export const LIST_LINES_PER_ANSWER = 20;

/** The owner's lists: read from the zone each time, changed one at a time. */
export interface AssistantLists {
  /** Every list, oldest first. */
  all(): Promise<readonly AssistantList[]>;
  /** A new, empty list (the Notes tab's New list). */
  create(title: string): Promise<AssistantList>;
  /** Adds to the list of that name, whatever its case, or to a new one; changes a value only with `changeValues`. */
  add(name: string, items: readonly ListItemInput[], options: { readonly changeValues: boolean }): Promise<ListAddition & { readonly saved: AssistantList }>;
  change(listId: string, change: ListChange): Promise<AssistantList>;
  /** Sets an entry's value on an existing list: the owner's Yes to the Assistant's proposal. */
  setValue(name: string, key: string, value: string): Promise<AssistantList>;
  delete(listId: string): Promise<boolean>;
  /** Takes the `<list>` lines out of an answer and adds them: the answer without them, a factory line per list, and the values it would change. */
  fromAnswer(answer: string): Promise<{ readonly answer: string; readonly lines: readonly string[]; readonly changes: readonly ListValueProposal[] }>;
}

const newItemId = () => crypto.randomUUID().replaceAll("-", "").slice(0, 8);

export function createAssistantLists(ask: AskNotes): AssistantLists {
  let queue: Promise<unknown> = Promise.resolve();
  /** One change at a time, in the order asked; a failure doesn't stop what comes after. */
  function serially<T>(work: () => Promise<T>): Promise<T> {
    const next = queue.then(work, work);
    queue = next.catch(() => {});
    return next;
  }
  const read = async () => (await ask({ type: "ListLists" })).notes.filter(isList);
  const save = async (list: ListContents, noteId?: string): Promise<AssistantList> => {
    const { note } = await ask({ type: "SaveList", ...(noteId !== undefined && { noteId }), title: list.title, items: list.items });
    return note as AssistantList;
  };
  const named = (lists: readonly AssistantList[], name: string) => lists.find((list) => listWords(list.title) === listWords(name));
  const byId = (lists: readonly AssistantList[], listId: string) => {
    const list = lists.find((candidate) => candidate.id === listId);
    if (list === undefined) throw new Error("That list is gone (it may be deleted already).");
    return list;
  };
  const itemOf = (list: AssistantList, itemId: string) => {
    const at = list.items.findIndex((item) => item.id === itemId);
    if (at === -1) throw new Error(`${list.title} has no such item (it may be removed already).`);
    return at;
  };

  async function add(name: string, items: readonly ListItemInput[], { changeValues, by }: { readonly changeValues: boolean; readonly by?: "assistant" }) {
    const lists = await read();
    const list = named(lists, name);
    if (list === undefined && lists.length >= LISTS_MAX) throw new Error(`There are ${LISTS_MAX} lists already, the most there can be: delete one first.`);
    const addition = addToList(list, name, items, { changeValues, newId: newItemId, ...(by && { by }) });
    return { ...addition, saved: await save(addition.list, list?.id) };
  }

  return {
    all: () => serially(read),
    create(title) {
      return serially(async () => {
        const problem = listNameProblem(title);
        if (problem !== undefined) throw new Error(problem);
        return save({ title: title.trim(), items: [] });
      });
    },
    add: (name, items, options) => serially(() => add(name, items, options)),
    change(listId, change) {
      return serially(async () => {
        const list = byId(await read(), listId);
        if (change.type === "add") return (await add(list.title, change.items, { changeValues: true })).saved;
        return save({ title: list.title, items: changed(list, change, itemOf) }, list.id);
      });
    },
    setValue(name, key, value) {
      return serially(async () => {
        const list = named(await read(), name);
        if (list === undefined) throw new Error(`There's no list named ${name} now.`);
        return (await add(list.title, [{ key, value }], { changeValues: true })).saved;
      });
    },
    delete: (listId) => serially(async () => (await ask({ type: "DeleteNote", noteId: listId })).deleted),
    async fromAnswer(answer) {
      const parsed = parseListLines(answer);
      if (parsed.items.length === 0) return { answer: parsed.answer, lines: [], changes: [] };
      // One addition per list, in the order the answer names them.
      const groups = new Map<string, { name: string; items: ListItemInput[] }>();
      for (const { name, item } of parsed.items) {
        const group = groups.get(listWords(name)) ?? { name, items: [] };
        group.items.push(item);
        groups.set(listWords(name), group);
      }
      const lines: string[] = [];
      const changes: ListValueProposal[] = [];
      for (const { name, items } of groups.values()) {
        try {
          const added = await serially(() => add(name, items, { changeValues: false, by: "assistant" }));
          const count = added.added.length + added.addedKeys.length;
          if (count > 0) lines.push(`Added ${count} ${count === 1 ? "item" : "items"} to ${added.list.title}.`);
          else if (added.already.length + added.same.length > 0) lines.push(`${added.list.title} had ${added.already.length + added.same.length === 1 ? "that" : "those"} already.`);
          changes.push(...added.held.map((held) => ({ list: added.list.title, ...held })));
        } catch (error) {
          lines.push(`Couldn't add to ${name}: ${errorText(error)}`);
        }
      }
      return { answer: parsed.answer, lines, changes };
    },
  };
}

/** A list's items after a change that needs no new ids; throws with why it can't be. */
function changed(list: AssistantList, change: Exclude<ListChange, { readonly type: "add" }>, itemOf: (list: AssistantList, itemId: string) => number): AssistantListItem[] {
  const items = [...list.items];
  if (change.type === "clear") return items.filter((item) => !(isPlainItem(item) && item.done));
  const at = itemOf(list, change.itemId);
  const item = items[at]!;
  switch (change.type) {
    case "toggle":
      if (!isPlainItem(item)) throw new Error("Only a plain item can be ticked.");
      return items.with(at, { ...item, done: !item.done });
    case "remove":
      return items.toSpliced(at, 1);
    case "move": {
      const others = items.toSpliced(at, 1);
      return others.toSpliced(Math.max(0, Math.min(change.to, others.length)), 0, item);
    }
    case "edit": {
      // Words the owner wrote over are theirs, whoever added the item.
      const edited: AssistantListItem = isPlainItem(item)
        ? { id: item.id, text: (change.text ?? item.text).trim(), done: item.done }
        : { id: item.id, key: (change.key ?? item.key).trim(), value: (change.value ?? item.value).trim() };
      if (isPlainItem(edited) ? edited.text === "" : edited.key === "" || edited.value === "") throw new Error("An item can't be empty: remove it instead.");
      const problem = listItemProblem(isPlainItem(edited) ? { text: edited.text } : { key: edited.key, value: edited.value });
      if (problem !== undefined) throw new Error(problem);
      if (isEntry(edited) && items.some((other) => other.id !== edited.id && isEntry(other) && listWords(other.key) === listWords(edited.key))) {
        throw new Error(`${list.title} has a key ${edited.key} already.`);
      }
      return items.with(at, edited);
    }
  }
}

/** How many of a list's plain items are open, and its counts as `lists` and a list's heading show them. */
export function listCounts(list: Pick<AssistantList, "items">): string {
  const plain = list.items.filter(isPlainItem);
  const entries = list.items.length - plain.length;
  const open = `${plain.filter((item) => !item.done).length} open`;
  if (plain.length > 0 && entries > 0) return `${open}, ${entries} ${entries === 1 ? "entry" : "entries"}`;
  if (plain.length > 0) return open;
  return entries > 0 ? String(entries) : "empty";
}

/** A list's items in the order every Surface shows them: entries, then open items, then ticked ones. */
export function listInOrder(list: Pick<AssistantList, "items">): AssistantListItem[] {
  const plain = list.items.filter(isPlainItem);
  return [...list.items.filter(isEntry), ...plain.filter((item) => !item.done), ...plain.filter((item) => item.done)];
}

/** One item as a line: `key: value`, or a plain item with its box, ticked or not. */
export function listItemLine(item: AssistantListItem): string {
  return isEntry(item) ? `${item.key}: ${item.value}` : `${item.done ? "☑" : "☐"} ${item.text}`;
}

/** A list as chat shows it: its name and counts, then each item on a line. `escape` makes the owner's words safe for the Surface's markup. */
export function listLines(list: AssistantList, escape: (text: string) => string = (text) => text): string[] {
  return [`${escape(list.title)} (${listCounts(list)})`, ...listInOrder(list).map((item) => escape(listItemLine(item)))];
}

/** What a list command came to: its reply, and for a list shown or a delete asked, what the Surface's buttons act on. */
export interface ListReply {
  readonly text: string;
  /** The list shown: Slack and Telegram put a tick button under each plain item. */
  readonly list?: AssistantList;
  /** `list delete`: the Surface asks Yes / No before deleting. */
  readonly confirmDelete?: { readonly listId: string; readonly title: string };
}

/** The words the Yes / No of a list's delete say, on every Surface. */
export const LIST_DELETE_BUTTONS = { yes: "Delete", no: "Keep" } as const;
export const listDeleted = (title: string) => `Deleted ${title}.`;
export const listKept = (title: string) => `Kept ${title}.`;

/**
 * Does a list command and says what came of it, in plain words; `escape`
 * makes the owner's words safe for the Surface's markup (Slack's mrkdwn).
 * Never throws: a failure is said in the reply.
 */
export async function listCommandReply(lists: AssistantLists, command: ListCommand, escape: (text: string) => string = (text) => text): Promise<ListReply> {
  if (command.type === "add") {
    try {
      return { text: addedReply(await lists.add(command.name, command.items, { changeValues: true }), escape) };
    } catch (error) {
      return { text: `Couldn't add to ${escape(command.name)}: ${escape(errorText(error))}` };
    }
  }
  let all: readonly AssistantList[];
  try {
    all = await lists.all();
  } catch (error) {
    return { text: `Couldn't read your lists: ${escape(errorText(error))}` };
  }
  if (command.type === "lists") {
    if (all.length === 0) return { text: 'No lists yet. Send "list groceries: milk, eggs" to start one.' };
    return { text: all.map((list) => `${escape(list.title)} (${listCounts(list)})`).join(" · ") };
  }
  const found = command.type === "show" ? withName(all, command.words) : { list: all.find((list) => listWords(list.title) === listWords(command.name)), rest: "" };
  if (found.list === undefined) {
    const name = command.type === "show" ? command.words.split(/\s+/)[0]! : command.name;
    return { text: `There's no list named ${escape(name)}. Send "lists" to see yours.` };
  }
  const { list, rest } = found;
  const title = escape(list.title);
  try {
    if (command.type === "delete") {
      const count = list.items.length;
      return { text: count === 0 ? `Delete ${title}? It's empty.` : `Delete ${title} and its ${count} ${count === 1 ? "item" : "items"}?`, confirmDelete: { listId: list.id, title: list.title } };
    }
    if (command.type === "clear") {
      const ticked = list.items.filter((item) => isPlainItem(item) && item.done).length;
      if (ticked === 0) return { text: `${title} has no ticked items.` };
      const after = await lists.change(list.id, { type: "clear" });
      return { text: `${title}: cleared ${ticked} ticked ${ticked === 1 ? "item" : "items"} (${listCounts(after)})` };
    }
    if (rest === "") return { text: listLines(list, escape).join("\n"), list };
    const remove = /^remove\s+(\S[\s\S]*)$/i.exec(rest);
    if (remove !== null) {
      const words = remove[1]!.trim();
      const item = list.items.find((candidate) => listWords(isEntry(candidate) ? candidate.key : candidate.text) === listWords(words));
      if (item === undefined) return { text: `${title} has no "${escape(words)}".` };
      const after = await lists.change(list.id, { type: "remove", itemId: item.id });
      return { text: `${title}: removed ${escape(words)}${isEntry(item) ? "" : ` (${listCounts(after)})`}` };
    }
    const entry = list.items.find((item) => isEntry(item) && listWords(item.key) === listWords(rest));
    return { text: entry === undefined ? `${title} has no key "${escape(rest)}".` : escape(listItemLine(entry)) };
  } catch (error) {
    return { text: `Couldn't change ${title}: ${escape(errorText(error))}` };
  }
}

/** The list `list <words>` names: the longest list name its words start with (a name may have spaces), and the words after it. */
function withName(lists: readonly AssistantList[], words: string): { readonly list?: AssistantList; readonly rest: string } {
  const said = listWords(words);
  const list = lists
    .filter((candidate) => said === listWords(candidate.title) || said.startsWith(`${listWords(candidate.title)} `))
    .sort((a, b) => listWords(b.title).length - listWords(a.title).length)[0];
  if (list === undefined) return { rest: "" };
  // The owner's own words after the name, as typed.
  const rest = words.trim().split(/\s+/).slice(listWords(list.title).split(" ").length).join(" ");
  return { list, rest };
}

/** What `list <name>: …` did, in one line: `groceries: added 3 (5 open)`, `phones: added kobi, bub`, `phones: bub changed from 1234 to 0521…`. */
function addedReply(added: ListAddition & { readonly saved: AssistantList }, escape: (text: string) => string): string {
  const parts: string[] = [];
  if (added.added.length > 0 || added.already.length > 0) {
    const already = added.already.length === 0 ? "" : `, ${added.already.length} already there`;
    parts.push(`added ${added.added.length}${already} (${listCounts(added.saved)})`);
  }
  if (added.addedKeys.length > 0) parts.push(`added ${added.addedKeys.map(escape).join(", ")}`);
  for (const change of added.changed) parts.push(`${escape(change.key)} changed from ${escape(change.from)} to ${escape(change.to)}`);
  for (const key of added.same) {
    const entry = added.saved.items.find((item) => isEntry(item) && item.key === key);
    parts.push(`${escape(key)} is ${escape(entry !== undefined && isEntry(entry) ? entry.value : "")} already`);
  }
  return `${escape(added.saved.title)}: ${parts.join("; ")}`;
}

/** Any `<list …>…</list>`: every one is taken out of the answer, read or not. */
const TAG = /<list\b([^>]*)>([\s\S]*?)<\/list>/gi;
/** The only attributes a list line may have: its list's name, and an entry's key. */
const ATTRIBUTES = /^\s*name="([^"]*)"(?:\s+key="([^"]*)")?\s*$/i;
const CUT = "\u0000";

/**
 * Takes the list lines out of the Assistant's answer (spec #273):
 * `<list name="groceries">milk</list>` or `<list name="phones"
 * key="dana">054…</list>`. What the model writes crosses a trust boundary
 * (ADR-0004), so it is read strictly: a tag with any other attribute, a name
 * or key that won't do, or text that is empty or over 200 characters is
 * dropped; text goes on one line; only the first 20 count. Every tag leaves
 * the answer, read or not, and a line left empty by one goes too.
 */
export function parseListLines(answer: string): { readonly answer: string; readonly items: readonly { readonly name: string; readonly item: ListItemInput }[] } {
  const items: { name: string; item: ListItemInput }[] = [];
  for (const [, attributes, raw] of answer.matchAll(TAG)) {
    const named = ATTRIBUTES.exec(attributes!);
    const text = raw!.replace(/\s+/g, " ").trim();
    if (named === null || listNameProblem(named[1]!) !== undefined || text === "" || [...text].length > LIST_ITEM_MAX_LENGTH) continue;
    const key = named[2]?.trim();
    const item: ListItemInput = key === undefined ? { text } : { key, value: text };
    if (key === "" || listItemProblem(item) !== undefined) continue;
    if (items.length < LIST_LINES_PER_ANSWER) items.push({ name: named[1]!.trim(), item });
  }
  const marked = answer.replace(TAG, CUT);
  if (marked === answer) return { answer, items };
  const lines = marked.split("\n").flatMap((line) => {
    if (!line.includes(CUT)) return [line];
    const left = line.replaceAll(CUT, "");
    return left.trim() === "" ? [] : [left];
  });
  return { answer: lines.join("\n").replace(/\n{3,}/g, "\n\n").trim(), items };
}
