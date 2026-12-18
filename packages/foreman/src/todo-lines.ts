/** The longest a to-do's text may be, in characters. */
export const TODO_TEXT_LIMIT = 200;
/** The most to-dos one answer adds; the rest are dropped. */
export const TODOS_PER_ANSWER = 10;

/** A to-do the Assistant wrote in its answer, as the factory read it. */
export interface TodoLine {
  readonly text: string;
  /** `YYYY-MM-DD`. */
  readonly due?: string;
}

/** Any `<todo …>…</todo>`: every one is taken out of the answer, read or not. */
const TAG = /<todo\b([^>]*)>([\s\S]*?)<\/todo>/gi;
/** The only attribute a to-do may have: a due date, exactly. */
const ATTRIBUTES = /^\s*(?:due="(\d{4}-\d{2}-\d{2})"\s*)?$/i;
/** Where a tag was, while the lines it leaves empty are found. */
const CUT = "\u0000";

/** Whether `YYYY-MM-DD` is a real calendar day. */
export function isCalendarDate(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(`${date}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

/** The text on one line, whitespace collapsed, cut at the limit with "…". */
export function todoText(raw: string): string {
  const line = raw.replace(/\s+/g, " ").trim();
  const characters = [...line];
  return characters.length <= TODO_TEXT_LIMIT ? line : `${characters.slice(0, TODO_TEXT_LIMIT - 1).join("")}…`;
}

/**
 * Takes the to-dos out of the Assistant's answer (spec #263):
 * `<todo due="YYYY-MM-DD">text</todo>`, the due date optional. What the
 * model writes crosses a trust boundary (ADR-0004), so it is read strictly:
 * a tag with any other attribute, a date that isn't a calendar day or no
 * text is dropped; text goes on one line, cut at 200 characters; only the
 * first 10 count. Every tag leaves the answer, read or not, and a line left
 * empty by one goes too.
 */
export function parseTodoLines(answer: string): { readonly answer: string; readonly todos: readonly TodoLine[] } {
  const todos: TodoLine[] = [];
  for (const [, attributes, raw] of answer.matchAll(TAG)) {
    const due = ATTRIBUTES.exec(attributes!);
    const text = todoText(raw!);
    if (due === null || text === "" || (due[1] !== undefined && !isCalendarDate(due[1]))) continue;
    if (todos.length < TODOS_PER_ANSWER) todos.push({ text, ...(due[1] !== undefined && { due: due[1] }) });
  }
  const marked = answer.replace(TAG, CUT);
  if (marked === answer) return { answer, todos };
  const lines = marked.split("\n").flatMap((line) => {
    if (!line.includes(CUT)) return [line];
    const left = line.replaceAll(CUT, "");
    return left.trim() === "" ? [] : [left];
  });
  return { answer: lines.join("\n").replace(/\n{3,}/g, "\n\n").trim(), todos };
}

/**
 * The owner's `todo <text>` in chat (any Surface): the words after `todo`,
 * with a trailing `due YYYY-MM-DD` taken as the due date. Undefined when the
 * message isn't one. `todos` (the list) isn't one.
 */
export function todoWords(message: string): { readonly text: string; readonly due?: string } | undefined {
  const match = /^\s*\/?todo(?:@\w+)?(?:[\s:,-]+([\s\S]*))?$/i.exec(message);
  if (match === null) return undefined;
  const words = (match[1] ?? "").trim();
  const due = /^(.*?)\s+due\s+(\d{4}-\d{2}-\d{2})$/is.exec(words);
  return due === null ? { text: words } : { text: due[1]!.trim(), due: due[2]! };
}

/** The owner's `todos` (or `/todos`, `todo list`): list the open to-dos. */
export function isTodoList(message: string): boolean {
  return /^\s*\/?(?:todos|todo\s+list|to-dos|list\s+todos)(?:@\w+)?\s*\??\s*$/i.test(message);
}
