import { basename } from "node:path";
import { LIBRARY_PLUGIN, TASK_LOOKUP_CAP, TASK_STEP_LIMIT, type TaskChecklistItem, type TaskChecklistStatus, type TaskMcpConnection } from "../protocol.ts";
import { ASSISTANT_TOOL_SERVER } from "./tools.ts";

/**
 * What a Task shows of its work while it runs (ticket #265): each tool call as
 * a step in one line, by its name and arguments and never what it found, the
 * model's own checklist on a long job, and a stop for a Task that goes round
 * in circles. Both runtimes use these, so a step reads the same on Claude and
 * on a local model.
 */

/** Claude Code's planning tool: the model's own checklist, kept in its context. It reads and changes nothing. */
export const CHECKLIST_TOOL = "TodoWrite";

/** One line of at most TASK_STEP_LIMIT characters: control characters and runs of spaces become one space, and a longer line ends in "…". */
export function oneLine(text: string, limit = TASK_STEP_LIMIT): string {
  const line = text.replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, " ").trim();
  return line.length <= limit ? line : `${line.slice(0, limit - 1)}…`;
}

const text = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value : typeof value === "number" ? String(value) : undefined);
const quoted = (value: unknown): string => `"${text(value) ?? ""}"`;

/** The tool's name without the Assistant's own server's prefix, as a local model calls it. */
function bare(toolName: string): string {
  const prefix = `mcp__${ASSISTANT_TOOL_SERVER}__`;
  return toolName.startsWith(prefix) ? toolName.slice(prefix.length) : toolName;
}

/** A connection's name as the owner reads it: "gmail" is Gmail. */
const connectionName = (name: string): string => `${name.charAt(0).toUpperCase()}${name.slice(1)}`;

/** What a call to one of the Assistant's own lookups is doing, in words. */
function lookupStep(name: string, input: Record<string, unknown>): string | undefined {
  switch (name) {
    case "WebSearch":
      return `Searching the web for ${quoted(input.query)}`;
    case "web_fetch":
      return `Reading ${text(input.url) ?? "a web page"}`;
    case "github_search":
      return `Searching GitHub for ${quoted(input.query)}`;
    case "github_read":
      return `Reading ${text(input.repo) ?? "a repo"}#${text(input.number) ?? "?"}`;
    case "github_file": {
      const repo = text(input.repo) ?? "a repo";
      const path = text(input.path);
      return `Reading ${path === undefined ? repo : `${repo}/${path.replace(/^\/+/, "")}`}${text(input.ref) === undefined ? "" : `@${text(input.ref)}`}`;
    }
    case "github_ci": {
      const where = text(input.pr) !== undefined ? `#${text(input.pr)}` : text(input.ref) !== undefined ? `@${text(input.ref)}` : "";
      return `Checking CI on ${text(input.repo) ?? "a repo"}${where}`;
    }
    case "github_notifications":
      return "Reading your GitHub notifications";
    case "memory_recall":
      return `Recalling earlier Tasks about ${quoted(input.query)}`;
    case "note_recall":
      return "Looking at your notes";
    case "order_status":
      return text(input.order_id) === undefined ? "Checking your latest Order" : `Checking Order ${text(input.order_id)}`;
    case "Skill": {
      const named = text(input.skill)?.trim() ?? "";
      return `Loading the ${named.startsWith(`${LIBRARY_PLUGIN}:`) ? named.slice(LIBRARY_PLUGIN.length + 1) : named} skill`;
    }
    case "Read":
      return `Reading a Skill's file ${basename(text(input.file_path) ?? "")}`;
    default:
      return undefined;
  }
}

/**
 * A tool call as a step: its name and arguments in words, in one line of at
 * most TASK_STEP_LIMIT characters, never its result. An MCP connection's tool
 * reads "Reading Gmail (search_threads)", or for an Ask tool, that the call
 * goes to the owner. Undefined for the checklist tool, which is no step.
 */
export function stepOf(toolName: string, input: unknown, mcp: readonly TaskMcpConnection[] = []): string | undefined {
  if (toolName === CHECKLIST_TOOL) return undefined;
  const args = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
  const name = bare(toolName);
  const own = lookupStep(name, args);
  if (own !== undefined) return oneLine(own);
  for (const connection of mcp) {
    const tool = connection.tools.find((candidate) => `${connection.name}__${candidate.name}` === name);
    if (tool === undefined) continue;
    const label = `${connectionName(connection.name)} (${tool.name})`;
    return oneLine(tool.switch === "ask" ? `Proposing ${label} for your approval` : `Reading ${label}`);
  }
  return oneLine(`Using ${name}`);
}

const STATUSES: ReadonlySet<string> = new Set<TaskChecklistStatus>(["pending", "in_progress", "completed"]);
/** The most checklist items a Task shows. */
export const CHECKLIST_LIMIT = 30;

/** The checklist a TodoWrite call holds (its `todos`: `content` and `status`), each item in one line; undefined when it holds none. */
export function checklistOf(input: unknown): readonly TaskChecklistItem[] | undefined {
  const todos = (input as { todos?: unknown } | null | undefined)?.todos;
  if (!Array.isArray(todos)) return undefined;
  const items = todos.flatMap((todo: unknown): TaskChecklistItem[] => {
    const { content, status } = (todo ?? {}) as { content?: unknown; status?: unknown };
    if (typeof content !== "string" || typeof status !== "string" || !STATUSES.has(status)) return [];
    const line = oneLine(content);
    return line === "" ? [] : [{ text: line, status: status as TaskChecklistStatus }];
  });
  return items.length === 0 ? undefined : items.slice(0, CHECKLIST_LIMIT);
}

/** A call's arguments in one canonical form, keys sorted at every level, so the same arguments in another order count as the same. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/**
 * The stop for a Task that goes round in circles. `check` is asked about each
 * call the Task's guard already allows: the third call of the same tool with
 * the same arguments is refused, and once the Task made TASK_LOOKUP_CAP calls,
 * every further one is, the first such refusal telling `stopped`. A refusal is
 * what the model is told; a refused call isn't counted. The checklist tool is
 * no lookup, and never counts.
 */
export function loopStop(stopped?: () => void, cap = TASK_LOOKUP_CAP) {
  const seen = new Map<string, number>();
  let calls = 0;
  let told = false;
  return {
    check(toolName: string, input: unknown): string | undefined {
      if (toolName === CHECKLIST_TOOL) return undefined;
      const key = `${toolName}\u0000${canonical(input ?? {})}`;
      const before = seen.get(key) ?? 0;
      if (before >= 2) return `You already called ${toolName} with these arguments twice; answer with what you have.`;
      if (calls >= cap) {
        if (!told) {
          told = true;
          stopped?.();
        }
        return `You already made ${cap} lookups in this Task; answer with what you have.`;
      }
      seen.set(key, before + 1);
      calls += 1;
      return undefined;
    },
  };
}
