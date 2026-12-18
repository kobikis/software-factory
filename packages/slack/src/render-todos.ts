import { isShownOpen, todoDueText, todosInOrder, type TodoChange, type TodoView } from "@software-factory/foreman";
import { escapeMrkdwn } from "./render.ts";
import type { SlackBlock } from "./slack-api.ts";

// What Slack says about the owner's to-dos (spec #263). A to-do's words may
// come from mail through the Assistant, so they go in plain_text blocks,
// never read as links or formatting, and escaped in the message's text.

export const TODO_DONE_ACTION = "todo_done";
export const TODO_TOMORROW_ACTION = "todo_snooze_tomorrow";
export const TODO_NEXT_WEEK_ACTION = "todo_snooze_next_week";

/** What each to-do button asks the Foreman for. */
export const TODO_ACTIONS: Readonly<Record<string, TodoChange>> = {
  [TODO_DONE_ACTION]: "done",
  [TODO_TOMORROW_ACTION]: "snooze-tomorrow",
  [TODO_NEXT_WEEK_ACTION]: "snooze-next-week",
};

/** How many to-dos `todos` shows with buttons, within Slack's 50 blocks a message. */
const LISTED_TODOS = 20;

function todoLine(todo: TodoView, today: string): string {
  return `#${todo.number} ${todo.text}${todoDueText(todo, today)}`;
}

export function renderTodoAdded(todo: TodoView): string {
  return `Added to-do #${todo.number}: ${escapeMrkdwn(todo.text)}${todo.due === undefined ? "" : ` (due ${todo.due})`}`;
}

export function renderTodoRefusal(error: string): string {
  return `Couldn't add that to-do: ${escapeMrkdwn(error)}`;
}

/** What a button did to a to-do. */
export function renderTodoChanged(todo: TodoView): string {
  const text = escapeMrkdwn(todo.text);
  if (todo.status === "Done") return `Done: ${text}`;
  return todo.snoozedUntil === undefined ? text : `Snoozed until ${todo.snoozedUntil}: ${text}`;
}

export function renderTodoChangeRefusal(error: string): string {
  return `Couldn't change that to-do: ${escapeMrkdwn(error)}`;
}

/**
 * `todos`: the open ones (not snoozed past today), overdue first, each with
 * Done, Tomorrow and Next week buttons.
 */
export function renderTodos(todos: readonly TodoView[], today: string): { text: string; blocks?: SlackBlock[] } {
  const open = todosInOrder(todos.filter((todo) => isShownOpen(todo, today)));
  if (open.length === 0) return { text: "No open to-dos. Send `todo` and what to do to add one." };
  const heading = `*To-dos* (${open.length} open)`;
  const listed = open.slice(0, LISTED_TODOS);
  const more = open.length > LISTED_TODOS ? [`…and ${open.length - LISTED_TODOS} more on the Assistant page's To-dos tab.`] : [];
  const button = (label: string, actionId: string, todo: TodoView) => ({ type: "button" as const, text: { type: "plain_text" as const, text: label }, action_id: actionId, value: todo.id });
  return {
    text: [heading, ...listed.map((todo) => `• ${escapeMrkdwn(todoLine(todo, today))}`), ...more].join("\n"),
    blocks: [
      { type: "section", text: { type: "mrkdwn", text: heading } },
      ...listed.flatMap((todo): SlackBlock[] => [
        { type: "section", block_id: `todo-text:${todo.id}`, text: { type: "plain_text", text: todoLine(todo, today), emoji: false } },
        {
          type: "actions",
          block_id: `todo:${todo.id}`,
          elements: [button("Done", TODO_DONE_ACTION, todo), button("Tomorrow", TODO_TOMORROW_ACTION, todo), button("Next week", TODO_NEXT_WEEK_ACTION, todo)],
        },
      ]),
      ...more.map((line): SlackBlock => ({ type: "context", elements: [{ type: "mrkdwn", text: line }] })),
    ],
  };
}
