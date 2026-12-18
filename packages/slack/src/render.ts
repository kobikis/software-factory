import {
  agentModeLines,
  assistantTaskFactoryLines,
  type RunningAgentMode,
  type AssistantMemoryPage,
  MEMORY_EXTERNAL_LABEL,
  memoryEntrySource,
  memoryEntryTitle,
  memoryPageSummary,
  type AssistantNotice,
  type AssistantApprovalView,
  type AssistantGitHubWrite,
  type AssistantTaskView,
  skillListings,
  skillsUsedText,
  SKILL_LIBRARY_READ_ONLY,
  SETTINGS_PAGES,
  CONNECTION_SETTINGS_PAGES,
  CONNECTION_TITLES,
  listed,
  type SettingsPageName,
  type SkillLibraryView,
  type SkillListing,
  choiceText,
  createRepoText,
  claudeAccountText,
  inboxItemSubject,
  rejectionConfirmation,
  runActivityLine,
  runFailedRetryText,
  githubActionText,
  mcpActionText,
  isGitHubLink,
  SETTLED_APPROVAL_WORDS,
  type SettledApprovalStatus,
  unknownSenderText,
  deliveredBranchText,
  mergeGateDeliveredText,
  decisionLabels,
  INBOX_OUTCOME_WORDS,
  MERGE_GATE_RETURN_LABELS,
  INBOX_RESOLUTION,
  offersConflictResolution,
  offersReject,
  RESOLVE_CONFLICT_LABEL,
  repeatedFailureText,
  rejectIsAWayOn,
  sandboxBuildFailedText,
  sandboxDockerfileOldFormText,
  SANDBOX_IMAGES_DOCS_URL,
  SHORT_FORM_DOCKERFILE_EXAMPLE,
  isAimedLesson,
  isAnswerItem,
  isDeliveredItem,
  lessonChangeNote,
  lessonTags,
  lessonTagsText,
  ORIGIN_NAMES,
  plural,
  rejectionComment,
  rejectionPrompt,
  changeSizeText,
  mergeGateChangeSize,
  INBOX_DECISION_LABELS,
  type DecisionItemKind,
  tokenCount,
  usd,
  capEstimateText,
  type ConversationMessage,
  type ProposedRepoDecision,
  type DeliveredBranch,
  type FactoryStatus,
  type InboxDecision,
  type InboxItem,
  type InboxItemKind,
  type InboxResolution,
  type InboxText,
  type MergeGateItem,
  type MergeGateReturn,
  type OrderPhase,
  type OrderView,
  type Settings,
  connectionSummary,
  type ConnectionView,
  latestAssistantActivity,
  type AssistantAccessEntry,
  scheduleLastResult,
  scheduleNextRun,
  scheduleWhen,
  type ScheduleView,
  type ScheduleChange,
  describeWatchSource,
  describeWatchThen,
  watchChangedText,
  watchesText,
  type WatchChange,
  type WatchView,
} from "@software-factory/foreman";
import type { types } from "@slack/bolt";
import type { SlackBlock, SlackModal } from "./slack-api.ts";
import { richText, richTextBlocks, richTextElements } from "./rich-text.ts";

