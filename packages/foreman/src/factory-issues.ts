import type { BrainChanges } from "./brain-changes.ts";
import type { ForemanContext } from "./context.ts";
import { readOrderSuite } from "./holdout-suite.ts";
import { readHoldoutPage, withholdScenarioText, type HoldoutScenario } from "./holdout.ts";
import type { BrainChangeItem, InboxItem } from "./inbox.ts";
import { lessonPagePath, readLessonPage } from "./lessons.ts";
import type { OrderView, RunView, Surface } from "./orders.ts";
import { RETRO_ROLE } from "./phase-roles.ts";
import type { BrainProposal, BrainStore, Ticket, Tracker } from "./ports/index.ts";
import { hasCredentialShape } from "./secret-shapes.ts";
import { errorText, listed } from "./text.ts";

/**
 * Issues for the factory's own repo (ADR-0028): when the fix is in the
 * factory's own code or prompts, no lesson can make it, so the Retro proposes
 * an issue. It waits in the Inbox, and the owner's approval opens it. That
 * repo may be public and the Order's private, so what the owner is shown is
 * already safe to post, and is posted as it is.
 */

/** The most issues one Order's Retro may propose. */
export const FACTORY_ISSUES_PER_ORDER = 3;
/** The longest title and text, so both fit whole in one Slack message. */
export const FACTORY_ISSUE_TITLE_LIMIT = 150;
export const FACTORY_ISSUE_TEXT_LIMIT = 2_500;
/** The label of an issue nobody has looked at yet: it starts no work. */
export const FACTORY_ISSUE_LABEL = "needs-triage";

export type FactoryIssueProposal = Extract<BrainProposal, { kind: "factory-issue" }>;

/** Asks the Retro for issues for the factory's own repo, or nothing when the factory has none. */
export function factoryIssueRequest(factoryRepo: string | undefined, targetRepos: readonly string[]): string[] {
  if (factoryRepo === undefined) return [];
  return [
    "## Issues for the factory's own repo",
    "",
    `When the fix is a change to the factory's own code or prompts, not something an agent could do differently, a lesson can't make it. Propose an issue for the factory's own repo (${factoryRepo}) instead of a lesson, in a block of its own:`,
    '<brain-proposal>{"kind": "factory-issue", "title": "…", "text": "markdown", "lesson": "<lesson id>"}</brain-proposal>',
    'Add "lesson" only when a lesson listed in this prompt is about the same problem, and leave out a problem whose lesson already has an issue.',
    `The issue may be public, and this Order's repo private. Describe the factory's behaviour only: no code, names or details from ${listed(targetRepos)}, and nothing secret.`,
    `Propose at most ${FACTORY_ISSUES_PER_ORDER}, each with a title of at most ${FACTORY_ISSUE_TITLE_LIMIT} characters and a text of at most ${FACTORY_ISSUE_TEXT_LIMIT}. The owner reads each one before it is posted.`,
    "",
  ];
}

/**
 * The text with a zero-width space after every `@`, so GitHub notifies
 * nobody. An `@` written as an HTML entity becomes one too: GitHub reads it so.
 */
