import {
  assistantTaskFactoryLines,
  decisionLabels,
  githubActionText,
  mcpActionText,
  isGitHubLink,
  isTelegramUsername,
  resolutionSummary,
  TELEGRAM_PAIRING_MINUTES,
  tokenCount,
  usd,
  type AssistantApprovalView,
  SETTLED_APPROVAL_WORDS,
  type SettledApprovalStatus,
  type AssistantActionItem,
  type AssistantSkillItem,
  type AssistantNotice,
  type OrderBlockedNotice,
  type AssistantTaskView,
  skillListings,
  skillsUsedText,
  SKILL_LIBRARY_READ_ONLY,
  SETTINGS_PAGES,
  type SkillLibraryView,
  type SkillListing,
  type InboxDecision,
  type OrderSuggestionItem,
  type ScheduleChange,
  type ScheduleItem,
  type WatchItem,
  type WatchChange,
  type WatchView,
  describeWatchSource,
  describeWatchThen,
  watchChangedText,
  WATCHES_LIST_END,
  watchesHeading,
  watchesText,
  type ScheduleView,
  scheduleLastResult,
  scheduleNextRun,
  scheduleWhen,
} from "@software-factory/foreman";
import { MAX_MESSAGE_LENGTH, type TelegramKeyboard, type TelegramUser } from "./bot-api.ts";
import { characters, ellipsized, lineRoom } from "./fit.ts";
import { renderProposedSkill } from "./skill-offers.ts";

// What the factory's Telegram bot says. Plain text: the bot sends no parse
// mode, so nothing anyone wrote (the Assistant, a mail's subject) is read as
// formatting or links.

export const TELEGRAM_WORDS = {
  working: "Asked the Assistant. It's working on it.",
  /** To anyone but the owner in a private chat: neutral, naming no one. */
  ownerOnly: "This bot answers its owner only.",
  /** To any group: groups are refused outright. */
  groups: "This bot works only in a private chat with its owner.",
  notPaired:
    "This bot isn't paired with its owner yet. The owner makes a pairing code on the factory's Telegram card (General settings) and sends /pair and the code here.",
  paired: "Paired: you're this factory's owner on Telegram. Send me a message to ask the Assistant.",
  /** The same words for a wrong, expired or used code, so a guess learns nothing. */
  pairRefused: `That pairing code didn't work. Make a new one on the factory's Telegram card (General settings) and send it within ${TELEGRAM_PAIRING_MINUTES} minutes.`,
  textOnly: "I read text, photos, files, audio and video only. Send your request as one of those.",
  help: "Send me a message and the Assistant works on it; its answer comes here. So do its morning digest, urgent news and anything it wants your approval for. A reply to one of its answers, or a message within 30 minutes of the last one, continues that conversation; /new starts a fresh one. To have it do something later or regularly, send schedule and when, e.g. \"schedule every day at 9 check the price of …\"; \"schedules\" lists yours. To hear when something happens, send watch, where to look and then what to do, e.g. \"watch github review_requested owner/repo then tell me\"; \"watches\" lists yours. \"todo …\" adds a to-do and \"todos\" lists yours, with Done and Snooze buttons. \"list groceries: milk, eggs\" adds to a list (\"list phones: dana: 054…\" keeps a number), \"list groceries\" shows it with tick buttons and \"lists\" lists yours. \"remember …\" keeps a fact it gets with every question; \"facts\" lists them. \"save as skill\", as a reply to an answer, drafts a Skill from it, for your approval. \"skills\" lists the Skill Library, which changes only in the factory UI. The factory's Orders and Gates stay in its UI and Slack.",
  /** `/new`, or `new` alone: the owner's next message starts a fresh conversation. */
  newConversation: "New conversation: your next message starts fresh.",
  /** A button pressed by someone other than the owner. */
  ownerOnlyButton: "Only this factory's owner can decide that.",
} as const;

/** How the owner hears that someone else wrote: their Telegram id, and their username when it is one. */
export function telegramSenderLabel(user: TelegramUser): string {
  return isTelegramUsername(user.username) ? `Telegram user ${user.id} (@${user.username})` : `Telegram user ${user.id}`;
}

export function telegramGroupLabel(chatId: number): string {
  return `Telegram group ${chatId}`;
}

export function renderAssistantRefusal(error: string): string {
  return `Couldn't ask the Assistant: ${error}`;
}

