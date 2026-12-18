import {
  ASSISTANT_QUEUED,
  audioOnlyReply,
  CHAT_ATTACHMENTS_MAX_COUNT,
  chatAttachmentsProblem,
  factCommandReply,
  listCommandReply,
  listDeleted,
  listKept,
  parseChatNote,
  parseListCommand,
  parseFactCommand,
  type ChatAttachment,
  isAnswerItem,
  type AssistantTaskView,
  proposedRepoOf,
  isSettledApproval,
  rejectionComment,
  scheduleWords,
  watchChatCommand,
  isTodoList,
  todoWords,
  parseSaveAsSkill,
  type TodoChange,
  SKILL_CHANGE_VERBS,
  type ScheduleChange,
  type ConversationMessage,
  type ForemanEvent,
  type InboxDecision,
  type InboxItem,
  type MergeGateReturn,
  type OrderView,
  type RunningAgentMode,
  type StateStore,
  type SurfaceForeman,
} from "@software-factory/foreman";
import { parseRememberValue, REMEMBER_NO_ACTION, REMEMBER_YES_ACTION, renderRememberProposal } from "./remember-proposals.ts";
import {
  NO_ANSWER_TO_SAVE,
  parseSkillOfferValue,
  renderSaveAsSkillRefusal,
  renderSkillOffer,
  SKILL_OFFER_NO_ACTION,
  SKILL_OFFER_YES_ACTION,
} from "./skill-offers.ts";
import {
  ABANDON_OUTSIDE_THREAD,
  ANSWERED_BY_DM,
  CAP_OUTSIDE_THREAD,
  renderCapRefusal,
  renderCapSet,
  renderSettings,
  renderSkillChangeRefusal,
  renderSkills,
  renderSkillsRefusal,
  ASSISTANT_WORKING,
  renderAssistantMemory,
  renderAssistantMemoryRefusal,
  renderAssistantNotice,
  renderAssistantRefusal,
  renderAssistantTaskEndedMessage,
  renderAssistantApprovalSettled,
  renderAssistantActivity,
  renderAssistantActivityRefusal,
  renderScheduledTaskStarted,
  renderScheduleChanged,
  renderScheduleChangeRefusal,
  renderScheduleRefusal,
  renderSchedules,
  renderWatchChanged,
  renderWatchChangeRefusal,
  renderWatchRefusal,
  renderWatches,
  REWRITE_ACTION,
  RESOLVE_CONFLICT_ACTION,
  rewriteModal,
  ANSWER_ACTION,
  answerModal,
  type AnswerContext,
  APPROVE_ACTION,
  REJECT_ACTION,
  rejectModal,
  renderDecisionRefusal,
  renderResolveConflictRefusal,
  renderInboxItem,
  renderResolvedInboxItem,
  type RejectContext,
  renderAbandonRefusal,
  renderAnswerRefusal,
  renderMessage,
  renderNoOwner,
  renderOrderStarted,
  OWNER_ONLY_REPLIES,
  OWNERSHIP_CLAIMED,
  OWNERSHIP_CLAIM_REFUSED,
  renderRefusal,
  renderStatus,
  unescapeMrkdwn,
  escapeMrkdwn,
  proposedRepoDecision,
  renderSavedNote,
  SLACK_FILES_SCOPE_MISSING,
} from "./render.ts";
import { taskStatusMessages } from "./assistant-progress.ts";
import { type SlackApi, type SlackBlock, withRichText } from "./slack-api.ts";
import { LIST_DELETE_NO_ACTION, LIST_DELETE_YES_ACTION, LIST_TICK_ACTION, parseListTickValue, renderList, renderListReply } from "./render-lists.ts";
import { renderTodoAdded, renderTodoChanged, renderTodoChangeRefusal, renderTodoRefusal, renderTodos, TODO_ACTIONS } from "./render-todos.ts";

export interface SlackSurfaceOptions {
  readonly foreman: SurfaceForeman;
  readonly slack: SlackApi;
  /**
   * Where Orders started on another Surface get their Slack thread, and where
   * factory Inbox items with no thread go. The Assistant's output with no
   * thread goes to the owner's DM instead, and here only while no owner is set.
   */
  readonly factoryChannel: string;
  /**
   * Where the Surface keeps which Slack message shows each open Inbox item,
   * so after a restart a resolved item still updates its message in place.
   * Without it the map lives in memory only.
   */
  readonly messageStore?: StateStore;
  /** The factory UI's address, e.g. `http://localhost:3000`, for links such as the Settings page. */
  readonly uiUrl?: string;
  /**
   * The owner's Slack user id (`SLACK_OWNER_USER_ID`, or the Slack card's),
   * read at every message so a change takes effect at once. Only the owner
   * asks the Assistant or changes the factory; with none set, Slack refuses
   * both (README "Slack").
   */
  readonly owner: () => string | undefined;
  /**
   * Judges a `claim <code>` someone sent the bot: the server makes them the
   * owner when it was a DM with the code the Slack card shows. Without it,
   * every claim is refused.
   */
  readonly claimOwnership?: (claim: OwnershipClaim) => Promise<"claimed" | "refused">;
  /** How the factory runs its agents since it started (the server's word), for the `settings` reply. */
  readonly runningAgents?: () => RunningAgentMode;
  /** The Mac's clock, for the title of a `note` with no text; tests pass their own. */
  readonly now?: () => Date;
}

/** A file shared on a message, as the event lists it; the bot reads it with files:read. */
export interface SharedFile {
  readonly id: string;
  readonly name?: string | undefined;
  readonly mimetype?: string | undefined;
  readonly size?: number | undefined;
}

/** Someone sent the bot `claim <code>`; `direct` when it was a DM, not a channel. */
export interface OwnershipClaim {
  readonly userId: string;
  readonly code: string;
  readonly direct: boolean;
}

/** An `app_mention` event, as much of it as the Surface reads. */
export interface MentionEvent {
  /** Who mentioned the bot; Slack always says, but nothing is let through without it. */
  readonly user?: string | undefined;
  readonly text: string;
  readonly channel: string;
  readonly ts: string;
  readonly thread_ts?: string | undefined;
  readonly files?: readonly SharedFile[] | undefined;
}

/** A `message` event, as much of it as the Surface reads. */
export interface MessageEvent {
  readonly subtype?: string | undefined;
  readonly bot_id?: string | undefined;
  readonly user?: string | undefined;
  readonly text?: string | undefined;
  readonly channel: string;
  readonly channel_type?: string | undefined;
  readonly ts: string;
  readonly thread_ts?: string | undefined;
  /** On a `file_share` message: the files it carries. */
  readonly files?: readonly SharedFile[] | undefined;
}

/** A click on a button the Slack Surface posted. */
export interface ButtonClick {
  readonly actionId: string;
  readonly value: string;
  /** Lets the Surface open a modal in answer, within 3 s. */
  readonly triggerId: string;
  /** Where the clicked message is. */
  readonly channel?: string | undefined;
  readonly threadTs?: string | undefined;
  /** The clicked message's own `ts`, to update it in place. */
  readonly messageTs?: string | undefined;
  /** Who clicked. */
  readonly userId?: string | undefined;
}

/** The owner submitted the reject modal. */
export interface RejectSubmission {
  /** Who submitted it. */
  readonly userId?: string | undefined;
  /** The modal's `private_metadata`, as the Surface set it. */
  readonly privateMetadata: string;
  readonly comment: string;
  /** On a rejected merge Gate: where the owner chose to send the Order, "Building" or "Grilling". */
  readonly backTo?: string;
}

/** The owner submitted the answer modal for a Question. */
export interface AnswerSubmission {
  /** Who submitted it. */
  readonly userId?: string | undefined;
  /** The modal's `private_metadata`, as the Surface set it. */
  readonly privateMetadata: string;
  readonly answer: string;
}

/** The owner submitted the rewrite modal for an Order suggestion. */
export interface RewriteSubmission {
  /** Who submitted it. */
  readonly userId?: string | undefined;
  /** The modal's `private_metadata`, as the Surface set it. */
  readonly privateMetadata: string;
  readonly request: string;
  readonly targetRepo: string;
}

