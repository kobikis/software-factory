import {
  checkGitHubWrite,
  GITHUB_TITLE_LIMIT,
  GITHUB_WRITE_TEXT_LIMIT,
  githubWriteSummary,
  githubWriteTarget,
  mcpArgumentsText,
  type GitHubWrite,
  type McpProposedCall,
} from "../gateway-protocol.ts";
import type { DecideActionMessage, FromAssistant, OrderSuggestion, OutboundAction, OutboundActionKind } from "../protocol.ts";

/**
 * What the model is told about acting outside the Assistant (ADR-0004): it
 * can't, it can only propose. A proposal is a block in its final answer, which
 * the Assistant takes out and sends to the owner's Inbox. A GitHub comment or
 * new issue has a block of its own (ADR-0015), which the factory hands to the
 * Assistant gateway on approval.
 */
export const OUTBOUND_INSTRUCTIONS = [
  "You never send, create or change anything yourself. To propose an action for the owner's approval, end your answer with",
  '<outbound-action>{"kind":"send|create|change","target":"who or what","summary":"one line","body":"the full content"}</outbound-action>.',
  "To propose a comment on a GitHub issue or pull request, or a new GitHub issue, use exactly one of these instead:",
  '<outbound-action>{"summary":"one line","github":{"op":"comment","repo":"owner/name","number":12,"body":"the exact text to post"}}</outbound-action>',
  '<outbound-action>{"summary":"one line","github":{"op":"open-issue","repo":"owner/name","title":"the issue title","body":"the exact text"}}</outbound-action>',
  `The text is posted exactly as you write it (Markdown, at most ${GITHUB_WRITE_TEXT_LIMIT} characters; a title on one line, at most ${GITHUB_TITLE_LIMIT}). You can't merge, close, label, review or change files on GitHub.`,
  "To suggest that the software factory starts an Order (for example to fix a bug someone reported), end your answer with",
  '<order-suggestion>{"request":"what to build or fix","targetRepo":"owner/name or a local folder path, if known","reason":"why"}</order-suggestion>.',
  'When the change spans several repos (say an api and the web app that calls it), name them all instead: "targetRepos":["owner/api","owner/web"].',
  "The owner decides on each in their Inbox; nothing happens until they approve.",
].join("\n");

/**
 * What the model is told about doing something later or again (README
 * "Scheduled Assistant Tasks"): it can't set a schedule, by design (an email
 * must never be able to make one), but the owner can, so it says how.
 */
export const SCHEDULING_INSTRUCTIONS = [
  "You can't run on a timer, check back later or make a schedule yourself, but the owner can schedule a Task:",
  "once, every day, every weekday, on chosen days of the week, or monthly (never more often than daily).",
  "Each run is a new Task for you, and its answer reaches the owner where they made the schedule (the Assistant page, Slack or Telegram).",
  "When the owner asks for something later or regularly (a reminder, a price to watch, a weekly summary), do any useful part now,",
  "then give them the exact line to send, for example `schedule every day at 9 check the price of …`, `schedule every monday 8:00 summarise …`",
  "or `schedule tomorrow at 9 remind me …`. They can also use the Schedules form on the Assistant page. If they asked for more often than daily, say daily is the most often.",
].join("\n");

/**
 * Carries out an action the owner approved, through one of the Assistant's
 * own connectors. Returns what it did, for the owner; throws with why it
 * couldn't.
 */
export interface ActionPerformer {
  perform(action: OutboundAction): Promise<string>;
}

/** Until the Assistant has a connector that can act, an approved action is reported as not carried out. */
export const noConnectorPerformer: ActionPerformer = {
  async perform(action) {
    throw new Error(`The Assistant has no connector that can ${action.kind} that: its connectors are read-only.`);
  },
};

/** Stands in for a connector when the Assistant runs canned. */
export const cannedPerformer: ActionPerformer = {
  async perform(action) {
    return `Canned: the canned Assistant would ${action.kind} "${action.summary}" (${action.target}) now.`;
  },
};

const KINDS: readonly OutboundActionKind[] = ["send", "create", "change"];
const BLOCK = /<(outbound-action|order-suggestion)>([\s\S]*?)<\/\1>/g;

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