/** Slack mrkdwn treats these three characters as control characters. */
export function escapeMrkdwn(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Undoes the escaping Slack applies to the text of incoming messages. */
export function unescapeMrkdwn(text: string): string {
  return text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

/** The Order's Target Repos; when the owner typed a folder path, the path and what it resolved to. */
function targetRepoLabel(order: Pick<OrderView, "targetRepo" | "targetRepos" | "localPath">): string {
  const repo = `\`${escapeMrkdwn(order.targetRepo)}\``;
  const first = order.localPath ? `\`${escapeMrkdwn(order.localPath)}\` → ${repo}` : repo;
  return [first, ...order.targetRepos.slice(1).map((other) => `\`${escapeMrkdwn(other)}\``)].join(", ");
}

export function renderOrderStarted(order: OrderView): string {
  return `Order started: *${escapeMrkdwn(order.request)}* on ${targetRepoLabel(order)}. Phase: ${order.phase}.`;
}

export function renderStatus(status: FactoryStatus): string {
  const waiting = `*Inbox:* ${status.inboxCount} ${status.inboxCount === 1 ? "item" : "items"} waiting on you`;
  // What holds new Runs, as the UI's sidebar says it; nothing when they may start.
  const inbox = status.newRuns.state === "Open" ? waiting : `${waiting}\n*New Runs:* ${status.newRuns.text}`;
  if (status.openOrdersByPhase.length === 0) return `No open Orders.\n${inbox}`;
  const phases = status.openOrdersByPhase.flatMap(({ phase, orders }) => [
    `*${phaseLabel(phase)}* (${orders.length})`,
    ...orders.map((order) => `• ${escapeMrkdwn(order.request)} (${targetRepoLabel(order)})`),
  ]);
  return ["*Open Orders*", ...phases, inbox].join("\n");
}

/** "SpecGate" reads as "Spec Gate". */
function phaseLabel(phase: OrderPhase): string {
  return phase.replace(/([a-z])([A-Z])/g, "$1 $2");
}

export function renderRefusal(error: string): string {
  return `Couldn't start that Order: ${escapeMrkdwn(error)}\nMention me with a request and \`repo:owner/name\`, or a folder under FACTORY_LOCAL_REPOS_ROOT such as \`repo:~/path/to/repo\`.`;
}

export function renderAnswerRefusal(error: string): string {
  return `Couldn't take that answer: ${escapeMrkdwn(error)}`;
}

export function renderAbandonRefusal(error: string): string {
  return `Couldn't abandon: ${escapeMrkdwn(error)}`;
}

export const ASSISTANT_WORKING = "Asked the Assistant. It's working on it.";

/** What the thread hears when `assistant memory` or `assistant activity` is asked in a channel: the answer itself goes to the owner's DM. */
export const ANSWERED_BY_DM = "I've sent you that in a DM: what the Assistant read and remembers is for your eyes only.";

/** The reply to a message with files while the Slack app lacks files:read (installed before the manifest gained it): no note is saved and no Task starts. */
export const SLACK_FILES_SCOPE_MISSING =
  "I can't read files until the Slack app is reinstalled with the files:read scope. Add files:read to the app's Bot Token Scopes (the factory's Slack card links to it), reinstall the app, then send the files again.";

/** The reply to a `note` message: the factory saved it, without the Assistant. */
export function renderSavedNote(title: string): string {
  return `Saved note: ${title}`;
}

/** What the bot says to whoever claimed the factory from Slack with the Slack card's code. */
export const OWNERSHIP_CLAIMED = "You're now this factory's owner.";

/**
 * What the bot says to every claim that didn't work: a wrong, expired or used
 * code, a claim outside a DM, or none in progress. The same words each time,
 * so they say nothing about the claim.
 */
export const OWNERSHIP_CLAIM_REFUSED =
  "That claim didn't work. To claim this factory, start a claim on the Slack card in General settings, then DM me the one-time code it shows.";

/**
 * What the Slack Surface says to someone other than the owner, by what they
 * tried: neutral, naming no one and showing nothing of the owner's.
 */
export const OWNER_ONLY_REPLIES = {
  assistant: "Only this factory's owner can ask the Assistant.",
  change: "Only this factory's owner can change the factory from Slack.",
  read: "Only this factory's owner can ask that here. The factory channel shows it to anyone in it.",
} as const;

/** Why Slack refuses everything that would change something while no owner is set, and where to set one. */
export function renderNoOwner(uiUrl?: string): string {
  const hint =
    "Slack can't ask the Assistant or change the factory until the factory knows who its owner is. Set your Slack member ID on the Slack card in General settings, or SLACK_OWNER_USER_ID in the env file.";
  return uiUrl === undefined ? hint : `${hint}\n<${uiUrl.replace(/\/$/, "")}${SETTINGS_PAGES.general.path}|Open ${SETTINGS_PAGES.general.title}>`;
}

export function renderAssistantRefusal(error: string): string {
  return `Couldn't ask the Assistant: ${escapeMrkdwn(error)}\nMention me with \`ask\` and what you want to know.`;
}

/** How much of each memory `assistant memory` shows. */
const MEMORY_PREVIEW_CHARS = 200;

/**
 * `assistant memory`: the newest things the Assistant remembers, each with
 * the Task it came from and the "from external content" mark, and where to
 * forget them.
 */
export function renderAssistantMemory(page: AssistantMemoryPage, tasks: readonly AssistantTaskView[], uiUrl?: string): string {
  const where = uiUrl === undefined ? "the Assistant page's Memory tab" : `<${uiUrl.replace(/\/$/, "")}/assistant?tab=memory|the Assistant page's Memory tab>`;
  const lines = page.entries.flatMap((entry) => {
    const content = entry.content.replace(/\s+/g, " ").trim();
    const preview = content.length > MEMORY_PREVIEW_CHARS ? `${content.slice(0, MEMORY_PREVIEW_CHARS - 1)}…` : content;
    return [
      `• *${entry.at.slice(0, 10)}* _${escapeMrkdwn(memoryEntryTitle(entry))}_${entry.external ? ` · ${MEMORY_EXTERNAL_LABEL}` : ""}`,
      `      ${entry.failed ? "Failed: " : ""}${escapeMrkdwn(preview)}`,
      `      ${escapeMrkdwn(memoryEntrySource(entry, tasks))}`,
    ];
  });
  return ["*What the Assistant remembers*", memoryPageSummary(page), ...lines, `_Forget on ${where}._`].join("\n");
}

export function renderAssistantMemoryRefusal(error: string): string {
  return `Couldn't read the Assistant's memory: ${escapeMrkdwn(error)}`;
}

/** The lines under a Task's answer: each MCP connection it skipped and the factory's lines (assistant-factory-lines.ts), its Cost and the Skills it used. */
function assistantTaskFooter(task: AssistantTaskView): string[] {
  return [
    ...assistantTaskFactoryLines(task).map((line) => `_${escapeMrkdwn(line)}_`),
    ...(task.status !== "Failed" && task.cost ? [`_Cost: ${usd(task.cost.estimatedUsd)} · ${tokenCount(task.cost)}_`] : []),
    ...(task.skillsUsed === undefined ? [] : [`_Skills used: ${escapeMrkdwn(skillsUsedText(task.skillsUsed))}_`]),
  ];
}

/** The Assistant's answer to a Task, or why it couldn't do it, as it reads in the Task's thread. */
export function renderAssistantTaskEnded(task: AssistantTaskView): string {
  const footer = assistantTaskFooter(task);
  if (task.status === "Failed") return [`The Assistant couldn't do that: ${escapeMrkdwn(task.failure ?? "")}`, ...footer].join("\n");
  return [`*Assistant:* ${escapeMrkdwn(task.result ?? "")}`, ...footer].join("\n");
}

/**
 * The Assistant's answer as a Slack message: the answer is the Markdown the
 * Assistant wrote, so its headings, lists, links and code read as rich text.
 */
export function renderAssistantTaskEndedMessage(task: AssistantTaskView): { text: string; blocks: SlackBlock[] } {
  const text = renderAssistantTaskEnded(task);
  if (task.status === "Failed") return { text, blocks: [richText(text)] };
  // The answer's first table is a table block, so the answer may be rich text, a table, then rich text.
  const blocks: SlackBlock[] = richTextBlocks(task.result ?? "", "markdown");
  const label = { type: "text" as const, text: "Assistant: ", style: { bold: true } };
  const opening = blocks[0]!.type === "rich_text" ? blocks[0]!.elements : undefined;
  const first = opening?.[0];
  if (opening !== undefined && first?.type === "rich_text_section") opening[0] = { ...first, elements: [label, ...first.elements] };
  else if (opening !== undefined) opening.unshift({ type: "rich_text_section", elements: [{ ...label, text: "Assistant:" }] });
  else blocks.unshift({ type: "rich_text", elements: [{ type: "rich_text_section", elements: [{ ...label, text: "Assistant:" }] }] });
  // The factory's lines, built from the Task, never picked out of the answer's text.
  const footer = assistantTaskFooter(task);
  if (footer.length > 0) {
    const last = blocks.at(-1)!;
    if (last.type === "rich_text") last.elements.push(...richTextElements(footer.join("\n")));
    else blocks.push(richText(footer.join("\n")));
  }
  return { text, blocks };
}

/** A Settings page: linked by its title when the UI's address is known, else its path. */
function settingsPageLink(page: SettingsPageName, uiUrl: string | undefined): string {
  const { path, title } = SETTINGS_PAGES[page];
  return uiUrl === undefined ? `\`${path}\`` : `<${uiUrl.replace(/\/$/, "")}${path}|${title}>`;
}

/**
 * `skills`: the Skill Library, read-only, under a heading for each library:
 * each Factory skill's name, which factory agents it's for, whether it's
 * enabled and its version; each Assistant skill's name, whether it's enabled
 * and its version; then the Built-in skills, marked. Only each library's
 * settings page (Factory settings, Assistant settings) changes it.
 */
export function renderSkills(view: SkillLibraryView, uiUrl?: string): string {
  const { factory, assistant, builtIns } = skillListings(view);
  const line = (skill: SkillListing, builtIn = false) =>
    `• \`${skill.name}\`${builtIn ? " · Built-in" : ""}${skill.who === undefined ? "" : ` · ${escapeMrkdwn(skill.who)}`} · ${skill.state}${builtIn ? "" : ` · ${skill.version}`}`;
  return [
    "*Skill Library*",
    "",
    "*Factory skills* (they reach factory Runs)",
    ...(factory.length === 0 ? ["None yet."] : factory.map((skill) => line(skill))),
    "",
    "*Assistant skills* (they reach Assistant Tasks)",
    ...(assistant.length === 0 ? ["None yet."] : assistant.map((skill) => line(skill))),
    "",
    "*Built-in skills* (Factory skills that come with the sandbox image)",
    ...builtIns.map((skill) => line(skill, true)),
    `Add, change or remove Factory skills on ${settingsPageLink("factory", uiUrl)} and Assistant skills on ${settingsPageLink("assistant", uiUrl)} in the factory UI.`,
  ].join("\n");
}

/** Someone asked Slack to change the Skill Library, which only its settings pages do. */
export function renderSkillChangeRefusal(uiUrl?: string): string {
  const link = uiUrl === undefined ? [] : [`Open ${settingsPageLink("factory", uiUrl)} or ${settingsPageLink("assistant", uiUrl)}`];
  return [`${SKILL_LIBRARY_READ_ONLY} \`skills\` lists it here.`, ...link].join("\n");
}

export function renderSkillsRefusal(error: string): string {
  return `Couldn't read the Skill Library: ${escapeMrkdwn(error)}`;
}

/** The Assistant's digest, urgent news or one-off notice, as it reads in the factory channel. */
export function renderAssistantNotice(notice: AssistantNotice): string {
  const text = escapeMrkdwn(notice.text);
  if (notice.kind === "Digest") return `*Assistant digest*\n${text}`;
  return notice.kind === "Urgent" ? `:rotating_light: *Assistant:* ${text}` : `*Assistant:* ${text}`;
}

/**
 * `assistant activity`: the latest lookups the Assistant made, newest first,
 * each with what it was for, in the same words as the UI's Activity tab
 * (ADR-0005), and a link to all of it there. Never what a lookup read.
 */
export function renderAssistantActivity(entries: readonly AssistantAccessEntry[], tasks: readonly AssistantTaskView[], uiUrl?: string): string {
  // "What the Assistant read, in the factory UI", linked when the UI's address is known.
  const link = (label: string) =>
    uiUrl === undefined ? `${label} on the Assistant page's Activity tab in the factory UI` : `<${uiUrl.replace(/\/$/, "")}/assistant?tab=activity|${label}, in the factory UI>`;
  if (entries.length === 0) return `The Assistant hasn't looked anything up in the last 30 days.\n${link("What the Assistant read")}`;
  const latest = latestAssistantActivity(entries, tasks);
  return [
    `*What the Assistant read*, latest ${latest.length} of ${entries.length}:`,
    ...latest.map(
      ({ entry, title, line }) =>
        `• <!date^${Math.floor(Date.parse(entry.at) / 1000)}^{date_short_pretty} {time}|${entry.at}> · ${escapeMrkdwn(title)} · ${escapeMrkdwn(line)}`,
    ),
    link("All of it, by Task"),
  ].join("\n");
}

export function renderAssistantActivityRefusal(error: string): string {
  return `Couldn't read what the Assistant read: ${escapeMrkdwn(error)}`;
}

/** A schedule's run starting, in the thread or DM it was made in. */
export function renderScheduledTaskStarted(task: AssistantTaskView, schedule: ScheduleView | undefined): string {
  const started = `Running ${schedule ? `schedule #${schedule.number}` : "a schedule"}: ${escapeMrkdwn(task.text)}`;
  return task.late ? `${started}\n_Late: it was missed while the factory was off._` : started;
}

/** Every schedule, with its next run and last result, and how to change one. */
export function renderSchedules(schedules: readonly ScheduleView[], tasks: readonly AssistantTaskView[]): string {
  if (schedules.length === 0) {
    return "No schedules yet. Mention me with `schedule every monday 8:00 …` or `schedule tomorrow at 9 …` to make one; it waits for your approval in the Inbox.";
  }
  const first = schedules[0]!.number;
  return [
    "*Schedules*",
    ...schedules.flatMap((schedule) => [
      `*#${schedule.number}* ${escapeMrkdwn(scheduleWhen(schedule))}: ${escapeMrkdwn(schedule.text)}`,
      `      ${escapeMrkdwn(scheduleNextRun(schedule))} · ${escapeMrkdwn(scheduleLastResult(schedule, tasks))}`,
    ]),
    `_\`schedule pause ${first}\`, \`schedule resume ${first}\` or \`schedule delete ${first}\` changes one._`,
  ].join("\n");
}

const SCHEDULE_CHANGED: Readonly<Record<ScheduleChange, string>> = { pause: "Paused", resume: "Resumed", delete: "Deleted" };

/** A schedule the owner paused, resumed or deleted from Slack. */
export function renderScheduleChanged(change: ScheduleChange, schedule: ScheduleView): string {
  return `${SCHEDULE_CHANGED[change]} schedule #${schedule.number}: ${escapeMrkdwn(schedule.text)}`;
}

/** `watches`: every watch, where it looks, what it does and where it stands (spec #262). Item titles are untrusted: escaped, as text. */
export function renderWatches(watches: readonly WatchView[]): string {
  return escapeMrkdwn(watchesText(watches));
}

/** A watch the owner paused, resumed or deleted from Slack. */
export function renderWatchChanged(change: WatchChange, watch: WatchView): string {
  return escapeMrkdwn(watchChangedText(change, watch));
}

/** Why a watch couldn't be made or changed: the expected forms, for words the factory couldn't read. */
export function renderWatchRefusal(error: string): string {
  return `Couldn't make that watch: ${escapeMrkdwn(error)}`;
}

export function renderWatchChangeRefusal(name: string, error: string): string {
  return `Couldn't change watch #${escapeMrkdwn(name)}: ${escapeMrkdwn(error)}`;
}

export function renderScheduleChangeRefusal(name: string, error: string): string {
  return `Couldn't change schedule #${escapeMrkdwn(name)}: ${escapeMrkdwn(error)}`;
}

export function renderScheduleRefusal(error: string): string {
  return `Couldn't schedule that: ${escapeMrkdwn(error)}`;
}

export const ABANDON_OUTSIDE_THREAD = "To abandon an Order, mention me with `abandon` in that Order's thread.";

export const CAP_OUTSIDE_THREAD = "To set an Order's cap, mention me with `cap $<amount>` in that Order's thread.";

export function renderCapSet(capUsd: number): string {
  return `This Order's cap is now ${usd(capUsd)}.`;
}

export function renderCapRefusal(error: string): string {
  return `Couldn't set the cap: ${escapeMrkdwn(error)}`;
}

/**
 * The current Settings and each connection's state, read-only: both are
 * changed in the UI, and connecting is UI-only (ADR-0005). The agent mode
 * and sandbox image show what the factory uses from its next start (the env
 * file's where it sets them), and whether it still needs a restart for them.
 */
export function renderSettings(settings: Settings, uiUrl?: string, connections: readonly ConnectionView[] = [], running?: RunningAgentMode): string {
  const hours = settings.codingHours;
  const link = (path: string, label: string) =>
    uiUrl === undefined ? `\`${path}\` in the factory UI` : `<${uiUrl.replace(/\/$/, "")}${path}|${label} in the factory UI>`;
  const where = link(SETTINGS_PAGES.factory.path, SETTINGS_PAGES.factory.title);
  return [
    "*Settings*",
    `Run budget: ${usd(settings.runBudgetUsd)}`,
    `Order cap: ${usd(settings.orderCapUsd)}`,
    `Monthly ceiling: ${usd(settings.monthlyCeilingUsd)}`,
    `Run limit: ${settings.maxConcurrentRuns}`,
    `Open Orders per Target Repo: ${settings.maxOpenOrdersPerRepo}`,
    `A lesson becomes a Diff check rule after ${plural(settings.promoteAfter, "recurrence")}`,
    `Models: ${Object.entries(settings.models)
      .map(([role, model]) => `${role} ${escapeMrkdwn(model)}`)
      .join(", ")}`,
    `Coding Hours: ${hours.days.join(", ")} ${hours.start}–${hours.end} (${escapeMrkdwn(hours.timeZone)})`,
    ...agentModeLines(settings, running).map(escapeMrkdwn),
    `Change them in ${where}.`,
    ...(connections.length === 0
      ? []
      : [
          "",
          "*Connections*",
          ...connections.map((connection) => escapeMrkdwn(connectionSummary(connection))),
          `Connect or disconnect them in the factory UI: ${connectionPages(connections, uiUrl)}.`,
        ]),
  ].join("\n");
}

/** "Claude for the factory on Factory settings; Slack and Telegram on General settings": where each connection's card is. */
function connectionPages(connections: readonly ConnectionView[], uiUrl: string | undefined): string {
  return (Object.keys(SETTINGS_PAGES) as SettingsPageName[])
    .map((page) => [page, connections.filter((connection) => CONNECTION_SETTINGS_PAGES[connection.name] === page)] as const)
    .filter(([, on]) => on.length > 0)
    .map(([page, on]) => `${listed(on.map((connection) => CONNECTION_TITLES[connection.name].replace(/^The /, "the ")))} on ${settingsPageLink(page, uiUrl)}`)
    .join("; ");
}

/** What the owner says in a grilling reply to accept or decline the round's proposed Target Repo. */
export const ACCEPT_REPO = "accept repo";
export const DECLINE_REPO = "decline repo";

/** The owner's decision on a proposed Target Repo in a thread reply: one of the two phrases, anywhere, in any case. Neither or both decide nothing. */
export function proposedRepoDecision(reply: string): ProposedRepoDecision | undefined {
  const accept = /\baccept\s+repo\b/i.test(reply);
  const decline = /\bdecline\s+repo\b/i.test(reply);
  if (accept === decline) return undefined;
  return accept ? "accept" : "decline";
}

/** One conversation message as it reads in the Order's thread. */
export function renderMessage(message: ConversationMessage): string {
  const text = escapeMrkdwn(message.text);
  if (message.round) {
    const proposed = message.round.proposedRepo;
    return [
      `*Grilling round ${message.round.number}*`,
      ...(text === "" ? [] : [text]),
      ...message.round.questions.flatMap((question) => [
        `*${question.number}.* ${escapeMrkdwn(question.question)}`,
        ...(question.recommendedAnswer === undefined
          ? []
          : [`      _Recommended:_ ${escapeMrkdwn(question.recommendedAnswer)}`]),
      ]),
      ...(proposed === undefined
        ? ["_Reply in this thread to answer, e.g. “1 yes, 2 no”._"]
        : [
            `*Proposed Target Repo:* ${escapeMrkdwn(proposed.targetRepo)}${proposed.reason === undefined ? "" : `: ${escapeMrkdwn(proposed.reason)}`}`,
            `_Reply in this thread to answer, e.g. “1 yes, 2 no”, and say “${ACCEPT_REPO}” or “${DECLINE_REPO}” for the proposed repo._`,
          ]),
    ].join("\n");
  }
  switch (message.author) {
    case "PM":
      return `*PM:* ${text}`;
    case "Owner":
      return message.from ? `*Owner (via ${ORIGIN_NAMES[message.from]}):* ${text}` : `*Owner:* ${text}`;
    case "Factory":
      return text;
  }
}

/** The action ids of the buttons on an open Inbox item. */
export const APPROVE_ACTION = "inbox_approve";
export const REJECT_ACTION = "inbox_reject";
export const ANSWER_ACTION = "inbox_answer";
/** The callback id of the modal that takes the answer to a Question. */
export const ANSWER_MODAL = "inbox_answer";
/** The block and action id of the answer field in the answer modal. */
export const ANSWER_INPUT = "answer";
/** The button on an Order suggestion that opens the rewrite modal, and that modal's callback id. */
export const REWRITE_ACTION = "inbox_rewrite";
/** The button on a Ticket stopped on a repeated conflict that starts one more conflict pass ("Resolve the conflict"). */
export const RESOLVE_CONFLICT_ACTION = "inbox_resolve_conflict";
export const REWRITE_MODAL = "inbox_rewrite";
/** The block and action ids of the rewrite modal's request and Target Repo fields. */
export const REWRITE_REQUEST = "request";
export const REWRITE_TARGET_REPO = "target_repo";
/** The callback id of the modal that asks for a rejection's comment. */
export const REJECT_MODAL = "inbox_reject";
/** The block and action id of the comment field in the reject modal. */
export const REJECT_COMMENT = "comment";
/** The block and action id of the merge Gate reject modal's choice: back to Building or to Grilling. */
export const REJECT_BACK_TO = "back_to";

/** Slack caps a section's text at 3000 characters. */
const SECTION_LIMIT = 2900;
/** At most this much of a spec Gate's merge order goes above the spec, so the spec still shows. */
const MERGE_ORDER_LIMIT = 1000;

function truncate(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;
}

/** A text's blocks: its rich text, and its first table as a table block. */
function section(text: string): SlackBlock[] {
  return richTextBlocks(text);
}


/** The headline every Slack message about an Inbox item starts with. */
function inboxHeadline(item: InboxItem): string {
  switch (item.kind) {
    case "SpecGate":
      return `*Inbox:* ${escapeMrkdwn(item.title)} (Ticket #${escapeMrkdwn(item.spec.ticketId)})`;
    case "BrainChange":
    case "Question":
    case "SeamCheck":
    case "VerifyingEscalation":
    case "VerifierFailed":
    case "RunFailed":
    case "Onboarding":
    case "OrderCap":
    case "MonthlyCeiling":
    case "CredentialRequest":
    case "FailedTicket":
    case "MergeGate":
    case "PlanLimit":
    case "ClaudeAccount":
    case "AssistantAction":
    case "OrderSuggestion":
    case "AssistantSkill":
    case "CreateRepo":
    case "DeliveryRefused":
    case "PostMergeChecks":
    case "SandboxGatewayDown":
    case "SandboxBuildFailed":
    case "SandboxDockerfileOldForm":
    case "Schedule":
    case "Watch":
    case "UnknownSender":
      return `*Inbox:* ${escapeMrkdwn(item.title)}`;
  }
}

function inboxDetail(item: InboxItem): string {
  switch (item.kind) {
    case "SpecGate": {
      // Approve here sets no ceiling: the cap follows the estimate (the web Inbox takes one).
      const repos = item.targetRepos === undefined ? "" : `_Target Repos: ${escapeMrkdwn(item.targetRepos.join(", "))}_\n\n`;
      const mergeOrder = item.mergeOrder === undefined ? "" : `*Merge order*\n${escapeMrkdwn(truncate(item.mergeOrder, MERGE_ORDER_LIMIT))}\n\n`;
      const estimate = item.estimate === undefined ? "" : `_${escapeMrkdwn(capEstimateText(item.estimate))}_\n\n`;
      const lead = repos + mergeOrder + estimate;
      return lead + escapeMrkdwn(truncate(item.spec.body, SECTION_LIMIT - lead.length));
    }
    case "Onboarding": {
      const lead = !item.pullRequest
        ? "The Onboarding Run found nothing to change. Approving records the repo as onboarded."
        : item.pullRequest.delivered
          ? "The branch adds the skills config, the sandbox image definition, the agent map and the Run Recipe."
          : `<${item.pullRequest.url}|PR #${escapeMrkdwn(item.pullRequest.number)}> adds the skills config, the sandbox image definition, the agent map and the Run Recipe. Approving merges it.`;
      return truncate(item.summary === "" ? lead : `${lead}\n\n${escapeMrkdwn(item.summary)}`, SECTION_LIMIT);
    }
    case "BrainChange": {
      const { proposal, proposedBy } = item;
      const repoLesson = proposal.kind === "lesson" && proposal.scope === "repo";
      const destination = repoLesson
        ? `the Target Repo: approving opens a pull request adding it to ${proposal.path ? `\`${escapeMrkdwn(proposal.path)}\`` : "its agent instructions"}`
        : "the Brain";
      const lines = [`_Proposed by the ${escapeMrkdwn(proposedBy.role.toUpperCase())} Run for ${destination}._`];
      if (proposal.kind === "decision" && proposal.corrects) lines.push(`Corrects \`${escapeMrkdwn(proposal.corrects)}\`.`);
      if (isAimedLesson(proposal)) lines.push(escapeMrkdwn(lessonTagsText(lessonTags(proposal))));
      const note = lessonChangeNote(proposal);
      if (note !== undefined) lines.push(escapeMrkdwn(note));
      // A change to a page that exists shows what it adds and removes there, as the UI's diff does; a new page, its text.
      const changed = item.diff?.lines.some((line) => line.kind !== "added") ? item.diff : undefined;
      if (changed) {
        const edits = changed.lines
          .filter((line) => line.kind !== "same" && line.text.trim() !== "")
          .map((line) => `${line.kind === "added" ? "+" : "−"} ${escapeMrkdwn(line.text)}`);
        lines.push("", `Changes to \`${escapeMrkdwn(changed.path)}\`:`, `\`\`\`${edits.join("\n")}\`\`\``);
      } else {
        lines.push("", escapeMrkdwn(proposal.text));
      }
      return truncate(lines.join("\n"), SECTION_LIMIT);
    }
    case "OrderCap":
      return `Cost ${usd(item.costUsd)} of its ${usd(item.capUsd)} cap.`;
    case "MonthlyCeiling":
      return `Cost ${usd(item.costUsd)} this month (${item.month}). Running Runs finish; no new Run starts until you continue, the month ends, or the ceiling is raised.`;
    case "PlanLimit":
      return `_${escapeMrkdwn(item.message)}_\nThe paused Orders resume on their own at <!date^${Math.floor(Date.parse(item.resetsAt) / 1000)}^{date_short_pretty} {time}|${item.resetsAt}>${item.resetKnown ? "" : " (a guess: the agent didn't say when the limit resets)"}.`;
    case "ClaudeAccount":
      return truncate(`_${escapeMrkdwn(item.message)}_\n${mrkdwnOf(claudeAccountText(item.refusal))}`, SECTION_LIMIT);
    case "Question":
    case "SeamCheck": {
      const lines = [
        ...(item.preamble === undefined ? [] : [escapeMrkdwn(item.preamble)]),
        ...item.questions.flatMap((question, index) => [
          `*${index + 1}.* ${escapeMrkdwn(question.question)}`,
          ...(question.recommendedAnswer === undefined ? [] : [`      _Recommended:_ ${escapeMrkdwn(question.recommendedAnswer)}`]),
        ]),
      ];
      return truncate(lines.join("\n"), SECTION_LIMIT);
    }
    case "VerifyingEscalation":
      return `${item.passed} of ${item.scenarioCount} Holdout Scenarios passed in the last round. Its fix Tickets are filed but not built.`;
    case "VerifierFailed":
      return truncate(
        `The Verifier couldn't judge Verifying round ${item.round} (${item.attempts} failed attempts): ${escapeMrkdwn(item.reason)}`,
        SECTION_LIMIT,
      );
    case "CredentialRequest": {
      const names = item.secrets.map((name) => `\`${escapeMrkdwn(name)}\``).join(", ");
      const lead = `The Run asks for the production values of ${names} from ${escapeMrkdwn(item.targetRepo)}'s secret store. Approving gives them to the Run for this one turn; it must ask again for any later turn. Denying fails the Run.`;
      return truncate(`${lead}\n\n*Why:* ${escapeMrkdwn(item.reason)}`, SECTION_LIMIT);
    }
    case "FailedTicket": {
      const lines = item.attempts.map(({ attempt, reason }) => `*Attempt ${attempt}:* ${escapeMrkdwn(reason)}`);
      const repeated = item.repeated === undefined ? [] : [escapeMrkdwn(repeatedFailureText(item.repeated)), ""];
      return truncate([...repeated, ...lines].join("\n"), SECTION_LIMIT);
    }
    case "MergeGate":
      return truncate(mergeGateDetail(item), SECTION_LIMIT);
    case "AssistantAction": {
      if (item.action.github !== undefined) return githubActionFields(item.action.github);
      if (item.action.mcp !== undefined) return actionFields(mcpActionText(item.action.mcp), "Tool");
      const { kind, target, body } = item.action;
      const lead = `_The Assistant would ${kind} this (${escapeMrkdwn(target)}). Nothing happens unless you approve._`;
      return truncate(body === "" ? lead : `${lead}\n\n${escapeMrkdwn(body)}`, SECTION_LIMIT);
    }
    case "OrderSuggestion": {
      const { request, targetRepo, targetRepos, reason } = item.suggestion;
      return truncate(
        [
          `*Request:* ${escapeMrkdwn(request)}`,
          targetRepos === undefined
            ? `*Target Repo:* ${targetRepo ? `\`${escapeMrkdwn(targetRepo)}\`` : "none named; Rewrite to give one"}`
            : `*Target Repos:* ${targetRepos.map((repo) => `\`${escapeMrkdwn(repo)}\``).join(", ")}`,
          ...(reason === "" ? [] : [`*Why:* ${escapeMrkdwn(reason)}`]),
          "_No Order starts unless you approve. Only the request and the Target Repo reach the factory._",
        ].join("\n"),
        SECTION_LIMIT,
      );
    }
    case "AssistantSkill":
      return truncate(
        [
          `*Skill:* \`${escapeMrkdwn(item.name)}\`: ${escapeMrkdwn(item.description)}`,
          "_The Assistant drafted it; the whole SKILL.md is below, as it would be saved. Nothing reaches Assistant skills unless you approve._",
        ].join("\n"),
        SECTION_LIMIT,
      );
    case "CreateRepo":
      return mrkdwnOf(createRepoText(item.targetRepo));
    case "Schedule":
      return truncate(
        [
          `*Task:* ${escapeMrkdwn(item.text)}`,
          `*When:* ${escapeMrkdwn(scheduleWhen(item))}`,
          `_Asked for in ${ORIGIN_NAMES[item.from]}. It never runs until you approve; nothing the Assistant reads can make a schedule._`,
        ].join("\n"),
        SECTION_LIMIT,
      );
    case "Watch":
      return truncate(
        [
          `*Looks at:* ${escapeMrkdwn(describeWatchSource(item.source))}`,
          `*Then:* ${escapeMrkdwn(describeWatchThen(item.then))}`,
          `_Asked for in ${ORIGIN_NAMES[item.from]}. It's never checked until you approve, and its first check only records what's already there; nothing the Assistant reads can make a watch._`,
        ].join("\n"),
        SECTION_LIMIT,
      );
    case "UnknownSender":
      return mrkdwnOf(unknownSenderText(item));
    case "DeliveryRefused":
      return truncate(
        `Couldn't deliver branch \`${escapeMrkdwn(item.branch)}\` into your folder (${item.tries} ${item.tries === 1 ? "try" : "tries"}): ${escapeMrkdwn(item.reason)}\nThe factory tries again at <!date^${Math.floor(Date.parse(item.nextTryAt) / 1000)}^{time}|${item.nextTryAt}>.`,
        SECTION_LIMIT,
      );
    case "PostMergeChecks":
      return truncate(
        [
          `${link(item.pullRequest.url, `PR #${item.pullRequest.number}`)} merged into \`${escapeMrkdwn(item.targetRepo)}\`'s main, and its Checks there didn't pass.`,
          `*Checks on main:* ${item.checks.length === 0 ? "none read" : item.checks.map((check) => `${link(check.url, check.name)}: ${check.state}`).join(", ")}`,
          `*Waiting:* the merge Gate of ${item.waiting.map((repo) => `\`${escapeMrkdwn(repo)}\``).join(" and ")}`,
        ].join("\n"),
        SECTION_LIMIT,
      );
    case "SandboxGatewayDown":
      return truncate(escapeMrkdwn(item.reason), SECTION_LIMIT);
    case "SandboxBuildFailed":
      return truncate(
        `${escapeMrkdwn(sandboxBuildFailedText(item))}\n*End of the build log:*\n${item.logTail === "" ? "_The build wrote nothing before it stopped._" : codeBlock(item.logTail, SECTION_LIMIT - 400, "end")}`,
        SECTION_LIMIT,
      );
    case "SandboxDockerfileOldForm":
      return truncate(
        `${mrkdwnOf(sandboxDockerfileOldFormText(item))}\n*The short form:*\n${codeBlock(SHORT_FORM_DOCKERFILE_EXAMPLE, SECTION_LIMIT - 1200)}\n${link(SANDBOX_IMAGES_DOCS_URL, "How to write .sandcastle/Dockerfile (docs: Sandbox images)")}`,
        SECTION_LIMIT,
      );
    case "RunFailed": {
      const lines = [`*Why:* ${escapeMrkdwn(item.reason)}`];
      if (item.lastActivity.length > 0) {
        lines.push("*Last activity:*", ...item.lastActivity.map((entry) => `• ${escapeMrkdwn(runActivityLine(entry))}`));
      } else {
        lines.push("_The Run reported no activity before it failed._");
      }
      lines.push(escapeMrkdwn(runFailedRetryText(item.step)));
      return truncate(lines.join("\n"), SECTION_LIMIT);
    }
  }
}

/** Words every Surface shows, in mrkdwn: code parts in backticks. */
function mrkdwnOf(text: InboxText): string {
  return text.map((part) => (typeof part === "string" ? escapeMrkdwn(part) : `\`${escapeMrkdwn(part.code)}\``)).join("");
}

