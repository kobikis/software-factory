import type {
  AgentRunner,
  BrainChange,
  BrainStore,
  Clock,
  EventLog,
  ForemanPorts,
  NewTicket,
  RunEvent,
  RunHandle,
  RunRequest,
  Ticket,
  Tracker,
} from "../ports/index.ts";
import type { ForemanEvent } from "../events.ts";

/** A clock that only moves when told to. */
export class FakeClock implements Clock {
  #now: Date;
  constructor(now: Date = new Date("2026-01-01T00:00:00Z")) {
    this.#now = now;
  }
  now(): Date {
    return new Date(this.#now);
  }
  set(now: Date): void {
    this.#now = now;
  }
  advance(ms: number): void {
    this.#now = new Date(this.#now.getTime() + ms);
  }
}

export class InMemoryEventLog implements EventLog {
  readonly #events: ForemanEvent[] = [];
  async append(event: ForemanEvent): Promise<void> {
    this.#events.push(event);
  }
  async read(): Promise<readonly ForemanEvent[]> {
    return [...this.#events];
  }
}

export class InMemoryTracker implements Tracker {
  readonly #tickets: Ticket[] = [];
  async createTicket(input: NewTicket): Promise<Ticket> {
    const ticket: Ticket = {
      id: String(this.#tickets.length + 1),
      title: input.title,
      body: input.body,
      labels: [...(input.labels ?? [])],
      blockedBy: [...(input.blockedBy ?? [])],
      state: "open",
    };
    this.#tickets.push(ticket);
    return ticket;
  }
  async listTickets(): Promise<readonly Ticket[]> {
    return [...this.#tickets];
  }
}

export class InMemoryBrainStore implements BrainStore {
  readonly #pages = new Map<string, string>();
  readonly commits: BrainChange[] = [];
  async read(path: string): Promise<string | undefined> {
    return this.#pages.get(path);
  }
  async commit(change: BrainChange): Promise<void> {
    this.#pages.set(change.path, change.content);
    this.commits.push(change);
  }
}

/**
 * Records every Run it is asked to start; a test then scripts each Run's
 * outcome with `finish` or `fail`.
 */
export class ScriptedAgentRunner implements AgentRunner {
  readonly runs: { readonly runId: string; readonly request: RunRequest }[] = [];
  readonly #listeners = new Map<string, (event: RunEvent) => void>();

  async startRun(request: RunRequest, onEvent: (event: RunEvent) => void): Promise<RunHandle> {
    const runId = `run-${this.runs.length + 1}`;
    this.runs.push({ runId, request });
    this.#listeners.set(runId, onEvent);
    return { runId };
  }
  finish(runId: string): void {
    this.#emit({ type: "RunFinished", runId });
  }
  fail(runId: string, reason: string): void {
    this.#emit({ type: "RunFailed", runId, reason });
  }
  #emit(event: RunEvent): void {
    const listener = this.#listeners.get(event.runId);
    if (!listener) throw new Error(`No Run ${event.runId}`);
    listener(event);
  }
}

export interface FakePorts extends ForemanPorts {
  readonly agentRunner: ScriptedAgentRunner;
  readonly tracker: InMemoryTracker;
  readonly brainStore: InMemoryBrainStore;
  readonly clock: FakeClock;
  readonly eventLog: InMemoryEventLog;
}

/** A full set of in-memory ports, for tests and for running the UI locally. */
export function createFakePorts(options: { now?: Date } = {}): FakePorts {
  return {
    agentRunner: new ScriptedAgentRunner(),
    tracker: new InMemoryTracker(),
    brainStore: new InMemoryBrainStore(),
    clock: new FakeClock(options.now),
    eventLog: new InMemoryEventLog(),
  };
}
