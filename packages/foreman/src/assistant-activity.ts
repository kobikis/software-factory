import type { ClearAssistantActivity, CommandResult } from "./commands.ts";
import type { AssistantTaskView } from "./assistant-tasks.ts";
import type { ForemanEvent } from "./events.ts";
import type { AssistantAccessEntry, AssistantLookupTool, AssistantPort } from "./ports/assistant.ts";
import { errorText, plural } from "./text.ts";

/**
 * What the Assistant read (README "What the Assistant read"): its Assistant activity
 * stays in its own trust zone (ADR-0004), and the factory asks for it each
 * time a Surface shows it, so the factory never keeps a copy. Clearing it is
 * the owner's call, recorded as an event that says how many entries went
 * and nothing they held.
 */
export function createAssistantActivity(host: { assistant: AssistantPort; now(): string; emit(event: ForemanEvent): Promise<void> }) {
  return {
    entries: (): Promise<readonly AssistantAccessEntry[]> => host.assistant.accessLog(),
    async clear(command: ClearAssistantActivity): Promise<CommandResult<ClearAssistantActivity>> {
      let removed: number;
      try {
        removed = await host.assistant.clearAccessLog();
      } catch (error) {
        return { ok: false, error: `The Assistant couldn't clear its activity: ${errorText(error)}` };
      }
      await host.emit({ type: "AssistantActivityCleared", at: host.now(), from: command.from, removed });
      return { ok: true, removed };
    },
  };
}

/** Each lookup tool, as the owner reads it. */
export const ASSISTANT_LOOKUP_LABELS: Record<AssistantLookupTool, string> = {
  gmail_search: "Gmail search",
  calendar_events: "Calendar listing",
  drive_search: "Drive search",
  drive_read: "Drive read",
  github_search: "GitHub search",
  github_read: "GitHub issue or PR",
  github_file: "GitHub file",
  github_ci: "GitHub CI",
  github_notifications: "GitHub notifications",
  web_fetch: "Web page",
  web_search: "Web search",
  memory_recall: "Memory recall",
  order_status: "Order status",
  mcp_call: "MCP call",
};

/** The lookup tools a filter offers one by one. MCP calls are offered by connection instead (`assistantActivityFilters`). */
export const ASSISTANT_LOOKUP_TOOLS = (Object.keys(ASSISTANT_LOOKUP_LABELS) as AssistantLookupTool[]).filter((tool) => tool !== "mcp_call");

/** What the Activity filter narrows to: one lookup tool, or one MCP connection's calls. */
export interface AssistantActivityFilter {
  readonly tool?: AssistantLookupTool | undefined;
  readonly connection?: string | undefined;
}

/** A filter's value for one MCP connection's calls. */
const MCP_FILTER_PREFIX = "mcp:";

/**
 * The Activity filter's choices, each a value and its label: every lookup
 * tool, then each MCP connection (`MCP: <name>`): the owner's now, and any
 * other the log still holds calls of.
 */
export function assistantActivityFilters(entries: readonly AssistantAccessEntry[], connections: readonly string[]): { value: string; label: string }[] {
  const named = [...new Set([...connections, ...entries.flatMap((entry) => (entry.mcp === undefined ? [] : [entry.mcp.connection]))])];
  return [
    ...ASSISTANT_LOOKUP_TOOLS.map((tool) => ({ value: tool, label: ASSISTANT_LOOKUP_LABELS[tool] })),
    ...named.map((connection) => ({ value: `${MCP_FILTER_PREFIX}${connection}`, label: `MCP: ${connection}` })),
  ];
}

/** A filter's value (from `assistantActivityFilters`) as what it narrows to; anything else narrows to nothing. */
export function assistantActivityFilter(value: string): AssistantActivityFilter {
  if (value.startsWith(MCP_FILTER_PREFIX) && value.length > MCP_FILTER_PREFIX.length) return { connection: value.slice(MCP_FILTER_PREFIX.length) };
  return (ASSISTANT_LOOKUP_TOOLS as readonly string[]).includes(value) ? { tool: value as AssistantLookupTool } : {};
}

/** How many lookups Slack's `assistant activity` shows. */
export const SLACK_ACTIVITY_COUNT = 10;

const TITLE_LENGTH = 80;