/** The Assistant's answer to a Task asked on Telegram, or why it couldn't do it. */
export function renderTaskEnded(task: AssistantTaskView): string {
  // The lines under the answer: each MCP connection it skipped (#257) and the factory's lines (assistant-factory-lines.ts), its Cost and the Skills it used.
  const footer = [
    ...assistantTaskFactoryLines(task),
    ...(task.status !== "Failed" && task.cost ? [`Cost: ${usd(task.cost.estimatedUsd)} · ${tokenCount(task.cost)}`] : []),
    ...(task.skillsUsed === undefined ? [] : [`Skills used: ${skillsUsedText(task.skillsUsed)}`]),
  ];
  const lead = task.status === "Failed" ? "The Assistant couldn't do that: " : "Assistant: ";
  const said = `${lead}${(task.status === "Failed" ? task.failure : task.result) ?? ""}`;
  const whole = [said, ...footer].join("\n\n");
  if (characters(whole) <= MAX_MESSAGE_LENGTH) return whole;
  // Too long for one message: the answer (or failure) is cut, and says so; the lines under it stay whole.
  const under = footer.reduce((sum, line) => sum + characters(line) + 2, 0);
  const room = MAX_MESSAGE_LENGTH - under - characters(lead) - characters(APPROVAL_DETAIL_CUT);
  return [`${[...said].slice(0, characters(lead) + Math.max(0, room)).join("")}${APPROVAL_DETAIL_CUT}`, ...footer].join("\n\n");
}

/**
 * `skills`: the Skill Library, read-only, under a heading for each library:
 * each Factory skill's name, which factory agents it's for, whether it's
 * enabled and its version; each Assistant skill's name, whether it's enabled
 * and its version; then the Built-in skills, marked.
 */
export function renderSkills(view: SkillLibraryView): string {
  const { factory, assistant, builtIns } = skillListings(view);
  const line = (skill: SkillListing, builtIn = false) =>
    `• ${skill.name}${builtIn ? " · Built-in" : ""}${skill.who === undefined ? "" : ` · ${skill.who}`} · ${skill.state}${builtIn ? "" : ` · ${skill.version}`}`;
  return [
    "Skill Library",
    "",
    "Factory skills (they reach factory Runs)",
    ...(factory.length === 0 ? ["None yet."] : factory.map((skill) => line(skill))),
    "",
    "Assistant skills (they reach Assistant Tasks)",
    ...(assistant.length === 0 ? ["None yet."] : assistant.map((skill) => line(skill))),
    "",
    "Built-in skills (Factory skills that come with the sandbox image)",
    ...builtIns.map((skill) => line(skill, true)),
    "",
    `Add, change or remove Factory skills on ${SETTINGS_PAGES.factory.title} and Assistant skills on ${SETTINGS_PAGES.assistant.title} in the factory UI.`,
  ].join("\n");
}

/** Someone asked the bot to change the Skill Library, which only its settings pages do. */
export const SKILL_CHANGE_REFUSED = `${SKILL_LIBRARY_READ_ONLY} "skills" lists it here.`;

export function renderSkillsRefusal(error: string): string {
  return `Couldn't read the Skill Library: ${error}`;
}

/**
 * The digest, urgent news or a one-off notice. The digest is the Assistant's summary (senders
 * and subjects of unread mail, today's events, changed files by name); the
 * bot sends it as it is and never adds mail contents.
 */
export function renderNotice(notice: AssistantNotice): string {
  if (notice.kind === "Digest") return `Assistant digest\n${notice.text}`;
  return notice.kind === "Urgent" ? `Urgent, from the Assistant: ${notice.text}` : `From the Assistant: ${notice.text}`;
}

/** The longest item title a notice carries, so the message always fits. */
const NOTICE_TITLE_LIMIT = 1_000;

/**
 * An Inbox item that stops an Order: its title, why the Order waits, and the
 * item's address in the factory UI (`uiUrl`; the path alone without one).
 * A notice only: the owner decides the item in the UI or Slack.
 */
export function renderOrderBlocked(notice: OrderBlockedNotice, uiUrl?: string): string {
  const title = notice.title.length <= NOTICE_TITLE_LIMIT ? notice.title : `${notice.title.slice(0, NOTICE_TITLE_LIMIT - 1)}…`;
  const path = `/inbox?${new URLSearchParams({ item: notice.itemId })}`;
  return `${title}\n${notice.reason}.\n${uiUrl === undefined ? path : `${uiUrl.replace(/\/+$/, "")}${path}`}`;
}

