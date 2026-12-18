import type { AssistantChecklistItem, AssistantTaskView } from "@software-factory/foreman";
import { assistantChecklistCount, assistantTaskStepsSummary } from "@software-factory/foreman/client";
import { Circle, CircleCheck, LoaderCircle } from "lucide-react";

const CHECKLIST_STATUS: Record<AssistantChecklistItem["status"], string> = { completed: "done", in_progress: "in progress", pending: "to do" };

/**
 * What a Task is doing, under the owner's question (ticket #265): while it
 * works, a live line with its latest step and the checklist it keeps on a
 * long job; once it ends, its steps folded into one line ("12 steps, 2m 05s")
 * that opens to show them. Steps are the Assistant's tool calls by name and
 * arguments, shown as text.
 */
export function AssistantTaskProgress({ task }: { task: AssistantTaskView }) {
  const latest = task.steps?.at(-1)?.text;
  if (task.status === "Working") {
    if (latest === undefined && task.checklist === undefined) return null;
    return (
      <>
        {latest !== undefined && (
          <p role="status" data-testid="assistant-progress" className="m-0 truncate text-xs text-working">
            {latest}
          </p>
        )}
        {task.checklist !== undefined && task.checklist.length > 0 && <Checklist task={task} items={task.checklist} />}
      </>
    );
  }
  if (task.steps === undefined || task.steps.length === 0) return null;
  return (
    <details data-testid="assistant-steps" className="text-xs text-muted-foreground">
      {/* py-1: a 24px target, apart from the "What it looked up" link just above (WCAG 2.2 target size). */}
      <summary className="cursor-pointer py-1 select-none">{assistantTaskStepsSummary(task)}</summary>
      <ol className="mt-1 mb-0 flex list-decimal flex-col gap-0.5 pl-5">
        {task.steps.map((step, index) => (
          <li key={`${index}:${step.at}`}>{step.text}</li>
        ))}
      </ol>
      {task.checklist !== undefined && task.checklist.length > 0 && <Checklist task={task} items={task.checklist} />}
    </details>
  );
}

/** The model's checklist: each item with an icon and, for a screen reader, where it is. */
function Checklist({ task, items }: { task: AssistantTaskView; items: readonly AssistantChecklistItem[] }) {
  return (
    <ul aria-label={`Checklist, ${assistantChecklistCount(task) ?? ""}`} className="m-0 flex list-none flex-col gap-0.5 p-0 text-xs">
      {items.map((item, index) => (
        <li key={`${index}:${item.text}`} className="flex items-center gap-1.5">
          {item.status === "completed" ? (
            <CircleCheck aria-hidden className="size-3.5 shrink-0 text-done" />
          ) : item.status === "in_progress" ? (
            <LoaderCircle aria-hidden className="size-3.5 shrink-0 text-working motion-safe:animate-spin" />
          ) : (
            <Circle aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          )}
          <span className="sr-only">{CHECKLIST_STATUS[item.status]}</span>
          {item.text}
        </li>
      ))}
    </ul>
  );
}