/** A link in mrkdwn, or the bare text when there is no address. */
function link(url: string | undefined, text: string): string {
  return url ? `<${url}|${escapeMrkdwn(text)}>` : escapeMrkdwn(text);
}

function evidenceCount(files: readonly unknown[] | undefined): string {
  const count = files?.length ?? 0;
  return count === 0 ? "" : ` (${count} evidence file${count === 1 ? "" : "s"})`;
}

function hasEvidenceFiles(holdout: MergeGateItem["holdout"]): boolean {
  return (holdout.files?.length ?? 0) > 0 || holdout.results.some((result) => (result.files?.length ?? 0) > 0);
}

/** The merge Gate as the owner decides it: the PR, its Checks, the Holdout evidence and the Cost. */
function mergeGateDetail(item: MergeGateItem): string {
  const { pullRequest, checks, holdout, cost } = item;
  const size = mergeGateChangeSize(item);
  return [
    pullRequest.delivered
      ? mrkdwnOf(mergeGateDeliveredText(pullRequest.delivered))
      : `${link(pullRequest.url, `PR #${pullRequest.number}`)} from the Integration Branch to ${item.targetRepo === undefined ? "main" : `\`${escapeMrkdwn(item.targetRepo)}\`'s main`}.`,
    ...(size ? [`*Change:* ${changeSizeText(size)}`] : []),
    checks.length === 0
      ? "*Checks:* none on this repo."
      : `*Checks:* ${checks.map((check) => `${link(check.url, check.name)}: ${check.state}`).join(", ")}`,
    ...checks.flatMap((check) => (check.reason ? [`_${escapeMrkdwn(check.name)}:_ ${escapeMrkdwn(check.reason)}`] : [])),
    `*Holdout:* ${holdout.passed} of ${holdout.scenarioCount} Holdout Scenarios pass.`,
    ...(holdout.boot
      ? [`*${holdout.boot.passed ? "Booted" : "Didn't boot"}* from the Run Recipe: ${escapeMrkdwn(holdout.boot.evidence)}`]
      : []),
    ...holdout.results.map(
      (result) =>
        `• *${escapeMrkdwn(result.scenarioId)}* ${result.passed ? "passed" : "failed"}: ${escapeMrkdwn(result.evidence)}${evidenceCount(result.files)}`,
    ),
    ...(hasEvidenceFiles(holdout) ? ["Evidence files open from the merge Gate in the factory's Inbox."] : []),
    `*Cost:* ${usd(cost.estimatedUsd)} estimated.`,
  ].join("\n");
}

