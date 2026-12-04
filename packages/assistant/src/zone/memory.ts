import { appendFile, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { TaskCost } from "../protocol.ts";

/** One Task as the Assistant remembers it. */
export interface RememberedTask {
  readonly taskId: string;
  readonly text: string;
  /** ISO-8601: when the Task started. */
  readonly at: string;
  readonly result?: string;
  readonly failure?: string;
  readonly cost?: TaskCost;
}

/**
 * The Assistant's private memory. It lives in the Assistant's own data
 * folder, outside the Brain, where factory agents can't read it (ADR-0004).
 */
export interface AssistantMemory {
  remember(task: RememberedTask): Promise<void>;
  /** Every remembered Task, oldest first. */
  tasks(): Promise<readonly RememberedTask[]>;
}

/**
 * The remembered Tasks that best match the query's words, best match first
 * (newest first among equals). Tasks that share no word with it are left out.
 */
export async function recall(memory: AssistantMemory, query: string, limit = 5): Promise<readonly RememberedTask[]> {
  const words = query
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 1);
  const scored = (await memory.tasks()).map((task, index) => {
    const text = `${task.text} ${task.result ?? ""}`.toLowerCase();
    return { task, index, score: words.filter((word) => text.includes(word)).length };
  });
  return scored
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || b.index - a.index)
    .slice(0, limit)
    .map(({ task }) => task);
}

export class InMemoryAssistantMemory implements AssistantMemory {
  readonly #tasks: RememberedTask[] = [];
  async remember(task: RememberedTask): Promise<void> {
    this.#tasks.push(task);
  }
  async tasks(): Promise<readonly RememberedTask[]> {
    return [...this.#tasks];
  }
}

/** Memory as one JSON line per Task, in `tasks.jsonl` in the Assistant's data folder. */
export class FileAssistantMemory implements AssistantMemory {
  readonly #file: string;
  readonly #dir: string;
  constructor(dataDir: string) {
    this.#dir = dataDir;
    this.#file = join(dataDir, "tasks.jsonl");
  }
  async remember(task: RememberedTask): Promise<void> {
    await mkdir(this.#dir, { recursive: true, mode: 0o700 });
    await appendFile(this.#file, `${JSON.stringify(task)}\n`, { mode: 0o600 });
  }
  async tasks(): Promise<readonly RememberedTask[]> {
    let text: string;
    try {
      text = await readFile(this.#file, "utf8");
    } catch {
      return [];
    }
    return text
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => JSON.parse(line) as RememberedTask);
  }
}
