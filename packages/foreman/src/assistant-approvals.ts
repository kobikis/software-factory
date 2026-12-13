import type { ForemanContext } from "./context.ts";
import type { AssistantTaskView } from "./assistant-tasks.ts";
import type { CommandResult, ResolveInboxItem, StartOrder } from "./commands.ts";
import type { AssistantActionItem, OrderSuggestionItem } from "./inbox.ts";
import type {
  AssistantActionOutcome,
  AssistantActionProposal,
  AssistantGitHubWrite,
  AssistantMcpCall,
  AssistantOrderSuggestion,
  AssistantOrderSuggestionReport,
  AssistantOutboundAction,
  AssistantPort,
} from "./ports/index.ts";
import { checkGitHubWrite, githubActionOf, githubWriteSummary, isGitHubLink } from "./github-actions.ts";
import { checkMcpCall, mcpActionOf } from "./mcp-actions.ts";
import { isLocalPath } from "./target-repos.ts";
import { errorText } from "./text.ts";

/**
 * Waiting for the owner; Approved and then Done or Failed for an action;
 * Approved or Rejected for a suggestion. An approved GitHub write is Writing
 * while the gateway makes it (saved so before it is handed over), then Done,
 * Failed, or Unknown when no answer came: it may have been posted, and it is
 * never handed over again. An approved call to an MCP connection's Ask tool
 * is Calling the same way (ADR-0017); one still waiting when its tool or
 * connection goes away is Withdrawn.
 */
export type AssistantApprovalStatus = "Waiting" | "Approved" | "Writing" | "Calling" | "Rejected" | "Withdrawn" | "Done" | "Failed" | "Unknown";

/** What came of an approved action, once something did: what Surfaces tell the owner in the Task's thread or chat. */
export type SettledApprovalStatus = Extract<AssistantApprovalStatus, "Done" | "Failed" | "Unknown">;

/** Whether an approved action's outcome came (or it is known no answer will come for now): what Surfaces tell the owner about. */
export function isSettledApproval(status: AssistantApprovalStatus): status is SettledApprovalStatus {
  return status === "Done" || status === "Failed" || status === "Unknown";
}

/** How each Surface opens the line saying what came of an approved action. */
export const SETTLED_APPROVAL_WORDS: Readonly<Record<SettledApprovalStatus, string>> = {
  Done: "Done",
  Failed: "Couldn't do it",
  Unknown: "Not known yet",
};

/** Why an approved GitHub write's outcome isn't known after a restart: it was handed to the gateway, and no answer was saved. */
export const RESTARTED_WHILE_WRITING = "The factory restarted while posting; check GitHub before asking again.";

/** Why an approved MCP call's outcome isn't known after a restart: it was handed to the gateway, and no answer was saved. */
export function restartedWhileCalling(call: { readonly connection: string; readonly tool: string }): string {
  return `The factory restarted while the call to ${call.tool} on ${call.connection} was being made; check ${call.connection} before asking again.`;
}

/** Something an Assistant Task proposed, as its Task shows it. The Inbox item holds the rest. */
export interface AssistantApprovalView {
  /** The Inbox item the owner decides on. */
  readonly itemId: string;
  readonly kind: AssistantApprovalItem["kind"];
  /** One line: the action's summary, or the start of the suggested request. */
  readonly summary: string;
  readonly status: AssistantApprovalStatus;
  /** What came of an approved action, in the Assistant's words (or the gateway's, for a GitHub write; the tool's answer, for an MCP call). */
  readonly detail?: string;
  /** The comment or issue an approved GitHub write made, on github.com. */
  readonly url?: string;
  /** The Order an approved suggestion started. */
  readonly orderId?: string;
  /** For a proposed call to an MCP connection's Ask tool: which connection and tool, by name. The Inbox item holds the arguments. */
  readonly mcp?: { readonly connection: string; readonly tool: string };
}

export type AssistantApprovalItem = AssistantActionItem | OrderSuggestionItem;