/** What the owner can do about an open item, and the buttons to do it. */
function inboxActions(item: InboxItem, orders: readonly OrderView[]): { prompt: string; buttons: SlackBlock & { type: "actions" } } {
  const button = (action_id: string, text: string, style?: "primary" | "danger", confirm?: types.ConfirmationDialog) =>
    ({ type: "button", action_id, ...(style && { style }), value: item.id, text: { type: "plain_text", text }, ...(confirm && { confirm }) }) as const;
  const actions = (...elements: ReturnType<typeof button>[]) => ({ type: "actions" as const, block_id: `inbox:${item.id}`, elements });
  const prompt = choiceText(item);
  if (isAnswerItem(item)) return { prompt, buttons: actions(button(ANSWER_ACTION, "Answer", "primary")) };
  const labels = decisionLabels(item);
  if (INBOX_RESOLUTION[item.kind] === "suggestion") {
    return {
      prompt,
      buttons: actions(
        button(APPROVE_ACTION, labels.approve, "primary"),
        button(REWRITE_ACTION, "Rewrite…"),
        button(REJECT_ACTION, labels.reject, "danger"),
      ),
    };
  }
  // Retry only (a failed sandbox base image build): there is nothing to reject.
  if (!offersReject(item)) return { prompt, buttons: actions(button(APPROVE_ACTION, labels.approve, "primary")) };
  // A repo's failed image build or old-form Dockerfile: Use the base image is a way on, not a refusal.
  if (rejectIsAWayOn(item)) return { prompt, buttons: actions(button(APPROVE_ACTION, labels.approve, "primary"), button(REJECT_ACTION, labels.reject)) };
  // Stop on a Claude account hold abandons Orders, so Slack asks first, naming them, as the UI does.
  const confirm = item.kind === "ClaudeAccount" ? rejectConfirmDialog(item, inboxItemSubject(item, orders)) : undefined;
  // A Ticket stopped on a repeated conflict has a third choice: one more conflict pass.
  const resolve = offersConflictResolution(item) ? [button(RESOLVE_CONFLICT_ACTION, RESOLVE_CONFLICT_LABEL)] : [];
  return {
    prompt,
    buttons: actions(button(APPROVE_ACTION, labels.approve, "primary"), ...resolve, button(REJECT_ACTION, labels.reject, "danger", confirm)),
  };
}

