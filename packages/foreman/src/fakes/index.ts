import type {
  AgentRunner,
  BrainChange,
  BrainStore,
  Clock,
  EventLog,
  ForemanPorts,
  NewPullRequest,
  NewTicket,
  PullRequest,
  RunEvent,
  RunHandle,
  RunRequest,
  Ticket,
  TicketComment,
  TicketFilter,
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
  readonly #tickets = new Map<string, MutableTicket>();
  readonly #comments = new Map<string, TicketComment[]>();
  readonly #pullRequests: PullRequest[] = [];

  async createTicket(input: NewTicket): Promise<Ticket> {
    for (const blockerId of input.blockedBy ?? []) this.#require(blockerId);
    const ticket: MutableTicket = {
      id: String(this.#tickets.size + 1),
      title: input.title,
      body: input.body,
      labels: [...new Set(input.labels ?? [])],
      blockedBy: [...new Set(input.blockedBy ?? [])],
      state: "open",
    };
    this.#tickets.set(ticket.id, ticket);
    return snapshot(ticket);
  }
  async getTicket(id: string): Promise<Ticket | undefined> {
    const ticket = this.#tickets.get(id);
    return ticket && snapshot(ticket);
  }
  async listTickets(filter: TicketFilter = {}): Promise<readonly Ticket[]> {
    return [...this.#tickets.values()].filter((ticket) => matches(ticket, filter)).map(snapshot);
  }
  async frontier(filter: TicketFilter = {}): Promise<readonly Ticket[]> {
    const open = await this.listTickets({ ...filter, state: "open" });
    return open.filter((ticket) =>
      ticket.blockedBy.every((blockerId) => this.#tickets.get(blockerId)?.state === "closed"),
    );
  }
  async addBlocker(id: string, blockerId: string): Promise<void> {
    const ticket = this.#require(id);
    this.#require(blockerId);
    if (!ticket.blockedBy.includes(blockerId)) ticket.blockedBy.push(blockerId);
  }
  async addLabels(id: string, labels: readonly string[]): Promise<void> {
    const ticket = this.#require(id);
    ticket.labels = [...new Set([...ticket.labels, ...labels])];
  }
  async removeLabels(id: string, labels: readonly string[]): Promise<void> {
    const ticket = this.#require(id);
    ticket.labels = ticket.labels.filter((label) => !labels.includes(label));
  }
  async comment(id: string, body: string): Promise<void> {
    this.#require(id);
    this.#comments.set(id, [...(this.#comments.get(id) ?? []), { author: "factory", body }]);
  }
  async listComments(id: string): Promise<readonly TicketComment[]> {
    this.#require(id);
    return [...(this.#comments.get(id) ?? [])];
  }
  async openPullRequest(input: NewPullRequest): Promise<PullRequest> {
    const existing = this.#pullRequests.find((pr) => pr.head === input.head && pr.base === input.base);
    if (existing) return existing;
    const id = String(this.#pullRequests.length + 1);
    const pullRequest: PullRequest = {
      id,
      url: `memory://pull/${id}`,
      head: input.head,
      base: input.base,
      title: input.title,
    };
    this.#pullRequests.push(pullRequest);
    return pullRequest;
  }
  async closeTicket(id: string): Promise<void> {
    this.#require(id).state = "closed";
  }
  #require(id: string): MutableTicket {
    const ticket = this.#tickets.get(id);
    if (!ticket) throw new Error(`No Ticket ${id}`);
    return ticket;
  }
}

type MutableTicket = { -readonly [K in keyof Ticket]: Ticket[K] } & { labels: string[]; blockedBy: string[] };

function snapshot(ticket: MutableTicket): Ticket {
  return { ...ticket, labels: [...ticket.labels], blockedBy: [...ticket.blockedBy] };
}

function matches(ticket: Ticket, filter: TicketFilter): boolean {
  const state = filter.state ?? "all";
  if (state !== "all" && ticket.state !== state) return false;
  return (filter.labels ?? []).every((label) => ticket.labels.includes(label));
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
