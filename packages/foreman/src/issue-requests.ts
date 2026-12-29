import type { ForemanContext } from "./context.ts";
import { alreadyOpened, checkedScenarios, FACTORY_ISSUE_LABEL, FACTORY_ISSUE_TEXT_LIMIT, FACTORY_ISSUE_TITLE_LIMIT } from "./factory-issues.ts";
import { withoutMentions } from "./mentions.ts";
import { HOLDOUT_FIX, withholdScenarioText } from "./holdout.ts";
import type { InboxItem, IssueRequestItem } from "./inbox.ts";
import { READY_FOR_AGENT } from "./labels.ts";
import { ticketRepo, type FiledIssue, type OrderView, type RunView, type Surface, type TicketIssues } from "./orders.ts";
import type { ForemanPorts, RequestedIssue, RunEvent, Tracker } from "./ports/index.ts";
import { hasCredentialShape } from "./secret-shapes.ts";
import { errorText, plural } from "./text.ts";
import { ticketName } from "./ticket-ids.ts";

/** The most issues one request may hold. A Run with more asks again for the rest. */
export const REQUESTED_ISSUES_LIMIT = 10;
/** The longest one request's titles and texts may be together, so the owner is shown all of them whole, in Slack too. */
export const REQUESTED_ISSUES_TEXT_LIMIT = 10_000;

/** What issue requests need from the Foreman. */
export interface IssueRequestsDeps extends Pick<ForemanContext, "save" | "post" | "closeInboxItem"> {
  readonly ports: ForemanPorts;
  order(id: string): OrderView | undefined;
  /** A repo's own tracker, with its Tickets' plain numbers. */
  readonly trackerOf: (repo: string) => Tracker;
  openInboxItem(fields: Omit<IssueRequestItem, "id" | "openedAt">): Promise<unknown>;
  /** Saves an open item as it is now, so a restart knows it. */
  readonly updateInboxItem: (item: InboxItem) => Promise<void>;
  failRun(runId: string, reason: string): Promise<void>;
}

/**
 * Issues a Ticket asks for (#362). No sandbox can write to GitHub (ADR-0012),
 * so an Implementer hands the factory the issues to file and waits. The owner
 * sees each one whole, as anyone may be able to read the repo's issues, and
 * approving files them and gives the Run their numbers. As with the factory's
 * own issues (ADR-0028), what the owner is shown is already safe to post, and
 * is posted as it is.
 */
export interface IssueRequests {
  /** A Run asked for issues: they wait for the owner, or the Run hears at once why they can't. */
  requested(order: OrderView, run: RunView, event: Extract<RunEvent, { type: "RunRequestedIssues" }>): Promise<void>;
  /** The owner decided. On an error the item stays open, keeping what was filed. */
  resolve(item: IssueRequestItem, decision: { approve: boolean; from: Surface; comment: string }): Promise<{ error?: string }>;
}

/** The most labels one issue may have, and the longest one GitHub takes. */
const LABELS_LIMIT = 10;
const LABEL_LENGTH_LIMIT = 50;

/** What a Ticket's later Implementer passes are told of the issues it already asked for; undefined when it asked for none. */
export function issuesSoFar(issues: TicketIssues | undefined): string | undefined {
  if (issues === undefined || (issues.filed.length === 0 && issues.declined.length === 0)) return undefined;
  return [
    "An earlier pass on this Ticket already asked for its issues, so don't ask for these again, in any words:",
    ...issues.filed.map((issue) => `- filed as #${issue.id}: ${issue.title} (${issue.url})`),
    ...issues.declined.map((title) => `- the owner chose not to file: ${title}`),
  ].join("\n");
}

/** A label that would set the factory to work on the issue, or say it is one of an Order's Tickets. */
function startsWork(label: string): boolean {
  return label === READY_FOR_AGENT || label === HOLDOUT_FIX || /^(order|role):/.test(label);
}