/** Slack's own confirmation before a rejection acts: the question every Surface asks (rejectionConfirmation). */
function rejectConfirmDialog(item: InboxItem & { readonly kind: DecisionItemKind }, subject: string): types.ConfirmationDialog {
  const { question, action } = rejectionConfirmation(item, subject);
  return {
    title: { type: "plain_text", text: truncate(action, 100) },
    text: { type: "plain_text", text: truncate(question, 300) },
    confirm: { type: "plain_text", text: action },
    deny: { type: "plain_text", text: "Not now" },
    style: "danger",
  };
}

/** A GitHub action's fields (ADR-0015), every one as it would be posted (the repo as code); its text follows in code blocks. */
function githubActionFields(github: AssistantGitHubWrite): string {
  return actionFields(githubActionText(github), "Repo");
}

/** An action's lead and fields, with the one field that names something exactly (`code`) as code. */
function actionFields({ lead, fields }: { lead: string; fields: readonly { label: string; value: string }[] }, code: string): string {
  return [`_${lead}_`, ...fields.map(({ label, value }) => `*${label}:* ${label === code ? `\`${escapeMrkdwn(value)}\`` : escapeMrkdwn(value)}`)].join("\n");
}

/** How many characters a text's code block may hold before the next block takes over: Slack caps a section at 3000. */
const CODE_CHUNK = 2800;

/**
 * A GitHub action's whole text as Slack code blocks, so none of it is read
 * as formatting, split where a block would pass Slack's limit: joined, they
 * are exactly the text that would be posted.
 */
function githubTextBlocks(github: AssistantGitHubWrite): SlackBlock[] {
  return textBlocks(github.body);
}

/**
 * `body` as Slack code blocks, so none of it is read as formatting, split
 * where a block would pass Slack's limit: joined, they are exactly `body`. A
 * GitHub action's text, or an MCP call's arguments as pretty-printed JSON.
 */
function textBlocks(body: string): SlackBlock[] {
  if (body === "") return [];
  const chunks: string[] = [];
  let chunk = "";
  let size = 0;
  for (const character of body) {
    // What each character becomes in the block: an escape, or a backtick and the zero-width space that may follow it.
    const cost = character === "&" ? 5 : character === "<" || character === ">" ? 4 : character === "`" ? 2 : character.length;
    if (size + cost > CODE_CHUNK) {
      chunks.push(chunk);
      chunk = "";
      size = 0;
    }
    chunk += character;
    size += cost;
  }
  chunks.push(chunk);
  return chunks.flatMap((text) => section(codeBlock(text, CODE_CHUNK + 50)));
}

