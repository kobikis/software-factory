import type { InboxText, ReadinessFailedItem } from "./inbox.ts";
import type { OrderView } from "./orders.ts";
import { listed } from "./text.ts";

/**
 * The Readiness check's plain values (readiness.ts runs it): what an Order
 * holds of it, and the words every Surface shows. Nothing here reaches Node,
 * so browser code can import it from `@software-factory/foreman/client`.
 */

/** What a Readiness check runs, one part after the other: the repo's tests, then its app's Boot, Seed and health check. */
export type ReadinessPart = "tests" | "app";

/**
 * What a Readiness check proved so far, all of it on one commit of the default
 * branch in one sandbox image. A part that isn't there didn't pass on that pair.
 */
export interface ReadinessProof {
  readonly commit: string;
  readonly image: string;
  readonly tests?: PartProof;
  readonly app?: PartProof;
}

export interface PartProof {
  /** Skipped: the Run Recipe has no Test section, or no app to boot. */
  readonly outcome: "passed" | "skipped";
  /** ISO-8601: when it ran, for this Order or before. */
  readonly at: string;
  /** It passed on the same commit and image before, for another Order or in the repo's Onboarding, and didn't run again. */
  readonly reused?: true;
}

/** How one of an Order's Target Repos stands: whether it was shown to work before the Order builds on it. */
export type RepoReadiness = {
  readonly targetRepo: string;
  /** How many sandboxes this Order had for it, for its tests or its app: each one's throwaway branch is numbered by it. */
  readonly runs: number;
  /**
   * What passed for this Order last, whatever the state: a check that failed on
   * its app keeps the tests that passed before it, so they needn't run again.
   */
  readonly proof?: ReadinessProof;
} & (
  | { readonly state: "checking" }
  /** Each part passed, or had nothing to run, on the same commit and image. */
  | { readonly state: "passed"; readonly proof: Required<ReadinessProof> }
  /** It failed for good, or couldn't run: its Inbox item waits for the owner. */
  | { readonly state: "failed" }
  /** The owner chose Go on anyway, for this Order only. */
  | { readonly state: "allowed" }
);

/** How the Order's Target Repo stands; none when it was never checked, such as an Order from before the check. */
export function repoReadiness(order: Pick<OrderView, "readiness">, targetRepo: string): RepoReadiness | undefined {
  return order.readiness?.find((readiness) => readiness.targetRepo === targetRepo);
}

/**
 * Whether the Order may start Implementer Runs as far as its Readiness checks
 * go. A repo without one doesn't hold it: an Order already past grilling when
 * the factory learned to check carries on.
 */
export function readyToBuild(order: Pick<OrderView, "readiness">): boolean {
  return (order.readiness ?? []).every(({ state }) => state === "passed" || state === "allowed");
}

/** The Order's Target Repos whose Readiness check stands so. */
function reposIn(order: Pick<OrderView, "readiness">, state: RepoReadiness["state"]): readonly string[] {
  return (order.readiness ?? []).filter((readiness) => readiness.state === state).map(({ targetRepo }) => targetRepo);
}

/** The repos whose check isn't over: at work, waiting for its turn, or about to be tried again. */
export function reposBeingChecked(order: Pick<OrderView, "readiness">): readonly string[] {
  return reposIn(order, "checking");
}

/** "Readiness check of a", "Readiness checks of a and b". */
function checksOf(repos: readonly string[]): string {
  return `Readiness ${repos.length === 1 ? "check" : "checks"} of ${listed(repos)}`;
}

/**
 * What Building waits for as far as the Order's Readiness checks go, to follow
 * "waits for": "the Readiness check of a", "your choice on the Readiness check
 * of a". None when nothing holds it.
 */
export function readinessHold(order: Pick<OrderView, "readiness">): string | undefined {
  if (readyToBuild(order)) return undefined;
  const checking = reposBeingChecked(order);
  const failed = reposIn(order, "failed");
  return listed([...(checking.length > 0 ? [`the ${checksOf(checking)}`] : []), ...(failed.length > 0 ? [`your choice on the ${checksOf(failed)}`] : [])]);
}

/**
 * How an open Order's Readiness checks stand, in a few words for a list row or
 * `status?`: what Building waits for once the Order is in it, before that
 * which checks are under way or wait for the owner's choice. None when nothing
 * holds the Order's Building.
 */
export function readinessNote(order: Pick<OrderView, "phase" | "readiness">): string | undefined {
  if (readyToBuild(order)) return undefined;
  if (order.phase === "Building") return `Building waits for ${readinessHold(order)}`;
  const checking = reposBeingChecked(order);
  const failed = reposIn(order, "failed");
  return [
    ...(checking.length > 0 ? [`${checksOf(checking)} under way`] : []),
    ...(failed.length > 0 ? [`${checksOf(failed)} ${failed.length === 1 ? "waits" : "wait"} for your choice`] : []),
  ].join(" · ");
}

/** The item's title, and what the conversation says: the repo, and what is wrong with it or with checking it. */
export function readinessFailedTitle({ targetRepo, problem, notRun }: Pick<ReadinessFailedItem, "targetRepo" | "problem" | "notRun">): string {
  return `${targetRepo} ${notRun === true ? "couldn't be checked" : "isn't ready to build on"}: ${problem}`;
}

/** What the item says above the end of the output: what ran, on which commit, how it went wrong, and what waits. */
export function readinessFailedText({
  part,
  command,
  commit,
  notRun,
  reason,
  missingSecrets = [],
  error,
}: Pick<ReadinessFailedItem, "part" | "command" | "commit" | "notRun" | "reason" | "missingSecrets" | "error">): InboxText {
  const what = command === undefined ? ["The Readiness check"] : [part === "app" ? "The app (" : "The Test command (", { code: command }, ")"];
  const at = commit === undefined ? [] : [" on the default branch, at commit ", { code: commit.slice(0, 12) }];
  const waits = " Building waits for you; the grilling and the spec don't.";
  if (notRun === true) return [...what, " couldn't run", ...at, `, which isn't the repo's doing. It was tried several times: ${error ?? "no reason given."}`, waits];
  const without = missingSecrets.flatMap((name, index) => [index === 0 ? " It started without a secret its Run Recipe requires, since the secret store has no dev value for " : ", ", { code: name }]);
  return [
    ...what,
    part === "app" ? " didn't come up" : " didn't pass",
    ...at,
    ...(reason === undefined ? [] : [`: its ${reason}`]),
    ". It was tried twice.",
    ...(without.length > 0 ? [...without, "."] : []),
    waits,
  ];
}
