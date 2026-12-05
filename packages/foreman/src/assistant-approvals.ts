import type { ForemanContext } from "./context.ts";
import type { AssistantTaskView } from "./assistant-tasks.ts";
import type { CommandResult, ResolveInboxItem, StartOrder } from "./commands.ts";
import type { AssistantActionItem, OrderSuggestionItem } from "./inbox.ts";
import type {
  AssistantActionOutcome,
  AssistantActionProposal,
  AssistantGitHubWrite,
  AssistantOrderSuggestion,
  AssistantOrderSuggestionReport,
  AssistantOutboundAction,
  AssistantPort,
} from "./ports/index.ts";
import { isLocalPath } from "./target-repos.ts";
import { errorText } from "./text.ts";

/** Waiting for the owner; Approved and then Done or Failed for an action; Approved or Rejected for a suggestion. */
export type AssistantApprovalStatus = "Waiting" | "Approved" | "Rejected" | "Done" | "Failed";

/** Something an Assistant Task proposed, as its Task shows it. The Inbox item holds the rest. */
export interface AssistantApprovalView {
  /** The Inbox item the owner decides on. */
  readonly itemId: string;
  readonly kind: AssistantApprovalItem["kind"];
  /** One line: the action's summary, or the start of the suggested request. */
  readonly summary: string;
  readonly status: AssistantApprovalStatus;
  /** What came of an approved action, in the Assistant's words (or the gateway's, for a GitHub write). */
  readonly detail?: string;
  /** The comment or issue an approved GitHub write made, on github.com. */
  readonly url?: string;
  /** The Order an approved suggestion started. */
  readonly orderId?: string;
}

export type AssistantApprovalItem = AssistantActionItem | OrderSuggestionItem;

/** What the Assistant's proposals need from the Foreman that hosts them. */
export interface AssistantApprovalsHost extends Pick<ForemanContext, "now" | "emit" | "openInboxItem" | "closeInboxItem"> {
  readonly assistant: AssistantPort;
  serially(task: () => Promise<void>): Promise<void>;
  /** Starts an Order as the owner would, with every check StartOrder has. */
  startOrder(command: StartOrder): Promise<CommandResult>;
  task(taskId: string): AssistantTaskView | undefined;
  saveTask(task: AssistantTaskView): void;
}

/** One Task can't flood the Inbox, whatever it read. */
export const MAX_PROPOSALS_PER_TASK = 5;

const LIMITS = { line: 200, request: 4000, text: 20_000 } as const;
const KINDS: readonly AssistantOutboundAction["kind"][] = ["send", "create", "change"];
/** Stricter than StartOrder's check: no dot-only names from another trust zone. */
const TARGET_REPO = /^(?!\.+\/)[A-Za-z0-9_.-]+\/(?!\.+$)[A-Za-z0-9_.-]+$/;

function clip(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;
}

function line(value: unknown, limit: number = LIMITS.line): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.replace(/\s+/g, " ").trim();
  return text === "" ? undefined : clip(text, limit);
}

function id(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" && value.length <= 200 ? value : undefined;
}

/** The longest GitHub issue title, and the longest comment or issue text. Twin: GITHUB_TITLE_LIMIT and GITHUB_BODY_LIMIT in the assistant package's gateway-protocol.ts. */
export const GITHUB_TITLE_LIMIT = 256;
export const GITHUB_BODY_LIMIT = 3000;
const GITHUB_REPO = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/(?!\.+$)[A-Za-z0-9_.-]{1,100}$/;
const CONTROL = /[\u0000-\u001f\u007f]/;
const CONTROL_IN_TEXT = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/**
 * A GitHub write as the gateway would make it, checked field by field, or
 * nothing: never trimmed or cut, so what the owner approves is what is
 * posted. Twin: checkGitHubWrite in the assistant package's gateway-protocol.ts.
 */
export function checkGitHubWrite(value: unknown): AssistantGitHubWrite | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const { op, repo, number, title, body } = value as Record<string, unknown>;
  if (typeof repo !== "string" || !GITHUB_REPO.test(repo)) return undefined;
  if (typeof body !== "string" || body.length > GITHUB_BODY_LIMIT || CONTROL_IN_TEXT.test(body)) return undefined;
  if (op === "comment") {
    if (typeof number !== "number" || !Number.isSafeInteger(number) || number < 1 || body.trim() === "") return undefined;
    return { op, repo, number, body };
  }
  if (op === "open-issue") {
    if (typeof title !== "string" || title.trim() === "" || title.length > GITHUB_TITLE_LIMIT || CONTROL.test(title)) return undefined;
    return { op, repo, title, body };
  }
  return undefined;
}

