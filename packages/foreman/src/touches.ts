import { globTokens, normalizeGlob } from "./path-globs.ts";

/**
 * The paths a Ticket touches, as the PM names them (repo-relative paths or
 * globs), and the build order they imply: a Ticket waits for every earlier
 * Ticket, in plan order, whose touches overlap its own (spec #175, change 3).
 */

/**
 * Shared files: where parallel Tickets conflict when they land. Two Tickets
 * that both list the same one always build one after another, and the reason
 * names it. A glob among them (`docs/**\/index.md`) stands for each file it
 * matches: two Tickets listing different docs indexes don't overlap.
 */
export const SHARED_FILES: readonly string[] = ["CLAUDE.md", "AGENTS.md", "README.md", "docs/**/index.md", "adr/README.md", "docs/adr/README.md", "docs/adr/index.md"];

/** Why a Ticket waits for an earlier one, e.g. "both touch CLAUDE.md". */
export interface TouchEdge {
  /** The earlier Ticket's key (in a plan) or id (on a Ticket). */
  readonly after: string;
  readonly reason: string;
}

/** Why a touch isn't usable: absolute, or climbing out of the repo. Undefined when it's fine. */
export function touchProblem(touch: string): string | undefined {
  if (touch.trim() === "") return "is empty";
  if (touch.startsWith("/")) return "isn't repo-relative";
  if (normalizeGlob(touch).split("/").includes("..")) return "leaves the repo";
  return undefined;
}


/**
 * Why two Tickets' touches make them build in sequence, or undefined when
 * they don't: a shared file kind both list, else the first pair of touches
 * some path matches both of (case-sensitive).
 */
export function touchOverlap(earlier: readonly string[], later: readonly string[]): string | undefined {
  for (const shared of SHARED_FILES) {
    const mine = earlier.filter((touch) => globsIntersect(touch, shared));
    const theirs = later.filter((touch) => globsIntersect(touch, shared));
    const same = mine.find((touch) => theirs.includes(touch));
    if (same !== undefined) return `both touch ${same}`;
    // The same file of the kind, listed differently (`*.md` and `CLAUDE.md`, say).
    if (mine.some((a) => theirs.some((b) => globsIntersect(a, b)))) return `both touch ${shared}`;
  }
  for (const a of earlier) {
    for (const b of later) {
      if (!globsIntersect(a, b)) continue;
      return a === b ? `both touch ${a}` : `${a} overlaps ${b}`;
    }
  }
  return undefined;
}

/**
 * The edges touches add to a plan: each Ticket waits for every earlier one
 * whose touches overlap, unless it already names it as a blocker. Edges only
 * point to earlier Tickets, so they never make a cycle. A Ticket without
 * touches gets none, and no Ticket waits for it. Touches are paths in a
 * Ticket's own repo, so Tickets of different repos never overlap.
 */
export function derivedEdges<
  T extends { readonly key: string; readonly repo?: string; readonly touches: readonly string[]; readonly blockedBy: readonly string[] },
>(
  plan: readonly T[],
): Map<string, TouchEdge[]> {
  const edges = new Map<string, TouchEdge[]>();
  plan.forEach((ticket, index) => {
    const derived: TouchEdge[] = [];
    for (const earlier of plan.slice(0, index)) {
      if (ticket.blockedBy.includes(earlier.key) || earlier.repo !== ticket.repo) continue;
      const reason = touchOverlap(earlier.touches, ticket.touches);
      if (reason !== undefined) derived.push({ after: earlier.key, reason });
    }
    edges.set(ticket.key, derived);
  });
  return edges;
}

/** A Ticket's place in the build order, as its card shows it. */
export interface TicketSequence {
  readonly touches: readonly string[];
  /** The blockers the PM named. */
  readonly blockedBy: readonly string[];
  /** One line per blocker its touches added, e.g. "After #554: both touch CLAUDE.md". */
  readonly after: readonly string[];
}

