import type { TodoView } from "./todos.ts";

// How every Surface shows the owner's to-dos (spec #263): pure, so the web's client code can use it.

/** The words a to-do is compared by: case, spacing and closing punctuation aside. */
export function normalisedTodoText(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim().replace(/[.!?;:,]+$/, "");
}

/** `YYYY-MM-DD` of `at` in the time zone. */
export function localDate(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

/** Whether an Open to-do shows today: not snoozed past it. */
export function isShownOpen(todo: TodoView, today: string): boolean {
  return todo.status === "Open" && (todo.snoozedUntil === undefined || todo.snoozedUntil <= today);
}

/** The open to-dos in the order the digest and chat list them: overdue first, then by due date, then those with none. */
export function todosInOrder(todos: readonly TodoView[]): TodoView[] {
  return [...todos].sort((a, b) => (a.due ?? "9999").localeCompare(b.due ?? "9999") || a.number - b.number);
}

/** How a to-do's due date reads next to it, if it has one. */
export function todoDueText(todo: Pick<TodoView, "due">, today: string): string {
  if (todo.due === undefined) return "";
  if (todo.due < today) return ` (was due ${todo.due})`;
  return todo.due === today ? " (due today)" : ` (due ${todo.due})`;
}
