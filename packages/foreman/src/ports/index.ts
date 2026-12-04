import type { AgentRunner } from "./agent-runner.ts";
import type { BrainStore } from "./brain-store.ts";
import type { Clock } from "./clock.ts";
import type { EventLog } from "./event-log.ts";
import type { RepoHost } from "./repo-host.ts";
import type { Tracker } from "./tracker.ts";

export type * from "./agent-runner.ts";
export type * from "./brain-store.ts";
export type * from "./clock.ts";
export type * from "./event-log.ts";
export type * from "./repo-host.ts";
export type * from "./tracker.ts";

/** Everything the Foreman talks to outside itself. Each has an in-memory fake. */
export interface ForemanPorts {
  readonly agentRunner: AgentRunner;
  readonly tracker: Tracker;
  readonly brainStore: BrainStore;
  readonly clock: Clock;
  readonly eventLog: EventLog;
  readonly repoHost: RepoHost;
}
