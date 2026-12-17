import type { AssistantTaskView } from "./assistant-tasks.ts";
import { surfacePlace } from "./orders.ts";
import type { AssistantMemoryEntry, AssistantMemoryPage } from "./ports/index.ts";

/** The mark on a memory made while the Assistant read untrusted content (mail, the calendar, Drive, the web). */
export const MEMORY_EXTERNAL_LABEL = "from external content";

/** What a memory entry is about: the owner's request, or the digest. */
export function memoryEntryTitle(entry: AssistantMemoryEntry): string {
  return entry.kind === "digest" ? "Morning digest" : (entry.request || entry.attachments?.join(", ") || "A Task");
}

/**
 * Which Task a memory came from: where the owner asked it, or that a
 * schedule did, when the factory still has the Task; else the Task's id.
 */
export function memoryEntrySource(entry: AssistantMemoryEntry, tasks: readonly AssistantTaskView[]): string {
  if (entry.kind === "digest") return "From a heartbeat's digest";
  const task = tasks.find((candidate) => candidate.id === entry.taskId);
  if (!task) return `From Task ${(entry.taskId ?? "").slice(0, 8)}`;
  return task.scheduleId !== undefined ? "From a scheduled Task" : `From a Task asked in ${surfacePlace(task.from)}`;
}

function memories(count: number): string {
  return count === 1 ? "1 memory" : `${count} memories`;
}

/** One line about a page of memory: how many there are, how many it shows, and whether memory is paused. */
export function memoryPageSummary(page: AssistantMemoryPage, search?: string): string {
  const searched = search !== undefined && search.trim() !== "";
  const shown = page.entries.length;
  let line: string;
  if (page.total === 0) line = searched ? `Nothing it remembers matches “${search!.trim()}”.` : "The Assistant remembers nothing yet.";
  else if (shown < page.total) line = `Showing the newest ${shown} of ${memories(page.total)}${searched ? ` matching “${search!.trim()}”` : ""}.`;
  else line = searched ? `${memories(page.total)} ${page.total === 1 ? "matches" : "match"} “${search!.trim()}”.` : `${memories(page.total)}.`;
  return page.paused ? `${line} Memory is paused: nothing new is remembered.` : line;
}
