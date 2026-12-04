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

/** One heartbeat as the Assistant remembers it: the digest it wrote, and what it flagged as urgent. */
export interface RememberedHeartbeat {
  readonly heartbeatId: string;
  /** ISO-8601: when the heartbeat was for. */
  readonly at: string;
  readonly digest?: string;
  /** Keys of the urgent things it told the owner about, so it tells them once. */
  readonly alerted: readonly string[];
}

/**
 * The Assistant's private memory. It lives in the Assistant's own data
 * folder, outside the Brain, where factory agents can't read it (ADR-0004).
 */
export interface AssistantMemory {
  remember(task: RememberedTask): Promise<void>;
  /** Every remembered Task, oldest first. */
  tasks(): Promise<readonly RememberedTask[]>;
  rememberHeartbeat(heartbeat: RememberedHeartbeat): Promise<void>;
  /** Every remembered heartbeat, oldest first. */
  heartbeats(): Promise<readonly RememberedHeartbeat[]>;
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
  readonly #heartbeats: RememberedHeartbeat[] = [];
  async remember(task: RememberedTask): Promise<void> {
    this.#tasks.push(task);
  }
  async tasks(): Promise<readonly RememberedTask[]> {
    return [...this.#tasks];
  }
  async rememberHeartbeat(heartbeat: RememberedHeartbeat): Promise<void> {
    this.#heartbeats.push(heartbeat);
  }
  async heartbeats(): Promise<readonly RememberedHeartbeat[]> {
    return [...this.#heartbeats];
  }
}

/**
 * Memory as JSON lines in the Assistant's data folder: `tasks.jsonl` and
 * `heartbeats.jsonl`, readable by the owner's user only.
 */
export class FileAssistantMemory implements AssistantMemory {
  readonly #dir: string;
  constructor(dataDir: string) {
    this.#dir = dataDir;
  }
  remember(task: RememberedTask): Promise<void> {
    return this.#append("tasks.jsonl", task);
  }
  tasks(): Promise<readonly RememberedTask[]> {
    return this.#read<RememberedTask>("tasks.jsonl");
  }
  rememberHeartbeat(heartbeat: RememberedHeartbeat): Promise<void> {
    return this.#append("heartbeats.jsonl", heartbeat);
  }
  heartbeats(): Promise<readonly RememberedHeartbeat[]> {
    return this.#read<RememberedHeartbeat>("heartbeats.jsonl");
  }
  async #append(file: string, entry: unknown): Promise<void> {
    await mkdir(this.#dir, { recursive: true, mode: 0o700 });
    await appendFile(join(this.#dir, file), `${JSON.stringify(entry)}\n`, { mode: 0o600 });
  }
  async #read<T>(file: string): Promise<readonly T[]> {
    let text: string;
    try {
      text = await readFile(join(this.#dir, file), "utf8");
    } catch {
      return [];
    }
    return text
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => JSON.parse(line) as T);
  }
}
