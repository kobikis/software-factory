import { realpath } from "node:fs/promises";
import { resolve } from "node:path";

/**
 * One lock per Target Repo clone, for every change to the clone's worktrees.
 * Sandcastle 0.18.0 prunes stale worktrees (deleting any folder under
 * `.sandcastle/worktrees/` that isn't a registered worktree) and then adds the
 * Run's own at the start of every `run()`, and nothing serialises those steps
 * across Runs that share a clone, so one Run's tidy-up could delete another's
 * half-made worktree. Runs on different clones never wait on each other.
 */
export interface CloneLocks {
  /** Waits until the clone at `clone` is free, takes its lock, and resolves with the lock's release. Releasing twice is harmless. */
  acquire(clone: string): Promise<() => void>;
}

/** Locks held in this process, one per clone folder (by its real path, so two paths to one clone share a lock). */
export function cloneLocks(): CloneLocks {
  const tails = new Map<string, Promise<void>>();
  return {
    async acquire(clone) {
      const key = await realpath(clone).catch(() => resolve(clone));
      const before = tails.get(key) ?? Promise.resolve();
      let free!: () => void;
      const mine = new Promise<void>((done) => (free = done));
      const tail = before.then(() => mine);
      tails.set(key, tail);
      await before;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        free();
        if (tails.get(key) === tail) tails.delete(key);
      };
    },
  };
}

/** The factory's own locks: every sandbox in the process shares them, since every Run of a Target Repo works in the same clone. */
export const CLONE_LOCKS: CloneLocks = cloneLocks();
