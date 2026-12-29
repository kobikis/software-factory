/**
 * The Foreman's plain values a Surface can use in the browser: nothing here
 * reaches Node built-ins, so a client bundle can import it. Types come from
 * the package root.
 */
export {
  choiceText,
  createRepoText,
  claudeAccountText,
  unknownSenderText,
  deliveredBranchText,
  mergeGateDeliveredText,
  needsReviewText,
  issueRequestText,
  mcpAskText,
  specConflictText,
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
export { crowdedSkillAudiences, SKILLS_PER_AUDIENCE_WARNING } from "./skill-warnings.ts";
export type { CrowdedSkillAudience } from "./skill-warnings.ts";
export {
  shortSkillVersion,
  SKILL_CHANGE_VERBS,
  SKILL_LIBRARY_READ_ONLY,
  skillAudienceText,
  skillListings,
  skillsUsedText,
} from "./skill-words.ts";
export { CONNECTION_SETTINGS_PAGES, SETTINGS_PAGES } from "./settings-pages.ts";
export type { SettingsPageName } from "./settings-pages.ts";
export type { SkillListing } from "./skill-words.ts";
export {
  ALL_AREAS,
  EVERYONE,
  LESSON_AREAS,
  LESSON_AUDIENCE_LABELS,
  LESSON_AUDIENCES,
  lessonTagRows,
  lessonTags,
  lessonTagsText,
  unknownLessonTagsNote,
} from "./lesson-tags.ts";
export { CONNECTION_CHANGE_REASONS, CONNECTION_NAMES, CONNECTION_STATES, FACTORY_CLAUDE_CREDENTIALS } from "./connections.ts";
export {
  ANTHROPIC_LEGAL_URL,
  CLAUDE_CONSOLE_KEYS_URL,
  OPENAI_KEYS_URL,
  OPENAI_PRICING_URL,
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
  SLACK_APP_MANIFEST,
  SLACK_APPS_URL,
  SLACK_BOT_SCOPES,
  SLACK_CHANNEL_LIST_SCOPES,
  isSlackUserId,
  NOT_A_SLACK_MEMBER_ID,
  slackAppIdFromToken,
  slackAppInstallUrl,
  slackMissingScopesWords,
  slackAppSettingsUrl,
  slackManifestJson,
  slackNewAppUrl,
} from "./slack-app.ts";
export { AGENT_MODES, DEFAULT_SETTINGS, MODEL_ROLES, sandboxImageProblem } from "./settings.ts";
export { isImageEvidence } from "./evidence.ts";
export { WEEKDAYS } from "./coding-hours.ts";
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
  outdatedScenariosText,
  scenarioVerdict,
  mergeGateChangeSize,
  inboxItemSubject,
  factoryIssueText,
  isAimedLesson,
  lessonChangeNote,
  newestFirst,
  orderInboxItems,
  resolutionSummary,
  verifyingRoundSummary,
} from "./inbox-view.ts";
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
  mcpCallText,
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
export { readinessFailedText, readinessNote, readyToBuild, repoReadiness } from "./readiness-view.ts";
export type { PartProof, ReadinessProof, RepoReadiness } from "./readiness-view.ts";
export { orderStatus } from "./order-status.ts";
export type { OrderStatus, StatusRun, StatusTicket, StatusWait } from "./order-status.ts";
export { diffCheckFailed, diffCheckFindingText, diffCheckText } from "./diff-check.ts";
export type { DiffCheckFinding, DiffCheckResult } from "./diff-check.ts";
export { diffCheckSettingsView } from "./diff-check-settings.ts";
export type { DiffCheckSettings, DiffCheckSettingsRow, DiffCheckSettingsView } from "./diff-check-settings.ts";
export type { TargetRepoDiffCheckSettings } from "./diff-checks.ts";
export { AGENT_MODE_HINTS, AGENT_MODE_LABELS, AGENT_MODE_LINES, agentModeLines, agentModeNotice, agentModeSourceLabel, agentModeSummary, sandboxImageOverrideText } from "./agent-mode-view.ts";
export type { AgentModeNotice, AgentModeSource, AgentModeSummary, RunningAgentMode } from "./agent-mode-view.ts";
export { lensVerdicts, secondVendorVerdict, ticketRating } from "./lenses.ts";
export { allowsSecondVendor } from "./second-vendor.ts";
export { ticketSequence } from "./touches.ts";
export { plannedTicketText, smallOrderText } from "./small-order-view.ts";
export { capEstimateText } from "./cap-estimate.ts";
export type { CapEstimate, RepoCapEstimate } from "./cap-estimate.ts";
export { SENDER_CHANNELS, SENDER_CHANNEL_TITLES } from "./unknown-senders.ts";

export { drainText } from "./drain.ts";
export type { DrainView } from "./drain.ts";
export { failingTestIds, FAILURE_KIND_WORDS, repeatedFailureText } from "./failure-signatures.ts";
export type { FailureKind, FailureSignature, RepeatedFailure } from "./failure-signatures.ts";
export {
  MCP_CONNECTION_STATUS_LABELS,
  MCP_CONNECTION_WARNING,
  MCP_HEADER_NAME_LIMIT,
  MCP_SIGN_IN_LABELS,
  MCP_SIGN_IN_METHODS,
  MCP_SIGN_IN_OUTCOME_MESSAGES,
  MCP_TOOL_DRIFT_LABELS,
  MCP_TOOL_SWITCH_LABELS,
  MCP_TOOL_SWITCH_VALUES,
  mcpOAuthText,
  mcpTokenHeaderText,
  mcpToolInputs,
} from "./mcp-connection-words.ts";
export type { McpToolInput } from "./mcp-connection-words.ts";
export {
  isMcpAgentRole,
  mcpAccessCell,
  MCP_AGENT_ROLE_GROUPS,
  MCP_AGENT_ROLES,
  MCP_IMPLEMENTER_ROLES,
  MCP_LENS_ROLES,
  MCP_PM_ROLE_NOTE,
  MCP_REVIEWER_ROLES,
  MCP_VERIFIER_ROW,
  mcpAgentRoleLabel,
  mcpUsableSwitch,
} from "./mcp-agent-roles.ts";
export type { McpAccessCell, McpToolStanding } from "./mcp-agent-roles.ts";
export { MCP_CONNECTION_NAME_LIMIT } from "./mcp-connection-name.ts";
export { LOOK_HERE_KINDS, moreText, NOTHING_KNOWN } from "./look-here-first.ts";
export { criterionMark } from "./cited-test-marks.ts";