/** An open Inbox item, with the buttons that resolve it. `orders` names the Orders an item about several holds. */
export function renderInboxItem(item: InboxItem, orders: readonly OrderView[] = []): { text: string; blocks: SlackBlock[] } {
  const headline = inboxHeadline(item);
  const { prompt, buttons } = inboxActions(item, orders);
  return {
    text: `${headline}\n${prompt}`,
    blocks: [
      ...section(headline),
      ...section(inboxDetail(item)),
      ...(item.kind === "AssistantAction" && item.action.github !== undefined ? githubTextBlocks(item.action.github) : []),
      ...(item.kind === "AssistantAction" && item.action.mcp !== undefined ? textBlocks(mcpActionText(item.action.mcp).text ?? "") : []),
      // A proposed Skill's whole SKILL.md, as code blocks, so none of it is read as formatting.
      ...(item.kind === "AssistantSkill" ? textBlocks(item.skill) : []),
      ...(isDeliveredItem(item) ? deliveredBlocks(item.pullRequest.delivered) : []),
      ...(item.kind === "MergeGate" ? checkOutputBlocks(item.checks) : []),
      ...section(`_${prompt}_`),
      buttons,
    ],
  };
}

/**
 * `text` as a Slack code block of at most `limit` characters inside its
 * fences, keeping its start or its end. Backticks in it never close the
 * block early: a zero-width space goes between any two in a row, and at
 * either end next to the fence.
 */
