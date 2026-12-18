import { isShownOpen, todoDueText, todosInOrder, type TodoChange, type TodoView } from "@software-factory/foreman";
import type { TelegramKeyboard } from "./bot-api.ts";
import { characters, ellipsized, lineRoom } from "./fit.ts";

// What the Telegram bot says about the owner's to-dos (spec #263). Plain
// text, like everything the bot sends: a to-do's words may come from mail
// through the Assistant, and nothing in them is read as a link or formatting.

/** How many to-dos `todos` shows with buttons. */
const LISTED_TODOS = 20;

const CHANGES: readonly (readonly [string, TodoChange])[] = [
  ["done", "done"],
  ["tomorrow", "snooze-tomorrow"],
  ["week", "snooze-next-week"],
];

/** The `callback_data` of a to-do button, within Telegram's 64 bytes. */
export function todoData(change: TodoChange, todoId: string): string {
  return `todo:${CHANGES.find(([, candidate]) => candidate === change)![0]}:${todoId}`;
}

/** A to-do button's change and to-do, if its data is one of the bot's. */
export function parseTodoData(data: string | undefined): { change: TodoChange; todoId: string } | undefined {
  const match = /^todo:(done|tomorrow|week):([\w-]{1,48})$/.exec(data ?? "");
  if (match === null) return undefined;
  return { change: CHANGES.find(([word]) => word === match[1])![1], todoId: match[2]! };
}

/** A to-do's line, its words shortened to fit `room` characters (its number and when it's due are kept). */
function todoLine(todo: TodoView, today: string, room: number): string {
  const number = `#${todo.number} `;
  const due = todoDueText(todo, today);
  return `${number}${ellipsized(todo.text, room - characters(number) - characters(due))}${due}`;
}

export function renderTodoAdded(todo: TodoView): string {
  return `Added to-do #${todo.number}: ${todo.text}${todo.due === undefined ? "" : ` (due ${todo.due})`}`;
}

export function renderTodoRefusal(error: string): string {
  return `Couldn't add that to-do: ${error}`;
}

/** What a button did to a to-do, as the button's answer. */
export function renderTodoChanged(todo: TodoView): string {
  if (todo.status === "Done") return `Done: ${todo.text}`;
  return todo.snoozedUntil === undefined ? todo.text : `Snoozed until ${todo.snoozedUntil}: ${todo.text}`;
}

/**
 * `todos`: the open ones (not snoozed past today), overdue first, with Done,
 * Tomorrow and Next week buttons for each. Each line is shortened as needed
 * so the whole list fits one message.
 */
export function renderTodos(todos: readonly TodoView[], today: string): { text: string; keyboard?: TelegramKeyboard } {
  const open = todosInOrder(todos.filter((todo) => isShownOpen(todo, today)));
  if (open.length === 0) return { text: 'No open to-dos. Send "todo" and what to do to add one.' };
  const listed = open.slice(0, LISTED_TODOS);
  const more = open.length > LISTED_TODOS ? [`…and ${open.length - LISTED_TODOS} more on the Assistant page's To-dos tab.`] : [];
  const heading = `To-dos (${open.length} open)`;
  const room = lineRoom(listed.length, [heading, ...more].reduce((sum, line) => sum + characters(line) + 1, 0));
  return {
    text: [heading, ...listed.map((todo) => todoLine(todo, today, room)), ...more].join("\n"),
    keyboard: {
      inline_keyboard: listed.map((todo) => [
        { text: `Done #${todo.number}`, callback_data: todoData("done", todo.id) },
        { text: "Tomorrow", callback_data: todoData("snooze-tomorrow", todo.id) },
        { text: "Next week", callback_data: todoData("snooze-next-week", todo.id) },
      ]),
    },
  };
}
