import { randomUUID } from "node:crypto";
import type { RunRequest } from "./ports/index.ts";
import { trackerTicketId } from "./ticket-ids.ts";

/**
 * Every branch name the factory makes, in one place. An Order's branches sit
 * under `factory/order-<first 8 of its id>/` in the factory's clone; a Local
 * repo's Delivered branches are one level under `factory/` in the owner's
 * folder, so no two of them clash as git refs.
 */

/** The prefix of every branch of the Order. */
function orderPrefix(orderId: string): string {
  return `factory/order-${orderId.slice(0, 8)}`;
}

/** Under this prefix are every branch the factory made for the Order in its clone: what deleting the Order removes. */
export function orderBranchPrefix(orderId: string): string {
  return orderPrefix(orderId);
}

/**
 * Why `Repo.deleteBranches` refuses a prefix, if it does: it must have at
 * least two segments (`factory/order-1`, never `factory`) and never be or
 * hold the default branch.
 */
export function branchPrefixRefusal(prefix: string, defaultBranch: string): string | undefined {
  const segments = prefix.split("/");
  if (segments.length < 2 || segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    return `Refusing to delete branches under ${JSON.stringify(prefix)}: name one Order's prefix, such as factory/order-1`;
  }
  if (defaultBranch === prefix || defaultBranch.startsWith(`${prefix}/`)) return `Refusing to delete the default branch ${defaultBranch}`;
  return undefined;
}

/** The Order's Integration Branch. It sits beside its Runs' branches, and is never the default branch. */
export function integrationBranchOf(orderId: string): string {
  return `${orderPrefix(orderId)}/integration`;
}

/**
 * The branch a Run works on. A Ticket's Implementer Runs share the Ticket's
 * branch so a retry or another review pass continues its work. A read-only
 * Reviewer Run gets a throwaway branch of its own beside it, cut from the
 * work it reviews, so it never shares the Implementer's worktree. Any other
 * Run gets one of its own, named for its role.
 */
export function runBranch(request: Pick<RunRequest, "orderId" | "ticketId" | "readOnly" | "role">, runId: string): string {
  const order = orderPrefix(request.orderId);
  // A branch lives in its Ticket's own repo, where the tracker's own id names the Ticket.
  const ticket = request.ticketId === undefined ? undefined : trackerTicketId(request.ticketId);
  if (ticket !== undefined && request.readOnly === true) {
    return `${order}/ticket-${ticket}-review-${request.role}-${runId.slice(0, 8)}`;
  }
  return ticket !== undefined ? `${order}/ticket-${ticket}` : `${order}/${request.role}-${runId.slice(0, 8)}`;
}

/** A throwaway branch a merge Gate's local tests run on, cut from the Integration Branch; a new one each run. */
export function localTestsBranch(orderId: string): string {
  return `${orderPrefix(orderId)}/local-tests-${randomUUID().slice(0, 8)}`;
}

/** A throwaway branch a Ticket's cited tests run on, cut from the Ticket's branch; a new one each run. */
export function citedTestsBranch(orderId: string): string {
  return `${orderPrefix(orderId)}/cited-tests-${randomUUID().slice(0, 8)}`;
}

/** A throwaway branch an Onboarding's Test command runs on before its PR, cut from the Onboarding Run's branch; a new one each run. */
export function onboardingTestsBranch(orderId: string): string {
  return `${orderPrefix(orderId)}/onboarding-tests-${randomUUID().slice(0, 8)}`;
}

/** Every Readiness check's throwaway branch is under this prefix, and nothing else is. */
export const READINESS_BRANCH_PREFIX = "factory/readiness";

/** The throwaway branch the Order's `run`th Readiness check run of a Target Repo works on, cut from its default branch. */
export function readinessBranch(orderId: string, run: number): string {
  return `${READINESS_BRANCH_PREFIX}/${orderId.slice(0, 8)}-${run}`;
}

/** Whether a test run is a Readiness check's, by the branch it works on. */
export function isReadinessBranch(branch: string): boolean {
  return branch.startsWith(`${READINESS_BRANCH_PREFIX}/`);
}

/** The branch an approved repo lesson (a Brain change) is committed on. */
export function lessonBranch(orderId: string, itemId: string): string {
  return `${orderPrefix(orderId)}/lesson-${itemId.slice(0, 8)}`;
}

/** The Delivered branch a Local repo's Onboarding is delivered as. */
export const ONBOARDING_DELIVERED_BRANCH = "factory/onboarding";

/** The Delivered branch an Order's Integration Branch is delivered as at its merge Gate. */
export function orderDeliveredBranch(orderId: string): string {
  return orderPrefix(orderId);
}

/** The Delivered branch an approved repo lesson is delivered as. */
export function lessonDeliveredBranch(itemId: string): string {
  return `factory/lesson-${itemId.slice(0, 8)}`;
}

/** The Delivered branch for a branch with no name asked for: its own, with its slashes under `factory/` made dashes. */
export function deliveredBranchFor(branch: string): string {
  return `factory/${branch.replace(/^factory\//, "").replaceAll("/", "-")}`;
}

/** Throws when `branch`, at `tip`, was to be at another commit. */
export function refuseMoved(branch: string, tip: string, at: string | undefined): void {
  if (at !== undefined && tip !== at) throw new Error(`${branch} is at ${tip.slice(0, 12)}, not at ${at.slice(0, 12)} as when it was reviewed`);
}