export function codeBlock(text: string, limit: number, keep: "start" | "end" = "start"): string {
  const ZWSP = "​";
  let inner = escapeMrkdwn(text).replace(/`(?=`)/g, `\`${ZWSP}`);
  if (inner.length > limit) inner = keep === "start" ? `${inner.slice(0, limit - 1)}…` : `…${inner.slice(-(limit - 1))}`;
  return `\`\`\`${inner.startsWith("`") ? ZWSP : ""}${inner}${inner.endsWith("`") ? ZWSP : ""}\`\`\``;
}

/** The end of each Check's output, for a Check the factory ran itself (a Local repo's local tests). */
function checkOutputBlocks(checks: MergeGateItem["checks"]): SlackBlock[] {
  return checks.flatMap((check) => {
    if (!check.output) return [];
    return section(`*${escapeMrkdwn(check.name)} output:*\n${codeBlock(check.output, SECTION_LIMIT - 60, "end")}`);
  });
}

/** A Delivered branch as the owner merges it: where it is, the exact command, then its diff stat and as much of the patch as fits. */
function deliveredBlocks(delivered: DeliveredBranch): SlackBlock[] {
  const code = (text: string, limit: number) => codeBlock(text, limit);
  const where = [
    mrkdwnOf(deliveredBranchText(delivered)),
    code(delivered.mergeCommand, 200),
  ].join("\n");
  const stat = delivered.stat === "" ? "No changes." : code(delivered.stat, SECTION_LIMIT - 20);
  const cut = delivered.patchTruncated ? " (cut short)" : "";
  const patch = delivered.patch === "" ? [] : section(`*Patch${cut}:*\n${code(delivered.patch, SECTION_LIMIT - 40)}`);
  return [...section(where), ...section(`*Diff:*\n${stat}`), ...patch];
}

