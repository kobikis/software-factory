/**
 * The Foreman's plain values a Surface can use in the browser: nothing here
 * reaches Node built-ins, so a client bundle can import it. Types come from
 * the package root.
 */
export {
  choiceText,
  createRepoText,
  claudeAccountText,
  githubActionText,
  mcpActionText,
  unknownSenderText,
  deliveredBranchText,
  mergeGateDeliveredText,
  decisionLabels,
  offersConflictResolution,
  RESOLVE_CONFLICT_LABEL,
  INBOX_CHOICE_TEXT,
  INBOX_DECISION_LABELS,
  INBOX_KIND_LABELS,
  INBOX_OUTCOME_WORDS,
  INBOX_RESOLUTION,
  isAnswerItem,
  isDeliveredItem,
  MERGE_GATE_RETURN_LABELS,
  MERGE_GATE_RETURNS,
  RECENTLY_RESOLVED_ITEMS,
  rejectionComment,
  rejectionConfirmation,
  rejectionNeedsComment,
  rejectionPrompt,
  runActivityLine,
  runFailedRetryText,
  isBaseImageBuildItem,
  offersReject,
  rejectIsAWayOn,
  sandboxBuildFailedText,
  sandboxDockerfileOldFormText,
  SANDBOX_IMAGES_DOCS_URL,
  SHORT_FORM_DOCKERFILE_EXAMPLE,
  RUN_FAILED_STEP_WORDS,
  withRecentlyResolved,
} from "./inbox.ts";
export { ORIGIN_NAMES, ticketRepo } from "./orders.ts";
export { proposedRepoOf } from "./proposed-repo.ts";
export { crossRepoTicket, orderTicketId, ticketName, ticketRef, trackerTicketId } from "./ticket-ids.ts";
export { gateWaitsFor, hasRepoGates, mergeGateIn, orderRepoGates, repoGateOf, repoMerged, waitsForText } from "./repo-gates.ts";
export type { RepoGateRow } from "./repo-gates.ts";
export { crowdedAssistantSkills, crowdedSkillAudiences, SKILLS_PER_AUDIENCE_WARNING } from "./skill-warnings.ts";
export type { CrowdedSkillAudience } from "./skill-warnings.ts";
export {
  isSkillLibraryName,
  shortSkillVersion,
  SKILL_CHANGE_VERBS,
  SKILL_LIBRARIES,
  SKILL_LIBRARY_LABELS,
  SKILL_LIBRARY_READ_ONLY,
  skillAudienceText,
  skillListings,
  skillsUsedText,
} from "./skill-words.ts";
export { CONNECTION_SETTINGS_PAGES, SETTINGS_PAGES } from "./settings-pages.ts";
export type { SettingsPageName } from "./settings-pages.ts";
export type { SkillLibraryName, SkillListing } from "./skill-words.ts";
export {
  ALL_AREAS,
  EVERYONE,
  LESSON_AREAS,
  LESSON_AUDIENCE_LABELS,
  LESSON_AUDIENCES,
  lessonTagRows,
  lessonTags,
  lessonTagsText,
} from "./lesson-tags.ts";
export { ASSISTANT_RUNTIMES, CONNECTION_CHANGE_REASONS, CONNECTION_NAMES, CONNECTION_STATES, FACTORY_CLAUDE_CREDENTIALS } from "./connections.ts";
export {
  ASSISTANT_MODEL_IDS,
  ASSISTANT_MODELS,
  ASSISTANT_ISOLATION_LABELS,
  ASSISTANT_ISOLATIONS,
  ASSISTANT_SETTING_VARIABLES,
  DEFAULT_ASSISTANT_ISOLATION,
  assistantIsolationProblem,
  isAssistantIsolation,
  DEFAULT_ASSISTANT_MODEL,
  TASK_BUDGET_USD,
  assistantModelLabel,
  assistantModelProblem,
  assistantModelWords,
  isAssistantModelId,
  parseTaskBudget,
} from "./assistant-models.ts";
export type { AssistantIsolationChoice, AssistantModelId, AssistantSettingVariable } from "./assistant-models.ts";
export {
  DEFAULT_OLLAMA_URL,
  LOCAL_TASK_LIMITS,
  isCloudModel,
  localTaskLimitWords,
  ollamaAddressProblem,
  ollamaBase,
  ollamaModelProblem,
} from "./local-model.ts";
export {
  ANTHROPIC_LEGAL_URL,
  assistantCredentialNotice,
  CLAUDE_CONSOLE_KEYS_URL,
  CONNECTION_PURPOSES,
  CONNECTION_STATE_LABELS,
  CONNECTION_TITLES,
  connectionDetailRows,
  connectionSummary,
  factoryClaudeNotice,
  PERSONAL_USE_ONLY,
  slackReinstallHint,
} from "./connection-view.ts";
export {
  GITHUB_ASSISTANT_PERMISSIONS,
  GITHUB_CHECKED_PERMISSIONS,
  GITHUB_NOTIFICATIONS_TOKEN_PAGE,
  GITHUB_PERMISSION_WORDS,
  GITHUB_PERMISSIONS_NOTE,
  GITHUB_TOKEN_GUIDE,
  GITHUB_TOKEN_PAGE,
  githubNotificationsTokenMessage,
  githubTokenMessage,
} from "./github-connection.ts";
export type { GitHubCheckedPermission, GitHubNotificationsTokenProblem, GitHubTokenProblem } from "./github-connection.ts";
export {
  SLACK_APP_MANIFEST,
  SLACK_APPS_URL,
  SLACK_BOT_SCOPES,
  SLACK_CHANNEL_LIST_SCOPES,
  SLACK_FILES_SCOPE,
  isSlackUserId,
  NOT_A_SLACK_MEMBER_ID,
  slackAppIdFromToken,
  slackAppInstallUrl,
  slackMissingScopesWords,
  slackAppSettingsUrl,
  slackManifestJson,
  slackNewAppUrl,
} from "./slack-app.ts";
export { assistantReachSummary } from "./assistant-connectors.ts";
export { isSettledApproval, SETTLED_APPROVAL_WORDS } from "./assistant-approvals.ts";
export { ASSISTANT_QUEUED, conversationOf, conversationSummaries } from "./assistant-conversations.ts";
export type { AssistantConversationSummary } from "./assistant-conversations.ts";
export { assistantChecklistCount, assistantTaskStatusLine, assistantTaskStepsSummary, taskDurationText } from "./assistant-task-progress.ts";
export { assistantTaskFactoryLines } from "./assistant-factory-lines.ts";
export { isGitHubLink } from "./github-actions.ts";
export { MEMORY_EXTERNAL_LABEL, memoryEntrySource, memoryEntryTitle, memoryPageSummary } from "./memory-view.ts";
export { ASSISTANT_MEMORY_PAGE_LIMIT, ASSISTANT_MEMORY_PAGE_SIZE } from "./assistant-memory.ts";
export { FACT_MAX_LENGTH, FACTS_MAX, FACTS_PRIVACY_NOTE, LIST_CHANGE_BUTTONS, REMEMBER_BUTTONS, rememberButtons, rememberProposalLine } from "./assistant-facts.ts";
export { parseFactCommand } from "./chat-facts.ts";
export { isEntry, isList, isPlainItem, LIST_ITEM_MAX_LENGTH, LIST_KEY_MAX_LENGTH, LIST_NAME_MAX_LENGTH, listItemsOf, parseListCommand } from "./lists.ts";
export { LIST_DELETE_BUTTONS, listCounts, listDeleted, listInOrder, listItemLine, listKept } from "./assistant-lists.ts";
export {
  ASSISTANT_LOOKUP_LABELS,
  ASSISTANT_LOOKUP_TOOLS,
  SLACK_ACTIVITY_COUNT,
  assistantActivityFilter,
  assistantActivityFilters,
  assistantActivityGroups,
  assistantActivityLine,
  assistantActivityTitle,
  latestAssistantActivity,
} from "./assistant-activity.ts";
export { AGENT_MODES, DEFAULT_SETTINGS, MODEL_ROLES, sandboxImageProblem } from "./settings.ts";
export { isImageEvidence } from "./evidence.ts";
export { WEEKDAYS } from "./coding-hours.ts";
export {
  checkScheduleRule,
  describeScheduleRule,
  describeSkipCheck,
  nextScheduledRun,
  SCHEDULE_LIMITS,
  SCHEDULE_RULE_KINDS,
  scheduleWords,
} from "./schedule-rules.ts";
export { scheduleLastResult, scheduleNextRun, scheduleTime, scheduleWhen } from "./schedule-view.ts";
export { TRACKED_LIMITS, trackedLine, trackedValueText } from "./tracked-values.ts";
export { isTodoList, TODO_TEXT_LIMIT, todoWords } from "./todo-lines.ts";
export { parseSaveAsSkill, SAVE_AS_SKILL, SKILL_OFFER_BUTTONS, skillOfferLine } from "./skill-drafts.ts";
export { describeWatchSource, describeWatchThen, WATCH_FORMS, watchChatCommand } from "./watch-rules.ts";
export { WATCHES_LIST_END, watchChangedText, watchesHeading, watchesText, watchStatusText } from "./watch-view.ts";
export { isShownOpen, localDate, todoDueText, todosInOrder } from "./todo-view.ts";
export { clockTime, errorText, listed, plural, tokenBreakdown, tokenCount, usd } from "./text.ts";
export { ACTED_CHECKS, SUPERVISOR_CHECKS } from "./supervisor-policy.ts";
export { pullRequestName } from "./delivered-branches.ts";
export { monthCost, newRunsStatus, newRunsToggle, targetRepoSummaries, workingRunCount } from "./factory-summary.ts";
export {
  brainChangeDestination,
  changeSize,
  changeSizeText,
  checksSummary,
  holdoutSummary,
  INBOX_FILTER_LABELS,
  INBOX_FILTERS,
  INBOX_SIDES,
  inboxFilterShows,
  isInboxFilter,
  mergeGateChangeSize,
  inboxItemSubject,
  isAimedLesson,
  lessonChangeNote,
  newestFirst,
  orderInboxItems,
  resolutionSummary,
  verifyingRoundSummary,
} from "./inbox-view.ts";
export type { InboxFilter, InboxSide } from "./inbox-view.ts";
export {
  boardColumns,
  groupOrders,
  isDeletableOrder,
  isOpenOrder,
  ORDER_GROUPS,
  ORDER_PHASE_LABELS,
  orderAge,
  summarizeOrder,
  ticketProgress,
} from "./order-summary.ts";
export {
  durationText,
  finishCheckText,
  orderCapUse,
  orderCostByRepo,
  orderCostByRole,
  orderOrigin,
  orderPhaseSteps,
  orderRuns,
  orderWaitingOn,
  runLog,
  specSummary,
  ticketAttempts,
  ticketWaves,
} from "./order-page.ts";
export { orderStatus, orderStatusText } from "./order-status.ts";
export type { OrderStatus, StatusRun, StatusTicket, StatusWait } from "./order-status.ts";
export { diffCheckFailed, diffCheckFindingText, diffCheckText } from "./diff-check.ts";
export type { DiffCheckFinding, DiffCheckResult } from "./diff-check.ts";
export { diffCheckSettingsView } from "./diff-check-settings.ts";
export type { DiffCheckSettings, DiffCheckSettingsRow, DiffCheckSettingsView } from "./diff-check-settings.ts";
export type { TargetRepoDiffCheckSettings } from "./diff-checks.ts";
export { AGENT_MODE_HINTS, AGENT_MODE_LABELS, AGENT_MODE_LINES, agentModeLines, agentModeNotice, agentModeSourceLabel, agentModeSummary, sandboxImageOverrideText } from "./agent-mode-view.ts";
export type { AgentModeNotice, AgentModeSource, AgentModeSummary, RunningAgentMode } from "./agent-mode-view.ts";
export { lensVerdicts, ticketRating } from "./lenses.ts";
export { ticketSequence } from "./touches.ts";
export { capEstimateText } from "./cap-estimate.ts";
export type { CapEstimate, RepoCapEstimate } from "./cap-estimate.ts";
export { SENDER_CHANNELS, SENDER_CHANNEL_TITLES } from "./unknown-senders.ts";
export {
  TELEGRAM_BOT_GUIDE_URL,
  TELEGRAM_BOTFATHER_URL,
  TELEGRAM_PAIRING_MINUTES,
  TELEGRAM_PRIVACY_NOTE,
  telegramPairCommand,
} from "./telegram-bot.ts";
export {
  assistantRunsOnLocalModel,
  MCP_CONNECTION_STATUS_LABELS,
  MCP_LOCAL_MODEL_NOTE,
  MCP_SIGN_IN_LABELS,
  MCP_SIGN_IN_METHODS,
  MCP_SIGN_IN_OUTCOME_MESSAGES,
  MCP_TOOL_DRIFT_LABELS,
  MCP_TOOL_SWITCH_LABELS,
  MCP_TOOL_SWITCH_VALUES,
  mcpOAuthText,
  mcpSameOperatorNote,
  mcpSkippedText,
  mcpTokenHeaderText,
  mcpToolInputs,
  type McpToolInput,
} from "./mcp-connection-words.ts";
export { MCP_CONNECTION_NAME_LIMIT, MCP_HEADER_NAME_LIMIT } from "./mcp-connections.ts";

export { drainText } from "./drain.ts";
export type { DrainView } from "./drain.ts";
export { failingTestIds, FAILURE_KIND_WORDS, repeatedFailureText } from "./failure-signatures.ts";
export type { FailureKind, FailureSignature, RepeatedFailure } from "./failure-signatures.ts";