/** What the Assistant's proposals need from the Foreman that hosts them. */
export interface AssistantApprovalsHost extends Pick<ForemanContext, "now" | "emit" | "openInboxItem" | "closeInboxItem" | "inbox"> {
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

/** A GitHub action as the owner sees it: the write decides the target and the text, whatever else the report says. */
function checkGitHubAction(fields: Record<string, unknown>): AssistantOutboundAction | undefined {
  const github = checkGitHubWrite(fields.github);
  if (!github) return undefined;
  return githubActionOf(github, line(fields.summary) ?? line(githubWriteSummary(github)));
}

/** The action as the owner will see it, or nothing when the Assistant's report doesn't hold one. */
function checkAction(value: unknown): AssistantOutboundAction | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const fields = value as Record<string, unknown>;
  // A GitHub action or an MCP call that doesn't check out is dropped whole, never shown as a plain one.
  if (fields.mcp !== undefined) {
    const call = checkMcpCall(fields.mcp);
    return call === undefined ? undefined : mcpActionOf(call);
  }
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
  const repos = checkTargetRepos(Array.isArray(fields.targetRepos) ? fields.targetRepos : [fields.targetRepo]);
  const reason = typeof fields.reason === "string" ? clip(fields.reason.trim(), LIMITS.text) : "";
  return { request, ...(repos[0] !== undefined && { targetRepo: repos[0] }), ...(repos.length > 1 && { targetRepos: repos }), reason };
}

/** At most this many Target Repos are kept from one suggestion. */
const MAX_SUGGESTED_REPOS = 10;

/** The suggestion's Target Repos that check out, each once, in order. */
function checkTargetRepos(values: readonly unknown[]): string[] {
  const repos = values.map(checkTargetRepo).filter((repo): repo is string => repo !== undefined);
  return [...new Set(repos)].slice(0, MAX_SUGGESTED_REPOS);
}

