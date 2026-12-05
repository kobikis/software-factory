import { appendFile, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { MemoryEntry, TaskCost } from "../protocol.ts";

/** One Task as the Assistant remembers it. */
export interface RememberedTask {
  readonly taskId: string;
  readonly text: string;
  /** ISO-8601: when the Task started. */
  readonly at: string;
  readonly result?: string;
  readonly failure?: string;
  readonly cost?: TaskCost;
  /** The Task read untrusted content (mail, the calendar, Drive, the web) before it was remembered. */
  readonly external?: true;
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
 * The owner can review it: forget an entry or everything, and pause new
 * memories.
 */
export interface AssistantMemory {
  remember(task: RememberedTask): Promise<void>;
  /** Every remembered Task, oldest first. */
  tasks(): Promise<readonly RememberedTask[]>;
  rememberHeartbeat(heartbeat: RememberedHeartbeat): Promise<void>;
  /** Every remembered heartbeat, oldest first. */
  heartbeats(): Promise<readonly RememberedHeartbeat[]>;
  /** Forgets one entry, by its MemoryEntry id; resolves with how many were forgotten, 0 or 1. */
  forget(entryId: string): Promise<number>;
  /** Forgets everything; resolves with how many entries the owner could see that were forgotten. */
  forgetAll(): Promise<number>;
  /** Whether the owner paused new memories. */
  paused(): Promise<boolean>;
  setPaused(paused: boolean): Promise<void>;
}

/** The id a Task's memory goes by. */
export function taskEntryId(taskId: string): string {
  return `task:${taskId}`;
}

/** The id a heartbeat's memory goes by. */
export function heartbeatEntryId(heartbeatId: string): string {
  return `digest:${heartbeatId}`;
}

/** The words of a query, lowercased, as recall and search match them. */
function wordsOf(query: string): string[] {
  return query
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 1);
}

/**
 * The remembered Tasks that best match the query's words, best match first
 * (newest first among equals). Tasks that share no word with it are left out.
 */
export async function recall(memory: AssistantMemory, query: string, limit = 5): Promise<readonly RememberedTask[]> {
  const words = wordsOf(query);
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

/**
 * What the owner sees of the memory: every remembered Task, and every
 * heartbeat that wrote a digest (one that only noted what it alerted about
 * holds nothing to review), newest first. With `search`, only the entries
 * holding every one of its words. `total` counts them all; `entries` is the
 * first `limit`.
 */
export async function listMemory(
  memory: AssistantMemory,
  { search, limit }: { readonly search?: string | undefined; readonly limit: number },
): Promise<{ entries: readonly MemoryEntry[]; total: number }> {
  const tasks = (await memory.tasks()).map(
    (task): MemoryEntry => ({
      id: taskEntryId(task.taskId),
      kind: "task",
      taskId: task.taskId,
      at: task.at,
      request: task.text,
      content: task.result ?? task.failure ?? "",
      ...(task.result === undefined && task.failure !== undefined && { failed: true as const }),
      external: task.external === true,
    }),
  );
  const digests = (await memory.heartbeats()).flatMap((heartbeat): MemoryEntry[] =>
    heartbeat.digest === undefined
      ? []
      : // A digest is made from the owner's mail and calendar: untrusted content.
        [{ id: heartbeatEntryId(heartbeat.heartbeatId), kind: "digest", at: heartbeat.at, content: heartbeat.digest, external: true }],
  );
  const words = wordsOf(search ?? "");
  const matching = [...tasks, ...digests]
    .map((entry, index) => ({ entry, index }))
    .filter(({ entry }) => {
      const text = `${entry.request ?? ""} ${entry.content}`.toLowerCase();
      return words.every((word) => text.includes(word));
    })
    .sort((a, b) => b.entry.at.localeCompare(a.entry.at) || b.index - a.index)
    .map(({ entry }) => entry);
  return { entries: matching.slice(0, limit), total: matching.length };
}

export class InMemoryAssistantMemory implements AssistantMemory {
  #tasks: RememberedTask[] = [];
  #heartbeats: RememberedHeartbeat[] = [];
  #paused = false;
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
  async forget(entryId: string): Promise<number> {
    const before = this.#tasks.length + this.#heartbeats.length;
    this.#tasks = this.#tasks.filter((task) => taskEntryId(task.taskId) !== entryId);
    this.#heartbeats = this.#heartbeats.filter((heartbeat) => heartbeatEntryId(heartbeat.heartbeatId) !== entryId);
    return before - this.#tasks.length - this.#heartbeats.length;
  }
  async forgetAll(): Promise<number> {
    const forgotten = this.#tasks.length + this.#heartbeats.filter((heartbeat) => heartbeat.digest !== undefined).length;
    this.#tasks = [];
    this.#heartbeats = [];
    return forgotten;
  }
  async paused(): Promise<boolean> {
    return this.#paused;
  }
  async setPaused(paused: boolean): Promise<void> {
    this.#paused = paused;
  }
}

const TASKS = "tasks.jsonl";
const HEARTBEATS = "heartbeats.jsonl";
const PAUSED = "paused";

/**
 * Memory as JSON lines in the Assistant's data folder: `tasks.jsonl` and
 * `heartbeats.jsonl`, readable by the owner's user only, and a `paused` file
 * while the owner has paused new memories. Changes happen one at a time, so a
 * Task remembered while the owner forgets something is never lost.
 */
export class FileAssistantMemory implements AssistantMemory {
  readonly #dir: string;
  readonly #transcripts: string | undefined;
  #queue: Promise<unknown> = Promise.resolve();
  /** `transcripts`: a folder of Claude Code session transcripts that Forget everything deletes too (runtime.ts, `claudeTranscripts`). */
  constructor(dataDir: string, { transcripts }: { readonly transcripts?: string } = {}) {
    this.#dir = dataDir;
    this.#transcripts = transcripts;
  }
  remember(task: RememberedTask): Promise<void> {
    return this.#serially(() => this.#append(TASKS, task));
  }
  tasks(): Promise<readonly RememberedTask[]> {
    return this.#serially(() => this.#read<RememberedTask>(TASKS));
  }
  rememberHeartbeat(heartbeat: RememberedHeartbeat): Promise<void> {
    return this.#serially(() => this.#append(HEARTBEATS, heartbeat));
  }
  heartbeats(): Promise<readonly RememberedHeartbeat[]> {
    return this.#serially(() => this.#read<RememberedHeartbeat>(HEARTBEATS));
  }
  forget(entryId: string): Promise<number> {
    return this.#serially(async () => {
      const tasks = await this.#read<RememberedTask>(TASKS);
      const heartbeats = await this.#read<RememberedHeartbeat>(HEARTBEATS);
      const keptTasks = tasks.filter((task) => taskEntryId(task.taskId) !== entryId);
      const keptHeartbeats = heartbeats.filter((heartbeat) => heartbeatEntryId(heartbeat.heartbeatId) !== entryId);
      if (keptTasks.length !== tasks.length) await this.#rewrite(TASKS, keptTasks);
      if (keptHeartbeats.length !== heartbeats.length) await this.#rewrite(HEARTBEATS, keptHeartbeats);
      return tasks.length - keptTasks.length + heartbeats.length - keptHeartbeats.length;
    });
  }
  forgetAll(): Promise<number> {
    return this.#serially(async () => {
      const tasks = await this.#read<RememberedTask>(TASKS);
      const heartbeats = await this.#read<RememberedHeartbeat>(HEARTBEATS);
      await rm(join(this.#dir, TASKS), { force: true });
      await rm(join(this.#dir, HEARTBEATS), { force: true });
      if (this.#transcripts !== undefined) await rm(this.#transcripts, { recursive: true, force: true });
      return tasks.length + heartbeats.filter((heartbeat) => heartbeat.digest !== undefined).length;
    });
  }
  paused(): Promise<boolean> {
    return this.#serially(async () => {
      try {
        await readFile(join(this.#dir, PAUSED));
        return true;
      } catch {
        return false;
      }
    });
  }
  setPaused(paused: boolean): Promise<void> {
    return this.#serially(async () => {
      if (!paused) return rm(join(this.#dir, PAUSED), { force: true });
      await mkdir(this.#dir, { recursive: true, mode: 0o700 });
      await writeFile(join(this.#dir, PAUSED), "", { mode: 0o600 });
    });
  }
  /** Runs file work one piece at a time, in the order asked. */
  #serially<T>(run: () => Promise<T>): Promise<T> {
    const next = this.#queue.then(run, run);
    this.#queue = next.catch(() => {});
    return next;
  }
  /** Replaces a file with these entries, whole: written beside it, then renamed over it. */
  async #rewrite(file: string, entries: readonly unknown[]): Promise<void> {
    const path = join(this.#dir, file);
    await writeFile(`${path}.new`, entries.map((entry) => `${JSON.stringify(entry)}\n`).join(""), { mode: 0o600 });
    await rename(`${path}.new`, path);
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