export function createIssueRequests(deps: IssueRequestsDeps): IssueRequests {
  const { ports } = deps;

  /** Why the owner isn't asked, if they aren't. */
  function refusal(run: RunView, issues: readonly RequestedIssue[]): string | undefined {
    if (run.ticketId === undefined || run.reviewer === true) return "only a Ticket's Implementer may ask for issues";
    if (issues.length === 0) return 'there was no issue in the block: it must hold a JSON array of {"title", "body", "labels"} objects';
    if (issues.length > REQUESTED_ISSUES_LIMIT) return `one block may hold at most ${REQUESTED_ISSUES_LIMIT} issues. Ask for the rest once these are filed`;
    if (issues.some(({ title, body }) => title.trim() === "" || body.trim() === "")) return "every issue needs a title and a text";
    if (issues.some(({ title }) => title.length > FACTORY_ISSUE_TITLE_LIMIT)) return `a title may be at most ${FACTORY_ISSUE_TITLE_LIMIT} characters`;
    if (issues.some(({ labels }) => labels.length > LABELS_LIMIT || labels.some((label) => label.length > LABEL_LENGTH_LIMIT))) return `an issue may have at most ${LABELS_LIMIT} labels of ${LABEL_LENGTH_LIMIT} characters`;
    if (issues.some(({ body }) => body.length > FACTORY_ISSUE_TEXT_LIMIT)) return `a text may be at most ${FACTORY_ISSUE_TEXT_LIMIT.toLocaleString("en-US")} characters`;
    if (issues.reduce((sum, { title, body }) => sum + title.length + body.length, 0) > REQUESTED_ISSUES_TEXT_LIMIT) {
      return `the owner must be able to read them whole, so one block may hold at most ${REQUESTED_ISSUES_TEXT_LIMIT.toLocaleString("en-US")} characters. Shorten them, or ask in two rounds`;
    }
    if (issues.some(({ title, body, labels }) => hasCredentialShape([title, body, ...labels].join("\n")))) return "one has something shaped like a credential in it";
    return undefined;
  }

  /** Keeps on the Ticket what became of the issues, for its later passes. */
  function remember({ orderId, ticketId }: IssueRequestItem, filed: readonly FiledIssue[], declined: readonly string[]): void {
    const order = deps.order(orderId)!;
    deps.save({
      ...order,
      tickets: order.tickets.map((ticket) =>
        ticket.id === ticketId ? { ...ticket, issues: { filed: [...(ticket.issues?.filed ?? []), ...filed], declined: [...(ticket.issues?.declined ?? []), ...declined] } } : ticket,
      ),
    });
  }

  async function resume(orderId: string, runId: string, reply: string): Promise<void> {
    const order = deps.order(orderId)!;
    deps.save({ ...order, runs: order.runs.map((run) => (run.id === runId ? { ...run, status: "Running" } : run)) });
    try {
      await ports.agentRunner.resumeRun(runId, reply);
    } catch (error) {
      await deps.failRun(runId, `Could not resume the Run: ${errorText(error)}`);
    }
  }

  return {
    async requested(order, run, event) {
      const refused = refusal(run, event.issues);
      const scenarios = refused === undefined ? await checkedScenarios(ports.brainStore, order) : [];
      if (refused !== undefined || scenarios === undefined) {
        const why = refused ?? "the factory couldn't check them just now";
        await resume(order.id, run.id, `The factory didn't put your issues to the owner: ${why}. Nothing was filed. Correct them and ask again, or go on without them and never write a number for an issue that wasn't filed.`);
        return;
      }
      const safe = (text: string) => withoutMentions(withholdScenarioText(text.trim(), scenarios));
      const issues = event.issues.map(({ title, body, labels }): RequestedIssue => {
        const kept = [...new Set(labels.map((label) => safe(label)).filter((label) => label !== "" && !startsWork(label)))];
        return { title: safe(title), body: safe(body), labels: kept.length > 0 ? kept : [FACTORY_ISSUE_LABEL] };
      });
      const ticket = order.tickets.find((candidate) => candidate.id === run.ticketId);
      const targetRepo = ticketRepo(order, run.ticketId);
      const waiting = deps.save({ ...order, runs: order.runs.map((candidate) => (candidate.id === run.id ? { ...candidate, status: "WaitingOnOwner" } : candidate)) });
      await deps.openInboxItem({
        kind: "IssueRequest",
        orderId: waiting.id,
        title: `File ${plural(issues.length, "issue")} in ${targetRepo} for Ticket ${ticketName(order, run.ticketId!)}${ticket ? `: ${ticket.title}` : ""}`,
        runId: run.id,
        ticketId: run.ticketId!,
        targetRepo,
        issues,
      });
    },

    async resolve(item, { approve, from, comment }) {
      const { orderId, runId, targetRepo, issues } = item;
      if (!approve) {
        await deps.closeInboxItem(item, { outcome: "Rejected", from, ...(comment !== "" && { comment }) });
        remember(item, item.filed ?? [], issues.slice(item.filed?.length ?? 0).map((issue) => issue.title));
        const some = item.filed === undefined ? "" : ` These were filed before that: ${item.filed.map((issue) => `#${issue.id} ${issue.title} (${issue.url})`).join("; ")}.`;
        await resume(
          orderId,
          runId,
          `The owner didn't approve filing ${issues.length === 1 ? "the issue" : "the issues"}${comment === "" ? "." : `: ${comment}`}${some} Go on without ${issues.length === 1 ? "it" : "them"}, and never write a number for an issue that wasn't filed.`,
        );
        return {};
      }
      let current = item;
      const tracker = deps.trackerOf(targetRepo);
      for (const issue of issues.slice(current.filed?.length ?? 0)) {
        try {
          // Looked for first: GitHub may have taken it although an earlier try failed.
          const ticket = (await alreadyOpened(tracker, issue)) ?? (await tracker.createTicket(issue));
          current = { ...current, filed: [...(current.filed ?? []), { id: ticket.id, title: issue.title, url: ticket.url }] };
        } catch (error) {
          const done = current.filed === undefined ? "Couldn't" : `Filed ${current.filed.length} of ${issues.length}, then couldn't`;
          return { error: `${done} file "${issue.title}" in ${targetRepo}: ${errorText(error)}. Approve again to file the rest.` };
        }
        // Kept before the next one, so approving again never files one twice.
        await deps.updateInboxItem(current);
      }
      const filed = current.filed ?? [];
      await deps.closeInboxItem(current, { outcome: "Approved", from });
      remember(current, filed, []);
      await deps.post(deps.order(orderId)!, { author: "Factory", text: `Filed ${plural(filed.length, "issue")} in ${targetRepo}: ${filed.map((issue) => `#${issue.id}`).join(", ")}.`, from });
      await resume(orderId, runId, ["The owner approved them and the factory filed them, in your order:", "", ...filed.map((issue) => `- #${issue.id} ${issue.title} (${issue.url})`), "", "Use these numbers where the Ticket needs them, and go on."].join("\n"));
      return {};
    },
  };
}
