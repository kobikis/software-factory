/**
 * Where live Ticket state and blocking links are kept (GitHub Issues in
 * production). The Foreman recovers from it after a restart, so everything it
 * needs about Tickets must be readable back from here.
 */
export interface Tracker {
  createTicket(input: NewTicket): Promise<Ticket>;
  /** Returns the Ticket, or undefined if there is none with that id. */
  getTicket(id: string): Promise<Ticket | undefined>;
  listTickets(filter?: TicketFilter): Promise<readonly Ticket[]>;
  /**
   * The open Tickets matching `filter` whose blockers are all closed. A
   * blocker outside the filter still counts.
   */
  frontier(filter?: TicketFilter): Promise<readonly Ticket[]>;
  addLabels(id: string, labels: readonly string[]): Promise<void>;
  /** Removing a label the Ticket doesn't have is a no-op. */
  removeLabels(id: string, labels: readonly string[]): Promise<void>;
  /** Records that `blockerId` blocks `id`. Rejects if either Ticket is unknown. */
  addBlocker(id: string, blockerId: string): Promise<void>;
  comment(id: string, body: string): Promise<void>;
  /** Comments in the order they were posted. */
  listComments(id: string): Promise<readonly TicketComment[]>;
  closeTicket(id: string): Promise<void>;
  /**
   * Opens a pull request from `head` into `base`, or gives the open one that
   * already exists for that pair this body, if the tracker keeps one. Its
   * title stays, as the owner may have changed it.
   */
  openPullRequest(input: NewPullRequest): Promise<PullRequest>;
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
  readonly state: TicketState;
  /** Where the owner can open the Ticket, e.g. its GitHub issue page. */
  readonly url: string;
}

export type TicketState = "open" | "closed";

export interface TicketFilter {
  /** Only Tickets carrying every one of these labels. */
  readonly labels?: readonly string[];
  /** Defaults to "all". */
  readonly state?: TicketState | "all";
}

export interface TicketComment {
  readonly author: string;
  readonly body: string;
}

export interface NewPullRequest {
  readonly head: string;
  readonly base: string;
  readonly title: string;
  readonly body: string;
}

export interface PullRequest {
  readonly id: string;
  readonly url: string;
  readonly head: string;
  readonly base: string;
  readonly title: string;
}