/** What a Ticket touches and what it waits for: the PM's blockers apart from the ones its touches added, which say why. */
export function ticketSequence(
  ticket: {
    readonly touches?: readonly string[];
    readonly blockedBy: readonly string[];
    readonly sequencedAfter?: readonly { readonly ticketId: string; readonly reason: string }[];
  },
  /** Names a Ticket: "#554", or with its repo on a multi-repo Order (ticketName). */
  name: (ticketId: string) => string = (ticketId) => `#${ticketId}`,
): TicketSequence {
  const derived = ticket.sequencedAfter ?? [];
  return {
    touches: ticket.touches ?? [],
    blockedBy: ticket.blockedBy.filter((id) => !derived.some((edge) => edge.ticketId === id)),
    after: derived.map((edge) => `After ${name(edge.ticketId)}: ${edge.reason}`),
  };
}

// --- Glob intersection -------------------------------------------------------
// Each glob compiles, from the factory's one glob rule (path-globs.ts), to a
// small NFA over characters; two globs intersect when the product of their
// NFAs reaches a pair of accepting states.

/** One character a transition consumes. */
type Label = { readonly kind: "char"; readonly char: string } | { readonly kind: "segment" } | { readonly kind: "any" };

interface State {
  readonly moves: { readonly label: Label; readonly to: number }[];
  readonly skips: number[];
}

interface Nfa {
  readonly states: readonly State[];
  readonly accept: number;
}

function compile(glob: string): Nfa {
  const states: State[] = [{ moves: [], skips: [] }];
  const add = (): number => states.push({ moves: [], skips: [] }) - 1;
  let current = 0;
  for (const token of globTokens(glob)) {
    const next = add();
    switch (token.kind) {
      case "rest":
        // Anything at all, including nothing.
        states[current]!.moves.push({ label: { kind: "any" }, to: current });
        states[current]!.skips.push(next);
        break;
      case "folders": {
        // Nothing, or any path ending in "/".
        const inside = add();
        states[current]!.skips.push(next);
        states[current]!.moves.push({ label: { kind: "any" }, to: inside });
        states[inside]!.moves.push({ label: { kind: "any" }, to: inside });
        states[inside]!.moves.push({ label: { kind: "char", char: "/" }, to: next });
        break;
      }
      case "star":
        states[current]!.moves.push({ label: { kind: "segment" }, to: current });
        states[current]!.skips.push(next);
        break;
      case "one":
        states[current]!.moves.push({ label: { kind: "segment" }, to: next });
        break;
      case "char":
        states[current]!.moves.push({ label: { kind: "char", char: token.char }, to: next });
        break;
    }
    current = next;
  }
  return { states, accept: current };
}

/** Whether some single character is consumed by both labels. */
function compatible(a: Label, b: Label): boolean {
  if (a.kind === "char" && b.kind === "char") return a.char === b.char;
  if (a.kind === "char") return b.kind === "any" || a.char !== "/";
  if (b.kind === "char") return a.kind === "any" || b.char !== "/";
  return true;
}

/** Whether some path matches both globs. */
export function globsIntersect(a: string, b: string): boolean {
  const left = compile(a);
  const right = compile(b);
  const seen = new Set<string>();
  const queue: [number, number][] = [[0, 0]];
  while (queue.length > 0) {
    const [i, j] = queue.pop()!;
    const id = `${i},${j}`;
    if (seen.has(id)) continue;
    seen.add(id);
    if (i === left.accept && j === right.accept) return true;
    const l = left.states[i]!;
    const r = right.states[j]!;
    for (const skip of l.skips) queue.push([skip, j]);
    for (const skip of r.skips) queue.push([i, skip]);
    for (const move of l.moves) {
      for (const other of r.moves) if (compatible(move.label, other.label)) queue.push([move.to, other.to]);
    }
  }
  return false;
}
