import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { writeWhole } from "./write-whole.ts";

/** Which tasks `check` found ready, by the exact page it read: a task changed since must be checked again before money is spent on it. */
export interface CheckedTasks {
  isReady(id: string, page: string): Promise<boolean>;
  record(id: string, page: string, ready: boolean): Promise<void>;
}

/** Kept in the Benchmark's state folder, as `checked-tasks.json`: each ready task's page, hashed. */
export function checkedTasks(dataDir: string): CheckedTasks {
  const path = join(dataDir, "checked-tasks.json");
  const hash = (page: string) => createHash("sha256").update(page).digest("hex");
  const load = async (): Promise<Record<string, unknown>> => {
    try {
      return { ...(JSON.parse(await readFile(path, "utf8")) as object | null) };
    } catch {
      // None yet, or unreadable: every task is checked again.
      return {};
    }
  };
  return {
    isReady: async (id, page) => (await load())[id] === hash(page),
    async record(id, page, ready) {
      const { [id]: _was, ...others } = await load();
      await writeWhole(path, `${JSON.stringify(ready ? { ...others, [id]: hash(page) } : others, null, 2)}\n`);
    },
  };
}
