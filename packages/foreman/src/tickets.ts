import { againstSpecOrder, repoCycle, repoDependencies } from "./merge-order.ts";
import { touchProblem } from "./touches.ts";

/** The Roles a Ticket can carry. The PM Role cuts Tickets; it never works one (ADR-0002). */
export const TICKET_ROLES = ["backend", "frontend", "data", "devops"] as const;

export type TicketRole = (typeof TICKET_ROLES)[number];

/** How much could go wrong if a Ticket's work is wrong, as the PM rates it when cutting Tickets. */
export const TICKET_RISKS = ["low", "medium", "high"] as const;

export type TicketRisk = (typeof TICKET_RISKS)[number];

/** A Ticket the PM didn't rate is treated as this risky. */
export const DEFAULT_TICKET_RISK: TicketRisk = "medium";

/** The parts of a system a Ticket can touch, which choose its Lenses (see lenses.ts). */
export const TICKET_AREAS = ["auth", "data", "api", "infra", "deps", "ui"] as const;

export type TicketArea = (typeof TICKET_AREAS)[number];

/** The tracker label that scopes a Ticket to its Order, so the Order's Frontier is one label query. */
export function orderLabel(orderId: string): string {
  return `order:${orderId}`;
}

/** The tracker label for one of a Ticket's Roles. */
export function roleLabel(role: string): string {
  return `role:${role}`;
}

/** One Ticket as a Ticketing Run proposes it, before the tracker gives it an id. */
export interface ProposedTicket {
  /** The Run's own name for the Ticket, used only to declare blockers. */
  readonly key: string;
  /** The one Target Repo of the Order the Ticket changes: as the PM named it, or the Order's only repo. */
  readonly repo: string;
  readonly title: string;
  /** Markdown. */
  readonly body: string;
  readonly roles: readonly TicketRole[];
  /** As the PM rated it, else DEFAULT_TICKET_RISK. */
  readonly risk: TicketRisk;
  /** What the PM expects it to touch; none if it didn't say. */
  readonly areas: readonly TicketArea[];
  /** Repo-relative paths or globs the PM expects it to touch; none if it didn't say. */
  readonly touches: readonly string[];
  /** Keys of Tickets earlier in the list, in any of the Order's repos. */
  readonly blockedBy: readonly string[];
}

/** What a Ticketing Run's Tickets are checked against. */
export interface TicketPlanRules {
  /** The Order's Target Repos, first one first. With more than one, every Ticket must name one. */
  readonly targetRepos: readonly string[];
  /** The repos in the order the approved spec merges them, if it says; cross-repo blockers must keep to it. */
  readonly mergeOrder?: readonly string[];
}

/**
 * The last whole ```json block of a PM's message, which holds its Tickets,
 * and the text before it. A fence inside a JSON string, such as one in a
 * Ticket's body, doesn't end the block. Undefined when there is none.
 */
export function ticketsBlock(text: string): { readonly before: string; readonly json: string } | undefined {
  for (const opening of [...text.matchAll(/`{3,}json\s*\n/g)].reverse()) {
    const inside = text.slice(opening.index + opening[0].length);
    // JSON strings are skipped whole: they never span lines, so a broken one hides nothing after its line.
    for (const found of inside.matchAll(/"(?:[^"\\\n]|\\.)*"|```/g)) {
      if (found[0] === "```") return { before: text.slice(0, opening.index), json: inside.slice(0, found.index) };
    }
  }
  return undefined;
}

/**
 * Reads the Tickets a Ticketing Run ended with: a JSON array, in a ```json
 * block (`ticketsBlock`) or on its own, blockers first. Blockers may only name earlier Tickets,
 * which also rules out cycles between Tickets. Each Ticket names one of the
 * Order's repos (`rules.targetRepos`; the only one by default), and the
 * blockers between repos must neither make two repos wait on each other nor
 * go against the spec's merge order.
 */