export function withoutMentions(text: string): string {
  return text.replace(/@|&#0*64;|&#x0*40;|&commat;/gi, "@​");
}

export interface FactoryIssuesDeps extends Pick<ForemanContext, "order" | "post"> {
  /** The factory's own GitHub repo, if it runs from a checkout of one. */
  readonly factoryRepo: string | undefined;
  readonly trackerOf: (repo: string) => Tracker;
  readonly brain: BrainStore;
  readonly markIssue: BrainChanges["markIssue"];
  /** The open Inbox items and the recently resolved ones, which count towards what one Order's Retro may propose. */
  readonly inboxItems: () => readonly InboxItem[];
  /** Saves an open item as it is now, so a restart knows it. */
  readonly updateInboxItem: (item: InboxItem) => Promise<void>;
}

export interface FactoryIssues {
  /** The proposal as the owner is to see it and as it would be posted, or why it can't be. */
  prepare(order: OrderView, run: RunView, proposal: FactoryIssueProposal): Promise<{ ok: true; proposal: FactoryIssueProposal } | { ok: false; error: string }>;
  /**
   * The owner approved it: opens the issue once, however often this is tried,
   * and marks the lesson it names. Gives the item as it is now, or why it couldn't.
   */
  open(item: BrainChangeItem, proposal: FactoryIssueProposal, from: Surface): Promise<{ ok: true; item: BrainChangeItem } | { ok: false; error: string }>;
}

/** Every Holdout Scenario the Order was checked against, or undefined if any page of them can't be read. */
export async function checkedScenarios(brain: Pick<BrainStore, "read">, order: OrderView): Promise<readonly HoldoutScenario[] | undefined> {
  let unread = false;
  const read = async (path: string) => {
    try {
      return await brain.read(path);
    } catch (error) {
      unread = true;
      throw error;
    }
  };
  try {
    const own = order.holdout ? readHoldoutPage((await read(order.holdout.path)) ?? "") : [];
    const { scenarios } = await readOrderSuite(read, order.targetRepos);
    return unread ? undefined : [...own, ...scenarios];
  } catch (error) {
    console.error(`Foreman could not read the Holdout Scenarios of Order ${order.id}`, error);
    return undefined;
  }
}

/** The issue as posted by an earlier try that failed after GitHub had it: the one with this title and text. */
export async function alreadyOpened(tracker: Tracker, { title, body }: { readonly title: string; readonly body: string }): Promise<Ticket | undefined> {
  // GitHub may keep line ends or invisible characters its own way.
  const plain = (words: string) => words.replaceAll("\r\n", "\n").replaceAll("\u200B", "").trim();
  return (await tracker.listTickets()).find((issue) => plain(issue.title) === plain(title) && plain(issue.body) === plain(body));
}

export function createFactoryIssues(deps: FactoryIssuesDeps): FactoryIssues {
  const { brain } = deps;

  /** Why the Run can't propose an issue at all, or one more, if it can't. */
  function refusal(order: OrderView, run: RunView, proposal: FactoryIssueProposal): string | undefined {
    if (run.role !== RETRO_ROLE) return "only the Retro may propose an issue for the factory's own repo";
    if (deps.factoryRepo === undefined) return "the factory doesn't run from a checkout of a GitHub repo, so it has no repo of its own to open an issue in";
    if (proposal.title.length > FACTORY_ISSUE_TITLE_LIMIT || proposal.text.length > FACTORY_ISSUE_TEXT_LIMIT) {
      return `its issue is longer than the owner can be shown whole (a title of ${FACTORY_ISSUE_TITLE_LIMIT} characters, a text of ${FACTORY_ISSUE_TEXT_LIMIT})`;
    }
    if (hasCredentialShape(`${proposal.title}\n${proposal.text}`)) return "its issue has something shaped like a credential in it";
    const issues = deps.inboxItems().flatMap((item) => (item.kind === "BrainChange" && item.proposal.kind === "factory-issue" ? [{ item, lesson: item.proposal.lesson }] : []));
    if (issues.filter(({ item }) => item.orderId === order.id).length >= FACTORY_ISSUES_PER_ORDER) {
      return `a Retro proposes at most ${FACTORY_ISSUES_PER_ORDER} issues in one Order`;
    }
    if (proposal.lesson !== undefined && issues.some(({ item, lesson }) => !item.resolution && lesson === proposal.lesson)) {
      return `an issue for the lesson ${proposal.lesson} already waits in the Inbox`;
    }
    return undefined;
  }

  return {
    async prepare(order, run, proposal) {
      const refused = refusal(order, run, proposal);
      if (refused !== undefined) return { ok: false, error: refused };
      const { lesson, ...issue } = proposal;
      const page = lesson === undefined ? undefined : await brain.read(lessonPagePath(lesson));
      const known = page === undefined ? undefined : readLessonPage(lessonPagePath(lesson!), page);
      if (known?.issue !== undefined) return { ok: false, error: `the lesson ${lesson} already has an issue: ${known.issue}` };
      const scenarios = await checkedScenarios(brain, order);
      if (scenarios === undefined) return { ok: false, error: "the Holdout Scenarios to keep out of its issue couldn't be read" };
      if (lesson !== undefined && known === undefined) {
        await deps.post(order, {
          author: "Factory",
          text: `The issue the ${run.role.toUpperCase()} Run proposes names the lesson ${lesson}, which the Brain doesn't have, so approving it marks no lesson.`,
        });
      }
      const safe = (text: string) => withoutMentions(withholdScenarioText(text, scenarios));
      return { ok: true, proposal: { ...issue, title: safe(issue.title), text: safe(issue.text), ...(known !== undefined && { lesson: lesson! }), repo: deps.factoryRepo! } };
    },

    async open(item, proposal, from) {
      const repo = proposal.repo!;
      let opened = item;
      if (opened.openedIssue === undefined) {
        let url: string;
        try {
          const tracker = deps.trackerOf(repo);
          url = (await alreadyOpened(tracker, { title: proposal.title, body: proposal.text }))?.url ?? (await tracker.createTicket({ title: proposal.title, body: proposal.text, labels: [FACTORY_ISSUE_LABEL] })).url;
        } catch (error) {
          return { ok: false, error: `Couldn't open the issue in ${repo}: ${errorText(error)}` };
        }
        // Kept before anything else can fail, so approving again never opens a second one.
        opened = { ...item, openedIssue: url };
        await deps.updateInboxItem(opened);
        await deps.post(deps.order(item.orderId), { author: "Factory", text: `Opened an issue in ${repo}: “${proposal.title}” (${url}).`, from });
      }
      if (proposal.lesson !== undefined) {
        try {
          await deps.markIssue(proposal.lesson, opened.openedIssue!);
        } catch (error) {
          return { ok: false, error: `Opened the issue (${opened.openedIssue}), but couldn't mark the lesson ${proposal.lesson} with it: ${errorText(error)}. Approve again to mark it.` };
        }
      }
      return { ok: true, item: opened };
    },
  };
}
