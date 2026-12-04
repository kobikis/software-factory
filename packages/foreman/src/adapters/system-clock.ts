import type { Clock } from "../ports/clock.ts";

/** The real clock. Its timers don't keep the process alive on their own. */
export const systemClock: Clock = {
  now: () => new Date(),
  setTimer(delayMs, task) {
    const handle = setTimeout(() => {
      Promise.resolve()
        .then(task)
        .catch((error: unknown) => console.error("A timed task failed", error));
    }, delayMs);
    handle.unref?.();
    return { cancel: () => clearTimeout(handle) };
  },
};