/** A resolved Inbox item: its buttons give way to how it ended. */
export function renderResolvedInboxItem(item: InboxItem & { resolution: InboxResolution }): { text: string; blocks: SlackBlock[] } {
  const headline = inboxHeadline(item);
  const outcome = isDeliveredItem(item) ? renderDeliveredResolution(item.resolution) : renderResolution(item.kind, item.resolution);
  return { text: `${headline}\n${outcome}`, blocks: [...section(headline), ...section(outcome)] };
}

/** How a Delivered branch's item ended: the owner pressed Done, the factory saw the merge, or it was rejected or withdrawn. */
function renderDeliveredResolution(resolution: InboxResolution): string {
  if (resolution.outcome !== "Approved") return renderResolution("MergeGate", resolution);
  return resolution.from === undefined ? "*Merged by you*, seen by the factory." : `*Done* via ${ORIGIN_NAMES[resolution.from]}.`;
}

function renderResolution(kind: InboxItemKind, { outcome, from, comment, backTo }: InboxResolution): string {
  const via = from === undefined ? "by the factory" : `via ${ORIGIN_NAMES[from]}`;
  switch (outcome) {
    case "Approved":
      return `*${kind === "Question" || kind === "SeamCheck" ? "Approved" : INBOX_OUTCOME_WORDS[kind].Approved}* ${via}.`;
    case "Rejected": {
      const rejected = kind === "Question" || kind === "SeamCheck" ? "Rejected" : INBOX_OUTCOME_WORDS[kind].Rejected;
      const word = backTo === undefined ? rejected : `${rejected}, back to ${backTo},`;
      return comment ? `*${word}* ${via}: ${escapeMrkdwn(comment)}` : `*${word}* ${via}.`;
    }
    case "Answered":
      return `*Answered* ${via}: ${escapeMrkdwn(comment ?? "")}`;
    case "Withdrawn":
      return `*Withdrawn:* ${comment ? escapeMrkdwn(comment) : "the Order was abandoned."}`;
  }
}

/** Where a reject modal came from, so the Surface can answer in the same thread. */
export interface RejectContext {
  readonly itemId: string;
  readonly channel?: string;
  readonly threadTs?: string;
}

/**
 * Asks for a rejection's comment, as rejectionComment says: required where it
 * says what to change, optional where it is a note (taking over a failed
 * Ticket, denying credentials). The modal is titled with the kind's reject label.
 */
export function rejectModal(context: RejectContext, kind?: DecisionItemKind): SlackModal {
  const optional = kind !== undefined && rejectionComment(kind) === "optional";
  const option = (value: MergeGateReturn, text: string) => ({ value, text: { type: "plain_text" as const, text } });
  const action = kind === undefined ? "Reject" : INBOX_DECISION_LABELS[kind].reject;
  return {
    type: "modal",
    callback_id: REJECT_MODAL,
    private_metadata: JSON.stringify(context),
    title: { type: "plain_text", text: action },
    submit: { type: "plain_text", text: action },
    close: { type: "plain_text", text: "Cancel" },
    blocks: [
      {
        type: "input",
        block_id: REJECT_COMMENT,
        ...(optional && { optional: true }),
        label: { type: "plain_text", text: kind === undefined ? "What should change?" : rejectionPrompt(kind) },
        element: { type: "plain_text_input", action_id: REJECT_COMMENT, multiline: true },
      },
      ...(kind === "MergeGate"
        ? [
            {
              type: "input" as const,
              block_id: REJECT_BACK_TO,
              label: { type: "plain_text" as const, text: "Where should the Order go?" },
              element: {
                type: "radio_buttons" as const,
                action_id: REJECT_BACK_TO,
                options: [
                  option("Building", MERGE_GATE_RETURN_LABELS.Building),
                  option("Grilling", MERGE_GATE_RETURN_LABELS.Grilling),
                ],
              },
            },
          ]
        : []),
    ],
  };
}

/**
 * Holds an Order suggestion's request and Target Repo for the owner to
 * rewrite. Submitting starts the Order with what the fields hold.
 */
export function rewriteModal(
  context: RejectContext,
  suggestion: { readonly request: string; readonly targetRepo?: string; readonly targetRepos?: readonly string[] },
): SlackModal {
  const field = (id: string, label: string, initial: string | undefined, multiline: boolean) => ({
    type: "input" as const,
    block_id: id,
    label: { type: "plain_text" as const, text: label },
    element: {
      type: "plain_text_input" as const,
      action_id: id,
      multiline,
      // Slack caps an input's initial value at 3000 characters.
      ...(initial !== undefined && initial !== "" && { initial_value: truncate(initial, 3000) }),
    },
  });
  return {
    type: "modal",
    callback_id: REWRITE_MODAL,
    private_metadata: JSON.stringify(context),
    title: { type: "plain_text", text: "Rewrite the Order" },
    submit: { type: "plain_text", text: "Start Order" },
    close: { type: "plain_text", text: "Cancel" },
    blocks: [
      field(REWRITE_REQUEST, "Request", suggestion.request, true),
      field(REWRITE_TARGET_REPO, "Target Repo (owner/name or ~/path/to/repo; several separated by commas)", suggestion.targetRepos?.join(", ") ?? suggestion.targetRepo, false),
    ],
  };
}

/** What came of an approved Assistant action, as it reads in the Task's thread. */
export function renderAssistantApprovalSettled(approval: AssistantApprovalView & { readonly status: SettledApprovalStatus }): string {
  const what = escapeMrkdwn(approval.summary);
  const detail = approval.detail ? ` ${escapeMrkdwn(approval.detail)}` : "";
  // A GitHub write's link: on github.com only (the Foreman keeps no other), with no character that could end Slack's link early.
  const link = approval.status === "Done" && isGitHubLink(approval.url) ? ` <${approval.url}|Open it on GitHub>` : "";
  return `*Assistant:* ${SETTLED_APPROVAL_WORDS[approval.status]}: ${what}.${detail}${link}`;
}

/** Where an answer modal came from, so the Surface can answer in the same thread. */
export type AnswerContext = RejectContext;

/** Asks for the owner's answer to a Question. */
export function answerModal(context: AnswerContext): SlackModal {
  return {
    type: "modal",
    callback_id: ANSWER_MODAL,
    private_metadata: JSON.stringify(context),
    title: { type: "plain_text", text: "Answer" },
    submit: { type: "plain_text", text: "Answer" },
    close: { type: "plain_text", text: "Cancel" },
    blocks: [
      {
        type: "input",
        block_id: ANSWER_INPUT,
        label: { type: "plain_text", text: "Your answer" },
        element: { type: "plain_text_input", action_id: ANSWER_INPUT, multiline: true },
      },
    ],
  };
}

/** "Couldn't approve: …"; on a Claude account item, in its buttons' words ("Couldn't resume: …", "Couldn't stop: …"). */
/** What Slack says when the Foreman refuses Resolve the conflict. */
export function renderResolveConflictRefusal(error: string): string {
  return `Couldn't resolve the conflict: ${escapeMrkdwn(error)}`;
}

export function renderDecisionRefusal(decision: InboxDecision, error: string, kind?: InboxItemKind): string {
  const verb = kind === "ClaudeAccount" ? INBOX_DECISION_LABELS.ClaudeAccount[decision].toLowerCase() : decision;
  return `Couldn't ${verb}: ${escapeMrkdwn(error)}`;
}
