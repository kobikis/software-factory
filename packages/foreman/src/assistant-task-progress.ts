import type { AssistantTaskStep, AssistantTaskView } from "./assistant-tasks.ts";
import type { AssistantChecklistItem } from "./ports/assistant.ts";

/**
 * What every Surface shows of an Assistant Task while it works (ticket #265):
 * its steps, its checklist on a long job, and one status line. What the
 * Assistant reports crosses from another trust zone (ADR-0004), so only one
 * line of text per step or item is taken, cut to ASSISTANT_STEP_LIMIT.
 */

/** The longest step or checklist item kept. Twin: TASK_STEP_LIMIT in the assistant package's protocol.ts. */
export const ASSISTANT_STEP_LIMIT = 80;
/** How many lookups a Task may make before further calls are refused. Twin: TASK_LOOKUP_CAP in the assistant package's protocol.ts. */
export const ASSISTANT_LOOKUP_CAP = 40;
/** How many of a Task's latest steps it keeps. */
export const ASSISTANT_STEPS_KEPT = 20;
/** The most checklist items kept. */
export const ASSISTANT_CHECKLIST_LIMIT = 30;
/** The least time between two AssistantTaskProgressed events for one Task. */
export const ASSISTANT_PROGRESS_EVENT_MS = 5_000;

/** The factory line under an answer when the Task made all its lookups. */
export const STOPPED_LOOKING_LINE = `Stopped looking after ${ASSISTANT_LOOKUP_CAP} lookups.`;

/** A value the Assistant sent, as one line of text of at most ASSISTANT_STEP_LIMIT characters; undefined when it isn't text or is blank. */
export function progressLine(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const line = value.replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, " ").trim();
  if (line === "") return undefined;
  return line.length <= ASSISTANT_STEP_LIMIT ? line : `${line.slice(0, ASSISTANT_STEP_LIMIT - 1)}…`;
}

const STATUSES: ReadonlySet<unknown> = new Set(["pending", "in_progress", "completed"]);

/** A checklist the Assistant sent: each item with one line of text and a known status, at most ASSISTANT_CHECKLIST_LIMIT; undefined when none is. */
export function progressChecklist(value: unknown): readonly AssistantChecklistItem[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items = value.flatMap((item: unknown): AssistantChecklistItem[] => {
    const { text, status } = (typeof item === "object" && item !== null ? item : {}) as Record<string, unknown>;
    const line = progressLine(text);
    return line === undefined || !STATUSES.has(status) ? [] : [{ text: line, status: status as AssistantChecklistItem["status"] }];
  });
  return items.length === 0 ? undefined : items.slice(0, ASSISTANT_CHECKLIST_LIMIT);
}

/** The Task with what the Assistant reported at `at`: a new step, or its checklist. Undefined when the report held neither. */
export function withProgress(task: AssistantTaskView, report: { readonly step?: unknown; readonly checklist?: unknown }, at: string): AssistantTaskView | undefined {
  const step = progressLine(report.step);
  const checklist = progressChecklist(report.checklist);
  if (step === undefined && checklist === undefined) return undefined;
  const steps: readonly AssistantTaskStep[] | undefined = step === undefined ? task.steps : [...(task.steps ?? []), { at, text: step }].slice(-ASSISTANT_STEPS_KEPT);
  return {
    ...task,
    ...(steps !== undefined && { steps, stepCount: (task.stepCount ?? 0) + (step === undefined ? 0 : 1) }),
    ...(checklist !== undefined && { checklist }),
  };
}

/** A duration as people say it: "45s", "2m 05s", "1h 02m". */
export function taskDurationText(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

/** How long the Task worked: until it ended, or until `now`. */
function worked(task: AssistantTaskView, now: string): string {
  return taskDurationText(Date.parse(task.endedAt ?? now) - Date.parse(task.startedAt));
}

/** "2 of 5 done": how far the Task's checklist is, or undefined without one. */
export function assistantChecklistCount(task: AssistantTaskView): string | undefined {
  const list = task.checklist;
  if (list === undefined || list.length === 0) return undefined;
  return `${list.filter((item) => item.status === "completed").length} of ${list.length} done`;
}

/**
 * The Task's status in one line, as Slack and Telegram edit their "working on
 * it" message: "Working (1m 20s): Reading Gmail (search_threads) · 2 of 5
 * done" while it works, then "Done in 2m 05s" or "Failed after 2m 05s".
 */
export function assistantTaskStatusLine(task: AssistantTaskView, now: string): string {
  if (task.status === "Done") return `Done in ${worked(task, now)}`;
  if (task.status === "Failed") return `Failed after ${worked(task, now)}`;
  const latest = task.steps?.at(-1)?.text;
  const count = assistantChecklistCount(task);
  return `Working (${worked(task, now)})${latest === undefined ? "" : `: ${latest}`}${count === undefined ? "" : ` · ${count}`}`;
}

/** A Task's steps folded into one line once it ended: "12 steps, 2m 05s". */
export function assistantTaskStepsSummary(task: AssistantTaskView): string {
  const count = task.stepCount ?? task.steps?.length ?? 0;
  return `${count} ${count === 1 ? "step" : "steps"}, ${worked(task, task.endedAt ?? task.startedAt)}`;
}