/**
 * The Slack Surface: translates Slack events into Foreman commands and
 * Foreman events into Slack messages. It holds no rules of its own
 * (ADR-0005), but one: it takes requests from the owner only. Anyone else
 * asking the Assistant or changing the factory gets a neutral reply, nothing
 * runs, and the Foreman tells the owner (an UnknownSender Inbox item). Read-only
 * `status` and `settings` answer anyone in the factory channel.
 */
export interface SlackSurface {
  onAppMention(event: MentionEvent): Promise<void>;
  /** `botUserId` is the factory bot's own user id, so mentions (handled by `onAppMention`) aren't answered twice. */
  onMessage(event: MessageEvent, botUserId: string | undefined): Promise<void>;
  /** Approve resolves an Inbox item; Reject first asks for a comment in a modal, and Answer for the answer. */
  onButtonClick(click: ButtonClick): Promise<void>;
  onRejectSubmitted(submission: RejectSubmission): Promise<void>;
  onAnswerSubmitted(submission: AnswerSubmission): Promise<void>;
  /** Starts the Order an Order suggestion's rewrite modal holds. */
  onRewriteSubmitted(submission: RewriteSubmission): Promise<void>;
  /** Stops listening to the Foreman. */
  stop(): void;
}

const MENTION = /<@[A-Z0-9]+>/g;
/** How many answers posted on their own the Surface remembers, for replies under them. */
const ANSWERS_KEPT = 500;
const TARGET_REPO = /(?:^|\s)repo:(\S+)/i;
/** Every `repo:` in a mention: repeating it names several Target Repos (a multi-repo Order). */
const TARGET_REPOS = /(?:^|\s)repo:(\S+)/gi;
const STATUS = /^\s*status\??\s*$/i;
const ABANDON = /^\s*abandon\s*$/i;
/** `cap $40` in an Order's thread sets its cap. */
const CAP = /^\s*cap\s+\$?\s*(-?\d+(?:\.\d+)?)\s*$/i;
const SETTINGS = /^\s*settings\??\s*$/i;
/** A mention that starts with `ask` is an Assistant Task. */
const ASK = /^\s*ask\b\s*/i;
/** `assistant activity` lists what the Assistant read lately. */
const ACTIVITY = /^\s*assistant\s+activity\??\s*$/i;
/** `schedules` or `schedule list` lists them. */
const SCHEDULE_LIST = /^\s*(?:schedules|schedule\s+list|list\s+schedules)\s*\??\s*$/i;
/** `assistant memory` lists the newest things the Assistant remembers. */
const ASSISTANT_MEMORY = /^\s*(?:ask\s+)?assistant\s+memory\s*\??\s*$/i;
/** How many memories `assistant memory` lists. */
const SLACK_MEMORY_ENTRIES = 10;
/** `schedule pause 3` (or resume, delete) changes one, by its number. */
const SCHEDULE_CHANGE = /^\s*schedule\s+(pause|resume|delete)\s+#?(\d+)\s*$/i;
/** `skills` lists the Skill Library. */
const SKILLS = /^\s*skills\??\s*$/i;
/** `skills disable trip-planner` and the like: Slack can't change the library, and says where to. */
const SKILL_CHANGE = new RegExp(String.raw`^\s*skills?\s+(?:${SKILL_CHANGE_VERBS})\b`, "i");
/** The most one message's files may hold, each and together (ADR-0022). Twin: CHAT_ATTACHMENTS_MAX_BYTES in the assistant package's protocol.ts. */
const SLACK_FILES_MAX_BYTES = 25 * 1024 * 1024;
/** `claim 482913`: the one-time code the Slack card shows, to claim the factory. */
const CLAIM = /^\s*claim\s+#?(\d{4,12})\s*$/i;

/** Slack's links (`<mailto:a@b.com|a@b.com>`, `<https://…|label>`, `<https://…>`) as the owner typed them. */
function slackLinksAsTyped(text: string): string {
  return text.replace(/<(?:mailto:)?([^<>|]+)\|([^<>]+)>/g, "$2").replace(/<((?:https?|mailto):[^<>|]+)>/g, (_, link: string) => link.replace(/^mailto:/, ""));
}

/** What someone tried: asking the Assistant, changing the factory, or a read-only question. */
type Attempt = keyof typeof OWNER_ONLY_REPLIES;

/** Where a refusal goes: a channel, threaded when there's a thread. */
interface ReplyPlace {
  readonly channel?: string | undefined;
  readonly threadTs?: string | undefined;
}

