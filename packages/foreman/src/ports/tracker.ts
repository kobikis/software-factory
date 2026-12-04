/**
 * Where live Ticket state and blocking links are kept (GitHub Issues in
 * production). Grows as the Foreman needs more of it.
 */
export interface Tracker {
  createTicket(input: NewTicket): Promise<Ticket>;
  listTickets(): Promise<readonly Ticket[]>;
}

export interface NewTicket {
  readonly title: string;
  readonly body: string;
  readonly labels?: readonly string[];
  /** Ids of Tickets that block this one. */
  readonly blockedBy?: readonly string[];
}

export interface Ticket {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly labels: readonly string[];
  readonly blockedBy: readonly string[];
  readonly state: "open" | "closed";
}
