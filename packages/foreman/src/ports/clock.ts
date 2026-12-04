/** Time as the Foreman sees it: scheduling, backoff, Coding Hours, digests. */
export interface Clock {
  now(): Date;
}