/** The reply to a `note` message, once the note is saved. */
export function renderSavedNote(title: string): string {
  return `Saved note: ${title}`;
}

/** The reply to a file the Bot API won't let the factory download, with the Notes tab's address in the factory UI (`uiUrl`; the path alone without one). */
export function renderFileTooBig(uiUrl?: string): string {
  const path = "/assistant?tab=notes";
  return `That file is over 20 MB, more than Telegram lets the factory download. Add it on the Notes tab in the factory UI: ${uiUrl === undefined ? path : `${uiUrl.replace(/\/+$/, "")}${path}`}`;
}

/** Said after an approval's detail (an MCP tool's answer, say), or an answer, cut to fit one message. */
export const APPROVAL_DETAIL_CUT = "\n[Cut to fit one Telegram message: the whole answer is on the Task in the factory.]";

export function renderApprovalSettled(approval: AssistantApprovalView & { readonly status: SettledApprovalStatus }): string {
  // A GitHub write's link, on github.com only (the Foreman keeps no other).
  const link = approval.status === "Done" && isGitHubLink(approval.url) ? ` ${approval.url}` : "";
  const lead = `Assistant: ${SETTLED_APPROVAL_WORDS[approval.status]}: ${approval.summary}.`;
  const detail = approval.detail ? ` ${approval.detail}` : "";
  const whole = `${lead}${detail}${link}`;
  if ([...whole].length <= MAX_MESSAGE_LENGTH) return whole;
  // Too long for one message (an MCP tool may answer up to 20,000 characters): cut the detail, and say so.
  const room = MAX_MESSAGE_LENGTH - [...lead].length - [...link].length - [...APPROVAL_DETAIL_CUT].length;
  return `${lead}${[...detail].slice(0, Math.max(0, room)).join("")}${APPROVAL_DETAIL_CUT}${link}`;
}

type ProposalItem = AssistantActionItem | OrderSuggestionItem | AssistantSkillItem | ScheduleItem | WatchItem;

/** What the Assistant proposes, or a schedule or watch the owner asked for, as the owner reads it above the buttons. */
export function renderProposal(item: ProposalItem): string {
  if (item.kind === "AssistantSkill") return renderProposedSkill(item);
  if (item.kind === "Schedule") {
    return [`Schedule this? ${scheduleWhen(item)}`, `Each run asks the Assistant: ${item.text}`, "It never runs before you approve."].join("\n");
  }
  if (item.kind === "Watch") {
    return [
      `Watch this? ${item.name}`,
      `Looks at ${describeWatchSource(item.source)}`,
      `Then: ${describeWatchThen(item.then)}`,
      "It's never checked before you approve, and its first check only records what's already there.",
    ].join("\n");
  }
  if (item.kind === "AssistantAction" && item.action.github !== undefined) {
    // Field by field, the text whole and as it would be posted: plain text, so none of it is read as formatting (ADR-0015).
    const { lead, fields, text } = githubActionText(item.action.github);
    return [item.title, lead, ...fields.map(({ label, value }) => `${label}: ${value}`), ...(text === undefined ? [] : ["Text:", text])].join("\n");
  }
  if (item.kind === "AssistantAction" && item.action.mcp !== undefined) {
    // The connection, the tool and the arguments whole, as plain text (ADR-0017). Pretty-printed when that fits one
    // message; otherwise as compact JSON, which always does (at most 3,000 characters): never cut.
    const { lead, fields, text } = mcpActionText(item.action.mcp);
    const message = (args: string) => [item.title, lead, ...fields.map(({ label, value }) => `${label}: ${value}`), "Arguments:", args].join("\n");
    const pretty = message(text ?? "{}");
    return [...pretty].length <= MAX_MESSAGE_LENGTH ? pretty : message(JSON.stringify(item.action.mcp.arguments));
  }
  if (item.kind === "AssistantAction") {
    const { kind, target, body } = item.action;
    const lead = `The Assistant would ${kind} this (${target}). Nothing happens unless you approve.`;
    return [item.title, lead, ...(body === "" ? [] : ["", body])].join("\n");
  }
  const { request, targetRepo, targetRepos, reason } = item.suggestion;
  return [
    item.title,
    `Request: ${request}`,
    targetRepos === undefined ? `Target Repo: ${targetRepo || "none named; open the Inbox to give one"}` : `Target Repos: ${targetRepos.join(", ")}`,
    ...(reason === "" ? [] : [`Why: ${reason}`]),
    "No Order starts unless you approve. Only the request and the Target Repo reach the factory.",
  ].join("\n");
}