function parseJson(raw: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(raw);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A GitHub action as the owner sees it: its fields decide the target and the
 * text, so nothing else in the block can say otherwise. Twin: the foreman
 * package's githubActionOf (github-actions.ts), which builds it again on the
 * factory's side from the checked write; the Assistant's process can import
 * no package.
 */
function githubAction(github: GitHubWrite, summary: string | undefined): OutboundAction {
  return { kind: "create", target: githubWriteTarget(github), summary: summary ?? githubWriteSummary(github), body: github.body, github };
}

/**
 * A proposed call to an Ask tool as the owner sees it (ADR-0017): its fields
 * decide the target, the summary and the text (the arguments, pretty-printed
 * JSON, whole). Twin: the foreman package's mcpActionOf (mcp-actions.ts).
 */
export function mcpAction(call: McpProposedCall): OutboundAction {
  return { kind: "send", target: `MCP connection ${call.connection}`, summary: `Call ${call.tool} on ${call.connection}`, body: mcpArgumentsText(call.arguments), mcp: call };
}

function parseAction(raw: string): OutboundAction | undefined {
  const fields = parseJson(raw);
  if (!fields) return undefined;
  // Only a call the Assistant intercepted is an MCP proposal: one the model writes in its answer is dropped.
  if (fields.mcp !== undefined) return undefined;
  if (fields.github !== undefined) {
    // A GitHub action that doesn't check out is dropped whole, never taken as a plain one.
    const github = checkGitHubWrite(fields.github);
    return github === undefined ? undefined : githubAction(github, text(fields.summary));
  }
  const kind = KINDS.find((candidate) => candidate === fields.kind);
  const target = text(fields.target);
  const summary = text(fields.summary);
  const body = typeof fields.body === "string" ? fields.body : "";
  if (!kind || !target || !summary) return undefined;
  return { kind, target, summary, body };
}

function parseSuggestion(raw: string): OrderSuggestion | undefined {
  const fields = parseJson(raw);
  const request = text(fields?.request);
  if (!fields || !request) return undefined;
  return { request, ...suggestedRepos(Array.isArray(fields.targetRepos) ? fields.targetRepos : [fields.targetRepo]), reason: text(fields.reason) ?? "" };
}

/** A suggestion's Target Repos, each once: `targetRepo` alone for one, and `targetRepos` too for several. */
export function suggestedRepos(values: readonly unknown[]): Pick<OrderSuggestion, "targetRepo" | "targetRepos"> {
  const repos = [...new Set(values.map(text).filter((repo): repo is string => repo !== undefined))];
  return { ...(repos[0] !== undefined && { targetRepo: repos[0] }), ...(repos.length > 1 && { targetRepos: repos }) };
}

/**
 * Takes the proposals out of the model's answer. What's left is the answer
 * for the owner. A block that can't be read is dropped, never acted on.
 */
export function extractProposals(answer: string): {
  readonly answer: string;
  readonly actions: readonly OutboundAction[];
  readonly suggestions: readonly OrderSuggestion[];
} {
  const actions: OutboundAction[] = [];
  const suggestions: OrderSuggestion[] = [];
  for (const [, tag, raw] of answer.matchAll(BLOCK)) {
    if (tag === "outbound-action") {
      const action = parseAction(raw!);
      if (action) actions.push(action);
    } else {
      const suggestion = parseSuggestion(raw!);
      if (suggestion) suggestions.push(suggestion);
    }
  }
  return { answer: answer.replace(BLOCK, "").trim(), actions, suggestions };
}

/**
 * The Assistant's outbox: the actions it proposed, held until the owner
 * decides. Only the action held here is ever carried out, never one the
 * factory describes, and only once, on approval.
 */
export function createOutbox(send: (message: FromAssistant) => void, performer: ActionPerformer) {
  const waiting = new Map<string, OutboundAction>();
  return {
    /**
     * Sends the Task's proposals to the owner: first the calls to Ask tools
     * it proposed as it worked (`calls`), then the actions in its answer.
     * Returns the answer without them.
     */
    propose(taskId: string, answer: string, calls: readonly McpProposedCall[] = []): string {
      const proposals = extractProposals(answer);
      [...calls.map(mcpAction), ...proposals.actions].forEach((action, index) => {
        const actionId = `${taskId}:action:${index + 1}`;
        // A GitHub write or an MCP call is made by the gateway on the factory's word (ADR-0015, ADR-0017): the Assistant holds nothing to carry out.
        if (action.github === undefined && action.mcp === undefined) waiting.set(actionId, action);
        send({ type: "ActionProposed", taskId, actionId, action });
      });
      proposals.suggestions.forEach((suggestion, index) => {
        send({ type: "OrderSuggested", taskId, suggestionId: `${taskId}:suggestion:${index + 1}`, suggestion });
      });
      return proposals.answer;
    },
    async decide({ actionId, approved }: DecideActionMessage): Promise<void> {
      const action = waiting.get(actionId);
      waiting.delete(actionId);
      const settle = (performed: boolean, detail: string) => send({ type: "ActionSettled", actionId, performed, detail });
      if (!action) return settle(false, "The Assistant has no such action waiting.");
      if (!approved) return settle(false, "Rejected by the owner.");
      try {
        settle(true, await performer.perform(action));
      } catch (error) {
        settle(false, error instanceof Error ? error.message : String(error));
      }
    },
  };
}
