/** Time as the Foreman sees it: scheduling, backoff, Coding Hours, digests. */
export interface Clock {
  now(): Date;
  /**
   * Runs `task` once, `delayMs` from now, unless cancelled first. The Foreman
   * uses it for retry backoff and for noticing stalled Runs.
   */
  setTimer(delayMs: number, task: () => unknown): Timer;
}

/** A pending task from `Clock.setTimer`. */
export interface Timer {
  /** Stops the task from running. Cancelling a timer that has run does nothing. */
  cancel(): void;
}
