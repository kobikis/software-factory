import type { ForemanEvent } from "../events.ts";

/**
 * Append-only record of what happened. Rebuildable and never needed for
 * correctness: the Foreman recovers from the tracker and the Brain, not this.
 */
export interface EventLog {
  append(event: ForemanEvent): Promise<void>;
  read(): Promise<readonly ForemanEvent[]>;
}
