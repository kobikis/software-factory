import { realpath } from "node:fs/promises";
import { resolve } from "node:path";

/**
 * One lock per Target Repo clone, for every change to the clone's worktrees
 * and branches, whichever package makes it. Sandcastle 0.18.0 prunes stale
 * worktrees (deleting any folder under `.sandcastle/worktrees/` that isn't a
 * registered worktree) and then adds the Run's own at the start of every
 * `run()`, and nothing serialises those steps across Runs that share a clone,
 * so one Run's tidy-up could delete another's half-made worktree; and a
 * `git worktree add` fails outright while another git removes a worktree.
 * Runs on different clones never wait on each other.
 *
 * It also counts the sandboxes running on each clone: Sandcastle mounts every
 * worktree's git folder into each sandbox it starts, and Docker Desktop won't
 * let the host delete a folder a running container mounts, so a Run's
 * worktree is removed differently while another sandbox runs on its clone
 * (see `sandcastle-sandbox.ts`).
 */
export interface CloneLocks {
  /** Waits until the clone at `clone` is free, takes its lock, and resolves with the lock's release. Releasing twice is harmless. */
  acquire(clone: string): Promise<() => void>;
  /** Counts a sandbox as running on the clone until the returned function is called. Calling it twice is harmless. */
  sandboxStarted(clone: string): Promise<() => void>;
  /** Whether a sandbox runs on the clone now. */
  sandboxRunning(clone: string): Promise<boolean>;
}

/** Locks held in this process, one per clone folder (by its real path, so two paths to one clone share a lock). */
export function cloneLocks(): CloneLocks {
  const tails = new Map<string, Promise<void>>();
  const running = new Map<string, number>();
  const keyOf = (clone: string) => realpath(clone).catch(() => resolve(clone));
  return {
    async sandboxStarted(clone) {
      const key = await keyOf(clone);
      running.set(key, (running.get(key) ?? 0) + 1);
      let stopped = false;
      return () => {
        if (stopped) return;
        stopped = true;
        const left = running.get(key)! - 1;
        if (left === 0) running.delete(key);
        else running.set(key, left);
      };
    },
    async sandboxRunning(clone) {
      return running.has(await keyOf(clone));
    },
    async acquire(clone) {
      const key = await keyOf(clone);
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