/** A GitHub action as the owner sees it: the write decides the target and the text, whatever else the report says. */
function checkGitHubAction(fields: Record<string, unknown>): AssistantOutboundAction | undefined {
  const github = checkGitHubWrite(fields.github);
  if (!github) return undefined;
  const target = github.op === "comment" ? `${github.repo}#${github.number}` : github.repo;
  const fallback = github.op === "comment" ? `Comment on ${target}` : `Open an issue on ${github.repo}: ${github.title}`;
  return { kind: "create", target, summary: line(fields.summary) ?? line(fallback)!, body: github.body, github };
}

/** The action as the owner will see it, or nothing when the Assistant's report doesn't hold one. */
function checkAction(value: unknown): AssistantOutboundAction | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const fields = value as Record<string, unknown>;
  // A GitHub action that doesn't check out is dropped whole, never shown as a plain one.
  if (fields.github !== undefined) return checkGitHubAction(fields);
  const kind = KINDS.find((candidate) => candidate === fields.kind);
  const target = line(fields.target);
  const summary = line(fields.summary);
  if (!kind || !target || !summary) return undefined;
  return { kind, target, summary, body: typeof fields.body === "string" ? clip(fields.body, LIMITS.text) : "" };
}

/**
 * An `owner/name`, or a folder path on one line. A path is only kept here:
 * approving the suggestion resolves it with every check StartOrder has.
 */
function checkTargetRepo(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const typed = value.trim();
  if (TARGET_REPO.test(typed)) return typed;
  if (isLocalPath(typed) && typed.length <= LIMITS.line && !/[\u0000-\u001f\u007f]/.test(typed)) return typed;
  return undefined;
}

function checkSuggestion(value: unknown): AssistantOrderSuggestion | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const fields = value as Record<string, unknown>;
  const request = typeof fields.request === "string" && fields.request.trim() !== "" ? clip(fields.request.trim(), LIMITS.request) : undefined;
  if (!request) return undefined;
  const targetRepo = checkTargetRepo(fields.targetRepo);
  const reason = typeof fields.reason === "string" ? clip(fields.reason.trim(), LIMITS.text) : "";
  return { request, ...(targetRepo && { targetRepo }), reason };
}

/**
 * The Assistant's proposals (ADR-0004). Each action it would take outside
 * itself and each Order it suggests opens an Inbox item, and nothing more:
 * the Assistant hears the owner's decision on an action and may carry it out
 * only on approval, and a suggestion becomes an Order only when the owner
 * approves it, as it is or rewritten. What the Assistant read never reaches
 * the factory on its own.
 */
