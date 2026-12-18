import { randomUUID } from "node:crypto";
import type { AssistantTaskView } from "./assistant-tasks.ts";
import type { AddTodo, ChangeTodo, CommandResult } from "./commands.ts";
import type { ForemanEvent } from "./events.ts";
import type { Surface } from "./orders.ts";
import { plural } from "./text.ts";
import { isCalendarDate, parseTodoLines, TODO_TEXT_LIMIT, type TodoLine } from "./todo-lines.ts";
import { isShownOpen, localDate, normalisedTodoText, todoDueText, todosInOrder } from "./todo-view.ts";

/** Open (snoozed or not) or Done. A deleted to-do is gone. */
export type TodoStatus = "Open" | "Done";

/** What the owner does to a to-do: Done, Snooze until tomorrow or next week, or Delete. */
export type TodoChange = "done" | "snooze-tomorrow" | "snooze-next-week" | "delete";

/** What TodoChanged says happened. A deleted to-do is gone. */
export type TodoChangeKind = "added" | "done" | "snoozed" | "deleted";

/** One of the owner's to-dos (spec #263). Plain JSON so it can cross the wire. */
export interface TodoView {
  readonly id: string;
  /** 1, 2, 3… in the order they were added: how chat names one. */
  readonly number: number;
  /** One line, at most 200 characters. From the Assistant it may come from mail: every Surface shows it as plain text, never as links. */
  readonly text: string;
  /** `YYYY-MM-DD`. */
  readonly due?: string;
  /** The owner added it (`todo …`, the To-dos tab), or the Assistant wrote it in an answer. */
  readonly source: "owner" | "assistant";
  /** The Surface the owner added it on, or the one the Task was asked on. */
  readonly from: Surface;
  /** The Assistant Task whose answer it came from. */
  readonly taskId?: string;
  readonly status: TodoStatus;
  /** ISO-8601, from the Foreman's clock. */
  readonly createdAt: string;
  /** `YYYY-MM-DD` in the owner's time zone: an Open to-do is hidden from the open list and the digest until that day. */
  readonly snoozedUntil?: string;
  /** ISO-8601. */
  readonly doneAt?: string;
}

/** To-dos' part of the factory's checkpoint. */
export interface TodosState {
  readonly todos: readonly TodoView[];
  readonly nextNumber: number;
}

export interface TodosHost {
  now(): string;
  emit(event: ForemanEvent): Promise<void>;
  /** The owner's IANA time zone: what "today", "tomorrow" and "next week" mean. */
  readonly timeZone: string;
}

/** The most open to-dos the list holds, so an answer can't flood it. */
export const MAX_OPEN_TODOS = 200;
/** An open to-do this recent with the same words isn't added again; a done one is kept this long. */
export const TODO_KEPT_DAYS = 7;
/** How many to-dos the morning digest lists; the rest are on the To-dos tab. */
const DIGEST_TODOS = 20;
const DAY_MS = 24 * 3_600_000;

function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Tomorrow, or the Monday after today, as `YYYY-MM-DD`. */
export function snoozeUntil(today: string, change: "snooze-tomorrow" | "snooze-next-week"): string {
  if (change === "snooze-tomorrow") return addDays(today, 1);
  const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
  return addDays(today, ((8 - weekday) % 7) || 7);
}

function addedLine(added: number, already: number, full: number): string | undefined {
  const parts: string[] = [];
  if (added > 0) parts.push(`Added ${plural(added, "to-do")}${already > 0 ? `; ${already} ${already === 1 ? "was" : "were"} already on the list` : ""}.`);
  else if (already > 0) parts.push(`${plural(already, "to-do")} ${already === 1 ? "was" : "were"} already on the list.`);
  if (full > 0) parts.push(`The to-do list is full (${MAX_OPEN_TODOS} open), so ${full} ${full === 1 ? "wasn't" : "weren't"} added.`);
  return parts.length === 0 ? undefined : parts.join(" ");
}

/**
 * The owner's to-dos (spec #263). The owner adds one with `todo …` on any
 * Surface; the Assistant adds them by writing `<todo>` lines in an answer,
 * which the factory reads strictly (todo-lines.ts), takes out of the answer
 * and counts in a factory line. Only the owner marks one done, snoozes or
 * deletes it. An open one with the same words from the last 7 days isn't
 * added again; a done one is forgotten 7 days after.
 */