/**
 * One lookup in a line: which tool, the query as given, and how many results
 * came back (or why none did). An MCP call says which connection and tool,
 * its arguments, and whether it worked: never what it answered.
 */
export function assistantActivityLine(entry: AssistantAccessEntry): string {
  const query = entry.query.trim() === "" ? "(everything)" : `“${entry.query}”`;
  if (entry.tool === "mcp_call") {
    const outcome = entry.outcome === "not-connected" ? "not reachable" : entry.outcome === "failed" ? "failed" : "succeeded";
    // An approved call to an Ask tool, which the gateway made on the owner's word (ADR-0017).
    const approved = entry.mcp?.approved === true ? " (approved by you)" : "";
    return `MCP ${entry.mcp?.connection ?? "(unknown)"} · ${entry.mcp?.tool ?? "(unknown)"}${approved} ${query}: ${outcome}`;
  }
  const found =
    entry.outcome === "not-connected"
      ? "not connected"
      : entry.outcome === "failed"
        ? "failed"
        : entry.results === 0
          ? "no results"
          : plural(entry.results, "result");
  return `${ASSISTANT_LOOKUP_LABELS[entry.tool]} ${query}: ${found}`;
}

/** What a lookup was for: the Task, by the owner's own words for it, a heartbeat, the morning digest, or a schedule's skip check. */
export function assistantActivityTitle(entry: AssistantAccessEntry, tasks: readonly AssistantTaskView[]): string {
  if (entry.source === "heartbeat") return "Heartbeat (urgent check)";
  if (entry.source === "digest") return "Morning digest";
  if (entry.source === "schedule") return "Schedule skip check";
  const task = tasks.find((candidate) => candidate.id === entry.sourceId);
  if (task === undefined) return `Task ${entry.sourceId}`;
  const words = task.text.replace(/\s+/g, " ").trim();
  return `Task: ${words.length > TITLE_LENGTH ? `${words.slice(0, TITLE_LENGTH - 1)}…` : words}`;
}

export interface AssistantActivityGroup {
  /** `task:<id>`, `heartbeat:<id>`, `digest:<id>` or `schedule:<id>`. */
  readonly key: string;
  readonly title: string;
  /** Set for a Task's lookups. */
  readonly taskId?: string;
  /** Its lookups, newest first. */
  readonly entries: readonly AssistantAccessEntry[];
}

/**
 * The lookups grouped by what they were for, the group with the latest
 * lookup first; with `tool`, only that tool's lookups; with `connection`,
 * only the calls to that MCP connection's tools; with `taskId`, only
 * that Task's.
 */
export function assistantActivityGroups(
  entries: readonly AssistantAccessEntry[],
  tasks: readonly AssistantTaskView[],
  { tool, connection, taskId }: AssistantActivityFilter & { readonly taskId?: string | undefined } = {},
): AssistantActivityGroup[] {
  const groups = new Map<string, { title: string; taskId?: string; entries: AssistantAccessEntry[] }>();
  for (const entry of entries.toSorted((a, b) => b.at.localeCompare(a.at))) {
    if (tool !== undefined && entry.tool !== tool) continue;
    if (connection !== undefined && entry.mcp?.connection !== connection) continue;
    if (taskId !== undefined && (entry.source !== "task" || entry.sourceId !== taskId)) continue;
    const key = `${entry.source}:${entry.sourceId}`;
    let group = groups.get(key);
    if (group === undefined) {
      group = { title: assistantActivityTitle(entry, tasks), ...(entry.source === "task" && { taskId: entry.sourceId }), entries: [] };
      groups.set(key, group);
    }
    group.entries.push(entry);
  }
  return [...groups].map(([key, group]) => ({ key, ...group }));
}

/** The latest lookups, newest first, each with what it was for and its line: what Slack's `assistant activity` lists. */
export function latestAssistantActivity(
  entries: readonly AssistantAccessEntry[],
  tasks: readonly AssistantTaskView[],
  count = SLACK_ACTIVITY_COUNT,
): { entry: AssistantAccessEntry; title: string; line: string }[] {
  return entries
    .toSorted((a, b) => b.at.localeCompare(a.at))
    .slice(0, count)
    .map((entry) => ({ entry, title: assistantActivityTitle(entry, tasks), line: assistantActivityLine(entry) }));
}