export function createSlackSurface({ foreman, slack: slackApi, factoryChannel, messageStore, uiUrl, owner, claimOwnership, runningAgents, now = () => new Date() }: SlackSurfaceOptions): SlackSurface {
  // Every message reads as rich text, as the owner's own messages do.
  const slack = withRichText(slackApi);
  /** Where each Inbox item's message was posted, so it can be resolved in place. */
  const inboxMessages = new Map<string, { readonly channel: string; readonly ts: string }>();
  /** The Task each answer posted on its own (not in a thread) answers, by `channel:ts`, newest last: a reply under one continues its conversation. */
  const answers = new Map<string, string>();
  /** Which message shows each fact the Assistant proposed, by `taskId:proposalId`, so a decision anywhere takes its buttons away. */
  const rememberMessages = new Map<string, { readonly channel: string; readonly ts: string }>();
  /** Which message shows each Task's Skill offer, and which kind, so a decision anywhere takes its buttons away (spec #264). */
  const skillOfferMessages = new Map<string, { readonly channel: string; readonly ts: string; readonly kind: string }>();
  // Each Task's "working on it" message, edited as it works (assistant-progress.ts).
  const taskStatuses = taskStatusMessages(slack, (message, error) => console.error(message, error));
  const loaded = loadInboxMessages();

  async function loadInboxMessages(): Promise<void> {
    if (!messageStore) return;
    try {
      const saved = (await messageStore.load()) as { inboxMessages?: Record<string, { channel: string; ts: string }>; answers?: Record<string, unknown> } | undefined;
      for (const [itemId, posted] of Object.entries(saved?.inboxMessages ?? {})) {
        if (typeof posted?.channel === "string" && typeof posted.ts === "string") inboxMessages.set(itemId, posted);
      }
      for (const [place, taskId] of Object.entries(saved?.answers ?? {})) {
        if (typeof taskId === "string") answers.set(place, taskId);
      }
    } catch (error) {
      console.error("Slack Surface could not read where its Inbox messages are; resolved items will be posted anew", error);
    }
  }

  async function saveInboxMessages(): Promise<void> {
    if (!messageStore) return;
    try {
      await messageStore.save({ inboxMessages: Object.fromEntries(inboxMessages), answers: Object.fromEntries(answers) });
    } catch (error) {
      console.error("Slack Surface could not save where its Inbox messages are", error);
    }
  }

  /** Keeps which Task an answer posted on its own is for: the latest few hundred. */
  async function rememberAnswer(posted: { readonly channel: string; readonly ts: string }, taskId: string): Promise<void> {
    answers.set(`${posted.channel}:${posted.ts}`, taskId);
    for (const place of [...answers.keys()].slice(0, Math.max(0, answers.size - ANSWERS_KEPT))) answers.delete(place);
    await saveInboxMessages();
  }

  /** The conversation a message in `thread` continues when the thread is under an answer posted on its own; otherwise the thread itself says. */
  function conversationIn(thread: { readonly channel: string; readonly threadTs: string }): { readonly conversation: { readonly task: string } } | Record<string, never> {
    const taskId = answers.get(`${thread.channel}:${thread.threadTs}`);
    return taskId === undefined ? {} : { conversation: { task: taskId } };
  }

  async function render(event: ForemanEvent): Promise<void> {
    switch (event.type) {
      case "OrderCreated": {
        const { order } = event;
        if (order.slackThread) {
          await slack.postMessage({ channel: order.slackThread.channel, threadTs: order.slackThread.threadTs, text: renderOrderStarted(order) });
          return;
        }
        // Started on another Surface: this message becomes the Order's thread.
        const root = await slack.postMessage({ channel: factoryChannel, text: renderOrderStarted(order) });
        const linked = await foreman.execute({
          type: "LinkSlackThread",
          orderId: order.id,
          slackThread: { channel: factoryChannel, threadTs: root.ts },
        });
        if (!linked.ok) console.error("Slack Surface could not link a thread", linked.error);
        return;
      }
      case "SlackThreadLinked": {
        // Whatever was said, and whatever waits on the owner, before the thread existed goes in first.
        const { order } = event;
        for (const message of order.conversation) await postToThread(order, message);
        for (const item of foreman.inbox().filter((candidate) => candidate.orderId === order.id)) {
          await postInboxItem(item, order);
        }
        return;
      }
      case "InboxItemOpened":
        await postInboxItem(event.item, event.order);
        return;
      case "InboxItemUpdated": {
        // The item's message changes in place, buttons and all, e.g. when a merge Gate's local tests end.
        const posted = inboxMessages.get(event.item.id);
        if (posted) await slack.updateMessage({ ...posted, ...renderInboxItem(event.item, foreman.orders()) });
        return;
      }
      case "InboxItemResolved": {
        const { item } = event;
        const posted = inboxMessages.get(item.id);
        if (!posted || !item.resolution) return;
        inboxMessages.delete(item.id);
        await saveInboxMessages();
        await slack.updateMessage({ ...posted, ...renderResolvedInboxItem({ ...item, resolution: item.resolution }) });
        return;
      }
      case "MessagePosted":
        await postToThread(event.order, event.message);
        return;
      case "AssistantTaskQueued": {
        // The owner wrote while the conversation's Task was at work: their message waits for its answer.
        const where = taskPlace(event.task);
        if (where) await slack.postMessage({ ...where, text: ASSISTANT_QUEUED });
        return;
      }
      case "AssistantTaskStarted":
      case "AssistantTaskFinished":
      case "AssistantTaskFailed": {
        // Only Tasks asked in Slack are answered there; the UI's Assistant chat shows them all.
        const { task } = event;
        const where = taskPlace(task);
        if (!where) return;
        if (event.type === "AssistantTaskStarted") {
          // A run posted top-level says nothing until its answer, so each run is one new message.
          if (where.threadTs === undefined) return;
          const started =
            task.scheduleId === undefined
              ? ASSISTANT_WORKING
              : renderScheduledTaskStarted(task, foreman.schedules().find((schedule) => schedule.id === task.scheduleId));
          const posted = await slack.postMessage({ ...where, text: started });
          // Only the plain "working on it" message shows progress: a scheduled run's names its schedule.
          if (task.scheduleId === undefined) taskStatuses.posted(task, posted);
          return;
        }
        const posted = await slack.postMessage({ ...where, ...renderAssistantTaskEndedMessage(task) });
        // An answer posted on its own starts a thread: a reply there continues its conversation.
        if (where.threadTs === undefined) await rememberAnswer(posted, task.id);
        await taskStatuses.ended(task);
        // Each fact it proposed, as its own message under the answer, with Remember and No.
        for (const proposal of task.rememberProposals ?? []) {
          if (proposal.status !== "Waiting") continue;
          const posted = await slack.postMessage({ ...where, ...renderRememberProposal(task, proposal) });
          rememberMessages.set(`${task.id}:${proposal.id}`, posted);
        }
        // A schedule's suggestion to save its request as a Skill, with Draft it and No.
        if (task.skillOffer?.status === "Waiting") {
          const posted = await slack.postMessage({ ...where, ...renderSkillOffer(task, task.skillOffer) });
          skillOfferMessages.set(task.id, { ...posted, kind: task.skillOffer.kind });
        }
        return;
      }
      case "AssistantSkillOfferChanged": {
        // A decided offer loses its buttons; a new one (Switch the schedule to the Skill?) is posted under the answer.
        const { task } = event;
        const offer = task.skillOffer;
        if (offer === undefined) return;
        const posted = skillOfferMessages.get(task.id);
        if (posted !== undefined && posted.kind === offer.kind) {
          if (offer.status === "Waiting") return;
          skillOfferMessages.delete(task.id);
          await slack.updateMessage({ channel: posted.channel, ts: posted.ts, ...renderSkillOffer(task, offer) });
          return;
        }
        const where = taskPlace(task);
        if (where === undefined || offer.status !== "Waiting") return;
        const sent = await slack.postMessage({ ...where, ...renderSkillOffer(task, offer) });
        skillOfferMessages.set(task.id, { ...sent, kind: offer.kind });
        return;
      }
      case "AssistantRememberDecided": {
        const key = `${event.task.id}:${event.proposalId}`;
        const posted = rememberMessages.get(key);
        const proposal = event.task.rememberProposals?.find((candidate) => candidate.id === event.proposalId);
        if (posted === undefined || proposal === undefined) return;
        rememberMessages.delete(key);
        await slack.updateMessage({ ...posted, ...renderRememberProposal(event.task, proposal) });
        return;
      }
      case "AssistantTaskProgressed":
        await taskStatuses.progressed(event.task, event.at);
        return;
      case "AssistantNoticePosted":
        await slack.postMessage({ channel: assistantChannel(), text: renderAssistantNotice(event.notice) });
        return;
      case "AssistantApprovalChanged": {
        // The decision shows on the item's own message; what came of an approved action goes where the Task posts.
        const { task, itemId } = event;
        const approval = task.approvals?.find((candidate) => candidate.itemId === itemId);
        const where = taskPlace(task);
        if (!where || approval === undefined || !isSettledApproval(approval.status)) return;
        await slack.postMessage({ ...where, text: renderAssistantApprovalSettled({ ...approval, status: approval.status }) });
        return;
      }
      case "OrderPhaseChanged":
      case "RunStarted":
      case "RunFinished":
      case "RunFailed":
      case "RunProgressed":
      case "TicketStateChanged":
      case "CostUpdated":
      case "OrderCapChanged":
      case "OrderHeld":
      case "OrderReleased":
      // An added Target Repo is told in the thread by the Factory's message.
      case "TargetRepoAdded":
      case "SettingsChanged":
      // A schedule's approval reaches Slack as an Inbox item and its runs as Tasks; skips are only logged.
      case "ScheduleCreated":
      case "ScheduleChanged":
      case "ScheduleRan":
      case "ScheduleSkipped":
      // A run's tracked values reach Slack as the Tracked lines under its answer.
      case "ScheduleTracked":
      // A watch's approval reaches Slack as an Inbox item, its firings as Assistant notices or Tasks.
      case "WatchCreated":
      case "WatchChanged":
      // Forgetting and pausing are answered where the owner asked.
      case "AssistantMemoryChanged":
        // Cap pauses reach Slack as Inbox items; the rest is for the UI's live views.
        return;
    }
  }

  /**
   * Where the Assistant's own output goes when it has no thread: the owner's
   * DM with the bot (their user id as the channel), so the factory channel
   * carries only factory work. With no owner set, the factory channel.
   */
  function assistantChannel(): string {
    return owner()?.trim() || factoryChannel;
  }

  /** An item the Assistant raised: an action, an Order suggestion, or a schedule or watch to approve. */
  function isAssistantItem(item: InboxItem): boolean {
    return item.kind === "AssistantAction" || item.kind === "OrderSuggestion" || item.kind === "AssistantSkill" || item.kind === "Schedule" || item.kind === "Watch";
  }

  /**
   * Where an Assistant Task asked in Slack posts: its thread, except that a
   * scheduled Task set up in a DM posts top-level there, so each run arrives
   * as a new message rather than under an old one's replies. A channel's
   * runs keep their thread; its top level would be noisy.
   */
  function taskPlace(task: AssistantTaskView): { readonly channel: string; readonly threadTs?: string } | undefined {
    // A run of a schedule made on the Assistant page with Send to Slack DM: a new message in the owner's DM.
    if (!task.slackThread) return task.sendTo === "slack" ? { channel: assistantChannel() } : undefined;
    // A watch's Task (spec #262) too: each firing is news of its own.
    if ((task.scheduleId !== undefined || task.watchId !== undefined) && task.slackThread.channel.startsWith("D")) return { channel: task.slackThread.channel };
    return task.slackThread;
  }

  /** Where an item goes: the Slack place of the Assistant Task it came from, or the thread of the schedule it approves, when asked in Slack. */
  function assistantThread(item: InboxItem) {
    if (item.kind === "Schedule") return foreman.schedules().find((schedule) => schedule.id === item.scheduleId)?.slackThread;
    if (item.kind === "Watch") return foreman.watches().find((watch) => watch.id === item.watchId)?.slackThread;
    if (item.kind !== "AssistantAction" && item.kind !== "OrderSuggestion" && item.kind !== "AssistantSkill") return undefined;
    const task = foreman.assistantTasks().find((candidate) => candidate.id === item.taskId);
    return task && taskPlace(task);
  }

  /**
   * Posts an open item in its Order's thread, an Assistant item in the
   * thread its Task (or schedule) was asked in, or in the owner's DM when it
   * has none, and anything else in the factory channel.
   */
  async function postInboxItem(item: InboxItem, order: OrderView | undefined): Promise<void> {
    if (inboxMessages.has(item.id)) return;
    // An Order without a thread yet gets the item when its thread is linked.
    if (order && !order.slackThread) return;
    const where = order?.slackThread ?? assistantThread(item) ?? { channel: isAssistantItem(item) ? assistantChannel() : factoryChannel };
    // Slack says where it landed: a post to the owner's user id lands in a DM channel, which updating it needs.
    const posted = await slack.postMessage({ ...where, ...renderInboxItem(item, foreman.orders()) });
    inboxMessages.set(item.id, { channel: posted.channel, ts: posted.ts });
    await saveInboxMessages();
  }

  /** What the owner added to a decision in a modal: a comment, where a rejected merge Gate goes back to, or a rewritten Order suggestion. */
  interface DecisionDetails {
    readonly comment?: string;
    readonly backTo?: string;
    readonly rewrite?: { readonly request: string } & ({ readonly targetRepo: string } | { readonly targetRepos: readonly string[] });
  }

  async function decide(
    decision: InboxDecision,
    itemId: string,
    where: { channel?: string | undefined; threadTs?: string | undefined },
    { comment, backTo, rewrite }: DecisionDetails = {},
  ): Promise<void> {
    const kind = [...foreman.inbox(), ...foreman.resolvedInbox()].find((item) => item.id === itemId)?.kind;
    const result = await foreman.execute({
      type: "ResolveInboxItem",
      itemId,
      decision,
      ...(comment !== undefined && { comment }),
      // The Foreman judges the choice; Slack passes on whatever the owner picked.
      ...(backTo !== undefined && { backTo: backTo as MergeGateReturn }),
      ...rewrite,
      from: "slack",
    });
    if (!result.ok) await refused(where, renderDecisionRefusal(decision, result.error, kind));
  }

  /** Resolve the conflict: its own command, which the Foreman takes only on a Ticket stopped on a repeated conflict. */
  async function resolveConflict(itemId: string, where: { channel?: string | undefined; threadTs?: string | undefined }): Promise<void> {
    const result = await foreman.execute({ type: "ResolveConflict", itemId, from: "slack" });
    if (!result.ok) await refused(where, renderResolveConflictRefusal(result.error));
  }

  /** Says in the item's channel (and thread) why the Foreman refused the owner's choice. */
  async function refused(where: { channel?: string | undefined; threadTs?: string | undefined }, text: string): Promise<void> {
    if (where.channel === undefined) return;
    await slack.postMessage({ channel: where.channel, ...(where.threadTs !== undefined && { threadTs: where.threadTs }), text });
  }

  async function postToThread(order: OrderView, message: ConversationMessage): Promise<void> {
    // The owner's Slack messages are already in the thread.
    if (!order.slackThread || (message.author === "Owner" && message.from === "slack")) return;
    await slack.postMessage({ ...order.slackThread, text: renderMessage(message) });
  }

  /**
   * True for the owner. Anyone else is refused with a neutral reply, and the
   * Foreman is told who (never what they said); with no owner set, everyone
   * is refused with a hint to set one, and nobody is reported.
   */
  async function fromOwner(userId: string | undefined, attempt: Attempt, where: ReplyPlace): Promise<boolean> {
    const ownerId = owner()?.trim();
    if (ownerId && userId === ownerId) return true;
    if (where.channel !== undefined) {
      await slack.postMessage({
        channel: where.channel,
        ...(where.threadTs !== undefined && { threadTs: where.threadTs }),
        text: ownerId ? OWNER_ONLY_REPLIES[attempt] : renderNoOwner(uiUrl),
      });
    }
    if (ownerId && userId !== undefined) {
      const reported = await foreman.reportUnknownSender({ channel: "slack", senderId: userId, senderLabel: `Slack user ${userId}` });
      if (!reported.ok) console.error(`Slack Surface could not tell the owner about a refused sender: ${reported.error}`);
    }
    return false;
  }

  /**
   * `claim <code>`: the server judges it (only a DM with the Slack card's
   * code works) and the Surface answers. A refusal reads the same whatever
   * the reason, and anyone but the owner trying is reported (who, never the
   * code).
   */
  async function onClaim(userId: string | undefined, code: string, direct: boolean, where: ReplyPlace & { readonly channel: string }): Promise<void> {
    const outcome = userId === undefined || claimOwnership === undefined ? "refused" : await claimOwnership({ userId, code, direct });
    await slack.postMessage({
      channel: where.channel,
      ...(where.threadTs !== undefined && { threadTs: where.threadTs }),
      text: outcome === "claimed" ? OWNERSHIP_CLAIMED : OWNERSHIP_CLAIM_REFUSED,
    });
    if (outcome === "claimed" || userId === undefined || userId === owner()?.trim()) return;
    const reported = await foreman.reportUnknownSender({ channel: "slack", senderId: userId, senderLabel: `Slack user ${userId}` });
    if (!reported.ok) console.error(`Slack Surface could not tell the owner about a refused claim: ${reported.error}`);
  }

  /** Read-only questions answer anyone in the factory channel, and only the owner elsewhere. */
  async function mayRead(userId: string | undefined, where: ReplyPlace & { readonly channel: string }): Promise<boolean> {
    return where.channel === factoryChannel || fromOwner(userId, "read", where);
  }

  /** Asks the Assistant, answering in `thread`. */
  async function ask(text: string, thread: { readonly channel: string; readonly threadTs: string }): Promise<void> {
    await loaded;
    const result = await foreman.execute({ type: "StartAssistantTask", text, from: "slack", slackThread: thread, ...conversationIn(thread) });
    if (!result.ok) await slack.postMessage({ ...thread, text: renderAssistantRefusal(result.error) });
  }

  /**
   * The owner's message to the Assistant, with any files on it. A `note`
   * message saves a note with its files and starts no Task (Slack only adds
   * notes, ADR-0021); any other message with files is a Task carrying them,
   * unless it is audio alone, which the Assistant can't hear. Files are read
   * with files:read: while the app lacks it, or when a file can't be read,
   * nothing is saved or started.
   */
  async function toAssistant(text: string, shared: readonly SharedFile[], thread: { readonly channel: string; readonly threadTs: string }): Promise<void> {
    const note = parseChatNote(text, "Slack", now());
    if (note === undefined && shared.length === 0) return ask(text, thread);
    const reply = (words: string) => slack.postMessage({ ...thread, text: words });
    const cantListen = note === undefined ? audioOnlyReply(text, shared.map(({ mimetype }) => ({ mimeType: mimetype ?? "" }))) : undefined;
    if (cantListen !== undefined) return void (await reply(cantListen));
    const files = await readFiles(shared);
    if (typeof files === "string") return void (await reply(files));
    if (note === undefined) {
      await loaded;
      const result = await foreman.execute({ type: "StartAssistantTask", text, from: "slack", slackThread: thread, attachments: files, ...conversationIn(thread) });
      if (!result.ok) await reply(renderAssistantRefusal(result.error));
      return;
    }
    let saved = renderSavedNote(note.title);
    try {
      const { note: created } = await foreman.assistantNotes({ type: "CreateNote", title: note.title, body: note.body });
      for (const { name, mimeType, data } of files) {
        try {
          await foreman.assistantNotes({ type: "AddNoteAttachment", noteId: created.id, name, mimeType, data });
        } catch (error) {
          saved += `\nIt doesn't hold ${name}: ${errorReason(error)}`;
        }
      }
    } catch (error) {
      saved = `Couldn't save the note: ${errorReason(error)}`;
    }
    await reply(saved);
  }

  /** The files' bytes, as the Assistant takes them, or what to tell the owner instead: files:read missing, too many or too large, or Slack wouldn't hand one over. */
  async function readFiles(shared: readonly SharedFile[]): Promise<ChatAttachment[] | string> {
    if (shared.length > CHAT_ATTACHMENTS_MAX_COUNT) return `A message can carry at most ${CHAT_ATTACHMENTS_MAX_COUNT} files.`;
    const big = shared.find(({ size }) => (size ?? 0) > SLACK_FILES_MAX_BYTES);
    if (big !== undefined) return `${big.name ?? "That file"} is too large: an attachment can be at most 25 MB.`;
    const total = shared.reduce((sum, { size }) => sum + (size ?? 0), 0);
    if (shared.length > 1 && total > SLACK_FILES_MAX_BYTES) return "The files on one message can be at most 25 MB together.";
    const files: ChatAttachment[] = [];
    for (const file of shared) {
      const read = await slack.readFile(file.id, SLACK_FILES_MAX_BYTES);
      if (!read.ok) {
        if (read.error === "missing_scope") return SLACK_FILES_SCOPE_MISSING;
        if (read.error === "too_large") return `${file.name ?? "That file"} is too large: an attachment can be at most 25 MB.`;
        return `Couldn't read ${file.name ?? "a file"} from Slack (${/^[a-z0-9_]{1,60}$/.test(read.error) ? read.error : "an unknown error"}).`;
      }
      files.push({ name: read.name, mimeType: read.mimeType, data: Buffer.from(read.bytes).toString("base64") });
    }
    const together = files.reduce((sum, { data }) => sum + Buffer.byteLength(data, "base64"), 0);
    if (files.length > 1 && together > SLACK_FILES_MAX_BYTES) return "The files on one message can be at most 25 MB together.";
    return chatAttachmentsProblem(files) ?? files;
  }

  /**
   * Answers the owner with what only they may see: in the DM they asked in,
   * or, asked in a channel, in a DM (a user ID as the channel), with only a
   * note in the thread, where others read.
   */
  async function answerPrivately(ownerId: string, direct: boolean, where: ReplyPlace & { readonly channel: string }, text: string): Promise<void> {
    if (direct) {
      await slack.postMessage({ channel: where.channel, ...(where.threadTs !== undefined && { threadTs: where.threadTs }), text });
      return;
    }
    await slack.postMessage({ channel: ownerId, text });
    await slack.postMessage({ channel: where.channel, ...(where.threadTs !== undefined && { threadTs: where.threadTs }), text: ANSWERED_BY_DM });
  }

  /**
   * `assistant memory`: the newest things the Assistant remembers, for the
   * owner only, by DM, read from the Assistant now and kept nowhere. False
   * when the text is something else.
   */
  async function onMemoryCommand(text: string, direct: boolean, where: ReplyPlace & { readonly channel: string }, userId: string | undefined): Promise<boolean> {
    if (!ASSISTANT_MEMORY.test(text)) return false;
    if (!(await fromOwner(userId, "assistant", where))) return true;
    let reply: string;
    try {
      reply = renderAssistantMemory(await foreman.assistantMemory({ limit: SLACK_MEMORY_ENTRIES }), foreman.assistantTasks(), uiUrl);
    } catch (error) {
      reply = renderAssistantMemoryRefusal(error instanceof Error ? error.message : String(error));
    }
    await answerPrivately(userId!, direct, where, reply);
    return true;
  }

  /**
   * `remember <fact>`, `facts` or `forget fact <n>` (spec #266, #260): the
   * owner's facts, changed in the Assistant's zone with no Task, answered
   * for the owner only (by DM when asked in a channel, as facts are theirs).
   * False when the text is none of them.
   */
  async function onFactCommand(text: string, direct: boolean, where: ReplyPlace & { readonly channel: string }, userId: string | undefined): Promise<boolean> {
    const command = parseFactCommand(text);
    if (command === undefined) return false;
    if (!(await fromOwner(userId, "assistant", where))) return true;
    const reply = await factCommandReply((request) => foreman.assistantFacts(request), command, escapeMrkdwn);
    await answerPrivately(userId!, direct, where, reply);
    return true;
  }

  /**
   * `list …` and `lists` (spec #273): the owner's lists, changed in the
   * Assistant's zone with no Task, answered for the owner only (by DM when
   * asked in a channel: a list may hold phone numbers). False when the text
   * is none of them.
   */
  async function onListCommand(text: string, direct: boolean, where: ReplyPlace & { readonly channel: string }, userId: string | undefined): Promise<boolean> {
    const command = parseListCommand(text);
    if (command === undefined) return false;
    if (!(await fromOwner(userId, "assistant", where))) return true;
    const reply = renderListReply(await listCommandReply(foreman.assistantLists, command, escapeMrkdwn));
    if (direct) await slack.postMessage({ channel: where.channel, ...(where.threadTs !== undefined && { threadTs: where.threadTs }), ...reply });
    else {
      await slack.postMessage({ channel: userId!, ...reply });
      await slack.postMessage({ channel: where.channel, ...(where.threadTs !== undefined && { threadTs: where.threadTs }), text: ANSWERED_BY_DM });
    }
    return true;
  }

  /** A list's tick button, or Delete / Keep under `list delete`: the message it is on changes in place. */
  async function onListClick(click: ButtonClick): Promise<void> {
    const update = async (message: { text: string; blocks?: SlackBlock[] }) => {
      if (click.channel !== undefined && click.messageTs !== undefined) await slack.updateMessage({ channel: click.channel, ts: click.messageTs, blocks: [], ...message });
    };
    try {
      if (click.actionId === LIST_TICK_ACTION) {
        const which = parseListTickValue(click.value);
        if (which === undefined) throw new Error("That button isn't one of the factory's.");
        await update(renderList(await foreman.assistantLists.change(which.listId, { type: "toggle", itemId: which.itemId })));
        return;
      }
      const list = (await foreman.assistantLists.all()).find((candidate) => candidate.id === click.value);
      if (list === undefined) throw new Error("That list is gone already.");
      if (click.actionId === LIST_DELETE_YES_ACTION) await foreman.assistantLists.delete(list.id);
      await update({ text: escapeMrkdwn(click.actionId === LIST_DELETE_YES_ACTION ? listDeleted(list.title) : listKept(list.title)) });
    } catch (error) {
      if (click.channel === undefined) return;
      await slack.postMessage({ channel: click.channel, ...(click.threadTs !== undefined && { threadTs: click.threadTs }), text: escapeMrkdwn(error instanceof Error ? error.message : String(error)) });
    }
  }

  /**
   * `save as skill [name]` (spec #264): a Task drafts a Skill from the
   * latest answer in this thread (under an answer posted on its own, the
   * latest of its conversation), or at a DM's top level the latest one in
   * the DM. The draft then waits in the Inbox. False when the text is
   * something else. The owner's alone.
   */
  async function onSaveAsSkill(text: string, where: { readonly channel: string; readonly threadTs: string }, inThread: boolean, userId: string | undefined): Promise<boolean> {
    const parsed = parseSaveAsSkill(text);
    if (parsed === undefined) return false;
    if (!(await fromOwner(userId, "assistant", where))) return true;
    if ("error" in parsed) {
      await slack.postMessage({ ...where, text: renderSaveAsSkillRefusal(parsed.error) });
      return true;
    }
    // Under an answer posted on its own (a DM's scheduled run, say), the latest answer of that answer's conversation.
    const under = inThread ? answers.get(`${where.channel}:${where.threadTs}`) : undefined;
    const tasks = foreman.assistantTasks().filter((task) => task.skillDraft === undefined);
    const conversation = under === undefined ? undefined : tasks.find((task) => task.id === under)?.conversationId ?? under;
    const answered = (
      conversation === undefined
        ? tasks.filter((task) => task.slackThread?.channel === where.channel && (!inThread || task.slackThread.threadTs === where.threadTs))
        : tasks.filter((task) => (task.conversationId ?? task.id) === conversation)
    ).at(-1);
    if (answered === undefined) {
      await slack.postMessage({ ...where, text: NO_ANSWER_TO_SAVE });
      return true;
    }
    const result = await foreman.execute({ type: "SaveAsSkill", taskId: answered.id, ...(parsed.name !== undefined && { name: parsed.name }), from: "slack", slackThread: where });
    if (!result.ok) await slack.postMessage({ ...where, text: renderSaveAsSkillRefusal(result.error) });
    return true;
  }

  /** The owner's yes or no on a Task's Skill offer; the message changes when the Foreman says it's decided. */
  async function onSkillOfferClick(click: ButtonClick): Promise<void> {
    const taskId = parseSkillOfferValue(click.value);
    const result =
      taskId === undefined
        ? { ok: false as const, error: "That button isn't one of the factory's." }
        : await foreman.execute({ type: "DecideSkillOffer", taskId, accept: click.actionId === SKILL_OFFER_YES_ACTION, from: "slack" });
    if (result.ok || click.channel === undefined) return;
    await slack.postMessage({ channel: click.channel, ...(click.threadTs !== undefined && { threadTs: click.threadTs }), text: escapeMrkdwn(result.error) });
  }

  /** The owner's Remember or No on a fact the Assistant proposed; the message changes when the Foreman says it's decided. */
  async function onRememberClick(click: ButtonClick): Promise<void> {
    const which = parseRememberValue(click.value);
    const result = which === undefined
      ? { ok: false as const, error: "That button isn't one of the factory's." }
      : await foreman.execute({ type: "DecideRememberProposal", ...which, remember: click.actionId === REMEMBER_YES_ACTION, from: "slack" });
    if (result.ok || click.channel === undefined) return;
    await slack.postMessage({ channel: click.channel, ...(click.threadTs !== undefined && { threadTs: click.threadTs }), text: escapeMrkdwn(result.error) });
  }

  /** Replies with what the Assistant read lately: the owner's alone, by DM, since the queries are theirs. */
  async function activity(userId: string | undefined, direct: boolean, where: ReplyPlace & { readonly channel: string }): Promise<void> {
    if (!(await fromOwner(userId, "assistant", where))) return;
    let text: string;
    try {
      text = renderAssistantActivity(await foreman.assistantActivity(), foreman.assistantTasks(), uiUrl);
    } catch (error) {
      text = renderAssistantActivityRefusal(error instanceof Error ? error.message : String(error));
    }
    await answerPrivately(userId!, direct, where, text);
  }

  /**
   * `skills`, which lists the Skill Library, or an attempt to change it,
   * which only its page in the UI can: read-only either way, like
   * `settings`. False when the text is neither.
   */
  async function onSkillsCommand(text: string, where: ReplyPlace & { readonly channel: string }, userId: string | undefined): Promise<boolean> {
    const listing = SKILLS.test(text);
    if (!listing && !SKILL_CHANGE.test(text)) return false;
    if (!(await mayRead(userId, where))) return true;
    let reply = renderSkillChangeRefusal(uiUrl);
    if (listing) {
      try {
        reply = renderSkills(await foreman.skills.list(), uiUrl);
      } catch (error) {
        reply = renderSkillsRefusal(error instanceof Error ? error.message : String(error));
      }
    }
    await slack.postMessage({ channel: where.channel, ...(where.threadTs !== undefined && { threadTs: where.threadTs }), text: reply });
    return true;
  }

  function orderInThread(channel: string, threadTs: string | undefined): OrderView | undefined {
    if (threadTs === undefined) return undefined;
    return foreman
      .orders()
      .find((order) => order.slackThread?.channel === channel && order.slackThread.threadTs === threadTs);
  }

  /**
   * `schedules`, `schedule pause|resume|delete <n>`, or `schedule <when> <what>`
   * (which waits for the owner's approval in the Inbox), from a mention or a
   * DM; replies go to `where`. False when the text is none of them. Schedules
   * are the owner's Assistant Tasks: anyone else is refused, listing included.
   */
  async function onScheduleCommand(
    text: string,
    where: { readonly channel: string; readonly threadTs: string },
    userId: string | undefined,
  ): Promise<boolean> {
    const words = scheduleWords(text);
    // "schedule … repo:owner/name" is an Order about scheduling, not a schedule.
    const isSchedule = SCHEDULE_LIST.test(text) || (words !== undefined && !TARGET_REPO.test(text));
    if (!isSchedule) return false;
    if (!(await fromOwner(userId, "assistant", where))) return true;
    if (SCHEDULE_LIST.test(text)) {
      await slack.postMessage({ ...where, text: renderSchedules(foreman.schedules(), foreman.assistantTasks()) });
      return true;
    }
    const change = SCHEDULE_CHANGE.exec(text);
    if (change) {
      const verb = change[1]!.toLowerCase() as ScheduleChange;
      const scheduleId = change[2]!;
      const before = foreman.schedules().find((schedule) => schedule.number === Number(scheduleId));
      const result = await foreman.execute({ type: "ChangeSchedule", scheduleId, change: verb, from: "slack" });
      const after = foreman.schedules().find((schedule) => schedule.number === Number(scheduleId)) ?? before;
      await slack.postMessage({
        ...where,
        text: result.ok && after ? renderScheduleChanged(verb, after) : renderScheduleChangeRefusal(scheduleId, result.ok ? "" : result.error),
      });
      return true;
    }
    // The owner's own words, from Slack: the Foreman holds the schedule for their approval in the Inbox.
    const result = await foreman.execute({ type: "ScheduleFromChat", words: words!, from: "slack", slackThread: where });
    if (!result.ok) await slack.postMessage({ ...where, text: renderScheduleRefusal(result.error) });
    return true;
  }

  /**
   * `watches`, `watch pause|resume|delete <n>`, or `watch <source> … then …`
   * (spec #262; it waits for the owner's approval in the Inbox), from a
   * mention or a DM; replies go to `where`. False when the text is none of
   * them. Watches are the owner's: anyone else is refused, listing included.
   */
  async function onWatchCommand(text: string, where: { readonly channel: string; readonly threadTs: string }, userId: string | undefined): Promise<boolean> {
    // Slack links an email address or a URL the owner typed: the watch takes the words they typed.
    const command = watchChatCommand(slackLinksAsTyped(text));
    // "watch … repo:owner/name" is an Order (a watch app, say), not a watch.
    if (command === undefined || (command.kind === "create" && TARGET_REPO.test(text))) return false;
    if (!(await fromOwner(userId, "assistant", where))) return true;
    if (command.kind === "list") {
      await slack.postMessage({ ...where, text: renderWatches(foreman.watches()) });
      return true;
    }
    if (command.kind === "change") {
      const before = foreman.watches().find((watch) => watch.number === Number(command.watchId));
      const result = await foreman.execute({ type: "ChangeWatch", watchId: command.watchId, change: command.change, from: "slack" });
      const after = foreman.watches().find((watch) => watch.number === Number(command.watchId)) ?? before;
      await slack.postMessage({
        ...where,
        text: result.ok && after ? renderWatchChanged(command.change, after) : renderWatchChangeRefusal(command.watchId, result.ok ? "" : result.error),
      });
      return true;
    }
    // The owner's own words, from Slack: the Foreman holds the watch for their approval in the Inbox.
    const result = await foreman.execute({ type: "WatchFromChat", words: command.words, from: "slack", slackThread: where });
    if (!result.ok) await slack.postMessage({ ...where, text: renderWatchRefusal(result.error) });
    return true;
  }

  /**
   * `todo <text>` adds a to-do in the owner's words, with no model; `todos`
   * lists the open ones with Done and Snooze buttons (spec #263). From a
   * mention or a DM; replies go to `where`, but a list asked for in a channel
   * goes to the owner's DM, since to-dos may come from their mail. False when
   * the text is neither. The owner's alone: anyone else is refused, listing included.
   */
  async function onTodoCommand(text: string, direct: boolean, where: ReplyPlace & { readonly channel: string }, userId: string | undefined): Promise<boolean> {
    const listing = isTodoList(text);
    // "todo … repo:owner/name" is an Order (a to-do app, say), not a to-do.
    const words = listing || TARGET_REPO.test(text) ? undefined : todoWords(text);
    if (!listing && words === undefined) return false;
    if (!(await fromOwner(userId, "assistant", where))) return true;
    const place = { channel: where.channel, ...(where.threadTs !== undefined && { threadTs: where.threadTs }) };
    if (listing) {
      const list = renderTodos(foreman.todos(), foreman.todayForTodos());
      if (direct) await slack.postMessage({ ...place, ...list });
      else {
        await slack.postMessage({ channel: userId!, ...list });
        await slack.postMessage({ ...place, text: ANSWERED_BY_DM });
      }
      return true;
    }
    const result = await foreman.execute({ type: "AddTodo", text: words!.text, ...(words!.due !== undefined && { due: words!.due }), from: "slack" });
    const added = result.ok ? foreman.todos().find((todo) => todo.id === result.todoId) : undefined;
    await slack.postMessage({ ...place, text: added !== undefined ? renderTodoAdded(added) : renderTodoRefusal(result.ok ? "" : result.error) });
    return true;
  }

  /** A to-do's Done, Tomorrow or Next week button: the owner's decision, answered where the list is. */
  async function onTodoButton(change: TodoChange, todoId: string, where: ReplyPlace): Promise<void> {
    const result = await foreman.execute({ type: "ChangeTodo", todoId, change, from: "slack" });
    if (where.channel === undefined) return;
    const todo = result.ok ? foreman.todos().find((candidate) => candidate.id === todoId) : undefined;
    await slack.postMessage({
      channel: where.channel,
      ...(where.threadTs !== undefined && { threadTs: where.threadTs }),
      text: todo !== undefined ? renderTodoChanged(todo) : renderTodoChangeRefusal(result.ok ? "It's gone." : result.error),
    });
  }

  // Events render one at a time, in the order the Foreman emitted them, so the thread reads in order.
  let rendering: Promise<void> = Promise.resolve();
  const unsubscribe = foreman.subscribe((event) => {
    rendering = rendering
      .then(() => loaded)
      .then(() => render(event))
      // The Foreman doesn't wait for Surfaces; a failed post must not reach it.
      .catch((error: unknown) => console.error("Slack Surface failed to render an event", error));
  });

  return {
    async onAppMention(event) {
      const threadTs = event.thread_ts ?? event.ts;
      const text = unescapeMrkdwn(event.text.replace(MENTION, " "));
      const where = { channel: event.channel, threadTs };
      const claim = CLAIM.exec(text);
      if (claim) {
        // A mention is in a channel, never a DM.
        await onClaim(event.user, claim[1]!, false, where);
        return;
      }
      if (STATUS.test(text)) {
        if (await mayRead(event.user, where)) await slack.postMessage({ ...where, text: renderStatus(foreman.status()) });
        return;
      }
      if (await onMemoryCommand(text, false, where, event.user)) return;
      if (await onFactCommand(text, false, where, event.user)) return;
      // `ask list …` is for the Assistant.
      if (await onListCommand(text, false, where, event.user)) return;
      if (await onSaveAsSkill(text, where, event.thread_ts !== undefined, event.user)) return;
      if (await onSkillsCommand(text, where, event.user)) return;
      if (ACTIVITY.test(text)) {
        await activity(event.user, false, where);
        return;
      }
      if (await onScheduleCommand(text.replace(ASK, ""), where, event.user)) return;
      if (await onWatchCommand(text.replace(ASK, ""), where, event.user)) return;
      if (await onTodoCommand(text.replace(ASK, ""), false, where, event.user)) return;
      if (ASK.test(text) || parseChatNote(text, "Slack", now()) !== undefined) {
        if (await fromOwner(event.user, "assistant", where)) await toAssistant(text.replace(ASK, "").trim(), event.files ?? [], where);
        return;
      }
      if (SETTINGS.test(text)) {
        if (await mayRead(event.user, where)) {
          await slack.postMessage({ ...where, text: renderSettings(foreman.settings(), uiUrl, foreman.connections(), runningAgents?.()) });
        }
        return;
      }
      // Everything else changes the factory.
      if (!(await fromOwner(event.user, "change", where))) return;
      const cap = CAP.exec(text);
      if (cap) {
        const order = orderInThread(event.channel, event.thread_ts);
        if (!order) {
          await slack.postMessage({ channel: event.channel, threadTs, text: CAP_OUTSIDE_THREAD });
          return;
        }
        const capUsd = Number(cap[1]);
        const result = await foreman.execute({ type: "SetOrderCap", orderId: order.id, capUsd, from: "slack" });
        await slack.postMessage({ channel: event.channel, threadTs, text: result.ok ? renderCapSet(capUsd) : renderCapRefusal(result.error) });
        return;
      }
      if (ABANDON.test(text)) {
        const order = orderInThread(event.channel, event.thread_ts);
        if (!order) {
          await slack.postMessage({ channel: event.channel, threadTs, text: ABANDON_OUTSIDE_THREAD });
          return;
        }
        const result = await foreman.execute({ type: "AbandonOrder", orderId: order.id, from: "slack" });
        if (!result.ok) await slack.postMessage({ channel: event.channel, threadTs, text: renderAbandonRefusal(result.error) });
        return;
      }
      const repos = [...text.matchAll(TARGET_REPOS)].map((match) => match[1]!);
      const request = text.replace(TARGET_REPOS, " ").replace(/\s+/g, " ").trim();
      const result = await foreman.execute({
        type: "StartOrder",
        request,
        // One repo (or none) goes as it always has; a repeated repo: makes one Order on all of them.
        ...(repos.length > 1 ? { targetRepos: repos } : { targetRepo: repos[0] ?? "" }),
        slackThread: { channel: event.channel, threadTs },
      });
      if (!result.ok) await slack.postMessage({ channel: event.channel, threadTs, text: renderRefusal(result.error) });
    },
    async onMessage(event, botUserId) {
      // A message with files is a `file_share`; every other subtype (edits, joins, bots) isn't for the factory.
      if ((event.subtype !== undefined && event.subtype !== "file_share") || event.bot_id !== undefined) return;
      const files = event.subtype === "file_share" ? (event.files ?? []) : [];
      if (event.text === undefined && files.length === 0) return;
      const said = event.text ?? "";
      if (botUserId !== undefined && said.includes(`<@${botUserId}>`)) return;
      const direct = event.channel_type === "im";
      const claim = CLAIM.exec(unescapeMrkdwn(said));
      if (claim) {
        // Answered plainly in a DM, and in a thread where others read it.
        await onClaim(event.user, claim[1]!, direct, { channel: event.channel, threadTs: direct ? event.thread_ts : (event.thread_ts ?? event.ts) });
        return;
      }
      // In a DM the owner reviews memory, schedules and the Skill Library without mentioning the factory.
      if (direct && (await onMemoryCommand(unescapeMrkdwn(said), true, { channel: event.channel }, event.user))) return;
      if (direct && files.length === 0 && (await onFactCommand(unescapeMrkdwn(said), true, { channel: event.channel }, event.user))) return;
      if (direct && files.length === 0 && (await onListCommand(unescapeMrkdwn(said), true, { channel: event.channel, ...(event.thread_ts !== undefined && { threadTs: event.thread_ts }) }, event.user))) return;
      if (direct && (await onSaveAsSkill(unescapeMrkdwn(said), { channel: event.channel, threadTs: event.thread_ts ?? event.ts }, event.thread_ts !== undefined, event.user))) return;
      if (direct && (await onSkillsCommand(unescapeMrkdwn(said), { channel: event.channel, ...(event.thread_ts !== undefined && { threadTs: event.thread_ts }) }, event.user))) return;
      if (direct && (await onScheduleCommand(unescapeMrkdwn(said), { channel: event.channel, threadTs: event.thread_ts ?? event.ts }, event.user))) {
        return;
      }
      if (direct && (await onWatchCommand(unescapeMrkdwn(said), { channel: event.channel, threadTs: event.thread_ts ?? event.ts }, event.user))) {
        return;
      }
      if (direct && (await onTodoCommand(unescapeMrkdwn(said), true, { channel: event.channel, ...(event.thread_ts !== undefined && { threadTs: event.thread_ts }) }, event.user))) {
        return;
      }
      if (!STATUS.test(said)) {
        // Anything else the owner says in an Order's thread answers its grilling.
        const order = orderInThread(event.channel, event.thread_ts);
        if (!order || event.thread_ts === undefined) {
          if (direct && ACTIVITY.test(unescapeMrkdwn(said))) {
            await activity(event.user, true, { channel: event.channel, ...(event.thread_ts !== undefined && { threadTs: event.thread_ts }) });
            return;
          }
          // A DM is an Assistant request, with or without `ask`; anything else said in a channel isn't for the factory.
          if (!direct || !(await fromOwner(event.user, "assistant", { channel: event.channel }))) return;
          await toAssistant(unescapeMrkdwn(said).replace(ASK, "").trim(), files, { channel: event.channel, threadTs: event.thread_ts ?? event.ts });
          return;
        }
        // Files alone in an Order's thread answer nothing: grilling takes words.
        if (said.trim() === "") return;
        if (!(await fromOwner(event.user, "change", { channel: event.channel, threadTs: event.thread_ts }))) return;
        const text = unescapeMrkdwn(said);
        // Only a round proposing a Target Repo reads “accept repo” / “decline repo” as the decision on it.
        const decision = proposedRepoOf(order) === undefined ? undefined : proposedRepoDecision(text);
        const result = await foreman.execute({
          type: "Answer",
          orderId: order.id,
          text,
          ...(decision !== undefined && { proposedRepo: decision }),
          from: "slack",
        });
        if (!result.ok) {
          await slack.postMessage({
            channel: event.channel,
            threadTs: event.thread_ts,
            text: renderAnswerRefusal(result.error),
          });
        }
        return;
      }
      // Thread the answer on the question, except in a DM where a plain reply reads better.
      const threadTs = event.thread_ts ?? (direct ? undefined : event.ts);
      if (!(await mayRead(event.user, { channel: event.channel, threadTs }))) return;
      await slack.postMessage({
        channel: event.channel,
        ...(threadTs !== undefined && { threadTs }),
        text: renderStatus(foreman.status()),
      });
    },
    async onButtonClick(click) {
      // Every button decides an item, or opens a modal showing what one holds.
      if (!(await fromOwner(click.userId, "change", click))) return;
      if (click.actionId === REMEMBER_YES_ACTION || click.actionId === REMEMBER_NO_ACTION) {
        await onRememberClick(click);
        return;
      }
      if (click.actionId === SKILL_OFFER_YES_ACTION || click.actionId === SKILL_OFFER_NO_ACTION) {
        await onSkillOfferClick(click);
        return;
      }
      if (click.actionId === LIST_TICK_ACTION || click.actionId === LIST_DELETE_YES_ACTION || click.actionId === LIST_DELETE_NO_ACTION) {
        await onListClick(click);
        return;
      }
      const todoChange = TODO_ACTIONS[click.actionId];
      if (todoChange !== undefined) {
        await onTodoButton(todoChange, click.value, click);
        return;
      }
      if (click.actionId === APPROVE_ACTION) {
        await decide("approve", click.value, click);
        return;
      }
      if (click.actionId === RESOLVE_CONFLICT_ACTION) {
        await resolveConflict(click.value, click);
        return;
      }
      const context: RejectContext = {
        itemId: click.value,
        ...(click.channel !== undefined && { channel: click.channel }),
        ...(click.threadTs !== undefined && { threadTs: click.threadTs }),
      };
      if (click.actionId === REJECT_ACTION) {
        const item = foreman.inbox().find((candidate) => candidate.id === click.value);
        // A rejection takes a comment where the Foreman uses one (a Gate's what-to-change, a failed Ticket's note, a
        // credentials denial's reason); anything else, such as Stop on a cap pause, acts straight away.
        if (item && !isAnswerItem(item) && rejectionComment(item.kind) === "none") {
          await decide("reject", click.value, click);
          return;
        }
        await slack.openModal({ triggerId: click.triggerId, view: rejectModal(context, item && !isAnswerItem(item) ? item.kind : undefined) });
      }
      if (click.actionId === ANSWER_ACTION) {
        await slack.openModal({ triggerId: click.triggerId, view: answerModal(context) });
      }
      if (click.actionId === REWRITE_ACTION) {
        const item = foreman.inbox().find((candidate) => candidate.id === click.value);
        if (item?.kind !== "OrderSuggestion") {
          if (click.channel !== undefined) {
            await slack.postMessage({
              channel: click.channel,
              ...(click.threadTs !== undefined && { threadTs: click.threadTs }),
              text: renderDecisionRefusal("approve", "That suggestion is already decided, or there is no such suggestion."),
            });
          }
          return;
        }
        await slack.openModal({ triggerId: click.triggerId, view: rewriteModal(context, item.suggestion) });
      }
    },
    async onRejectSubmitted({ privateMetadata, comment, backTo, userId }) {
      let context: RejectContext;
      try {
        context = JSON.parse(privateMetadata) as RejectContext;
      } catch {
        console.error("Slack Surface got a reject modal it didn't open");
        return;
      }
      if (!(await fromOwner(userId, "change", context))) return;
      await decide("reject", context.itemId, context, { comment, ...(backTo !== undefined && { backTo }) });
    },
    async onAnswerSubmitted({ privateMetadata, answer, userId }) {
      let context: AnswerContext;
      try {
        context = JSON.parse(privateMetadata) as AnswerContext;
      } catch {
        console.error("Slack Surface got an answer modal it didn't open");
        return;
      }
      if (!(await fromOwner(userId, "change", context))) return;
      const result = await foreman.execute({ type: "AnswerQuestion", itemId: context.itemId, text: answer, from: "slack" });
      if (result.ok || context.channel === undefined) return;
      await slack.postMessage({
        channel: context.channel,
        ...(context.threadTs !== undefined && { threadTs: context.threadTs }),
        text: renderAnswerRefusal(result.error),
      });
    },
    async onRewriteSubmitted({ privateMetadata, request, targetRepo, userId }) {
      let context: RejectContext;
      try {
        context = JSON.parse(privateMetadata) as RejectContext;
      } catch {
        console.error("Slack Surface got a rewrite modal it didn't open");
        return;
      }
      if (!(await fromOwner(userId, "change", context))) return;
      // Several Target Repos are typed separated by commas; one is passed on as typed, as before.
      const repos = targetRepo.split(",").map((repo) => repo.trim()).filter((repo) => repo !== "");
      await decide("approve", context.itemId, context, { rewrite: { request, ...(repos.length > 1 ? { targetRepos: repos } : { targetRepo }) } });
    },
    stop: unsubscribe,
  };
}

function errorReason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
