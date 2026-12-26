import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * Takes the Benchmark's state folder for this command: two at once would
 * remove each other's copies and cut off each other's sandboxes. It is an
 * exclusive SQLite transaction, which the system ends with the process, so a
 * killed command leaves no lock to clear. Returns its release.
 */
export function lockBenchmark(dataDir: string): () => void {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, "lock.sqlite"), { timeout: 0 });
  try {
    db.exec("BEGIN EXCLUSIVE");
  } catch (error) {
    db.close();
    if (error instanceof Error && /locked/i.test(error.message)) throw new Error(`Another Benchmark command is at work in ${dataDir}. Wait until it is done.`);
    throw error;
  }
  return () => {
    if (db.isOpen) db.close();
  };
}
