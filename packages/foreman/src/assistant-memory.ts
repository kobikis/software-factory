import type { AssistantMemoryCommand, CommandResult } from "./commands.ts";
import type { AssistantMemoryChangeKind, ForemanEvent } from "./events.ts";
import type { Surface } from "./orders.ts";
import type { AssistantMemoryChange, AssistantMemoryPage, AssistantMemoryQuery, AssistantPort } from "./ports/index.ts";

/** The most memory entries one page may hold: what the owner views, never the whole memory. */
export const ASSISTANT_MEMORY_PAGE_LIMIT = 100;

/** How many memory entries a page holds unless the Surface asks for another number. */
export const ASSISTANT_MEMORY_PAGE_SIZE = 20;

const FORGOTTEN_ALREADY = "The Assistant doesn't remember that (it may be forgotten already).";

function isSurface(value: unknown): value is Surface {
  return value === "ui" || value === "slack";
}

/**
 * The owner's review of the Assistant's memory (README "Assistant memory").
 * The memory stays in the Assistant's trust zone (ADR-0004): each page is
 * read from the Assistant when a Surface asks, handed over and not kept.
 * Forgetting and pausing are recorded as events that name what changed and
 * never what the memory said.
 */
export function createAssistantMemoryReview(host: {
  readonly assistant: AssistantPort;
  now(): string;
  /** Runs `work` in turn with the Foreman's other commands. */
  serially<T>(work: () => Promise<T>): Promise<T>;
  emit(event: ForemanEvent): Promise<void>;
  /** The Assistant forgot a memory entry, or everything: its Tasks leave their conversations' context. Called in turn, before the event. */
  forgotten?(entryId: string | "everything"): void;
}) {
  /** The page the owner is viewing, read from the Assistant now. */
  function page(query: { readonly search?: string | undefined; readonly limit?: number | undefined }): Promise<AssistantMemoryPage> {
    const limit = Number.isSafeInteger(query.limit) && query.limit! >= 1 ? Math.min(query.limit!, ASSISTANT_MEMORY_PAGE_LIMIT) : ASSISTANT_MEMORY_PAGE_SIZE;
    const search = typeof query.search === "string" ? query.search.trim() : "";
    const asked: AssistantMemoryQuery = { ...(search !== "" && { search }), limit };
    return host.assistant.listMemory(asked);
  }

  /**
   * Forgets or pauses. The Assistant is asked outside the Foreman's queue (it
   * may take a moment to start), and the event is recorded in turn.
   */
  async function change(command: AssistantMemoryCommand): Promise<CommandResult<AssistantMemoryCommand>> {
    if (!isSurface(command.from)) return { ok: false, error: "A memory change must say which Surface it came from." };
    let asked: AssistantMemoryChange;
    let kind: AssistantMemoryChangeKind;
    if (command.type === "ForgetAssistantMemory") {
      if (typeof command.entryId !== "string" || command.entryId.trim() === "") return { ok: false, error: "Say which memory to forget." };
      asked = { forget: command.entryId };
      kind = "Forgot";
    } else if (command.type === "ForgetAllAssistantMemory") {
      asked = { forgetEverything: true };
      kind = "ForgotEverything";
    } else {
      if (typeof command.paused !== "boolean") return { ok: false, error: "Say whether to pause the Assistant's memory." };
      asked = { paused: command.paused };
      kind = command.paused ? "Paused" : "Resumed";
    }
    let outcome;
    try {
      outcome = await host.assistant.changeMemory(asked);
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
    if (kind === "Forgot" && outcome.forgotten === 0) return { ok: false, error: FORGOTTEN_ALREADY };
    await host.serially(() => {
      if (kind === "Forgot" && command.type === "ForgetAssistantMemory") host.forgotten?.(command.entryId);
      if (kind === "ForgotEverything") host.forgotten?.("everything");
      return host.emit({
        type: "AssistantMemoryChanged",
        at: host.now(),
        change: kind,
        ...(command.type === "ForgetAssistantMemory" && { entryId: command.entryId }),
        forgotten: outcome.forgotten,
        from: command.from,
      });
    });
    return { ok: true, forgotten: outcome.forgotten, paused: outcome.paused };
  }

  return { page, change };
}

/** Whether a command is one of the memory commands, which the Foreman runs outside its queue. */
export function isAssistantMemoryCommand(command: unknown): command is AssistantMemoryCommand {
  const type = typeof command === "object" && command !== null ? (command as { type?: unknown }).type : undefined;
  return type === "ForgetAssistantMemory" || type === "ForgetAllAssistantMemory" || type === "PauseAssistantMemory";
}
