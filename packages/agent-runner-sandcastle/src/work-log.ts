import { COMPLETE } from "./reply.ts";

/** A shell command that runs tests, by the usual runners' names. */
const TEST_COMMAND = /\b(test|tests|vitest|jest|pytest|mocha|rspec|playwright|phpunit|go test|cargo test|mvn test|gradle test)\b/;

/** How much of the agent's latest output the log keeps. */
export const TAIL_CHARACTERS = 8_000;
/** How much of a test command's output the log keeps: its end, where the summary is. */
export const TEST_OUTPUT_CHARACTERS = 20_000;

/**
 * What a working Run said and saw lately, read from Claude Code's stream-json
 * lines across its turns, for the Supervisor: the tail of its output (its
 * words and its tools' results) and the output of the latest test command it
 * ran. Subagents' lines count too; they are the Run's work.
 */
export class WorkLog {
  #tail = "";
  #testOutput: string | undefined;
  #saidDone = false;
  /** Tool calls that ran tests, by tool_use id, until their result arrives. */
  readonly #testCalls = new Set<string>();

  get tail(): string | undefined {
    return this.#tail === "" ? undefined : this.#tail;
  }

  get testOutput(): string | undefined {
    return this.#testOutput;
  }

  /** Whether the agent's latest words end its work, so that only the finish check is still at work. Working on takes it back. */
  get saidDone(): boolean {
    return this.#saidDone;
  }

  read(rawLine: string): void {
    const trimmed = rawLine.trim();
    if (!trimmed.startsWith("{")) return;
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      return;
    }
    const content = (message.message as { content?: unknown } | undefined)?.content;
    if (!Array.isArray(content)) return;
    // A subagent's words end its own work only.
    const own = message.type === "assistant" && (message.parent_tool_use_id ?? null) === null;
    if (own) this.#saidDone = (content as Record<string, unknown>[]).some((part) => part.type === "text" && typeof part.text === "string" && part.text.includes(COMPLETE));
    for (const part of content as Record<string, unknown>[]) {
      if (message.type === "assistant" && part.type === "text" && typeof part.text === "string") this.#add(part.text);
      if (message.type === "assistant" && part.type === "tool_use") {
        const input = (part.input ?? {}) as Record<string, unknown>;
        const command = typeof input.command === "string" ? input.command : undefined;
        if (part.name === "Bash" && command !== undefined && TEST_COMMAND.test(command) && typeof part.id === "string") {
          this.#testCalls.add(part.id);
        }
        this.#add(`$ ${String(part.name)} ${command ?? JSON.stringify(input)}`);
      }
      if (message.type === "user" && part.type === "tool_result") {
        const output = resultText(part.content);
        this.#add(output);
        if (typeof part.tool_use_id === "string" && this.#testCalls.delete(part.tool_use_id)) {
          this.#testOutput = output.length > TEST_OUTPUT_CHARACTERS ? output.slice(-TEST_OUTPUT_CHARACTERS) : output;
        }
      }
    }
  }

  #add(text: string): void {
    if (text === "") return;
    this.#tail = `${this.#tail}${this.#tail === "" ? "" : "\n"}${text}`.slice(-TAIL_CHARACTERS);
  }
}

function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return (content as Record<string, unknown>[])
    .flatMap((part) => (part.type === "text" && typeof part.text === "string" ? [part.text] : []))
    .join("\n");
}