export function parseProposedTickets(text: string, rules: TicketPlanRules): { tickets: ProposedTicket[] } | { error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(ticketsBlock(text)?.json ?? text);
  } catch {
    return { error: "it didn't end with a JSON array of Tickets." };
  }
  if (!Array.isArray(parsed) || parsed.length === 0) return { error: "it proposed no Tickets." };

  const tickets: ProposedTicket[] = [];
  for (const [index, candidate] of parsed.entries()) {
    const position = `Ticket ${index + 1}`;
    if (typeof candidate !== "object" || candidate === null) return { error: `${position} isn't an object.` };
    const { key, repo, title, body, roles, risk = DEFAULT_TICKET_RISK, areas = [], touches = [], blockedBy = [] } = candidate as Record<string, unknown>;
    if (typeof key !== "string" || key.trim() === "") return { error: `${position} has no key.` };
    const repos = rules.targetRepos.join(", ");
    if (repo === undefined && rules.targetRepos.length > 1) return { error: `${position} names no repo: each Ticket changes one of the Order's repos, ${repos}.` };
    if (repo !== undefined && (typeof repo !== "string" || !rules.targetRepos.includes(repo))) {
      return { error: `${position} names the repo ${JSON.stringify(repo)}, which isn't one of the Order's: ${repos}.` };
    }
    if (tickets.some((ticket) => ticket.key === key)) return { error: `${position} repeats the key ${key}.` };
    if (typeof title !== "string" || title.trim() === "") return { error: `${position} has no title.` };
    if (typeof body !== "string") return { error: `${position} has no body.` };
    if (!Array.isArray(roles) || roles.length === 0 || !roles.every(isTicketRole)) {
      return { error: `${position} needs one or more Roles from ${TICKET_ROLES.join(", ")}.` };
    }
    if (!isTicketRisk(risk)) return { error: `${position} needs a risk from ${TICKET_RISKS.join(", ")}.` };
    if (!Array.isArray(areas) || !areas.every(isTicketArea)) {
      return { error: `${position} may only name areas from ${TICKET_AREAS.join(", ")}.` };
    }
    if (!Array.isArray(touches) || !touches.every((touch) => typeof touch === "string")) {
      return { error: `${position} needs its touches as a list of repo-relative paths or globs.` };
    }
    for (const touch of touches as string[]) {
      const problem = touchProblem(touch);
      if (problem !== undefined) return { error: `${position} touches ${JSON.stringify(touch)}, which ${problem}.` };
    }
    if (!Array.isArray(blockedBy) || !blockedBy.every((blocker) => tickets.some((ticket) => ticket.key === blocker))) {
      return { error: `${position} is blocked by a Ticket that doesn't come before it.` };
    }
    tickets.push({
      key,
      repo: (repo as string | undefined) ?? rules.targetRepos[0]!,
      title: title.trim(),
      body,
      roles: [...new Set(roles)],
      risk,
      areas: [...new Set(areas)],
      touches: [...new Set((touches as string[]).map((touch) => touch.trim()))],
      blockedBy: [...new Set(blockedBy as string[])],
    });
  }
  const after = repoDependencies(tickets);
  const cycle = repoCycle(after);
  if (cycle !== undefined) {
    return { error: `the blockers between repos make them wait on each other (${cycle.join(" waits for ")}), so no repo could merge first.` };
  }
  const against = rules.mergeOrder === undefined ? undefined : againstSpecOrder(after, rules.mergeOrder);
  if (against !== undefined) return { error: against };
  return { tickets };
}

export function isTicketRole(value: unknown): value is TicketRole {
  return (TICKET_ROLES as readonly unknown[]).includes(value);
}

export function isTicketRisk(value: unknown): value is TicketRisk {
  return (TICKET_RISKS as readonly unknown[]).includes(value);
}

export function isTicketArea(value: unknown): value is TicketArea {
  return (TICKET_AREAS as readonly unknown[]).includes(value);
}