/** What a decided proposal reads as, buttons gone: what it was, and what came of it where. */
export function renderDecidedProposal(item: ProposalItem): string {
  const summary = resolutionSummary(item);
  return summary === undefined ? item.title : `${item.title}\n${summary.outcome}. ${summary.where}.`;
}

/** The `callback_data` of a decision button: the decision and the item's id, within Telegram's 64 bytes. */
export function decisionData(decision: InboxDecision, itemId: string): string {
  return `${decision}:${itemId}`;
}

/** A button's decision and item, if its data is one of the bot's. */
export function parseDecisionData(data: string | undefined): { decision: InboxDecision; itemId: string } | undefined {
  const match = /^(approve|reject):([\w-]{1,56})$/.exec(data ?? "");
  return match === null ? undefined : { decision: match[1] as InboxDecision, itemId: match[2]! };
}

/** The proposal's two buttons, in the words every Surface uses ("Approve" and "Reject", "Start Order" and "Dismiss"). */
export function proposalKeyboard(item: ProposalItem): TelegramKeyboard {
  const labels = decisionLabels(item);
  return {
    inline_keyboard: [
      [
        { text: labels.approve, callback_data: decisionData("approve", item.id) },
        { text: labels.reject, callback_data: decisionData("reject", item.id) },
      ],
    ],
  };
}

/** A schedule's run starting, in the chat it was made in. */
export function renderScheduledTaskStarted(text: string, schedule: ScheduleView | undefined, late: boolean): string {
  const started = `Running ${schedule ? `schedule #${schedule.number}` : "a schedule"}: ${text}`;
  return late ? `${started}\n(Late: it was missed while the factory was off.)` : started;
}

/** Every schedule, with its next run and last result, and how to change one. */
export function renderSchedules(schedules: readonly ScheduleView[], tasks: readonly AssistantTaskView[]): string {
  if (schedules.length === 0) {
    return 'No schedules yet. Send "schedule every monday 8:00 …" or "schedule tomorrow at 9 …" to make one; it waits for your approval.';
  }
  const first = schedules[0]!.number;
  return [
    "Schedules",
    ...schedules.flatMap((schedule) => [
      `#${schedule.number} ${scheduleWhen(schedule)}: ${schedule.text}`,
      `    ${scheduleNextRun(schedule)} · ${scheduleLastResult(schedule, tasks)}`,
    ]),
    `"schedule pause ${first}", "schedule resume ${first}" or "schedule delete ${first}" changes one.`,
  ].join("\n");
}

const SCHEDULE_CHANGED: Readonly<Record<ScheduleChange, string>> = { pause: "Paused", resume: "Resumed", delete: "Deleted" };

export function renderScheduleChanged(change: ScheduleChange, schedule: ScheduleView): string {
  return `${SCHEDULE_CHANGED[change]} schedule #${schedule.number}: ${schedule.text}`;
}

export function renderScheduleChangeRefusal(name: string, error: string): string {
  return `Couldn't change schedule #${name}: ${error}`;
}

/** `watches`: every watch, as plain text (spec #262), each line shortened as needed so the whole list fits one message. */
export function renderWatches(watches: readonly WatchView[]): string {
  const room = lineRoom(watches.length, characters(watchesHeading(watches.length)) + characters(WATCHES_LIST_END) + 2);
  return watchesText(watches, (line) => ellipsized(line, room));
}

export function renderWatchChanged(change: WatchChange, watch: WatchView): string {
  return watchChangedText(change, watch);
}

export function renderWatchChangeRefusal(name: string, error: string): string {
  return `Couldn't change watch #${name}: ${error}`;
}

export function renderWatchRefusal(error: string): string {
  return `Couldn't make that watch: ${error}`;
}

export function renderScheduleRefusal(error: string): string {
  return `Couldn't schedule that: ${error}`;
}
