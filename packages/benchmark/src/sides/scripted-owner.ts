import { NO_CLAUDE_CREDENTIAL } from "@software-factory/agent-runner-sandcastle";
import { INBOX_KIND_LABELS, type AgentQuestion, type ForemanCommand, type InboxItem, type OrderView, type RunEvent } from "@software-factory/foreman";
import type { Ending } from "./side.ts";

/** What the scripted owner looks at: everything an owner could see waiting on them, and what the agent runner said of the Runs that failed. */
export interface OwnersView {
  readonly order: OrderView;
  /** The Inbox of the run's own Foreman, which has this one Order. */
  readonly inbox: readonly InboxItem[];
  /** The most the Benchmark run may cost, which is the Order's cap from its spec Gate on. */
  readonly capUsd: number;
  /** What counts against the cap has reached it, though the Foreman may not know (`OrderLeash.atCap`). */
  readonly atCap: boolean;
  /** How many times each Run was answered already, by its id. */
  readonly answered: ReadonlyMap<string, number>;
  /** How each failed Run failed, by its id. */
  readonly failures: ReadonlyMap<string, RunFailure>;
}

export type RunFailure = Omit<Extract<RunEvent, { type: "RunFailed" }>, "type" | "runId">;

/** What the scripted owner does next: a command for the Foreman, or the end of the run. */
export type OwnersMove = { readonly command: ForemanCommand } | { readonly ending: Ending };

/** The answer to a question the agent recommends no answer to. */
export const NO_PREFERENCE = "No preference: use your own judgement and carry on.";

/** How many times one Run may ask, so that an agent that only ever asks can't keep a run going. */
export const MAX_ROUNDS = 20;

/** Which ending counts when there are several at once: whatever isn't the side's doing first, and an open merge Gate last. */
const PRECEDENCE: readonly Ending["kind"][] = ["refused by Claude", "stopped at its cap", "not run", "broke off", "ended early", "finished"];

/**
 * The owner of a Benchmark's Order: one fixed answer to each thing that waits
 * on them, so that no human help reaches one side only. Undefined when
 * nothing waits. The caller carries the move out and asks again.
 */
export function scriptedOwner(view: OwnersView): OwnersMove | undefined {
  const moves: OwnersMove[] = [...(view.atCap ? [{ ending: { kind: "stopped at its cap" } } as const] : []), ...grillingMove(view), ...view.inbox.map((item) => itemMove(item, view))];
  const endings = moves.flatMap((move) => ("ending" in move ? [move.ending] : []));
  if (endings.length === 0) return moves[0];
  return { ending: endings.sort((a, b) => PRECEDENCE.indexOf(a.kind) - PRECEDENCE.indexOf(b.kind))[0]! };
}

/** A grilling round waits in the Order's conversation, not in the Inbox. */
function grillingMove({ order, answered }: OwnersView): OwnersMove[] {
  if (!order.awaitingAnswer) return [];
  const round = order.conversation.findLast((message) => message.round !== undefined)?.round;
  const run = order.runs.findLast((candidate) => candidate.status === "WaitingOnOwner" && candidate.ticketId === undefined);
  return [
    answering(round?.questions ?? [], answered.get(run?.id ?? "") ?? 0, (text) => ({
      type: "Answer",
      orderId: order.id,
      text,
      // Every side works on the task's one repo.
      ...(round?.proposedRepo !== undefined && { proposedRepo: "decline" as const }),
      from: "ui",
    })),
  ];
}

function itemMove(item: InboxItem, view: OwnersView): OwnersMove {
  const decide = (decision: "approve" | "reject", more: { readonly capUsd?: number; readonly comment?: string } = {}): OwnersMove => ({
    command: { type: "ResolveInboxItem", itemId: item.id, decision, ...more, from: "ui" },
  });
  switch (item.kind) {
    case "Question":
    case "SeamCheck":
      // A seam check is approved in words: with the seams the PM recommends.
      return answering(item.questions, view.answered.get(item.runId) ?? 0, (text) => ({ type: "AnswerQuestion", itemId: item.id, text, from: "ui" }));
    case "SpecGate":
      // Named here, the cap stays: without it the estimate would replace it.
      return decide("approve", { capUsd: view.capUsd });
    case "CredentialRequest":
      return decide("reject", { comment: "There are no real credentials here. Do the work without them." });
    case "IssueRequest":
      return decide("reject", { comment: "File nothing here. Do the rest of the work without them." });
    case "BrainChange":
      // It holds nothing up, and approving it would change what the Order's later Runs read.
      return decide("reject");
    case "ReadinessFailed":
      // Go on anyway. The task's tests passed on this commit when `check` ran them, and the other sides work on it as it is,
      // with an app that doesn't come up too: one that needs a dev secret can't, since there are none here.
      return decide("reject");
    case "SpecConflict":
      // Keep the spec: it is what this owner approved.
      return decide("approve");
    case "MergeGate":
      return { ending: { kind: "finished" } };
    case "OrderCap":
      return { ending: { kind: "stopped at its cap" } };
    case "ClaudeAccount":
    case "PlanLimit":
      return { ending: { kind: "refused by Claude", reason: item.message } };
    case "SandboxGatewayDown":
      return { ending: { kind: "not run", reason: item.reason } };
    case "SandboxBuildFailed":
    case "SandboxDockerfileOldForm":
      return { ending: { kind: "not run", reason: item.title } };
    default:
      return { ending: failedForAnotherReason(item, view) ?? { kind: "ended early", reason: named(item) } };
  }
}

/** The recommended answer to each question, unless the Run asked too often. */
function answering(questions: readonly AgentQuestion[], answered: number, command: (text: string) => ForemanCommand): OwnersMove {
  if (answered >= MAX_ROUNDS) {
    return { ending: { kind: "ended early", reason: `One agent asked more than ${MAX_ROUNDS} times. Its last question: ${questions[0]?.question ?? "none"}` } };
  }
  const answers = questions.map(({ recommendedAnswer }, index) => `${index + 1}. ${recommendedAnswer?.trim() || NO_PREFERENCE}`);
  return { command: command(answers.length === 0 ? NO_PREFERENCE : answers.join("\n")) };
}

/** An item for a Run that failed for good, when the last failure behind it wasn't the side's doing. */
function failedForAnotherReason(item: InboxItem, { order, failures }: OwnersView): Ending | undefined {
  const behind = (run: OrderView["runs"][number]) =>
    item.kind === "RunFailed" ? run.id === item.runId : item.kind === "FailedTicket" ? run.ticketId === item.ticketId : item.kind === "VerifierFailed" && run.role === "verifier";
  const failure = failures.get(order.runs.findLast((run) => run.status === "Failed" && behind(run))?.id ?? "");
  if (failure?.reason === NO_CLAUDE_CREDENTIAL) return { kind: "refused by Claude", reason: failure.reason };
  if (failure?.sandbox === true || failure?.gatewayDown === true) return { kind: "not run", reason: failure.reason };
  return undefined;
}

/** The item as the report names it: its kind, its title and, when it has one, its reason. */
function named(item: InboxItem): string {
  const reason = "reason" in item ? item.reason : item.kind === "FailedTicket" ? item.attempts.at(-1)?.reason : undefined;
  return `it stopped on ${INBOX_KIND_LABELS[item.kind]}: ${item.title}${reason === undefined ? "" : ` (${reason})`}`;
}