/** The Target Repos to start an approved suggestion on: the owner's rewrite, else what the Assistant named (one repo as before). */
function approvedRepos(item: OrderSuggestionItem, command: ResolveInboxItem): Pick<StartOrder, "targetRepo" | "targetRepos"> {
  if (Array.isArray(command.targetRepos)) return { targetRepos: command.targetRepos };
  if (typeof command.targetRepo === "string") return { targetRepo: command.targetRepo };
  if (item.suggestion.targetRepos !== undefined) return { targetRepos: item.suggestion.targetRepos };
  return { targetRepo: item.suggestion.targetRepo ?? "" };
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
  /** The approved actions being carried out now, by Inbox item id, so a drain waits for them. Never checkpointed. */
  const carrying = new Set<string>();

  async function change(taskId: string, itemId: string, update: Partial<AssistantApprovalView>): Promise<void> {
    const task = host.task(taskId);
    if (!task) return;
    const approvals = (task.approvals ?? []).map((approval) => (approval.itemId === itemId ? { ...approval, ...update } : approval));
    const saved = { ...task, approvals };
    host.saveTask(saved);
    await host.emit({ type: "AssistantApprovalChanged", at: host.now(), task: saved, itemId });
  }

  async function open(task: AssistantTaskView, key: string, summary: string, fields: NewApprovalItem, extra: Pick<AssistantApprovalView, "mcp"> = {}): Promise<void> {
    const seen = proposed.get(task.id) ?? new Set<string>();
    if (seen.has(key) || seen.size >= MAX_PROPOSALS_PER_TASK) return;
    seen.add(key);
    proposed.set(task.id, seen);
    const item = await host.openInboxItem(fields);
    const view: AssistantApprovalView = { itemId: item.id, kind: fields.kind, summary, status: "Waiting", ...extra };
    const latest = host.task(task.id) ?? task;
    const saved = { ...latest, approvals: [...(latest.approvals ?? []), view] };
    host.saveTask(saved);
    await host.emit({ type: "AssistantApprovalChanged", at: host.now(), task: saved, itemId: item.id });
  }

  /** Tells the Assistant the owner's decision, outside the Foreman's queue: carrying an action out can take a while. */
  function tellAssistant(item: AssistantActionItem, approved: boolean): void {
    if (approved) carrying.add(item.id);
    void host.assistant
      .decideAction({ actionId: item.actionId, approved })
      .catch((error: unknown) => ({ performed: false, detail: `Couldn't reach the Assistant: ${errorText(error)}` }))
      .then((outcome) => {
        if (!approved) return;
        return host.serially(() => {
          carrying.delete(item.id);
          return change(item.taskId, item.id, { status: outcome.performed ? "Done" : "Failed", detail: outcome.detail });
        });
      })
      .catch((error: unknown) => console.error("Foreman could not record what came of an Assistant action", error));
  }

  /** Records what the gateway said of an approved GitHub write: the link, why not, or that no answer came. */
  function recordGitHubOutcome(item: AssistantActionItem, outcome: AssistantActionOutcome): Promise<void> {
    return host.serially(() => {
      carrying.delete(item.id);
      return change(item.taskId, item.id, {
        status: outcome.performed ? "Done" : outcome.unknown === true ? "Unknown" : "Failed",
        detail: outcome.detail,
        ...(outcome.performed && typeof outcome.url === "string" && isGitHubLink(outcome.url) && { url: outcome.url }),
      });
    });
  }

  /**
   * Hands an approved GitHub write to the Assistant gateway (ADR-0015), under
   * the Inbox item's id so the gateway makes it once, and records the link or
   * why not on the Task. It is handed over only after the checkpoint holding
   * it as Writing is saved (the next turn of the Foreman's queue), so a
   * restart can never hand it over twice. A late answer updates the outcome.
   */
  function writeToGitHub(item: AssistantActionItem, write: AssistantGitHubWrite): void {
    const fail = (what: string) => (error: unknown) => console.error(`Foreman could not record ${what} of an approved GitHub write`, error);
    carrying.add(item.id);
    void host
      .serially(async () => {})
      .then(() => host.assistant.writeGitHub({ writeId: item.id, write }, (late) => void recordGitHubOutcome(item, late).catch(fail("the late answer"))))
      .catch((error: unknown): AssistantActionOutcome => ({ performed: false, detail: `Couldn't reach the Assistant gateway: ${errorText(error)}` }))
      .then((outcome) => recordGitHubOutcome(item, outcome))
      .catch(fail("what came"));
  }

  /** Records what the gateway said of an approved MCP call: the tool's answer, why not, or that no answer came. */
  function recordMcpOutcome(item: AssistantActionItem, outcome: AssistantActionOutcome): Promise<void> {
    return host.serially(() => {
      carrying.delete(item.id);
      return change(item.taskId, item.id, { status: outcome.performed ? "Done" : outcome.unknown === true ? "Unknown" : "Failed", detail: outcome.detail });
    });
  }

  /**
   * Hands an approved call to an MCP connection's Ask tool to the Assistant
   * gateway (ADR-0017), under the Inbox item's id so the gateway makes it
   * once, and records the tool's answer or why not on the Task. As with a
   * GitHub write, it is handed over only once the checkpoint holding it as
   * Calling is saved, so a restart never hands it over twice.
   */
  function callMcp(item: AssistantActionItem, call: AssistantMcpCall): void {
    const fail = (what: string) => (error: unknown) => console.error(`Foreman could not record ${what} of an approved MCP call`, error);
    carrying.add(item.id);
    void host
      .serially(async () => {})
      .then(() => host.assistant.callMcpTool({ callId: item.id, taskId: item.taskId, call }, (late) => void recordMcpOutcome(item, late).catch(fail("the late answer"))))
      .catch((error: unknown): AssistantActionOutcome => ({ performed: false, detail: `Couldn't reach the Assistant gateway: ${errorText(error)}` }))
      .then((outcome) => recordMcpOutcome(item, outcome))
      .catch(fail("what came"));
  }

  async function resolveAction(item: AssistantActionItem, command: ResolveInboxItem, comment: string): Promise<CommandResult> {
    const approved = command.decision === "approve";
    await host.closeInboxItem(item, {
      outcome: approved ? "Approved" : "Rejected",
      from: command.from,
      ...(!approved && comment !== "" && { comment }),
    });
    // A GitHub action or an MCP call is the gateway's to make, on approval only; rejecting it asks nothing of anyone.
    const github = approved ? item.action.github : undefined;
    const mcp = approved ? item.action.mcp : undefined;
    await change(item.taskId, item.id, { status: github !== undefined ? "Writing" : mcp !== undefined ? "Calling" : approved ? "Approved" : "Rejected" });
    if (github !== undefined) writeToGitHub(item, github);
    else if (mcp !== undefined) callMcp(item, mcp);
    else if (item.action.github === undefined && item.action.mcp === undefined) tellAssistant(item, approved);
    return { ok: true };
  }

  async function resolveSuggestion(item: OrderSuggestionItem, command: ResolveInboxItem, comment: string): Promise<CommandResult> {
    if (command.decision === "reject") {
      await host.closeInboxItem(item, { outcome: "Rejected", from: command.from, ...(comment !== "" && { comment }) });
      await change(item.taskId, item.id, { status: "Rejected" });
      return { ok: true };
    }
    // Only what the owner approved crosses: the request and the Target Repos, never the Assistant's reason.
    const started = await host.startOrder({
      type: "StartOrder",
      request: typeof command.request === "string" ? command.request : item.suggestion.request,
      ...approvedRepos(item, command),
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
    /** How many approved actions are being carried out now (a GitHub write being posted, an MCP call being made, …). */
    carryingOut(): number {
      return carrying.size;
    },
    restore(state: readonly (readonly [string, readonly string[]])[]): void {
      for (const [taskId, keys] of state) proposed.set(taskId, new Set(keys));
    },
    /**
     * After a restart: a GitHub write that was Writing was handed to the
     * gateway and no answer was saved, so it may have been posted. It is never
     * handed over again; the owner is told to check GitHub.
     */
    async interruptedWrites(tasks: readonly AssistantTaskView[]): Promise<void> {
      for (const task of tasks) {
        for (const approval of task.approvals ?? []) {
          if (approval.status === "Writing") await change(task.id, approval.itemId, { status: "Unknown", detail: RESTARTED_WHILE_WRITING });
          if (approval.status === "Calling") {
            const detail =
              approval.mcp === undefined ? "The factory restarted while the call was being made; check the connection before asking again." : restartedWhileCalling(approval.mcp);
            await change(task.id, approval.itemId, { status: "Unknown", detail });
          }
        }
      }
    },
    /**
     * Closes, as Withdrawn, every open proposal of a call to `connection`'s
     * tools (only `tool`'s, when given): the owner turned the connection off,
     * removed it, or set the tool Off, so it can no longer be made (ADR-0017).
     */
    async withdrawMcp(connection: string, tool: string | undefined, reason: string): Promise<void> {
      for (const item of host.inbox()) {
        if (item.kind !== "AssistantAction" || item.action.mcp === undefined) continue;
        if (item.action.mcp.connection !== connection || (tool !== undefined && item.action.mcp.tool !== tool)) continue;
        await host.closeInboxItem(item, { outcome: "Withdrawn", comment: reason });
        await change(item.taskId, item.id, { status: "Withdrawn", detail: reason });
      }
    },
    /** Opens an Inbox item for what a Task proposed, once the report checks out. */
    async propose(task: AssistantTaskView, report: AssistantActionProposal | AssistantOrderSuggestionReport): Promise<void> {
      if (report.type === "ActionProposed") {
        const actionId = id(report.actionId);
        const action = checkAction(report.action);
        if (!actionId || !action) return;
        await open(
          task,
          `action:${actionId}`,
          action.summary,
          {
            kind: "AssistantAction",
            title: `Approve the Assistant's action: ${action.summary}`,
            taskId: task.id,
            actionId,
            action,
          },
          action.mcp === undefined ? {} : { mcp: { connection: action.mcp.connection, tool: action.mcp.tool } },
        );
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