export function createTodos(host: TodosHost) {
  const todos = new Map<string, TodoView>();
  let nextNumber = 1;

  const nowDate = () => new Date(host.now());
  const today = () => localDate(nowDate(), host.timeZone);

  /** Forgets done to-dos older than the kept days. */
  function prune(): void {
    const cutoff = nowDate().getTime() - TODO_KEPT_DAYS * DAY_MS;
    for (const todo of todos.values()) {
      if (todo.status === "Done" && Date.parse(todo.doneAt ?? todo.createdAt) < cutoff) todos.delete(todo.id);
    }
  }

  /** The open to-do with the same words from the last 7 days, if any. */
  function duplicateOf(text: string): TodoView | undefined {
    const words = normalisedTodoText(text);
    const since = nowDate().getTime() - TODO_KEPT_DAYS * DAY_MS;
    return [...todos.values()].find((todo) => todo.status === "Open" && Date.parse(todo.createdAt) >= since && normalisedTodoText(todo.text) === words);
  }

  const openCount = () => [...todos.values()].filter((todo) => todo.status === "Open").length;

  async function create(fields: Pick<TodoView, "text" | "due" | "source" | "from" | "taskId">): Promise<TodoView> {
    const todo: TodoView = { id: randomUUID(), number: nextNumber++, ...fields, status: "Open", createdAt: host.now() };
    todos.set(todo.id, todo);
    await host.emit({ type: "TodoChanged", at: todo.createdAt, change: "added", todo });
    return todo;
  }

  /** A to-do by its id, or its number as chat shows it ("3" or "#3"). */
  function find(name: string): TodoView | undefined {
    const number = /^#?(\d+)$/.exec(name.trim());
    return todos.get(name) ?? (number ? [...todos.values()].find((todo) => todo.number === Number(number[1])) : undefined);
  }

  return {
    /** The owner adds one, in their words. */
    async add(command: AddTodo): Promise<CommandResult<AddTodo>> {
      const text = typeof command.text === "string" ? command.text.replace(/\s+/g, " ").trim() : "";
      if (text === "") return { ok: false, error: "A to-do needs some words." };
      if ([...text].length > TODO_TEXT_LIMIT) return { ok: false, error: `A to-do is at most ${TODO_TEXT_LIMIT} characters.` };
      const due = typeof command.due === "string" && command.due.trim() !== "" ? command.due.trim() : undefined;
      if ((command.due !== undefined && typeof command.due !== "string") || (due !== undefined && !isCalendarDate(due))) {
        return { ok: false, error: "A to-do's due date is a day, as YYYY-MM-DD." };
      }
      prune();
      const already = duplicateOf(text);
      if (already) return { ok: false, error: `That's already on your to-do list (#${already.number}).` };
      if (openCount() >= MAX_OPEN_TODOS) return { ok: false, error: `Your to-do list is full: ${MAX_OPEN_TODOS} open. Mark some done or delete them first.` };
      const todo = await create({ text, ...(due !== undefined && { due }), source: "owner", from: command.from });
      return { ok: true, todoId: todo.id };
    },
    /** Done, Snooze or Delete, by id or number. */
    async change(command: ChangeTodo): Promise<CommandResult<ChangeTodo>> {
      prune();
      const todo = typeof command.todoId === "string" ? find(command.todoId) : undefined;
      if (todo === undefined) return { ok: false, error: `There's no to-do ${/^\d+$/.test(String(command.todoId)) ? `#${String(command.todoId)}` : "like that"}.` };
      const at = host.now();
      switch (command.change) {
        case "done": {
          const { snoozedUntil: _snoozed, ...rest } = todo;
          const done: TodoView = { ...rest, status: "Done", doneAt: at };
          todos.set(todo.id, done);
          await host.emit({ type: "TodoChanged", at, change: "done", todo: done, from: command.from });
          return { ok: true, todoId: todo.id };
        }
        case "snooze-tomorrow":
        case "snooze-next-week": {
          if (todo.status !== "Open") return { ok: false, error: `To-do #${todo.number} is already done.` };
          const snoozed: TodoView = { ...todo, snoozedUntil: snoozeUntil(today(), command.change) };
          todos.set(todo.id, snoozed);
          await host.emit({ type: "TodoChanged", at, change: "snoozed", todo: snoozed, from: command.from });
          return { ok: true, todoId: todo.id };
        }
        case "delete":
          todos.delete(todo.id);
          await host.emit({ type: "TodoChanged", at, change: "deleted", todo, from: command.from });
          return { ok: true, todoId: todo.id };
        default:
          return { ok: false, error: "A to-do can be marked done, snoozed until tomorrow or next week, or deleted." };
      }
    },
    /**
     * Takes the to-dos out of a Task's answer and adds the new ones. Returns
     * the answer without them, and the factory line saying how many, if any.
     */
    async fromAnswer(task: AssistantTaskView, answer: string): Promise<{ readonly answer: string; readonly line?: string }> {
      const parsed = parseTodoLines(answer);
      if (parsed.todos.length === 0) return { answer: parsed.answer };
      prune();
      const seen = new Set<string>();
      const unique = parsed.todos.filter((todo: TodoLine) => {
        const words = normalisedTodoText(todo.text);
        if (seen.has(words)) return false;
        seen.add(words);
        return true;
      });
      let added = 0;
      let already = 0;
      let full = 0;
      for (const todo of unique) {
        if (duplicateOf(todo.text)) already += 1;
        else if (openCount() >= MAX_OPEN_TODOS) full += 1;
        else {
          await create({ text: todo.text, ...(todo.due !== undefined && { due: todo.due }), source: "assistant", from: task.from, taskId: task.id });
          added += 1;
        }
      }
      const line = addedLine(added, already, full);
      return { answer: parsed.answer, ...(line !== undefined && { line }) };
    },
    /** Every to-do kept: open ones (snoozed or not) and those done in the last 7 days, in the order they were added. */
    all(): readonly TodoView[] {
      prune();
      return [...todos.values()];
    },
    /** Today in the owner's time zone, as `YYYY-MM-DD`. */
    today,
    /** The morning digest's section: the open to-dos, overdue first, in the factory's words. None when there are none. */
    digestSection(): string | undefined {
      const day = today();
      const shown = todosInOrder([...todos.values()].filter((todo) => isShownOpen(todo, day)));
      if (shown.length === 0) return undefined;
      const listed = shown.slice(0, DIGEST_TODOS).map((todo) => `• ${todo.text}${todoDueText(todo, day)}`);
      const more = shown.length > DIGEST_TODOS ? [`…and ${shown.length - DIGEST_TODOS} more on the Assistant page's To-dos tab.`] : [];
      return [`To-dos (${shown.length} open):`, ...listed, ...more].join("\n");
    },
    snapshot(): TodosState {
      prune();
      return { todos: [...todos.values()], nextNumber };
    },
    restore(state: TodosState | undefined): void {
      if (state === undefined) return;
      for (const todo of state.todos) todos.set(todo.id, todo);
      nextNumber = Math.max(state.nextNumber, ...state.todos.map((todo) => todo.number + 1), 1);
    },
  };
}