export function createAssistantApprovals(host: AssistantApprovalsHost) {
  /** Ids each Task already proposed, so a repeat opens nothing. */
  const proposed = new Map<string, Set<string>>();

  async function change(taskId: string, itemId: string, update: Partial<AssistantApprovalView>): Promise<void> {
    const task = host.task(taskId);
    if (!task) return;
    const approvals = (task.approvals ?? []).map((approval) => (approval.itemId === itemId ? { ...approval, ...update } : approval));
    const saved = { ...task, approvals };
    host.saveTask(saved);
    await host.emit({ type: "AssistantApprovalChanged", at: host.now(), task: saved, itemId });
  }

  async function open(task: AssistantTaskView, key: string, summary: string, fields: NewApprovalItem): Promise<void> {
    const seen = proposed.get(task.id) ?? new Set<string>();
    if (seen.has(key) || seen.size >= MAX_PROPOSALS_PER_TASK) return;
    seen.add(key);
    proposed.set(task.id, seen);
    const item = await host.openInboxItem(fields);
    const view: AssistantApprovalView = { itemId: item.id, kind: fields.kind, summary, status: "Waiting" };
    const latest = host.task(task.id) ?? task;
    const saved = { ...latest, approvals: [...(latest.approvals ?? []), view] };
    host.saveTask(saved);
    await host.emit({ type: "AssistantApprovalChanged", at: host.now(), task: saved, itemId: item.id });
  }

  /** Tells the Assistant the owner's decision, outside the Foreman's queue: carrying an action out can take a while. */
  function tellAssistant(item: AssistantActionItem, approved: boolean): void {
    void host.assistant
      .decideAction({ actionId: item.actionId, approved })
      .catch((error: unknown) => ({ performed: false, detail: `Couldn't reach the Assistant: ${errorText(error)}` }))
      .then((outcome) => {
        if (!approved) return;
        return host.serially(() =>
          change(item.taskId, item.id, { status: outcome.performed ? "Done" : "Failed", detail: outcome.detail }),
        );
      })
      .catch((error: unknown) => console.error("Foreman could not record what came of an Assistant action", error));
  }

  /**
   * Hands an approved GitHub write to the Assistant gateway (ADR-0015), under
   * the Inbox item's id so the gateway makes it once, outside the Foreman's
   * queue, and records the link or why not on the Task.
   */
  function writeToGitHub(item: AssistantActionItem, write: AssistantGitHubWrite): void {
    void host.assistant
      .writeGitHub({ writeId: item.id, write })
      .catch((error: unknown): AssistantActionOutcome => ({ performed: false, detail: `Couldn't reach the Assistant gateway: ${errorText(error)}` }))
      .then((outcome) =>
        host.serially(() =>
          change(item.taskId, item.id, {
            status: outcome.performed ? "Done" : "Failed",
            detail: outcome.detail,
            ...(outcome.performed && typeof outcome.url === "string" && outcome.url.startsWith("https://github.com/") && { url: outcome.url }),
          }),
        ),
      )
      .catch((error: unknown) => console.error("Foreman could not record what came of an approved GitHub write", error));
  }

  async function resolveAction(item: AssistantActionItem, command: ResolveInboxItem, comment: string): Promise<CommandResult> {
    const approved = command.decision === "approve";
    await host.closeInboxItem(item, {
      outcome: approved ? "Approved" : "Rejected",
      from: command.from,
      ...(!approved && comment !== "" && { comment }),
    });
    await change(item.taskId, item.id, { status: approved ? "Approved" : "Rejected" });
    // A GitHub action is the gateway's to write, on approval only; rejecting it asks nothing of anyone.
    if (item.action.github !== undefined) {
      if (approved) writeToGitHub(item, item.action.github);
    } else tellAssistant(item, approved);
    return { ok: true };
  }

  async function resolveSuggestion(item: OrderSuggestionItem, command: ResolveInboxItem, comment: string): Promise<CommandResult> {
    if (command.decision === "reject") {
      await host.closeInboxItem(item, { outcome: "Rejected", from: command.from, ...(comment !== "" && { comment }) });
      await change(item.taskId, item.id, { status: "Rejected" });
      return { ok: true };
    }
    // Only what the owner approved crosses: the request and the Target Repo, never the Assistant's reason.
    const started = await host.startOrder({
      type: "StartOrder",
      request: typeof command.request === "string" ? command.request : item.suggestion.request,
      targetRepo: typeof command.targetRepo === "string" ? command.targetRepo : (item.suggestion.targetRepo ?? ""),
    });
    if (!started.ok) return started;
    const { orderId } = started as { orderId: string };
    await host.closeInboxItem(item, { outcome: "Approved", from: command.from });
    await change(item.taskId, item.id, { status: "Approved", orderId });
    return { ok: true, orderId };
  }

  return {
    /** What to keep across a restart: what each Task already proposed, so a repeat still opens nothing. */
    snapshot(): readonly (readonly [string, readonly string[]])[] {
      return [...proposed].map(([taskId, keys]) => [taskId, [...keys]]);
    },
    restore(state: readonly (readonly [string, readonly string[]])[]): void {
      for (const [taskId, keys] of state) proposed.set(taskId, new Set(keys));
    },
    /** Opens an Inbox item for what a Task proposed, once the report checks out. */
    async propose(task: AssistantTaskView, report: AssistantActionProposal | AssistantOrderSuggestionReport): Promise<void> {
      if (report.type === "ActionProposed") {
        const actionId = id(report.actionId);
        const action = checkAction(report.action);
        if (!actionId || !action) return;
        await open(task, `action:${actionId}`, action.summary, {
          kind: "AssistantAction",
          title: `Approve the Assistant's action: ${action.summary}`,
          taskId: task.id,
          actionId,
          action,
        });
        return;
      }
      const suggestionId = id(report.suggestionId);
      const suggestion = checkSuggestion(report.suggestion);
      if (!suggestionId || !suggestion) return;
      const summary = line(suggestion.request, 100)!;
      await open(task, `suggestion:${suggestionId}`, summary, {
        kind: "OrderSuggestion",
        title: `The Assistant suggests an Order: ${summary}`,
        taskId: task.id,
        suggestionId,
        suggestion,
      });
    },
    /** The owner's decision on an action or a suggestion. Neither needs a comment to reject. */
    resolve(item: AssistantApprovalItem, command: ResolveInboxItem): Promise<CommandResult> {
      const comment = typeof command.comment === "string" ? command.comment.trim() : "";
      return item.kind === "AssistantAction" ? resolveAction(item, command, comment) : resolveSuggestion(item, command, comment);
    },
  };
}

type NewApprovalItem = Omit<AssistantActionItem, "id" | "openedAt"> | Omit<OrderSuggestionItem, "id" | "openedAt">;
