"use client";

import type { AssistantTaskView, TodoChange, TodoView } from "@software-factory/foreman";
import { isShownOpen, localDate, ORIGIN_NAMES, TODO_TEXT_LIMIT, todoDueText, todosInOrder } from "@software-factory/foreman/client";
import { CircleAlert, ListTodo } from "lucide-react";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import { Eyebrow } from "@/components/eyebrow";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useForemanOrders } from "@/hooks/use-foreman";
import { sendCommand } from "../send-command";
import { taskChatHref } from "./assistant-tab";

const WEEK_MS = 7 * 24 * 3_600_000;

/**
 * The To-dos tab (spec #263): the owner's open to-dos, overdue first, those
 * snoozed, and those done in the last 7 days, each with Done, Snooze and
 * Delete, and a form to add one. A to-do's words may come from mail through
 * the Assistant, so they show as plain text, never as links.
 */
export function AssistantTodos() {
  const { todos, assistantTasks } = useForemanOrders();
  const today = localDate(new Date(), Intl.DateTimeFormat().resolvedOptions().timeZone);
  const open = todosInOrder(todos.filter((todo) => isShownOpen(todo, today)));
  const snoozed = todos
    .filter((todo) => todo.status === "Open" && !isShownOpen(todo, today))
    .sort((a, b) => (a.snoozedUntil ?? "").localeCompare(b.snoozedUntil ?? "") || a.number - b.number);
  const done = todos
    .filter((todo) => todo.status === "Done" && Date.now() - Date.parse(todo.doneAt ?? todo.createdAt) < WEEK_MS)
    .sort((a, b) => (b.doneAt ?? "").localeCompare(a.doneAt ?? ""));
  const taskOf = (todo: TodoView) => (todo.taskId === undefined ? undefined : assistantTasks.find((task) => task.id === todo.taskId));

  return (
    <section aria-labelledby="todos-heading" className="flex max-w-3xl flex-col gap-5">
      <header className="flex flex-col gap-1">
        <Eyebrow id="todos-heading">To-dos</Eyebrow>
        <p className="m-0 text-sm text-muted-foreground">
          Add one here or send <code>todo</code> and what to do in Slack, Telegram or the chat. The Assistant adds the action items it finds, and the morning digest lists what&apos;s open.
        </p>
      </header>
      <NewTodoForm />
      <TodoGroup heading="Open" label="Open to-dos" empty="Nothing open." todos={open} today={today} taskOf={taskOf} />
      {snoozed.length > 0 && <TodoGroup heading="Snoozed" label="Snoozed to-dos" todos={snoozed} today={today} taskOf={taskOf} />}
      {done.length > 0 && <TodoGroup heading="Done in the last 7 days" label="Done to-dos" todos={done} today={today} taskOf={taskOf} />}
    </section>
  );
}

function TodoGroup({
  heading,
  label,
  empty,
  todos,
  today,
  taskOf,
}: {
  heading: string;
  label: string;
  empty?: string;
  todos: readonly TodoView[];
  today: string;
  taskOf: (todo: TodoView) => AssistantTaskView | undefined;
}) {
  return (
    <div className="flex flex-col gap-2">
      <h2 className="m-0 text-sm font-semibold">
        {heading} <span className="font-normal text-muted-foreground">({todos.length})</span>
      </h2>
      {todos.length === 0 ? (
        <p className="m-0 text-sm text-muted-foreground">{empty}</p>
      ) : (
        <ul aria-label={label} className="m-0 flex list-none flex-col gap-2 p-0">
          {todos.map((todo) => (
            <TodoRow key={todo.id} todo={todo} today={today} task={taskOf(todo)} />
          ))}
        </ul>
      )}
    </div>
  );
}

function TodoRow({ todo, today, task }: { todo: TodoView; today: string; task: AssistantTaskView | undefined }) {
  const change = (verb: TodoChange) => sendCommand({ type: "ChangeTodo", todoId: todo.id, change: verb, from: "ui" });
  const due = todoDueText(todo, today).trim().replace(/^\(|\)$/g, "");
  const snoozed = todo.status === "Open" && !isShownOpen(todo, today);
  const overdue = todo.status === "Open" && todo.due !== undefined && todo.due < today;

  return (
    <li className="flex flex-col gap-1.5 rounded-xl border border-border-subtle bg-card px-3.5 py-3 text-sm">
      <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        <ListTodo aria-hidden className="size-3.5 text-primary" />
        <strong className="font-semibold text-foreground">#{todo.number}</strong>
        {due !== "" && <span className={overdue ? "text-failed" : undefined}>· {due}</span>}
        {snoozed && <span>· snoozed until {todo.snoozedUntil}</span>}
        {todo.status === "Done" && todo.doneAt !== undefined && <span>· done {new Date(todo.doneAt).toLocaleDateString()}</span>}
        {todo.source === "owner" ? (
          <span>· added via {ORIGIN_NAMES[todo.from]}</span>
        ) : todo.taskId !== undefined ? (
          <span>
            ·{" "}
            <Link href={taskChatHref(todo.taskId)} className="text-link underline underline-offset-2">
              From the Assistant{task !== undefined && `: “${shortened(task.text)}”`}
            </Link>
          </span>
        ) : (
          <span>· from the Assistant</span>
        )}
      </span>
      <p className={`m-0 leading-relaxed break-words whitespace-pre-wrap ${todo.status === "Done" ? "text-muted-foreground line-through" : ""}`}>{todo.text}</p>
      <div className="flex flex-wrap items-center gap-2 pt-1">
        {todo.status === "Open" && (
          <Button size="xs" variant="outline" onClick={() => void change("done")}>
            Done
          </Button>
        )}
        {todo.status === "Open" && !snoozed && (
          <>
            <Button size="xs" variant="ghost" aria-label="Snooze until tomorrow" onClick={() => void change("snooze-tomorrow")}>
              Tomorrow
            </Button>
            <Button size="xs" variant="ghost" aria-label="Snooze until next week" onClick={() => void change("snooze-next-week")}>
              Next week
            </Button>
          </>
        )}
        <Button size="xs" variant="ghost" onClick={() => void change("delete")}>
          Delete
        </Button>
      </div>
    </li>
  );
}

/** A Task's request, short enough to name it in a link. */
function shortened(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > 60 ? `${line.slice(0, 59)}…` : line;
}

function NewTodoForm() {
  const [text, setText] = useState("");
  const [due, setDue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending) return;
    setSending(true);
    setError(null);
    const result = await sendCommand({ type: "AddTodo", text, ...(due !== "" && { due }), from: "ui" });
    if (result.ok) {
      setText("");
      setDue("");
    } else setError(result.error);
    setSending(false);
  }

  return (
    <form onSubmit={submit} aria-label="New to-do" className="flex flex-col gap-2.5 rounded-xl border border-border-subtle bg-card px-3.5 py-3">
      <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
        <Label>
          To-do
          <Input value={text} onChange={(e) => setText(e.target.value)} maxLength={TODO_TEXT_LIMIT} placeholder="Book the dentist" />
        </Label>
        <Label>
          Due
          <Input type="date" value={due} onChange={(e) => setDue(e.target.value)} />
        </Label>
      </div>
      {error && (
        <p role="alert" className="m-0 flex items-center gap-1.5 text-sm text-failed">
          <CircleAlert aria-hidden className="size-4 shrink-0" />
          {error}
        </p>
      )}
      <div>
        <Button type="submit" size="sm" disabled={sending}>
          Add to-do
        </Button>
      </div>
    </form>
  );
}
