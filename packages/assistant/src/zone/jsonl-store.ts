import { appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

/**
 * JSON-lines files in the Assistant's data folder, as its access log and its
 * memory keep them: folders made for the owner's user only (0700), files
 * readable by it only (0600), whole rewrites written beside the file and
 * renamed over it, and work done one piece at a time, in the order asked,
 * so a rewrite never loses an entry being appended.
 */
export function jsonlStore() {
  let queue: Promise<unknown> = Promise.resolve();
  return {
    /** Runs file work one piece at a time, in the order asked; a failure doesn't stop what comes after. */
    serially<T>(work: () => Promise<T>): Promise<T> {
      const next = queue.then(work, work);
      queue = next.catch(() => {});
      return next;
    },

    async append(file: string, entry: unknown): Promise<void> {
      await mkdir(dirname(file), { recursive: true, mode: 0o700 });
      await appendFile(file, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
    },

    /** Every entry, oldest first; a missing file is empty, and a line that isn't JSON, or that `parse` refuses, is skipped. */
    async read<T>(file: string, parse: (value: unknown) => T | undefined = (value) => value as T): Promise<T[]> {
      let text: string;
      try {
        text = await readFile(file, "utf8");
      } catch {
        return [];
      }
      return text.split("\n").flatMap((line) => {
        if (line.trim() === "") return [];
        try {
          const entry = parse(JSON.parse(line));
          return entry === undefined ? [] : [entry];
        } catch {
          return [];
        }
      });
    },

    /** Replaces the file with these entries, whole: written beside it, then renamed over it. */
    async rewrite(file: string, entries: readonly unknown[]): Promise<void> {
      await mkdir(dirname(file), { recursive: true, mode: 0o700 });
      await writeFile(`${file}.new`, entries.map((entry) => `${JSON.stringify(entry)}\n`).join(""), { mode: 0o600 });
      await rename(`${file}.new`, file);
    },
  };
}

export type JsonlStore = ReturnType<typeof jsonlStore>;
